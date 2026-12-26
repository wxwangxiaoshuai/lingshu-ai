import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
  createDbPool,
  creditRepository,
  modelAssetRepository,
  modelAsyncJobRepository,
  modelProviderRepository,
  modelRoutingProfileRepository,
  recoveryAuditRepository,
  recoveryRepository,
  tenantRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  createModelBillingAdapter,
  createModelRuntime,
  encryptApiKey,
  type ImageProtocolDriver,
  type ModelMediaStoragePort,
  type ModelRuntimeClient,
} from '@lingshu/model-runtime';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import {
  IdFactory,
  RedisKeys,
  createLogger,
  parseModelConfigByType,
  type ModelAsyncJobId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { requireTestEnv, requiredDatabaseUrl, assertTestPing } from '@lingshu/shared/test-env';

const live = requireTestEnv({ database: true, redis: true });
const DB_URL = requiredDatabaseUrl(live);
const REDIS_URL = live.redisUrl!;
const CREDENTIAL_SECRET = 'lingshu-test-model-credential-secret-32chars!';

describe('Feature 937: 外部调用与异步任务恢复（PG + Redis 真机故障回归）', () => {
  const logger = createLogger('test-937', 'silent');
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const suffix = Date.now().toString(36);
  const tenantId = `tn_937_${suffix}` as TenantId;
  const ownerId = `usr_937_${suffix}` as UserId;
  const adminId = `usr_937_adm_${suffix}` as UserId;

  const ctx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId: ownerId,
    role: 'tenant_owner',
    entitlements: { planCode: 'PRO' },
  };

  let primaryModelKey: string;
  let backupModelKey: string;
  let primaryProviderId: string;
  let backupProviderId: string;
  let profileKey: string;
  let creditService: ReturnType<typeof createCreditService>;
  let meteringService: ReturnType<typeof createMeteringService>;
  let pricingService: ReturnType<typeof createPricingService>;
  let mediaStorage: ModelMediaStoragePort;
  const createdJobIds: string[] = [];

  function makeRuntime(imageDriver: ImageProtocolDriver): ModelRuntimeClient {
    const billingPort = createModelBillingAdapter({
      pricingService,
      meteringService,
      calculateUsageMetering,
    });
    return createModelRuntime({
      db: dbHandle.db,
      redis: redisHandle.client,
      redisLock: createRedisLock(redisHandle.client, logger),
      credentialSecret: CREDENTIAL_SECRET,
      billingPort,
      mediaStoragePort: mediaStorage,
      imageDriver,
      logger,
    }).client;
  }

  async function seedAssets() {
    primaryModelKey = `img.t937a${suffix}.wan`;
    backupModelKey = `img.t937b${suffix}.wan`;
    profileKey = `t937.image.${suffix}`;
    primaryProviderId = IdFactory.modelProvider();
    backupProviderId = IdFactory.modelProvider();
    const encKey = encryptApiKey('sk-test-937-key', CREDENTIAL_SECRET);

    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await modelProviderRepository.createPlatform(tx, {
        id: primaryProviderId,
        providerCode: `t937a${suffix}`,
        displayName: '937主测试厂商',
        preset: 'aliyun_bailian',
        capabilityOverridesJson: { image_gen: { baseUrl: 'https://mock.local/api/v1' } },
        encryptedApiKey: encKey,
        apiKeyMask: 'sk-***',
        createdBy: adminId,
      });

      await modelProviderRepository.createPlatform(tx, {
        id: backupProviderId,
        providerCode: `t937b${suffix}`,
        displayName: '937备测试厂商',
        preset: 'aliyun_bailian',
        capabilityOverridesJson: { image_gen: { baseUrl: 'https://mock.local/api/v1' } },
        encryptedApiKey: encKey,
        apiKeyMask: 'sk-***',
        createdBy: adminId,
      });

      await modelAssetRepository.createPlatform(tx, {
        id: IdFactory.modelAsset(),
        providerId: primaryProviderId,
        modelKey: primaryModelKey,
        providerModelId: 'wan2.1-primary',
        modelSlug: 'wan2p',
        displayName: '937 主生图模型',
        modelType: 'image_gen',
        capabilities: ['image_gen'],
        configJson: parseModelConfigByType('image_gen', {
          supportedSizes: ['1024x1024'],
          qualityMultipliers: { standard: 10_000, hd: 15_000 },
        }),
        createdBy: adminId,
      });

      await modelAssetRepository.createPlatform(tx, {
        id: IdFactory.modelAsset(),
        providerId: backupProviderId,
        modelKey: backupModelKey,
        providerModelId: 'wan2.1-backup',
        modelSlug: 'wan2b',
        displayName: '937 备生图模型',
        modelType: 'image_gen',
        capabilities: ['image_gen'],
        configJson: parseModelConfigByType('image_gen', {
          supportedSizes: ['1024x1024'],
          qualityMultipliers: { standard: 10_000, hd: 15_000 },
        }),
        createdBy: adminId,
      });

      await dbHandle.pool.query(
        `INSERT INTO model_routing_profiles (
           id, profile_key, display_name, required_capabilities, routing_mode,
           fixed_chain_json, pool_override, plan_concurrency_json, created_by, updated_by
         ) VALUES ($1, $2, $3, $4::jsonb, 'fixed', $5::jsonb, 'media_async', $6::jsonb, $7, $7)`,
        [
          IdFactory.modelRoutingProfile(),
          profileKey,
          '937 图片路由策略',
          JSON.stringify(['image_gen']),
          JSON.stringify([primaryModelKey, backupModelKey]),
          JSON.stringify({ TRIAL: 1, LITE: 2, PRO: 10, ENTERPRISE: 10 }),
          adminId,
        ],
      );
    });

    const adminCtx = { traceId: IdFactory.trace(), actorId: adminId };
    for (const modelKey of [primaryModelKey, backupModelKey]) {
      await pricingService.createMeterAdmin(adminCtx, {
        meterKey: modelKey,
        displayName: modelKey,
        mode: 'FLAT_UNIT',
        status: 'DRAFT',
        costConfig: {
          mode: 'FLAT_UNIT',
          unitName: '张',
          unitStep: 1,
          roundingMode: 'CEIL',
          unitCostMicros: 50_000,
        },
        chargeConfig: {
          strategy: 'FIXED_POINTS',
          pointsPerUnit: 10,
        },
        planDiscountBps: { PRO: 10_000 },
        freeOnFailure: true,
        changeNote: '937 test meter',
      });
      await pricingService.updateMeterStatusAdmin(adminCtx, modelKey, {
        status: 'ACTIVE',
        changeNote: '937 test publish',
      });
    }
  }

  beforeAll(async () => {
    dbHandle = createDbPool({ connectionString: DB_URL, max: 10 });
    redisHandle = createRedisClient({ url: REDIS_URL, role: 'general', logger });
    await assertTestPing({ db: dbHandle.db, redis: redisHandle.client });

    const creditStore = createPgCreditStore(dbHandle.db);
    const creditGate = createRedisCreditGateAdapter(redisHandle.client);
    creditService = createCreditService({
      store: creditStore,
      gate: creditGate,
      logger,
      config: {
        redisAvailTtlSeconds: 3600,
        maxActiveHoldsPerTenant: 100,
        maxSingleHoldPoints: 1_000_000,
        lowBalanceThresholdPoints: 100,
      },
    });
    const creditQueryPort = createCreditQueryPort(creditStore);

    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      tenantRepository.create(tx, {
        id: tenantId,
        name: `937 集成测试租户 ${suffix}`,
        industry: 'beauty_health',
        status: 'ACTIVE',
      }),
    );

    await creditService.grantCredits(ctx, {
      bucketCategory: 'TOPUP',
      points: 10_000,
      priority: 100,
      unitValueMicros: 1000,
      idempotencyKey: `grant_937_${suffix}`,
      sourceType: 'TOPUP_ORDER',
      sourceDomain: 'TEST_937',
      sourceRefId: `ref_${suffix}`,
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
    mediaStorage = {
      transferFromStream: async (_ctx, req) => ({
        fileId: IdFactory.file(),
        mimeType: req.mimeType,
        sizeBytes: 128,
      }),
      getSignedReadUrl: async (_tid, fid) => ({ url: `https://example.com/${fid}` }),
      quarantineFile: async () => undefined,
    };

    await seedAssets();
  });

  beforeEach(async () => {
    await redisHandle.client.del(RedisKeys.modelRuntimeCircuitBreaker(primaryModelKey));
    await redisHandle.client.del(RedisKeys.modelRuntimeCircuitBreaker(backupModelKey));
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    const receiptKeys = await redisHandle.client.keys(`ls:${tenantId}:ext_op:receipt:*`);
    const concKeys = await redisHandle.client.keys(`ls:${tenantId}:model_runtime:conc:*`);
    const keysToDel = [
      ...receiptKeys,
      ...concKeys,
      RedisKeys.creditAvail(tenantId),
      RedisKeys.modelRuntimeCircuitBreaker(primaryModelKey),
      RedisKeys.modelRuntimeCircuitBreaker(backupModelKey),
      ...createdJobIds.map((id) => `ls:sys:lock:model_async_poll:${id}`),
    ];
    if (keysToDel.length > 0) await redisHandle.client.del(...keysToDel);

    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.execute(`DELETE FROM recovery_events WHERE tenant_id = '${tenantId}'`);
      await tx.execute(`DELETE FROM recovery_cases WHERE tenant_id = '${tenantId}'`);
      await tx.execute(`DELETE FROM audit_logs WHERE tenant_id = '${tenantId}'`);
      await tx.execute(`DELETE FROM model_invocation_logs WHERE tenant_id = '${tenantId}'`);
      await tx.execute(`DELETE FROM model_async_jobs WHERE tenant_id = '${tenantId}'`);
      await tx.execute(`DELETE FROM credit_ledger WHERE tenant_id = '${tenantId}'`);
      await tx.execute(`DELETE FROM credit_holds WHERE tenant_id = '${tenantId}'`);
      await tx.execute(`DELETE FROM credit_accounts WHERE tenant_id = '${tenantId}'`);
      await tx.execute(`DELETE FROM model_routing_profiles WHERE profile_key = '${profileKey}'`);
      await tx.execute(`DELETE FROM model_assets WHERE model_key IN ('${primaryModelKey}', '${backupModelKey}')`);
      await tx.execute(`DELETE FROM model_providers WHERE id IN ('${primaryProviderId}', '${backupProviderId}')`);
      await tx.execute(`DELETE FROM pricing_meter_versions WHERE meter_id IN (SELECT id FROM pricing_meters WHERE meter_key IN ('${primaryModelKey}', '${backupModelKey}'))`);
      await tx.execute(`DELETE FROM pricing_meters WHERE meter_key IN ('${primaryModelKey}', '${backupModelKey}')`);
      await tx.execute(`DELETE FROM tenants WHERE id = '${tenantId}'`);
    }).finally(async () => {
      await redisHandle.close();
      await dbHandle.close();
    });
  });

  it('AC-01: 上游返回 vendorTaskId 但 PG 写 QUEUED 失败 -> Redis 暂存、0 切备、0 误计熔断、巡检自动晋升并至多结算 1 次', async () => {
    let primaryCalls = 0;
    let backupCalls = 0;
    const vendorTaskId = `vt_ac01_${suffix}`;
    const driver: ImageProtocolDriver = {
      generateSync: async () => { throw new Error('unused'); },
      submitAsync: async ({ providerModelId }) => {
        if (providerModelId === 'wan2.1-primary') {
          primaryCalls += 1;
          return { vendorTaskId, supportsWebhook: false };
        }
        backupCalls += 1;
        return { vendorTaskId: `vt_backup_${suffix}`, supportsWebhook: false };
      },
      pollAsync: async () => ({
        state: 'SUCCEEDED',
        images: [{ base64: Buffer.from('fake-png').toString('base64'), mimeType: 'image/png' }],
      }),
    };

    const runtime = makeRuntime(driver);
    const origTransition = modelAsyncJobRepository.transitionStatusPlatform.bind(modelAsyncJobRepository);
    const spy = vi.spyOn(modelAsyncJobRepository, 'transitionStatusPlatform').mockImplementation(async (tx, input) => {
      if (input.nextStatus === 'QUEUED') {
        throw Object.assign(new Error('simulated PG disconnect'), { code: '08006' });
      }
      return origTransition(tx, input);
    });

    await expect(
      runtime.media.submitImageJob(ctx, {
        target: { mode: 'profile', profileKey },
        idempotencyKey: `idem_ac01_${suffix}`,
        prompt: '测试 PG 写失败回执暂存',
        n: 1,
      }),
    ).rejects.toThrow(/待核实/);
    spy.mockRestore();

    expect(primaryCalls).toBe(1);
    expect(backupCalls).toBe(0);

    const cbFailCount = await redisHandle.client.hget(RedisKeys.modelRuntimeCircuitBreaker(primaryModelKey), 'failures');
    expect(Number(cbFailCount ?? 0)).toBe(0);

    const job = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      modelAsyncJobRepository.findByIdempotencyKey(tx, tenantId, `idem_ac01_${suffix}`),
    );
    expect(job).not.toBeNull();
    createdJobIds.push(job!.id);
    expect(job!.status).toBe('PENDING');
    expect(job!.vendorTaskId).toBeNull();

    const receiptKey = RedisKeys.externalOperationReceipt(tenantId, job!.id, job!.dispatchState!.claimId);
    const cached = await redisHandle.client.get(receiptKey);
    expect(cached).toContain(vendorTaskId);

    await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      tx.execute(`UPDATE model_async_jobs SET updated_at = now() - interval '5 minutes' WHERE id = '${job!.id}'`),
    );
    await runtime.asyncOps.reconcileStaleJobs(100);

    const promoted = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      modelAsyncJobRepository.findById(tx, tenantId, job!.id as ModelAsyncJobId),
    );
    expect(promoted!.status).toBe('QUEUED');
    expect(promoted!.vendorTaskId).toBe(vendorTaskId);
    expect(promoted!.dispatchState?.phase).toBe('ACCEPTED');
    expect(await redisHandle.client.get(receiptKey)).toBeNull();

    await runtime.asyncOps.processPollTick(job!.id as ModelAsyncJobId);
    const finished = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      modelAsyncJobRepository.findById(tx, tenantId, job!.id as ModelAsyncJobId),
    );
    expect(finished!.status).toBe('SUCCEEDED');
    expect(finished!.dispatchState?.phase).toBe('COMPLETED');
    expect(finished!.dispatchState?.settlement?.status).toBe('COMMITTED');

    const ledgerRes = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      tx.execute(`SELECT count(*)::int AS cnt FROM credit_ledger WHERE tenant_id = '${tenantId}' AND entry_type = 'CONSUME' AND hold_id = '${finished!.holdId}'`),
    );
    expect((ledgerRes.rows[0] as { cnt: number }).cnt).toBe(1);
  });

  it('AC-04: 主候选明确 HTTP 429 拒绝时释放原 Hold 并合法切换备候选', async () => {
    let primaryCalls = 0;
    let backupCalls = 0;
    const driver: ImageProtocolDriver = {
      generateSync: async () => { throw new Error('unused'); },
      submitAsync: async ({ providerModelId }) => {
        if (providerModelId === 'wan2.1-primary') {
          primaryCalls += 1;
          throw Object.assign(new Error('Too Many Requests'), { statusCode: 429 });
        }
        backupCalls += 1;
        return { vendorTaskId: `vt_ac04_backup_${suffix}`, supportsWebhook: false };
      },
      pollAsync: async () => ({ state: 'RUNNING' }),
    };

    const runtime = makeRuntime(driver);
    const handle = await runtime.media.submitImageJob(ctx, {
      target: { mode: 'profile', profileKey },
      idempotencyKey: `idem_ac04_${suffix}`,
      prompt: '测试明确拒绝切备',
      n: 1,
    });
    createdJobIds.push(handle.jobId);

    expect(primaryCalls).toBe(1);
    expect(backupCalls).toBe(1);
    expect(handle.status).toBe('QUEUED');
    expect(handle.modelKey).toBe(backupModelKey);

    const holds = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      tx.execute(`SELECT status FROM credit_holds WHERE tenant_id = '${tenantId}' AND biz_ref_id = '${handle.jobId}' ORDER BY created_at ASC`),
    );
    expect(holds.rows.length).toBe(2);
    expect((holds.rows[0] as { status: string }).status).toBe('RELEASED');
    expect((holds.rows[1] as { status: string }).status).toBe('HELD');
  });

  it('AC-02 + AC-07: 回包丢失真 UNKNOWN 禁切备、登记 recovery_cases，管理员 CONFIRM_NOT_ACCEPTED 真实释冻并复核消除', async () => {
    let backupCalls = 0;
    const driver: ImageProtocolDriver = {
      generateSync: async () => { throw new Error('unused'); },
      submitAsync: async ({ providerModelId }) => {
        if (providerModelId === 'wan2.1-backup') backupCalls += 1;
        throw new Error('fetch failed timeout');
      },
      pollAsync: async () => ({ state: 'RUNNING' }),
    };

    const runtime = makeRuntime(driver);
    await expect(
      runtime.media.submitImageJob(ctx, {
        target: { mode: 'profile', profileKey },
        idempotencyKey: `idem_ac02_${suffix}`,
        prompt: '测试回包丢失转人工核对',
        n: 1,
      }),
    ).rejects.toThrow(/待核实/);
    expect(backupCalls).toBe(0);

    const job = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      modelAsyncJobRepository.findByIdempotencyKey(tx, tenantId, `idem_ac02_${suffix}`),
    );
    createdJobIds.push(job!.id);
    expect(job!.dispatchState?.phase).toBe('UNKNOWN');

    await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      tx.execute(`UPDATE model_async_jobs SET updated_at = now() - interval '5 minutes' WHERE id = '${job!.id}'`),
    );
    const anomalies = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      recoveryAuditRepository.scanSevenGroupsPlatform(tx, new Date(), 100),
    );
    const hit = anomalies.find((a) => a.objectId === job!.id && a.kind === 'MODEL_ASYNC_DISPATCH_UNKNOWN');
    expect(hit).toBeDefined();

    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      recoveryRepository.discover(tx, tenantId, {
        kind: hit!.kind,
        objectId: hit!.objectId,
        evidenceRef: hit!.evidenceRef,
        ownerId: adminId,
        deadline: hit!.deadline,
      }),
    );

    const resolved = await runtime.asyncOps.resolveUnknownDispatchPlatform(
      job!.id as ModelAsyncJobId,
      { userId: adminId, traceId: ctx.traceId },
      { action: 'CONFIRM_NOT_ACCEPTED', evidenceRef: `bill_937_${suffix}`, reason: '供应商账单核实未受理' },
    );
    expect(resolved.status).toBe('CANCELLED');

    const [holdRow] = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      creditRepository.findHoldById(tx, tenantId, job!.holdId as never).then((r) => [r]),
    );
    expect(holdRow?.status).toBe('RELEASED');

    const stillPresent = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      recoveryAuditRepository.isAnomalyStillPresent(tx, tenantId, 'MODEL_ASYNC_DISPATCH_UNKNOWN', job!.id),
    );
    expect(stillPresent).toBe(false);
  });

  it('AC-06: TIMEOUT 作业收到迟到成功只读留证，不逆转终态并可被 recoveryAudit 扫描到 MODEL_ASYNC_LATE_SUCCESS', async () => {
    const driver: ImageProtocolDriver = {
      generateSync: async () => { throw new Error('unused'); },
      submitAsync: async () => ({ vendorTaskId: `vt_ac06_${suffix}`, supportsWebhook: true }),
      pollAsync: async () => ({
        state: 'SUCCEEDED',
        images: [{ url: 'https://example.com/late.png', mimeType: 'image/png' }],
      }),
    };
    const runtime = makeRuntime(driver);
    const handle = await runtime.media.submitImageJob(ctx, {
      target: { mode: 'profile', profileKey },
      idempotencyKey: `idem_ac06_${suffix}`,
      prompt: '测试迟到成功不逆转 TIMEOUT',
      n: 1,
    });
    createdJobIds.push(handle.jobId);

    await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      tx.execute(`UPDATE model_async_jobs SET status = 'TIMEOUT', finished_at = now() WHERE id = '${handle.jobId}'`),
    );

    await runtime.asyncOps.processPollTick(handle.jobId);
    const after = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      modelAsyncJobRepository.findById(tx, tenantId, handle.jobId),
    );
    expect(after!.status).toBe('TIMEOUT');
    expect(after!.dispatchState?.lateOutcome?.upstreamStatus).toBe('SUCCEEDED');

    const anomalies = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      recoveryAuditRepository.scanSevenGroupsPlatform(tx, new Date(), 100),
    );
    expect(anomalies.some((a) => a.objectId === handle.jobId && a.kind === 'MODEL_ASYNC_LATE_SUCCESS')).toBe(true);

    // 验证 MANUAL_CLOSE 后禁止重复裁决（防覆写 manualResolution 审计证据）
    await runtime.asyncOps.resolveUnknownDispatchPlatform(
      handle.jobId,
      { userId: adminId, traceId: ctx.traceId },
      { action: 'MANUAL_CLOSE', evidenceRef: `late_close_${suffix}`, reason: '线下确认已计费无需补发', releaseHold: false },
    );
    await expect(
      runtime.asyncOps.resolveUnknownDispatchPlatform(
        handle.jobId,
        { userId: adminId, traceId: ctx.traceId },
        { action: 'MANUAL_CLOSE', evidenceRef: `late_close_dup_${suffix}`, reason: '尝试重复覆写裁决', releaseHold: true },
      ),
    ).rejects.toThrow(/已完成人工裁决/);
  });

  it('AC-03 + AC-07(ATTACH_RECEIPT): PENDING+SENDING 崩溃无回执转 UNKNOWN 且租户 cancel 不释冻，管理员补录任务号恢复并顺延 expiresAt', async () => {
    const jobId = IdFactory.modelAsyncJob();
    const claimId = `clm_ac03_${suffix}`;
    createdJobIds.push(jobId);

    const hold = await meteringService.estimateAndHold(ctx, {
      meterKey: primaryModelKey,
      idempotencyKey: `hold_ac03_${suffix}`,
      estimatedUsage: { mode: 'FLAT_UNIT', quantity: 1 },
      ttlSeconds: 180,
      bizRefId: jobId,
    });

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await modelAsyncJobRepository.createPendingPlaceholder(tx, tenantId, {
        id: jobId,
        tenantId,
        userId: ownerId,
        actorRole: 'tenant_owner',
        planCode: 'PRO',
        traceId: ctx.traceId,
        idempotencyKey: `idem_ac03_${suffix}`,
        capabilityFamily: 'media.image_gen',
        callMode: 'profile',
        profileKey,
        providerId: primaryProviderId,
        modelKey: primaryModelKey,
        protocol: 'dashscope_image_async',
        billingMode: 'CREDIT_HOLD_COMMIT',
        holdId: hold.holdId,
        callbackTokenHash: 'hash_ac03',
        expiresAt: new Date(Date.now() + 30_000),
        dispatchState: {
          phase: 'SENDING',
          attempt: 1,
          claimId,
          claimedAt: new Date(Date.now() - 600_000).toISOString(),
          receiptRef: null,
          completedSteps: [],
        },
      });
      await meteringService.bindModelDispatch(ctx, { holdId: hold.holdId, actionId: `${jobId}:1` }, tx);
    });

    await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      tx.execute(`UPDATE model_async_jobs SET updated_at = now() - interval '5 minutes' WHERE id = '${jobId}'`),
    );

    const runtime = makeRuntime({
      generateSync: async () => { throw new Error('unused'); },
      submitAsync: async () => { throw new Error('unused'); },
      pollAsync: async () => ({ state: 'RUNNING' }),
    });

    // 无回执崩溃残留：SENDING -> UNKNOWN，保留冻结
    await runtime.asyncOps.reconcileStaleJobs(100);
    // 租户侧 cancelJob 不释放 UNKNOWN 冻结
    await runtime.media.cancelJob(ctx, jobId);
    const [holdAfterCancel] = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      creditRepository.findHoldById(tx, tenantId, hold.holdId).then((r) => [r]),
    );
    expect(holdAfterCancel?.status).toBe('HELD');

    // 管理员 ATTACH_RECEIPT 补录任务号，状态晋升 QUEUED 并顺延 expiresAt 至至少 +300s
    const attached = await runtime.asyncOps.resolveUnknownDispatchPlatform(
      jobId,
      { userId: adminId, traceId: ctx.traceId },
      { action: 'ATTACH_RECEIPT', vendorTaskId: `vt_attached_${suffix}`, evidenceRef: `attach_937_${suffix}`, reason: '供应商后台查得已受理任务号' },
    );
    expect(attached.status).toBe('QUEUED');
    expect(attached.vendorTaskId).toBe(`vt_attached_${suffix}`);
    expect(new Date(attached.expiresAt).getTime()).toBeGreaterThan(Date.now() + 240_000);
  });

  it('AC-05: TRANSFERRING + TRANSFERRED 且已结算 COMMITTED 重跑时跳过二次查单与转存，总扣费流水严格为 1', async () => {
    let pollCalls = 0;
    const driver: ImageProtocolDriver = {
      generateSync: async () => { throw new Error('unused'); },
      submitAsync: async () => ({ vendorTaskId: `vt_ac05_${suffix}`, supportsWebhook: false }),
      pollAsync: async () => {
        pollCalls += 1;
        return { state: 'SUCCEEDED', images: [{ base64: Buffer.from('img').toString('base64'), mimeType: 'image/png' }] };
      },
    };
    const runtime = makeRuntime(driver);
    const handle = await runtime.media.submitImageJob(ctx, {
      target: { mode: 'profile', profileKey },
      idempotencyKey: `idem_ac05_${suffix}`,
      prompt: '测试结算后终态写失败短路恢复',
      n: 1,
    });
    createdJobIds.push(handle.jobId);

    // 模拟首次 finalizeJobAsTerminal(SUCCEEDED) 写库失败
    const origFinalize = modelAsyncJobRepository.transitionStatusPlatform.bind(modelAsyncJobRepository);
    const spy = vi.spyOn(modelAsyncJobRepository, 'transitionStatusPlatform').mockImplementation(async (tx, input) => {
      if (input.nextStatus === 'SUCCEEDED') {
        throw Object.assign(new Error('simulated PG blip on final SUCCEEDED'), { code: '08006' });
      }
      return origFinalize(tx, input);
    });
    await expect(runtime.asyncOps.processPollTick(handle.jobId)).rejects.toThrow(/simulated PG blip/);
    spy.mockRestore();

    expect(pollCalls).toBe(1);
    const mid = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      modelAsyncJobRepository.findById(tx, tenantId, handle.jobId),
    );
    expect(mid!.status).toBe('TRANSFERRING');
    expect(mid!.dispatchState?.settlement?.status).toBe('COMMITTED');

    // 重跑 processPollTick：必须命中 TRANSFERRED 短路，不再调用上游 pollAsync 且不重复扣费
    await runtime.asyncOps.processPollTick(handle.jobId);
    expect(pollCalls).toBe(1);

    const done = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      modelAsyncJobRepository.findById(tx, tenantId, handle.jobId),
    );
    expect(done!.status).toBe('SUCCEEDED');
    expect(done!.dispatchState?.phase).toBe('COMPLETED');
    const ledgerRes = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      tx.execute(`SELECT count(*)::int AS cnt FROM credit_ledger WHERE tenant_id = '${tenantId}' AND entry_type = 'CONSUME' AND hold_id = '${done!.holdId}'`),
    );
    expect((ledgerRes.rows[0] as { cnt: number }).cnt).toBe(1);
  });
});
