import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRedisCreditGateAdapter, DEFAULT_PRICING_METERS } from '@lingshu/billing';
import {
  createDbPool,
  hitlApprovals,
  leads,
  mediaAssets,
  proactiveRoutines,
  recoveryAuditRepository,
  storageFiles,
  stores,
  subscriptions,
  tenants,
  users,
  wecomContactIdentities,
  wecomMembers,
  wecomMessages,
  wecomMomentsTasks,
  wecomNurtureRepository,
  wecomNurtureSyncRepository,
  wecomNurtureWriteRepository,
  wecomSessions,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import {
  AppError,
  createLogger,
  IdFactory,
  RedisKeys,
  type JobQueuePort,
  type PlanCode,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
  type WecomConnectionId,
  type WecomFeedbackInsightId,
  type WecomSessionId,
} from '@lingshu/shared';
import { resolveCredentialKeyRing } from '@lingshu/shared/credential-cipher';
import { assertTestPing, requireTestEnv } from '@lingshu/shared/test-env';
import {
  createMeteringService,
  createPgCatalogPricingStore,
  createPgTenantAccessGuard,
  createPricingService,
  createRedisCatalogPricingCache,
} from '../../catalog-pricing/index.js';
import { createCreditQueryPort } from '../../credit/credit-query.port.js';
import { createCreditService } from '../../credit/credit.service.js';
import { createPgCreditStore } from '../../credit/credit.store.js';
import { createLeadIngestService } from '../../lead/lead-ingest.service.js';
import { createLeadNurtureQueryPort } from '../../lead/lead-nurture-query.port.js';
import { createWecomMockGateway } from '../adapters/wecom-mock.gateway.js';
import { createWecomNurtureRoutineTrigger } from '../adapters/wecom-model-nurture.adapter.js';
import type { WecomComplianceGuardPort } from './wecom-compliance.helper.js';
import type { WecomModelPort } from '../ports.js';
import { createWecomConnectionService } from './wecom-connection.service.js';
import { createWecomContactSyncService } from './wecom-contact-sync.service.js';
import {
  assertWecomNurtureCreditOrThrow,
  evaluateFrequencyEligibility,
  formatDateInShanghai,
  maskSensitiveText,
} from './wecom-credit-precheck.helper.js';
import { createProactiveRoutineService } from '../../agent-ops/proactive-routine.service.js';
import { createAssetDistribution } from '../../assets/distribution.js';
import { createWecomIdentityService } from './wecom-identity.service.js';
import { createWecomWelcomeService } from './wecom-welcome.service.js';
import { openWecomUnknownRecoveryCaseInTx } from './wecom-nurture-dispatch.helper.js';
import { createWecomFeedbackService } from './wecom-feedback.service.js';
import { createWecomGroupHealthService } from './wecom-group-health.service.js';
import { createWecomMomentsService } from './wecom-moments.service.js';
import { stageExternalReceiptOutbox } from './wecom-nurture-dispatch.helper.js';
import { createWecomWakeupService } from './wecom-wakeup.service.js';
import {
  createWecomWelcomeMemoryService,
  resolveWelcomeTextWithinWindow,
} from './wecom-welcome-memory.service.js';

describe('WeCom 沉默唤醒、合规朋友圈与私域复盘反哺（真实 PG 16 + Redis 7 集成测试）', () => {
  const logger = createLogger('wecom-nurture-it', 'silent');
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;

  const tenantA: TenantId = IdFactory.tenant();
  const tenantB: TenantId = IdFactory.tenant();
  const storeA: StoreId = IdFactory.store();
  const storeB: StoreId = IdFactory.store();
  const ownerA: UserId = IdFactory.user();
  const ownerB: UserId = IdFactory.user();
  let ctxA: TenantContext;
  let ctxB: TenantContext;
  const keyRing = resolveCredentialKeyRing({});

  let connIdA: WecomConnectionId;
  let mockGw: ReturnType<typeof createWecomMockGateway>;
  let creditService: ReturnType<typeof createCreditService>;
  let creditQueryPort: ReturnType<typeof createCreditQueryPort>;
  let meteringService: ReturnType<typeof createMeteringService>;
  const seededMeterKeys: string[] = [];
  let pricingCacheRef: ReturnType<typeof createRedisCatalogPricingCache> | null = null;

  async function setPlan(tenantId: TenantId, planCode: PlanCode) {
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.execute(
        `UPDATE subscriptions SET plan_code = '${planCode}' WHERE tenant_id = '${tenantId}'`,
      );
    });
  }

  const passCompliance: WecomComplianceGuardPort = {
    async checkFields(_ctx, input) {
      const blocked = input.text.includes('第一最牛');
      return {
        decision: blocked ? 'BLOCK' : 'PASS',
        warnCount: 0,
        blockCount: blocked ? 1 : 0,
        fields: [{ decision: blocked ? 'BLOCK' : 'PASS' }],
      };
    },
    async rewriteFields(_ctx, input) {
      return { decision: 'PASS', rewrittenText: input.text };
    },
  };

  const fakeModelPort = {} as WecomModelPort;

  beforeAll(async () => {
    const env = requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: env.databaseUrl ?? env.rlsDatabaseUrl!, logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: env.redisUrl!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');

    ctxA = { tenantId: tenantA, storeId: storeA, userId: ownerA, role: 'tenant_owner', traceId: IdFactory.trace() };
    ctxB = { tenantId: tenantB, storeId: storeB, userId: ownerB, role: 'tenant_owner', traceId: IdFactory.trace() };

    const now = new Date();
    const periodEnd = new Date(now.getTime() + 30 * 86_400_000);
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(tenants).values([
        { id: tenantA, name: `养熟集成测试企业A_${tenantA.slice(-6)}`, industry: 'OTHER', status: 'ACTIVE' },
        { id: tenantB, name: `养熟集成测试企业B_${tenantB.slice(-6)}`, industry: 'OTHER', status: 'ACTIVE' },
      ]);
      await tx.insert(stores).values([
        { id: storeA, tenantId: tenantA, name: '徐汇旗舰店', status: 'ACTIVE' },
        { id: storeB, tenantId: tenantB, name: '静安隔离店', status: 'ACTIVE' },
      ]);
      await tx.insert(users).values([
        {
          id: ownerA,
          tenantId: tenantA,
          mobile: `135${String(Date.now()).slice(-8)}`,
          displayName: '测试老板A',
          passwordHash: 'hash_a',
          role: 'tenant_owner',
          status: 'ACTIVE',
        },
        {
          id: ownerB,
          tenantId: tenantB,
          mobile: `134${String(Date.now()).slice(-8)}`,
          displayName: '测试老板B',
          passwordHash: 'hash_b',
          role: 'tenant_owner',
          status: 'ACTIVE',
        },
      ]);
      await tx.insert(subscriptions).values([
        {
          id: IdFactory.subscription(),
          tenantId: tenantA,
          planCode: 'PRO',
          status: 'ACTIVE',
          currentPeriodStart: now,
          currentPeriodEnd: periodEnd,
        },
        {
          id: IdFactory.subscription(),
          tenantId: tenantB,
          planCode: 'PRO',
          status: 'ACTIVE',
          currentPeriodStart: now,
          currentPeriodEnd: periodEnd,
        },
      ]);
    });

    const lock = createRedisLock(redisHandle.client);
    const creditStore = createPgCreditStore(dbHandle.db);
    const creditGate = createRedisCreditGateAdapter(redisHandle.client);
    creditService = createCreditService({
      store: creditStore,
      gate: creditGate,
      lock,
      logger,
      config: {
        redisAvailTtlSeconds: 300,
        lowBalanceThresholdPoints: 100,
        maxActiveHoldsPerTenant: 20,
        maxSingleHoldPoints: 10_000,
      },
    });
    creditQueryPort = createCreditQueryPort(creditStore);
    const pricingStore = createPgCatalogPricingStore(dbHandle.db);
    const pricingCache = createRedisCatalogPricingCache(redisHandle.client, logger);
    pricingCacheRef = pricingCache;
    const pricingService = createPricingService({ store: pricingStore, cache: pricingCache, logger });
    for (const key of ['wecom.wakeup_draft', 'wecom.moments_draft', 'wecom.welcome_memory_draft', 'wecom.feedback_cluster']) {
      const existing = await pricingStore.findMeterByKey(key);
      if (!existing) {
        const seed = DEFAULT_PRICING_METERS.find((m) => m.meterKey === key);
        if (seed) {
          await pricingService.createMeterAdmin({ actorId: ownerA, traceId: IdFactory.trace() }, seed);
          seededMeterKeys.push(key);
        }
      }
    }
    const tenantAccessGuard = createPgTenantAccessGuard(dbHandle.db);
    meteringService = createMeteringService({
      pricingService,
      creditService,
      creditQueryPort,
      tenantAccessGuard,
      logger,
    });

    // 为 tenantA 发放 200 积分用于养熟测试
    await creditService.grantCredits(ctxA, {
      points: 200,
      bucketCategory: 'SUBSCRIPTION',
      priority: 1,
      unitValueMicros: 10_000,
      sourceDomain: 'SUBSCRIPTION',
      sourceType: 'TEST_GRANT',
      sourceRefId: `it-init-${tenantA}`,
      idempotencyKey: `nurture-it:init-grant:${tenantA}`,
    });

    mockGw = createWecomMockGateway();
    const connSvc = createWecomConnectionService({
      db: dbHandle.db,
      gateway: mockGw.gateway,
      keyRing,
      logger,
      getTenantPlanCode: async () => 'PRO',
    });
    const saved = await connSvc.saveConnection(ctxA, {
      connectMode: 'SELF_BUILT',
      corpId: `ww_nurture_${Date.now()}`,
      corpName: '养熟集成测试企业A',
      agentId: 1000301,
      corpSecret: 'secret_nurture_123456',
      callbackToken: 'cb_token_nurture',
      encodingAesKey: 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG',
    });
    connIdA = saved.connection.id;

    // 写入 1 位有效在职企微成员（测试夹具）
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(wecomMembers).values({
        id: IdFactory.wecomMember(),
        tenantId: tenantA,
        connectionId: connIdA,
        storeId: storeA,
        wecomUserId: 'staff_01',
        name: '导购小王',
        isActive: true,
      });
    });
  });

  afterAll(async () => {
    if (pricingCacheRef && seededMeterKeys.length > 0) {
      for (const k of seededMeterKeys) {
        await pricingCacheRef.invalidateMeter(k);
      }
    }
    if (redisHandle) {
      for (const tid of [tenantA, tenantB]) {
        const keys = await redisHandle.client.keys(`ls:${tid}:*`);
        if (keys.length > 0) await redisHandle.client.del(...keys);
        await redisHandle.client.del(RedisKeys.creditAvail(tid)).catch(() => undefined);
      }
      await redisHandle.close();
    }
    if (dbHandle) {
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        const tables = [
          'proactive_broadcast_items',
          'proactive_routine_runs',
          'proactive_routines',
          'hitl_approvals',
          'media_assets',
          'storage_files',
          'recovery_cases',
          'wecom_feedback_insights',
          'wecom_moments_tasks',
          'wecom_wakeup_recipients',
          'wecom_wakeup_dispatches',
          'wecom_wakeup_campaigns',
          'wecom_contact_sync_runs',
          'wecom_action_jobs',
          'wecom_messages',
          'wecom_sessions',
          'wecom_contact_identities',
          'wecom_members',
          'wecom_connections',
          'lead_activities',
          'lead_touchpoints',
          'leads',
          'credit_ledger_allocations',
          'credit_ledger',
          'credit_holds',
          'credit_buckets',
          'credit_accounts',
          'subscriptions',
          'users',
          'stores',
          'tenants',
        ];
        for (const tbl of tables) {
          const col = tbl === 'tenants' ? 'id' : 'tenant_id';
          await tx.execute(`DELETE FROM ${tbl} WHERE ${col} IN ('${tenantA}', '${tenantB}')`);
        }
        if (seededMeterKeys.length > 0) {
          const inList = seededMeterKeys.map((k) => `'${k}'`).join(', ');
          await tx.execute(`DELETE FROM pricing_meter_versions WHERE meter_key IN (${inList})`);
          await tx.execute(`DELETE FROM pricing_meters WHERE meter_key IN (${inList})`);
        }
        // 断言零残留
        const left = await tx.execute(
          `SELECT COUNT(*)::int AS cnt FROM wecom_wakeup_campaigns WHERE tenant_id IN ('${tenantA}', '${tenantB}')`,
        );
        const rows = (left as unknown as { rows?: Array<{ cnt: number }> }).rows ?? [];
        if (rows[0] && rows[0].cnt !== 0) {
          throw new Error(`测试清理后仍有残留行: ${rows[0].cnt}`);
        }
      });
      await dbHandle.close();
    }
  });

  it('TC-03：东八区跨月 3 天冷却窗与日 1 / 月 4 次硬频控精确判定', () => {
    // 2026-03-30 22:00 CST = 2026-03-30T14:00:00Z
    const lastSent = new Date('2026-03-30T14:00:00.000Z');
    // 2026-04-01 09:00 CST = 2026-04-01T01:00:00Z（距 3/30 不足 72h 且跨月）
    const apr1 = new Date('2026-04-01T01:00:00.000Z');
    const r1 = evaluateFrequencyEligibility(apr1, [
      { sentMonthKey: '2026-03', sentDateKey: '2026-03-30', touchedAt: lastSent },
    ]);
    expect(r1.eligible).toBe(false);
    if (!r1.eligible) expect(r1.reason).toBe('COOLDOWN_3D');

    // 2026-04-03 10:00 CST（> 72h）放行
    const apr3 = new Date('2026-04-03T02:00:00.000Z');
    const r2 = evaluateFrequencyEligibility(apr3, [
      { sentMonthKey: '2026-03', sentDateKey: '2026-03-30', touchedAt: lastSent },
    ]);
    expect(r2.eligible).toBe(true);

    // 月满 4 次拦截
    const oldTouches = ['2026-04-01', '2026-04-05', '2026-04-10', '2026-04-15'].map((d) => ({
      sentMonthKey: '2026-04',
      sentDateKey: d,
      touchedAt: new Date(`${d}T02:00:00.000Z`),
    }));
    const r3 = evaluateFrequencyEligibility(new Date('2026-04-25T02:00:00.000Z'), oldTouches);
    expect(r3.eligible).toBe(false);
    if (!r3.eligible) expect(r3.reason).toBe('MONTHLY_LIMIT');
  });

  it('TC-04：真实 MeteringService + CreditCommitService 方案 A（零透支兜底、平台吸收差额、账户冻结/0余额最前置拦截）', async () => {
    const tmpTenant: TenantId = IdFactory.tenant();
    const tmpUser: UserId = IdFactory.user();
    const tmpCtx: TenantContext = {
      tenantId: tmpTenant,
      userId: tmpUser,
      role: 'tenant_owner',
      traceId: IdFactory.trace(),
    };
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(tenants).values({ id: tmpTenant, name: '方案A计费测试租户', industry: 'OTHER', status: 'ACTIVE' });
      await tx.insert(users).values({
        id: tmpUser,
        tenantId: tmpTenant,
        mobile: `133${String(Date.now()).slice(-8)}`,
        displayName: '计费测试人',
        passwordHash: 'h',
        role: 'tenant_owner',
        status: 'ACTIVE',
      });
    });

    try {
      // 1) 余额 0 时最前置校验直接 402 拦截（不触发 -50 透支）
      await expect(assertWecomNurtureCreditOrThrow(creditQueryPort, tmpCtx, 1)).rejects.toMatchObject({
        httpStatus: 402,
      });

      // 2) 发放 5 积分，经真实 MeteringService.estimateAndHold(allowOverdraft:false) -> settleAggregatedCommit(capOverdraftAtLimit:true)
      await creditService.grantCredits(tmpCtx, {
        points: 5,
        bucketCategory: 'SUBSCRIPTION',
        priority: 1,
        unitValueMicros: 10_000,
        sourceDomain: 'SUBSCRIPTION',
        sourceType: 'TEST_GRANT',
        sourceRefId: `it-planA-${tmpTenant}`,
        idempotencyKey: `planA:grant5:${tmpTenant}`,
      });
      const hold = await meteringService.estimateAndHold(tmpCtx, {
        meterKey: 'wecom.wakeup_draft',
        estimatedUsage: { mode: 'FLAT_UNIT', quantity: 1 },
        idempotencyKey: `planA:hold:${tmpTenant}`,
        allowOverdraft: false,
      });
      const committed = await meteringService.settleAggregatedCommit(tmpCtx, {
        holdId: hold.holdId,
        actualPoints: 18,
        costCnyMicros: 90_000,
        capOverdraftAtLimit: true,
        breakdown: [
          {
            invocationId: 'inv_planA_1',
            modelKey: 'chat.default',
            capabilityFamily: 'LLM',
            points: 18,
            costCnyMicros: 90_000,
          },
        ],
      });
      expect(committed.overdraftDelta).toBe(0);
      expect(committed.actualPoints).toBe(18);

      const snap = await creditQueryPort.getSpendableSummary(tmpCtx);
      expect(snap.spendableNetAvailablePoints).toBe(0);
      expect(snap.overdraftPoints).toBe(0);
    } finally {
      const keys = await redisHandle.client.keys(`ls:${tmpTenant}:*`);
      if (keys.length > 0) await redisHandle.client.del(...keys);
      await redisHandle.client.del(RedisKeys.creditAvail(tmpTenant)).catch(() => undefined);
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        for (const tbl of ['credit_ledger_allocations', 'credit_ledger', 'credit_holds', 'credit_buckets', 'credit_accounts', 'users', 'tenants']) {
          const col = tbl === 'tenants' ? 'id' : 'tenant_id';
          await tx.execute(`DELETE FROM ${tbl} WHERE ${col} = '${tmpTenant}'`);
        }
      });
    }
  });

  it('TC-01/TC-02：存量客户同步 403 套餐拦裁、限流断点续传、去重合并、多租户 FORCE RLS 隔离与断连短事务取消', async () => {
    const enqueued: Array<{ jobName: string; idempotencyKey: string }> = [];
    const jobQueue: JobQueuePort = {
      async enqueue(queueName, jobName, data) {
        enqueued.push({ jobName, idempotencyKey: data.idempotencyKey });
        return { jobId: data.idempotencyKey, queueName, deduplicated: false };
      },
      async upsertScheduler() {
        // no-op in integration test
      },
    };
    const leadIngest = createLeadIngestService({
      db: dbHandle.db,
      redis: redisHandle.client,
      handoffBus: { dispatchAutoHandoff: vi.fn() } as never,
    });
    const syncSvc = createWecomContactSyncService({
      db: dbHandle.db,
      lock: createRedisLock(redisHandle.client),
      gateway: mockGw.gateway,
      keyRing,
      leadIngest,
      jobQueue,
      logger,
    });

    // 1) TRIAL 套餐 403 WECOM_PLAN_REQUIRED
    await setPlan(tenantA, 'TRIAL');
    await expect(syncSvc.triggerSync(ctxA, { triggerSource: 'MANUAL' })).rejects.toMatchObject({
      code: 'WECOM_PLAN_REQUIRED',
      httpStatus: 403,
    });
    await setPlan(tenantA, 'PRO');

    // 2) 预置一条 930 微信客服 unionid 老客（无 contactExternalUserId），验证同步归并回填而非被 ON CONFLICT DO NOTHING 丢弃（P1-02）
    const oldKfIdentityId = IdFactory.wecomContactIdentity();
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(wecomContactIdentities).values({
        id: oldKfIdentityId,
        tenantId: tenantA,
        connectionId: connIdA,
        unionid: 'u_sync_old_kf',
        kfExternalUserId: 'kf_old_1',
        contactExternalUserId: null,
        nickname: '老客微信昵称',
        isDeletedByCustomer: false,
      });
    });

    // 3) 注入模拟联系人 + 验证 429 重试新世代幂等键（P1-01）+ 跨页 cursor 分页断点续传（P1-R2-04）
    mockGw.syncedContactsPool.push(
      { externalUserId: 'ext_sync_1', nickname: '张女士', unionid: 'u_sync_1', followWecomUserId: 'staff_01', corpTagIds: ['tag_1'], avatarUrl: null },
      { externalUserId: 'ext_sync_2', nickname: '李先生', unionid: 'u_sync_old_kf', followWecomUserId: 'staff_01', corpTagIds: ['tag_old'], avatarUrl: null },
    );
    const run = await syncSvc.triggerSync(ctxA, { triggerSource: 'MANUAL' });
    expect(run.status).toBe('RUNNING');
    expect(enqueued[0]?.idempotencyKey).toContain(':r0');

    // 模拟 429 频控 + 两页 cursor 翻页（第 1 页返回 nextCursor='page_2'，第 2 页完成）
    const rateLimitSpy = vi
      .spyOn(mockGw.gateway as Required<typeof mockGw.gateway>, 'batchGetExternalContactsByUser')
      .mockRejectedValueOnce(AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 429, message: '429 rate limited', retryable: true }))
      .mockResolvedValueOnce({
        items: [mockGw.syncedContactsPool[0]!],
        nextCursor: 'page_2',
      })
      .mockResolvedValueOnce({
        items: [mockGw.syncedContactsPool[1]!],
        nextCursor: undefined,
      });

    const pausedRun = await syncSvc.executeSyncStep(ctxA, run.id);
    expect(pausedRun?.status).toBe('PAUSED_RATE_LIMIT');
    expect(pausedRun?.retryCount).toBe(1);
    expect(enqueued.at(-1)?.idempotencyKey).toContain(':r1');
    expect(enqueued.at(-1)?.idempotencyKey).not.toBe(enqueued[0]?.idempotencyKey);

    const doneRun = await syncSvc.executeSyncStep(ctxA, run.id);
    // 验证同一 step 内正确按 nextCursor='page_2' 翻页消费第 1 页与第 2 页
    expect(rateLimitSpy).toHaveBeenCalledTimes(3);
    expect(rateLimitSpy.mock.calls[2]?.[3]?.cursor).toBe('page_2');
    rateLimitSpy.mockRestore();
    expect(doneRun?.status).toBe('COMPLETED');
    expect((doneRun?.syncedCount ?? 0) + (doneRun?.mergedCount ?? 0)).toBeGreaterThanOrEqual(2);

    // 验证 unionid 老客原记录成功回填 contact_external_userid 与 corp_tag_ids_json
    const mergedOldRow = await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      const res = await tx.execute(
        `SELECT id, contact_external_userid FROM wecom_contact_identities WHERE id = '${oldKfIdentityId}'`,
      );
      return ((res as unknown as { rows?: Array<{ id: string; contact_external_userid: string | null }> }).rows ?? [])[0];
    });
    expect(mergedOldRow?.contact_external_userid).toBe('ext_sync_2');

    // 4) 多租户 FORCE RLS 隔离：tenantB 查不到 tenantA 的同步记录
    const bLatest = await syncSvc.getLatestSyncRun(ctxB);
    expect(bLatest).toBeNull();

    // 5) 真实断连短事务取消在途 RUNNING 同步任务（P1-R2-04）
    const connSvcB = createWecomConnectionService({
      db: dbHandle.db,
      gateway: mockGw.gateway,
      keyRing,
      logger,
      getTenantPlanCode: async () => 'PRO',
    });
    const savedB = await connSvcB.saveConnection(ctxB, {
      connectMode: 'SELF_BUILT',
      corpId: `ww_nurture_b_${Date.now()}`,
      corpName: '养熟集成测试企业B',
      agentId: 1000302,
      corpSecret: 'secret_nurture_b',
      callbackToken: 'cb_token_b',
      encodingAesKey: 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG',
    });
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(wecomMembers).values({
        id: IdFactory.wecomMember(),
        tenantId: tenantB,
        connectionId: savedB.connection.id,
        wecomUserId: 'staff_b_01',
        name: 'B顾问',
        isActive: true,
      });
    });
    const runB = await syncSvc.triggerSync(ctxB, { triggerSource: 'MANUAL' });
    expect(runB.status).toBe('RUNNING');
    await connSvcB.disconnectConnection(ctxB);
    const afterDiscB = await syncSvc.getLatestSyncRun(ctxB);
    expect(afterDiscB?.status).toBe('CANCELLED');
  });

  it('TC-05/TC-06：沉默唤醒草稿、L2 下发全失败回退配额、24h Outbox 恢复与 952 异常闭环', async () => {
    // 准备一条 5 天未跟进的沉默线索并绑定 wecom_contact_identities
    const silentLeadId = IdFactory.lead();
    const fiveDaysAgo = new Date(Date.now() - 5 * 86_400_000);
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(leads).values({
        id: silentLeadId,
        tenantId: tenantA,
        storeId: storeA,
        customerName: '沉默客户王小姐',
        status: 'CONTACTING',
        intentLevel: 'B',
        wecomExternalUserId: 'ext_silent_1',
        firstTouchChannel: 'WECOM',
        firstTouchAttributionMode: 'DIRECT',
        lastTouchChannel: 'WECOM',
        lastTouchAttributionMode: 'DIRECT',
        lastTouchAt: fiveDaysAgo,
        lastFollowedAt: fiveDaysAgo,
        createdAt: fiveDaysAgo,
        updatedAt: fiveDaysAgo,
      });
      await tx.insert(wecomContactIdentities).values({
        id: IdFactory.wecomContactIdentity(),
        tenantId: tenantA,
        connectionId: connIdA,
        contactExternalUserId: 'ext_silent_1',
        leadId: silentLeadId,
        followWecomUserId: 'staff_01',
        nickname: '王小姐',
        isFriend: true,
        isDeletedByCustomer: false,
      });
    });

    const wakeupSvc = createWecomWakeupService({
      db: dbHandle.db,
      redis: redisHandle.client,
      lock: createRedisLock(redisHandle.client),
      gateway: mockGw.gateway,
      keyRing,
      creditQuery: creditQueryPort,
      meteringService,
      modelPort: fakeModelPort,
      complianceGuard: passCompliance,
      leadNurtureQuery: createLeadNurtureQueryPort(dbHandle.db),
      logger,
    });

    const draft = await wakeupSvc.draftCampaign(ctxA, {
      storeId: storeA,
      tiers: ['D3', 'D7'],
      idempotencyKey: `it-ww-draft:${Date.now()}`,
    });
    expect(draft.status).toBe('PENDING_APPROVAL');
    expect(draft.eligibleCount).toBeGreaterThanOrEqual(1);

    // 模拟企微外部全失败 -> 不消耗月度配额、recipients 标 FAILED
    mockGw.faults.failAllAddMsgTemplate = true;
    const failedCamp = await wakeupSvc.decideCampaign(ctxA, draft.id, { decision: 'APPROVED', idempotencyKey: `it-ww-fail-${Date.now()}` });
    expect(failedCamp.status).toBe('FAILED');
    mockGw.faults.failAllAddMsgTemplate = false;

    // 24h Outbox 真实恢复（P0-03 / P1-13）：注入企微已受理后写库失败 -> 保持 PENDING 不标 FAILED -> recoverStuckDispatch 回补 -> 传真实 dispatch.id 核验 952 关单
    let shouldFailWriteOnce = true;
    const wakeupSvcWithWriteFault = createWecomWakeupService({
      db: dbHandle.db,
      redis: redisHandle.client,
      lock: createRedisLock(redisHandle.client),
      gateway: mockGw.gateway,
      keyRing,
      creditQuery: creditQueryPort,
      meteringService,
      modelPort: fakeModelPort,
      complianceGuard: passCompliance,
      leadNurtureQuery: createLeadNurtureQueryPort(dbHandle.db),
      logger,
      onAfterGatewayAcceptForTest: () => {
        if (shouldFailWriteOnce) {
          shouldFailWriteOnce = false;
          throw new Error('simulated pg write outage after wecom accept');
        }
      },
    });
    const draft2 = await wakeupSvcWithWriteFault.draftCampaign(ctxA, {
      storeId: storeA,
      tiers: ['D3', 'D7'],
      idempotencyKey: `it-ww-draft-2:${Date.now()}`,
    });
    await wakeupSvcWithWriteFault.decideCampaign(ctxA, draft2.id, {
      decision: 'APPROVED',
      idempotencyKey: `it-ww-outbox-${Date.now()}`,
    });
    const detailAfterFault = await wakeupSvcWithWriteFault.getCampaignDetail(ctxA, draft2.id);
    const stuckDispatch = detailAfterFault.dispatches[0]!;
    expect(stuckDispatch.dispatchStatus).toBe('PENDING');

    const recovered = await wakeupSvcWithWriteFault.recoverStuckDispatch(ctxA, {
      id: stuckDispatch.id,
      campaignId: draft2.id,
      claimId: stuckDispatch.claimId!,
      updatedAt: stuckDispatch.updatedAt,
    });
    expect(recovered).toBe('BACKFILLED');

    const detailAfterRecover = await wakeupSvcWithWriteFault.getCampaignDetail(ctxA, draft2.id);
    expect(detailAfterRecover.dispatches[0]?.dispatchStatus).toBe('DISPATCHED');
    expect(detailAfterRecover.dispatches[0]?.wecomMsgId).toBeTruthy();

    // 传真实 dispatchId（wwdisp_*）核验 952 isAnomalyStillPresent 对已回补记录返回 false
    const stillPresent = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      recoveryAuditRepository.isAnomalyStillPresent(tx, tenantA, 'WECOM_WAKEUP_DISPATCH_UNKNOWN', stuckDispatch.id),
    );
    expect(stillPresent).toBe(false);
  });

  it('TC-07/TC-08：合规朋友圈按员工实际下发日（dispatched_date_key）日 3 条硬上限拦截', async () => {
    const momentsSvc = createWecomMomentsService({
      db: dbHandle.db,
      redis: redisHandle.client,
      lock: createRedisLock(redisHandle.client),
      gateway: mockGw.gateway,
      keyRing,
      creditQuery: creditQueryPort,
      meteringService,
      modelPort: fakeModelPort,
      complianceGuard: passCompliance,
      logger,
    });

    const todayKey = formatDateInShanghai(new Date());
    // 预置 3 条今天实际已下发的员工朋友圈记录
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      for (let i = 0; i < 3; i += 1) {
        await tx.insert(wecomMomentsTasks).values({
          id: IdFactory.wecomMomentsTask(),
          tenantId: tenantA,
          connectionId: connIdA,
          storeId: storeA,
          rhythm: 'DAILY_LIFE',
          scheduledDate: todayKey,
          dispatchedDateKey: todayKey,
          contentText: `今日已下发朋友圈 #${i + 1}`,
          assetIdsJson: [],
          targetWecomUserIdsJson: ['staff_01'],
          complianceStatus: 'PASS',
          complianceSummary: null,
          status: 'SENT',
          totalStaffCount: 1,
          publishedStaffCount: 1,
          visibleCustomerCount: 10,
          idempotencyKey: `it-mom-pre-${i}-${Date.now()}`,
          createdByUserId: ownerA,
        });
      }
    });

    const draftKey = `it-mom-4th-${Date.now()}`;
    const drafted = await momentsSvc.draftMoments(ctxA, {
      storeId: storeA,
      mode: 'SINGLE',
      rhythm: 'CASE_QA',
      idempotencyKey: draftKey,
    });
    expect(drafted.length).toBe(1);
    // 验证 P1-05：同 idempotencyKey 重放直接短路返回已有草稿
    const draftedReplay = await momentsSvc.draftMoments(ctxA, {
      storeId: storeA,
      mode: 'SINGLE',
      rhythm: 'CASE_QA',
      idempotencyKey: draftKey,
    });
    expect(draftedReplay.length).toBe(1);
    expect(draftedReplay[0]?.id).toBe(drafted[0]?.id);

    await expect(
      momentsSvc.decideMomentsTask(ctxA, drafted[0]!.id, { decision: 'APPROVED', idempotencyKey: `it-mom-4th-approve-${Date.now()}` }),
    ).rejects.toMatchObject({
      code: 'WECOM_MOMENTS_DAILY_LIMIT_EXCEEDED',
      httpStatus: 409,
    });

    // 验证 P0-03：朋友圈企微受理后写库失败不标 FAILED / 不退配额，并可由 recoverStuckMomentsTask 回补 SENT
    let failMomentsWrite = true;
    const momentsSvcFault = createWecomMomentsService({
      db: dbHandle.db,
      redis: redisHandle.client,
      lock: createRedisLock(redisHandle.client),
      gateway: mockGw.gateway,
      keyRing,
      creditQuery: creditQueryPort,
      meteringService,
      modelPort: fakeModelPort,
      complianceGuard: passCompliance,
      logger,
      clock: () => new Date(Date.now() + 2 * 86_400_000),
      onAfterGatewayAcceptForTest: () => {
        if (failMomentsWrite) {
          failMomentsWrite = false;
          throw new Error('simulated pg write failure after addMomentTask');
        }
      },
    });
    const momDraft = await momentsSvcFault.draftMoments(ctxA, {
      storeId: storeA,
      mode: 'SINGLE',
      rhythm: 'DAILY_LIFE',
      idempotencyKey: `it-mom-outbox-${Date.now()}`,
    });
    const afterFault = await momentsSvcFault.decideMomentsTask(ctxA, momDraft[0]!.id, {
      decision: 'APPROVED',
      idempotencyKey: `it-mom-outbox-ok-${Date.now()}`,
    });
    expect(afterFault.status).toBe('DISPATCHING');
    expect(afterFault.quotaConsumed).toBe(true);

    const dbRowBeforeRecover = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      wecomNurtureRepository.findMomentsTaskById(tx, tenantA, momDraft[0]!.id),
    );
    expect(dbRowBeforeRecover?.status).toBe('DISPATCHING');
    expect(dbRowBeforeRecover?.quotaConsumed).toBe(true);

    const momRecovered = await momentsSvcFault.recoverStuckMomentsTask(ctxA, {
      id: dbRowBeforeRecover!.id,
      claimId: dbRowBeforeRecover!.claimId,
      updatedAt: dbRowBeforeRecover!.updatedAt,
    });
    expect(momRecovered).toBe('BACKFILLED');
    const dbRowAfterRecover = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      wecomNurtureRepository.findMomentsTaskById(tx, tenantA, momDraft[0]!.id),
    );
    expect(dbRowAfterRecover?.status).toBe('SENT');
    expect(dbRowAfterRecover?.wecomJobId).toBeTruthy();
  });

  it('TC-09/TC-10：AI 动态记忆欢迎语 Redis getdel 原子消费与 800ms 冷查询超时零阻塞降级', async () => {
    const welcomeMemSvc = createWecomWelcomeMemoryService({
      db: dbHandle.db,
      redis: redisHandle.client,
      creditQuery: creditQueryPort,
      meteringService,
      modelPort: fakeModelPort,
      complianceGuard: passCompliance,
      logger,
    });

    const fakeSessionId = IdFactory.wecomSession() as WecomSessionId;
    const memIdentityId = IdFactory.wecomContactIdentity();
    // 先写入 ext_mem_1 -> u_mem_test_1 身份映射与对应的 wecom_sessions 行
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(wecomContactIdentities).values({
        id: memIdentityId,
        tenantId: tenantA,
        connectionId: connIdA,
        contactExternalUserId: 'ext_mem_1',
        unionid: 'u_mem_test_1',
        followWecomUserId: 'staff_01',
        nickname: '欢迎语测试客户',
        isDeletedByCustomer: false,
      });
      await tx.insert(wecomSessions).values({
        id: fakeSessionId,
        tenantId: tenantA,
        connectionId: connIdA,
        storeId: storeA,
        contactIdentityId: memIdentityId,
        sessionKind: 'KF_CHAT',
        kfExternalUserId: 'kf_ext_1',
        status: 'AI_ACTIVE',
        lastInboundAt: new Date(),
      } as typeof wecomSessions.$inferInsert);
    });

    const prep = await welcomeMemSvc.prepareWelcomeMemory(ctxA, {
      sessionId: fakeSessionId,
      unionid: 'u_mem_test_1',
      intentSummary: '咨询周末美甲套餐与价格',
      idempotencyKey: `it-wmem-${Date.now()}`,
    });
    expect(prep.prepared).toBe(true);

    const resolveDeps = { redis: redisHandle.client, db: dbHandle.db, gateway: mockGw.gateway, logger };
    const expiresAt = new Date(Date.now() + 18_000);
    const dummyCreds = { corpId: 'ww', agentId: 1, corpSecret: 's', callbackToken: 't', encodingAesKey: 'k' };

    // 首次消费命中 DYNAMIC_MEMORY
    const first = await resolveWelcomeTextWithinWindow(resolveDeps, {
      tenantId: tenantA,
      connectionId: connIdA,
      creds: dummyCreds,
      allowDynamicMemoryWelcome: true,
      contactExternalUserId: 'ext_mem_1',
      frozenTemplateText: '标准门店欢迎语',
      expiresAt,
    });
    expect(first.source).toBe('DYNAMIC_MEMORY');

    // 二次消费因 getdel 已删除，自动回落 TEMPLATE_FALLBACK
    const second = await resolveWelcomeTextWithinWindow(resolveDeps, {
      tenantId: tenantA,
      connectionId: connIdA,
      creds: dummyCreds,
      allowDynamicMemoryWelcome: true,
      contactExternalUserId: 'ext_mem_1',
      frozenTemplateText: '标准门店欢迎语',
      expiresAt,
    });
    expect(second.source).toBe('TEMPLATE_FALLBACK');

    // 800ms 冷查询超时降级
    mockGw.faults.coldLookupDelayMs = 1200;
    const timedOut = await resolveWelcomeTextWithinWindow(resolveDeps, {
      tenantId: tenantA,
      connectionId: connIdA,
      creds: dummyCreds,
      allowDynamicMemoryWelcome: true,
      contactExternalUserId: 'ext_slow_1',
      frozenTemplateText: '超时兜底欢迎语',
      expiresAt,
    });
    expect(timedOut.source).toBe('TEMPLATE_FALLBACK');
    expect(timedOut.text).toBe('超时兜底欢迎语');
    mockGw.faults.coldLookupDelayMs = 0;
  });

  it('TC-11/TC-12：盲区脱敏、幂等一键反哺、GEO_ANCHOR_NOT_FOUND 保持 PENDING 与 LITE 前 3 条只读限制', async () => {
    // 1) PII 脱敏验证
    const masked = maskSensitiveText('我手机号 13812345678，身份证 310101199001011234');
    expect(masked).not.toContain('13812345678');
    expect(masked).not.toContain('310101199001011234');

    const kbMock = vi.fn().mockResolvedValue({ id: 'kb_qa_1' });
    const geoMock = vi.fn().mockRejectedValue(
      Object.assign(new Error('门店尚未建立品牌页真源锚点'), { code: 'GEO_ANCHOR_NOT_FOUND', httpStatus: 422 }),
    );
    const viralMock = vi.fn().mockResolvedValue({ id: 'vr_topic_1' });

    const feedbackSvc = createWecomFeedbackService({
      db: dbHandle.db,
      redis: redisHandle.client,
      creditQuery: creditQueryPort,
      meteringService,
      modelPort: fakeModelPort,
      complianceGuard: passCompliance,
      leadNurtureQuery: createLeadNurtureQueryPort(dbHandle.db),
      kbFeedbackPort: { submitQaBatch: kbMock },
      geoAnchor: { appendFaqDraft: geoMock },
      viralRadar: { createObjectionTopicDraft: viralMock },
      logger,
    });

    // 插入 1 条洞察记录用于测试
    const inserted = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      wecomNurtureSyncRepository.upsertFeedbackInsightsBatch(tx, tenantA, [
        {
          storeId: storeA,
          kind: 'KF_BLIND_SPOT',
          clusterFingerprint: `hash_it_${Date.now()}`,
          windowStartAt: new Date(Date.now() - 7 * 86_400_000),
          windowEndAt: new Date(),
          title: '周末停车收费标准',
          hitCount: 6,
          maskedSampleQuotes: ['请问 138****5678 周末停车怎么算？'],
          suggestedTarget: 'KB_QA',
          suggestedTitle: '周末停车怎么收费？',
          suggestedContent: '消费满 99 元免费停 2 小时。',
        },
      ]),
    );
    const insightId = inserted[0]!.id as WecomFeedbackInsightId;

    // 2) GEO_ANCHOR_NOT_FOUND 失败不标已反哺，保持 PENDING
    await expect(
      feedbackSvc.applyInsightFeedback(ctxA, insightId, {
        target: 'GEO_FAQ_DRAFT',
        storeId: storeA,
        title: '周末停车',
        content: '免费 2 小时',
        idempotencyKey: `it-fb-geo-${Date.now()}`,
      }),
    ).rejects.toMatchObject({ code: 'GEO_ANCHOR_NOT_FOUND' });
    const stillPending = await feedbackSvc.getInsightById(ctxA, insightId);
    expect(stillPending.status).toBe('PENDING');

    // 3) KB_QA 成功写入 + 二次调用幂等复用
    const firstApply = await feedbackSvc.applyInsightFeedback(ctxA, insightId, {
      target: 'KB_QA',
      storeId: storeA,
      title: '周末停车',
      content: '免费 2 小时',
      idempotencyKey: `it-fb-kb-${Date.now()}`,
    });
    expect(firstApply.reused).toBe(false);
    expect(firstApply.targetRefId).toBe('kb_qa_1');
    expect(kbMock).toHaveBeenCalledTimes(1);

    const secondApply = await feedbackSvc.applyInsightFeedback(ctxA, insightId, {
      target: 'KB_QA',
      storeId: storeA,
      title: '周末停车',
      content: '免费 2 小时',
      idempotencyKey: `it-fb-kb-dup-${Date.now()}`,
    });
    expect(secondApply.reused).toBe(true);
    expect(secondApply.targetRefId).toBe('kb_qa_1');
    expect(kbMock).toHaveBeenCalledTimes(1);

    // 4) LITE 套餐只读前 3 条并拦截 apply
    await setPlan(tenantA, 'LITE');
    const liteList = await feedbackSvc.listInsights(ctxA, { windowDays: 7 });
    expect(liteList.scope).toBe('TOP3_READONLY');
    await expect(
      feedbackSvc.applyInsightFeedback(ctxA, insightId, {
        target: 'VIRAL_TOPIC_DRAFT',
        storeId: storeA,
        title: 't',
        content: 'c',
        idempotencyKey: `it-fb-lite-${Date.now()}`,
      }),
    ).rejects.toMatchObject({ code: 'WECOM_PLAN_REQUIRED', httpStatus: 403 });
    await setPlan(tenantA, 'PRO');
  });

  it('TC-13：946 企微巡检执行器（P0-05）与解绑短事务联动暂停 946 三类 Routine（P1-03）', async () => {
    const wakeupSvc = createWecomWakeupService({
      db: dbHandle.db,
      redis: redisHandle.client,
      lock: createRedisLock(redisHandle.client),
      gateway: mockGw.gateway,
      keyRing,
      creditQuery: creditQueryPort,
      meteringService,
      modelPort: fakeModelPort,
      complianceGuard: passCompliance,
      leadNurtureQuery: createLeadNurtureQueryPort(dbHandle.db),
      logger,
    });
    const momentsSvc = createWecomMomentsService({
      db: dbHandle.db,
      redis: redisHandle.client,
      lock: createRedisLock(redisHandle.client),
      gateway: mockGw.gateway,
      keyRing,
      creditQuery: creditQueryPort,
      meteringService,
      modelPort: fakeModelPort,
      complianceGuard: passCompliance,
      logger,
    });
    const feedbackSvc = createWecomFeedbackService({
      db: dbHandle.db,
      redis: redisHandle.client,
      creditQuery: creditQueryPort,
      meteringService,
      modelPort: fakeModelPort,
      complianceGuard: passCompliance,
      leadNurtureQuery: createLeadNurtureQueryPort(dbHandle.db),
      logger,
    });

    const trigger = createWecomNurtureRoutineTrigger({
      wakeupService: wakeupSvc,
      momentsService: momentsSvc,
      feedbackService: feedbackSvc,
      groupHealthService: createWecomGroupHealthService({
        db: dbHandle.db,
        redis: redisHandle.client,
        gateway: mockGw.gateway,
        connectionService: createWecomConnectionService({
          db: dbHandle.db,
          gateway: mockGw.gateway,
          keyRing,
          logger,
          getTenantPlanCode: async () => 'PRO',
        }),
        logger,
      }),
    });

    // 1) 零余额租户触发返回 skippedCredit: true
    const zeroCtx: TenantContext = {
      tenantId: tenantB,
      storeId: storeB,
      userId: ownerB,
      role: 'tenant_owner',
      traceId: IdFactory.trace(),
    };
    const skipRes = await trigger({
      ctx: zeroCtx,
      routine: { id: 'rt_zero_test', routineType: 'WECOM_FEEDBACK_CLUSTER', storeId: storeB },
      windowKey: `w_${Date.now()}`,
    });
    expect(skipRes.skippedCredit).toBe(true);

    // 2) 为 tenantA 预置一条 ACTIVE 的 WECOM_WAKEUP_SCAN Routine，解绑企微后应自动暂停为 PAUSED_MANUAL
    const routineId = IdFactory.proactiveRoutine();
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(proactiveRoutines).values({
        id: routineId,
        tenantId: tenantA,
        storeId: storeA,
        ownerUserId: ownerA,
        scope: 'STORE',
        kind: 'SCHEDULED',
        routineType: 'WECOM_WAKEUP_SCAN',
        name: '企微沉默唤醒自动巡检',
        status: 'ACTIVE',
        scheduleConfigJson: { frequency: 'WEEKLY', dayOfWeek: 1, hour: 10, minute: 0, timezone: 'Asia/Shanghai' },
        recipientPolicyJson: { mode: 'OWNER_ONLY', userIds: [] },
        nextRunAt: new Date(Date.now() + 3600_000),
      } as unknown as typeof proactiveRoutines.$inferInsert);
    });

    const connSvc = createWecomConnectionService({
      db: dbHandle.db,
      gateway: mockGw.gateway,
      keyRing,
      logger,
      getTenantPlanCode: async () => 'PRO',
    });
    await connSvc.disconnectConnection(ctxA);

    const afterDisconnect = await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      const res = await tx.execute(`SELECT status FROM proactive_routines WHERE id = '${routineId}'`);
      return ((res as unknown as { rows?: Array<{ status: string }> }).rows ?? [])[0];
    });
    expect(afterDisconnect?.status).toBe('PAUSED_MANUAL');
  });

  it('TC-14：多店跨店 403 越权拦裁（P1-R2-01）、滞留恢复 TOCTOU 防覆写（P1-R2-02）与 wmom_* 952 关单', async () => {
    // 1) 为 tenantA 补建第二家门店 storeA2 及 B 店店长上下文，验证跨店单条写操作全部 403
    const storeA2: StoreId = IdFactory.store();
    const mgrA2User: UserId = IdFactory.user();
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(stores).values({ id: storeA2, tenantId: tenantA, name: '静安店', status: 'ACTIVE' });
      await tx.insert(users).values({
        id: mgrA2User,
        tenantId: tenantA,
        storeId: storeA2,
        displayName: '静安店长',
        mobile: `138${String(Date.now()).slice(-8)}`,
        passwordHash: 'it_hash_placeholder',
        role: 'store_manager',
        status: 'ACTIVE',
      });
    });
    const mgrA2Ctx: TenantContext = {
      tenantId: tenantA,
      storeId: storeA2,
      userId: mgrA2User,
      role: 'store_manager',
      traceId: IdFactory.trace(),
    };

    const wakeupSvc = createWecomWakeupService({
      db: dbHandle.db,
      redis: redisHandle.client,
      lock: createRedisLock(redisHandle.client),
      gateway: mockGw.gateway,
      keyRing,
      creditQuery: creditQueryPort,
      meteringService,
      modelPort: fakeModelPort,
      complianceGuard: passCompliance,
      leadNurtureQuery: createLeadNurtureQueryPort(dbHandle.db),
      logger,
    });
    const momentsSvc = createWecomMomentsService({
      db: dbHandle.db,
      redis: redisHandle.client,
      lock: createRedisLock(redisHandle.client),
      gateway: mockGw.gateway,
      keyRing,
      creditQuery: creditQueryPort,
      meteringService,
      modelPort: fakeModelPort,
      complianceGuard: passCompliance,
      logger,
    });
    const feedbackSvc = createWecomFeedbackService({
      db: dbHandle.db,
      redis: redisHandle.client,
      creditQuery: creditQueryPort,
      meteringService,
      modelPort: fakeModelPort,
      complianceGuard: passCompliance,
      leadNurtureQuery: createLeadNurtureQueryPort(dbHandle.db),
      logger,
    });

    // 预置归属 storeA 的唤醒方案、朋友圈任务与复盘洞察
    const campId = IdFactory.wecomWakeupCampaign();
    const dispatchId = IdFactory.wecomWakeupDispatch();
    const momentsId = IdFactory.wecomMomentsTask();
    const insightId: WecomFeedbackInsightId = IdFactory.wecomFeedbackInsight();
    const staleAt = new Date(Date.now() - 10 * 60_000);
    await withTenantTransaction(dbHandle.db, tenantA, async (tx) => {
      await wecomNurtureWriteRepository.insertCampaign(tx, tenantA, {
        id: campId,
        tenantId: tenantA,
        storeId: storeA,
        connectionId: connIdA,
        title: 'A店沉默唤醒',
        triggerSource: 'MANUAL',
        status: 'PENDING_APPROVAL',
        eligibleCount: 1,
        skippedSummaryJson: {},
        groupsJson: [{ groupKey: 'g1', label: 'A组', reasonBasis: 'r', text: 't', assetIds: [], customerCount: 1, enabled: true }],
        createdByUserId: ownerA,
        idempotencyKey: `it-r2-camp-${campId}`,
      });
      await wecomNurtureWriteRepository.insertDispatch(tx, tenantA, {
        id: dispatchId,
        tenantId: tenantA,
        campaignId: campId,
        connectionId: connIdA,
        wecomUserId: 'staff_01',
        staffName: '测试顾问',
        groupKey: 'g1',
        dispatchStatus: 'DISPATCHED',
        claimId: 'claim_toctou_done',
        wecomMsgId: 'msg_already_dispatched',
        targetCount: 1,
        dispatchedAt: staleAt,
        updatedAt: staleAt,
      });
      await tx.insert(wecomMomentsTasks).values({
        id: momentsId,
        tenantId: tenantA,
        storeId: storeA,
        connectionId: connIdA,
        rhythm: 'DAILY_LIFE',
        scheduledDate: formatDateInShanghai(new Date()),
        contentText: 'A店朋友圈',
        assetIdsJson: [],
        targetWecomUserIdsJson: ['staff_01'],
        visibleTagIdsJson: [],
        status: 'PENDING_APPROVAL',
        claimId: 'claim_mom_toctou',
        totalStaffCount: 1,
        createdByUserId: ownerA,
        idempotencyKey: `it-r2-mom-${momentsId}`,
        updatedAt: staleAt,
      });
      await wecomNurtureSyncRepository.upsertFeedbackInsightsBatch(tx, tenantA, [
        {
          storeId: storeA,
          kind: 'KF_BLIND_SPOT',
          clusterFingerprint: `fp_r2_${insightId}`,
          windowStartAt: staleAt,
          windowEndAt: new Date(),
          title: 'A店盲区',
          hitCount: 2,
          maskedSampleQuotes: ['A店原声'],
          suggestedTarget: 'KB_QA',
          suggestedTitle: 'A店问答',
          suggestedContent: 'A店答复',
        },
      ]);
    });
    const storeAInsights = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      wecomNurtureSyncRepository.listFeedbackInsights(tx, tenantA, { limit: 20 }),
    );
    const targetInsight = storeAInsights.find((i) => i.title === 'A店盲区')!;

    // 静安店长越权操作 A 店单条写操作、起草与洞察读写全部 403（P1-R2-01 + P1-R3-01）
    await expect(
      wakeupSvc.draftCampaign(mgrA2Ctx, { storeId: storeA, idempotencyKey: `x-draft-w-${Date.now()}` }),
    ).rejects.toMatchObject({ httpStatus: 403 });
    await expect(
      momentsSvc.draftMoments(mgrA2Ctx, { storeId: storeA, mode: 'SINGLE', idempotencyKey: `x-draft-m-${Date.now()}` }),
    ).rejects.toMatchObject({ httpStatus: 403 });
    await expect(wakeupSvc.updateCampaignDraft(mgrA2Ctx, campId, { groups: [] })).rejects.toMatchObject({ httpStatus: 403 });
    await expect(
      wakeupSvc.decideCampaign(mgrA2Ctx, campId, { decision: 'REJECTED', idempotencyKey: `x-${Date.now()}` }),
    ).rejects.toMatchObject({ httpStatus: 403 });
    await expect(wakeupSvc.nudgeUnconfirmedStaff(mgrA2Ctx, campId)).rejects.toMatchObject({ httpStatus: 403 });
    await expect(momentsSvc.updateMomentsTask(mgrA2Ctx, momentsId, { contentText: '篡改' })).rejects.toMatchObject({ httpStatus: 403 });
    await expect(
      momentsSvc.decideMomentsTask(mgrA2Ctx, momentsId, { decision: 'REJECTED', idempotencyKey: `x2-${Date.now()}` }),
    ).rejects.toMatchObject({ httpStatus: 403 });
    await expect(momentsSvc.nudgeUnpublishedStaff(mgrA2Ctx, momentsId)).rejects.toMatchObject({ httpStatus: 403 });
    await expect(feedbackSvc.getInsightById(mgrA2Ctx, targetInsight.id)).rejects.toMatchObject({ httpStatus: 403 });
    await expect(feedbackSvc.ignoreInsight(mgrA2Ctx, targetInsight.id)).rejects.toMatchObject({ httpStatus: 403 });
    await expect(
      feedbackSvc.applyInsightFeedback(mgrA2Ctx, targetInsight.id, {
        target: 'KB_QA',
        storeId: storeA,
        title: 't',
        content: 'c',
        idempotencyKey: `x3-${Date.now()}`,
      }),
    ).rejects.toMatchObject({ httpStatus: 403 });

    // 2) 滞留恢复 TOCTOU 防护：已终态 DISPATCHED / SENT 调用 recoverStuck* 返回 WAITING 且不改状态不建 952 工单
    const wakeupToctou = await wakeupSvc.recoverStuckDispatch(ctxA, {
      id: dispatchId,
      campaignId: campId,
      claimId: 'claim_toctou_done',
      updatedAt: staleAt,
    });
    expect(wakeupToctou).toBe('WAITING');
    const dispatchAfter = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      wecomNurtureWriteRepository.findDispatchById(tx, tenantA, dispatchId),
    );
    expect(dispatchAfter?.dispatchStatus).toBe('DISPATCHED');

    await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      wecomNurtureWriteRepository.updateMomentsTaskFields(tx, tenantA, momentsId, { status: 'SENT', updatedAt: staleAt }),
    );
    const momentsToctou = await momentsSvc.recoverStuckMomentsTask(ctxA, {
      id: momentsId,
      claimId: 'claim_mom_toctou',
      updatedAt: staleAt,
    });
    expect(momentsToctou).toBe('WAITING');
    const momentsAfter = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      wecomNurtureRepository.findMomentsTaskById(tx, tenantA, momentsId),
    );
    expect(momentsAfter?.status).toBe('SENT');

    // 3) wmom_* 952 isAnomalyStillPresent 关单闭环（Gap #10 残余）
    await withTenantTransaction(dbHandle.db, tenantA, async (tx) => {
      await wecomNurtureWriteRepository.updateMomentsTaskFields(tx, tenantA, momentsId, { status: 'UNKNOWN' });
      await openWecomUnknownRecoveryCaseInTx(tx, tenantA, 'WECOM_MOMENTS_DISPATCH_UNKNOWN', momentsId);
    });
    const stillBad = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      recoveryAuditRepository.isAnomalyStillPresent(tx, tenantA, 'WECOM_MOMENTS_DISPATCH_UNKNOWN', momentsId),
    );
    expect(stillBad).toBe(true);
    await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      wecomNurtureWriteRepository.updateMomentsTaskFields(tx, tenantA, momentsId, { status: 'SENT' }),
    );
    const nowClosed = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      recoveryAuditRepository.isAnomalyStillPresent(tx, tenantA, 'WECOM_MOMENTS_DISPATCH_UNKNOWN', momentsId),
    );
    expect(nowClosed).toBe(false);
  });

  it('TC-15：L4 剩余缺口闭环 — 双入口审批过期 409 与并发、WELCOME/INGEST 乱序行锁、真实 932 复核、单店 946 与冻结账户', async () => {
    // 1) 真实 932 resolveAssetsForWecomDispatch（Gap #6）：ACTIVE+PASS 放行，BLOCK 拦截
    const assetService = createAssetDistribution({
      db: dbHandle.db,
      version: async () => 'v1',
    });
    const passFileId = IdFactory.file();
    const blockFileId = IdFactory.file();
    const passAssetId = IdFactory.asset();
    const blockAssetId = IdFactory.asset();
    const fileExpiresAt = new Date(Date.now() + 3600_000);
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(storageFiles).values([
        {
          id: passFileId,
          tenantId: tenantA,
          bizDomain: 'assets',
          bizScene: 'wecom_nurture',
          providerCode: 'TENCENT_COS',
          bucketName: 'test-bucket',
          objectKey: `assets/${passFileId}/pass.jpg`,
          originalFileName: 'pass.jpg',
          declaredMimeType: 'image/jpeg',
          declaredSizeBytes: 1024,
          status: 'CONFIRMED',
          idempotencyKey: `it-f-${passFileId}`,
          uploadedBy: ownerA,
          expiresAt: fileExpiresAt,
          confirmedAt: new Date(),
        },
        {
          id: blockFileId,
          tenantId: tenantA,
          bizDomain: 'assets',
          bizScene: 'wecom_nurture',
          providerCode: 'TENCENT_COS',
          bucketName: 'test-bucket',
          objectKey: `assets/${blockFileId}/block.jpg`,
          originalFileName: 'block.jpg',
          declaredMimeType: 'image/jpeg',
          declaredSizeBytes: 1024,
          status: 'CONFIRMED',
          idempotencyKey: `it-f-${blockFileId}`,
          uploadedBy: ownerA,
          expiresAt: fileExpiresAt,
          confirmedAt: new Date(),
        },
      ] as Array<typeof storageFiles.$inferInsert>);
      await tx.insert(mediaAssets).values([
        {
          id: passAssetId,
          tenantId: tenantA,
          fileId: passFileId,
          source: 'WEB_UPLOAD',
          uploadedBy: ownerA,
          scope: 'STORE_ONLY',
          storeId: storeA,
          status: 'ACTIVE',
          sizeBytes: 1024,
          fingerprint: `fp-${passAssetId}`,
          mediaType: 'IMAGE',
          mimeType: 'image/jpeg',
          hasAudio: false,
          title: '合规实拍图',
          description: '门店实拍',
          tags: [],
          semanticTags: [],
          shotRole: 'GENERAL',
          analysis: 'READY',
          mediaComplete: true,
          visualLight: 'PASS',
          textLight: 'PASS',
          light: 'PASS',
          usageCount: 0,
          leads: 0,
          impressions: 0,
          revision: 1,
        },
        {
          id: blockAssetId,
          tenantId: tenantA,
          fileId: blockFileId,
          source: 'WEB_UPLOAD',
          uploadedBy: ownerA,
          scope: 'STORE_ONLY',
          storeId: storeA,
          status: 'ACTIVE',
          sizeBytes: 1024,
          fingerprint: `fp-${blockAssetId}`,
          mediaType: 'IMAGE',
          mimeType: 'image/jpeg',
          hasAudio: false,
          title: '违规拦截图',
          description: '违规图',
          tags: [],
          semanticTags: [],
          shotRole: 'GENERAL',
          analysis: 'READY',
          mediaComplete: true,
          visualLight: 'BLOCK',
          textLight: 'PASS',
          light: 'BLOCK',
          usageCount: 0,
          leads: 0,
          impressions: 0,
          revision: 1,
        },
      ] as Array<typeof mediaAssets.$inferInsert>);
    });
    const resolvedPass = await assetService.resolveAssetsForWecomDispatch(ctxA, tenantA, storeA, [passAssetId]);
    expect(resolvedPass).toHaveLength(1);
    expect(resolvedPass[0]?.storageKey).toBe(`assets/${passFileId}/pass.jpg`);
    await expect(
      assetService.resolveAssetsForWecomDispatch(ctxA, tenantA, storeA, [blockAssetId]),
    ).rejects.toMatchObject({ code: 'COMPLIANCE_BLOCKED' });

    // 2) 双入口审批过期 409 与并发竞争（Gap #8）
    const expiredApprovalId = IdFactory.hitlApproval();
    const expiredCampId = IdFactory.wecomWakeupCampaign();
    await withTenantTransaction(dbHandle.db, tenantA, async (tx) => {
      await wecomNurtureWriteRepository.insertCampaign(tx, tenantA, {
        id: expiredCampId,
        tenantId: tenantA,
        storeId: storeA,
        connectionId: connIdA,
        title: '过期审批方案',
        triggerSource: 'MANUAL',
        status: 'PENDING_APPROVAL',
        approvalId: expiredApprovalId,
        eligibleCount: 1,
        skippedSummaryJson: {},
        groupsJson: [{ groupKey: 'g1', label: 'A组', reasonBasis: 'r', text: 't', assetIds: [], customerCount: 1, enabled: true }],
        createdByUserId: ownerA,
        idempotencyKey: `it-exp-${expiredCampId}`,
      });
    });
    const expiredHitlPort = {
      async syncScrmDecisionInTx() {
        return { outcome: 'CONFLICT_TERMINAL' as const, latestStatus: 'EXPIRED' as const };
      },
      async publishAfterCommit() {
        // no-op
      },
    };
    const wakeupWithHitl = createWecomWakeupService({
      db: dbHandle.db,
      redis: redisHandle.client,
      lock: createRedisLock(redisHandle.client),
      gateway: mockGw.gateway,
      keyRing,
      creditQuery: creditQueryPort,
      meteringService,
      modelPort: fakeModelPort,
      complianceGuard: passCompliance,
      leadNurtureQuery: createLeadNurtureQueryPort(dbHandle.db),
      hitlSyncPort: expiredHitlPort,
      logger,
    });
    await expect(
      wakeupWithHitl.decideCampaign(ctxA, expiredCampId, { decision: 'APPROVED', idempotencyKey: `exp-dec-${Date.now()}` }),
    ).rejects.toMatchObject({ httpStatus: 409 });
    const expiredCampAfter = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      wecomNurtureRepository.findCampaignById(tx, tenantA, expiredCampId),
    );
    expect(expiredCampAfter?.status).toBe('CANCELLED');

    // 并发双入口驳回竞争：仅一次执行状态流转，二次幂等返回 CANCELLED 无报错
    const raceCampId = IdFactory.wecomWakeupCampaign();
    await withTenantTransaction(dbHandle.db, tenantA, async (tx) => {
      await wecomNurtureWriteRepository.insertCampaign(tx, tenantA, {
        id: raceCampId,
        tenantId: tenantA,
        storeId: storeA,
        connectionId: connIdA,
        title: '并发审批方案',
        triggerSource: 'MANUAL',
        status: 'PENDING_APPROVAL',
        eligibleCount: 1,
        skippedSummaryJson: {},
        groupsJson: [{ groupKey: 'g1', label: 'A组', reasonBasis: 'r', text: 't', assetIds: [], customerCount: 1, enabled: true }],
        createdByUserId: ownerA,
        idempotencyKey: `it-race-${raceCampId}`,
      });
    });
    const raceResults = await Promise.all([
      wakeupWithHitl.decideCampaign(ctxA, raceCampId, { decision: 'REJECTED', idempotencyKey: `race-1-${Date.now()}` }),
      wakeupWithHitl.decideCampaign(ctxA, raceCampId, { decision: 'REJECTED', idempotencyKey: `race-2-${Date.now()}` }),
    ]);
    expect(raceResults[0].status).toBe('CANCELLED');
    expect(raceResults[1].status).toBe('CANCELLED');

    // 3) WELCOME / INGEST 并发乱序行锁串行化（Gap #9）：重建有效连接后并发执行 WELCOME 与 INGEST
    const connSvcA = createWecomConnectionService({
      db: dbHandle.db,
      gateway: mockGw.gateway,
      keyRing,
      logger,
      getTenantPlanCode: async () => 'PRO',
    });
    const reSavedA = await connSvcA.saveConnection(ctxA, {
      connectMode: 'SELF_BUILT',
      corpId: `ww_nurture_welcome_${Date.now()}`,
      corpName: '欢迎语并发测试企业',
      agentId: 1000309,
      corpSecret: 'secret_welcome',
      callbackToken: 'cb_token_w',
      encodingAesKey: 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG',
    });
    const leadIngest = createLeadIngestService({
      db: dbHandle.db,
      redis: redisHandle.client,
      handoffBus: { dispatchAutoHandoff: vi.fn() } as never,
    });
    const identitySvc = createWecomIdentityService({
      db: dbHandle.db,
      leadIngestPort: leadIngest,
    });
    const welcomeSvc = createWecomWelcomeService({
      db: dbHandle.db,
      redis: redisHandle.client,
      gateway: mockGw.gateway,
      connectionService: connSvcA,
      identityService: identitySvc,
      keyRing,
      logger,
    });
    const dynText = '您好，针对您刚咨询的周末到店体验，已为您预留专属名额！';
    await redisHandle.client.set(
      RedisKeys.wecomWelcomeMemory(tenantA, 'u_welcome_race_1'),
      JSON.stringify({
        text: dynText,
        compliancePassed: true,
        sessionId: IdFactory.wecomSession(),
        createdAtIso: new Date().toISOString(),
      }),
      'EX',
      3600,
    );
    const detailSpy = vi.spyOn(mockGw.gateway, 'getExternalContactDetail').mockResolvedValue({
      externalUserId: 'ext_welcome_race_1',
      unionid: 'u_welcome_race_1',
      nickname: '并发好友',
      avatarUrl: null,
      followWecomUserId: 'staff_01',
      corpTagIds: [],
    } as never);
    const evtSec = Math.floor(Date.now() / 1000);
    const accepted = await welcomeSvc.acceptAddExternalContactCallback(ctxA, {
      connectionId: reSavedA.connection.id,
      contactExternalUserId: 'ext_welcome_race_1',
      followWecomUserId: 'staff_01',
      welcomeCode: 'wcode_race_1',
      eventCreateTimeSec: evtSec,
    });
    await Promise.all([
      welcomeSvc.executeWelcomeJob(ctxA, accepted.welcomeJobId!),
      welcomeSvc.executeIngestJob(ctxA, accepted.ingestJobId),
    ]);
    detailSpy.mockRestore();
    const baseKey = `ext_welcome_race_1:staff_01:${evtSec}`;
    const receiptRow = await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      const res = await tx.execute(
        `SELECT content_text FROM wecom_messages WHERE tenant_id = '${tenantA}' AND wecom_msg_id = 'welcome_receipt:${baseKey}'`,
      );
      return ((res as unknown as { rows?: Array<{ content_text: string }> }).rows ?? [])[0];
    });
    expect(receiptRow?.content_text).toBe(dynText);

    // 4) 单店 store_manager 创建 STORE 级 946 巡检 + 冻结账户触发 skippedCredit（Gap #10 残余）
    const singleMgrB: UserId = IdFactory.user();
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(users).values({
        id: singleMgrB,
        tenantId: tenantB,
        storeId: storeB,
        displayName: 'B单店店长',
        mobile: `139${String(Date.now()).slice(-8)}`,
        passwordHash: 'it_hash_placeholder',
        role: 'store_manager',
        status: 'ACTIVE',
      });
    });
    const singleMgrBCtx: TenantContext = {
      tenantId: tenantB,
      storeId: storeB,
      userId: singleMgrB,
      role: 'store_manager',
      traceId: IdFactory.trace(),
    };
    const routineSvc = createProactiveRoutineService({ db: dbHandle.db });
    const createdRoutine = await routineSvc.createRoutine(singleMgrBCtx, {
      routineType: 'WECOM_WAKEUP_SCAN',
      name: '单店店长沉默巡检',
      scope: 'STORE',
      storeId: storeB,
      recipientPolicy: 'SCOPE_MANAGERS',
      scheduleConfig: { cadence: 'DAILY', timeHm: '10:00' },
    });
    expect(createdRoutine.routine.scope).toBe('STORE');
    expect(createdRoutine.routine.storeId).toBe(storeB);

    // 为 tenantB 发放 100 积分后再冻结账户，明确验证 FROZEN 态（非零余额）触发 skippedCredit: true
    await creditService.grantCredits(ctxB, {
      points: 100,
      bucketCategory: 'SUBSCRIPTION',
      priority: 1,
      unitValueMicros: 10_000,
      sourceDomain: 'SUBSCRIPTION',
      sourceType: 'TEST_GRANT',
      sourceRefId: `it-frozen-${tenantB}`,
      idempotencyKey: `nurture-it:frozen-grant:${tenantB}`,
    });
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.execute(`UPDATE credit_accounts SET status = 'FROZEN' WHERE tenant_id = '${tenantB}'`);
    });
    const feedbackSvcB = createWecomFeedbackService({
      db: dbHandle.db,
      redis: redisHandle.client,
      creditQuery: creditQueryPort,
      meteringService,
      modelPort: fakeModelPort,
      complianceGuard: passCompliance,
      leadNurtureQuery: createLeadNurtureQueryPort(dbHandle.db),
      logger,
    });
    const frozenTrigger = createWecomNurtureRoutineTrigger({
      wakeupService: wakeupWithHitl,
      momentsService: createWecomMomentsService({
        db: dbHandle.db,
        redis: redisHandle.client,
        lock: createRedisLock(redisHandle.client),
        gateway: mockGw.gateway,
        keyRing,
        creditQuery: creditQueryPort,
        meteringService,
        modelPort: fakeModelPort,
        complianceGuard: passCompliance,
        logger,
      }),
      feedbackService: feedbackSvcB,
      groupHealthService: createWecomGroupHealthService({
        db: dbHandle.db,
        redis: redisHandle.client,
        gateway: mockGw.gateway,
        connectionService: connSvcA,
        logger,
      }),
    });
    await redisHandle.client.del(RedisKeys.wecomFeedbackRefreshCooldown(tenantB));
    const frozenRes = await frozenTrigger({
      ctx: singleMgrBCtx,
      routine: { id: createdRoutine.routine.id, routineType: 'WECOM_FEEDBACK_CLUSTER', storeId: storeB },
      windowKey: `frozen_${Date.now()}`,
    });
    expect(frozenRes.skippedCredit).toBe(true);
  });
});
