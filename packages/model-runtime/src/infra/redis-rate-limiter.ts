import { acquireModelSlot, type LockHandle } from '@lingshu/redis';
import type { Redis } from 'ioredis';
import {
  RedisKeys,
  createLogger,
  type ModelResourcePool,
  type TenantId,
} from '@lingshu/shared';
import type { RateLimitConfig } from '../types.js';

const logger = createLogger('model-runtime:rate-limiter');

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
    readonly persistent?: boolean;
    readonly maxDurationMs?: number;
  }): Promise<LockHandle | void>;

  release(tenantId: TenantId, pool: ModelResourcePool, invocationId: string): Promise<void>;
}

export function createRedisRateLimiter(redis: Redis): ModelRateLimiter {
  return {
    async acquireOrThrow(input) {
      return acquireModelSlot(redis, {
        tenantId: input.tenantId, pool: input.pool, minute: currentMinuteKey(),
        limit: Math.max(1, input.limits.maxConcurrency),
        rpm: Math.max(1, input.limits.rpmLimit),
        tpm: Math.max(100, input.limits.tpmLimit),
        tokens: Math.max(1, Math.trunc(input.estimatedTokens)),
        ttlMs: Math.max(input.leaseTtlMs, 60_000),
        maxDurationMs: input.maxDurationMs,
        persistentJobId: input.persistent ? input.invocationId : undefined,
      }, logger);
    },

    async release(tenantId, pool, invocationId) {
      const concKey = RedisKeys.modelRuntimeConcurrency(tenantId, pool);
      try {
        await redis.zrem(concKey, invocationId);
      } catch {
        logger.warn({ tenantId, pool }, '释放并发槽位失败（将由租约自动过期回收）');
      }
    },
  };
}
