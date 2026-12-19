import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createCreditQueryPort, createPgCreditStore } from '@lingshu/core-domains/credit';
import { IdFactory, type TenantId } from '@lingshu/shared';
import { BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS } from '../../../test/helpers/batch-walk-serial-lock.js';
import { createCarryoverWalkSuite } from '../../../test/helpers/carryover-walk-suite.js';
import { withPlatformSql } from '../../../test/helpers/credit-batch-walk-fixture.js';

describe('月赠结转无参冻结时钟真机验收', () => {
  const suite = createCarryoverWalkSuite('carryover-walk-unscoped-it');
  beforeEach(suite.ensureReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);
  afterAll(suite.cleanup, 120_000);

  it('无参结转观察、核销后 Redis 时钟仍计入冻结后到期的 ACTIVE 桶', async () => {
    const tenantId = await suite.openTenant();
    const pendingId = await suite.grantMonthlyBucket(tenantId, 4);
    await suite.expireBuckets([pendingId], `clock_timestamp() - interval '1 minute'`);

    let recordedExpiredBefore = '';
    let recordedExpireClock: unknown;
    let freezeAt = '';
    let extraBucketId = '';
    const realPort = createCreditQueryPort(createPgCreditStore(suite.dbHandle.db));
    const wrappedPort = {
      ...realPort,
      async readPlatformNowText() {
        freezeAt = await realPort.readPlatformNowText();
        return freezeAt;
      },
      async listExpiredBucketsBySourcePlatform(filter: Parameters<typeof realPort.listExpiredBucketsBySourcePlatform>[0]) {
        recordedExpiredBefore = filter.expiredBefore;
        return realPort.listExpiredBucketsBySourcePlatform({ ...filter, tenantIds: [tenantId] });
      },
      async countExpiredBucketsBySourceAfterPlatform(
        filter: Parameters<typeof realPort.countExpiredBucketsBySourceAfterPlatform>[0],
      ) {
        return realPort.countExpiredBucketsBySourceAfterPlatform({ ...filter, tenantIds: [tenantId] });
      },
    };
    const wrappedService = {
      ...suite.app.creditCenter.creditService,
      expireTenantBuckets: async (
        tid: TenantId,
        traceId: Parameters<typeof suite.app.creditCenter.creditService.expireTenantBuckets>[1],
        clock?: unknown,
      ) => {
        recordedExpireClock = clock;
        if (extraBucketId) {
          const deadline = Date.now() + 5_000;
          while (Date.now() < deadline) {
            const due = await withPlatformSql(suite.dbHandle, (query) =>
              query(`SELECT clock_timestamp() >= expires_at AS due FROM credit_buckets WHERE id = $1`, [extraBucketId]),
            );
            if (due.rows[0]?.due === true) break;
            await new Promise((r) => setTimeout(r, 20));
          }
        }
        return suite.app.creditCenter.creditService.expireTenantBuckets(tid, traceId, clock as never);
      },
    };

    const jobs = suite.lifecycle({ creditQueryPort: wrappedPort as typeof realPort, creditService: wrappedService });
    const originalRead = wrappedPort.readPlatformNowText.bind(wrappedPort);
    wrappedPort.readPlatformNowText = async () => {
      const nowText = await originalRead();
      extraBucketId = IdFactory.bucket();
      // 冻结后直接写入 ACTIVE 桶，避免 grantCredits 懒核销把待结转月赠桶提前打成 EXPIRED
      await withPlatformSql(suite.dbHandle, (query) =>
        query(
          `INSERT INTO credit_buckets (
             id, tenant_id, bucket_category, priority, total_points, remaining_points, status,
             expires_at, refundable, unit_value_micros, source_domain, source_type, source_ref_id, meta
           ) VALUES (
             $1, $2, 'GIFT', 1, 7, 7, 'ACTIVE',
             CASE
               WHEN (EXTRACT(MICROSECONDS FROM $3::timestamptz)::int % 1000) < 999
                 THEN date_trunc('milliseconds', $3::timestamptz) + interval '999 microseconds'
               ELSE $3::timestamptz + interval '1 microsecond'
             END,
             true, 0, 'marketing', 'GIFT', $1, '{}'::jsonb
           )`,
          [extraBucketId, tenantId, nowText],
        ),
      );
      return nowText;
    };

    const res = await jobs.runCreditCarryoverJob();
    expect(res.skipped).toBe(false);
    expect(recordedExpiredBefore).toBe(freezeAt);
    expect(typeof recordedExpireClock).toBe('string');
    expect(String(recordedExpireClock)).toBe(freezeAt);
    expect(recordedExpiredBefore.includes('T')).toBe(false);
    await withPlatformSql(suite.dbHandle, (query) => query(`SELECT $1::timestamptz`, [recordedExpiredBefore]));

    const extra = await withPlatformSql(suite.dbHandle, (query) =>
      query(`SELECT status FROM credit_buckets WHERE id = $1`, [extraBucketId]),
    );
    expect(extra.rows[0]?.status).toBe('ACTIVE');
    const redisAvail = (await suite.app.creditCenter.creditGate.getSnapshot(tenantId))?.available ?? 0;
    expect(redisAvail).toBeGreaterThanOrEqual(7);
    const granted = await withPlatformSql(suite.dbHandle, (query) =>
      query(`SELECT carryover_points FROM subscription_credit_carryovers WHERE source_bucket_id = $1`, [pendingId]),
    );
    expect(Number(granted.rows[0]?.carryover_points ?? 0)).toBeGreaterThan(0);
    expect(redisAvail).toBeGreaterThanOrEqual(7 + Number(granted.rows[0]?.carryover_points ?? 0));
  }, 60_000);
});
