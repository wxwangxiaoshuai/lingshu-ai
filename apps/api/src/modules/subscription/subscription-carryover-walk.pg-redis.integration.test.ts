import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { IdFactory } from '@lingshu/shared';
import { BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS } from '../../../test/helpers/batch-walk-serial-lock.js';
import { createCarryoverWalkSuite } from '../../../test/helpers/carryover-walk-suite.js';
import { openCreditAccount, withPlatformSql } from '../../../test/helpers/credit-batch-walk-fixture.js';

describe('月赠结转分批走完真机验收', () => {
  const suite = createCarryoverWalkSuite('carryover-walk-it');
  beforeEach(suite.ensureReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);
  afterAll(suite.cleanup, 120_000);

  it('AC-08/09：501 同毫秒桶全部访问，第 501 个结转且重跑不重复发放', async () => {
    const tenantA = IdFactory.tenant();
    const tenantB = IdFactory.tenant();
    suite.created.push(tenantA, tenantB);
    await openCreditAccount(suite.app.creditCenter.creditService, tenantA, 2);
    await openCreditAccount(suite.app.creditCenter.creditService, tenantB, 2);
    await suite.activateLite(tenantA);
    await suite.activateLite(tenantB);
    const tenantABuckets: string[] = [];
    for (let i = 0; i < 501; i += 1) {
      tenantABuckets.push(await suite.grantMonthlyBucket(tenantA, 2));
    }
    const tenantBBucket = await suite.grantMonthlyBucket(tenantB, 2);
    await suite.expireBuckets(tenantABuckets, `'2026-01-15 00:00:00.000000+00'::timestamptz`);
    // 第 501 个待结转桶放在更晚微秒的第二户，全局只取第一页时访问集合到不了它
    await suite.expireBuckets([tenantBBucket], `'2026-01-15 00:00:00.000001+00'::timestamptz`);
    await withPlatformSql(suite.dbHandle, async (query) => {
      for (const bucketId of tenantABuckets) {
        await query(
          `INSERT INTO subscription_credit_carryovers
            (id, tenant_id, source_bucket_id, source_order_id, expired_points, carryover_rate_bps, carryover_points, status, processed_at)
           VALUES ($1, $2, $3, $4, 2, 5000, 1, 'GRANTED', now())`,
          [IdFactory.subscriptionCreditCarryover(), tenantA, bucketId, `ord_${bucketId}`],
        );
      }
    });

    const visited: string[] = [];
    const realPort = suite.app.creditCenter.creditQueryPort;
    const jobs = suite.lifecycle({
      creditQueryPort: {
        ...realPort,
        async listExpiredBucketsBySourcePlatform(filter) {
          const page = await realPort.listExpiredBucketsBySourcePlatform(filter);
          // 只记录全局翻页，排除单租户内再列举
          if (!filter.tenantIds || filter.tenantIds.length !== 1) {
            for (const row of page) visited.push(row.id);
          }
          return page;
        },
      },
    });
    const now = new Date('2026-01-15T00:00:01.000Z');
    const scope = { now, tenantIds: [tenantA, tenantB] };
    const res = await jobs.runCreditCarryoverJob(scope, 100);
    expect(res.unfinished).toBe(0);
    expect(res.grantedCount).toBe(1);
    for (const id of tenantABuckets) expect(visited).toContain(id);
    expect(visited).toContain(tenantBBucket);
    const lastCarry = await withPlatformSql(suite.dbHandle, (query) =>
      query(`SELECT status, carryover_points FROM subscription_credit_carryovers WHERE source_bucket_id = $1`, [
        tenantBBucket,
      ]),
    );
    expect(lastCarry.rows[0]?.status).toBe('GRANTED');
    const rerun = await jobs.runCreditCarryoverJob(scope, 100);
    expect(rerun.grantedCount).toBe(0);
    const carryCount = await withPlatformSql(suite.dbHandle, (query) =>
      query(`SELECT COUNT(*)::int AS n FROM credit_buckets WHERE tenant_id = $1 AND source_type = 'PLAN_MONTHLY_CARRYOVER'`, [
        tenantB,
      ]),
    );
    expect(Number(carryCount.rows[0]?.n ?? 0)).toBe(1);
    const redisAvail = (await suite.app.creditCenter.creditGate.getSnapshot(tenantB))?.available ?? 0;
    expect(redisAvail).toBeGreaterThanOrEqual(1);
  }, 180_000);
});
