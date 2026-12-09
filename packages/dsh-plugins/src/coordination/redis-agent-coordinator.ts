import type { Redis } from 'ioredis';
import {
  AGENT_KERNEL_INVARIANTS,
  RedisKeys,
  type AgentRunId,
  type SessionId,
  type SessionQueuePolicy,
  type SseEvent,
  type TenantId,
} from '@lingshu/shared';
import type { QueuedMessagePayload } from './coalesce.js';

/**
 * LUA_ACQUIRE_OR_ENQUEUE（F-06 含排队幂等去重）：
 * KEYS[1] = ls:{tenantId}:agent:sess_active:{sessionId}
 * KEYS[2] = ls:{tenantId}:agent:sess_queue:{sessionId}
 * KEYS[3] = ls:{tenantId}:idem:agent_msg:{idempotencyKey}
 * ARGV[1] = candidateRunId
 * ARGV[2] = lockTtlMs (30000)
 * ARGV[3] = policy ('QUEUE_COALESCE' | 'DEBOUNCE_COALESCE' | 'REJECT')
 * ARGV[4] = maxQueueLen (5)
 * ARGV[5] = queuedPayloadJson
 * ARGV[6] = queueTtlMs (600000)
 */
const LUA_ACQUIRE_OR_ENQUEUE = `
local active = redis.call('GET', KEYS[1])
if not active then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', tonumber(ARGV[2]))
  return { 'DISPATCH', ARGV[1] }
end

if ARGV[3] == 'REJECT' then
  return { 'BUSY', active }
end

local dedupOk = redis.call('SET', KEYS[3], active, 'PX', tonumber(ARGV[6]), 'NX')
if not dedupOk then
  local curLen = redis.call('LLEN', KEYS[2])
  return { 'QUEUED_DUPLICATE', active, tostring(curLen) }
end

local qlen = redis.call('LLEN', KEYS[2])
if qlen >= tonumber(ARGV[4]) then
  redis.call('DEL', KEYS[3])
  return { 'QUEUE_FULL', active }
end

local newLen = redis.call('RPUSH', KEYS[2], ARGV[5])
redis.call('PEXPIRE', KEYS[2], tonumber(ARGV[6]))
return { 'QUEUED', active, tostring(newLen) }
`;

/**
 * LUA_FINISH_OR_DEQUEUE：
 * 原子校验写锁归属并在队列非空时原地将写锁交接给 nextRunId，彻底封死「查队列+释锁」竞态。
 */
const LUA_FINISH_OR_DEQUEUE = `
local active = redis.call('GET', KEYS[1])
if active ~= ARGV[1] then
  return { 'LOCK_MISMATCH' }
end

if ARGV[4] == '1' then
  redis.call('DEL', KEYS[2])
  redis.call('DEL', KEYS[1])
  return { 'RELEASED' }
end

local qlen = redis.call('LLEN', KEYS[2])
if qlen > 0 then
  local items = redis.call('LRANGE', KEYS[2], 0, -1)
  redis.call('DEL', KEYS[2])
  redis.call('SET', KEYS[1], ARGV[2], 'PX', tonumber(ARGV[3]))
  local res = { 'COALESCE_NEXT', ARGV[2] }
  for i = 1, #items do
    res[#res + 1] = items[i]
  end
  return res
end

redis.call('DEL', KEYS[1])
return { 'RELEASED' }
`;

/**
 * LUA_ACQUIRE_CONCURRENCY：
 * 租户级 ZSET 并发槽（自动清理过期僵尸槽，防止 Worker kill -9 永久占槽）。
 */
const LUA_ACQUIRE_CONCURRENCY = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[2]))
local current = redis.call('ZCARD', KEYS[1])
if current >= tonumber(ARGV[4]) then
  return 0
