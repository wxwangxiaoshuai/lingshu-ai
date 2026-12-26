import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  createDbPool,
  modelRoutingProfileRepository,
  withPlatformAdminTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  acquireBatchWalkSerialLock,
  BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS,
  type BatchWalkSerialLock,
} from '../../../test/helpers/batch-walk-serial-lock.js';
import {
  buildModelKey,
  createLogger,
  IdFactory,
  PLATFORM_TENANT_ID,
  RedisKeys,
  type ModelProviderId,
  type TenantContext,
  type UserId,
} from '@lingshu/shared';
import { buildApp } from '../../app.js';
import { loadEnv, type ApiEnv } from '../../config/env.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { withPlatformSql } from '../../../test/helpers/credit-batch-walk-fixture.js';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;
const TEST_ENV: ApiEnv = loadEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  API_HOST: '127.0.0.1',
  API_PORT: '3000',
  COOKIE_SECRET: 'test-cookie-secret-1234567890',
  CORS_ALLOWED_ORIGINS: 'https://merchant.lingshu.ai',
  KYB_ID_HASH_SALT: 'test-kyb-salt-1234567890',
  MODEL_CREDENTIAL_SECRET: 'test-model-credential-secret-32chars!',
  SMS_PROVIDER: 'dev',
  SMS_DEV_FIXED_CODE: '123456',
  WECHAT_PAY_MODE: 'mock',
  TENCENT_COS_MODE: 'mock',
  KYB_ENTERPRISE_MODE: 'mock',
  KYB_FACE_MODE: 'mock',
});

const COST = {
  mode: 'LLM_TOKEN',
  inputUncachedPricePerMillionMicros: 2_000_000,
  inputCachedPricePerMillionMicros: 40_000,
  cacheWritePricePerMillionMicros: 0,
  outputPricePerMillionMicros: 8_000_000,
};
const CHARGE = {
  strategy: 'COST_MARKUP',
  markupBps: 25_000,
  pointFaceValueMicros: 10_000,
  offPeakBenefitMode: 'PLATFORM_ARBITRAGE',
  cacheBenefitMode: 'PASS_THROUGH',
};

