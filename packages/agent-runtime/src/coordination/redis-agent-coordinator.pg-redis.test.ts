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
    const acquire = (runId: typeof r1) => coordinator.acquireConcurrencySlot({
      tenantId: t2, runId, limit: 2, leaseMs: 400,
    });
    const first = await acquire(r1);
    const second = await acquire(r2);
    try {
      expect(first).toBeTruthy();
      expect(second).toBeTruthy();
      expect(await acquire(r3)).toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 750));
      expect(await acquire(r3)).toBeNull();
      // 强制保留过期成员，验证接管后旧请求不能复活。
      await redis.zadd(first!.key, 1, first!.token);
      const third = await acquire(r3);
      try {
        expect(third).toBeTruthy();
        expect(await first!.extend()).toBe(false);
        await first!.release();
        await third!.checkpoint('remote');
      } finally {
        await third?.release();
      }

      await coordinator.requestCancel({ tenantId: t2, sessionId: s2, runId: r1 });
      expect(await coordinator.getCancelReason(t2, r1)).toBe('USER_ABORTED');
      expect(await coordinator.isCancelled(t2, r1)).toBe(true);

      await coordinator.requestAdminKill({ tenantId: t2, sessionId: s2, runId: r2 });
      expect(await coordinator.getCancelReason(t2, r2)).toBe('ADMIN_KILLED');
    } finally {
      await first?.release();
      await second?.release();
      const keys = await redis.keys(`ls:${t2}:*`);
      if (keys.length > 0) await redis.del(...keys);
    }
  });
});
