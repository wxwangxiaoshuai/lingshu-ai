import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  AppError,
  RedisKeys,
  SseEvent,
  type AgentRunId,
  type AgentRunStatus,
  type SseEventType,
  type TenantId,
} from '@lingshu/shared';
import type { AgentSseStreamHub } from './agent-sse-hub.js';

const STREAM_ID_RE = /^(0-0|\d+-\d+)$/;
const KEEPALIVE_INTERVAL_MS = 15_000;

/** 严格按 Redis Stream `<ms>-<seq>` 语义比较两个 Stream ID */
export function compareRedisStreamId(a: string, b: string): number {
  const [aMs, aSeq] = a.split('-').map(Number);
  const [bMs, bSeq] = b.split('-').map(Number);
  if (aMs! !== bMs!) return aMs! < bMs! ? -1 : 1;
  if (aSeq! !== bSeq!) return aSeq! < bSeq! ? -1 : 1;
  return 0;
}

function parseRedisStreamEntry(id: string, fields: string[]): SseEvent {
  let event: SseEventType = 'text.delta';
  let data: unknown = {};
  for (let i = 0; i < fields.length; i += 2) {
    const key = fields[i];
    const val = fields[i + 1];
    if (key === 'event' && val) {
      event = val as SseEventType;
    } else if (key === 'data' && val) {
      try {
        data = JSON.parse(val);
      } catch {
        data = { raw: val };
      }
    }
  }
  return { id, event, data };
}

/**
 * 跨实例 SSE ↔ Redis Stream 续流网关（H-11 共享 Hub 版）：
 * 1. 在 reply.hijack() 前校验连接数上限（503）与 Stream 过期/裁剪（410）；
 * 2. 订阅进程级共享 Hub 的 Pub/Sub 唤醒频道，再循环非阻塞 XREAD 追平历史与新增帧；
 * 3. 无新帧时挂内存唤醒等待器，辅以 15s keepalive + 兜底 XREAD；
 * 4. 客户端意外断连仅触发 onClientUnexpectedDisconnect（绝不发 Cancel）。
 */
export async function streamRunFromRedis(deps: {
  readonly hub: AgentSseStreamHub;
  readonly req: FastifyRequest;
  readonly reply: FastifyReply;
  readonly tenantId: TenantId;
  readonly runId: AgentRunId;
  readonly runStatus: AgentRunStatus;
  readonly lastEventId?: string;
  readonly keepaliveIntervalMs?: number;
  readonly onClientUnexpectedDisconnect: () => Promise<void>;
}): Promise<void> {
  const streamKey = RedisKeys.agentRunStream(deps.tenantId, deps.runId);
  const notifyChannel = RedisKeys.agentRunStreamNotify(deps.tenantId, deps.runId);

  if (deps.lastEventId && !STREAM_ID_RE.test(deps.lastEventId)) {
    throw AppError.validation({ lastEventId: ['非法的 Last-Event-ID 格式'] });
  }

  const releaseConn = deps.hub.acquireConnection();
  try {
    const oldest = await deps.hub.readRedis.xrange(streamKey, '-', '+', 'COUNT', 1);
    const streamMissing = oldest.length === 0;
    const cursorTrimmed =
      !streamMissing &&
      Boolean(deps.lastEventId) &&
      compareRedisStreamId(oldest[0]![0], deps.lastEventId!) > 0;

    if ((streamMissing && (deps.runStatus !== 'RUNNING' || Boolean(deps.lastEventId))) || cursorTrimmed) {
      throw AppError.of({
        code: 'AGENT_STREAM_EXPIRED',
        httpStatus: 410,
        message: '流式会话已过期或早期帧已裁剪，请刷新拉取完整历史快照',
      });
    }

    const subscription = await deps.hub.subscribeChannel(notifyChannel);
    const disconnectController = new AbortController();
    let closed = false;
    let reachedTerminal = false;

    deps.reply.hijack();
    deps.reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });

    deps.req.raw.on('close', () => {
      closed = true;
      disconnectController.abort();
      if (!reachedTerminal) {
        void deps.onClientUnexpectedDisconnect().catch(() => {});
      }
    });

    let cursor = deps.lastEventId ?? '0-0';
    const keepaliveMs = deps.keepaliveIntervalMs ?? KEEPALIVE_INTERVAL_MS;

    try {
      while (!closed && !reachedTerminal) {
        const res = (await deps.hub.readRedis.xread(
          'COUNT',
          50,
          'STREAMS',
          streamKey,
          cursor,
        )) as Array<[string, Array<[string, string[]]>]> | null;

        if (closed) break;

        if (res && res.length > 0) {
          const [, entries] = res[0]!;
          for (const [id, fields] of entries) {
            cursor = id;
            const evt = parseRedisStreamEntry(id, fields);
            deps.reply.raw.write(SseEvent.format(evt));
            if (evt.event === 'done' || evt.event === 'error') {
              reachedTerminal = true;
              break;
            }
          }
          continue;
        }

        const wakeReason = await subscription.wait(keepaliveMs, disconnectController.signal);
        if (wakeReason === 'aborted' || closed) break;
        if (wakeReason === 'timeout') {
          deps.reply.raw.write(': keepalive\n\n');
        }
      }
    } finally {
      await subscription.unsubscribe();
      if (!deps.reply.raw.writableEnded) {
        deps.reply.raw.end();
      }
    }
  } finally {
    releaseConn();
  }
}
