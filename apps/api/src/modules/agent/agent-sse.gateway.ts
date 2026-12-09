import type { FastifyReply, FastifyRequest } from 'fastify';
import type { RedisHandle } from '@lingshu/redis';
import {
  AppError,
  RedisKeys,
  SseEvent,
  type AgentRunId,
  type AgentRunStatus,
  type SseEventType,
  type TenantId,
} from '@lingshu/shared';

const STREAM_ID_RE = /^(0-0|\d+-\d+)$/;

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
 * 跨实例 SSE ↔ Redis Stream 续流网关（F-06）：
 * 1. 在 reply.hijack() 前先检测 Stream 是否缺失/过期/裁剪：
 *    - 若 Stream 不存在且（Run 已终态 或 携带 Last-Event-ID）-> 立返 410 AGENT_STREAM_EXPIRED，绝不死等；
 *    - 若最早留存帧 ID > lastEventId（已被 MAXLEN 裁剪）-> 立返 410 AGENT_STREAM_EXPIRED；
 * 2. 使用独立阻塞 Redis 连接循环 XREAD BLOCK 15000，无帧发 `: keepalive\n\n`；
 * 3. 客户端在未达 done/error 终态前断开仅触发 onClientUnexpectedDisconnect（绝不发 Cancel）。
 */
export async function streamRunFromRedis(deps: {
  readonly blockingRedis: RedisHandle['client'];
  readonly req: FastifyRequest;
  readonly reply: FastifyReply;
  readonly tenantId: TenantId;
  readonly runId: AgentRunId;
  readonly runStatus: AgentRunStatus;
  readonly lastEventId?: string;
  readonly onClientUnexpectedDisconnect: () => Promise<void>;
}): Promise<void> {
  const streamKey = RedisKeys.agentRunStream(deps.tenantId, deps.runId);

  if (deps.lastEventId && !STREAM_ID_RE.test(deps.lastEventId)) {
    throw AppError.validation({ lastEventId: ['非法的 Last-Event-ID 格式'] });
  }

  const oldest = await deps.blockingRedis.xrange(streamKey, '-', '+', 'COUNT', 1);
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

  deps.reply.hijack();
  deps.reply.raw.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });

  let closed = false;
  let reachedTerminal = false;
  deps.req.raw.on('close', () => {
    closed = true;
    // 客户端断开时立即唤醒可能处于 15s BLOCK 中的独立连接，防止连接悬挂
    deps.blockingRedis.disconnect();
    if (!reachedTerminal) {
      void deps.onClientUnexpectedDisconnect().catch(() => {});
    }
  });

  let cursor = deps.lastEventId ?? '0-0';
  try {
    while (!closed && !reachedTerminal) {
      let res: Array<[string, Array<[string, string[]]>]> | null = null;
      try {
        res = (await deps.blockingRedis.xread(
          'COUNT',
          50,
          'BLOCK',
          15_000,
          'STREAMS',
          streamKey,
          cursor,
        )) as Array<[string, Array<[string, string[]]>]> | null;
      } catch {
        if (closed) break;
        throw AppError.internal();
      }

      if (closed) break;
      if (!res) {
        deps.reply.raw.write(': keepalive\n\n');
        continue;
      }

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
    }
  } finally {
    if (!deps.reply.raw.writableEnded) {
      deps.reply.raw.end();
    }
  }
}
