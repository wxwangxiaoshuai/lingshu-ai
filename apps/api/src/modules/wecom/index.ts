import { createHash } from 'node:crypto';
import type { DistributedLockPort, RedisHandle } from '@lingshu/redis';
import type { LingShuDb, PublicWecomMediaAssetRow } from '@lingshu/db';
import type { AssetId, JobQueuePort, Logger, PlanCode, StorageProviderCode, StoreId, TenantContext, TenantId } from '@lingshu/shared';
import { resolveCredentialKeyRing } from '@lingshu/shared/credential-cipher';
import type { MeteringService } from '@lingshu/core-domains/catalog-pricing';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import {
  createLeadAttributionRuleSyncService,
  createLeadNurtureQueryPort,
  createLeadSidebarPort,
  type LeadDomainEventBus,
  type LeadIngestPort,
} from '@lingshu/core-domains/lead';
import {
  createWecomChannelEntryService,
  createWecomConnectionService,
  createWecomContactSyncService,
  createWecomFeedbackService,
  createWecomGroupBroadcastService,
  createWecomGroupHealthService,
  createWecomGroupService,
  createWecomHandoffMuteService,
  createWecomIdentityService,
  createWecomMockGateway,
  createWecomMomentsService,
  createWecomProdGateway,
  createWecomPublicMediaService,
  createWecomRulesService,
  createWecomSidebarAuthService,
  createWecomSidebarCopilotService,
  createWecomWakeupService,
  createWecomWelcomeService,
  evictSidebarSessionsForMember,
  type WecomAssetSearchPort,
  type WecomBrandCardPort,
  type WecomComplianceGuardPort,
  type WecomComplianceTextChecker,
  type WecomHitlSyncPort,
  type WecomKbFeedbackPort,
  type WecomKbSearchPort,
  type WecomModelPort,
  type WecomTokenRedisPort,
} from '@lingshu/core-domains/wecom';

