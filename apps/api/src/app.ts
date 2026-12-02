import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import { createDbPool, type DbPoolHandle } from '@lingshu/db';
import {
  createInMemoryLock,
  createRedisClient,
  createRedisLock,
  type DistributedLockPort,
  type RedisHandle,
} from '@lingshu/redis';
import { ApiResult, createLogger } from '@lingshu/shared';
import { loadEnv, type ApiEnv } from './config/env.js';
import {
  createInMemoryDatabaseState,
  type InMemoryDatabaseState,
} from './infra/in-memory-db.js';
import {
  createInMemorySessionStore,
  createRedisSessionStore,
  type SessionStorePort,
} from './infra/session.store.js';
import {
  createAliyunSmsAdapter,
  createDevFixedSmsAdapter,
  type SmsProviderPort,
} from './infra/sms.port.js';
import {
  createInMemorySmsService,
  createRedisSmsService,
  type SmsService,
} from './infra/sms.service.js';
import { registerAdminOpsRoutes } from './modules/admin/admin-ops.routes.js';
import { registerAdminTenantRoutes } from './modules/admin/admin-tenant.routes.js';
import { createAdminTenantService } from './modules/admin/admin-tenant.service.js';
import {
  createInMemoryAdminTenantDataStore,
  createPgAdminTenantDataStore,
  type AdminTenantDataStorePort,
} from './modules/admin/admin-tenant.store.js';
import { registerAdminAuthRoutes, registerMerchantAuthRoutes } from './modules/auth/auth.routes.js';
import { createAuthService } from './modules/auth/auth.service.js';
import {
  createInMemoryAuthDataStore,
  createPgAuthDataStore,
  type AuthDataStorePort,
} from './modules/auth/auth.store.js';
import { hashPassword, isStrongPassword } from './modules/auth/password.js';
import { registerPublicBillingRoutes } from './modules/billing/billing.routes.js';
import { registerMerchantKybRoutes } from './modules/kyb/kyb.routes.js';
import { createKybService, createMockKybProvider, type KybProviderPort } from './modules/kyb/kyb.service.js';
import { registerMerchantStoreRoutes } from './modules/store/store.routes.js';
import { createStoreService } from './modules/store/store.service.js';
import {
  createInMemoryStoreDataStore,
  createPgStoreDataStore,
  type StoreDataStorePort,
} from './modules/store/store.store.js';
import { createInviteService } from './modules/team/invite.service.js';
import { registerMerchantTeamRoutes, registerPublicInviteRoutes } from './modules/team/team.routes.js';
import { createTeamService } from './modules/team/team.service.js';
import {
  createInMemoryTeamDataStore,
  createPgTeamDataStore,
  type TeamDataStorePort,
} from './modules/team/team.store.js';
import { createAuthGuards } from './plugins/auth-guard.js';
import { registerErrorAndTraceHooks } from './plugins/error-handler.js';

export interface BuildAppOptions {
  readonly env?: ApiEnv;
  readonly db?: DbPoolHandle;
  readonly redis?: RedisHandle;
  readonly lock?: DistributedLockPort;
  readonly kybProvider?: KybProviderPort;
  readonly smsProvider?: SmsProviderPort;
  readonly smsService?: SmsService;
  readonly sessionStore?: SessionStorePort;
  readonly inMemoryDb?: InMemoryDatabaseState;
  readonly authDataStore?: AuthDataStorePort;
  readonly storeDataStore?: StoreDataStorePort;
  readonly teamDataStore?: TeamDataStorePort;
  readonly adminTenantDataStore?: AdminTenantDataStorePort;
  readonly readinessCheck?: () => Promise<boolean>;
}

async function checkInfraReadiness(db?: DbPoolHandle, redis?: RedisHandle): Promise<boolean> {
  const checks: Promise<boolean>[] = [];
  if (db) checks.push(db.ping());
  if (redis) checks.push(redis.ping());
  if (checks.length === 0) return true;
  const results = await Promise.all(checks);
  return results.every(Boolean);
}

/**
 * Composition Root（组合根）：显式工厂装配 PG/Redis 基础设施、分布式锁、认证守卫与三域隔离路由
 */
