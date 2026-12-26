import { createHash } from 'node:crypto';
import http from 'node:http';
import Fastify from 'fastify';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { registerModelRuntimeWebhookRoutes } from './model-runtime-webhook.routes.js';
import {
  calculateUsageMetering,
  createRedisCreditGateAdapter,
} from '@lingshu/billing';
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
import {
  createFileQueryPort,
  createFileScenePolicyRegistry,
  createFileService,
  createPgFileStore,
} from '@lingshu/core-domains/file';
import {
  createMockTencentCosAdapter,
  createStorageProviderRegistry,
} from '@lingshu/core-domains/infra/storage';
import {
  createDbPool,
  modelAssetRepository,
  modelAsyncJobRepository,
  modelProviderRepository,
  modelRoutingProfileRepository,
  tenantRepository,
  withPlatformAdminTransaction,
  creditRepository,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  createModelBillingAdapter,
  createModelFileResolverAdapter,
  createModelMediaStorageAdapter,
  createModelRuntime,
  encryptApiKey,
  resolveTtsVoiceForCandidate,
  type AsrProtocolDriver,
  type ImageProtocolDriver,
  type ModelAsyncJobDoneEvent,
  type ModelBillingPort,
  type ModelMediaStoragePort,
  type ModerationCheckRequest,
  type ModerationCheckResult,
  type ResolvedModelCandidate,
  type SsrfGuardOptions,
  type TtsProtocolDriver,
  type VideoProtocolDriver,
} from '@lingshu/model-runtime';
import { createBullMqQueueRegistry, createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import {
  AppError,
  IdFactory,
  createLogger,
  parseModelConfigByType,
  JOB_QUEUES,
  RedisKeys,
  type ModelAsyncJobId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { requireTestEnv, requiredDatabaseUrl, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { acquireBatchWalkSerialLock, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS, type BatchWalkSerialLock } from '../../../test/helpers/batch-walk-serial-lock.js';

const live = requireTestEnv({ database: true, redis: true });
const DB_URL = requiredDatabaseUrl(live);
const REDIS_URL = live.redisUrl!;
const CREDENTIAL_SECRET = 'lingshu-test-model-credential-secret-32chars!';

describe('Feature 977: 范式 B 异步媒资与语音引擎（PG + Redis 真机集成测试）', () => {
  const logger = createLogger('test-977', 'silent');
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  let serial: BatchWalkSerialLock;
  const suffix = Date.now().toString(36);
  const tenantA = `tn_977a_${suffix}` as TenantId;
  const tenantB = `tn_977b_${suffix}` as TenantId;
  const userA = `usr_977a_${suffix}` as UserId;
  const userB = `usr_977b_${suffix}` as UserId;

  const ctxAPro: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: tenantA,
    userId: userA,
    role: 'tenant_owner',
    entitlements: { planCode: 'PRO' },
  };
  const ctxATrial: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: tenantA,
    userId: userA,
    role: 'tenant_owner',
    entitlements: { planCode: 'TRIAL' },
  };
  const ctxB: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: tenantB,
    userId: userB,
    role: 'tenant_owner',
    entitlements: { planCode: 'TRIAL' },
  };

  let imgOpenAiModelKey: string;
  let imgBailianModelKey: string;
  let vidModelKey: string;
  let asrModelKey: string;
  let ttsModelKey: string;
  let imgProfileKey: string;
  let imgModProfileKey: string;
  let vidProfileKey: string;
  let asrProfileKey: string;
  let ttsProfileKey: string;
  let vidProviderCode: string;

  let pricingService: ReturnType<typeof createPricingService>;
  let meteringService: ReturnType<typeof createMeteringService>;
  let creditService: ReturnType<typeof createCreditService>;
  let fileService: ReturnType<typeof createFileService>;
  let fileQueryPort: ReturnType<typeof createFileQueryPort>;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    serial = await acquireBatchWalkSerialLock(REDIS_URL);
    dbHandle = createDbPool({ connectionString: DB_URL, logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: REDIS_URL, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');

    const lock = createRedisLock(redisHandle.client, logger);
    const creditStore = createPgCreditStore(dbHandle.db);
    const creditGate = createRedisCreditGateAdapter(redisHandle.client);
    creditService = createCreditService({
      store: creditStore,
      gate: creditGate,
      lock,
      logger,
      config: {
        redisAvailTtlSeconds: 3600,
        maxActiveHoldsPerTenant: 100,
        maxSingleHoldPoints: 1_000_000,
        lowBalanceThresholdPoints: 100,
      },
    });
    const creditQueryPort = createCreditQueryPort(creditStore);

    // 预置租户 A（ACTIVE）与租户 B（TRIAL），满足 CHG-04 TenantAccessGuard 真机校验
    await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      tenantRepository.create(tx, {
        id: tenantA,
        name: `测试租户A_${suffix}`,
        industry: 'beauty_health',
        status: 'ACTIVE',
      }),
    );
    await withTenantTransaction(dbHandle.db, tenantB, (tx) =>
      tenantRepository.create(tx, {
        id: tenantB,
        name: `测试租户B_${suffix}`,
        industry: 'beauty_health',
        status: 'TRIAL',
      }),
    );

    // 预置发起人账号（async-job-engine 延迟生图执行前会回查发起人实时状态）
    {
      const pgClient = await dbHandle.pool.connect();
      try {
        await pgClient.query('BEGIN');
        await pgClient.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
        const mobileSuffix = String(Date.now()).slice(-8);
        await pgClient.query(
          `INSERT INTO users (id, tenant_id, mobile, display_name, password_hash, role, status)
           VALUES ($1, $2, $3, '测试老板A', 'hash_test', 'tenant_owner', 'ACTIVE'),
                  ($4, $5, $6, '测试老板B', 'hash_test', 'tenant_owner', 'ACTIVE')`,
          [userA, tenantA, `139${mobileSuffix}`, userB, tenantB, `138${mobileSuffix}`],
        );
        await pgClient.query('COMMIT');
      } catch (err) {
        await pgClient.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        pgClient.release();
      }
    }

    // 给租户 A / B 发放充足测试积分（租户 B 为 TRIAL 套餐，用于验证 AC-08 限流池隔离）
    await creditService.grantCredits(ctxAPro, {
      bucketCategory: 'TOPUP',
      points: 50_000,
      priority: 100,
      unitValueMicros: 1000,
      idempotencyKey: `grant_977_${suffix}`,
      sourceType: 'TOPUP_ORDER',
      sourceDomain: 'TEST_977',
      sourceRefId: `ref_${suffix}`,
      expiresAt: null,
    });
    await creditService.grantCredits(ctxB, {
      bucketCategory: 'TOPUP',
      points: 10_000,
      priority: 100,
      unitValueMicros: 1000,
      idempotencyKey: `grant_977b_${suffix}`,
      sourceType: 'TOPUP_ORDER',
      sourceDomain: 'TEST_977',
      sourceRefId: `ref_b_${suffix}`,
      expiresAt: null,
    });

    const cpStore = createPgCatalogPricingStore(dbHandle.db);
    const cpCache = createRedisCatalogPricingCache(redisHandle.client, logger);
    pricingService = createPricingService({ store: cpStore, cache: cpCache, logger });
    meteringService = createMeteringService({
      pricingService,
      creditService,
      creditQueryPort,
      tenantAccessGuard: createPgTenantAccessGuard(dbHandle.db),
      logger,
    });

    const storageRegistry = createStorageProviderRegistry('TENCENT_COS');
    storageRegistry.register(createMockTencentCosAdapter().adapter);
    const filePolicyRegistry = createFileScenePolicyRegistry();
    filePolicyRegistry.register({
      bizDomain: 'model_runtime',
      bizScene: 'generated_media',
      allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'video/webm'],
      maxSizeBytes: 300 * 1024 * 1024,
      accessLevel: 'PRIVATE',
    });
    filePolicyRegistry.register({
      bizDomain: 'model_runtime',
      bizScene: 'generated_audio',
      allowedMimeTypes: ['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/opus', 'audio/flac', 'audio/pcm'],
      maxSizeBytes: 100 * 1024 * 1024,
      accessLevel: 'PRIVATE',
    });
    const fileStore = createPgFileStore(dbHandle.db);
    fileService = createFileService({ fileStore, policyRegistry: filePolicyRegistry, storageRegistry, logger });
    fileQueryPort = createFileQueryPort({ fileStore, storageRegistry });

    // 注册 5 个测试渠道与模型资产 + 985 定价规则（含 PRO 套餐 8 折 = 8000 bps 验证终态折扣一致性）
    const pImgOpenAi = IdFactory.modelProvider();
    const pImgBailian = IdFactory.modelProvider();
    const pVid = IdFactory.modelProvider();
    const pAsr = IdFactory.modelProvider();
    const pTts = IdFactory.modelProvider();

    imgOpenAiModelKey = `img.t977oai${suffix}.seedream`;
    imgBailianModelKey = `img.t977wan${suffix}.wan2`;
    vidModelKey = `vid.t977vid${suffix}.seedance`;
    asrModelKey = `asr.t977asr${suffix}.whisper`;
    ttsModelKey = `tts.t977tts${suffix}.qwen`;

    imgProfileKey = `t977.img.${suffix}`;
    imgModProfileKey = `t977.imgmod.${suffix}`;
    vidProfileKey = `t977.vid.${suffix}`;
    asrProfileKey = `t977.asr.${suffix}`;
    ttsProfileKey = `t977.tts.${suffix}`;
    vidProviderCode = `t977vid${suffix}`;

    const encKey = encryptApiKey('sk-test-977-key', CREDENTIAL_SECRET);

    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await modelProviderRepository.createPlatform(tx, {
        id: pImgOpenAi,
        providerCode: `t977oai${suffix}`,
        displayName: '测试 OpenAI 生图',
        preset: 'custom',
        customProtocol: 'image_openai',
        customBaseUrl: 'https://mock.local/v1',
        encryptedApiKey: encKey,
        apiKeyMask: 'sk-***',
        createdBy: userA,
      });
      await modelProviderRepository.createPlatform(tx, {
        id: pImgBailian,
        providerCode: `t977wan${suffix}`,
        displayName: '测试百炼生图',
        preset: 'aliyun_bailian',
        capabilityOverridesJson: { image_gen: { baseUrl: 'https://mock.local/api/v1' } },
        encryptedApiKey: encKey,
        apiKeyMask: 'sk-***',
        createdBy: userA,
      });
      await modelProviderRepository.createPlatform(tx, {
        id: pVid,
        providerCode: `t977vid${suffix}`,
        displayName: '测试方舟视频',
        preset: 'volcengine_ark',
        capabilityOverridesJson: { video_gen: { baseUrl: 'https://mock.local/api/v3' } },
        encryptedApiKey: encKey,
        apiKeyMask: 'sk-***',
        createdBy: userA,
      });
      await modelProviderRepository.createPlatform(tx, {
        id: pAsr,
        providerCode: `t977asr${suffix}`,
        displayName: '测试 Whisper',
        preset: 'custom',
        customProtocol: 'asr_openai',
        customBaseUrl: 'https://mock.local/v1',
        encryptedApiKey: encKey,
        apiKeyMask: 'sk-***',
        createdBy: userA,
      });
      await modelProviderRepository.createPlatform(tx, {
        id: pTts,
        providerCode: `t977tts${suffix}`,
        displayName: '测试百炼语音',
        preset: 'aliyun_bailian',
        capabilityOverridesJson: { tts: { baseUrl: 'https://mock.local/api/v1' } },
        encryptedApiKey: encKey,
        apiKeyMask: 'sk-***',
        createdBy: userA,
      });

      await modelAssetRepository.createPlatform(tx, {
        id: IdFactory.modelAsset(),
        providerId: pImgOpenAi,
        modelKey: imgOpenAiModelKey,
        providerModelId: 'doubao-seedream-3.0',
        modelSlug: 'seedream',
        displayName: 'Seedream',
        modelType: 'image_gen',
        capabilities: ['image_gen'],
        configJson: parseModelConfigByType('image_gen', {
          supportedSizes: ['1024x1024'],
          qualityMultipliers: { standard: 10_000, hd: 15_000 },
        }),
        createdBy: userA,
      });
      await modelAssetRepository.createPlatform(tx, {
        id: IdFactory.modelAsset(),
        providerId: pImgBailian,
        modelKey: imgBailianModelKey,
        providerModelId: 'wan2.1-t2i',
        modelSlug: 'wan2',
        displayName: 'Wan2',
        modelType: 'image_gen',
        capabilities: ['image_gen'],
        configJson: parseModelConfigByType('image_gen', {
          supportedSizes: ['1024x1024'],
          qualityMultipliers: { standard: 10_000, hd: 15_000 },
        }),
        createdBy: userA,
      });
      await modelAssetRepository.createPlatform(tx, {
        id: IdFactory.modelAsset(),
        providerId: pVid,
        modelKey: vidModelKey,
        providerModelId: 'doubao-seedance-1.0',
        modelSlug: 'seedance',
        displayName: 'Seedance',
        modelType: 'video_gen',
        capabilities: ['video_gen'],
        configJson: parseModelConfigByType('video_gen', {
          supportedResolutions: ['720p', '1080p'],
          supportedDurations: [5, 10],
          supportsAudio: true,
          resolutionMultipliers: { '720p': 10_000, '1080p': 18_000 },
          audioMultiplier: 15_000,
        }),
        createdBy: userA,
      });
      await modelAssetRepository.createPlatform(tx, {
        id: IdFactory.modelAsset(),
        providerId: pAsr,
        modelKey: asrModelKey,
        providerModelId: 'whisper-1',
        modelSlug: 'whisper',
        displayName: 'Whisper',
        modelType: 'asr',
        capabilities: ['asr'],
        configJson: parseModelConfigByType('asr', {}),
        createdBy: userA,
      });
      await modelAssetRepository.createPlatform(tx, {
        id: IdFactory.modelAsset(),
        providerId: pTts,
        modelKey: ttsModelKey,
        providerModelId: 'qwen3-tts-flash',
        modelSlug: 'qwen',
        displayName: 'QwenTTS',
        modelType: 'tts',
        capabilities: ['tts'],
        configJson: parseModelConfigByType('tts', {
          voiceCatalog: [{ id: 'Cherry', label: '芊悦' }],
          defaultVoice: 'Cherry',
          charCountMode: 'cjk_double',
        }),
        createdBy: userA,
      });

      for (const spec of [
        {
          key: imgProfileKey,
          name: '测试生图策略',
          caps: ['image_gen'],
          chain: [imgOpenAiModelKey, imgBailianModelKey],
          enableOutputModeration: false,
          poolOverride: 'media_async',
          planConc: { TRIAL: 1, LITE: 2, PRO: 5, ENTERPRISE: 10 },
        },
        {
          key: imgModProfileKey,
          name: '测试生图安全复检策略',
          caps: ['image_gen'],
          chain: [imgOpenAiModelKey],
          enableOutputModeration: true,
          poolOverride: 'media_async',
          planConc: { TRIAL: 1, LITE: 2, PRO: 5, ENTERPRISE: 10 },
        },
        {
          key: vidProfileKey,
          name: '测试视频策略',
          caps: ['video_gen'],
          chain: [vidModelKey],
          enableOutputModeration: false,
          poolOverride: 'media_async',
          planConc: { TRIAL: 1, LITE: 2, PRO: 4, ENTERPRISE: 8 },
        },
        {
          key: asrProfileKey,
          name: '测试转写策略',
          caps: ['asr'],
          chain: [asrModelKey],
          enableOutputModeration: false,
          poolOverride: 'media_async',
          planConc: null,
        },
        {
          key: ttsProfileKey,
          name: '测试合成策略',
          caps: ['tts'],
          chain: [ttsModelKey],
          enableOutputModeration: false,
          poolOverride: null,
          planConc: null,
        },
      ]) {
        await dbHandle.pool.query(
          `INSERT INTO model_routing_profiles (
             id, profile_key, display_name, required_capabilities, routing_mode,
             fixed_chain_json, pool_override, enable_output_moderation, plan_concurrency_json, created_by, updated_by
           ) VALUES ($1, $2, $3, $4::jsonb, 'fixed', $5::jsonb, $6, $7, $8::jsonb, $9, $9)`,
          [
            IdFactory.modelRoutingProfile(),
            spec.key,
            spec.name,
            JSON.stringify(spec.caps),
            JSON.stringify(spec.chain),
            spec.poolOverride,
            spec.enableOutputModeration,
            spec.planConc ? JSON.stringify(spec.planConc) : null,
            userA,
          ],
        );
      }
    });

    const adminCtx = { traceId: IdFactory.trace(), actorId: userA };
    for (const [mk, unitName, unitPoints, proDiscount] of [
      [imgOpenAiModelKey, '张', 10, 10_000],
      [imgBailianModelKey, '张', 10, 10_000],
      [vidModelKey, '秒', 10, 8_000], // PRO 享 8 折
      [asrModelKey, '秒', 1, 10_000],
      [ttsModelKey, '千字符', 5, 10_000],
    ] as const) {
      await pricingService.createMeterAdmin(adminCtx, {
        meterKey: mk,
        displayName: mk,
        mode: 'FLAT_UNIT',
        status: 'DRAFT',
        costConfig: {
          mode: 'FLAT_UNIT',
          unitName,
          unitStep: 1,
          roundingMode: 'CEIL',
          unitCostMicros: 50_000,
        },
        chargeConfig: {
          strategy: 'FIXED_POINTS',
          pointsPerUnit: unitPoints,
        },
        planDiscountBps: { PRO: proDiscount },
        freeOnFailure: true,
        changeNote: '测试计价规则',
      });
      await pricingService.updateMeterStatusAdmin(adminCtx, mk, {
        status: 'ACTIVE',
        changeNote: '启用测试计价规则',
      });
    }
  });
  beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    // 强制清理本次测试在共享本地 PG 与 Redis 中产生的全部临时数据，严禁污染开发环境
    if (dbHandle) {
      const pgClient = await dbHandle.pool.connect();
      try {
        await pgClient.query('BEGIN');
        await pgClient.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
        const tenants = [tenantA, tenantB];
        const modelKeys = [imgOpenAiModelKey, imgBailianModelKey, vidModelKey, asrModelKey, ttsModelKey].filter(Boolean);
        const profileKeys = [imgProfileKey, imgModProfileKey, vidProfileKey, asrProfileKey, ttsProfileKey].filter(Boolean);
        const providerLike = `t977%${suffix}`;

        await pgClient.query(`DELETE FROM model_async_jobs WHERE tenant_id = ANY($1::text[])`, [tenants]);
        await pgClient.query(
          `DELETE FROM model_invocation_logs WHERE tenant_id = ANY($1::text[]) OR model_key = ANY($2::text[])`,
          [tenants, modelKeys],
        );
        await pgClient.query(`DELETE FROM model_routing_profiles WHERE profile_key = ANY($1::text[])`, [profileKeys]);
        await pgClient.query(`DELETE FROM model_assets WHERE model_key = ANY($1::text[])`, [modelKeys]);
        await pgClient.query(`DELETE FROM model_providers WHERE provider_code LIKE $1`, [providerLike]);
        await pgClient.query(
          `DELETE FROM pricing_meter_versions WHERE meter_id IN (SELECT id FROM pricing_meters WHERE meter_key = ANY($1::text[]))`,
          [modelKeys],
        );
        await pgClient.query(`DELETE FROM pricing_meters WHERE meter_key = ANY($1::text[])`, [modelKeys]);
        await pgClient.query(`DELETE FROM storage_files WHERE tenant_id = ANY($1::text[])`, [tenants]);
        await pgClient.query(`DELETE FROM credit_ledger_allocations WHERE tenant_id = ANY($1::text[])`, [tenants]);
        await pgClient.query(`DELETE FROM credit_ledger WHERE tenant_id = ANY($1::text[])`, [tenants]);
        await pgClient.query(`DELETE FROM credit_holds WHERE tenant_id = ANY($1::text[])`, [tenants]);
        await pgClient.query(`DELETE FROM credit_buckets WHERE tenant_id = ANY($1::text[])`, [tenants]);
        await pgClient.query(`DELETE FROM credit_accounts WHERE tenant_id = ANY($1::text[])`, [tenants]);
        await pgClient.query(`DELETE FROM users WHERE tenant_id = ANY($1::text[])`, [tenants]);
        await pgClient.query(`DELETE FROM tenants WHERE id = ANY($1::text[])`, [tenants]);
        await pgClient.query('COMMIT');
      } catch {
        await pgClient.query('ROLLBACK').catch(() => undefined);
      } finally {
        pgClient.release();
      }
    }
    if (redisHandle) {
      const patterns = [`*${tenantA}*`, `*${tenantB}*`, `*${suffix}*`];
      for (const pat of patterns) {
        const keys = await redisHandle.client.keys(pat).catch(() => [] as string[]);
        if (keys.length > 0) {
          await redisHandle.client.del(...keys).catch(() => undefined);
        }
      }
    }
    await redisHandle?.client.incr(RedisKeys.modelRuntimeConfigVersion());
    await serial?.release();
    await redisHandle?.close();
    await dbHandle?.close();
  });

  function buildRuntime(overrides?: {
    imageDriver?: ImageProtocolDriver;
    videoDriver?: VideoProtocolDriver;
    asrDriver?: AsrProtocolDriver;
    ttsDriver?: TtsProtocolDriver;
    billingPort?: ModelBillingPort;
    mediaStoragePort?: ModelMediaStoragePort;
    moderationCheck?: (ctx: TenantContext, req: ModerationCheckRequest) => Promise<ModerationCheckResult>;
    webhookBaseUrl?: string;
    ssrfOptions?: SsrfGuardOptions;
    enqueueImpl?: (jobId: ModelAsyncJobId) => Promise<void>;
  }) {
    const enqueued: ModelAsyncJobId[] = [];
    const instance = createModelRuntime({
      db: dbHandle.db,
      redis: redisHandle.client,
      credentialSecret: CREDENTIAL_SECRET,
      billingPort:
        overrides?.billingPort ??
        createModelBillingAdapter({ pricingService, meteringService, calculateUsageMetering }),
      fileResolver: createModelFileResolverAdapter({ fileQueryPort }),
      mediaStoragePort:
        overrides?.mediaStoragePort ?? createModelMediaStorageAdapter({ fileService, fileQueryPort }),
      asyncQueuePort: {
        async enqueuePollJob(input) {
          if (overrides?.enqueueImpl) {
            await overrides.enqueueImpl(input.jobId);
          } else {
            enqueued.push(input.jobId);
          }
        },
      },
      webhookBaseUrl: overrides?.webhookBaseUrl,
      ssrfOptions: overrides?.ssrfOptions,
      moderationCheck: overrides?.moderationCheck,
      imageDriver: overrides?.imageDriver,
      videoDriver: overrides?.videoDriver,
      asrDriver: overrides?.asrDriver,
      ttsDriver: overrides?.ttsDriver,
    });
    return { instance, enqueued };
  }

  it('AC-01 + 5 并发同 idempotencyKey 压测：上游仅提交 1 次、仅 1 笔 Hold、COS 转存与终态回调触发', async () => {
    let submitCount = 0;
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const imageDriver: ImageProtocolDriver = {
      async generateSync() {
        submitCount += 1;
        return { images: [{ base64: pngBase64, mimeType: 'image/png', width: 1024, height: 1024 }] };
      },
      async submitAsync() {
        submitCount += 1;
        return { vendorTaskId: 'vt_unused', supportsWebhook: false };
      },
      async pollAsync() {
        return { state: 'RUNNING' };
      },
    };

    const { instance } = buildRuntime({ imageDriver });
    const doneEvents: ModelAsyncJobDoneEvent[] = [];
    instance.client.asyncOps.completionRegistry.register('content_factory', async (ev) => {
      doneEvents.push(ev);
    });

    const idem = `idem_conc_${suffix}`;
    const handles = await Promise.all(
      Array.from({ length: 5 }, () =>
        instance.client.media.submitImageJob(ctxAPro, {
          target: { mode: 'model', modelKey: imgOpenAiModelKey },
          idempotencyKey: idem,
          prompt: '极简咖啡馆海报',
          quality: 'hd',
          n: 1,
          bizType: 'content_factory',
          bizRefId: 'cf_1',
        }),
      ),
    );
    const uniqueJobIds = new Set(handles.map((h) => h.jobId));
    expect(uniqueJobIds.size).toBe(1);

    const jobId = handles[0]!.jobId;
    await instance.client.asyncOps.processPollTick(jobId);

    const snap = await instance.client.media.getJob(ctxAPro, jobId);
    expect(snap.status).toBe('SUCCEEDED');
    expect(submitCount).toBe(1);
    expect(snap.outputFiles).toHaveLength(1);
    expect(snap.outputFiles[0]!.fileId).toMatch(/^file_/);
    expect(snap.billingMultiplierBps).toBe(15_000);
    expect(doneEvents).toHaveLength(1);
    expect(doneEvents[0]!.jobId).toBe(jobId);

    // AC-09 跨租户隔离：租户 B 查询/取消均返回 404
    await expect(instance.client.media.getJob(ctxB, jobId)).rejects.toMatchObject({
      code: 'MODEL_ASYNC_JOB_NOT_FOUND',
      httpStatus: 404,
    });
    const rlsRows = await withTenantTransaction(dbHandle.db, tenantB, (tx) =>
      modelAsyncJobRepository.findById(tx, tenantB, jobId),
    );
    expect(rlsRows).toBeNull();
  });

  it('AC-04 + DR-01 PRO 套餐折扣终态一致性：5s 1080p 有声视频完整走完转存与 settleCommit，实扣精确 112 积分', async () => {
    // 启动本地临时 HTTP 服务模拟上游视频成品流，走真实流式转存与 settleCommit
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'video/mp4' });
      res.end(Buffer.from('FAKE_MP4_STREAM_DATA_FOR_977'));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const localVideoUrl = `http://127.0.0.1:${addr.port}/out.mp4`;

    try {
      const videoDriver: VideoProtocolDriver = {
        async submitAsync() {
          return { vendorTaskId: `vt_vid_${suffix}`, supportsWebhook: true };
        },
        async pollAsync() {
          return {
            state: 'SUCCEEDED',
            videoUrl: localVideoUrl,
            durationSeconds: 5,
            width: 1920,
            height: 1080,
            hasAudio: true,
          };
        },
      };
      const { instance } = buildRuntime({
        videoDriver,
        ssrfOptions: { allowHttpForLocalMock: true, allowPrivateIpForTest: true },
      });
      const handle = await instance.client.media.submitVideoJob(ctxAPro, {
        target: { mode: 'profile', profileKey: vidProfileKey },
        idempotencyKey: `idem_vid_pro_${suffix}`,
        prompt: '海边日落慢镜头',
        resolution: '1080p',
        durationSeconds: 5,
        generateAudio: true,
      });

      expect(handle.estimatedPoints).toBe(112);

      // 真实推进至 SUCCEEDED + settleCommit（验证 Worker 还原 planCode='PRO' 后仍享 8 折 = 112 点，非原价 140）
      await instance.client.asyncOps.processPollTick(handle.jobId);
      const snap = await instance.client.media.getJob(ctxAPro, handle.jobId);
      expect(snap.status).toBe('SUCCEEDED');
      expect(snap.billingMultiplierBps).toBe(27_000);
      expect(snap.outputFiles).toHaveLength(1);
      expect(snap.outputFiles[0]!.fileId).toMatch(/^file_/);
      expect((snap.billingSummary as { chargedPoints?: number } | null)?.chargedPoints).toBe(112);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it.each(['502', '503', 'lost', 'takeover'])('图片派发不确定时原尝试可查且不重发 %s', async scenario => {
    let primary = 0;
    let backup = 0;
    const billing = createModelBillingAdapter({ pricingService, meteringService, calculateUsageMetering });
    let key = '';
    const { instance } = buildRuntime({
      billingPort: {
        ...billing,
        async bindModelDispatch(ctx, input, tx) {
          const ok = await billing.bindModelDispatch!(ctx, input, tx);
          if (scenario === 'takeover' && input.actionId.endsWith(':2')) {
            await redisHandle.client.set(key, 'replacement', 'PX', 30000);
          }
          return ok;
        },
      },
      imageDriver: {
        async generateSync() {
          primary++;
          throw Object.assign(new Error('upstream'), { statusCode: Number(scenario) || 429 });
        },
        async submitAsync() {
          backup++;
          throw new Error('receipt lost');
        },
        async pollAsync() { return { state: 'RUNNING' }; },
      },
    });
    const { jobId } = await instance.client.media.submitImageJob(ctxAPro, {
      target: { mode: 'profile', profileKey: imgProfileKey },
      idempotencyKey: `uncertain_${scenario}_${suffix}`, prompt: '商品主图',
    });
    key = RedisKeys.system('lock', `model_async_poll:${jobId}`);
    try {
      await expect(instance.client.asyncOps.processPollTick(jobId)).rejects.toThrow();
      const row = await withPlatformAdminTransaction(dbHandle.db, tx =>
        modelAsyncJobRepository.findByIdPlatform(tx, jobId));
      expect(row?.holdId).toBeTruthy();
      expect(row?.dispatchState?.attempt).toBe(Number(scenario) ? 1 : 2);
      if (scenario === 'takeover') expect(await redisHandle.client.get(key)).toBe('replacement');
      await redisHandle.client.del(key);
      await instance.client.asyncOps.processPollTick(jobId);
      const recovered = await withPlatformAdminTransaction(dbHandle.db, tx =>
        modelAsyncJobRepository.findByIdPlatform(tx, jobId));
      expect(recovered).toMatchObject({ status: 'RUNNING', holdId: row?.holdId,
        dispatchState: { phase: 'UNKNOWN', claimId: row?.dispatchState?.claimId } });
      expect(primary).toBe(1);
      expect(backup).toBe(scenario === 'lost' ? 1 : 0);
    } finally {
      await redisHandle.client.del(key);
      // 模拟等待到期，让真实终态路径归还并发名额，不影响同租户后续测试。
      await withPlatformAdminTransaction(dbHandle.db, tx =>
        modelAsyncJobRepository.transitionStatusPlatform(tx, {
          jobId, expectedStatuses: ['RUNNING'], nextStatus: 'RUNNING', patch: { expiresAt: new Date(0) },
        }));
      await instance.client.asyncOps.processPollTick(jobId);
    }
  });

  it('AC-03 + D2 方案 A：image_openai 明确 HTTP 429 在 Worker 切换备渠道成功，enqueue 失败后 reconcile 自愈', async () => {
    let oaiCalls = 0;
    let bailianSubmits = 0;
    const imageDriver: ImageProtocolDriver = {
      async generateSync() {
        oaiCalls += 1;
        const err = new Error('upstream 429') as Error & { statusCode: number };
        err.statusCode = 429;
        throw err;
      },
      async submitAsync() {
        bailianSubmits += 1;
        return { vendorTaskId: `vt_wan_${suffix}`, supportsWebhook: false };
      },
      async pollAsync() {
        return { state: 'RUNNING' };
      },
    };

    // 模拟提交时 enqueuePollJob 抛错，验证 QUEUED 保留且 reconcile 自动补队
    let failEnqueue = true;
    const reEnqueued: ModelAsyncJobId[] = [];
    const { instance } = buildRuntime({
      imageDriver,
      enqueueImpl: async (jid) => {
        if (failEnqueue) throw new Error('redis enqueue transient error');
        reEnqueued.push(jid);
      },
    });

    const handle = await instance.client.media.submitImageJob(ctxAPro, {
      target: { mode: 'profile', profileKey: imgProfileKey },
      idempotencyKey: `idem_failover_${suffix}`,
      prompt: '商品主图',
    });
    expect(handle.status).toBe('QUEUED');

    // 将 nextPollAt 拨回过去模拟失联，reconcile 应自动补队
    failEnqueue = false;
    await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      modelAsyncJobRepository.transitionStatusPlatform(tx, {
        jobId: handle.jobId,
        expectedStatuses: ['QUEUED'],
        nextStatus: 'QUEUED',
        patch: { nextPollAt: new Date(Date.now() - 5 * 60_000) },
      }),
    );
    const rec = await instance.client.asyncOps.reconcileStaleJobs(100);
    expect(rec.reEnqueued).toBeGreaterThanOrEqual(1);
    expect(reEnqueued).toContain(handle.jobId);

    // Worker 执行触发方案 A 容灾：image_openai 429 -> 切百炼异步提交并进入 RUNNING
    await instance.client.asyncOps.processPollTick(handle.jobId);
    const afterTick = await instance.client.media.getJob(ctxAPro, handle.jobId);
    expect(oaiCalls).toBe(1);
    expect(bailianSubmits).toBe(1);
    expect(afterTick.modelKey).toBe(imgBailianModelKey);
    expect(afterTick.vendorTaskId).toBe(`vt_wan_${suffix}`);

    await expect(instance.client.asyncOps.releaseStuckHoldPlatform(handle.jobId, {
      userId: userA,
      traceId: IdFactory.trace(),
    })).rejects.toMatchObject({ code: 'RESOURCE_CONFLICT' });
  });

  it('AC-05 + AC-08 + AC-09：短语音同步、COPY-04 超限拒绝、跨渠道音色保护与 realtime_voice 501', async () => {
    const asrDriver: AsrProtocolDriver = {
      async transcribeSync() {
        return {
          text: '欢迎来到灵枢 AI',
          segments: [{ startMs: 0, endMs: 1500, text: '欢迎来到灵枢 AI', speakerId: 'spk_1' }],
          language: 'zh',
          durationMs: 15_000,
        };
      },
      async submitAsync() {
        return { vendorTaskId: 'vt_asr', supportsWebhook: false };
      },
      async pollAsync() {
        return { state: 'RUNNING' };
      },
    };
    const ttsDriver: TtsProtocolDriver = {
      async synthesize() {
        return { audioBuffer: Buffer.from('FAKE_MP3_DATA'), mimeType: 'audio/mpeg', durationMs: 2000 };
      },
    };

    const { instance } = buildRuntime({ asrDriver, ttsDriver });

    // 短音频同步转写（走实时池）
    const asrRes = await instance.client.speech.transcribe(ctxATrial, {
      target: { mode: 'profile', profileKey: asrProfileKey },
      idempotencyKey: `asr_sync_${suffix}`,
      source: { buffer: Buffer.from('wav-bytes'), mimeType: 'audio/wav', fileName: 'short.wav' },
      estimatedDurationSeconds: 15,
    });
    expect(asrRes.text).toBe('欢迎来到灵枢 AI');
    expect(asrRes.segments[0]!.speakerId).toBe('spk_1');

    // 超 60s 同步拒绝并返回 COPY-04
    await expect(
      instance.client.speech.transcribe(ctxATrial, {
        target: { mode: 'profile', profileKey: asrProfileKey },
        idempotencyKey: `asr_over_${suffix}`,
        source: { buffer: Buffer.from('wav-bytes'), mimeType: 'audio/wav' },
        estimatedDurationSeconds: 120,
      }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      message: expect.stringContaining('异步作业接口'),
    });

    // 短文本同步 TTS + COS 转存
    const ttsRes = await instance.client.speech.synthesize(ctxAPro, {
      target: { mode: 'profile', profileKey: ttsProfileKey },
      idempotencyKey: `tts_sync_${suffix}`,
      text: '你好AI',
      voiceId: 'Cherry',
      saveToCos: true,
    });
    expect(ttsRes.billedChars).toBe(6); // cjk_double
    expect(ttsRes.fileId).toMatch(/^file_/);

    // BR-09 跨渠道音色保护
    const backupCandidate = {
      configJson: parseModelConfigByType('tts', {
        voiceCatalog: [{ id: 'alloy', label: 'Alloy' }],
        defaultVoice: 'alloy',
      }),
    } as unknown as ResolvedModelCandidate;
    expect(() =>
      resolveTtsVoiceForCandidate({
        requestedVoiceId: 'longxiaochun',
        candidate: backupCandidate,
        attemptIndex: 1,
        allowVoiceFallback: false,
      }),
    ).toThrow(/禁止跨渠道静默切换音色/);
    expect(
      resolveTtsVoiceForCandidate({
        requestedVoiceId: 'longxiaochun',
        candidate: backupCandidate,
        attemptIndex: 1,
        allowVoiceFallback: true,
      }),
    ).toEqual({ voiceId: 'alloy', voiceFallbackApplied: true });

    // AC-09 realtime_voice 恒抛 501
    await expect(instance.client.realtimeVoice.connect(ctxAPro)).rejects.toMatchObject({
      code: 'MODEL_RUNTIME_CAPABILITY_RESERVED',
      httpStatus: 501,
    });
  });

  it('AC-07：Webhook 哈希验证逻辑 & 超期已受理作业 TIMEOUT 后保留冻结', async () => {
    const rawToken = 'secret-callback-token-0123456789abcdef';
    const expectedHash = createHash('sha256').update(rawToken).digest('hex');
    expect(expectedHash).toHaveLength(64);

    const videoDriver: VideoProtocolDriver = {
      async submitAsync() {
        return { vendorTaskId: `vt_tmo_${suffix}`, supportsWebhook: false };
      },
      async pollAsync() {
        return { state: 'RUNNING' };
      },
    };
    const { instance } = buildRuntime({ videoDriver });
    const handle = await instance.client.media.submitVideoJob(ctxAPro, {
      target: { mode: 'profile', profileKey: vidProfileKey },
      idempotencyKey: `idem_tmo_${suffix}`,
      prompt: '超时测试视频',
      resolution: '720p',
      durationSeconds: 5,
    });

    // 已受理作业超期只能结束等待，冻结保留至证据裁决
    await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      modelAsyncJobRepository.transitionStatusPlatform(tx, {
        jobId: handle.jobId,
        expectedStatuses: ['QUEUED'],
        nextStatus: 'RUNNING',
        patch: { expiresAt: new Date(Date.now() - 10_000) },
      }),
    );

    const rec = await instance.client.asyncOps.reconcileStaleJobs(100);
    expect(rec.timedOut).toBeGreaterThanOrEqual(1);

    const snap = await instance.client.media.getJob(ctxAPro, handle.jobId);
    expect(snap.status).toBe('TIMEOUT');
    expect(snap.errorCode).toBe('MODEL_ASYNC_JOB_TIMEOUT');
    const timedOut = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      modelAsyncJobRepository.findByIdPlatform(tx, handle.jobId));
    const holdClient = await dbHandle.pool.connect();
    try {
      await holdClient.query('BEGIN');
      await holdClient.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      const hold = await holdClient.query(`SELECT status FROM credit_holds WHERE id = $1`, [timedOut?.holdId]);
      expect(hold.rows[0]?.status).toBe('HELD');
      await holdClient.query('COMMIT');
    } finally {
      holdClient.release();
    }
  });

  it('940：崩溃残留 SENDING 只标未知并保留冻结，有回执则可补录受理', async () => {
    const videoDriver: VideoProtocolDriver = {
      async submitAsync() {
        return { vendorTaskId: `vt_unk_${suffix}`, supportsWebhook: false };
      },
      async pollAsync() {
        return { state: 'RUNNING' };
      },
    };
    const { instance } = buildRuntime({ videoDriver });
    const handle = await instance.client.media.submitVideoJob(ctxAPro, {
      target: { mode: 'profile', profileKey: vidProfileKey },
      idempotencyKey: `idem_unk_${suffix}`,
      prompt: '未知派发恢复',
      resolution: '720p',
      durationSeconds: 5,
    });
    const submitted = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      modelAsyncJobRepository.findByIdPlatform(tx, handle.jobId));
    expect(submitted?.holdId).toBeTruthy();
    const staleAt = new Date(Date.now() - 3 * 60_000);
    const platformQuery = async (sql: string, params: unknown[]) => {
      const client = await dbHandle.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
        const result = await client.query(sql, params);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    };
    await platformQuery(
      `UPDATE model_async_jobs
          SET status = 'PENDING', vendor_task_id = NULL,
              dispatch_state = jsonb_set(jsonb_set(dispatch_state, '{phase}', '"SENDING"'), '{receiptRef}', 'null'),
              updated_at = $2
        WHERE id = $1`,
      [handle.jobId, staleAt],
    );

    await instance.client.asyncOps.reconcileStaleJobs(100);
    const unknown = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      modelAsyncJobRepository.findByIdPlatform(tx, handle.jobId));
    expect(unknown?.status).toBe('PENDING');
    expect(unknown?.dispatchState?.phase).toBe('UNKNOWN');
    const held = await platformQuery(`SELECT status FROM credit_holds WHERE id = $1`, [unknown?.holdId]);
    expect(held.rows[0]?.status).toBe('HELD');

    await platformQuery(
      `UPDATE model_async_jobs
          SET vendor_task_id = $2, dispatch_state = jsonb_set(dispatch_state, '{receiptRef}', to_jsonb($2::text)),
              updated_at = $3
        WHERE id = $1`,
      [handle.jobId, `vt_unk_${suffix}`, staleAt],
    );
    await instance.client.asyncOps.processPollTick(handle.jobId);
    const recovered = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      modelAsyncJobRepository.findByIdPlatform(tx, handle.jobId));
    expect(['QUEUED', 'RUNNING']).toContain(recovered?.status);
    expect(recovered?.dispatchState?.phase).toBe('ACCEPTED');
    const stillHeld = await platformQuery(`SELECT status FROM credit_holds WHERE id = $1`, [recovered?.holdId]);
    expect(stillHeld.rows[0]?.status).toBe('HELD');

    await platformQuery(
      `UPDATE model_async_jobs SET expires_at = $2 WHERE id = $1`,
      [handle.jobId, new Date(Date.now() - 10_000)],
    );
    await instance.client.asyncOps.reconcileStaleJobs(100);
    const timedOut = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      modelAsyncJobRepository.findByIdPlatform(tx, handle.jobId));
    expect(timedOut?.status).toBe('TIMEOUT');
    const heldAfterTimeout = await platformQuery(`SELECT status FROM credit_holds WHERE id = $1`, [timedOut?.holdId]);
    expect(heldAfterTimeout.rows[0]?.status).toBe('HELD');
  });

  it('CR-01：异步 TTS 省略 voiceId 时自动回退模型 defaultVoice，且终态严格按 cjk_double（汉字×2）结算', async () => {
    let receivedVoiceId = '';
    const ttsDriver: TtsProtocolDriver = {
      async synthesize(input) {
        receivedVoiceId = input.voiceId;
        return { audioBuffer: Buffer.from('FAKE_ASYNC_MP3'), mimeType: 'audio/mpeg', durationMs: 3000 };
      },
    };
    const { instance } = buildRuntime({ ttsDriver });
    const handle = await instance.client.speech.submitSynthesizeJob(ctxAPro, {
      target: { mode: 'profile', profileKey: ttsProfileKey },
      idempotencyKey: `idem_tts_async_${suffix}`,
      text: '你好AI',
    });

    await instance.client.asyncOps.processPollTick(handle.jobId);
    const snap = await instance.client.media.getJob(ctxAPro, handle.jobId);
    expect(snap.status).toBe('SUCCEEDED');
    expect(receivedVoiceId).toBe('Cherry');
    expect(snap.result).toMatchObject({ voiceId: 'Cherry', billedChars: 6, charCountMode: 'cjk_double' });
    expect(snap.outputFiles).toHaveLength(1);
  });

  it('CR-02：异步视频转存遇上游 503 重试 2 次后成功；延迟同步 image_openai 转存遇瞬时 COS 故障在锁内重试不死循环', async () => {
    let fetchHits = 0;
    const server = http.createServer((_req, res) => {
      fetchHits += 1;
      if (fetchHits <= 2) {
        res.writeHead(503);
        res.end('transient 503');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'video/mp4' });
      res.end(Buffer.from('RECOVERED_VIDEO_BYTES'));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const flakyUrl = `http://127.0.0.1:${addr.port}/flaky.mp4`;

    try {
      const videoDriver: VideoProtocolDriver = {
        async submitAsync() {
          return { vendorTaskId: `vt_retry_${suffix}`, supportsWebhook: false };
        },
        async pollAsync() {
          return { state: 'SUCCEEDED', videoUrl: flakyUrl, durationSeconds: 5 };
        },
      };
      const { instance, enqueued } = buildRuntime({
        videoDriver,
        ssrfOptions: { allowHttpForLocalMock: true, allowPrivateIpForTest: true },
      });
      const handle = await instance.client.media.submitVideoJob(ctxAPro, {
        target: { mode: 'profile', profileKey: vidProfileKey },
        idempotencyKey: `idem_vid_503_${suffix}`,
        prompt: '转存 503 重试测试',
        resolution: '720p',
        durationSeconds: 5,
      });

      // 第 1、2 次遇到 503，均保持 TRANSFERRING 并重新入队
      await instance.client.asyncOps.processPollTick(handle.jobId);
      expect((await instance.client.media.getJob(ctxAPro, handle.jobId)).status).toBe('TRANSFERRING');
      await instance.client.asyncOps.processPollTick(handle.jobId);
      expect((await instance.client.media.getJob(ctxAPro, handle.jobId)).status).toBe('TRANSFERRING');
      // 第 3 次成功
      await instance.client.asyncOps.processPollTick(handle.jobId);
      expect((await instance.client.media.getJob(ctxAPro, handle.jobId)).status).toBe('SUCCEEDED');
      expect(fetchHits).toBe(3);
      expect(enqueued.length).toBeGreaterThanOrEqual(3);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // 子用例 B：image_openai 延迟同步协议转存遇 1 次瞬时 STORAGE_PROVIDER_UNAVAILABLE 在当次锁内重试成功
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const realStorage = createModelMediaStorageAdapter({ fileService, fileQueryPort });
    let storageCalls = 0;
    const flakyStorage: ModelMediaStoragePort = {
      ...realStorage,
      async transferFromStream(ctx, input) {
        storageCalls += 1;
        if (storageCalls === 1) {
          throw AppError.of({
            code: 'STORAGE_PROVIDER_UNAVAILABLE',
            httpStatus: 503,
            message: 'COS 瞬时不可用',
            retryable: true,
          });
        }
        return realStorage.transferFromStream(ctx, input);
      },
    };
    const { instance: imgInst } = buildRuntime({
      mediaStoragePort: flakyStorage,
      imageDriver: {
        async generateSync() {
          return { images: [{ base64: pngBase64, mimeType: 'image/png' }] };
        },
        async submitAsync() {
          return { vendorTaskId: 'unused', supportsWebhook: false };
        },
        async pollAsync() {
          return { state: 'RUNNING' };
        },
      },
    });
    const imgHandle = await imgInst.client.media.submitImageJob(ctxAPro, {
      target: { mode: 'model', modelKey: imgOpenAiModelKey },
      idempotencyKey: `idem_img_cos_retry_${suffix}`,
      prompt: '延迟同步重试测试',
    });
    await imgInst.client.asyncOps.processPollTick(imgHandle.jobId);
    const imgSnap = await imgInst.client.media.getJob(ctxAPro, imgHandle.jobId);
    expect(imgSnap.status).toBe('SUCCEEDED');
    expect(storageCalls).toBe(2);
  });

  it('CR-03 + CR-04：方案 A 备渠道失败同时释放新旧 Hold 无泄漏；已 SUCCEEDED 作业不被误放 Hold 且 speech.tts RUNNING 不被重入队', async () => {
    const baseBilling = createModelBillingAdapter({ pricingService, meteringService, calculateUsageMetering });
    const heldIds: string[] = [];

    const spyBilling: ModelBillingPort = {
      ...baseBilling,
      async estimateAndHold(ctx, input) {
        const res = await baseBilling.estimateAndHold(ctx, input);
        heldIds.push(res.holdId);
        return res;
      },
    };

    const { instance } = buildRuntime({
      billingPort: spyBilling,
      imageDriver: {
        async generateSync() {
          const err = new Error('primary 429') as Error & { statusCode: number };
          err.statusCode = 429;
          throw err;
        },
        async submitAsync() {
          const err = new Error('backup 429') as Error & { statusCode: number };
          err.statusCode = 429;
          throw err;
        },
        async pollAsync() {
          return { state: 'RUNNING' };
        },
      },
    });

    const handle = await instance.client.media.submitImageJob(ctxAPro, {
      target: { mode: 'profile', profileKey: imgProfileKey },
      idempotencyKey: `idem_backup_fail_${suffix}`,
      prompt: '主备双失败防 Hold 泄漏',
    });
    await instance.client.asyncOps.processPollTick(handle.jobId);
    const snap = await instance.client.media.getJob(ctxAPro, handle.jobId);
    expect(snap.status).toBe('FAILED');
    // 主 Hold + 备 Hold 共创建 2 笔，且 2 笔均已被释放
    expect(heldIds).toHaveLength(2);
    for (const [index, hid] of heldIds.entries()) {
      const row = await withTenantTransaction(dbHandle.db, tenantA, tx =>
        creditRepository.findHoldById(tx, tenantA, hid as import('@lingshu/shared').HoldId));
      expect(row).toMatchObject({ status: 'RELEASED',
        meta: { pendingFee: { actionId: `${handle.jobId}:${index + 1}`, evidence: { actualPoints: 0 } } } });
    }

    // CR-04：speech.tts 进入 RUNNING 且 vendorTaskId=null 时，reconcile 严禁补队重跑
    const ttsReEnqueued: ModelAsyncJobId[] = [];
    const { instance: ttsInst } = buildRuntime({
      enqueueImpl: async (jid) => {
        ttsReEnqueued.push(jid);
      },
    });
    const ttsHandle = await ttsInst.client.speech.submitSynthesizeJob(ctxAPro, {
      target: { mode: 'profile', profileKey: ttsProfileKey },
      idempotencyKey: `idem_tts_running_guard_${suffix}`,
      text: '运行中防重跑',
    });
    ttsReEnqueued.length = 0;
    await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      modelAsyncJobRepository.transitionStatusPlatform(tx, {
        jobId: ttsHandle.jobId,
        expectedStatuses: ['QUEUED'],
        nextStatus: 'RUNNING',
        patch: { nextPollAt: new Date(Date.now() - 5 * 60_000) },
      }),
    );
    await ttsInst.client.asyncOps.reconcileStaleJobs(100);
    expect(ttsReEnqueued).not.toContain(ttsHandle.jobId);
    await expect(ttsInst.client.asyncOps.releaseStuckHoldPlatform(ttsHandle.jobId, {
      userId: userA,
      traceId: IdFactory.trace(),
    })).rejects.toMatchObject({ code: 'RESOURCE_CONFLICT' });
  });

  it('CR-05 AC-02：真实 Fastify Webhook 路由校验 token（伪造返 401、合法返 200 且仅高优入队查单不信体）', async () => {
    let capturedWebhookUrl: string | undefined;
    const videoDriver: VideoProtocolDriver = {
      async submitAsync(input) {
        capturedWebhookUrl = input.webhookUrl;
        return { vendorTaskId: `vt_wh_${suffix}`, supportsWebhook: true };
      },
      async pollAsync() {
        return { state: 'RUNNING' };
      },
    };
    const { instance } = buildRuntime({
      videoDriver,
      webhookBaseUrl: 'https://api.lingshu.test',
    });
    const handle = await instance.client.media.submitVideoJob(ctxAPro, {
      target: { mode: 'profile', profileKey: vidProfileKey },
      idempotencyKey: `idem_wh_${suffix}`,
      prompt: 'Webhook 端点验签测试',
      resolution: '720p',
      durationSeconds: 5,
    });
    expect(capturedWebhookUrl).toBeTruthy();
    const parsedUrl = new URL(capturedWebhookUrl!);
    const realToken = parsedUrl.searchParams.get('token')!;
    expect(realToken.length).toBeGreaterThanOrEqual(16);

    const queues = createBullMqQueueRegistry({ redisUrl: REDIS_URL, logger, prefix: `ls:bullmq:test:${suffix}` });
    const queue = queues.getQueue(JOB_QUEUES.ASYNC_WORKLOAD);
    const app = Fastify();
    app.decorateRequest('traceId', IdFactory.trace());
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof AppError) {
        return reply.status(err.httpStatus).send({ code: err.code, message: err.message });
      }
      return reply.status(500).send({ message: err instanceof Error ? err.message : '内部错误' });
    });
    registerModelRuntimeWebhookRoutes(app, { db: dbHandle.db, jobQueuePort: queues });

    try {
      // 1. 伪造 token -> 401 且不入队
      const badRes = await app.inject({
        method: 'POST',
        url: `/model-runtime/${vidProviderCode}/${handle.jobId}?token=forged-token-0000000000000000`,
        payload: { status: 'SUCCEEDED', videoUrl: 'https://evil.example/a.mp4' },
      });
      expect(badRes.statusCode).toBe(401);
      expect(await queue.getJobs(['prioritized'])).toHaveLength(0);

      // 2. 合法 token + 伪造体 -> 200、仅入队高优查单、DB 状态仍为 QUEUED
      const okRes = await app.inject({
        method: 'POST',
        url: `/model-runtime/${vidProviderCode}/${handle.jobId}?token=${encodeURIComponent(realToken)}`,
        payload: { status: 'SUCCEEDED', videoUrl: 'https://evil.example/a.mp4' },
      });
      expect(okRes.statusCode).toBe(200);
      const jobs = await queue.getJobs(['prioritized']);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]?.data.payload.jobId).toBe(handle.jobId);
      expect(jobs[0]?.opts.priority).toBe(1);
      const snap = await instance.client.media.getJob(ctxAPro, handle.jobId);
      expect(snap.status).toBe('QUEUED');
    } finally {
      await app.close();
      await queues.close();
    }
    await expect(instance.client.asyncOps.releaseStuckHoldPlatform(handle.jobId, {
      userId: userA,
      traceId: IdFactory.trace(),
    })).rejects.toMatchObject({ code: 'RESOURCE_CONFLICT' });
  });

  it('CR-05 AC-06 + CR-06：成品安全复检 block 自动隔离并置 MODEL_OUTPUT_BLOCKED；SSRF 私网 URL 立即阻断', async () => {
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const quarantined: string[] = [];
    const realStorage = createModelMediaStorageAdapter({ fileService, fileQueryPort });
    const spyStorage: ModelMediaStoragePort = {
      ...realStorage,
      async quarantineFile(tid, fid) {
        quarantined.push(fid);
        return realStorage.quarantineFile(tid, fid);
      },
    };
    const { instance } = buildRuntime({
      mediaStoragePort: spyStorage,
      moderationCheck: async () => ({
        decision: 'block',
        categories: [{ category: 'porn', label: '涉黄低俗', scoreBps: 9_500, flagged: true }],
        reasonSummary: '命中违规内容',
        meta: {
          invocationId: 'minv_moderation_test',
          modelKey: 'mod.test',
          protocol: 'moderation_standard',
          attempts: [],
          latencyMs: 10,
          usage: { inputUncachedTokens: 0, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 },
        },
        billingSummary: { billingMode: 'COST_ONLY', points: 0, costCnyMicros: 0 },
      }),
      imageDriver: {
        async generateSync() {
          return { images: [{ base64: pngBase64, mimeType: 'image/png' }] };
        },
        async submitAsync() {
          return { vendorTaskId: 'unused', supportsWebhook: false };
        },
        async pollAsync() {
          return { state: 'RUNNING' };
        },
      },
    });

    const handle = await instance.client.media.submitImageJob(ctxAPro, {
      target: { mode: 'profile', profileKey: imgModProfileKey },
      idempotencyKey: `idem_mod_block_${suffix}`,
      prompt: '安全复检拦截测试',
    });
    await instance.client.asyncOps.processPollTick(handle.jobId);
    const snap = await instance.client.media.getJob(ctxAPro, handle.jobId);
    expect(snap.status).toBe('FAILED');
    expect(snap.errorCode).toBe('MODEL_OUTPUT_BLOCKED');
    expect(quarantined).toHaveLength(1);

    // SSRF 阻断：上游返回云元数据 IP，不重试直接失败
    const { instance: ssrfInst } = buildRuntime({
      videoDriver: {
        async submitAsync() {
          return { vendorTaskId: `vt_ssrf_${suffix}`, supportsWebhook: false };
        },
        async pollAsync() {
          return { state: 'SUCCEEDED', videoUrl: 'http://169.254.169.254/latest/meta-data/', durationSeconds: 5 };
        },
      },
    });
    const ssrfHandle = await ssrfInst.client.media.submitVideoJob(ctxAPro, {
      target: { mode: 'profile', profileKey: vidProfileKey },
      idempotencyKey: `idem_ssrf_vid_${suffix}`,
      prompt: 'SSRF 拦截测试',
      resolution: '720p',
      durationSeconds: 5,
    });
    await ssrfInst.client.asyncOps.processPollTick(ssrfHandle.jobId);
    const ssrfSnap = await ssrfInst.client.media.getJob(ctxAPro, ssrfHandle.jobId);
    expect(ssrfSnap.status).toBe('FAILED');
    expect(ssrfSnap.errorCode).toBe('MODEL_MEDIA_TRANSFER_FAILED');

    // CR-06：speech.transcribe 传入私网 signedUrl 必须被 SSRF 拦截
    await expect(
      ssrfInst.client.speech.transcribe(ctxATrial, {
        target: { mode: 'profile', profileKey: asrProfileKey },
        idempotencyKey: `asr_ssrf_${suffix}`,
        source: { signedUrl: 'http://127.0.0.1:9999/internal.wav', mimeType: 'audio/wav' },
        estimatedDurationSeconds: 10,
      }),
    ).rejects.toMatchObject({ code: 'MODEL_MEDIA_TRANSFER_FAILED' });
  });

  it('CR-05 AC-07 + AC-08：三态取消（QUEUED 立退 / RUNNING 标记静默）与 TRIAL 租户 media_async 限流不阻塞 standard 池', async () => {
    // 1. QUEUED 且 vendorTaskId=null -> 立即 CANCELLED 并释放 Hold
    const { instance } = buildRuntime({
      asrDriver: {
        async transcribeSync() {
          return { text: '实时池畅通', segments: [], language: 'zh', durationMs: 3_000 };
        },
        async submitAsync() {
          return { vendorTaskId: 'unused', supportsWebhook: false };
        },
        async pollAsync() {
          return { state: 'RUNNING' };
        },
      },
      videoDriver: {
        async submitAsync() {
          return { vendorTaskId: `vt_can_${suffix}`, supportsWebhook: false };
        },
        async pollAsync() {
          return { state: 'RUNNING' };
        },
      },
    });

    const queuedImg = await instance.client.media.submitImageJob(ctxAPro, {
      target: { mode: 'model', modelKey: imgOpenAiModelKey },
      idempotencyKey: `idem_cancel_q_${suffix}`,
      prompt: '排队取消测试',
    });
    const cancelledQ = await instance.client.media.cancelJob(ctxAPro, queuedImg.jobId);
    expect(cancelledQ.status).toBe('CANCELLED');

    // 2. 已拿到 vendorTaskId 的作业取消 -> 仅置 cancelRequested=true，不立即改 CANCELLED
    const runningVid = await instance.client.media.submitVideoJob(ctxAPro, {
      target: { mode: 'profile', profileKey: vidProfileKey },
      idempotencyKey: `idem_cancel_r_${suffix}`,
      prompt: '运行中取消测试',
      resolution: '720p',
      durationSeconds: 5,
    });
    const markedR = await instance.client.media.cancelJob(ctxAPro, runningVid.jobId);
    expect(markedR.cancelRequested).toBe(true);
    expect(markedR.status).toBe('QUEUED');
    await expect(instance.client.asyncOps.releaseStuckHoldPlatform(runningVid.jobId, {
      userId: userA,
      traceId: IdFactory.trace(),
    })).rejects.toMatchObject({ code: 'RESOURCE_CONFLICT' });

    // 3. AC-08：TRIAL 租户 B 在 media_async 池并发上限为 1，第 2 条视频被 429 拦截，但同期 standard 实时池 ASR 畅通
    const trialVid1 = await instance.client.media.submitVideoJob(ctxB, {
      target: { mode: 'profile', profileKey: vidProfileKey },
      idempotencyKey: `idem_trial_v1_${suffix}`,
      prompt: 'TRIAL 第 1 条视频',
      resolution: '720p',
      durationSeconds: 5,
    });
    await expect(
      instance.client.media.submitVideoJob(ctxB, {
        target: { mode: 'profile', profileKey: vidProfileKey },
        idempotencyKey: `idem_trial_v2_${suffix}`,
        prompt: 'TRIAL 第 2 条视频应被限流',
        resolution: '720p',
        durationSeconds: 5,
      }),
    ).rejects.toMatchObject({ httpStatus: 429 });

    // 同租户 B 调用短音频同步转写（standard 实时池）不受 media_async 满槽影响
    const syncAsr = await instance.client.speech.transcribe(ctxB, {
      target: { mode: 'profile', profileKey: asrProfileKey },
      idempotencyKey: `idem_trial_asr_${suffix}`,
      source: { buffer: Buffer.from('wav'), mimeType: 'audio/wav' },
      estimatedDurationSeconds: 5,
    });
    expect(syncAsr.text).toBe('实时池畅通');

    await expect(instance.client.asyncOps.releaseStuckHoldPlatform(trialVid1.jobId, {
      userId: userB,
      traceId: IdFactory.trace(),
    })).rejects.toMatchObject({ code: 'RESOURCE_CONFLICT' });
  });
});
