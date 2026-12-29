import {
  createDbPool,
  seedOfficialAgentCapabilities,
  seedSystemInternalConnectors,
} from '@lingshu/db';
import {
  OFFICIAL_KB_SEEDS,
  seedOfficialKnowledgeBases,
  type OfficialKbEmbeddingProvider,
} from '@lingshu/kb';
import {
  KB_CONSTANTS,
  PLATFORM_TENANT_ID,
  SYSTEM_KB_SEED_ACTOR_ID,
  SYSTEM_ROUTING_PROFILE_KEYS,
  createLogger,
  type TenantContext,
  type TraceId,
} from '@lingshu/shared';
import { createModelRuntime, type ModelBillingPort } from '@lingshu/model-runtime';
import { createRedisClient } from '@lingshu/redis';

const logger = createLogger('official-seed');

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  const redisUrl = process.env.REDIS_URL;
  if (!databaseUrl) {
    throw new Error('缺少环境变量 DATABASE_URL，无法执行官方知识库与行业技能初始化');
  }

  const allowMissingEmbedding = process.argv.includes('--allow-missing-embedding');
  const dbHandle = createDbPool({
    connectionString: databaseUrl,
    applicationName: 'lingshu-official-seed',
    logger,
  });
  const redisHandle = redisUrl
    ? createRedisClient({ url: redisUrl, purpose: 'general', logger })
    : null;

  try {
    let embeddingProvider: OfficialKbEmbeddingProvider | null = null;
    if (redisHandle) {
      // 官方知识库向量化归属平台成本（PLATFORM_TENANT_ID），严禁扣减任何租户积分
      const platformZeroBillingPort: ModelBillingPort = {
        async getActiveMeterPolicy() {
          return { active: false, freeOnFailure: true, chargeStrategy: 'PLATFORM_ABSORBED' };
        },
        async estimateAndHold() {
          return { holdId: `hold_platform_seed_${Date.now()}`, estimatedPoints: 0 };
        },
        async settleCommit() {
          return { actualPoints: 0, costCnyMicros: 0 };
        },
        async releaseHold() {
          return;
        },
        async calculateSubCallMetering() {
          return { points: 0, costCnyMicros: 0 };
        },
        async calculatePlatformCost() {
          return { costCnyMicros: 0 };
        },
        async renewHold() {
          return { renewed: true, status: 'HELD' };
        },
      };
      const runtime = createModelRuntime({
        db: dbHandle.db,
        redis: redisHandle.client,
        credentialSecret: process.env.MODEL_CREDENTIAL_SECRET ?? 'dev-model-credential-secret-change-me',
        billingPort: platformZeroBillingPort,
        ssrfOptions: { allowHttpForLocalMock: process.env.NODE_ENV !== 'production' },
      });
      const platformCtx: TenantContext = {
        tenantId: PLATFORM_TENANT_ID,
        userId: SYSTEM_KB_SEED_ACTOR_ID,
        role: 'platform_admin',
        traceId: `trc_official_seed_${Date.now()}` as TraceId,
      };
      embeddingProvider = {
        modelKey: 'embedding.default',
        dimensions: KB_CONSTANTS.DEFAULT_EMBEDDING_DIMENSIONS,
        async embedBatch(texts) {
          const res = await runtime.client.embedding.embedBatch(platformCtx, {
            target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.KB_EMBEDDING },
            idempotencyKey: `official_kb_seed_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            texts: [...texts],
            dimensions: KB_CONSTANTS.DEFAULT_EMBEDDING_DIMENSIONS,
          });
          return res.vectors;
        },
      };
    }

    const kbResult = await seedOfficialKnowledgeBases({
      db: dbHandle.db,
      logger,
      specs: OFFICIAL_KB_SEEDS,
      embeddingProvider,
    });
    logger.info({ kbResult }, '11 个平台级官方知识库 Seed 执行完成');

    const agentResult = await seedOfficialAgentCapabilities(dbHandle.db);
    logger.info({ agentResult }, '官方数字员工与 29 通用 + 24 行业技能 Seed 执行完成');

    const connectorResult = await seedSystemInternalConnectors(dbHandle.db);
    logger.info({ connectorResult }, '平台内置付费连接器（北大法宝 / 企查查）Seed 执行完成');

    if (kbResult.failedDocs.length > 0 && !allowMissingEmbedding) {
      logger.warn(
        { failedCount: kbResult.failedDocs.length, sample: kbResult.failedDocs.slice(0, 3) },
        '部分官方文档因未配置平台向量化模型而标记为 FAILED；配好模型 Key 后重跑 pnpm official:seed 即可幂等补齐',
      );
      process.exitCode = 1;
    }
  } finally {
    await Promise.all([dbHandle.close(), redisHandle?.close()]);
  }
}

main().catch((err) => {
  logger.error({ err }, '官方知识库与行业技能初始化失败');
  process.exit(1);
});
