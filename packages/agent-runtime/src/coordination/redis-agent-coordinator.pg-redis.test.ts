import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { Redis } from 'ioredis';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import { createLogger, IdFactory, type TenantId } from '@lingshu/shared';
import { createRedisAgentCoordinator, type RedisAgentCoordinator } from './redis-coordinator.js';

import { assertTestPing, requireTestEnv, runSuiteSetupOnce } from '@lingshu/shared/test-env';

describe('RedisAgentCoordinator real Redis integration (L1+L2 concurrency & cancel)', () => {
  let redisHandle: RedisHandle;
  let redis: Redis;
  let coordinator: RedisAgentCoordinator;
  const tenantId = IdFactory.tenant();

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    const live = requireTestEnv({ redis: true });
    const logger = createLogger('test-redis-coordinator');
    redisHandle = createRedisClient({ url: live.redisUrl!, purpose: 'general', logger });
    redis = redisHandle.client;
    await assertTestPing(await redisHandle.ping(), 'Redis');
    coordinator = createRedisAgentCoordinator(redis);
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    if (!redisHandle) return;
    const leftover = await redis.keys(`ls:${tenantId}:*`);
    if (leftover.length > 0) {
      await redis.del(...leftover);
    }
    await redisHandle.close();
  });

  it('enforces tenant ZSET concurrency limit, cleans expired slots, and propagates cancel reason', async () => {
    const t2: TenantId = IdFactory.tenant();
    const s2 = IdFactory.session();
    const r1 = IdFactory.agentRun();
    const r2 = IdFactory.agentRun();
    const r3 = IdFactory.agentRun();
    const now = Date.now();

    try {
      expect(await coordinator.acquireConcurrencySlot({ tenantId: t2, runId: r1, limit: 2, leaseMs: 1000, nowMs: now })).toBe(true);
      expect(await coordinator.acquireConcurrencySlot({ tenantId: t2, runId: r2, limit: 2, leaseMs: 1000, nowMs: now })).toBe(true);
      expect(await coordinator.acquireConcurrencySlot({ tenantId: t2, runId: r3, limit: 2, leaseMs: 1000, nowMs: now })).toBe(false);

      expect(
        await coordinator.acquireConcurrencySlot({ tenantId: t2, runId: r3, limit: 2, leaseMs: 5000, nowMs: now + 2000 }),
      ).toBe(true);
      expect(await coordinator.renewLockAndSlot({ tenantId: t2, sessionId: s2, runId: r3, leaseMs: 5000, nowMs: now + 2500 })).toBe(true);
      await coordinator.releaseConcurrencySlot(t2, r3);

      await coordinator.requestCancel({ tenantId: t2, sessionId: s2, runId: r1 });
      expect(await coordinator.getCancelReason(t2, r1)).toBe('USER_ABORTED');
      expect(await coordinator.isCancelled(t2, r1)).toBe(true);

      await coordinator.requestAdminKill({ tenantId: t2, sessionId: s2, runId: r2 });
      expect(await coordinator.getCancelReason(t2, r2)).toBe('ADMIN_KILLED');
    } finally {
      const keys = await redis.keys(`ls:${t2}:*`);
      if (keys.length > 0) await redis.del(...keys);
    }
  });
});
