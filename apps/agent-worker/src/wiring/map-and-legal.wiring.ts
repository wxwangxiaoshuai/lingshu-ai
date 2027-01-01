import { createPlatformConnectorInvoker } from '@lingshu/capability-hub';
import {
  createCommentMiningBusinessContextAdapter,
  createCommentMiningComplianceAdapter,
  createCommentMiningDesktopDispatcherAdapter,
  createCommentMiningService,
} from '@lingshu/core-domains/comment-mining';
import {
  createContractLedgerService,
  createContractReviewService,
  createCounterpartyRiskService,
  createLegalAuthorityService,
  createLegalFileStorageAdapter,
  createLegalLlmAdapter,
  createLegalOfficialKbFallbackAdapter,
  createLegalPlaybookService,
  createLegalTemplateDraftService,
  createMarketingAuditService,
} from '@lingshu/core-domains/legal';
import {
  createMapLeadProspectService,
  createMapPoiRadarService,
  createMapProviderFromEnv,
  createModelMapAiGeneratorAdapter,
  createRedisMapGridCacheAdapter,
  type MapDesktopPoiScanPort,
} from '@lingshu/core-domains/map-radar';
import { subscriptionRepository, withTenantTransaction } from '@lingshu/db';
import { AppError, IdFactory, RedisKeys } from '@lingshu/shared';
import type { BuildAgentWorkerAppOptions } from '../worker-app.js';
import type { WorkerBaseContext } from './infra-and-org.wiring.js';

