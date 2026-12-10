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
import type { RunCancelReason } from '../core/hitl-types.js';
import type { QueuedMessagePayload } from './coalesce.js';
import {
  LUA_ACQUIRE_CONCURRENCY,
  LUA_ACQUIRE_OR_ENQUEUE,
  LUA_FINISH_OR_DEQUEUE,
  LUA_RELEASE_LOCK_IF_OWNER,
  LUA_RENEW_LOCK_AND_CONCURRENCY,
  LUA_SWAP_CONCURRENCY,
} from './lua-scripts.js';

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

  /** H-04：原子比较并释放会话写锁，用于 Worker 异常 catch 兜底止损 */
  releaseLockIfOwner(tenantId: TenantId, sessionId: SessionId, runId: AgentRunId): Promise<boolean>;

  renewLockAndSlot(input: {
    readonly tenantId: TenantId;
    readonly sessionId: SessionId;
    readonly runId: AgentRunId;
    readonly leaseMs?: number;
    readonly nowMs?: number;
  }): Promise<boolean>;

  verifySessionLockOwner(tenantId: TenantId, sessionId: SessionId, runId: AgentRunId): Promise<boolean>;

  requeueHeadAndRelease(input: {
    readonly tenantId: TenantId;
    readonly sessionId: SessionId;
    readonly lockOwnerRunId: AgentRunId;
    readonly items: readonly QueuedMessagePayload[];
  }): Promise<void>;

  requestCancel(input: {
    readonly tenantId: TenantId;
    readonly sessionId: SessionId;
    readonly runId: AgentRunId;
  }): Promise<void>;

  requestAdminKill(input: {
    readonly tenantId: TenantId;
    readonly sessionId: SessionId;
    readonly runId: AgentRunId;
  }): Promise<void>;

  getCancelReason(tenantId: TenantId, runId: AgentRunId): Promise<RunCancelReason | null>;

  isCancelled(tenantId: TenantId, runId: AgentRunId): Promise<boolean>;

  /** H-11：单 Pipeline 执行 XADD + EXPIRE + PUBLISH stream_notify 唤醒共享 SSE Hub */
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
        LUA_ACQUIRE_OR_ENQUEUE, 3, lockKey, queueKey, idempKey,
        input.candidateRunId, String(lockTtlMs), input.policy,
        String(AGENT_KERNEL_INVARIANTS.SESSION_QUEUE_MAX_LENGTH),
        JSON.stringify(input.payload), String(AGENT_KERNEL_INVARIANTS.SESSION_QUEUE_TTL_MS),
      )) as string[];

      const status = raw[0];
      if (status === 'DISPATCH') return { outcome: 'DISPATCH', runId: raw[1] as AgentRunId };
      if (status === 'QUEUED') {
        return { outcome: 'QUEUED', activeRunId: raw[1] as AgentRunId, queuePosition: Number(raw[2] ?? '1') };
      }
      if (status === 'QUEUED_DUPLICATE') {
        return { outcome: 'QUEUED_DUPLICATE', activeRunId: raw[1] as AgentRunId, queuePosition: Math.max(1, Number(raw[2] ?? '1')) };
      }
      if (status === 'QUEUE_FULL') return { outcome: 'QUEUE_FULL', activeRunId: raw[1] as AgentRunId };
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

      if (raw[0] === 'LOCK_MISMATCH') return { outcome: 'LOCK_MISMATCH' };
      if (raw[0] === 'COALESCE_NEXT') {
        const items = raw.slice(2).map((json) => JSON.parse(json) as QueuedMessagePayload);
        return { outcome: 'COALESCE_NEXT', nextRunId: raw[1] as AgentRunId, items };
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

    async releaseLockIfOwner(tenantId, sessionId, runId) {
      const lockKey = RedisKeys.agentSessionActive(tenantId, sessionId);
      const res = await redis.eval(LUA_RELEASE_LOCK_IF_OWNER, 1, lockKey, runId);
      return Number(res) === 1;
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
        .set(cancelKey, 'USER_ABORTED', 'EX', AGENT_KERNEL_INVARIANTS.CANCEL_KEY_TTL_SECONDS)
        .publish(cancelCh, 'USER_ABORTED')
        .exec();
    },

    async requestAdminKill(input) {
      const queueKey = RedisKeys.agentSessionQueue(input.tenantId, input.sessionId);
      const cancelKey = RedisKeys.agentRunCancelKey(input.tenantId, input.runId);
      const cancelCh = RedisKeys.agentRunCancelChannel(input.tenantId, input.runId);
      await redis
        .multi()
        .del(queueKey)
        .set(cancelKey, 'ADMIN_KILLED', 'EX', AGENT_KERNEL_INVARIANTS.CANCEL_KEY_TTL_SECONDS)
        .publish(cancelCh, 'ADMIN_KILLED')
        .exec();
    },

    async getCancelReason(tenantId, runId) {
      const val = await redis.get(RedisKeys.agentRunCancelKey(tenantId, runId));
      if (!val) return null;
      return val === 'ADMIN_KILLED' ? 'ADMIN_KILLED' : 'USER_ABORTED';
    },

    async isCancelled(tenantId, runId) {
      return (await this.getCancelReason(tenantId, runId)) !== null;
    },

    async appendStreamEvent(input) {
      const streamKey = RedisKeys.agentRunStream(input.tenantId, input.runId);
      const notifyChannel = RedisKeys.agentRunStreamNotify(input.tenantId, input.runId);
      const maxLen = input.maxLen ?? 2000;
      const ttlSeconds = input.ttlSeconds ?? 900;

      // H-11：单 Pipeline 原子批次提交 XADD + EXPIRE + PUBLISH 唤醒通知，零额外 RTT
      const results = await redis
        .pipeline()
        .xadd(
          streamKey,
          'MAXLEN',
          '~',
          String(maxLen),
          '*',
          'event',
          input.event.event,
          'data',
          JSON.stringify(input.event.data),
        )
        .expire(streamKey, ttlSeconds)
        .publish(notifyChannel, '1')
        .exec();

      const xaddTuple = results?.[0];
      if (!xaddTuple || xaddTuple[0]) {
        throw xaddTuple?.[0] ?? new Error('Redis Stream XADD 写入失败');
      }
      return String(xaddTuple[1]);
    },

    async refreshStreamTtl(tenantId, runId, ttlSeconds) {
      await redis.expire(RedisKeys.agentRunStream(tenantId, runId), ttlSeconds);
    },
  };
}