export { registerWecomWebhookRoutes } from './wecom-webhook.routes.js';
export { registerWecomScrmRoutes } from './wecom.routes.js';
export { registerWecomNurtureRoutes } from './wecom-nurture.routes.js';
export { registerWecomSidebarRoutes } from './wecom-sidebar.routes.js';
export { registerWecomGroupsRoutes } from './wecom-groups.routes.js';
export { registerWecomVerifyFileRoutes } from './wecom-verify-file.routes.js';
export { registerWecomPublicMediaRoutes } from './wecom-public-media.routes.js';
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
  readonly kbSearchPort?: WecomKbSearchPort;
  readonly hitlSyncPort?: WecomHitlSyncPort;
  readonly leadEventBus?: LeadDomainEventBus;
  readonly brandCardPort?: WecomBrandCardPort;
  readonly resolveAssetForPublicWecomProxy?: (tenantId: TenantId, assetId: AssetId) => Promise<PublicWecomMediaAssetRow | null>;
  readonly signShortStorageUrl?: (input: { readonly providerCode: StorageProviderCode; readonly storageKey: string; readonly expiresInSeconds: number }) => Promise<string>;
  readonly onToggleHealthRoutine?: (ctx: TenantContext, enabled: boolean) => Promise<void>;
  readonly sidebarCnameTarget?: string;
  readonly sidebarStateSecret?: string;
  readonly publicMediaSecret?: string;
  readonly publicMediaBaseUrl?: string;
  readonly geoPublicBaseUrl?: string;
  readonly isProduction?: boolean;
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
    onMemberSessionsEvict: (tenantId, memberId) => evictSidebarSessionsForMember(deps.redis, tenantId, memberId),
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

  const leadSidebarPort = createLeadSidebarPort({
    db: deps.db,
    eventBus: deps.leadEventBus,
  });

  const cookieSecretFallback = process.env.COOKIE_SECRET ?? 'dev-cookie-secret';
  const sidebarStateSecret =
    deps.sidebarStateSecret ||
    createHash('sha256').update(`${cookieSecretFallback}:wecom-sidebar-state`).digest('hex');
  const publicMediaSecret =
    deps.publicMediaSecret ||
    createHash('sha256').update(`${cookieSecretFallback}:wecom-public-media`).digest('hex');
  const publicMediaBaseUrl = deps.publicMediaBaseUrl || 'http://localhost:5173';

  const publicMediaService = createWecomPublicMediaService({
    secret: publicMediaSecret,
    defaultBaseUrl: publicMediaBaseUrl,
    resolveAssetForPublicWecomProxy:
      deps.resolveAssetForPublicWecomProxy ?? (async () => null),
    signShortStorageUrl:
      deps.signShortStorageUrl ?? (async ({ storageKey }) => `${publicMediaBaseUrl}/mock-cos/${encodeURIComponent(storageKey)}`),
  });

  const sidebarAuthService = createWecomSidebarAuthService({
    db: deps.db,
    redis: deps.redis,
    gateway,
    connectionService,
    stateSecret: sidebarStateSecret,
    cnameTarget: deps.sidebarCnameTarget || 'localhost',
    isProduction: Boolean(deps.isProduction),
    devBaseUrl: publicMediaBaseUrl,
    logger: deps.logger,
  });

  const fallbackAssetPort: WecomAssetSearchPort = deps.assetSearchPort ?? {
    async searchStorePhotos() {
      return [];
    },
    async downloadAssetBuffer() {
      return { buffer: Buffer.alloc(0), filename: 'asset.jpg' };
    },
  };

  const sidebarCopilotService =
    deps.creditQuery && deps.meteringService
      ? createWecomSidebarCopilotService({
          db: deps.db,
          redis: deps.redis,
          lock: deps.lock,
          gateway,
          connectionService,
          identityService,
          leadSidebarPort,
          creditQuery: deps.creditQuery,
          meteringService: deps.meteringService,
          modelPort: fallbackModel,
          complianceGuard: fallbackCompliance,
          kbSearchPort: deps.kbSearchPort,
          assetSearchPort: fallbackAssetPort,
          publicMediaService,
          brandCardPort: deps.brandCardPort,
          jobQueue: deps.jobQueue,
          defaultPublicMediaBaseUrl: publicMediaBaseUrl,
          geoPublicBaseUrl: deps.geoPublicBaseUrl,
          logger: deps.logger,
        })
      : null;

  const groupService =
    deps.creditQuery && deps.meteringService
      ? createWecomGroupService({
          db: deps.db,
          redis: deps.redis,
          lock: deps.lock,
          gateway,
          connectionService,
          identityService,
          leadSidebarPort,
          creditQuery: deps.creditQuery,
          meteringService: deps.meteringService,
          modelPort: fallbackModel,
          complianceGuard: fallbackCompliance,
          assetSearchPort: fallbackAssetPort,
          brandCardPort: deps.brandCardPort,
          jobQueue: deps.jobQueue,
          geoPublicBaseUrl: deps.geoPublicBaseUrl,
          logger: deps.logger,
        })
      : null;

  const groupBroadcastService =
    deps.creditQuery && deps.meteringService
      ? createWecomGroupBroadcastService({
          db: deps.db,
          redis: deps.redis,
          lock: deps.lock,
          gateway,
          connectionService,
          creditQuery: deps.creditQuery,
          meteringService: deps.meteringService,
          modelPort: fallbackModel,
          complianceGuard: fallbackCompliance,
          assetSearchPort: fallbackAssetPort,
          hitlSyncPort: deps.hitlSyncPort,
          logger: deps.logger,
        })
      : null;

  const groupHealthService = createWecomGroupHealthService({
    db: deps.db,
    redis: deps.redis,
    gateway,
    connectionService,
    logger: deps.logger,
    onToggleHealthRoutine: deps.onToggleHealthRoutine,
  });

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
    publicMediaService,
    sidebarAuthService,
    sidebarCopilotService,
    groupService,
    groupBroadcastService,
    groupHealthService,
  };
}
