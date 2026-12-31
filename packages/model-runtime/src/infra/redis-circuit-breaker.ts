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

const LUA_CHECK_ALLOW = `
local key = KEYS[1]
local nowMs = tonumber(ARGV[1])
local cooldownMs = tonumber(ARGV[2])
local probeTtlMs = tonumber(ARGV[3])
local state = redis.call('HGET', key, 'state')
if not state or state == 'closed' then
  return 1
end
if state == 'open' then
  local openedAt = tonumber(redis.call('HGET', key, 'openedAtMs') or '0')
  if nowMs - openedAt < cooldownMs then
    return 0
  end
  local probeUntil = tonumber(redis.call('HGET', key, 'probeUntilMs') or '0')
  if probeUntil > nowMs then
    return 0
  end
  redis.call('HSET', key, 'state', 'half_open', 'probeUntilMs', tostring(nowMs + probeTtlMs))
  return 1
end
if state == 'half_open' then
  local probeUntil = tonumber(redis.call('HGET', key, 'probeUntilMs') or '0')
  if probeUntil > nowMs then
    return 0
  end
  redis.call('HSET', key, 'probeUntilMs', tostring(nowMs + probeTtlMs))
  return 1
end
return 1
`;

const LUA_RECORD_FAILURE = `
local key = KEYS[1]
local threshold = tonumber(ARGV[1])
local nowMs = tonumber(ARGV[2])
local windowSec = tonumber(ARGV[3])
local openTtlSec = tonumber(ARGV[4])
local curState = redis.call('HGET', key, 'state')
if curState == 'half_open' then
  redis.call('HSET', key, 'state', 'open', 'openedAtMs', tostring(nowMs), 'probeUntilMs', '0')
  redis.call('EXPIRE', key, openTtlSec)
  return 'open'
end
local failures = redis.call('HINCRBY', key, 'failures', 1)
if failures == 1 then
  redis.call('EXPIRE', key, windowSec)
end
if failures >= threshold then
  redis.call('HSET', key, 'state', 'open', 'openedAtMs', tostring(nowMs), 'probeUntilMs', '0')
  redis.call('EXPIRE', key, openTtlSec)
  return 'open'
end
redis.call('HSET', key, 'state', 'closed')
return 'closed'
`;

const PROBE_LEASE_MS = 15_000;

/**
 * 分布式模型熔断器（Redis Hash: ls:sys:model_runtime:cb:{modelKey}）
 * - 单 Lua 原子状态机：半开态仅放行单探针（CAS probeUntilMs）防惊群；
 * - 固定统计窗口：仅首错设置 EXPIRE，避免慢速偶发失败无限重置 TTL 累积误熔断；
 * - Redis 读取异常时 fail-open 放行并打告警，绝不阻断主推理。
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
      const key = RedisKeys.modelRuntimeCircuitBreaker(modelKey);
      try {
        const allowed = await redis.eval(
          LUA_CHECK_ALLOW,
          1,
          key,
          String(Date.now()),
          String(Math.max(1, cooldownSeconds) * 1000),
          String(PROBE_LEASE_MS),
        );
        return Number(allowed) === 1;
      } catch (err) {
        logger.warn({ modelKey, err }, '熔断器半开准入 Lua 异常，按 fail-open 放行');
        return true;
      }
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
        const threshold = Math.max(1, policy.failureThreshold);
        const windowSec = Math.max(policy.cooldownSeconds * 2, 120);
        const openTtlSec = Math.max(policy.cooldownSeconds * 4, 300);
        const nextState = await redis.eval(
          LUA_RECORD_FAILURE,
          1,
          key,
          String(threshold),
          String(Date.now()),
          String(windowSec),
          String(openTtlSec),
        );
        return nextState === 'open' ? 'open' : 'closed';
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
