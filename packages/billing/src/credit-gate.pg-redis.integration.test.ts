import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  acquireBatchWalkSerialLock,
  BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS,
  createRedisClient,
  type BatchWalkSerialLock,
  type RedisHandle,
} from '@lingshu/redis';
import { createTestRun } from '@lingshu/redis/test-run';
import { IdFactory, RedisKeys, createLogger } from '@lingshu/shared';
import { assertTestPing, requireTestEnv, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { createRedisCreditGateAdapter } from './adapters/redis-lua-hold.adapter.js';

describe('真实 Redis 积分热闸门', () => {
  let redisHandle: RedisHandle;
  let serial: BatchWalkSerialLock;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    const env = requireTestEnv({ redis: true });
    serial = await acquireBatchWalkSerialLock(env.redisUrl!);
    const logger = createLogger('credit-gate-it', 'silent');
    redisHandle = createRedisClient({ url: env.redisUrl!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
  });
  beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    try {
      await redisHandle?.close();
    } finally {
      await serial?.release();
    }
  });

  it('缓存缺失、重复播种、旧版本同步与旧版本回补都走真实 Lua', async () => {
    const run = await createTestRun(redisHandle.client);
    const gate = createRedisCreditGateAdapter(redisHandle.client);
    const tenantId = IdFactory.tenant();
    await run.trackRedisKey(RedisKeys.creditAvail(tenantId));
    try {
      expect(
        (await gate.tryHold({ tenantId, estimatedPoints: 10, minAllowedBalance: 0, ttlSeconds: 60 })).status,
      ).toBe('CACHE_MISS');
      expect(await gate.seedIfAbsent(tenantId, 100, 1, 60)).toBe(true);
      expect(await gate.seedIfAbsent(tenantId, 999, 0, 60)).toBe(false);
      expect(await gate.syncAvailable(tenantId, 500, 5, 60)).toBe(true);
      expect(await gate.syncAvailable(tenantId, 0, 4, 60)).toBe(false);
      expect(await gate.getSnapshot(tenantId)).toEqual({ available: 500, version: 5 });
      const held = await gate.tryHold({ tenantId, estimatedPoints: 100, minAllowedBalance: 0, ttlSeconds: 60 });
      expect(held).toEqual({ status: 'OK', availableAfterHold: 400, gateVersion: 5 });
      expect(await gate.syncAvailable(tenantId, 700, 6, 60)).toBe(true);
      expect(await gate.adjustDeltaIfVersion(tenantId, 100, 5, 60)).toBe(false);
      expect(await gate.getSnapshot(tenantId)).toEqual({ available: 700, version: 6 });
    } finally {
      await run.finish();
      expect(await redisHandle.client.exists(RedisKeys.creditAvail(tenantId))).toBe(0);
    }
  });
});