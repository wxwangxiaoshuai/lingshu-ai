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
import { registerErrorAndTraceHooks } from './plugins/error-handler.js';
import { createKybService, createMockKybProvider, type KybProviderPort } from './modules/kyb/kyb.service.js';
import { registerM1Routes } from './modules/m1/m1.routes.js';

export interface BuildAppOptions {
  readonly env?: ApiEnv;
  readonly db?: DbPoolHandle;
  readonly redis?: RedisHandle;
  readonly lock?: DistributedLockPort;
  readonly kybProvider?: KybProviderPort;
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
 * Composition Root（组合根）：显式工厂装配 PG/Redis 基础设施、分布式锁、插件与业务路由
 */
export async function buildApp(opts: BuildAppOptions = {}): Promise<FastifyInstance> {
  const env = opts.env ?? loadEnv();
  const logger = createLogger('lingshu-api', env.LOG_LEVEL);

  const ownsDb = !opts.db && Boolean(env.DATABASE_URL);
  const dbHandle =
    opts.db ?? (env.DATABASE_URL ? createDbPool({ connectionString: env.DATABASE_URL, applicationName: 'lingshu-api', logger }) : undefined);

  const ownsRedis = !opts.redis && Boolean(env.REDIS_URL);
  const redisHandle =
    opts.redis ?? (env.REDIS_URL ? createRedisClient({ url: env.REDIS_URL, purpose: 'general', logger }) : undefined);

  const lock: DistributedLockPort =
    opts.lock ?? (redisHandle ? createRedisLock(redisHandle.client, logger) : createInMemoryLock(logger));

  const app = Fastify({
    loggerInstance: logger as unknown as FastifyBaseLogger,
  });

  let isShuttingDown = false;

  await app.register(cors, { origin: true, credentials: true });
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

  registerM1Routes(app, { kybService, lock });

  app.addHook('onClose', async () => {
    isShuttingDown = true;
    if (ownsRedis && redisHandle) await redisHandle.close();
    if (ownsDb && dbHandle) await dbHandle.close();
  });

  return app;
}
