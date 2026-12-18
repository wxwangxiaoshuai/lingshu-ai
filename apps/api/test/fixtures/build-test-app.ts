import type { FastifyInstance } from 'fastify';
import { createRedisCreditGateAdapter, type CreditGatePort } from '@lingshu/billing';
import { createRedisClient, createRedisLock, type DistributedLockPort, type RedisHandle } from '@lingshu/redis';
import { createTestRun, testRunRedisKeys } from '@lingshu/redis/test-run';
import { createLogger } from '@lingshu/shared';
import { assertTestPing, requireTestEnv } from '@lingshu/shared/test-env';
import { buildApp, type BuildAppOptions } from '../../src/app.js';
import { loadEnv } from '../../src/config/env.js';
import { createDevFixedSmsAdapter } from '../../src/infra/sms/sms.port.js';
import { createStoreQueryPort, type StoreMemberPort } from '../../src/modules/store/store-query.port.js';
import { createStoreMemberAdapter } from '../../src/modules/team/team-query.port.js';
import { createTenantQueryPort } from '../../src/modules/tenant/tenant-query.port.js';
import { createInMemoryDatabaseState, type InMemoryDatabaseState } from './in-memory-db.js';
import {
  createInMemoryOrderSyncThrottle,
  createInMemorySessionStore,
  createInMemorySmsService,
} from './in-memory-infra.js';
import { createInMemoryAuthDataStore } from './stores/auth.in-memory.store.js';
import { createInMemoryCreditStore } from './stores/credit.in-memory.store.js';
import { createInMemoryOrderStore } from './stores/order.in-memory.store.js';
import { createInMemoryStoreDataStore } from './stores/store.in-memory.store.js';
import { createInMemoryTeamDataStore } from './stores/team.in-memory.store.js';
import { createInMemoryTenantStore } from './stores/tenant.in-memory.store.js';

import { createTrackingRedis } from './tracking-redis.js';

type Redis = RedisHandle['client'];

export interface TestAppExtras {
  readonly testLock: DistributedLockPort;
  readonly testCreditGate: CreditGatePort & { clearAll(): Promise<void> };
  readonly testRedis: Redis;
  finishTestRun(): Promise<void>;
}

export interface BuildTestAppOptions extends BuildAppOptions {
  readonly inMemoryDb?: InMemoryDatabaseState;
}

async function openTestRedis(url: string, logger: ReturnType<typeof createLogger>): Promise<RedisHandle> {
  const handle = createRedisClient({ url, purpose: 'general', logger });
  try {
    await assertTestPing(await handle.ping(), 'Redis');
    return handle;
  } catch (err) {
    await handle.close().catch(() => undefined);
    if (err instanceof Error && err.message === '请启动本地 Redis') throw err;
    throw new Error('请启动本地 Redis');
  }
}

/**
 * 历史 HTTP 单测装配器：账本、会话、短信仍用内存夹具。
 * 锁和积分热闸门改为真实 Redis，并在结束时只删除本次登记的键。
 */
