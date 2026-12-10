import { calculateUsageMetering, createRedisCreditGateAdapter } from '@lingshu/billing';
import {
  createMeteringService,
  createPgCatalogPricingStore,
  createPgTenantAccessGuard,
  createPricingService,
  createRedisCatalogPricingCache,
} from '@lingshu/core-domains/catalog-pricing';
import {
  createCreditQueryPort,
  createCreditService,
  createPgCreditStore,
} from '@lingshu/core-domains/credit';
import { createDbPool } from '@lingshu/db';
import { createJiebaTokenizer, createKbSearchService } from '@lingshu/kb';
import { createModelBillingAdapter, createModelRuntime } from '@lingshu/model-runtime';
import { createRedisClient, createRedisLock } from '@lingshu/redis';
import { createLogger } from '@lingshu/shared';
import { loadAgentWorkerEnv } from './config/env.js';
import { buildAgentWorkerApp } from './worker-app.js';

async function main(): Promise<void> {
  const env = loadAgentWorkerEnv();
  const logger = createLogger('agent-worker');

  // 复用 979 统一模型网关与 985/995 计费链（严禁直连厂商 SDK）
  const mrDb = createDbPool({ connectionString: env.DATABASE_URL, logger });
  const mrRedis = createRedisClient({ url: env.REDIS_URL, purpose: 'general', logger });
  const redisLock = createRedisLock(mrRedis.client, logger);

  const creditStore = createPgCreditStore(mrDb.db);
  const creditGate = createRedisCreditGateAdapter(mrRedis.client);
  const creditService = createCreditService({
    store: creditStore,
    gate: creditGate,
    lock: redisLock,
    config: {
      redisAvailTtlSeconds: 3600,
      maxActiveHoldsPerTenant: 50,
      maxSingleHoldPoints: 100_000,
      lowBalanceThresholdPoints: 100,
    },
    logger,
  });
  const creditQueryPort = createCreditQueryPort(creditStore);
  const pricingService = createPricingService({
    store: createPgCatalogPricingStore(mrDb.db),
    cache: createRedisCatalogPricingCache(mrRedis.client, logger),
    logger,
  });
  const meteringService = createMeteringService({
    pricingService,
    creditService,
    creditQueryPort,
    tenantAccessGuard: createPgTenantAccessGuard(mrDb.db),
    logger,
  });
  const modelRuntime = createModelRuntime({
    db: mrDb.db,
    redis: mrRedis.client,
    redisLock,
    credentialSecret: env.MODEL_CREDENTIAL_SECRET,
    ssrfOptions: { allowHttpForLocalMock: env.NODE_ENV !== 'production' },
    billingPort: createModelBillingAdapter({
      pricingService,
      meteringService,
      calculateUsageMetering,
    }),
  });

  // 装配 976 企业知识库检索端口，确保独立部署 agent-worker 具备 kb_search 工具能力
  const kbSearchPort = createKbSearchService({
    db: mrDb.db,
    modelRuntime: modelRuntime.client,
    tokenizer: createJiebaTokenizer(),
    logger,
  });

  const app = await buildAgentWorkerApp({
    env,
    dbHandle: mrDb,
    redisHandle: mrRedis,
    creditQueryPort,
    pricingService,
    meteringService,
    modelRuntime: modelRuntime.client,
    kbSearchPort,
    logger,
  });

  logger.info(
    {
      host: env.AGENT_WORKER_HOST,
      port: app.port,
      maxInFlight: env.AGENT_WORKER_MAX_INFLIGHT,
      cosMode: env.TENCENT_COS_MODE,
    },
    '灵枢 AI agent-worker 无状态执行宿主已就绪',
  );

  let exiting = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (exiting) return;
    exiting = true;
    logger.info({ signal, graceMs: env.AGENT_SHUTDOWN_GRACE_MS }, '收到停机信号，开始优雅排空 agent-worker');
    const forceExitTimer = setTimeout(() => {
      logger.error({ graceMs: env.AGENT_SHUTDOWN_GRACE_MS }, 'agent-worker 优雅停机超时，强制退出');
      process.exit(1);
    }, env.AGENT_SHUTDOWN_GRACE_MS + 3_000);
    forceExitTimer.unref();

    try {
      await app.close();
      await mrRedis.close();
      await mrDb.close();
      clearTimeout(forceExitTimer);
      logger.info('agent-worker 已完成全部在途 Run 排空并优雅退出');
      process.exit(0);
    } catch (err) {
      logger.error({ err }, 'agent-worker 优雅退出异常');
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  process.stderr.write(`agent-worker 启动失败: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exit(1);
});
