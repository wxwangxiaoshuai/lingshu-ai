import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createPgSubscriptionStore } from '@lingshu/core-domains/subscription';
import { createRedisLock } from '@lingshu/redis';
import { RedisKeys } from '@lingshu/shared';
import { BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS } from '../../../test/helpers/batch-walk-serial-lock.js';
import { createCarryoverWalkSuite } from '../../../test/helpers/carryover-walk-suite.js';
import { withPlatformSql } from '../../../test/helpers/credit-batch-walk-fixture.js';

describe('月赠结转锁续期与失锁停止真机验收', () => {
  const suite = createCarryoverWalkSuite('carryover-walk-lock-it');
  beforeEach(suite.ensureReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);
  afterAll(suite.cleanup, 120_000);

  it('AC-11/15：超过 60 秒后第二份仍跳过，第一户入账后失锁停止后续租户', async () => {
    const slowTenant = await suite.openTenant();
    const slowBucket = await suite.grantMonthlyBucket(slowTenant, 2);
    await suite.expireBuckets([slowBucket], `'2026-03-01 00:00:00.000+00'::timestamptz`);
    const lock = createRedisLock(suite.redisHandle.client);
    const slowJobs = suite.lifecycle({
      lock: {
        ...lock,
        acquire: (opts) => {
          // 缩短固定上限以复现旧实现；生产选择的持续续租模式原样交给 Redis。
          const options = 'maxDurationMs' in opts && opts.maxDurationMs !== 'until-release'
            ? { ...opts, maxDurationMs: 1_200 }
            : opts;
          return lock.acquire(options);
        },
      },
      creditService: {
        ...suite.app.creditCenter.creditService,
        expireTenantBuckets: async (tenantId, traceId, clock) => {
          await new Promise((r) => setTimeout(r, 65_000));
          return suite.app.creditCenter.creditService.expireTenantBuckets(tenantId, traceId, clock);
        },
      },
    });
    const first = slowJobs.runCreditCarryoverJob({ now: new Date('2026-03-01T00:00:01.000Z'), tenantIds: [slowTenant] });
    await new Promise((r) => setTimeout(r, 61_000));
    const second = await suite.lifecycle().runCreditCarryoverJob({
      now: new Date('2026-03-01T00:00:01.000Z'),
      tenantIds: [slowTenant],
    });
    expect(second.skipped).toBe(true);
    expect(second.completed).toBe(false);
    const firstRes = await first;
    expect(firstRes.grantedCount).toBe(1);

    const lostA = await suite.openTenant();
    const lostB = await suite.openTenant();
    const lostABucket = await suite.grantMonthlyBucket(lostA, 2);
    const lostBBucket = await suite.grantMonthlyBucket(lostB, 2);
    await suite.expireBuckets([lostABucket], `'2026-04-01 00:00:00.000100+00'::timestamptz`);
    await suite.expireBuckets([lostBBucket], `'2026-04-01 00:00:00.000200+00'::timestamptz`);
    let seen = 0;
    const lostJobs = suite.lifecycle({
      creditService: {
        ...suite.app.creditCenter.creditService,
        grantCredits: async (...args: Parameters<typeof suite.app.creditCenter.creditService.grantCredits>) => {
          const res = await suite.app.creditCenter.creditService.grantCredits(...args);
          seen += 1;
          // 第一户入账提交前删锁，提交后仍须完成本户 afterCommit，随后停止后续租户
          if (seen === 1) await suite.redisHandle.client.del(RedisKeys.system('lock', 'subscription:job:credit_carryover'));
          return res;
        },
      },
    });
    const lost = await lostJobs.runCreditCarryoverJob({
      now: new Date('2026-04-01T00:00:01.000Z'),
      tenantIds: [lostA, lostB],
    });
    expect(lost.lostLock).toBe(true);
    expect(lost.completed).toBe(false);
    expect(lost.unfinished).toBeGreaterThan(0);
    const bCarry = await withPlatformSql(suite.dbHandle, (query) =>
      query(`SELECT COUNT(*)::int AS n FROM subscription_credit_carryovers WHERE tenant_id = $1`, [lostB]),
    );
    expect(Number(bCarry.rows[0]?.n ?? 0)).toBe(0);
    const aCarry = await withPlatformSql(suite.dbHandle, (query) =>
      query(`SELECT COUNT(*)::int AS n FROM subscription_credit_carryovers WHERE tenant_id = $1 AND status = 'GRANTED'`, [
        lostA,
      ]),
    );
    expect(Number(aCarry.rows[0]?.n ?? 0)).toBe(1);
    const aRedis = (await suite.app.creditCenter.creditGate.getSnapshot(lostA))?.available ?? 0;
    expect(aRedis).toBeGreaterThanOrEqual(3);
  }, 180_000);
  it('订阅行锁返回前失权时，停止入账且不推进桶游标', async () => {
    const tenantId = await suite.openTenant();
    const bucket = await suite.grantMonthlyBucket(tenantId, 2);
    await suite.expireBuckets([bucket], "'2026-03-01 00:00:00+00'::timestamptz");
    const store = createPgSubscriptionStore(suite.dbHandle.db);
    const jobs = suite.lifecycle({
      subStore: {
        ...store,
        async ensureAndLockSubscription(...args) {
          const subscription = await store.ensureAndLockSubscription(...args);
          await suite.redisHandle.client.del(RedisKeys.system('lock', 'subscription:job:credit_carryover'));
          return subscription;
        },
      },
    });
    const result = await jobs.runCreditCarryoverJob({ now: new Date('2026-03-01T00:00:01Z'), tenantIds: [tenantId] });
    expect(result).toMatchObject({ completed: false, lostLock: true, scanned: 0, unfinished: 1, grantedCount: 0 });
    const rows = await withPlatformSql(suite.dbHandle, (query) =>
      query('SELECT 1 FROM subscription_credit_carryovers WHERE tenant_id = $1', [tenantId]),
    );
    expect(rows.rows).toHaveLength(0);
  });
});
