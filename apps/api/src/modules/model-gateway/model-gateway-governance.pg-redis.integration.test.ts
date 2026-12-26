import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  IdFactory,
  PLATFORM_TENANT_ID,
  type ModelAssetId,
  type ModelProviderId,
  type ModelRoutingProfileId,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  createDbPool,
  modelAssetRepository,
  modelInvocationLogRepository,
  modelProviderRepository,
  modelRoutingProfileRepository,
  withPlatformAdminTransaction,
} from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import {
  createModelConfigCache,
  createRedisCircuitBreaker,
  createRedisStickyStore,
  encryptApiKey,
  type ModelRuntimeClient,
} from '@lingshu/model-runtime';
import { createLogger } from '@lingshu/shared';
import { computeCacheNetSavingsMicros, createModelGatewayObservabilityOps } from './model-gateway-observability.helpers.js';
import { computeGatewayReadiness } from './model-gateway-bff.helpers.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

describe('Model Gateway Governance (SQL 聚合 / Canary 切主 / 会话对账 / 粘滞 / 漂移就绪度) PG+Redis 集成测试',
  () => {
    const logger = createLogger('test:model-gateway-governance');
    let dbPool: ReturnType<typeof createDbPool>;
    let redis: ReturnType<typeof createRedisClient>;
    const suffix = Date.now().toString(36);
    const providerId = IdFactory.modelProvider() as ModelProviderId;
    const assetAId = IdFactory.modelAsset() as ModelAssetId;
    const assetBId = IdFactory.modelAsset() as ModelAssetId;
    const profileId = IdFactory.modelRoutingProfile() as ModelRoutingProfileId;
    const profileKey = `test.gov.${suffix}`;
    const modelKeyA = `llm.gov${suffix}.alpha`;
    const modelKeyB = `llm.gov${suffix}.beta`;
    const sessionId = IdFactory.session();
    const threadId = IdFactory.agentThread();
    const turnId = IdFactory.agentTurn();
    const runId = IdFactory.agentRun();
    const agentCode = 'concierge';
    const tenantId = `tn_gov_${suffix}` as TenantId;
    const actorUserId = `usr_gov_${suffix}` as UserId;
    const createdLogIds: string[] = [];

    const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
      dbPool = createDbPool({ connectionString: TEST_DB_URL!, logger });
      await assertTestPing(await dbPool.ping(), 'PostgreSQL');
      redis = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
      await assertTestPing(await redis.ping(), 'Redis');

      await withPlatformAdminTransaction(dbPool.db, async (tx) => {
        await modelProviderRepository.createPlatform(tx, {
          id: providerId,
          providerCode: `gov${suffix}`,
          displayName: `治理测试渠道_${suffix}`,
          preset: 'custom',
          customProtocol: 'openai_chat',
          customBaseUrl: 'https://api.example.invalid/v1',
          encryptedApiKey: encryptApiKey('sk-test-gov', 'dev-secret-32-chars-minimum-0000'),
          apiKeyMask: 'sk-***gov',
          createdBy: actorUserId,
        });
        await modelAssetRepository.createPlatform(tx, {
          id: assetAId,
          providerId,
          modelKey: modelKeyA,
          providerModelId: 'alpha-v1',
          modelSlug: 'alpha',
          displayName: 'Alpha 主模型',
          modelType: 'llm',
          capabilities: ['chat', 'structured', 'tool_use'],
          thinkingMode: 'none',
          configJson: { contextWindowTokens: 128_000, maxOutputTokens: 8_192 },
          createdBy: actorUserId,
        });
        await modelAssetRepository.createPlatform(tx, {
          id: assetBId,
          providerId,
          modelKey: modelKeyB,
          providerModelId: 'beta-v1',
          modelSlug: 'beta',
          displayName: 'Beta 灰度模型',
          modelType: 'llm',
          capabilities: ['chat', 'structured', 'tool_use'],
          thinkingMode: 'none',
          configJson: { contextWindowTokens: 128_000, maxOutputTokens: 8_192 },
          createdBy: actorUserId,
        });
        await dbPool.pool.query(
          `INSERT INTO model_routing_profiles (
             id, profile_key, display_name, required_capabilities, routing_mode,
             fast_chain_json, pro_chain_json, sticky_ttl_seconds, canary_config_json, created_by, updated_by
           ) VALUES ($1, $2, $3, $4::jsonb, 'auto_tier', $5::jsonb, $6::jsonb, 900, $7::jsonb, $8, $8)`,
          [
            profileId,
            profileKey,
            '治理测试策略',
            JSON.stringify(['chat']),
            JSON.stringify([modelKeyA]),
            JSON.stringify([modelKeyA]),
            JSON.stringify({
              enabled: true,
              percent: 20,
              whitelistTenantIds: [tenantId],
              fastModelKey: modelKeyB,
              startedAt: new Date(Date.now() - 60_000).toISOString(),
            }),
            actorUserId,
          ],
        );

        // 写入 3 条真实调用日志（2 条主链含粘滞/JEV/缓存，1 条灰度含回退）
        const logs = [
          {
            id: IdFactory.modelInvocation(),
            traceId: IdFactory.trace(),
            idempotencyKey: `idem_gov_1_${suffix}`,
            tenantId,
            userId: actorUserId,
            callMode: 'profile' as const,
            profileKey,
            routingMode: 'auto_tier' as const,
            resolvedTier: 'fast' as const,
            tierDecisionSource: 'custom_router' as const,
            capabilityFamily: 'chat.stream',
            resourcePool: 'standard' as const,
            providerId,
            modelKey: modelKeyA,
            protocol: 'openai_chat' as const,
            fallbackTraceJson: [{ attempt: 1, modelKey: modelKeyA, status: 'SUCCEEDED' as const }],
            inputUncachedTokens: 1_000,
            inputCachedTokens: 3_000,
            cacheWriteTokens: 500,
            outputTokens: 200,
            reasoningTokens: 0,
            ttftMs: 400,
            totalLatencyMs: 2_400,
            status: 'SUCCEEDED' as const,
            billingMode: 'CREDIT_HOLD_COMMIT' as const,
            chargedPoints: 12,
            costCnyMicros: 5_000,
            costUnpriced: false,
            jsonRepairLevel: 'L1' as const,
            agentTraceJson: { sessionId, threadId, turnId, runId, stepSeq: 1, agentCode },
            trafficLane: 'primary' as const,
            stickyHit: true,
            canaryFallback: false,
            tierDecisionLatencyMs: 120,
          },
          {
            id: IdFactory.modelInvocation(),
            traceId: IdFactory.trace(),
            idempotencyKey: `idem_gov_2_${suffix}`,
            tenantId,
            userId: actorUserId,
            callMode: 'profile' as const,
            profileKey,
            routingMode: 'auto_tier' as const,
            resolvedTier: 'fast' as const,
            tierDecisionSource: 'custom_router_fallback' as const,
            capabilityFamily: 'chat.stream',
            resourcePool: 'standard' as const,
            providerId,
            modelKey: modelKeyA,
            protocol: 'openai_chat' as const,
            fallbackTraceJson: [{ attempt: 1, modelKey: modelKeyA, status: 'SUCCEEDED' as const }],
            inputUncachedTokens: 1_000,
            inputCachedTokens: 1_000,
            cacheWriteTokens: 0,
            outputTokens: 100,
            reasoningTokens: 0,
            ttftMs: 600,
            totalLatencyMs: 1_600,
            status: 'SUCCEEDED' as const,
            billingMode: 'CREDIT_HOLD_COMMIT' as const,
            chargedPoints: 8,
            costCnyMicros: 3_000,
            costUnpriced: false,
            jsonRepairLevel: 'NONE' as const,
            agentTraceJson: { sessionId, threadId, turnId, runId, stepSeq: 2, agentCode },
            trafficLane: 'primary' as const,
            stickyHit: false,
            canaryFallback: false,
            tierDecisionLatencyMs: 805,
          },
          {
            id: IdFactory.modelInvocation(),
            traceId: IdFactory.trace(),
            idempotencyKey: `idem_gov_3_${suffix}`,
            tenantId,
            userId: actorUserId,
            callMode: 'profile' as const,
            profileKey,
            routingMode: 'auto_tier' as const,
            resolvedTier: 'fast' as const,
            tierDecisionSource: 'rule_engine' as const,
            capabilityFamily: 'chat.stream',
            resourcePool: 'standard' as const,
            providerId,
            modelKey: modelKeyA,
            protocol: 'openai_chat' as const,
            fallbackTraceJson: [
              { attempt: 1, modelKey: modelKeyB, status: 'FAILED' as const },
              { attempt: 2, modelKey: modelKeyA, status: 'SUCCEEDED' as const },
            ],
            inputUncachedTokens: 500,
            inputCachedTokens: 500,
            cacheWriteTokens: 0,
            outputTokens: 100,
            reasoningTokens: 0,
            ttftMs: 500,
            totalLatencyMs: 1_500,
            status: 'SUCCEEDED' as const,
            billingMode: 'CREDIT_HOLD_COMMIT' as const,
            chargedPoints: 5,
            costCnyMicros: 2_000,
            costUnpriced: false,
            agentTraceJson: { sessionId, threadId, turnId, runId, stepSeq: 3, agentCode },
            trafficLane: 'canary' as const,
            stickyHit: null,
            canaryFallback: true,
            tierDecisionLatencyMs: null,
          },
        ];
        for (const l of logs) {
          createdLogIds.push(l.id);
          await modelInvocationLogRepository.insert(tx, l);
        }
      });
    });
    beforeEach(ensureSuiteReady);

    afterAll(async () => {
      try {
        if (createdLogIds.length > 0) {
          // model_invocation_logs 受 RLS 保护，必须走平台事务才能删掉本轮测试日志
          await withPlatformAdminTransaction(dbPool.db, async (tx) => {
            await tx.execute(`DELETE FROM model_invocation_logs WHERE tenant_id = '${tenantId}'`);
          });
        }
        await dbPool.pool.query('DELETE FROM audit_logs WHERE actor_user_id = $1', [actorUserId]);
        await dbPool.pool.query('DELETE FROM model_routing_profiles WHERE id = $1', [profileId]);
        await dbPool.pool.query('DELETE FROM model_assets WHERE id = ANY($1::text[])', [[assetAId, assetBId]]);
        await dbPool.pool.query('DELETE FROM model_providers WHERE id = $1', [providerId]);
        await redis.client.del(`ls:${tenantId}:model_sticky:${profileKey}:fast:${sessionId}`);
      } finally {
        await redis.close();
        await dbPool.close();
      }
    });

    it('SQL 精细聚合大盘、缓存净节省 BigInt 精算、会话对账与真机 Redis 粘滞均符合口径', async () => {
      const configCache = createModelConfigCache({
        db: dbPool.db,
        redis: redis.client,
        credentialSecret: 'dev-secret-32-chars-minimum-0000',
      });
      const circuitBreaker = createRedisCircuitBreaker(redis.client);
      const stickyStore = createRedisStickyStore(redis.client, logger);

      // 真机 Redis 粘滞读写验证
      await stickyStore.setStickyModel({
        tenantId,
        profileKey,
        tier: 'fast',
        affinityKey: sessionId,
        modelKey: modelKeyA,
        ttlSeconds: 120,
      });
      const gotSticky = await stickyStore.getStickyModel({
        tenantId,
        profileKey,
        tier: 'fast',
        affinityKey: sessionId,
      });
      expect(gotSticky).toBe(modelKeyA);

      const obsOps = createModelGatewayObservabilityOps({
        db: dbPool.db,
        runtimeClient: {} as ModelRuntimeClient,
        configCache,
        loadAllModelMetersMap: async () =>
          new Map([
            [
              modelKeyA,
              {
                meterKey: modelKeyA,
                status: 'ACTIVE',
                costConfig: {
                  mode: 'LLM_TOKEN',
                  inputUncachedPricePerMillionMicros: 2_000_000,
                  inputCachedPricePerMillionMicros: 500_000,
                  cacheWritePricePerMillionMicros: 2_500_000,
                  outputPricePerMillionMicros: 8_000_000,
                },
              } as never,
            ],
          ]),
      });

      const overview = await obsOps.getOverviewMetrics({
        window: '24h',
        trafficSource: 'all',
        profileKey,
      });
      expect(overview.kpis.totalCalls).toBe(3);
      expect(overview.kpis.failedCalls).toBe(0);
      expect(overview.experienceKpis.ttftP50Ms).toBe(500);
      expect(overview.experienceKpis.tpotP50TokensPerSec).toBe(100);
      expect(overview.experienceKpis.stickyHitCalls).toBe(1);
      expect(overview.experienceKpis.stickyEligibleCalls).toBe(2);
      expect(overview.experienceKpis.stickyHitRateBps).toBe(5_000);
      expect(overview.experienceKpis.cacheHitRateBps).toBeGreaterThan(6_000);
      // 4500 cached * (2M - 0.5M) / 1M = 6750; write penalty = 500 * (2.5M - 2M) / 1M = 250; net = 6500 micros
      expect(overview.experienceKpis.cacheNetSavingsMicros).toBe(6_500);
      expect(overview.governance.jevObservability.totalCalls).toBe(2);
      expect(overview.governance.jevObservability.fallbackCalls).toBe(1);
      expect(overview.governance.jevObservability.p95LatencyMs).toBeGreaterThanOrEqual(700);
      expect(overview.governance.failover.canaryFallbackCalls).toBe(1);
      expect(overview.governance.jsonRepair.totalEligibleCalls).toBe(2);
      expect(overview.governance.jsonRepair.totalRepairedCalls).toBe(1);

      // 会话聚合对账验证
      const invRes = await obsOps.listInvocations({ page: 1, pageSize: 20, keyword: sessionId });
      expect(invRes.total).toBe(3);
      expect(invRes.sessionSummary).toMatchObject({
        matchType: 'session',
        matchValue: sessionId,
        totalCalls: 3,
        totalOutputTokens: 400,
        totalCostCnyMicros: 10_000,
        totalChargedPoints: 25,
      });

      // Canary 对比与一键全量切主（原主顺延第一备选）
      const compare = await obsOps.getCanaryCompare({
        profileKey,
        tier: 'fast',
        window: '24h',
        trafficSource: 'all',
      });
      expect(compare.primary.calls).toBe(2);
      expect(compare.canary.calls).toBe(1);
      expect(compare.canary.fallbackCalls).toBe(1);
      expect(compare.lowSampleWarning).toBe(true);
      expect(compare.highFallbackWarning).toBe(true);

      const adminCtx = {
        tenantId: PLATFORM_TENANT_ID,
        userId: actorUserId,
        role: 'platform_admin' as const,
        traceId: IdFactory.trace() as TraceId,
      };
      const promoted = await obsOps.promoteCanary(adminCtx, { profileKey, tier: 'fast' });
      expect(promoted.promotedModelKey).toBe(modelKeyB);
      expect(promoted.canaryConfigJson?.enabled).toBe(false);

      const updatedProfile = await withPlatformAdminTransaction(dbPool.db, (tx) =>
        modelRoutingProfileRepository.findByProfileKeyPlatform(tx, profileKey),
      );
      // 灰度模型置首，原主模型自动顺延为第一备选
      expect(updatedProfile?.fastChainJson).toEqual([modelKeyB, modelKeyA]);

      // 漂移就绪度与忽略降噪验证
      await withPlatformAdminTransaction(dbPool.db, (tx) =>
        modelAssetRepository.updateDriftStatusPlatform(tx, assetAId, {
          driftStatus: 'UPSTREAM_MISSING',
          driftFingerprint: 'missing:alpha-v1',
          driftDetailsJson: null,
          driftDetectedAt: new Date(),
          clearIgnore: false,
        }),
      );
      const readiness1 = await computeGatewayReadiness({ db: dbPool.db, circuitBreaker }, new Map());
      expect(readiness1.upstreamMissingModelsCount).toBeGreaterThanOrEqual(1);
      expect(readiness1.upstreamMissingAffectedProfilesCount).toBeGreaterThanOrEqual(1);

      await withPlatformAdminTransaction(dbPool.db, (tx) =>
        modelAssetRepository.ignoreDriftPlatform(tx, assetAId, {
          driftFingerprint: 'missing:alpha-v1',
          ignoredBy: actorUserId,
        }),
      );
      const readiness2 = await computeGatewayReadiness({ db: dbPool.db, circuitBreaker }, new Map());
      expect(readiness2.upstreamMissingModelsCount).toBe(readiness1.upstreamMissingModelsCount - 1);

      // 纯函数边界验证
      expect(computeCacheNetSavingsMicros([], new Map())).toEqual({ netSavingsMicros: null, pricedCalls: 0 });

      const failedLogId = IdFactory.modelInvocation();
      createdLogIds.push(failedLogId);
      await withPlatformAdminTransaction(dbPool.db, (tx) =>
        modelInvocationLogRepository.insert(tx, {
          id: failedLogId,
          traceId: IdFactory.trace(),
          idempotencyKey: `idem_gov_fail_${suffix}`,
          tenantId,
          userId: actorUserId,
          callMode: 'profile',
          profileKey,
          routingMode: 'auto_tier',
          resolvedTier: 'fast',
          tierDecisionSource: 'rule_engine',
          capabilityFamily: 'chat.invoke',
          resourcePool: 'standard',
          providerId,
          modelKey: modelKeyA,
          protocol: 'openai_chat',
          fallbackTraceJson: [{ attempt: 1, modelKey: modelKeyA, status: 'FAILED' }],
          inputUncachedTokens: 10,
          inputCachedTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          ttftMs: null,
          totalLatencyMs: 80,
          status: 'FAILED',
          errorCode: 'MODEL_PROVIDER_UNAVAILABLE',
          billingMode: 'CREDIT_HOLD_COMMIT',
          chargedPoints: 0,
          costCnyMicros: 0,
          costUnpriced: false,
        }),
      );
      const overviewAfterFail = await obsOps.getOverviewMetrics({
        window: '24h',
        trafficSource: 'all',
        profileKey,
      });
      expect(overviewAfterFail.kpis.totalCalls).toBe(4);
      expect(overviewAfterFail.kpis.failedCalls).toBe(1);
    });
  },
);
