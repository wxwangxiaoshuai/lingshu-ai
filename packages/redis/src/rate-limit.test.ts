import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Redis } from 'ioredis';
import { createLogger, RedisKeys } from '@lingshu/shared';
import { createRedisClient, type RedisHandle } from './client.js';
import { createRedisOpsAlertDedupStore, createRedisRateLimiter } from './rate-limit.js';

const redisUrl = process.env.TEST_REDIS_URL;

describe.skipIf(!redisUrl)('Redis 限流器与运维告警去重器（真机 Redis）', () => {
  let handle: RedisHandle;
  let redis: Redis;
  const createdKeys: string[] = [];

  beforeAll(() => {
    handle = createRedisClient({
      url: redisUrl!,
      purpose: 'general',
      logger: createLogger('redis-rate-limit-test', 'error'),
    });
    redis = handle.client;
  });

  afterAll(async () => {
    if (createdKeys.length > 0) {
      await redis.del(...createdKeys);
    }
    await handle.close();
  });

  it('固定窗口限流：达阈值放行、超阈值拦截且设置 TTL', async () => {
    const suffix = randomUUID().slice(0, 8);
    const key = RedisKeys.platformRateLimit('test_rl', `10.0.0.1_${suffix}`, 'bucket1');
    createdKeys.push(key);

    const limiter = createRedisRateLimiter(redis);
    const r1 = await limiter.consume(key, 2, 30);
    expect(r1.allowed).toBe(true);
    expect(r1.current).toBe(1);
    expect(r1.remaining).toBe(1);

    const r2 = await limiter.consume(key, 2, 30);
    expect(r2.allowed).toBe(true);
    expect(r2.current).toBe(2);
    expect(r2.remaining).toBe(0);

    const r3 = await limiter.consume(key, 2, 30);
    expect(r3.allowed).toBe(false);
    expect(r3.current).toBe(3);
    expect(r3.remaining).toBe(0);
    expect(r3.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(r3.retryAfterSeconds).toBeLessThanOrEqual(30);

    const ttl = await redis.pttl(key);
    expect(ttl).toBeGreaterThan(0);
  });

  it('异常僵尸无 TTL Key 会自动补设 PEXPIRE', async () => {
    const suffix = randomUUID().slice(0, 8);
    const key = RedisKeys.platformRateLimit('test_zombie', suffix, 'bucket1');
    createdKeys.push(key);

    await redis.set(key, '5'); // 故意不设 TTL
    expect(await redis.pttl(key)).toBe(-1);

    const limiter = createRedisRateLimiter(redis);
    const r = await limiter.consume(key, 10, 20);
    expect(r.allowed).toBe(true);
    expect(r.current).toBe(6);
    expect(await redis.pttl(key)).toBeGreaterThan(0);
  });

  it('Redis 运维告警去重器：同指纹窗口内仅放行一次', async () => {
    const fp = `test-fp-${randomUUID().slice(0, 8)}`;
    createdKeys.push(RedisKeys.opsAlertDedup(fp));

    const dedup = createRedisOpsAlertDedupStore(redis);
    expect(await dedup.tryAcquire(fp, 30)).toBe(true);
    expect(await dedup.tryAcquire(fp, 30)).toBe(false);
  });
});
