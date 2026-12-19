import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS } from '../../../test/helpers/batch-walk-serial-lock.js';
import { createCarryoverWalkSuite } from '../../../test/helpers/carryover-walk-suite.js';
import { withPlatformSql } from '../../../test/helpers/credit-batch-walk-fixture.js';

describe('月赠结转微秒游标与租户失败隔离真机验收', () => {
  const suite = createCarryoverWalkSuite('carryover-walk-cursor-it');
  beforeEach(suite.ensureReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);
  afterAll(suite.cleanup, 120_000);

  it('任务级同毫秒不同微秒游标与 AC-18 租户失败隔离', async () => {
    const tenantA = await suite.openTenant();
    const tenantD = await suite.openTenant();
    const stamps = [
      `'2026-02-01 00:00:00.123100+00'::timestamptz`,
      `'2026-02-01 00:00:00.123200+00'::timestamptz`,
      `'2026-02-01 00:00:00.123300+00'::timestamptz`,
    ];
    const tenantABuckets: string[] = [];
    for (let i = 0; i < stamps.length; i += 1) tenantABuckets.push(await suite.grantMonthlyBucket(tenantA, 2));
    for (let i = 0; i < stamps.length; i += 1) await suite.expireBuckets([tenantABuckets[i]!], stamps[i]!);
    const tenantDBucket = await suite.grantMonthlyBucket(tenantD, 2);
    await suite.expireBuckets([tenantDBucket], `'2026-02-01 00:00:00.123400+00'::timestamptz`);

    const now = new Date('2026-02-01T00:00:01.000Z');
    const microVisited: string[] = [];
    const microPort = suite.app.creditCenter.creditQueryPort;
    const micro = await suite.lifecycle({
      creditQueryPort: {
        ...microPort,
        async listExpiredBucketsBySourcePlatform(filter) {
          const page = await microPort.listExpiredBucketsBySourcePlatform(filter);
          // 只记录全局翻页；第 4 桶放在更晚微秒的第二户，全局只取第一页时到不了它
          if (!filter.tenantIds || filter.tenantIds.length !== 1) {
            for (const row of page) microVisited.push(row.id);
          }
          return page;
        },
      },
    }).runCreditCarryoverJob({ now, tenantIds: [tenantA, tenantD] }, 2);
    expect(micro.unfinished).toBe(0);
    expect(micro.grantedCount).toBe(4);
    for (const id of tenantABuckets) expect(microVisited).toContain(id);
    expect(microVisited).toContain(tenantDBucket);

    const tenantB = await suite.openTenant();
    const tenantBBucket = await suite.grantMonthlyBucket(tenantB, 2);
    await suite.expireBuckets([tenantBBucket], `'2026-02-01 00:00:00.123450+00'::timestamptz`);
    const failJobs = suite.lifecycle({
      creditService: {
        ...suite.app.creditCenter.creditService,
        expireTenantBuckets: async (tenantId, traceId, clock) => {
          if (tenantId === tenantB) throw new Error('inject tenant B failure');
          return suite.app.creditCenter.creditService.expireTenantBuckets(tenantId, traceId, clock);
        },
      },
    });
    const tenantC = await suite.openTenant();
    const tenantCBucket = await suite.grantMonthlyBucket(tenantC, 2);
    await suite.expireBuckets([tenantCBucket], `'2026-02-01 00:00:00.123500+00'::timestamptz`);
    const isolated = await failJobs.runCreditCarryoverJob({ now, tenantIds: [tenantB, tenantC] }, 1);
    expect(isolated.failedCount).toBeGreaterThanOrEqual(1);
    expect(isolated.unfinished).toBe(0);
    const cCarry = await withPlatformSql(suite.dbHandle, (query) =>
      query(`SELECT COUNT(*)::int AS n FROM subscription_credit_carryovers WHERE tenant_id = $1 AND status = 'GRANTED'`, [
        tenantC,
      ]),
    );
    expect(Number(cCarry.rows[0]?.n ?? 0)).toBe(1);
  }, 180_000);
});
