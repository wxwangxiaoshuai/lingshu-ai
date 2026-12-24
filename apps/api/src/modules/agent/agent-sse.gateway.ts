import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  AGENT_SSE_INVARIANTS,
  AppError,
  createStreamingInviteRedactor,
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
    readonly verifyAccess?: () => Promise<boolean>;
    readonly onSurfaceCommitted?: () => Promise<void>;
    readonly onPreviewBoundary?: () => void;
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
  onRevoked: () => void,
): Promise<number> {
  let cursor = initialCursor;
  while (!isClosed()) {
    const { frames, nextCursor, hasMore } = await deps.loadEventsAfterSeq(cursor, 50);
    if (frames.length > 0 && deps.verifyAccess) {
      const ok = await deps.verifyAccess().catch(() => false);
      if (!ok) {
        onRevoked();
        break;
      }
    }
    for (const item of frames) {
      if (isClosed()) break;
      if (item.seq <= cursor) continue;
      if (item.event === 'a2ui.surface' && deps.onSurfaceCommitted) {
        await deps.onSurfaceCommitted().catch(() => {});
      }
      // P1-05：助手消息或轮次状态提交时清空预览轨滞留尾巴，防止跨消息/跨轮串文
      if (
        deps.onPreviewBoundary &&
        (item.event === 'message.committed' || item.event === 'turn.state')
      ) {
        deps.onPreviewBoundary();
      }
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
  readonly verifyAccess?: () => Promise<boolean>;
  readonly loadRedactionTokens?: () => Promise<readonly string[]>;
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
  let redactionTokens: readonly string[] = [];
  // P1-05：正文与思考预览轨使用独立脱敏缓冲，严禁思考片段尾巴串入正文
  const textPreviewRedactor = createStreamingInviteRedactor(() => redactionTokens);
  const thinkingPreviewRedactor = createStreamingInviteRedactor(() => redactionTokens);
  const discardPreviewBuffers = () => {
    textPreviewRedactor.discardPending();
    thinkingPreviewRedactor.discardPending();
  };
  const refreshRedactionTokens = async () => {
    if (!deps.loadRedactionTokens) return;
    redactionTokens = await deps.loadRedactionTokens().catch(() => redactionTokens);
  };
  const disconnectCtrl = new AbortController();
  const closeRevoked = () => {
    closed = true;
    liveReady = false;
    discardPreviewBuffers();
    disconnectCtrl.abort();
  };

  try {
    // 3. 先订阅双频道再读 PG，彻底消除追平窗口漏帧竞态
    const committedSub = await deps.hub.subscribeChannel(committedChannel);
    let unsubscribeLive: (() => Promise<void>) | null = null;
    try {
      // 预览帧经 Promise 队列串行处理，保证 text-delta 严格保序；
      // 鉴权结果做 PREVIEW_ACCESS_TTL_MS 短 TTL 缓存，避免每帧 2 次 PG 查询（事实轨仍逐批严格复验）。
      const PREVIEW_ACCESS_TTL_MS = 1_500;
      let previewQueue: Promise<void> = Promise.resolve();
      let accessOkUntil = 0;
      unsubscribeLive = await deps.hub.subscribeChannelPayload(liveChannel, (raw) => {
        if (!liveReady || closed || deps.reply.raw.writableEnded) return;
        const sendPreview = async () => {
          if (!liveReady || closed || deps.reply.raw.writableEnded) return;
          if (deps.verifyAccess && Date.now() >= accessOkUntil) {
            const ok = await deps.verifyAccess().catch(() => false);
            if (!ok) {
              closeRevoked();
              return;
            }
            accessOkUntil = Date.now() + PREVIEW_ACCESS_TTL_MS;
          }
          if (!liveReady || closed || deps.reply.raw.writableEnded) return;
          const frame = JSON.parse(raw) as SessionLivePreviewFrame;
          if (!frame || typeof frame.event !== 'string') return;
          if (
            (frame.event === 'text.delta' || frame.event === 'thinking.delta') &&
            typeof frame.data === 'object' &&
            frame.data !== null &&
            typeof (frame.data as { delta?: unknown }).delta === 'string'
          ) {
            const redactor = frame.event === 'thinking.delta' ? thinkingPreviewRedactor : textPreviewRedactor;
            const safeDelta = redactor.push((frame.data as { delta: string }).delta);
            if (!safeDelta) return;
            deps.reply.raw.write(
              SseEvent.formatPreview({
                ...frame,
                data: { ...(frame.data as Record<string, unknown>), delta: safeDelta },
              } as SessionLivePreviewFrame),
            );
            return;
          }
          deps.reply.raw.write(SseEvent.formatPreview(frame));
        };
        previewQueue = previewQueue
          .then(sendPreview)
          .catch(() => {
            // 忽略畸形预览帧，不影响事实轨与后续帧
          });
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

      // 5. 首次追平 cursor 之后的新提交事实，完成后加载脱敏 token 集合再开启预览轨透传
      const flushDeps = {
        ...deps,
        onSurfaceCommitted: refreshRedactionTokens,
        onPreviewBoundary: discardPreviewBuffers,
      };
      cursor = await flushCommittedFromPg(flushDeps, cursor, () => closed, closeRevoked);
      if (closed) return;
      await refreshRedactionTokens();
      if (closed) return;
      liveReady = true;

      // 6. 稳态双轨循环：:committed 唤醒读 PG + 15s keepalive 与兜底扫 PG
      const keepaliveMs = deps.keepaliveIntervalMs ?? AGENT_SSE_INVARIANTS.KEEPALIVE_INTERVAL_MS;
      while (!closed) {
        const reason = await committedSub.wait(keepaliveMs, disconnectCtrl.signal);
        if (reason === 'aborted' || closed) break;
        if (deps.verifyAccess) {
          const ok = await deps.verifyAccess().catch(() => false);
          if (!ok) {
            closeRevoked();
            break;
          }
        }
        if (reason === 'timeout') {
          deps.reply.raw.write(': keepalive\n\n');
        }
        cursor = await flushCommittedFromPg(flushDeps, cursor, () => closed, closeRevoked);
      }
    } finally {
      liveReady = false;
      discardPreviewBuffers();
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
