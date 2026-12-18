import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '@lingshu/shared';
import { assertTestPing, requireTestEnv, TEST_RUN_STALE_MS, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { createRedisClient, type RedisHandle } from './client.js';
import { createTestRun, testRunRedisKeys } from './test-run.js';

describe('测试运行夹具真机 Redis', () => {
  let redisHandle: RedisHandle;
  const leftovers: string[] = [];

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    const env = requireTestEnv({ redis: true });
    const logger = createLogger('test-run-it', 'silent');
    redisHandle = createRedisClient({ url: env.redisUrl!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    if (leftovers.length > 0) await redisHandle?.client.del(...leftovers);
    await redisHandle?.close();
  });

  it('删除失败保留运行记录，恢复后可重复收尾', async () => {
    const redis = redisHandle.client;
    const run = await createTestRun(redis);
    const key = `ls:fixture:${run.runId}:retry`;
    const names = testRunRedisKeys(run.runId);
    try {
      await run.trackRedisKey(key);
      await redis.set(key, '1');
      // 构造真实 Redis WRONGTYPE，验证回收失败后的簿记与重试。
      await redis.set(names.marks, 'invalid');
      await expect(run.finish()).rejects.toThrow();
      expect(await redis.sismember(names.index, run.runId)).toBe(1);
      expect(await redis.get(key)).toBe('1');
      await redis.del(names.marks);
      await redis.sadd(names.marks, key);
      await run.finish();
      expect(await redis.get(key)).toBeNull();
      expect(await redis.exists(names.record)).toBe(0);
      await run.finish();
    } finally {
      if (await redis.type(names.marks) === 'string') await redis.del(names.marks);
      if (await redis.exists(key)) await redis.sadd(names.marks, key);
      await run.finish();
    }
  });

  it('哨兵与未打标键保留，只清扫心跳超时的运行', async () => {
    const redis = redisHandle.client;
    const sentinel = `ls:sys:test_sentinel:${randomUUID()}`;
    leftovers.push(sentinel);
    await redis.set(sentinel, '1');

    const staleClock = Date.now() - TEST_RUN_STALE_MS - 5_000;
    // 先登记仍在心跳的运行。过期运行使用过去的时钟，不会把自己或这条新运行判为超时。
    const active = await createTestRun(redis);
    const activeKey = `ls:fixture:${active.runId}:active`;
    await active.trackRedisKey(activeKey);
    await redis.set(activeKey, '1');

    const stale = await createTestRun(redis, { now: () => staleClock });
    const staleKey = `ls:fixture:${stale.runId}:stale`;
    await stale.trackRedisKey(staleKey);
    await redis.set(staleKey, '1');
    const foreign = `ls:fixture:foreign:${randomUUID()}`;
    leftovers.push(foreign);
    await redis.set(foreign, '1');
    await redis.sadd(testRunRedisKeys(stale.runId).keys, foreign);

    // 清扫锁竞争允许跳过一轮，下一次启动重试。
    await expect.poll(async () => {
      const attempt = await createTestRun(redis);
      await attempt.finish();
      return redis.get(staleKey);
    }, { timeout: 5_000 }).toBeNull();
    const sweeper = await createTestRun(redis);

    let again: Awaited<ReturnType<typeof createTestRun>> | undefined;
    try {
      expect(await redis.get(staleKey)).toBeNull();
      expect(await redis.get(activeKey)).toBe('1');
      expect(await redis.get(foreign)).toBe('1');
      expect(await redis.get(sentinel)).toBe('1');

      const prefix = `ls:bullmq:${sweeper.runId}:`;
      await sweeper.trackPrefix(`ls:sys:*[${sweeper.runId.slice(0, 4)}]`);
      await sweeper.trackPrefix(prefix);
      const prefixed = `${prefix}job`;
      await redis.set(prefixed, '1');
      const starTrap = `ls:notglob:${sweeper.runId}:keep`;
      leftovers.push(starTrap);
      await redis.set(starTrap, '1');

      await sweeper.finish();
      again = await createTestRun(redis);
      expect(await redis.get(prefixed)).toBeNull();
      expect(await redis.get(starTrap)).toBe('1');
      expect(await redis.get(activeKey)).toBe('1');
      expect(await redis.get(sentinel)).toBe('1');
      expect(await redis.get(foreign)).toBe('1');

      await again.finish();
      await active.finish();
      await stale.finish();
      expect(await redis.get(activeKey)).toBeNull();
      expect(await redis.get(sentinel)).toBe('1');
      expect(await redis.get(foreign)).toBe('1');
      await redis.del(sentinel, foreign, starTrap);
      leftovers.length = 0;
    } finally {
      await again?.finish().catch(() => undefined);
      await sweeper.finish().catch(() => undefined);
      await active.finish().catch(() => undefined);
      await stale.finish().catch(() => undefined);
    }
  });
});
