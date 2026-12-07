import type { Redis } from 'ioredis';
import {
  AppError,
  RedisKeys,
  createLogger,
  type ModelResourcePool,
  type TenantId,
} from '@lingshu/shared';
import type { RateLimitConfig } from '../types.js';

const logger = createLogger('model-runtime:rate-limiter');

/**
 * 原子 Lua 脚本：
 * 1. 先清理 ZSET 中已过期的并发租约成员（防进程 OOM 崩溃导致并发槽永久泄漏）；
 * 2. 校验并发数、分钟 RPM、分钟 TPM；
 * 3. 全部通过后写入当前 invocationId 租约（score = expireAtMs）并递增 RPM/TPM，设置兜底 TTL。
 * 返回值：0=通过，1=并发超限，2=RPM 超限，3=TPM 超限
 */
const ACQUIRE_LUA = `
local concKey = KEYS[1]
local rpmKey  = KEYS[2]
local tpmKey  = KEYS[3]

local nowMs        = tonumber(ARGV[1])
local expireAtMs   = tonumber(ARGV[2])
local invocationId = ARGV[3]
local maxConc      = tonumber(ARGV[4])
local maxRpm       = tonumber(ARGV[5])
local maxTpm       = tonumber(ARGV[6])
local estTokens    = tonumber(ARGV[7])

redis.call('ZREMRANGEBYSCORE', concKey, '-inf', nowMs)
local curConc = redis.call('ZCARD', concKey)
if curConc >= maxConc then
  return 1
end

local curRpm = tonumber(redis.call('GET', rpmKey) or '0')
if curRpm >= maxRpm then
  return 2
end

local curTpm = tonumber(redis.call('GET', tpmKey) or '0')
if curTpm + estTokens > maxTpm then
  return 3
end

redis.call('ZADD', concKey, expireAtMs, invocationId)
local ttlSec = math.max(300, math.ceil((expireAtMs - nowMs) / 1000) + 60)
redis.call('EXPIRE', concKey, ttlSec)

local nextRpm = redis.call('INCR', rpmKey)
if nextRpm == 1 then redis.call('EXPIRE', rpmKey, 120) end

local nextTpm = redis.call('INCRBY', tpmKey, estTokens)
if nextTpm == estTokens then redis.call('EXPIRE', tpmKey, 120) end

return 0
`;

function currentMinuteKey(now: Date = new Date()): string {
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(now.getUTCDate()).padStart(2, '0');
  const hh = String(now.getUTCHours()).padStart(2, '0');
  const min = String(now.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}${mm}${dd}${hh}${min}`;
}

export interface ModelRateLimiter {
  acquireOrThrow(input: {
    readonly tenantId: TenantId;
    readonly pool: ModelResourcePool;
    readonly invocationId: string;
    readonly limits: RateLimitConfig;
    readonly leaseTtlMs: number;
    readonly estimatedTokens: number;
  }): Promise<void>;

  release(tenantId: TenantId, pool: ModelResourcePool, invocationId: string): Promise<void>;
}

export function createRedisRateLimiter(redis: Redis): ModelRateLimiter {
  return {
    async acquireOrThrow(input) {
      const minuteKey = currentMinuteKey();
      const concKey = RedisKeys.modelRuntimeConcurrency(input.tenantId, input.pool);
      const rpmKey = RedisKeys.modelRuntimeRpm(input.tenantId, input.pool, minuteKey);
      const tpmKey = RedisKeys.modelRuntimeTpm(input.tenantId, input.pool, minuteKey);
      const nowMs = Date.now();
      const expireAtMs = nowMs + Math.max(input.leaseTtlMs, 60_000);

      let code: number;
      try {
        const res = await redis.eval(
          ACQUIRE_LUA,
          3,
          concKey,
          rpmKey,
          tpmKey,
          String(nowMs),
          String(expireAtMs),
          input.invocationId,
          String(Math.max(1, input.limits.maxConcurrency)),
          String(Math.max(1, input.limits.rpmLimit)),
          String(Math.max(100, input.limits.tpmLimit)),
          String(Math.max(1, Math.trunc(input.estimatedTokens))),
        );
        code = Number(res);
      } catch (err) {
        // Redis 瞬时抖动降级放行并告警，避免单点 Redis 异常导致全平台推理不可用
        logger.warn({ tenantId: input.tenantId, pool: input.pool, err }, '限流器 Redis 异常，短时降级放行');
        return;
      }

      if (code === 1) {
        throw AppError.of({
          code: 'MODEL_RATE_LIMITED',
          httpStatus: 429,
          message: '当前并发请求数已达上限，请稍后再试',
          retryable: true,
        });
      }
      if (code === 2) {
        throw AppError.of({
          code: 'MODEL_RATE_LIMITED',
          httpStatus: 429,
          message: '当前每分钟模型请求次数已达上限，请稍后再试',
          retryable: true,
        });
      }
      if (code === 3) {
        throw AppError.of({
          code: 'MODEL_RATE_LIMITED',
          httpStatus: 429,
          message: '当前每分钟模型 Token 吞吐量已达上限，请稍后再试',
          retryable: true,
        });
      }
    },

    async release(tenantId, pool, invocationId) {
      const concKey = RedisKeys.modelRuntimeConcurrency(tenantId, pool);
      try {
        await redis.zrem(concKey, invocationId);
      } catch (err) {
        logger.warn({ tenantId, pool, invocationId, err }, '释放并发槽位失败（将由租约自动过期回收）');
      }
    },
  };
}
