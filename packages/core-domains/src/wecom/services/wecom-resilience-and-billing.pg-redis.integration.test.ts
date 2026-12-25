import { writeFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRedisCreditGateAdapter } from '@lingshu/billing';
import {
  createDbPool,
  leadRepository,
  stores,
  tenants,
  users,
  wecomActionJobRepository,
  wecomChannelEntryRepository,
  wecomIdentityRepository,
  wecomSessionRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  RedisKeys,
  type JobQueuePort,
  type LeadId,
  type PlanCode,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
  type WecomActionJobId,
  type WecomSessionId,
} from '@lingshu/shared';
import { resolveCredentialKeyRing } from '@lingshu/shared/credential-cipher';
import { assertTestPing, requireTestEnv } from '@lingshu/shared/test-env';
import { createAssetDistribution } from '../../assets/distribution.js';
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
import { createLeadAttributionRuleSyncService } from '../../lead/lead-attribution-rule-sync.service.js';
import { createLeadEnrichmentService } from '../../lead/lead-enrichment.service.js';
import type { LeadIngestPort } from '../../lead/ports.js';
import { createWecomMockGateway } from '../adapters/wecom-mock.gateway.js';
import type { WecomModelPort } from '../ports.js';
import { createWecomChannelEntryService } from './wecom-channel-entry.service.js';
import { createWecomConnectionService } from './wecom-connection.service.js';
import { createWecomHandoffMuteService } from './wecom-handoff-mute.service.js';
import { createWecomIdentityService } from './wecom-identity.service.js';
import { createWecomKfSyncService } from './wecom-kf-sync.service.js';
import { createWecomRulesService } from './wecom-rules.service.js';
import { createWecomSessionHostService } from './wecom-session-host.service.js';
import { createWecomTagEnrichService } from './wecom-tag-enrich.service.js';