export async function buildTestApp(opts: BuildTestAppOptions = {}): Promise<FastifyInstance & TestAppExtras> {
  const live = requireTestEnv({ redis: true });
  const env = opts.env ?? loadEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
  const logger = createLogger('lingshu-api-test', env.LOG_LEVEL);
  const redisHandle = await openTestRedis(live.redisUrl!, logger);
  const run = await createTestRun(redisHandle.client, { logger });
  const testRedis = createTrackingRedis(redisHandle.client, (key) => run.trackRedisKey(key));
  const testLock = opts.lock ?? createRedisLock(testRedis, logger);
  const realGate = createRedisCreditGateAdapter(testRedis);
  const testCreditGate = Object.assign(realGate, { clearAll: () => run.clearTrackedKeys() });
  const mem = opts.inMemoryDb ?? createInMemoryDatabaseState();

  const tenantStore = opts.tenantStore ?? createInMemoryTenantStore(mem);
  const tenantQueryPort = createTenantQueryPort(tenantStore);

  let storeMemberImpl: StoreMemberPort | undefined;
  const storeMemberProxy: StoreMemberPort = {
    countNonOwnerByStore: (tenantId, storeId, tx) => storeMemberImpl!.countNonOwnerByStore(tenantId, storeId, tx),
    listNonOwnerIdsByStore: (tenantId, storeId, tx) => storeMemberImpl!.listNonOwnerIdsByStore(tenantId, storeId, tx),
    reassignOwnerStoreIfMatched: (tenantId, deletedStoreId, nextStoreId, tx) =>
      storeMemberImpl!.reassignOwnerStoreIfMatched(tenantId, deletedStoreId, nextStoreId, tx),
    countStoreMembersMap: (tenantId, tx) => storeMemberImpl!.countStoreMembersMap(tenantId, tx),
  };

  const storeDataStore =
    opts.storeDataStore ??
    createInMemoryStoreDataStore(mem, { tenantQuery: tenantQueryPort, storeMember: storeMemberProxy });
  const storeQueryPort = createStoreQueryPort(storeDataStore);
  const teamDataStore =
    opts.teamDataStore ??
    createInMemoryTeamDataStore(mem, { tenantQuery: tenantQueryPort, storeQuery: storeQueryPort });
  storeMemberImpl = createStoreMemberAdapter(teamDataStore);

  const smsProvider = opts.smsProvider ?? createDevFixedSmsAdapter(logger);
  return attachTestRun(await buildApp({
    ...opts,
    env,
    lock: testLock,
    tenantStore,
    storeDataStore,
    teamDataStore,
    authDataStore: opts.authDataStore ?? createInMemoryAuthDataStore(mem),
    orderStore: opts.orderStore ?? createInMemoryOrderStore(mem),
    creditStore: opts.creditStore ?? createInMemoryCreditStore(mem),
    creditGate: opts.creditGate ?? testCreditGate,
    orderSyncThrottle: opts.orderSyncThrottle ?? createInMemoryOrderSyncThrottle(),
    sessionStore: opts.sessionStore ?? createInMemorySessionStore(),
    smsProvider,
    smsService: opts.smsService ?? createInMemorySmsService({ provider: smsProvider, env, logger }),
  }).catch(async (err: unknown) => {
    try {
      await run.finish();
    } finally {
      await redisHandle.close();
    }
    throw err;
  }), {
    testLock,
    testCreditGate,
    testRedis,
    async finishTestRun() {
      try {
        const keys = await redisHandle.client.smembers(testRunRedisKeys(run.runId).keys);
        await run.finish();
        const owned = keys.filter(key => !key.startsWith('ls:sys:lock:'));
        if (owned.length && await redisHandle.client.exists(...owned)) {
          throw new Error('HTTP 测试结束后仍有已登记的业务键');
        }
      } finally {
        await redisHandle.close();
      }
    },
  });
}

function attachTestRun(app: FastifyInstance, extras: TestAppExtras): FastifyInstance & TestAppExtras {
  return Object.assign(app, extras);
}

export async function closeTestApp(app: FastifyInstance & Pick<TestAppExtras, 'finishTestRun'>): Promise<void> {
  try {
    await app.close();
  } finally {
    await app.finishTestRun();
  }
}

/** 每个 HTTP 测试文件独立登记应用，断言失败时也能关闭真实 Redis。 */
export function createTestAppFixture() {
  const apps = new Set<Awaited<ReturnType<typeof buildTestApp>>>();
  return {
    async buildApp(options?: BuildTestAppOptions) {
      const app = await buildTestApp(options);
      apps.add(app);
      return app;
    },
    async closeApp(app: Awaited<ReturnType<typeof buildTestApp>>) {
      apps.delete(app);
      await closeTestApp(app);
    },
    async closeRemaining() {
      const results = await Promise.allSettled([...apps].map(app => closeTestApp(app)));
      apps.clear();
      const failure = results.find(result => result.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
    },
  };
}
