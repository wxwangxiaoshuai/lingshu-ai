import type { Redis } from 'ioredis';
import {
  AGENT_DURABLE_INVARIANTS,
  AGENT_KERNEL_INVARIANTS,
  RedisKeys,
  type AgentRunId,
  type AgentTurnControlSignal,
  type AgentTurnId,
  type SessionId,
  type SessionLivePreviewFrame,
  type TenantId,
} from '@lingshu/shared';
import type { RunCancelReason } from '../core/hitl-types.js';
import { LUA_ACQUIRE_CONCURRENCY, LUA_RENEW_CONCURRENCY_SLOT } from './lua-scripts.js';

/**
 * L1+L2 Redis 实时协调器（CHG-02 / BR-08）：
 * - 已彻底移除 Redis 会话写锁与 COALESCE_NEXT 临时排队（全面由 PG agent_turns 承载）；
 * - 仅保留租户并发槽限流、SSE 实时流、Cancel 信号广播与 Turn 唤醒通知。
 */
export interface RedisAgentCoordinator {
  acquireConcurrencySlot(input: {
    readonly tenantId: TenantId;
    readonly runId: AgentRunId;
    readonly limit: number;
    readonly leaseMs?: number;
    readonly nowMs?: number;
  }): Promise<boolean>;

  releaseConcurrencySlot(tenantId: TenantId, runId: AgentRunId): Promise<void>;

  renewLockAndSlot(input: {
    readonly tenantId: TenantId;
    readonly sessionId: SessionId;
    readonly runId: AgentRunId;
    readonly leaseMs?: number;
    readonly nowMs?: number;
  }): Promise<boolean>;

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

  /** 发布轻量 Turn 唤醒提示（丢消息由 Worker 2.5s PG 兜底轮询保障） */
  publishTurnWake(turnId: string): Promise<void>;

  /** 发布运行中 Turn 实时控制通知（CANCEL / PAUSE / STEER） */
  publishTurnControl(
    tenantId: TenantId,
    turnId: AgentTurnId,
    signal: AgentTurnControlSignal,
  ): Promise<void>;

  /** 发布 Session 级事实事件提交唤醒信号（仅传 lastSeq，网关按 seq > cursor 追平 PG） */
  publishSessionCommitted(tenantId: TenantId, sessionId: SessionId, lastSeq: number): Promise<void>;

  /** 发布 Session 级流式预览帧（纯内存广播，不写 PG、不带 seq） */
  publishSessionLivePreview(
    tenantId: TenantId,
    sessionId: SessionId,
    frame: SessionLivePreviewFrame,
  ): Promise<void>;
}

export function createRedisAgentCoordinator(redis: Redis): RedisAgentCoordinator {
  return {
    async acquireConcurrencySlot(input) {
      const concKey = RedisKeys.agentTenantConcurrency(input.tenantId);
      const nowMs = input.nowMs ?? Date.now();
      const leaseMs = input.leaseMs ?? AGENT_DURABLE_INVARIANTS.LEASE_TTL_MS;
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

    async releaseConcurrencySlot(tenantId, runId) {
      await redis.zrem(RedisKeys.agentTenantConcurrency(tenantId), runId);
    },

    async renewLockAndSlot(input) {
      const concKey = RedisKeys.agentTenantConcurrency(input.tenantId);
      const leaseMs = input.leaseMs ?? AGENT_DURABLE_INVARIANTS.LEASE_TTL_MS;
      const expiresAtMs = (input.nowMs ?? Date.now()) + leaseMs;
      const res = await redis.eval(
        LUA_RENEW_CONCURRENCY_SLOT,
        1,
        concKey,
        input.runId,
        String(expiresAtMs),
        String(leaseMs),
      );
      return Number(res) === 1;
    },

    async requestCancel(input) {
      const cancelKey = RedisKeys.tenant(input.tenantId, 'agent', `run_cancel:${input.runId}`);
      await redis.set(cancelKey, 'USER_ABORTED', 'EX', AGENT_KERNEL_INVARIANTS.CANCEL_KEY_TTL_SECONDS);
    },

    async requestAdminKill(input) {
      const cancelKey = RedisKeys.tenant(input.tenantId, 'agent', `run_cancel:${input.runId}`);
      await redis.set(cancelKey, 'ADMIN_KILLED', 'EX', AGENT_KERNEL_INVARIANTS.CANCEL_KEY_TTL_SECONDS);
    },

    async getCancelReason(tenantId, runId) {
      const val = await redis.get(RedisKeys.tenant(tenantId, 'agent', `run_cancel:${runId}`));
      if (!val) return null;
      return val === 'ADMIN_KILLED' ? 'ADMIN_KILLED' : 'USER_ABORTED';
    },

    async isCancelled(tenantId, runId) {
      return (await this.getCancelReason(tenantId, runId)) !== null;
    },

    async publishTurnWake(turnId) {
      await redis.publish(RedisKeys.agentTurnWakeChannel(), turnId);
    },

    async publishTurnControl(tenantId, turnId, signal) {
      await redis.publish(RedisKeys.agentTurnControlChannel(tenantId, turnId), JSON.stringify(signal));
    },

    async publishSessionCommitted(tenantId, sessionId, lastSeq) {
      await redis.publish(RedisKeys.agentSessionCommittedChannel(tenantId, sessionId), String(lastSeq));
    },

    async publishSessionLivePreview(tenantId, sessionId, frame) {
      await redis.publish(RedisKeys.agentSessionLiveChannel(tenantId, sessionId), JSON.stringify(frame));
    },
  };
}
