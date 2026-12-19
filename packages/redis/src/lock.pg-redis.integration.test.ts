import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createLogger, IdFactory } from '@lingshu/shared';
import { assertTestPing, requireTestEnv, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { createRedisClient, type RedisHandle } from './client.js';
import { createRedisLock, resolveLockKey } from './lock.js';
import { createTestRun } from './test-run.js';

describe('真实 Redis 分布式锁', () => {
  let redisHandle: RedisHandle;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    const env = requireTestEnv({ redis: true });
    const logger = createLogger('redis-lock-it', 'silent');
    redisHandle = createRedisClient({ url: env.redisUrl!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    await redisHandle?.close();
  });

  it('互斥抢锁、异常自动释放与自旋等待应正常工作', async () => {
    const run = await createTestRun(redisHandle.client);
    const lock = createRedisLock(redisHandle.client);
    const tenantId = IdFactory.tenant();
    const target = { scope: 'tenant' as const, tenantId, resource: `billing:${run.runId}` };
    await run.trackRedisKey(resolveLockKey(target));
    try {
      const h1 = await lock.acquire({ target, ttlMs: 1_000 });
      expect(h1).not.toBeNull();
      const h2 = await lock.acquire({ target, ttlMs: 1_000 });
      expect(h2).toBeNull();
      await h1!.release();
      await expect(
        lock.withLock({ target }, async () => {
          throw new Error('模拟业务失败');
        }),
      ).rejects.toThrow('模拟业务失败');
      const h3 = await lock.acquire({ target, ttlMs: 1_000 });
      expect(h3).not.toBeNull();
      await h3!.release();
    } finally {
      await run.finish();
    }
  });

  it('过期后被他人抢占的锁，旧持有人不得误删或续期', async () => {
    const run = await createTestRun(redisHandle.client);
    const lock = createRedisLock(redisHandle.client);
    const target = { scope: 'tenant' as const, tenantId: IdFactory.tenant(), resource: `token-${run.runId}` };
    await run.trackRedisKey(resolveLockKey(target));
    try {
      const stale = await lock.acquire({ target, ttlMs: 300 });
      expect(stale).not.toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 450));
      const fresh = await lock.acquire({ target, ttlMs: 1_000 });
      expect(fresh).not.toBeNull();
      expect(await stale!.extend(1_000)).toBe(false);
      expect(await stale!.release()).toBe(false);
      expect(await fresh!.extend(1_000)).toBe(true);
      expect(await redisHandle.client.get(fresh!.key)).toMatch(new RegExp("^"+fresh!.token+"[a-f0-9-]{36}$"));
      expect(await fresh!.release()).toBe(true);
    } finally {
      await run.finish();
    }
  });

  it('Watchdog 自动续期应保证长任务期间锁不提前失效', async () => {
    const run = await createTestRun(redisHandle.client);
    const lock = createRedisLock(redisHandle.client);
    const target = { scope: 'tenant' as const, tenantId: IdFactory.tenant(), resource: `watchdog-${run.runId}` };
    await run.trackRedisKey(resolveLockKey(target));
    try {
      await lock.withLock({ target, ttlMs: 400, autoRenew: true }, async () => {
        await new Promise((resolve) => setTimeout(resolve, 700));
        const contender = await lock.acquire({ target, ttlMs: 400 });
        expect(contender).toBeNull();
      });
      const after = await lock.acquire({ target, ttlMs: 400 });
      expect(after).not.toBeNull();
      await after!.release();
    } finally {
      await run.finish();
    }
  });
});