import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  AGENT_SSE_INVARIANTS,
  AppError,
  RedisKeys,
  SseEvent,
  type CommittedSseFrame,
  type SessionId,
  type SessionLivePreviewFrame,
  type SessionSnapshotPayload,
  type TenantId,
} from '@lingshu/shared';
import type { AgentSseStreamHub } from './agent-sse-hub.js';

const NON_NEGATIVE_INT_RE = /^\d+$/;

async function flushCommittedFromPg(
  deps: {
    readonly reply: FastifyReply;
    readonly loadEventsAfterSeq: (
      afterSeq: number,
      limit: number,
    ) => Promise<{
      readonly frames: readonly CommittedSseFrame[];
      readonly nextCursor: number;
      readonly hasMore: boolean;
    }>;
  },
  initialCursor: number,
  isClosed: () => boolean,
): Promise<number> {
  let cursor = initialCursor;
  while (!isClosed()) {
    const { frames, nextCursor, hasMore } = await deps.loadEventsAfterSeq(cursor, 50);
    for (const item of frames) {
      if (isClosed()) break;
      if (item.seq <= cursor) continue;
      deps.reply.raw.write(SseEvent.formatCommitted(item.seq, item.event, item.data));
    }
    // P2-2：按原始 PG 行最大 seq 单调推进，避免整批均为内部忽略事件时提前中断
    if (nextCursor > cursor) {
      cursor = nextCursor;
    } else if (!hasMore) {
      break;
    }
    if (!hasMore) break;
  }
  return cursor;
}

/**
 * Session 级双轨 SSE 实时流网关（FR-01 / FR-02 / D2）：
 * - 事实轨（:committed）：PG agent_events.seq 严格单调递增，带标准 SSE id: <seq>；
 * - 预览轨（:live）：Redis Pub/Sub 纯内存广播，严禁输出 id: 行；
 * - 严格执行「先订双频道 -> 读 PG 判定 snapshot.reset(>200 缺口或首连) 或精确追平 -> liveReady 放行预览 -> 15s keepalive + 兜底扫 PG」。
 */
export async function streamSessionDualTrack(deps: {
  readonly hub: AgentSseStreamHub;
  readonly req: FastifyRequest;
  readonly reply: FastifyReply;
  readonly tenantId: TenantId;
  readonly sessionId: SessionId;
  readonly lastEventIdRaw?: string;
  readonly loadLastEventSeq: () => Promise<number>;
  readonly loadSnapshot: () => Promise<SessionSnapshotPayload>;
  readonly loadEventsAfterSeq: (
    afterSeq: number,
    limit: number,
  ) => Promise<{
    readonly frames: readonly CommittedSseFrame[];
    readonly nextCursor: number;
    readonly hasMore: boolean;
  }>;
  readonly keepaliveIntervalMs?: number;
}): Promise<void> {
  // 1. 校验 Last-Event-ID 必须为非负整数 seq
  let lastSeq: number | null = null;
  if (deps.lastEventIdRaw !== undefined && deps.lastEventIdRaw !== '') {
    if (!NON_NEGATIVE_INT_RE.test(deps.lastEventIdRaw)) {
      throw AppError.validation({ lastEventId: ['非法的 Last-Event-ID，必须为非负整数 seq'] });
    }
    lastSeq = Number(deps.lastEventIdRaw);
  }

  // 2. 申请连接槽（超 1000 抛 503 AGENT_SSE_CAPACITY_EXCEEDED，尚未 hijack 可正常返 JSON 错误）
  const releaseConn = deps.hub.acquireConnection();
  const committedChannel = RedisKeys.agentSessionCommittedChannel(deps.tenantId, deps.sessionId);
  const liveChannel = RedisKeys.agentSessionLiveChannel(deps.tenantId, deps.sessionId);

  let closed = false;
  let liveReady = false;
  const disconnectCtrl = new AbortController();

  try {
    // 3. 先订阅双频道再读 PG，彻底消除追平窗口漏帧竞态
    const committedSub = await deps.hub.subscribeChannel(committedChannel);
    let unsubscribeLive: (() => Promise<void>) | null = null;
    try {
      unsubscribeLive = await deps.hub.subscribeChannelPayload(liveChannel, (raw) => {
        if (!liveReady || closed || deps.reply.raw.writableEnded) return;
        try {
          const frame = JSON.parse(raw) as SessionLivePreviewFrame;
          if (!frame || typeof frame.event !== 'string') return;
          deps.reply.raw.write(SseEvent.formatPreview(frame));
        } catch {
          // 忽略畸形预览帧，不影响事实轨
        }
      });

      deps.reply.hijack();
      deps.reply.raw.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      deps.req.raw.on('close', () => {
        closed = true;
        disconnectCtrl.abort();
      });

      // 4. 判定走 snapshot.reset（首次建连或断线缺口 > 200）还是 PG seq 精确补齐
      const highWaterSeq = await deps.loadLastEventSeq();
      let cursor = 0;

      if (
        lastSeq === null ||
        highWaterSeq - lastSeq > AGENT_SSE_INVARIANTS.SNAPSHOT_GAP_THRESHOLD
      ) {
        const snapshot = await deps.loadSnapshot();
        if (closed) return;
        deps.reply.raw.write(SseEvent.formatCommitted(snapshot.snapshotSeq, 'snapshot.reset', snapshot));
        cursor = snapshot.snapshotSeq;
      } else {
        cursor = lastSeq;
      }

      // 5. 首次追平 cursor 之后的新提交事实，完成后开启预览轨透传
      cursor = await flushCommittedFromPg(deps, cursor, () => closed);
      liveReady = true;

      // 6. 稳态双轨循环：:committed 唤醒读 PG + 15s keepalive 与兜底扫 PG
      const keepaliveMs = deps.keepaliveIntervalMs ?? AGENT_SSE_INVARIANTS.KEEPALIVE_INTERVAL_MS;
      while (!closed) {
        const reason = await committedSub.wait(keepaliveMs, disconnectCtrl.signal);
        if (reason === 'aborted' || closed) break;
        if (reason === 'timeout') {
          deps.reply.raw.write(': keepalive\n\n');
        }
        cursor = await flushCommittedFromPg(deps, cursor, () => closed);
      }
    } finally {
      liveReady = false;
      await unsubscribeLive?.().catch(() => {});
      await committedSub.unsubscribe().catch(() => {});
      if (!deps.reply.raw.writableEnded) {
        deps.reply.raw.end();
      }
    }
  } finally {
    releaseConn();
  }
}