describe('计价目录翻页读全真机验收', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  let app: FastifyInstance;
  let serial: BatchWalkSerialLock;
  const meterKeys: string[] = [];
  const providerIds: string[] = [];
  const invocationIds: string[] = [];
  let origUtilityProfile: Awaited<ReturnType<typeof modelRoutingProfileRepository.findByProfileKeyPlatform>> | null =
    null;
  const logger = createLogger('catalog-walk-it', 'silent');
  const adminCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: PLATFORM_TENANT_ID,
    userId: IdFactory.user() as UserId,
    role: 'platform_admin',
  };

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    serial = await acquireBatchWalkSerialLock(testRedisUrl!);
    dbHandle = createDbPool({ connectionString: testDbUrl!, applicationName: 'catalog-walk-it', logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
    app = await buildApp({ env: TEST_ENV, db: dbHandle, redis: redisHandle });
  });
  beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    try {
      if (origUtilityProfile) {
        const snapshot = origUtilityProfile;
        await withPlatformAdminTransaction(dbHandle.db, (tx) =>
          modelRoutingProfileRepository.updateByProfileKeyPlatform(tx, 'agent.utility', {
            displayName: snapshot.displayName,
            routingMode: snapshot.routingMode,
            fixedChainJson: snapshot.fixedChainJson,
            defaultMaxOutputTokens: snapshot.defaultMaxOutputTokens,
            status: snapshot.status,
            updatedBy: snapshot.updatedBy as UserId,
          }),
        );
        await redisHandle.client.incr(RedisKeys.modelRuntimeConfigVersion());
      }
      await withPlatformSql(dbHandle, async (query) => {
        await query('DELETE FROM model_invocation_logs WHERE id = ANY($1::text[])', [invocationIds]);
        for (const key of meterKeys) {
          await query(`DELETE FROM pricing_meter_versions WHERE meter_key = $1`, [key]);
          await query(`DELETE FROM pricing_meters WHERE meter_key = $1`, [key]);
        }
        for (const providerId of providerIds) {
          await query(`DELETE FROM model_assets WHERE provider_id = $1`, [providerId]);
          await query(`DELETE FROM model_providers WHERE id = $1`, [providerId]);
        }
      });
      for (const key of meterKeys) {
        await redisHandle.client.del(RedisKeys.pricingMeter(key));
      }
      const leftover = await withPlatformSql(dbHandle, (query) =>
        query(`SELECT COUNT(*)::int AS n FROM pricing_meters WHERE meter_key = ANY($1::text[])`, [meterKeys]),
      );
      expect(Number(leftover.rows[0]?.n ?? 0)).toBe(0);
    } finally {
      await app?.close();
      await redisHandle?.close();
      await dbHandle?.close();
      await serial?.release();
    }
  });

  async function insertMeter(meterKey: string) {
    meterKeys.push(meterKey);
    await withPlatformSql(dbHandle, (query) =>
      query(
        `INSERT INTO pricing_meters
          (id, meter_key, display_name, mode, status, version, cost_config, charge_config, free_on_failure, plan_discount_bps, updated_by, change_note)
         VALUES ($1, $2, $3, 'LLM_TOKEN', 'ACTIVE', 1, $4::jsonb, $5::jsonb, true, '{}'::jsonb, 'usr_catalog_walk', 'walk')`,
        [IdFactory.pricingMeter(), meterKey, meterKey, JSON.stringify(COST), JSON.stringify(CHARGE)],
      ),
    );
  }

  it('AC-10：第 501 条规则在就绪度、厂商、模型、导入、路由和按键查询中均为已定价', async () => {
    const before = await withPlatformSql(dbHandle, (query) =>
      query(`SELECT meter_key FROM pricing_meters ORDER BY meter_key`),
    );
    const beforeKeys = before.rows.map((r) => String(r.meter_key));
    const providerCode = `w942p${Date.now().toString(36).slice(-4)}`;
    const listedKey = buildModelKey(providerCode, 'tail', 'llm');
    const importedKey = buildModelKey(providerCode, 'imp', 'llm');

    await insertMeter(listedKey);
    await insertMeter(importedKey);
    let filler = 0;
    while (true) {
      const orderedNow = await withPlatformSql(dbHandle, (query) =>
        query(`SELECT meter_key FROM pricing_meters ORDER BY meter_key`),
      );
      const keysNow = orderedNow.rows.map((r) => String(r.meter_key));
      if (
        keysNow.length >= 501 &&
        keysNow.indexOf(listedKey) >= 500 &&
        keysNow.indexOf(importedKey) >= 500
      ) {
        break;
      }
      await insertMeter(`aaa.walk942.${String(filler).padStart(4, '0')}`);
      filler += 1;
    }

    const ordered = await withPlatformSql(dbHandle, (query) =>
      query(`SELECT meter_key FROM pricing_meters ORDER BY meter_key`),
    );
    const keys = ordered.rows.map((r) => String(r.meter_key));
    expect(keys.length).toBeGreaterThanOrEqual(501);
    expect(keys.indexOf(listedKey)).toBeGreaterThanOrEqual(500);
    expect(keys.indexOf(importedKey)).toBeGreaterThanOrEqual(500);

    const gw = app.modelRuntimeCenter!.gatewayService;
    const provider = await gw.createProvider(adminCtx, {
      providerCode,
      displayName: '目录翻页测试渠道',
      preset: 'custom',
      customProtocol: 'openai_chat',
      customBaseUrl: 'https://example.invalid/v1',
      apiKey: 'sk-catalog-walk',
      verifiedProbeLatencyMs: 12,
    });
    providerIds.push(provider.id);
    const providerId = provider.id as ModelProviderId;
    await gw.createModel(adminCtx, {
      providerId,
      providerModelId: 'tail-model',
      modelSlug: 'tail',
      displayName: '目录末条模型',
      modelType: 'llm',
      capabilities: ['chat'],
      thinkingMode: 'none',
    });

    const models = await gw.listModels();
    const listed = models.find((m) => m.modelKey === listedKey);
    expect(listed?.meterStatus).toBe('ACTIVE');

    const providers = await gw.listProviders();
    const listedProvider = providers.find((p) => p.id === provider.id);
    expect(listedProvider?.unpricedModelCount).toBe(0);

    const imported = await gw.importDiscoveredModels(adminCtx, providerId, [
      {
        providerModelId: 'imp-model',
        modelSlug: 'imp',
        displayName: '导入末条模型',
        modelType: 'llm',
        capabilities: ['chat'],
        thinkingMode: 'none',
      },
    ]);
    expect(imported.imported.find((m) => m.modelKey === importedKey)?.meterStatus).toBe('ACTIVE');

    const profileKey = 'agent.utility';
    origUtilityProfile = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      modelRoutingProfileRepository.findByProfileKeyPlatform(tx, profileKey),
    );
    await gw.updateProfile(adminCtx, profileKey, {
      displayName: origUtilityProfile?.displayName ?? '系统通用轻量辅助',
      routingMode: 'fixed',
      fixedChainJson: [listedKey],
      defaultMaxOutputTokens: 256,
      status: 'ACTIVE',
    });
    const profiles = await gw.listProfiles();
    const profile = profiles.find((p) => p.profileKey === profileKey);
    expect(profile?.unpricedModelKeys ?? []).not.toContain(listedKey);

    const readiness = await gw.getReadiness();
    const modelsAfter = await gw.listModels();
    expect(modelsAfter.find((m) => m.modelKey === listedKey)?.meterStatus).toBe('ACTIVE');
    expect(modelsAfter.find((m) => m.modelKey === importedKey)?.meterStatus).toBe('ACTIVE');
    expect(readiness.unpricedModelsCount).toBe(
      modelsAfter.filter((m) => m.status === 'ACTIVE' && m.modelType !== 'realtime_voice' && m.meterStatus !== 'ACTIVE')
        .length,
    );

    const invocationId = IdFactory.modelInvocation();
    invocationIds.push(invocationId);
    await withPlatformSql(dbHandle, (query) =>
      query(
        `INSERT INTO model_invocation_logs
          (id, trace_id, idempotency_key, tenant_id, user_id, call_mode, capability_family, resource_pool,
           provider_id, model_key, protocol, input_cached_tokens, status, billing_mode)
         VALUES ($1, $2, $1, $3, $4, 'model', 'chat.stream', 'standard', $5, $6,
                 'openai_chat', 1000, 'SUCCEEDED', 'CREDIT_HOLD_COMMIT')`,
        [invocationId, adminCtx.traceId, adminCtx.tenantId, adminCtx.userId, providerId, listedKey],
      ),
    );
    const overview = await gw.getOverviewMetrics({ window: '24h', trafficSource: 'all', modelKey: listedKey });
    expect(overview.kpis.totalCalls).toBe(1);
    expect(overview.kpis.failedCalls).toBe(0);
    expect(overview.experienceKpis.cacheSavingsPricedCalls).toBe(1);
    expect(overview.experienceKpis.cacheNetSavingsMicros).toBe(1960);
    const meter = await app.catalogPricingCenter!.pricingService.getMeterAdmin(listedKey);
    expect(meter.meterKey).toBe(listedKey);
    expect(meter.status).toBe('ACTIVE');

    const afterKeys = (
      await withPlatformSql(dbHandle, (query) => query(`SELECT meter_key FROM pricing_meters`))
    ).rows.map((r) => String(r.meter_key));
    for (const key of beforeKeys) expect(afterKeys).toContain(key);
  }, 120_000);
});
