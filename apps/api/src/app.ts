import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import { ApiResult, createLogger } from '@lingshu/shared';
import { loadEnv, type ApiEnv } from './config/env.js';
import { registerErrorAndTraceHooks } from './plugins/error-handler.js';
import { createKybService, createMockKybProvider, type KybProviderPort } from './modules/kyb/kyb.service.js';
import { registerM1Routes } from './modules/m1/m1.routes.js';

export interface BuildAppOptions {
  readonly env?: ApiEnv;
  readonly kybProvider?: KybProviderPort;
  readonly readinessCheck?: () => Promise<boolean>;
}

/**
 * Composition Root（组合根）：显式工厂装配全部插件、适配器与业务路由
 */
export async function buildApp(opts: BuildAppOptions = {}): Promise<FastifyInstance> {
  const env = opts.env ?? loadEnv();
  const logger = createLogger('lingshu-api', env.LOG_LEVEL);

  const app = Fastify({
    loggerInstance: logger as unknown as FastifyBaseLogger,
  });

  let isShuttingDown = false;

  await app.register(cors, { origin: true, credentials: true });
  await app.register(cookie, { secret: env.COOKIE_SECRET });
  registerErrorAndTraceHooks(app);

  // 健康探针：/healthz（进程存活）与 /readyz（就绪检查，滚动发布零中断必备）
  app.get('/healthz', async (req) => ApiResult.ok({ status: 'ok' }, req.traceId));
  app.get('/readyz', async (req, reply) => {
    if (isShuttingDown) {
      return reply.status(503).send(ApiResult.ok({ status: 'draining' }, req.traceId));
    }
    const ready = opts.readinessCheck ? await opts.readinessCheck() : true;
    return reply.status(ready ? 200 : 503).send(ApiResult.ok({ status: ready ? 'ready' : 'not_ready' }, req.traceId));
  });

  const kybService = createKybService({
    provider: opts.kybProvider ?? createMockKybProvider(),
    logger,
  });

  registerM1Routes(app, { kybService });

  app.addHook('onClose', async () => {
    isShuttingDown = true;
  });

  return app;
}
