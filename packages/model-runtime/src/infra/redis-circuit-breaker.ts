import type { Redis } from 'ioredis';
import {
  RedisKeys,
  createLogger,
  type CircuitBreakerState,
} from '@lingshu/shared';

const logger = createLogger('model-runtime:circuit-breaker');

export interface CircuitPolicy {
  readonly failureThreshold: number;
  readonly cooldownSeconds: number;
}

export interface CircuitSnapshot {
  readonly state: CircuitBreakerState;
  readonly failures: number;
  readonly openedAtMs: number | null;
}

export interface ModelCircuitBreaker {
  getState(modelKey: string, cooldownSeconds?: number): Promise<CircuitSnapshot>;
  isAllowingTraffic(modelKey: string, cooldownSeconds: number): Promise<boolean>;
  recordSuccess(modelKey: string): Promise<void>;
  recordFailure(modelKey: string, policy: CircuitPolicy): Promise<CircuitBreakerState>;
  resetModels(modelKeys: readonly string[]): Promise<void>;
}

/**
 * 分布式模型熔断器（Redis Hash: ls:sys:model_runtime:cb:{modelKey}）
 * Redis 读取异常时 fail-open 放行并打告警，绝不阻断主推理。
 */
export function createRedisCircuitBreaker(redis: Redis): ModelCircuitBreaker {
  return {
    async getState(modelKey, cooldownSeconds = 60): Promise<CircuitSnapshot> {
      try {
        const data = await redis.hgetall(RedisKeys.modelRuntimeCircuitBreaker(modelKey));
        if (!data || Object.keys(data).length === 0) {
          return { state: 'closed', failures: 0, openedAtMs: null };
        }
        const rawState = (data['state'] as CircuitBreakerState | undefined) ?? 'closed';
        const failures = Number(data['failures'] ?? 0);
        const openedAtMs = data['openedAtMs'] ? Number(data['openedAtMs']) : null;

        if (rawState === 'open' && openedAtMs !== null) {
          if (Date.now() - openedAtMs >= cooldownSeconds * 1000) {
            return { state: 'half_open', failures, openedAtMs };
          }
        }
        return { state: rawState, failures, openedAtMs };
      } catch (err) {
        logger.warn({ modelKey, err }, '熔断器 Redis 读取异常，按 closed fail-open 放行');
        return { state: 'closed', failures: 0, openedAtMs: null };
      }
    },

    async isAllowingTraffic(modelKey, cooldownSeconds): Promise<boolean> {
      const snap = await this.getState(modelKey, cooldownSeconds);
      return snap.state !== 'open';
    },

    async recordSuccess(modelKey): Promise<void> {
      try {
        await redis.del(RedisKeys.modelRuntimeCircuitBreaker(modelKey));
      } catch (err) {
        logger.warn({ modelKey, err }, '熔断器重置失败');
      }
    },

    async recordFailure(modelKey, policy): Promise<CircuitBreakerState> {
      const key = RedisKeys.modelRuntimeCircuitBreaker(modelKey);
      try {
        const failures = await redis.hincrby(key, 'failures', 1);
        const threshold = Math.max(1, policy.failureThreshold);
        const nextState: CircuitBreakerState = failures >= threshold ? 'open' : 'closed';
        const fields: Record<string, string> = { state: nextState };
        if (nextState === 'open') {
          fields['openedAtMs'] = String(Date.now());
        }
        await redis.hset(key, fields);
        await redis.expire(key, Math.max(policy.cooldownSeconds * 4, 300));
        return nextState;
      } catch (err) {
        logger.warn({ modelKey, err }, '熔断器记录失败异常');
        return 'closed';
      }
    },

    async resetModels(modelKeys): Promise<void> {
      if (modelKeys.length === 0) return;
      try {
        const keys = modelKeys.map((mk) => RedisKeys.modelRuntimeCircuitBreaker(mk));
        await redis.del(...keys);
      } catch (err) {
        logger.warn({ modelKeys, err }, '人工重置熔断状态失败');
      }
    },
  };
}
