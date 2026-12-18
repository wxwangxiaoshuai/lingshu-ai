import type { Redis } from 'ioredis';
import type { FastifyInstance } from 'fastify';
import { createRedisCreditGateAdapter, type CreditGatePort } from '@lingshu/billing';
import { createRedisClient, createRedisLock, type DistributedLockPort, type RedisHandle } from '@lingshu/redis';
import { createTestRun } from '@lingshu/redis/test-run';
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

const WRITE_COMMANDS = new Set(['set', 'eval', 'hset', 'incr', 'sadd', 'zadd', 'lpush', 'rpush', 'xadd', 'expire']);

export interface TestAppExtras {
  readonly testLock: DistributedLockPort;
  readonly testCreditGate: CreditGatePort & { clearAll(): Promise<void> };
  readonly testRedis: Redis;
  finishTestRun(): Promise<void>;
}

export interface BuildTestAppOptions extends BuildAppOptions {
  readonly inMemoryDb?: InMemoryDatabaseState;
}

function keysOfWrite(command: string, args: unknown[]): string[] {
  if (command === 'eval') {
    const count = Number(args[1] ?? 0);
    return args.slice(2, 2 + count).filter((key): key is string => typeof key === 'string');
  }
  return typeof args[0] === 'string' ? [args[0]] : [];
}

/** 先登记业务键再执行写命令。簿记写入走原始客户端，避免登记自己。 */
function createTrackingRedis(raw: Redis, track: (key: string) => Promise<void>): Redis {
  return new Proxy(raw, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof prop !== 'string' || typeof value !== 'function' || !WRITE_COMMANDS.has(prop)) {
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return (...args: unknown[]) => {
        const keys = keysOfWrite(prop, args);
        const exec = () => (value as (...items: unknown[]) => unknown).apply(target, args);
        if (keys.length === 0) return exec();
        return Promise.all(keys.map((key) => track(key))).then(exec);
      };
    },
  }) as Redis;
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
  const app = await buildApp({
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
  });

  return Object.assign(app, {
    testLock,
    testCreditGate,
    testRedis,
    async finishTestRun() {
      await run.finish();
      await redisHandle.close();
    },
  });
}

export async function closeTestApp(app: FastifyInstance & Pick<TestAppExtras, 'finishTestRun'>): Promise<void> {
  try {
    await app.close();
  } finally {
    await app.finishTestRun();
  }
}