describe('Feature 930 Section 6: overdraft multimodal, mute race, 932 system search, enrich/tag, window recovery & unionid merge (PG+Redis)', () => {
  const logger = createLogger('wecom-sec6-it', 'silent');
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const tenantId: TenantId = IdFactory.tenant();
  const storeId: StoreId = IdFactory.store();
  const ownerId: UserId = IdFactory.user();
  let ctx: TenantContext;
  const keyRing = resolveCredentialKeyRing({});

  beforeAll(async () => {
    const env = requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: env.databaseUrl ?? env.rlsDatabaseUrl!, logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: env.redisUrl!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');

    ctx = { tenantId, storeId, userId: ownerId, role: 'tenant_owner', traceId: IdFactory.trace() };
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(tenants).values({ id: tenantId, name: '930 韧性与计费回归企业', industry: 'OTHER', status: 'ACTIVE' });
      await tx.insert(stores).values({ id: storeId, tenantId, name: '静安旗舰店', status: 'ACTIVE' });
      await tx.insert(users).values({
        id: ownerId,
        tenantId,
        mobile: `136${String(Date.now()).slice(-8)}`,
        displayName: '企业老板',
        passwordHash: 'it_hash',
        role: 'tenant_owner',
        status: 'ACTIVE',
      });
    });
  });

  afterAll(async () => {
    if (redisHandle) {
      const keys = await redisHandle.client.keys(`ls:${tenantId}:*`);
      if (keys.length > 0) await redisHandle.client.del(...keys);
      await redisHandle.client.del(RedisKeys.creditAvail(tenantId)).catch(() => undefined);
      await redisHandle.close();
    }
    if (dbHandle) {
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        for (const tbl of [
          'proactive_broadcast_items',
          'wecom_action_jobs',
          'wecom_messages',
          'wecom_sessions',
          'wecom_contact_identities',
          'wecom_channel_entries',
          'wecom_tag_mappings',
          'wecom_corp_tags',
          'wecom_members',
          'wecom_kf_accounts',
          'wecom_connections',
          'lead_activities',
          'lead_touchpoints',
          'lead_attribution_rules',
          'leads',
          'credit_ledger_allocations',
          'credit_ledger',
          'credit_holds',
          'credit_buckets',
          'credit_accounts',
          'users',
          'stores',
        ]) {
          await tx.execute(`DELETE FROM ${tbl} WHERE tenant_id = '${tenantId}'`);
        }
        await tx.execute(`DELETE FROM tenants WHERE id = '${tenantId}'`);
      });
      await dbHandle.close();
    }
  });

  it('covers Gap #1 (overdraft -10 multimodal), Gap #2 (mute race & 15m reminder), Gap #3 (932 searchAssetsForSystem), Gap #4 (enrich+tag E2E & Rule 09), Gap #5 (5-msg window recovery, LITE downgrade & unionid merge)', async () => {
    const lock = createRedisLock(redisHandle.client, logger);
    const mockGw = createWecomMockGateway();
    const enqueued: Array<{ queue: string; name: string; payload: unknown; idempotencyKey: string }> = [];
    const jobQueue: JobQueuePort = {
      async enqueue(queueName, jobName, envelope) {
        enqueued.push({
          queue: queueName,
          name: jobName,
          payload: envelope.payload,
          idempotencyKey: envelope.idempotencyKey,
        });
        return { jobId: IdFactory.trace(), queueName, deduplicated: false };
      },
      async upsertScheduler() {},
    };

    // 真实 CreditService + MeteringService
    const creditStore = createPgCreditStore(dbHandle.db);
    const creditGate = createRedisCreditGateAdapter(redisHandle.client);
    const creditService = createCreditService({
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
    const creditQueryPort = createCreditQueryPort(creditStore);
    const pricingStore = createPgCatalogPricingStore(dbHandle.db);
    const pricingCache = createRedisCatalogPricingCache(redisHandle.client, logger);
    const rawPricingService = createPricingService({ store: pricingStore, cache: pricingCache, logger });
    const pricingService: typeof rawPricingService = {
      ...rawPricingService,
      async getActiveMeterByKey(meterKey: string) {
        try {
          return await rawPricingService.getActiveMeterByKey(meterKey);
        } catch {
          const now = new Date();
          return {
            meterKey,
            displayName: meterKey,
            mode: 'FLAT_UNIT',
            status: 'ACTIVE',
            version: 1,
            costConfig: {
              mode: 'FLAT_UNIT',
              unitName: '轮',
              unitStep: 1,
              roundingMode: 'CEIL',
              unitCostMicros: 20_000,
            },
            chargeConfig: {
              strategy: 'FIXED_POINTS',
              pointsPerUnit: 2,
            },
            offPeakConfig: null,
            freeOnFailure: true,
            planDiscountBps: {},
            createdAt: now,
            updatedAt: now,
          } as unknown as Awaited<ReturnType<typeof rawPricingService.getActiveMeterByKey>>;
        }
      },
    };
    const tenantAccessGuard = createPgTenantAccessGuard(dbHandle.db);
    const meteringService = createMeteringService({
      pricingService,
      creditService,
      creditQueryPort,
      tenantAccessGuard,
      logger,
    });

    // 通过真实 CreditService 消费到透支 -10（Gap #1）
    const hInit = await creditService.holdCredits(ctx, {
      estimatedPoints: 10,
      meterKey: 'wecom.kf_reply',
      idempotencyKey: `sec6:init-overdraft-10:${tenantId}`,
      allowOverdraft: true,
      overdraftLimitPoints: 50,
    });
    await creditService.commitHold(ctx, {
      holdId: hInit.holdId,
      actualPoints: 10,
      costCnyMicros: 100_000,
      capOverdraftAtLimit: true,
    });

    let currentPlan: PlanCode = 'PRO';
    const connSvc = createWecomConnectionService({
      db: dbHandle.db,
      gateway: mockGw.gateway,
      keyRing,
      logger,
      getTenantPlanCode: async () => currentPlan,
    });
    const saved = await connSvc.saveConnection(ctx, {
      connectMode: 'SELF_BUILT',
      corpId: `ww_sec6_${Date.now()}`,
      corpName: '韧性回归企业',
      agentId: 1000201,
      corpSecret: 'secret_sec6_12345678',
      callbackToken: 'tok_sec6_1234',
      encodingAesKey: 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG',
    });

    // 创建真实 944 线索供 ENRICH 回写
    const realLeadId: LeadId = IdFactory.lead();
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      leadRepository.create(tx, tenantId, {
        id: realLeadId,
        storeId,
        customerName: '测试客户王女士',
        firstTouchChannel: 'WECOM_PRIVATE',
        firstTouchAttributionMode: 'STRONG',
        lastTouchChannel: 'WECOM_PRIVATE',
        lastTouchAttributionMode: 'STRONG',
        intentLevel: 'C',
      }),
    );

    const fakeLeadPort: LeadIngestPort = {
      ingestLead: vi.fn().mockResolvedValue({
        leadId: realLeadId,
        isMerged: false,
        isIdempotentReplay: false,
        matchedRuleId: null,
        handoffState: 'NONE',
        handoffId: null,
      }),
      importLeadsCsv: vi.fn(),
      registerSourceChannel: vi.fn(),
    };
    const identitySvc = createWecomIdentityService({
      db: dbHandle.db,
      leadIngestPort: fakeLeadPort,
      jobQueue,
    });
    const handoffSvc = createWecomHandoffMuteService({
      db: dbHandle.db,
      lock,
      gateway: mockGw.gateway,
      connectionService: connSvc,
      jobQueue,
      logger,
    });
    const syncSvc = createWecomKfSyncService({
      db: dbHandle.db,
      redis: redisHandle.client,
      lock,
      gateway: mockGw.gateway,
      connectionService: connSvc,
      identityService: identitySvc,
      jobQueue,
      logger,
    });

    // Gap #3：932 searchAssetsForSystem 真机 PG 回归（验证 P0-3 limit 修复不抛 ZodError）
    const assetDist = createAssetDistribution({ db: dbHandle.db, version: async () => 'v1' });
    const systemAssets = await assetDist.searchAssetsForSystem(tenantId, storeId, '门店实拍', 2);
    expect(Array.isArray(systemAssets)).toBe(true);

    let failEnrichModel = false;
    const modelPort: WecomModelPort = {
      async transcribeSpeech() {
        return {
          text: '我想预约周末护理',
          usage: { invocationId: IdFactory.trace(), modelKey: 'speech.asr', capabilityFamily: 'speech.asr', points: 1, costCnyMicros: 5000 },
        };
      },
      async describeImage() {
        return {
          text: '门店护理项目海报图片',
          usage: { invocationId: IdFactory.trace(), modelKey: 'chat.general', capabilityFamily: 'LLM', points: 1, costCnyMicros: 5000 },
        };
      },
      async generateKfReply() {
        return {
          replyText: '您好，周末护理目前有空位，欢迎预约体验。',
          needsHandoff: false,
          usage: { invocationId: IdFactory.trace(), modelKey: 'chat.default', capabilityFamily: 'LLM', points: 2, costCnyMicros: 10000 },
        };
      },
      async extractLeadEnrichment(_ctx, input) {
        if (failEnrichModel) throw new Error('upstream_timeout_unknown');
        return {
          intentLevel: 'A',
          intentTag: '周末护理预约',
          summaryNote: '客户发图并语音询问周末护理空位',
          matchedTagIds: input.candidateTags.slice(0, 1).map((t) => t.tagId),
          usage: { invocationId: IdFactory.trace(), modelKey: 'chat.default', capabilityFamily: 'LLM', points: 1, costCnyMicros: 5000 },
        };
      },
    };

    const hostSvc = createWecomSessionHostService({
      db: dbHandle.db,
      redis: redisHandle.client,
      lock,
      gateway: mockGw.gateway,
      connectionService: connSvc,
      handoffMuteService: handoffSvc,
      meteringService,
      complianceGuard: {
        async checkFields() {
          return { decision: 'PASS', warnCount: 0, blockCount: 0, fields: [{ decision: 'PASS' }] };
        },
        async rewriteFields() {
          return { decision: 'PASS', rewrittenText: '' };
        },
      },
      modelPort,
      jobQueue,
      getTenantPlanCode: async () => currentPlan,
      transcoderDeps: {
        execFileFn: async (_file, args) => {
          const outPath = args[args.length - 1]!;
          await writeFile(outPath, Buffer.from('RIFF_FAKE_WAV'));
        },
      },
      logger,
    });

    // Gap #1：透支 -10 态发图片 + .amr 语音 -> 真实 MeteringService 父 Hold + AGGREGATE_TO_PARENT 正常回复不误转人工
    mockGw.syncQueue.push(
      {
        msgId: 'sec6_img_1',
        openKfId: 'wk_mock_default',
        externalUserId: 'wm_sec6_cust1',
        sendTime: Math.floor(Date.now() / 1000),
        origin: 3,
        msgType: 'image',
        mediaId: 'med_img_1',
      },
      {
        msgId: 'sec6_voice_1',
        openKfId: 'wk_mock_default',
        externalUserId: 'wm_sec6_cust1',
        sendTime: Math.floor(Date.now() / 1000) + 1,
        origin: 3,
        msgType: 'voice',
        mediaId: 'med_voice_1',
      },
    );
    await syncSvc.syncWecomKfMessages(ctx, { openKfId: 'wk_mock_default', token: 'tok_sec6_1' });
    const debounce1 = enqueued.find((j) => j.name === 'wecom.kf_debounce_reply')!;
    const { sessionId, expectedSeq } = debounce1.payload as { sessionId: WecomSessionId; expectedSeq: number };

    await hostSvc.handleDebouncedKfReply(ctx, { sessionId, expectedSeq });
    expect(mockGw.sentKfMessages).toHaveLength(1);

    const accAfterOverdraft = await creditQueryPort.getAccountSummary(ctx);
    expect(accAfterOverdraft.signedNetAvailablePoints).toBeLessThan(0);
    expect(accAfterOverdraft.signedNetAvailablePoints).toBeGreaterThanOrEqual(-50);

    // Gap #4a：透支态 ENRICH 必须跳过（不占透支额）
    const tagEnrichSvc = createWecomTagEnrichService({
      db: dbHandle.db,
      lock,
      jobQueue,
      gateway: mockGw.gateway,
      connectionService: connSvc,
      leadEnrichmentPort: createLeadEnrichmentService(dbHandle.db),
      creditQueryPort,
      meteringService,
      modelPort,
      logger,
    });
    const enrichJob1 = enqueued.find((j) => j.name === 'wecom.lead_enrich_and_tag')!;
    const enrichJobId1 = (enrichJob1.payload as { actionJobId: WecomActionJobId }).actionJobId;
    await tagEnrichSvc.executeEnrichJob(ctx, enrichJobId1);
    const enrichRow1 = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomActionJobRepository.findById(tx, tenantId, enrichJobId1),
    );
    expect(enrichRow1?.status).toBe('SKIPPED');
    expect(enrichRow1?.lastErrorCode).toBe('OVERDRAFT_SKIP_ENRICH');

    // Gap #5a：5 条窗口上限 -> WINDOW_LIMITED -> 客户新发 origin=3 恢复 AI_HOSTED
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const s = await wecomSessionRepository.findById(tx, tenantId, sessionId);
      for (let i = s!.windowSentCount; i < 5; i++) {
        await wecomSessionRepository.recordAiOutboundAtomically(tx, tenantId, {
          sessionId,
          expectedMuteVersion: s!.muteVersion,
          preview: `reply_${i}`,
          now: new Date(),
        });
      }
    });
    const limitedSess = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomSessionRepository.findById(tx, tenantId, sessionId),
    );
    expect(limitedSess?.hostState).toBe('WINDOW_LIMITED');

    mockGw.syncQueue.push({
      msgId: 'sec6_reopen_1',
      openKfId: 'wk_mock_default',
      externalUserId: 'wm_sec6_cust1',
      sendTime: Math.floor(Date.now() / 1000) + 10,
      origin: 3,
      msgType: 'text',
      textContent: '好的，我再问一下地址',
    });
    const reopenRes = await syncSvc.syncWecomKfMessages(ctx, { openKfId: 'wk_mock_default', token: 'tok_sec6_2' });
    expect(reopenRes.debouncedSessions).toBe(1);
    const reopenedSess = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomSessionRepository.findById(tx, tenantId, sessionId),
    );
    expect(reopenedSess?.hostState).toBe('AI_HOSTED');
    expect(reopenedSess?.windowSentCount).toBe(0);

    // Gap #2：静音到期前 15m COPY-03 提醒防重 + 并发 origin=5 乐观锁冲突触发反向补偿
    const nowMs = Date.now();
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomSessionRepository.applyHumanMute(tx, tenantId, {
        sessionId,
        hostState: 'HUMAN_ACTIVE',
        mutedUntil: new Date(nowMs + 10 * 60_000),
        muteReason: '测试静音提醒',
        assignedServicerWecomUserId: 'emp_zhang',
        officialServiceState: 3,
        officialSyncPending: false,
      }),
    );
    await handoffSvc.sweepMuteExpiryBatch(new Date(nowMs));
    await handoffSvc.sweepMuteExpiryBatch(new Date(nowMs + 1000));
    const remindMsgs = mockGw.sentAppMessages.filter((m) => m.content.includes('15 分钟后结束并自动交回 AI 托管'));
    expect(remindMsgs).toHaveLength(1);

    // 模拟静音到期扫描时，transKfServiceState 期间并发收到 origin=5 递增 muteVersion -> 触发反向补偿
    const origTrans = mockGw.gateway.transKfServiceState.bind(mockGw.gateway);
    let injectedRace = false;
    const spiedTrans = vi.spyOn(mockGw.gateway, 'transKfServiceState').mockImplementation(async (...args) => {
      const res = await origTrans(...args);
      if (!injectedRace && args[3].targetState === 1) {
        injectedRace = true;
        await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
          wecomSessionRepository.applyHumanMute(tx, tenantId, {
            sessionId,
            hostState: 'HUMAN_ACTIVE',
            mutedUntil: new Date(nowMs + 2 * 60 * 60_000),
            muteReason: '并发 origin=5',
            assignedServicerWecomUserId: 'emp_zhang',
            officialServiceState: 3,
          }),
        );
      }
      return res;
    });
    await handoffSvc.sweepMuteExpiryBatch(new Date(nowMs + 20 * 60_000));
    spiedTrans.mockRestore();

    const racedSess = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomSessionRepository.findById(tx, tenantId, sessionId),
    );
    expect(racedSess?.officialSyncPending).toBe(true);
    expect(enqueued.some((j) => j.name === 'wecom.service_state_retry')).toBe(true);

    // Gap #4b：充正余额 -> 授权标签组 -> 正余额 ENRICH 回写 944 + 登记并入队 TAG -> 补齐好友身份唤醒并执行 mark_tag + 未知异常标 UNKNOWN 不盲释 Hold
    await creditService.grantCredits(ctx, {
      bucketCategory: 'TOPUP',
      priority: 2,
      points: 200,
      unitValueMicros: 10_000,
      sourceDomain: 'order',
      sourceType: 'TOPUP_ORDER',
      sourceRefId: 'sec6_topup',
      idempotencyKey: `sec6:topup-200:${tenantId}`,
    });

    const rulesSvc = createWecomRulesService({
      db: dbHandle.db,
      lock,
      getTenantPlanCode: async () => currentPlan,
    });
    const tagList = await rulesSvc.listTagsAndRules(ctx, { full: true });
    const firstGroupId = tagList!.tags[0]!.wecomGroupId;
    await rulesSvc.updateTagPolicy(ctx, {
      expectedVersion: tagList!.configVersion,
      idempotencyKey: `pol_${Date.now()}`,
      groupIds: [firstGroupId],
      exclusiveGroupId: null,
    });

    // 新建一条正余额 ENRICH 任务执行
    const { row: enrichJob2 } = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomActionJobRepository.createOrGet(tx, tenantId, {
        connectionId: saved.connection.id,
        storeId,
        subjectId: sessionId,
        kind: 'ENRICH',
        sourceSeq: 99,
        idempotencyKey: `enrich:${sessionId}:99`,
        status: 'READY',
        nextRunAt: new Date(),
      }),
    );
    await tagEnrichSvc.executeEnrichJob(ctx, enrichJob2.id);

    const updatedLead = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      leadRepository.findById(tx, tenantId, realLeadId),
    );
    expect(updatedLead?.intentLevel).toBe('A');

    // P0-7：先有客服身份（行 A，无 unionid），再通过加好友建行 B（无 kfExternalUserId），再补 unionid 合并两行并唤醒 WAIT_FRIEND TAG
    const idKf = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomIdentityRepository.findByKfExternalUserId(tx, tenantId, saved.connection.id, 'wm_sec6_cust1'),
    );
    expect(idKf).not.toBeNull();
    const rowB = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomIdentityRepository.upsertByUnionidOrExternalId(tx, tenantId, {
        connectionId: saved.connection.id,
        contactExternalUserId: 'wm_friend_merged_1',
        nickname: '合并测试客户',
      }),
    );
    expect(rowB.id).not.toBe(idKf!.id);

    const { identity: mergedIdentity } = await identitySvc.resolveAndIngestContact(ctx, {
      connectionId: saved.connection.id,
      storeId,
      unionid: 'union_sec6_merged_1',
      kfExternalUserId: 'wm_sec6_cust1',
      contactExternalUserId: 'wm_friend_merged_1',
      nickname: '王女士',
      idempotencyKey: `merge_idem_${Date.now()}`,
    });
    expect(mergedIdentity.unionid).toBe('union_sec6_merged_1');
    expect(mergedIdentity.contactExternalUserId).toBe('wm_friend_merged_1');

    const wokenTag = enqueued.find((j) => j.name === 'wecom.tag');
    expect(wokenTag).toBeDefined();
    await tagEnrichSvc.executeTagJob(
      ctx,
      (wokenTag!.payload as { actionJobId: WecomActionJobId }).actionJobId,
    );
    expect(mockGw.markTagCalls.length).toBeGreaterThanOrEqual(1);

    // Gap #4c：模型未知异常 -> 标 UNKNOWN 且不盲 releaseHold（规则 09）
    failEnrichModel = true;
    const { row: enrichJobUnknown } = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomActionJobRepository.createOrGet(tx, tenantId, {
        connectionId: saved.connection.id,
        storeId,
        subjectId: sessionId,
        kind: 'ENRICH',
        sourceSeq: 100,
        idempotencyKey: `enrich:${sessionId}:100`,
        status: 'READY',
        nextRunAt: new Date(),
      }),
    );
    await expect(tagEnrichSvc.executeEnrichJob(ctx, enrichJobUnknown.id)).rejects.toThrow('upstream_timeout_unknown');
    const unknownRow = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomActionJobRepository.findById(tx, tenantId, enrichJobUnknown.id),
    );
    expect(unknownRow?.status).toBe('UNKNOWN');
    failEnrichModel = false;

    // Gap #5b：PRO 建 5 个入口 -> 降级 LITE（maxChannelCodes=5）-> 旧入口仍可查归因，新建第 6 个被 403 配额拦截
    const entrySvc = createWecomChannelEntryService({
      db: dbHandle.db,
      gateway: mockGw.gateway,
      connectionService: connSvc,
      attributionRuleSync: createLeadAttributionRuleSyncService(),
      getTenantPlanCode: async () => currentPlan,
    });
    const entry1 = await entrySvc.createEntry(ctx, {
      entryType: 'CONTACT_WAY',
      name: 'PRO 活码 1',
      storeId,
      sourceChannel: 'DOUYIN',
      servicerWecomUserIds: ['emp_zhang'],
    });
    for (let i = 2; i <= 5; i++) {
      await entrySvc.createEntry(ctx, {
        entryType: 'CONTACT_WAY',
        name: `PRO 活码 ${i}`,
        storeId,
        sourceChannel: 'DOUYIN',
        servicerWecomUserIds: ['emp_zhang'],
      });
    }
    currentPlan = 'LITE';
    const foundOld = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomChannelEntryRepository.findByStateCode(tx, tenantId, saved.connection.id, entry1.stateCode!),
    );
    expect(foundOld?.id).toBe(entry1.id);
    await expect(
      entrySvc.createEntry(ctx, {
        entryType: 'CONTACT_WAY',
        name: 'LITE 超额活码 6',
        storeId,
        sourceChannel: 'XHS',
        servicerWecomUserIds: ['emp_zhang'],
      }),
    ).rejects.toThrow(/最多支持/);
  });
});
