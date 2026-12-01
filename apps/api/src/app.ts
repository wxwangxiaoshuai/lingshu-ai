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
import { createAuthGuards } from './plugins/auth-guard.js';
import { registerErrorAndTraceHooks } from './plugins/error-handler.js';
import { registerAuthRoutes } from './modules/auth/auth.routes.js';
import { createAuthService } from './modules/auth/auth.service.js';
import {
  createInMemoryAuthDataStore,
  createPgAuthDataStore,
  type AuthDataStorePort,
} from './modules/auth/auth.store.js';
import { hashPassword, isStrongPassword } from './modules/auth/password.js';
import {
  createInMemorySessionStore,
  createRedisSessionStore,
  type SessionStorePort,
} from './modules/auth/session.store.js';
import {
  createAliyunSmsAdapter,
  createDevFixedSmsAdapter,
  type SmsProviderPort,
} from './modules/auth/sms.port.js';
import {
  createInMemorySmsService,
  createRedisSmsService,
  type SmsService,
} from './modules/auth/sms.service.js';
import { createKybService, createMockKybProvider, type KybProviderPort } from './modules/kyb/kyb.service.js';
import { registerM1Routes } from './modules/m1/m1.routes.js';

export interface BuildAppOptions {
  readonly env?: ApiEnv;
  readonly db?: DbPoolHandle;
  readonly redis?: RedisHandle;
  readonly lock?: DistributedLockPort;
  readonly kybProvider?: KybProviderPort;
  readonly smsProvider?: SmsProviderPort;
  readonly smsService?: SmsService;
  readonly sessionStore?: SessionStorePort;
  readonly authDataStore?: AuthDataStorePort;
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
 * Composition Root（组合根）：显式工厂装配 PG/Redis 基础设施、分布式锁、认证守卫与业务路由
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

  const dataStore: AuthDataStorePort =
    opts.authDataStore ?? (dbHandle ? createPgAuthDataStore(dbHandle.db) : createInMemoryAuthDataStore());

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
    await dataStore.upsertPlatformAdmin({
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
          },
          logger,
        )
      : createDevFixedSmsAdapter(logger));

  const smsService: SmsService =
    opts.smsService ??
    (redisHandle
      ? createRedisSmsService({ redis: redisHandle.client, provider: smsProvider, env, logger })
      : createInMemorySmsService({ provider: smsProvider, env, logger }));

  const guards = createAuthGuards({ sessionStore, dataStore, env });
  const authService = createAuthService({ dataStore, sessionStore, smsService, logger });

  const app = Fastify({
    loggerInstance: logger as unknown as FastifyBaseLogger,
  });

  let isShuttingDown = false;

  // P1-6：生产环境强制校验 CORS 白名单，严禁反射任意 Origin + credentials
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

  // 健康探针：/healthz（进程存活）与 /readyz（PG/Redis 就绪检查，滚动发布零中断必备）
  app.get('/healthz', async (req) => ApiResult.ok({ status: 'ok' }, req.traceId));
  app.get('/readyz', async (req, reply) => {
    if (isShuttingDown) {
      return reply.status(503).send(ApiResult.ok({ status: 'draining' }, req.traceId));
    }
    const ready = opts.readinessCheck ? await opts.readinessCheck() : await checkInfraReadiness(dbHandle, redisHandle);
    return reply.status(ready ? 200 : 503).send(ApiResult.ok({ status: ready ? 'ready' : 'not_ready' }, req.traceId));
  });

  const kybService = createKybService({
    provider: opts.kybProvider ?? createMockKybProvider(),
    logger,
  });

  registerAuthRoutes(app, { authService, guards, env });
  registerM1Routes(app, { kybService, lock, guards, dataStore });

  app.addHook('onClose', async () => {
    isShuttingDown = true;
    if (ownsRedis && redisHandle) await redisHandle.close();
    if (ownsDb && dbHandle) await dbHandle.close();
  });

  return app;
}
