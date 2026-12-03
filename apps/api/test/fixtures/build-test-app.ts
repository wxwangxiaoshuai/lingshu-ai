import type { FastifyInstance } from 'fastify';
import { createInMemoryCreditGateAdapter } from '@lingshu/billing';
import { createInMemoryLock } from '@lingshu/redis';
import { createLogger } from '@lingshu/shared';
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

export interface BuildTestAppOptions extends BuildAppOptions {
  readonly inMemoryDb?: InMemoryDatabaseState;
}

/**
 * 历史 HTTP 单测专用测试装配器：将全部内存假库与内存基础设施隔离在 test/fixtures/ 内，
 * 通过 Port 显式注入生产 buildApp，保证 apps/api/src/ 彻底零内存假库依赖。
 */
export async function buildTestApp(opts: BuildTestAppOptions = {}): Promise<FastifyInstance> {
  // 默认使用隔离测试环境，避免读取宿主 process.env.DATABASE_URL / REDIS_URL 污染纯内存测试
  const env = opts.env ?? loadEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
  const logger = createLogger('lingshu-api-test', env.LOG_LEVEL);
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

  return buildApp({
    ...opts,
    env,
    lock: opts.lock ?? createInMemoryLock(logger),
    tenantStore,
    storeDataStore,
    teamDataStore,
    authDataStore: opts.authDataStore ?? createInMemoryAuthDataStore(mem),
    orderStore: opts.orderStore ?? createInMemoryOrderStore(mem),
    creditStore: opts.creditStore ?? createInMemoryCreditStore(mem),
    creditGate: opts.creditGate ?? createInMemoryCreditGateAdapter(),
    orderSyncThrottle: opts.orderSyncThrottle ?? createInMemoryOrderSyncThrottle(),
    sessionStore: opts.sessionStore ?? createInMemorySessionStore(),
    smsProvider,
    smsService: opts.smsService ?? createInMemorySmsService({ provider: smsProvider, env, logger }),
  });
}