/** 装配评论掘金、地图找客/POI 雷达（mapPackDeps）与 AI 法务官全套依赖（legalPackDeps） */
export function wireMapAndLegalDomains(
  opts: BuildAgentWorkerAppOptions,
  base: WorkerBaseContext,
  geoComplianceCheck: {
    checkFields(
      ctx: import('@lingshu/shared').TenantContext,
      fields: Record<string, string>,
    ): Promise<{ readonly passed: boolean }>;
  },
) {
  const {
    dbHandle,
    redisHandle,
    logger,
    redisLock,
    desktopSlotSelector,
    desktopHandsGateway,
    complianceGuard,
    complianceMerchantService,
    creditQueryPort,
    credentialVault,
    resilienceExecutor,
    capabilityFetch,
    fileQueryPort,
    fileStore,
    storageRegistry,
  } = base;

  const commentMiningService = createCommentMiningService({
    db: dbHandle.db,
    lock: redisLock,
    slotSelector: desktopSlotSelector,
    entitlementPort: {
      async getActivePlanCode(tenantId) {
        const sub = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
          subscriptionRepository.findByTenant(tx, tenantId),
        );
        return sub?.planCode ?? 'TRIAL';
      },
    },
    creditPort: {
      async getAvailablePoints(tenantId) {
        if (!opts.creditQueryPort) return { availablePoints: 0 };
        const summary = await opts.creditQueryPort.getAccountSummaryByTenantId(tenantId);
        return { availablePoints: summary.availablePoints };
      },
    },
    desktopDispatcher: createCommentMiningDesktopDispatcherAdapter({
      db: dbHandle.db,
      redis: redisHandle.client,
      slotSelector: desktopSlotSelector,
      handsGateway: desktopHandsGateway,
    }),
    leadIngestPort: base.leadIngestPort,
    compliancePort: createCommentMiningComplianceAdapter(complianceGuard),
    businessContextPort: createCommentMiningBusinessContextAdapter({
      db: dbHandle.db,
      publicBaseUrl: base.geoPublicBaseUrl,
    }),
  });

  // 地图找客 & 竞品雷达（mapPackDeps）
  const mapProvider = createMapProviderFromEnv(process.env);
  const gridCache = createRedisMapGridCacheAdapter(redisHandle.client);
  const mapEntitlementPort = {
    async getActivePlanCode(tenantId: import('@lingshu/shared').TenantId) {
      const sub = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        subscriptionRepository.findByTenant(tx, tenantId),
      );
      return sub?.planCode ?? 'TRIAL';
    },
  };
  const mapCreditPrecheck = {
    async assertSufficientPoints(tenantId: import('@lingshu/shared').TenantId, minPoints: number) {
      const summary = await creditQueryPort.getAccountSummaryByTenantId(tenantId);
      if (summary.status === 'FROZEN') {
        throw AppError.of({
          code: 'CREDIT_ACCOUNT_FROZEN',
          httpStatus: 403,
          message: '当前积分账户已冻结，暂不可消耗积分',
        });
      }
      if (summary.signedNetAvailablePoints < minPoints) {
        throw AppError.of({
          code: 'BILLING_INSUFFICIENT_CREDITS',
          httpStatus: 402,
          message: `可用能量点不足（需要 ${minPoints} 点，当前可用 ${summary.signedNetAvailablePoints} 点）`,
        });
      }
    },
  };
  const mapCompliancePort = {
    async checkText(ctx: import('@lingshu/shared').TenantContext, text: string) {
      const res = await geoComplianceCheck.checkFields(ctx, { content: text });
      return { passed: res.passed };
    },
  };
  const mapBusinessProfilePort = {
    async getTenantProfileSummary(tenantId: import('@lingshu/shared').TenantId) {
      const { tenantRepository, storeRepository } = await import('@lingshu/db');
      return withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        const [tenant, storeList] = await Promise.all([
          tenantRepository.findById(tx, tenantId),
          storeRepository.listByTenant(tx, tenantId),
        ]);
        const primary = storeList.find((s) => s.status === 'ACTIVE') ?? storeList[0];
        return {
          industry: tenant?.industry || '实体门店',
          defaultCity: primary?.city || '北京',
          defaultDistrict: primary?.name || '核心商圈',
          businessSummary: tenant?.name || '本店',
        };
      });
    },
    async getStoreInfo(
      tenantId: import('@lingshu/shared').TenantId,
      storeId?: import('@lingshu/shared').StoreId | null,
    ) {
      const { storeRepository } = await import('@lingshu/db');
      return withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        const found = storeId
          ? await storeRepository.findById(tx, tenantId, storeId)
          : (await storeRepository.listByTenant(tx, tenantId))[0];
        if (!found) return null;
        return {
          id: found.id as import('@lingshu/shared').StoreId,
          name: found.name,
          city: found.city,
          address: found.address,
          latitude: found.latitude ?? null,
          longitude: found.longitude ?? null,
        };
      });
    },
  };
  const mapAiGenerator = createModelMapAiGeneratorAdapter({ modelRuntime: opts.modelRuntime });
  const desktopPoiScanPort: MapDesktopPoiScanPort = {
    async dispatchReviewsScanIfEligible(ctx, input) {
      const snap = await desktopSlotSelector.listEnrichedSlots(ctx);
      const targetSlot = snap.slots.find(
        (s) =>
          (s.platform === input.args.platform || s.platform === 'douyin') &&
          s.online &&
          !s.paused &&
          s.health !== 'NEED_LOGIN',
      );
      if (!targetSlot) return { dispatched: false, reason: 'NO_ONLINE_LOGGED_IN_SLOT' };
      const cooldownRaw = await redisHandle.client.get(
        RedisKeys.desktopSlotCooldown(ctx.tenantId, targetSlot.slotId),
      );
      if (cooldownRaw) return { dispatched: false, reason: 'SLOT_IN_COOLDOWN' };
      const executionId = IdFactory.desktopExecution();
      await desktopHandsGateway.sendDispatch(ctx, {
        executionId: executionId as unknown as import('@lingshu/shared').AgentLedgerEntryId,
        turnId: IdFactory.agentTurn() as import('@lingshu/shared').AgentTurnId,
        toolName: 'poi.reviews.scan',
        timeoutMs: 90_000,
        idempotencyKey: `map_poi_scan:${ctx.tenantId}:${executionId}`,
        args: {
          ...input.args,
          platform: targetSlot.platform === 'dianping' ? 'dianping' : 'douyin',
          deviceId: targetSlot.deviceId,
          slotId: targetSlot.slotId,
          actionCode: 'poi.reviews.scan',
        },
      });
      return { dispatched: true, executionId };
    },
  };
  const prospectService = createMapLeadProspectService({
    db: dbHandle.db,
    redis: redisHandle.client,
    mapProvider,
    gridCache,
    entitlementPort: mapEntitlementPort,
    creditPrecheck: mapCreditPrecheck,
    leadDedupePort: base.leadManagementService,
    leadIngestPort: base.leadIngestPort,
    compliancePort: mapCompliancePort,
    aiGenerator: mapAiGenerator,
    businessProfilePort: mapBusinessProfilePort,
    logger,
  });
  const poiRadarService = createMapPoiRadarService({
    db: dbHandle.db,
    mapProvider,
    entitlementPort: mapEntitlementPort,
    creditPrecheck: mapCreditPrecheck,
    compliancePort: mapCompliancePort,
    aiGenerator: mapAiGenerator,
    businessProfilePort: mapBusinessProfilePort,
    desktopPoiScanPort,
    openWebSnippetPort: base.webSearchProvider
      ? {
          async searchStoreReviews(_ctx, q) {
            const res = await base.webSearchProvider!.search({
              query: `${q.city} ${q.storeName} 差评 评价 口碑`,
              limit: 4,
            });
            return res.items.map((h) => `${h.title}：${h.snippet}`);
          },
        }
      : undefined,
    logger,
  });

  // 法务合规工作台（legalPackDeps）
  const legalInvoker = createPlatformConnectorInvoker({
    db: dbHandle.db,
    redis: redisHandle.client,
    credentialVault,
    resilienceExecutor,
    meteringService: opts.meteringService,
    fetchImpl: capabilityFetch,
    logger,
  });
  const kbFallback = opts.kbSearchPort
    ? createLegalOfficialKbFallbackAdapter({
        logger,
        async search({ tenantId, query, topK }) {
          const res = await opts.kbSearchPort!.search(
            {
              tenantId,
              userId: 'usr_system_legal' as import('@lingshu/shared').UserId,
              role: 'tenant_owner',
              traceId: `agent_legal_kb_${Date.now()}` as import('@lingshu/shared').TraceId,
            },
            { query, topK, callerSource: 'agent_chat' },
          );
          return res.hits.map((h) => ({ title: h.documentTitle, content: h.content }));
        },
      })
    : undefined;
  // FR-01：显式注入 creditQuery，确保 legal-authority 最前置只读积分预检生效
  const authorityService = createLegalAuthorityService({
    invoker: legalInvoker,
    kbFallback,
    creditQuery: creditQueryPort,
  });
  const counterpartyService = createCounterpartyRiskService({
    db: dbHandle.db,
    invoker: legalInvoker,
    creditQuery: creditQueryPort,
  });
  const legalFileStorage = createLegalFileStorageAdapter({
    fileQueryPort,
    fileStore,
    storageRegistry,
    logger,
  });
  const legalLlm = opts.modelRuntime
    ? createLegalLlmAdapter({ modelRuntime: opts.modelRuntime, logger })
    : undefined;
  const playbookService = createLegalPlaybookService({ db: dbHandle.db });
  const contractReviewService = createContractReviewService({
    db: dbHandle.db,
    redis: redisHandle.client,
    authorityService,
    counterpartyService,
    creditQuery: creditQueryPort,
    playbookQuery: playbookService,
    fileStorage: legalFileStorage,
    llm: legalLlm,
  });
  const ledgerService = createContractLedgerService({
    db: dbHandle.db,
    redis: redisHandle.client,
    creditQuery: creditQueryPort,
    fileStorage: legalFileStorage,
    llm: legalLlm,
  });
  const templateDraftService = createLegalTemplateDraftService({
    db: dbHandle.db,
    redis: redisHandle.client,
    playbookQuery: playbookService,
    creditQuery: creditQueryPort,
    fileStorage: legalFileStorage,
    llm: legalLlm,
  });
  const marketingAuditService = createMarketingAuditService({
    db: dbHandle.db,
    authorityService,
    creditQuery: creditQueryPort,
    compliancePort: {
      async checkText({ ctx, text, platform }) {
        const channel =
          platform === 'XHS' || platform === 'XIAOHONGSHU'
            ? 'XIAOHONGSHU'
            : platform === 'DOUYIN'
              ? 'DOUYIN'
              : platform === 'WECHAT'
                ? 'WECHAT_MOMENTS'
                : 'GENERAL';
        const res = await complianceGuard.checkFields(ctx, { text, channel });
        return res.fields.flatMap((fr) =>
          fr.hits.map((h) => ({
            word: h.word,
            level: h.severity,
            category: h.category ?? undefined,
          })),
        );
      },
      async batchAddBlacklistWords(ctx, words) {
        let addedCount = 0;
        const skippedWords: string[] = [];
        for (const word of words) {
          try {
            await complianceMerchantService.createEntry(ctx, {
              layer: 'TENANT_BLACKLIST',
              word,
              matchMode: 'CONTAINS',
              safePhrases: [],
              severity: 'BLOCK',
              category: 'LEGAL_AUDIT',
              suggestedReplacement: '',
            });
            addedCount += 1;
          } catch {
            skippedWords.push(word);
          }
        }
        return { addedCount, skippedWords };
      },
    },
  });

  return {
    commentMiningService,
    mapPackDeps: {
      db: dbHandle.db,
      prospectService,
      poiRadarService,
      webSearchProvider: base.webSearchProvider,
    },
    legalPackDeps: {
      authorityService,
      counterpartyService,
      contractReviewService,
      marketingAuditService,
      ledgerService,
      templateDraftService,
      playbookService,
    },
  };
}
