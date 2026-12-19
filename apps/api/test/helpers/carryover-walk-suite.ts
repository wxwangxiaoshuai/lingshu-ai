import type { FastifyInstance } from 'fastify';
import { createCreditQueryPort } from '@lingshu/core-domains/credit';
import {
  createPgSubscriptionStore,
  createSubscriptionLifecycleJobs,
  createTenantEntitlementSyncer,
  createPgTenantEntitlementPort,
} from '@lingshu/core-domains/subscription';
import { createDbPool, type DbPoolHandle } from '@lingshu/db';
import { createRedisClient, createRedisLock, type DistributedLockPort, type RedisHandle } from '@lingshu/redis';
import { createLogger, IdFactory, SUBSCRIPTION_BIZ_DOMAIN, type TenantId } from '@lingshu/shared';
import { expect } from 'vitest';
import { buildApp } from '../../src/app.js';
import { loadEnv, type ApiEnv } from '../../src/config/env.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { acquireBatchWalkSerialLock, type BatchWalkSerialLock } from './batch-walk-serial-lock.js';
import {
  cleanupCreditTenants,
  makeCreditCtx,
  openCreditAccount,
  remainingAccounts,
  withPlatformSql,
} from './credit-batch-walk-fixture.js';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;
const PG_INT_ENV: ApiEnv = loadEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  API_HOST: '127.0.0.1',
  API_PORT: '3000',
  COOKIE_SECRET: 'test-cookie-secret-123456',
  SMS_PROVIDER: 'dev',
  SMS_DEV_FIXED_CODE: '123456',
  WECHAT_PAY_MODE: 'mock',
  ORDER_SYNC_THROTTLE_MS: '5000',
});

export interface CarryoverWalkSuite {
  dbHandle: DbPoolHandle;
  redisHandle: RedisHandle;
  app: FastifyInstance;
  serial: BatchWalkSerialLock;
  created: TenantId[];
  ensureReady: () => Promise<void>;
  lifecycle: (overrides?: {
    lock?: DistributedLockPort;
    subStore?: ReturnType<typeof createPgSubscriptionStore>;
    creditQueryPort?: ReturnType<typeof createCreditQueryPort>;
    creditService?: FastifyInstance['creditCenter']['creditService'];
  }) => ReturnType<typeof createSubscriptionLifecycleJobs>;
  activateLite: (tenantId: TenantId) => Promise<void>;
  grantMonthlyBucket: (tenantId: TenantId, points: number) => Promise<string>;
  expireBuckets: (bucketIds: readonly string[], expiresAtSql: string) => Promise<void>;
  openTenant: (points?: number) => Promise<TenantId>;
  cleanup: () => Promise<void>;
}

async function startCarryoverWalkSuite(suite: CarryoverWalkSuite, applicationName: string): Promise<void> {
  const logger = createLogger(applicationName, 'silent');
  requireTestEnv({ database: true, redis: true });
  suite.serial = await acquireBatchWalkSerialLock(testRedisUrl!);
  suite.dbHandle = createDbPool({ connectionString: testDbUrl!, applicationName, logger });
  await assertTestPing(await suite.dbHandle.ping(), 'PostgreSQL');
  suite.redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
  await assertTestPing(await suite.redisHandle.ping(), 'Redis');
  suite.app = await buildApp({ env: PG_INT_ENV, db: suite.dbHandle, redis: suite.redisHandle });
}

async function grantMonthlyBucket(suite: CarryoverWalkSuite, tenantId: TenantId, points: number): Promise<string> {
  const id = IdFactory.bucket();
  await suite.app.creditCenter.creditService.grantCredits(makeCreditCtx(tenantId), {
    points,
    bucketCategory: 'SUBSCRIPTION',
    priority: 2,
    expiresAt: new Date(Date.now() + 86_400_000),
    unitValueMicros: 0,
    sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
    sourceType: 'PLAN_MONTHLY_GRANT',
    sourceRefId: `ord_${id}`,
    idempotencyKey: `grant_${id}`,
  });
  const latest = await withPlatformSql(suite.dbHandle, (query) =>
    query(
      `SELECT id FROM credit_buckets WHERE tenant_id = $1 AND source_type = 'PLAN_MONTHLY_GRANT' AND expires_at > now() ORDER BY created_at DESC LIMIT 1`,
      [tenantId],
    ),
  );
  return String(latest.rows[0]?.id ?? id);
}

function bindCarryoverWalkOps(suite: CarryoverWalkSuite, applicationName: string): void {
  const logger = createLogger(applicationName, 'silent');
  suite.lifecycle = (overrides) => {
    const subStore = overrides?.subStore ?? createPgSubscriptionStore(suite.dbHandle.db);
    return createSubscriptionLifecycleJobs({
      subStore,
      creditService: overrides?.creditService ?? suite.app.creditCenter.creditService,
      creditQueryPort: overrides?.creditQueryPort ?? suite.app.creditCenter.creditQueryPort,
      entitlementSync: createTenantEntitlementSyncer({
        subStore,
        tenantEntitlementPort: createPgTenantEntitlementPort(suite.dbHandle.db),
      }),
      lock: overrides?.lock ?? createRedisLock(suite.redisHandle.client, logger),
      logger,
    });
  };
  suite.activateLite = async (tenantId) => {
    await withPlatformSql(suite.dbHandle, (query) =>
      query(
        `INSERT INTO subscriptions (id, tenant_id, plan_code, billing_cycle, status, plan_snapshot, current_period_start, current_period_end)
         VALUES ($1, $2, 'LITE', 'MONTHLY', 'ACTIVE', '{}'::jsonb, now(), now() + interval '30 days')
         ON CONFLICT (tenant_id) DO UPDATE SET plan_code = 'LITE', status = 'ACTIVE'`,
        [IdFactory.subscription(), tenantId],
      ),
    );
  };
  suite.grantMonthlyBucket = (tenantId, points) => grantMonthlyBucket(suite, tenantId, points);
  suite.expireBuckets = async (bucketIds, expiresAtSql) => {
    await withPlatformSql(suite.dbHandle, async (query) => {
      for (const bucketId of bucketIds) {
        await query(`UPDATE credit_buckets SET expires_at = ${expiresAtSql} WHERE id = $1`, [bucketId]);
      }
    });
  };
}

async function cleanupCarryoverWalkSuite(suite: CarryoverWalkSuite): Promise<void> {
  try {
    await cleanupCreditTenants(suite.dbHandle, suite.redisHandle, suite.created);
    expect(await remainingAccounts(suite.dbHandle, suite.created)).toBe(0);
  } finally {
    await suite.serial?.release();
    await suite.app?.close();
    await suite.redisHandle?.close();
    await suite.dbHandle?.close();
  }
}

export function createCarryoverWalkSuite(applicationName: string): CarryoverWalkSuite {
  const suite = { created: [] as TenantId[] } as CarryoverWalkSuite;
  suite.ensureReady = runSuiteSetupOnce(() => startCarryoverWalkSuite(suite, applicationName));
  bindCarryoverWalkOps(suite, applicationName);
  suite.openTenant = async (points = 2) => {
    const tenantId = IdFactory.tenant();
    suite.created.push(tenantId);
    await openCreditAccount(suite.app.creditCenter.creditService, tenantId, points);
    await suite.activateLite(tenantId);
    return tenantId;
  };
  suite.cleanup = () => cleanupCarryoverWalkSuite(suite);
  return suite;
}