end
redis.call('ZADD', KEYS[1], tonumber(ARGV[2]) + tonumber(ARGV[3]), ARGV[1])
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[3]) * 4)
return 1
`;

/**
 * LUA_SWAP_CONCURRENCY：
 * Coalesce 原地切换 runId，不额外占槽且防其他请求插队。
 */
const LUA_SWAP_CONCURRENCY = `
redis.call('ZREM', KEYS[1], ARGV[1])
redis.call('ZADD', KEYS[1], tonumber(ARGV[3]), ARGV[2])
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[4]) * 4)
return 1
`;

/**
 * LUA_RENEW_LOCK_AND_CONCURRENCY：
 * Watchdog 同步续期会话写锁与租户并发槽，若写锁已易主返回 0。
 */
const LUA_RENEW_LOCK_AND_CONCURRENCY = `
local active = redis.call('GET', KEYS[1])
if active ~= ARGV[1] then
  return 0
end
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[2]))
redis.call('ZADD', KEYS[2], tonumber(ARGV[3]), ARGV[1])
redis.call('PEXPIRE', KEYS[2], tonumber(ARGV[2]) * 4)
return 1
`;

/**
 * LUA_RELEASE_LOCK_IF_OWNER：
 * 原子比较并删除会话写锁，消除 GET + DEL 间的 TOCTOU 误删窗口。
 */
const LUA_RELEASE_LOCK_IF_OWNER = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

export type AcquireOrEnqueueResult =
  | { readonly outcome: 'DISPATCH'; readonly runId: AgentRunId }
  | { readonly outcome: 'QUEUED'; readonly activeRunId: AgentRunId; readonly queuePosition: number }
  | { readonly outcome: 'QUEUED_DUPLICATE'; readonly activeRunId: AgentRunId; readonly queuePosition: number }
  | { readonly outcome: 'BUSY'; readonly activeRunId: AgentRunId }
  | { readonly outcome: 'QUEUE_FULL'; readonly activeRunId: AgentRunId };

export type FinishOrDequeueResult =
  | { readonly outcome: 'LOCK_MISMATCH' }
  | { readonly outcome: 'RELEASED' }
  | {
      readonly outcome: 'COALESCE_NEXT';
      readonly nextRunId: AgentRunId;
      readonly items: readonly QueuedMessagePayload[];
    };

export interface RedisAgentCoordinator {
  acquireOrEnqueue(input: {
    readonly tenantId: TenantId;
    readonly sessionId: SessionId;
    readonly candidateRunId: AgentRunId;
    readonly policy: SessionQueuePolicy;
    readonly payload: QueuedMessagePayload;
    readonly lockTtlMs?: number;
  }): Promise<AcquireOrEnqueueResult>;

  finishOrDequeue(input: {
    readonly tenantId: TenantId;
    readonly sessionId: SessionId;
    readonly currentRunId: AgentRunId;
    readonly nextRunId: AgentRunId;
    readonly skipDequeue?: boolean;
    readonly lockTtlMs?: number;
  }): Promise<FinishOrDequeueResult>;

  acquireConcurrencySlot(input: {
    readonly tenantId: TenantId;
    readonly runId: AgentRunId;
    readonly limit: number;
    readonly leaseMs?: number;
    readonly nowMs?: number;
  }): Promise<boolean>;

  swapConcurrencySlot(input: {
    readonly tenantId: TenantId;
    readonly oldRunId: AgentRunId;
    readonly nextRunId: AgentRunId;
    readonly leaseMs?: number;
    readonly nowMs?: number;
  }): Promise<void>;

  releaseConcurrencySlot(tenantId: TenantId, runId: AgentRunId): Promise<void>;

  renewLockAndSlot(input: {
    readonly tenantId: TenantId;
    readonly sessionId: SessionId;
    readonly runId: AgentRunId;
    readonly leaseMs?: number;
    readonly nowMs?: number;
  }): Promise<boolean>;

  verifySessionLockOwner(tenantId: TenantId, sessionId: SessionId, runId: AgentRunId): Promise<boolean>;

  /** F-02：停机转派失败时将已弹出队列项按原序回填队头并释放锁/槽，杜绝丢消息 */
  requeueHeadAndRelease(input: {
    readonly tenantId: TenantId;
    readonly sessionId: SessionId;
    readonly lockOwnerRunId: AgentRunId;
    readonly items: readonly QueuedMessagePayload[];
  }): Promise<void>;

  /** 主动 Abort：清空会话待执行队列 + 写取消 Key + 广播 Pub/Sub */
  requestCancel(input: {
    readonly tenantId: TenantId;
    readonly sessionId: SessionId;
    readonly runId: AgentRunId;
  }): Promise<void>;

  isCancelled(tenantId: TenantId, runId: AgentRunId): Promise<boolean>;

  /** 写入单帧 SSE 至 Redis Stream 并滑动刷新运行期 TTL */
  appendStreamEvent(input: {
    readonly tenantId: TenantId;
    readonly runId: AgentRunId;
    readonly event: Omit<SseEvent, 'id'>;
    readonly maxLen?: number;
    readonly ttlSeconds?: number;
  }): Promise<string>;

  refreshStreamTtl(tenantId: TenantId, runId: AgentRunId, ttlSeconds: number): Promise<void>;
}

export function createRedisAgentCoordinator(redis: Redis): RedisAgentCoordinator {
  return {
    async acquireOrEnqueue(input) {
      const lockKey = RedisKeys.agentSessionActive(input.tenantId, input.sessionId);
      const queueKey = RedisKeys.agentSessionQueue(input.tenantId, input.sessionId);
      const idempKey = RedisKeys.idempotency(input.tenantId, 'agent_msg', input.payload.idempotencyKey);
      const lockTtlMs = input.lockTtlMs ?? AGENT_KERNEL_INVARIANTS.SESSION_LOCK_TTL_MS;

      const raw = (await redis.eval(
        LUA_ACQUIRE_OR_ENQUEUE,
        3,
        lockKey,
        queueKey,
        idempKey,
        input.candidateRunId,
        String(lockTtlMs),
        input.policy,
        String(AGENT_KERNEL_INVARIANTS.SESSION_QUEUE_MAX_LENGTH),
        JSON.stringify(input.payload),
        String(AGENT_KERNEL_INVARIANTS.SESSION_QUEUE_TTL_MS),
      )) as string[];

      const status = raw[0];
      if (status === 'DISPATCH') {
        return { outcome: 'DISPATCH', runId: raw[1] as AgentRunId };
      }
      if (status === 'QUEUED') {
        return {
          outcome: 'QUEUED',
          activeRunId: raw[1] as AgentRunId,
          queuePosition: Number(raw[2] ?? '1'),
        };
      }
      if (status === 'QUEUED_DUPLICATE') {
        return {
          outcome: 'QUEUED_DUPLICATE',
          activeRunId: raw[1] as AgentRunId,
          queuePosition: Math.max(1, Number(raw[2] ?? '1')),
        };
      }
      if (status === 'QUEUE_FULL') {
        return { outcome: 'QUEUE_FULL', activeRunId: raw[1] as AgentRunId };
      }
      return { outcome: 'BUSY', activeRunId: raw[1] as AgentRunId };
    },

    async finishOrDequeue(input) {
      const lockKey = RedisKeys.agentSessionActive(input.tenantId, input.sessionId);
      const queueKey = RedisKeys.agentSessionQueue(input.tenantId, input.sessionId);
      const lockTtlMs = input.lockTtlMs ?? AGENT_KERNEL_INVARIANTS.SESSION_LOCK_TTL_MS;

      const raw = (await redis.eval(
        LUA_FINISH_OR_DEQUEUE,
        2,
        lockKey,
        queueKey,
        input.currentRunId,
        input.nextRunId,
        String(lockTtlMs),
        input.skipDequeue ? '1' : '0',
      )) as string[];

      if (raw[0] === 'LOCK_MISMATCH') {
        return { outcome: 'LOCK_MISMATCH' };
      }
      if (raw[0] === 'COALESCE_NEXT') {
        const items = raw.slice(2).map((json) => JSON.parse(json) as QueuedMessagePayload);
        return {
          outcome: 'COALESCE_NEXT',
          nextRunId: raw[1] as AgentRunId,
          items,
        };
      }
      return { outcome: 'RELEASED' };
    },

    async acquireConcurrencySlot(input) {
      const concKey = RedisKeys.agentTenantConcurrency(input.tenantId);
      const nowMs = input.nowMs ?? Date.now();
      const leaseMs = input.leaseMs ?? AGENT_KERNEL_INVARIANTS.SESSION_LOCK_TTL_MS;
      const limit = Math.max(1, Math.trunc(input.limit));
      const res = await redis.eval(
        LUA_ACQUIRE_CONCURRENCY,
        1,
        concKey,
        input.runId,
        String(nowMs),
        String(leaseMs),
        String(limit),
      );
      return Number(res) === 1;
    },

    async swapConcurrencySlot(input) {
      const concKey = RedisKeys.agentTenantConcurrency(input.tenantId);
      const leaseMs = input.leaseMs ?? AGENT_KERNEL_INVARIANTS.SESSION_LOCK_TTL_MS;
      const expiresAtMs = (input.nowMs ?? Date.now()) + leaseMs;
      await redis.eval(
        LUA_SWAP_CONCURRENCY,
        1,
        concKey,
        input.oldRunId,
        input.nextRunId,
        String(expiresAtMs),
        String(leaseMs),
      );
    },

    async releaseConcurrencySlot(tenantId, runId) {
      await redis.zrem(RedisKeys.agentTenantConcurrency(tenantId), runId);
    },

    async renewLockAndSlot(input) {
      const lockKey = RedisKeys.agentSessionActive(input.tenantId, input.sessionId);
      const concKey = RedisKeys.agentTenantConcurrency(input.tenantId);
      const leaseMs = input.leaseMs ?? AGENT_KERNEL_INVARIANTS.SESSION_LOCK_TTL_MS;
      const expiresAtMs = (input.nowMs ?? Date.now()) + leaseMs;
      const res = await redis.eval(
        LUA_RENEW_LOCK_AND_CONCURRENCY,
        2,
        lockKey,
        concKey,
        input.runId,
        String(leaseMs),
        String(expiresAtMs),
      );
      return Number(res) === 1;
    },

    async verifySessionLockOwner(tenantId, sessionId, runId) {
      const owner = await redis.get(RedisKeys.agentSessionActive(tenantId, sessionId));
      return owner === runId;
    },

    async requeueHeadAndRelease(input) {
      const lockKey = RedisKeys.agentSessionActive(input.tenantId, input.sessionId);
      const queueKey = RedisKeys.agentSessionQueue(input.tenantId, input.sessionId);
      const concKey = RedisKeys.agentTenantConcurrency(input.tenantId);
      if (input.items.length > 0) {
        // 逆序 LPUSH 保证原始入队顺序不变
        const serialized = [...input.items].reverse().map((item) => JSON.stringify(item));
        await redis.lpush(queueKey, ...serialized);
        await redis.pexpire(queueKey, AGENT_KERNEL_INVARIANTS.SESSION_QUEUE_TTL_MS);
      }
      await redis.zrem(concKey, input.lockOwnerRunId);
      await redis.eval(LUA_RELEASE_LOCK_IF_OWNER, 1, lockKey, input.lockOwnerRunId);
    },

    async requestCancel(input) {
      const queueKey = RedisKeys.agentSessionQueue(input.tenantId, input.sessionId);
      const cancelKey = RedisKeys.agentRunCancelKey(input.tenantId, input.runId);
      const cancelCh = RedisKeys.agentRunCancelChannel(input.tenantId, input.runId);
      await redis
        .multi()
        .del(queueKey)
        .set(cancelKey, '1', 'EX', AGENT_KERNEL_INVARIANTS.CANCEL_KEY_TTL_SECONDS)
        .publish(cancelCh, input.runId)
        .exec();
    },

    async isCancelled(tenantId, runId) {
      const val = await redis.get(RedisKeys.agentRunCancelKey(tenantId, runId));
      return val === '1';
    },

    async appendStreamEvent(input) {
      const streamKey = RedisKeys.agentRunStream(input.tenantId, input.runId);
      const maxLen = input.maxLen ?? 2000;
      const ttlSeconds = input.ttlSeconds ?? 900;
      const entryId = (await redis.xadd(
        streamKey,
        'MAXLEN',
        '~',
        String(maxLen),
        '*',
        'event',
        input.event.event,
        'data',
        JSON.stringify(input.event.data),
      )) as string;
      await redis.expire(streamKey, ttlSeconds);
      return entryId;
    },

    async refreshStreamTtl(tenantId, runId, ttlSeconds) {
      await redis.expire(RedisKeys.agentRunStream(tenantId, runId), ttlSeconds);
    },
  };
}
