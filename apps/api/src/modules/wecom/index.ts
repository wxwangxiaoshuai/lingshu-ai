import type { DistributedLockPort, RedisHandle } from '@lingshu/redis';
import type { LingShuDb } from '@lingshu/db';
import type { JobQueuePort, Logger, PlanCode, StoreId, TenantContext } from '@lingshu/shared';
import { resolveCredentialKeyRing } from '@lingshu/shared/credential-cipher';
import type { MeteringService } from '@lingshu/core-domains/catalog-pricing';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import {
  createLeadAttributionRuleSyncService,
  createLeadNurtureQueryPort,
  type LeadIngestPort,
} from '@lingshu/core-domains/lead';
import {
  createWecomChannelEntryService,
  createWecomConnectionService,
  createWecomContactSyncService,
  createWecomFeedbackService,
  createWecomHandoffMuteService,
  createWecomIdentityService,
  createWecomMockGateway,
  createWecomMomentsService,
  createWecomProdGateway,
  createWecomRulesService,
  createWecomWakeupService,
  createWecomWelcomeService,
  type WecomAssetSearchPort,
  type WecomComplianceGuardPort,
  type WecomComplianceTextChecker,
  type WecomHitlSyncPort,
  type WecomKbFeedbackPort,
  type WecomModelPort,
  type WecomTokenRedisPort,
} from '@lingshu/core-domains/wecom';

export { registerWecomWebhookRoutes } from './wecom-webhook.routes.js';
export { registerWecomScrmRoutes } from './wecom.routes.js';
export { registerWecomNurtureRoutes } from './wecom-nurture.routes.js';
export { createWecomHitlSyncAdapter } from './wecom-hitl-sync.adapter.js';

export interface CreateWecomApiModuleDeps {
  readonly db: LingShuDb;
  readonly redis: WecomTokenRedisPort & RedisHandle['client'];
  readonly lock: DistributedLockPort;
  readonly jobQueue: JobQueuePort;
  readonly leadIngestPort: LeadIngestPort;
  readonly getTenantPlanCode: (ctx: TenantContext) => Promise<PlanCode>;
  readonly complianceChecker?: WecomComplianceTextChecker;
  readonly complianceGuard?: WecomComplianceGuardPort;
  readonly creditQuery?: CreditQueryPort;
  readonly meteringService?: MeteringService;
  readonly modelPort?: WecomModelPort;
  readonly assetSearchPort?: WecomAssetSearchPort;
  readonly kbFeedbackPort?: WecomKbFeedbackPort;
  readonly hitlSyncPort?: WecomHitlSyncPort;
  readonly geoAnchor?: {
    appendFaqDraft(
      ctx: TenantContext,
      input: { readonly storeId: StoreId; readonly question: string; readonly answer: string; readonly idempotencyKey: string },
    ): Promise<{ readonly id: string }>;
  };
  readonly viralRadar?: {
    createObjectionTopicDraft(
      ctx: TenantContext,
      input: { readonly storeId: StoreId; readonly title: string; readonly objectionSummary: string; readonly idempotencyKey: string },
    ): Promise<{ readonly id: string }>;
    listTopConvertingHooks(
      ctx: TenantContext,
      input: { readonly storeId?: StoreId | null; readonly limit?: number },
    ): Promise<readonly { readonly title: string; readonly summary: string }[]>;
  };
  readonly logger: Logger;
  readonly adapterMode?: 'prod' | 'mock';
  readonly apiBaseUrl?: string;
}

