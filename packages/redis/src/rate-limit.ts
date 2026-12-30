import type { Redis } from 'ioredis';
import { RedisKeys, type OpsAlertDedupStore } from '@lingshu/shared';

/**
 * 原子固定窗口限流脚本：
 * 单次 EVAL 完成 INCR + TTL 检查；首次递增或异常出现无 TTL 僵尸 Key 时补设 EXPIRE（秒级固定窗口）。
 */
const FIXED_WINDOW_LUA = `
local current = redis.call('INCR', KEYS[1])
local ttlSec = redis.call('TTL', KEYS[1])
if current == 1 or ttlSec < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
  ttlSec = tonumber(ARGV[1])
end
return { current, ttlSec }
`;

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly current: number;
  readonly limit: number;
  readonly remaining: number;
  readonly retryAfterSeconds: number;
}

export interface RedisRateLimiter {
  consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult>;
}

/**
 * 创建基于 Redis Lua 的原子固定窗口限流器。
 */
export function createRedisRateLimiter(redis: Redis): RedisRateLimiter {
  return {
    async consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
      if (!Number.isSafeInteger(limit) || limit < 1) {
        throw new RangeError('限流阈值必须为正整数');
      }
      if (!Number.isSafeInteger(windowSeconds) || windowSeconds < 1) {
        throw new RangeError('限流窗口秒数必须为正整数');
      }

      const raw = (await redis.eval(FIXED_WINDOW_LUA, 1, key, String(windowSeconds))) as [number | string, number | string];
      const current = Number(raw[0]);
      const ttlSec = Math.max(0, Number(raw[1]));
      const allowed = current <= limit;
      const remaining = Math.max(0, limit - current);
      const retryAfterSeconds = allowed ? 0 : Math.max(1, ttlSec);

      return {
        allowed,
        current,
        limit,
        remaining,
        retryAfterSeconds,
      };
    },
  };
}

/**
 * 创建基于 Redis SET NX EX 的运维告警指纹去重器（多进程无状态共享）。
 */
export function createRedisOpsAlertDedupStore(redis: Redis): OpsAlertDedupStore {
  return {
    async tryAcquire(fingerprint: string, ttlSeconds: number): Promise<boolean> {
      const safeTtl = Math.max(1, Math.floor(ttlSeconds));
      const key = RedisKeys.opsAlertDedup(fingerprint);
      const ok = await redis.set(key, '1', 'EX', safeTtl, 'NX');
      return ok === 'OK';
    },
  };
}
