import type { Redis } from 'ioredis';
import {
  AppError,
  RedisKeys,
  type AgentCircuitBreakerTarget,
  type TenantId,
} from '@lingshu/shared';

export interface CircuitBreakerState {
  readonly targetType: AgentCircuitBreakerTarget;
  readonly targetId: string;
  readonly enabled: boolean;
  readonly reason: string;
  readonly updatedBy: string;
  readonly updatedAt: string;
  readonly expiresAt: string | null;
}

export interface AgentCircuitBreaker {
  setSwitch(input: {
    readonly targetType: AgentCircuitBreakerTarget;
    readonly targetId: string;
    readonly enabled: boolean;
    readonly reason: string;
    readonly updatedBy: string;
    readonly ttlSeconds?: number;
  }): Promise<CircuitBreakerState>;

  getSwitch(targetType: AgentCircuitBreakerTarget, targetId: string): Promise<CircuitBreakerState | null>;

  assertNotCircuitOpen(tenantId: TenantId, agentCode: string): Promise<void>;
}

function buildKey(targetType: AgentCircuitBreakerTarget, targetId: string): string {
  return targetType === 'TENANT'
    ? RedisKeys.agentCircuitBreakerTenant(targetId as TenantId)
    : RedisKeys.agentCircuitBreakerPreset(targetId);
}

/** 租户级与数字员工 Preset 级 Redis 实时熔断管理器（<=100ms 全节点生效） */
export function createAgentCircuitBreaker(redis: Redis): AgentCircuitBreaker {
  return {
    async setSwitch(input) {
      const key = buildKey(input.targetType, input.targetId);
      const now = new Date();
      if (!input.enabled) {
        await redis.del(key);
        return {
          targetType: input.targetType,
          targetId: input.targetId,
          enabled: false,
          reason: input.reason,
          updatedBy: input.updatedBy,
          updatedAt: now.toISOString(),
          expiresAt: null,
        };
      }

      const expiresAt = input.ttlSeconds ? new Date(now.getTime() + input.ttlSeconds * 1000).toISOString() : null;
      const payload: CircuitBreakerState = {
        targetType: input.targetType,
        targetId: input.targetId,
        enabled: true,
        reason: input.reason,
        updatedBy: input.updatedBy,
        updatedAt: now.toISOString(),
        expiresAt,
      };
      const serialized = JSON.stringify(payload);
      if (input.ttlSeconds && input.ttlSeconds > 0) {
        await redis.set(key, serialized, 'EX', Math.trunc(input.ttlSeconds));
      } else {
        await redis.set(key, serialized);
      }
      return payload;
    },

    async getSwitch(targetType, targetId) {
      const raw = await redis.get(buildKey(targetType, targetId));
      if (!raw) return null;
      try {
        return JSON.parse(raw) as CircuitBreakerState;
      } catch {
        return null;
      }
    },

    async assertNotCircuitOpen(tenantId, agentCode) {
      const [tenantRaw, presetRaw] = await redis.mget(
        RedisKeys.agentCircuitBreakerTenant(tenantId),
        RedisKeys.agentCircuitBreakerPreset(agentCode),
      );
      if (tenantRaw) {
        let state: Partial<CircuitBreakerState> = {};
        try {
          state = JSON.parse(tenantRaw) as Partial<CircuitBreakerState>;
        } catch {
          // 运维手工写入非 JSON 值时按熔断开启兜底，绝不退化为 500 SyntaxError
        }
        throw AppError.of({
          code: 'AGENT_CIRCUIT_OPEN',
          httpStatus: 503,
          message: state.reason || '当前企业 AI 服务已触发紧急熔断保护，请稍后联系客服',
          meta: { targetType: 'TENANT', targetId: tenantId },
        });
      }
      if (presetRaw) {
        let state: Partial<CircuitBreakerState> = {};
        try {
          state = JSON.parse(presetRaw) as Partial<CircuitBreakerState>;
        } catch {
          // 同上，非 JSON 兜底按熔断开启处理
        }
        throw AppError.of({
          code: 'AGENT_CIRCUIT_OPEN',
          httpStatus: 503,
          message: state.reason || `数字员工 ${agentCode} 已临时熔断维护，请稍后再试`,
          meta: { targetType: 'AGENT_PRESET', targetId: agentCode },
        });
      }
    },
  };
}
