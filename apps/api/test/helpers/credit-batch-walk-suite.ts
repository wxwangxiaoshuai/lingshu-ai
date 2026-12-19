import type { FastifyInstance } from 'fastify';
import { createCreditMaintenanceJobs, createPgCreditStore, type CreditStorePort } from '@lingshu/core-domains/credit';
import { createDbPool, type DbPoolHandle } from '@lingshu/db';
import { createRedisClient, createRedisLock, type DistributedLockPort, type RedisHandle } from '@lingshu/redis';
import { createLogger, IdFactory, type TenantId } from '@lingshu/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv, type ApiEnv } from '../../src/config/env.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { acquireBatchWalkSerialLock, type BatchWalkSerialLock } from './batch-walk-serial-lock.js';
import {
  cleanupCreditTenants,
  listAccountSnapshot,
  openCreditAccount,
  remainingAccounts,
} from './credit-batch-walk-fixture.js';
import { expect } from 'vitest';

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

export interface CreditBatchWalkSuite {
  dbHandle: DbPoolHandle;
  redisHandle: RedisHandle;
  app: FastifyInstance;
  serial: BatchWalkSerialLock;
  created: TenantId[];
  ensureReady: () => Promise<void>;
  openMany: (count: number) => Promise<TenantId[]>;
  orderedCreated: (ids: readonly TenantId[]) => Promise<Array<{ tenantId: TenantId; createdAtText: string }>>;
  jobsWith: (opts?: {
    lock?: DistributedLockPort;
    store?: CreditStorePort;
    reconcile?: FastifyInstance['creditCenter']['creditService']['reconcileAccount'];
    visited?: TenantId[];
  }) => ReturnType<typeof createCreditMaintenanceJobs>;
  cleanup: () => Promise<void>;
}

async function startCreditBatchWalkSuite(suite: CreditBatchWalkSuite, applicationName: string): Promise<void> {
  const logger = createLogger(applicationName, 'silent');
  requireTestEnv({ database: true, redis: true });
  suite.serial = await acquireBatchWalkSerialLock(testRedisUrl!);
  suite.dbHandle = createDbPool({ connectionString: testDbUrl!, applicationName, logger });
  await assertTestPing(await suite.dbHandle.ping(), 'PostgreSQL');
  suite.redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
  await assertTestPing(await suite.redisHandle.ping(), 'Redis');
  suite.app = await buildApp({ env: PG_INT_ENV, db: suite.dbHandle, redis: suite.redisHandle });
}

function bindCreditBatchWalkJobs(suite: CreditBatchWalkSuite, applicationName: string): void {
  const logger = createLogger(applicationName, 'silent');
  suite.jobsWith = (opts) => {
    const store = opts?.store ?? createPgCreditStore(suite.dbHandle.db);
    const creditService = {
      ...suite.app.creditCenter.creditService,
      reconcileAccount: async (
        ...args: Parameters<typeof suite.app.creditCenter.creditService.reconcileAccount>
      ) => {
        opts?.visited?.push(args[1]);
        if (opts?.reconcile) return opts.reconcile(...args);
        return suite.app.creditCenter.creditService.reconcileAccount(...args);
      },
    };
    return createCreditMaintenanceJobs({
      store,
      gate: suite.app.creditCenter.creditGate,
      creditService,
      lock: opts?.lock ?? createRedisLock(suite.redisHandle.client, logger),
      logger,
      redisAvailTtlSeconds: 21_600,
    });
  };
}

async function cleanupCreditBatchWalkSuite(suite: CreditBatchWalkSuite): Promise<void> {
  try {
    await cleanupCreditTenants(suite.dbHandle, suite.redisHandle, suite.created);
    expect(await remainingAccounts(suite.dbHandle, suite.created)).toBe(0);
    const leftover = await listAccountSnapshot(suite.dbHandle);
    for (const tenantId of suite.created) {
      expect(leftover.some((row) => row.tenantId === tenantId)).toBe(false);
    }
  } finally {
    await suite.serial?.release();
    await suite.app?.close();
    await suite.redisHandle?.close();
    await suite.dbHandle?.close();
  }
}

export function createCreditBatchWalkSuite(applicationName: string): CreditBatchWalkSuite {
  const suite = { created: [] as TenantId[] } as CreditBatchWalkSuite;
  suite.ensureReady = runSuiteSetupOnce(() => startCreditBatchWalkSuite(suite, applicationName));
  suite.openMany = async (count: number) => {
    const ids: TenantId[] = [];
    for (let i = 0; i < count; i += 1) {
      const tenantId = IdFactory.tenant();
      suite.created.push(tenantId);
      ids.push(tenantId);
      await openCreditAccount(suite.app.creditCenter.creditService, tenantId);
    }
    return ids;
  };
  suite.orderedCreated = async (ids) => {
    const snap = await listAccountSnapshot(suite.dbHandle);
    return snap.filter((row) => ids.includes(row.tenantId));
  };
  bindCreditBatchWalkJobs(suite, applicationName);
  suite.cleanup = () => cleanupCreditBatchWalkSuite(suite);
  return suite;
}