/** 装配 apps/api 企微私域模块（按 WECOM_ADAPTER_MODE 切换 prod / mock 网关） */
export function createWecomApiModule(deps: CreateWecomApiModuleDeps) {
  const keyRing = resolveCredentialKeyRing(process.env);
  const mode = deps.adapterMode ?? (process.env.WECOM_ADAPTER_MODE === 'prod' ? 'prod' : 'mock');
  const mockHandle = mode === 'mock' ? createWecomMockGateway() : null;
  const gateway =
    mockHandle?.gateway ??
    createWecomProdGateway({
      redis: deps.redis,
      lock: deps.lock,
      logger: deps.logger,
      apiBaseUrl: deps.apiBaseUrl ?? process.env.WECOM_API_BASE_URL,
    });

  const connectionService = createWecomConnectionService({
    db: deps.db,
    gateway,
    keyRing,
    logger: deps.logger,
    getTenantPlanCode: deps.getTenantPlanCode,
  });
  const rulesService = createWecomRulesService({
    db: deps.db,
    lock: deps.lock,
    getTenantPlanCode: deps.getTenantPlanCode,
    complianceChecker: deps.complianceChecker,
  });
  const attributionRuleSync = createLeadAttributionRuleSyncService();
  const channelEntryService = createWecomChannelEntryService({
    db: deps.db,
    gateway,
    connectionService,
    attributionRuleSync,
    getTenantPlanCode: deps.getTenantPlanCode,
    complianceChecker: deps.complianceChecker,
  });
  const identityService = createWecomIdentityService({
    db: deps.db,
    leadIngestPort: deps.leadIngestPort,
    jobQueue: deps.jobQueue,
  });
  const welcomeService = createWecomWelcomeService({
    db: deps.db,
    gateway,
    connectionService,
    identityService,
    keyRing,
    logger: deps.logger,
  });
  const handoffMuteService = createWecomHandoffMuteService({
    db: deps.db,
    lock: deps.lock,
    gateway,
    connectionService,
    jobQueue: deps.jobQueue,
    logger: deps.logger,
  });

  const leadNurtureQuery = createLeadNurtureQueryPort(deps.db);
  const contactSyncService = createWecomContactSyncService({
    db: deps.db,
    lock: deps.lock,
    gateway,
    keyRing,
    leadIngest: deps.leadIngestPort,
    jobQueue: deps.jobQueue,
    logger: deps.logger,
  });

  const fallbackCompliance: WecomComplianceGuardPort = deps.complianceGuard ?? {
    async checkFields() {
      return { decision: 'PASS' as const, warnCount: 0, blockCount: 0, fields: [] };
    },
    async rewriteFields(_ctx, input) {
      return { decision: 'PASS' as const, rewrittenText: input.text };
    },
  };
  const fallbackModel: WecomModelPort = deps.modelPort ?? ({} as WecomModelPort);

  const wakeupService =
    deps.creditQuery && deps.meteringService
      ? createWecomWakeupService({
          db: deps.db,
          redis: deps.redis,
          lock: deps.lock,
          gateway,
          keyRing,
          creditQuery: deps.creditQuery,
          meteringService: deps.meteringService,
          modelPort: fallbackModel,
          complianceGuard: fallbackCompliance,
          leadNurtureQuery,
          assetSearchPort: deps.assetSearchPort,
          hitlSyncPort: deps.hitlSyncPort,
          logger: deps.logger,
        })
      : null;

  const momentsService =
    deps.creditQuery && deps.meteringService
      ? createWecomMomentsService({
          db: deps.db,
          redis: deps.redis,
          lock: deps.lock,
          gateway,
          keyRing,
          creditQuery: deps.creditQuery,
          meteringService: deps.meteringService,
          modelPort: fallbackModel,
          complianceGuard: fallbackCompliance,
          assetSearchPort: deps.assetSearchPort,
          viralHooksPort: deps.viralRadar,
          hitlSyncPort: deps.hitlSyncPort,
          logger: deps.logger,
        })
      : null;

  const feedbackService =
    deps.creditQuery && deps.meteringService && deps.kbFeedbackPort && deps.geoAnchor && deps.viralRadar
      ? createWecomFeedbackService({
          db: deps.db,
          redis: deps.redis,
          creditQuery: deps.creditQuery,
          meteringService: deps.meteringService,
          modelPort: fallbackModel,
          complianceGuard: fallbackCompliance,
          leadNurtureQuery,
          kbFeedbackPort: deps.kbFeedbackPort,
          geoAnchor: deps.geoAnchor,
          viralRadar: deps.viralRadar,
          logger: deps.logger,
        })
      : null;

  return {
    keyRing,
    gateway,
    mockHandle,
    connectionService,
    rulesService,
    channelEntryService,
    identityService,
    welcomeService,
    handoffMuteService,
    contactSyncService,
    wakeupService,
    momentsService,
    feedbackService,
  };
}
