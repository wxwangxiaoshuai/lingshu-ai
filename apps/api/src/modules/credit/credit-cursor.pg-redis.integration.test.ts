import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createCreditQueryPort, createCreditService, createPgCreditStore } from '@lingshu/core-domains/credit';
import { createRedisCreditGateAdapter } from '@lingshu/billing';
import { createDbPool, type DbPoolHandle } from '@lingshu/db';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import { asPgTimestamptz, createLogger, IdFactory, type TenantId } from '@lingshu/shared';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { acquireBatchWalkSerialLock, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS, type BatchWalkSerialLock } from '../../../test/helpers/batch-walk-serial-lock.js';
import {
  cleanupCreditTenants,
  listAccountSnapshot,
  openCreditAccount,
  remainingAccounts,
  withPlatformSql,
} from '../../../test/helpers/credit-batch-walk-fixture.js';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;

describe('积分账户与到期桶微秒游标仓储真机对照', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  let serial: BatchWalkSerialLock;
  const tenantIds: TenantId[] = [];
  const logger = createLogger('credit-cursor-it', 'silent');

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    serial = await acquireBatchWalkSerialLock(testRedisUrl!);
    dbHandle = createDbPool({ connectionString: testDbUrl!, applicationName: 'credit-cursor-it', logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
  });
  beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    try {
      await cleanupCreditTenants(dbHandle, redisHandle, tenantIds);
      expect(await remainingAccounts(dbHandle, tenantIds)).toBe(0);
    } finally {
      await serial?.release();
      await redisHandle?.close();
      await dbHandle?.close();
    }
  });

  it('账户 created_at 微秒原文可列举，游标下一页不再选出该户', async () => {
    const store = createPgCreditStore(dbHandle.db);
    const gate = createRedisCreditGateAdapter(redisHandle.client);
    const creditService = createCreditService({
      store,
      gate,
      lock: createRedisLock(redisHandle.client, logger),
      logger,
      config: { redisAvailTtlSeconds: 3600, maxActiveHoldsPerTenant: 20, maxSingleHoldPoints: 100_000, lowBalanceThresholdPoints: 10 },
    });
    const tenantId = IdFactory.tenant();
    tenantIds.push(tenantId);
    await openCreditAccount(creditService, tenantId);

    const stamp = await withPlatformSql(dbHandle, async (query) => {
      const clock = await query(`SELECT clock_timestamp()::text AS now`);
      const base = String(clock.rows[0]?.now ?? '');
      const t123800 = `${base.slice(0, 20)}123800+00`;
      const freezeAt = `${base.slice(0, 20)}123900+00`;
      await query(`UPDATE credit_accounts SET created_at = $1::timestamptz WHERE tenant_id = $2`, [t123800, tenantId]);
      return { t123800, freezeAt };
    });

    const listed: Array<{ tenantId: TenantId; createdAt: ReturnType<typeof asPgTimestamptz> }> = [];
    let after: { createdAt: ReturnType<typeof asPgTimestamptz>; tenantId: TenantId } | null = null;
    while (true) {
      const page = await store.withAdminTx((tx) =>
        store.listAccountCursorsPlatform(tx, {
          freezeAt: asPgTimestamptz(stamp.freezeAt),
          after,
          limit: 100,
        }),
      );
      listed.push(...page);
      if (page.length < 100) break;
      const last = page[page.length - 1]!;
      after = { createdAt: last.createdAt, tenantId: last.tenantId };
    }
    const hit = listed.find((row) => row.tenantId === tenantId);
    expect(hit).toBeDefined();
    expect(hit!.createdAt.includes('1238')).toBe(true);

    const next = await store.withAdminTx((tx) =>
      store.listAccountCursorsPlatform(tx, {
        freezeAt: asPgTimestamptz(stamp.freezeAt),
        after: { createdAt: hit!.createdAt, tenantId },
        limit: 50,
      }),
    );
    expect(next.some((row) => row.tenantId === tenantId)).toBe(false);

    const before = await listAccountSnapshot(dbHandle);
    expect(before.some((row) => row.tenantId === tenantId)).toBe(true);
  });

  it('到期桶 expires_at 微秒原文经 store/port 透传，核销时钟跟原文', async () => {
    const store = createPgCreditStore(dbHandle.db);
    const queryPort = createCreditQueryPort(store);
    const gate = createRedisCreditGateAdapter(redisHandle.client);
    const creditService = createCreditService({
      store,
      gate,
      lock: createRedisLock(redisHandle.client, logger),
      logger,
      config: { redisAvailTtlSeconds: 3600, maxActiveHoldsPerTenant: 20, maxSingleHoldPoints: 100_000, lowBalanceThresholdPoints: 10 },
    });
    const tenantId = IdFactory.tenant();
    tenantIds.push(tenantId);
    await openCreditAccount(creditService, tenantId, 40);

    const stamp = await withPlatformSql(dbHandle, async (query) => {
      const clock = await query(`SELECT clock_timestamp()::text AS now`);
      const base = String(clock.rows[0]?.now ?? '');
      const t123800 = `${base.slice(0, 20)}123800+00`;
      const freezeAt = `${base.slice(0, 20)}123900+00`;
      const buckets = await query(`SELECT id FROM credit_buckets WHERE tenant_id = $1`, [tenantId]);
      const bucketId = String(buckets.rows[0]?.id ?? '');
      await query(`UPDATE credit_buckets SET expires_at = $1::timestamptz, source_domain = 'subscription', source_type = 'PLAN_MONTHLY_GRANT' WHERE id = $2`, [
        t123800,
        bucketId,
      ]);
      return { t123800, freezeAt, bucketId };
    });

    const listed = await queryPort.listExpiredBucketsBySourcePlatform({
      sourceDomain: 'subscription',
      sourceType: 'PLAN_MONTHLY_GRANT',
      expiredAfter: asPgTimestamptz(`${stamp.freezeAt.slice(0, 20)}000000+00`),
      expiredBefore: asPgTimestamptz(stamp.freezeAt),
      tenantIds: [tenantId],
      limit: 10,
    });
    expect(listed).toHaveLength(1);
    expect(listed[0]!.expiresAtText).toBe(
      (
        await withPlatformSql(dbHandle, (query) =>
          query(`SELECT expires_at::text AS t FROM credit_buckets WHERE id = $1`, [stamp.bucketId]),
        )
      ).rows[0]?.t,
    );
    expect(listed[0]!.expiresAtText).not.toBe(listed[0]!.expiresAt?.toISOString());

    const expired = await store.withTenantTx(tenantId, (tx) =>
      store.findExpiredActiveBuckets(tx, tenantId, asPgTimestamptz(stamp.freezeAt)),
    );
    expect(expired.some((b) => b.id === stamp.bucketId)).toBe(true);

    const expiredPoints = await creditService.expireTenantBuckets(tenantId, IdFactory.trace(), asPgTimestamptz(stamp.freezeAt));
    expect(expiredPoints).toBe(40);
    const status = await withPlatformSql(dbHandle, (query) =>
      query(`SELECT status FROM credit_buckets WHERE id = $1`, [stamp.bucketId]),
    );
    expect(status.rows[0]?.status).toBe('EXPIRED');
    const expireLedger = await withPlatformSql(dbHandle, (query) =>
      query(`SELECT COUNT(*)::int AS n FROM credit_ledger WHERE tenant_id = $1 AND idempotency_key = $2`, [
        tenantId,
        `sys:expire:${stamp.bucketId}`,
      ]),
    );
    expect(Number(expireLedger.rows[0]?.n ?? 0)).toBe(1);
  });
});
