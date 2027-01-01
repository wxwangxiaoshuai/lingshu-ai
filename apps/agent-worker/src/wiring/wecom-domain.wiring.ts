import { resolveCredentialKeyRing } from '@lingshu/capability-hub';
import { createLeadAttributionRuleSyncService, createLeadNurtureQueryPort } from '@lingshu/core-domains/lead';
import {
  createWecomChannelEntryService,
  createWecomConnectionService,
  createWecomContactSyncService,
  createWecomFeedbackService,
  createWecomGroupBroadcastService,
  createWecomGroupHealthService,
  createWecomHandoffMuteService,
  createWecomMockGateway,
  createWecomModelNurtureAdapter,
  createWecomMomentsService,
  createWecomNurtureRoutineTrigger,
  createWecomProdGateway,
  createWecomRulesService,
  createWecomWakeupService,
  resolveAssetFilenameByMime,
} from '@lingshu/core-domains/wecom';
import { subscriptionRepository, withTenantTransaction } from '@lingshu/db';
import { createBullMqQueueRegistry } from '@lingshu/redis';
import type { BuildAgentWorkerAppOptions } from '../worker-app.js';
import type { WorkerBaseContext } from './infra-and-org.wiring.js';

/** 装配企微私域域全部服务、养熟巡检触发器与 BullMQ 队列 */
export function wireWecomDomain(opts: BuildAgentWorkerAppOptions, base: WorkerBaseContext) {
  const { dbHandle, redisHandle, logger, redisLock, complianceGuard, assetDistribution, fileQueryPort, storageRegistry } =
    base;

  const wecomQueueRegistry = createBullMqQueueRegistry({
    redisUrl: opts.env.REDIS_URL,
    logger,
  });
  const wecomKeyRing = resolveCredentialKeyRing(process.env);
  const wecomGateway =
    process.env.WECOM_ADAPTER_MODE === 'prod'
      ? createWecomProdGateway({
          redis: redisHandle.client,
          lock: redisLock,
          logger,
          apiBaseUrl: process.env.WECOM_API_BASE_URL,
        })
      : createWecomMockGateway().gateway;

  const getWecomTenantPlanCode = async (tCtx: import('@lingshu/shared').TenantContext) => {
    const sub = await withTenantTransaction(dbHandle.db, tCtx.tenantId, (tx) =>
      subscriptionRepository.findByTenant(tx, tCtx.tenantId),
    );
    return (sub?.planCode ?? 'TRIAL') as import('@lingshu/shared').PlanCode;
  };

  const wecomConnectionService = createWecomConnectionService({
    db: dbHandle.db,
    gateway: wecomGateway,
    keyRing: wecomKeyRing,
    logger,
    getTenantPlanCode: getWecomTenantPlanCode,
  });

  const wecomComplianceChecker = {
    async checkWelcomeText(tCtx: import('@lingshu/shared').TenantContext, text: string) {
      const res = await complianceGuard.checkFields(tCtx, {
        fields: { welcomeText: text },
        channel: 'GENERAL',
        scene: 'public_publish',
      });
      const blocked = res.decision === 'BLOCK' || res.decision === 'WARN';
      return {
        blocked,
        reason: blocked ? '内容触发合规限制，请修改后再保存' : undefined,
      };
    },
  };

  const wecomChannelEntryService = createWecomChannelEntryService({
    db: dbHandle.db,
    gateway: wecomGateway,
    connectionService: wecomConnectionService,
    attributionRuleSync: createLeadAttributionRuleSyncService(),
    getTenantPlanCode: getWecomTenantPlanCode,
    complianceChecker: wecomComplianceChecker,
  });
  const wecomRulesService = createWecomRulesService({
    db: dbHandle.db,
    lock: redisLock,
    getTenantPlanCode: getWecomTenantPlanCode,
    complianceChecker: wecomComplianceChecker,
  });
  const wecomHandoffMuteService = createWecomHandoffMuteService({
    db: dbHandle.db,
    lock: redisLock,
    gateway: wecomGateway,
    connectionService: wecomConnectionService,
    jobQueue: wecomQueueRegistry,
    logger,
  });

  const wecomLeadNurtureQuery = createLeadNurtureQueryPort(dbHandle.db);
  const wecomContactSyncService = createWecomContactSyncService({
    db: dbHandle.db,
    lock: redisLock,
    gateway: wecomGateway,
    keyRing: wecomKeyRing,
    leadIngest: base.leadIngestPort,
    jobQueue: wecomQueueRegistry,
    logger,
  });

  const wecomAssetSearchPort: import('@lingshu/core-domains/wecom').WecomAssetSearchPort = {
    async searchStorePhotos(tCtx, input) {
      const items = await assetDistribution.searchAssetsForSystem(
        tCtx.tenantId,
        input.storeId,
        input.query,
        input.limit ?? 4,
      );
      return items.map((it) => ({
        assetId: it.assetId,
        title: it.title,
        storageKey: `${tCtx.tenantId}::${it.fileId}`,
      }));
    },
    async resolveAssetsForWecomDispatch(tCtx, tenantId, storeId, assetIds) {
      return assetDistribution.resolveAssetsForWecomDispatch(tCtx, tenantId, storeId, assetIds);
    },
    async downloadAssetBuffer(storageKey, providerCode, mimeType) {
      const sep = storageKey.indexOf('::');
      if (sep > 0) {
        const tid = storageKey.slice(0, sep) as import('@lingshu/shared').TenantId;
        const fileId = storageKey.slice(sep + 2) as import('@lingshu/shared').FileId;
        const res = await fileQueryPort.getObjectBuffer(tid, fileId);
        return { buffer: res.buffer, filename: resolveAssetFilenameByMime(fileId, mimeType) };
      }
      const storage = providerCode ? storageRegistry.get(providerCode) : storageRegistry.getDefault();
      const buffer = await storage.getObjectBuffer(storageKey);
      return { buffer, filename: resolveAssetFilenameByMime(storageKey, mimeType) };
    },
  };

  const wecomNurtureModelPort: import('@lingshu/core-domains/wecom').WecomModelPort = {
    async transcribeSpeech() {
      throw new Error('agent-worker does not run speech transcription');
    },
    async describeImage() {
      throw new Error('agent-worker does not run image description');
    },
    async generateKfReply() {
      throw new Error('agent-worker does not run kf reply');
    },
    async extractLeadEnrichment() {
      throw new Error('agent-worker does not run lead enrichment');
    },
    ...(opts.modelRuntime ? createWecomModelNurtureAdapter(opts.modelRuntime) : {}),
  };

  const wecomComplianceGuardAdapter: import('@lingshu/core-domains/wecom').WecomComplianceGuardPort = {
    async checkFields(tCtx, input) {
      const res = await complianceGuard.checkFields(tCtx, {
        fields: { text: input.text },
        channel: input.channel === 'WECHAT_PRIVATE' ? 'WECHAT_PRIVATE' : 'GENERAL',
        scene: input.scene === 'private_assist' ? 'private_assist' : 'public_publish',
        aiDisclosureIncluded: input.aiDisclosureIncluded,
      });
      return {
        decision: res.decision,
        warnCount: res.warnCount,
        blockCount: res.blockCount,
        fields: res.fields.map((f) => ({ decision: f.decision, hits: f.hits })),
        aiDisclosureCheck: res.aiDisclosureCheck,
      };
    },
    async rewriteFields(tCtx, input) {
      const res = await complianceGuard.rewriteFields(tCtx, {
        text: input.text,
        mode: input.mode,
        channel: input.channel,
      });
      return {
        decision: res.decision,
        rewrittenText: typeof res.rewrittenText === 'string' ? res.rewrittenText : null,
      };
    },
  };

  const wecomWakeupService =
    opts.creditQueryPort && opts.meteringService
      ? createWecomWakeupService({
          db: dbHandle.db,
          redis: redisHandle.client,
          lock: redisLock,
          gateway: wecomGateway,
          keyRing: wecomKeyRing,
          creditQuery: opts.creditQueryPort,
          meteringService: opts.meteringService,
          modelPort: wecomNurtureModelPort,
          complianceGuard: wecomComplianceGuardAdapter,
          leadNurtureQuery: wecomLeadNurtureQuery,
          assetSearchPort: wecomAssetSearchPort,
          logger,
        })
      : undefined;

  const wecomMomentsService =
    opts.creditQueryPort && opts.meteringService
      ? createWecomMomentsService({
          db: dbHandle.db,
          redis: redisHandle.client,
          lock: redisLock,
          gateway: wecomGateway,
          keyRing: wecomKeyRing,
          creditQuery: opts.creditQueryPort,
          meteringService: opts.meteringService,
          modelPort: wecomNurtureModelPort,
          complianceGuard: wecomComplianceGuardAdapter,
          assetSearchPort: wecomAssetSearchPort,
          logger,
        })
      : undefined;

  const wecomFeedbackService =
    opts.creditQueryPort && opts.meteringService
      ? createWecomFeedbackService({
          db: dbHandle.db,
          redis: redisHandle.client,
          creditQuery: opts.creditQueryPort,
          meteringService: opts.meteringService,
          modelPort: wecomNurtureModelPort,
          complianceGuard: wecomComplianceGuardAdapter,
          leadNurtureQuery: wecomLeadNurtureQuery,
          logger,
        })
      : undefined;

  const wecomGroupBroadcastService =
    opts.creditQueryPort && opts.meteringService
      ? createWecomGroupBroadcastService({
          db: dbHandle.db,
          redis: redisHandle.client,
          lock: redisLock,
          gateway: wecomGateway,
          connectionService: wecomConnectionService,
          creditQuery: opts.creditQueryPort,
          meteringService: opts.meteringService,
          modelPort: wecomNurtureModelPort,
          complianceGuard: wecomComplianceGuardAdapter,
          assetSearchPort: wecomAssetSearchPort,
          logger,
        })
      : undefined;

  const wecomGroupHealthService = createWecomGroupHealthService({
    db: dbHandle.db,
    redis: redisHandle.client,
    gateway: wecomGateway,
    connectionService: wecomConnectionService,
    logger,
  });

  if (wecomWakeupService && wecomMomentsService && wecomFeedbackService) {
    base.lateHooks.wecomNurtureRoutineTriggerFn = createWecomNurtureRoutineTrigger({
      wakeupService: wecomWakeupService,
      momentsService: wecomMomentsService,
      feedbackService: wecomFeedbackService,
      groupHealthService: wecomGroupHealthService,
    });
  }

  return {
    wecomQueueRegistry,
    wecomPackDeps: {
      channelEntryService: wecomChannelEntryService,
      rulesService: wecomRulesService,
      handoffMuteService: wecomHandoffMuteService,
      contactSyncService: wecomContactSyncService,
      wakeupService: wecomWakeupService,
      momentsService: wecomMomentsService,
      feedbackService: wecomFeedbackService,
      groupBroadcastService: wecomGroupBroadcastService,
      assetSearchPort: wecomAssetSearchPort,
      getTenantPlanCode: getWecomTenantPlanCode,
    },
  };
}