export async function buildApp(opts: BuildAppOptions = {}): Promise<FastifyInstance> {
  const env = opts.env ?? loadEnv();
  const logger = createLogger('lingshu-api', env.LOG_LEVEL);

  const ownsDb = !opts.db && Boolean(env.DATABASE_URL);
  const dbHandle =
    opts.db ??
    (env.DATABASE_URL
      ? createDbPool({ connectionString: env.DATABASE_URL, applicationName: 'lingshu-api', logger })
      : undefined);

  const ownsRedis = !opts.redis && Boolean(env.REDIS_URL);
  const redisHandle =
    opts.redis ??
    (env.REDIS_URL ? createRedisClient({ url: env.REDIS_URL, purpose: 'general', logger }) : undefined);

  const lock: DistributedLockPort =
    opts.lock ?? (redisHandle ? createRedisLock(redisHandle.client, logger) : createInMemoryLock(logger));

  // P0-2 修复：无 PG 时创建唯一共享内存数据库状态，分别注入 auth / store / team / admin
  const memState = dbHandle ? undefined : (opts.inMemoryDb ?? createInMemoryDatabaseState());

  const authDataStore: AuthDataStorePort =
    opts.authDataStore ??
    (dbHandle ? createPgAuthDataStore(dbHandle.db) : createInMemoryAuthDataStore(memState!));

  const storeDataStore: StoreDataStorePort =
    opts.storeDataStore ??
    (dbHandle ? createPgStoreDataStore(dbHandle.db) : createInMemoryStoreDataStore(memState!));

  const teamDataStore: TeamDataStorePort =
    opts.teamDataStore ??
    (dbHandle ? createPgTeamDataStore(dbHandle.db) : createInMemoryTeamDataStore(memState!));

  const adminTenantDataStore: AdminTenantDataStorePort =
    opts.adminTenantDataStore ??
    (dbHandle ? createPgAdminTenantDataStore(dbHandle.db) : createInMemoryAdminTenantDataStore(memState!));

  // 仅非生产内存态联调支持通过环境变量初始化管理员（严禁硬编码密码）
  if (
    env.NODE_ENV !== 'production' &&
    !dbHandle &&
    !opts.authDataStore &&
    process.env.ADMIN_SEED_MOBILE &&
    process.env.ADMIN_SEED_PASSWORD &&
    isStrongPassword(process.env.ADMIN_SEED_PASSWORD)
  ) {
    const passwordHash = await hashPassword(process.env.ADMIN_SEED_PASSWORD);
    await authDataStore.upsertPlatformAdmin({
      mobile: process.env.ADMIN_SEED_MOBILE.trim(),
      displayName: process.env.ADMIN_SEED_NAME?.trim() || '平台管理员',
      passwordHash,
    });
    logger.info({ role: 'platform_admin' }, '非生产内存态已按环境变量初始化平台管理员');
  }

  const sessionStore: SessionStorePort =
    opts.sessionStore ?? (redisHandle ? createRedisSessionStore(redisHandle.client) : createInMemorySessionStore());

  const smsProvider: SmsProviderPort =
    opts.smsProvider ??
    (env.SMS_PROVIDER === 'aliyun'
      ? createAliyunSmsAdapter(
          {
            accessKeyId: env.ALIYUN_SMS_ACCESS_KEY_ID ?? '',
            accessKeySecret: env.ALIYUN_SMS_ACCESS_KEY_SECRET ?? '',
            signName: env.ALIYUN_SMS_SIGN_NAME ?? '',
            templateCode: env.ALIYUN_SMS_TEMPLATE_CODE ?? '',
            notifyTemplateCodes: {
              member_created: env.ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_MEMBER_CREATED,
              password_reset: env.ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_PASSWORD_RESET,
              join_request_approved: env.ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_JOIN_APPROVED,
            },
          },
          logger,
        )
      : createDevFixedSmsAdapter(logger));

  const smsService: SmsService =
    opts.smsService ??
    (redisHandle
      ? createRedisSmsService({ redis: redisHandle.client, provider: smsProvider, env, logger })
      : createInMemorySmsService({ provider: smsProvider, env, logger }));

  const guards = createAuthGuards({ sessionStore, dataStore: authDataStore, env });
  const authService = createAuthService({ dataStore: authDataStore, sessionStore, smsService, logger });
  const storeService = createStoreService({ storeStore: storeDataStore, sessionStore, lock, logger });
  const teamService = createTeamService({ teamStore: teamDataStore, sessionStore, smsProvider, lock, logger });
  const inviteService = createInviteService({ teamStore: teamDataStore, smsService, smsProvider, lock, logger });
  const adminTenantService = createAdminTenantService({ adminTenantStore: adminTenantDataStore, sessionStore, logger });
  const kybService = createKybService({
    provider: opts.kybProvider ?? createMockKybProvider(),
    logger,
  });

  const app = Fastify({
    loggerInstance: logger as unknown as FastifyBaseLogger,
  });

  let isShuttingDown = false;

  const allowedOrigins = (env.CORS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const corsOrigin =
    env.NODE_ENV === 'production'
      ? allowedOrigins.length > 0
        ? allowedOrigins
        : false
      : true;

  await app.register(cors, { origin: corsOrigin, credentials: true });
  await app.register(cookie, { secret: env.COOKIE_SECRET });
  registerErrorAndTraceHooks(app);

  // 健康探针：/healthz 与 /readyz
  app.get('/healthz', async (req) => ApiResult.ok({ status: 'ok' }, req.traceId));
  app.get('/readyz', async (req, reply) => {
    if (isShuttingDown) {
      return reply.status(503).send(ApiResult.ok({ status: 'draining' }, req.traceId));
    }
    const ready = opts.readinessCheck ? await opts.readinessCheck() : await checkInfraReadiness(dbHandle, redisHandle);
    return reply.status(ready ? 200 : 503).send(ApiResult.ok({ status: ready ? 'ready' : 'not_ready' }, req.traceId));
  });

  // 三域显式入口与 Path 物理隔离：merchant / admin / public
  await app.register(
    async (merchantApp) => {
      registerMerchantAuthRoutes(merchantApp, { authService, guards, env });
      registerMerchantKybRoutes(merchantApp, { kybService, lock, guards });
      registerMerchantStoreRoutes(merchantApp, { storeService, guards });
      registerMerchantTeamRoutes(merchantApp, { teamService, inviteService, guards });
    },
    { prefix: '/api/v1/merchant' },
  );

  await app.register(
    async (adminApp) => {
      registerAdminAuthRoutes(adminApp, { authService, guards, env });
      registerAdminTenantRoutes(adminApp, { adminTenantService, guards });
      registerAdminOpsRoutes(adminApp, { adminTenantService, guards });
    },
    { prefix: '/api/v1/admin' },
  );

  await app.register(
    async (publicApp) => {
      registerPublicBillingRoutes(publicApp);
      registerPublicInviteRoutes(publicApp, { inviteService });
    },
    { prefix: '/api/v1/public' },
  );

  app.addHook('onClose', async () => {
    isShuttingDown = true;
    if (ownsRedis && redisHandle) await redisHandle.close();
    if (ownsDb && dbHandle) await dbHandle.close();
  });

  return app;
}
