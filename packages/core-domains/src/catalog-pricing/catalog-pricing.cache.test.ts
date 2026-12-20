import { describe, expect, it, vi } from 'vitest';
import type { RedisHandle } from '@lingshu/redis';
import { createLogger } from '@lingshu/shared';
import { createRedisCatalogPricingCache } from './catalog-pricing.cache.js';

describe('createRedisCatalogPricingCache (936 P08 BILLING 边界)', () => {
  const logger = createLogger('catalog-pricing-cache-test', 'silent');

  it('Redis 挂起时 25ms 内超时返回 null 回源 PG，del 失败记录 invalidationFailures 且不抛错', async () => {
    const redis = {
      get: vi.fn(() => new Promise<string | null>(() => {})),
      set: vi.fn(async () => 'OK'),
      del: vi.fn(async () => {
        throw new Error('REDIS_DEL_FAILED');
      }),
    } as unknown as RedisHandle['client'];

    const cache = createRedisCatalogPricingCache(redis, logger, { redisTimeoutMs: 25 });

    const started = Date.now();
    const sku = await cache.getSku('PRO');
    const elapsed = Date.now() - started;

    expect(sku).toBeNull();
    expect(elapsed).toBeLessThan(300);

    // 失效失败不得抛错阻断已提交 PG 事务，且必须计入 invalidationFailures
    await expect(cache.invalidateSku('PRO')).resolves.toBeUndefined();
    await expect(cache.invalidateMeter('llm.text')).resolves.toBeUndefined();

    const stats = cache.getStats!();
    expect(stats.sensitivity).toBe('BILLING');
    expect(stats.maxEntries).toBe(0);
    expect(stats.currentSize).toBe(0);
    expect(stats.forcedRefreshes).toBe(1);
    expect(stats.invalidationFailures).toBe(2);
  });
});
