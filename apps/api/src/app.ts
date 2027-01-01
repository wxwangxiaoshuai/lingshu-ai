import {createAssetModelBounds,createAssetEncoder} from '@lingshu/model-runtime';
import { AppError, AppError as GeoRequestError, BUILTIN_CHAT_PROFILE_KEYS, IdFactory } from '@lingshu/shared';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import {
  calculateUsageMetering,
  createRedisCreditGateAdapter,
  type CreditGatePort,
} from '@lingshu/billing';
import {
  createComplianceGuardService,
  createVersionedSnapshotCache,
  type ComplianceGuardService,
  type ComplianceRewritePort,
  type ComplianceSemanticReviewPort,
  type RewriteCandidateScorerPort,
  type VersionedSnapshotCache,
} from '@lingshu/compliance';
import { agentPresetRepository, createDbPool, desktopRepository, subscriptionRepository, tenantRepository, withPlatformAdminTransaction, withTenantTransaction, type DbPoolHandle } from '@lingshu/db';
import {
  createWecomApiModule,
  createWecomHitlSyncAdapter,
  registerWecomGroupsRoutes,
  registerWecomNurtureRoutes,
  registerWecomPublicMediaRoutes,
  registerWecomScrmRoutes,
  registerWecomSidebarRoutes,
  registerWecomVerifyFileRoutes,
  registerWecomWebhookRoutes,
} from './modules/wecom/index.js';
import { resolveAssetFilenameByMime } from '@lingshu/core-domains/wecom';
import { createGeoComplianceAdapter,
  createBochaWebSearchAdapter,
  createMockWebSearchAdapter,
  createGeoCreditPrecheckAdapter,createGeoCreditDeductAdapter,createGeoMeteringCreditAdapter,
  createGeoDesktopDispatchAdapter,
  createGeoInfoCardService,
  createGeoJobEnqueueAdapter,
  createModelGeoContentRewriter,
  createPgGeoComplianceCheckPort,
  createResvgInfoCardRenderer,
} from '@lingshu/core-domains/geo';
import {
  createModelBillingAdapter,
  createModelFileResolverAdapter,
  createModelMediaStorageAdapter,
  createModelRuntime,
  type ModelRuntimeClient,
  type ModelRuntimeInstance,
  type ProtocolExecutor,
} from '@lingshu/model-runtime';
import {
  createBullMqQueueRegistry,
  createRedisClient,
  createRedisLock,
  createRedisOpsAlertDedupStore,
  createRedisRateLimiter,
  type BullMqQueueRegistry,
  type DistributedLockPort,
  type RedisHandle,
} from '@lingshu/redis';
import {
  ASYNC_WORKLOAD_JOB_NAMES,
  ApiResult,
  JOB_QUEUES,
  MERCHANT_CONTEXT_HEADER,
  buildFreshDeliveryId,
  RedisKeys,
  createLogger,
  createOtelGenAiTracer,
  createWecomOpsAlertClient,
  type JobControlPort,
} from '@lingshu/shared';
import { registerRecoveryRoutes } from './modules/job-control/recovery.routes.js';
import { registerAdminJobRoutes } from './modules/job-control/admin-job.routes.js';
import {
  loadEnv,
  resolveCookieSecure,
  resolveRateLimitEnabled,
  resolveTrustProxy,
  type ApiEnv,
} from './config/env.js';
import {
  createRedisSessionStore,
  type SessionStorePort,
} from './infra/session/session.store.js';
import {
  createPaymentChannelRegistry,
  type PaymentChannelRegistry,
} from '@lingshu/core-domains/infra/payment';
import {
  createWechatPayAdapters,
  type MockWechatGatewayState,
} from '@lingshu/core-domains/infra/payment';
import { createZeroAmountAdapter } from '@lingshu/core-domains/infra/payment';
import {
  createAliyunSmsAdapter,
  createDevFixedSmsAdapter,
  type SmsProviderPort,
} from './infra/sms/sms.port.js';
import {
  createRedisSmsService,
  type SmsService,
} from './infra/sms/sms.service.js';
import { registerAdminAuthRoutes } from './modules/auth/admin-auth.routes.js';
import { createAdminAuthService } from './modules/auth/admin-auth.service.js';
import { createAuthService } from './modules/auth/auth.service.js';
import { createPgAuthDataStore } from './modules/auth/auth.store.js';
import type { AuthDataStorePort } from './modules/auth/domain/auth.types.js';
import { registerMerchantAuthRoutes } from './modules/auth/merchant-auth.routes.js';
import { registerAdminCreditRoutes } from './modules/credit/admin-credit.routes.js';
import { createCreditQueryPort, type CreditQueryPort } from '@lingshu/core-domains/credit';
import { createCreditService, type CreditService } from '@lingshu/core-domains/credit';
import { createPgCreditStore, type CreditStorePort } from '@lingshu/core-domains/credit';
import type { CreditEventHooks } from '@lingshu/core-domains/credit';
import { registerMerchantCreditRoutes } from './modules/credit/merchant-credit.routes.js';
import { registerAdminCatalogRoutes } from './modules/catalog-pricing/admin-catalog.routes.js';
import { registerAdminPricingRoutes } from './modules/catalog-pricing/admin-pricing.routes.js';
import { createCatalogService, type CatalogService } from './modules/catalog-pricing/catalog.service.js';
import { registerMerchantCatalogRoutes } from './modules/catalog-pricing/merchant-catalog.routes.js';
import {
  createMeteringService,
  createPgCatalogPricingStore,
  createPgTenantAccessGuard,
  createPricingService,
  createRedisCatalogPricingCache,
  type CatalogPricingCachePort,
  type CatalogPricingStorePort,
  type MeteringService,
  type PricingService,
  type TenantAccessGuardPort,
} from '@lingshu/core-domains/catalog-pricing';
import {
  createMockAliyunFourFactorAdapter,
  createProdAliyunFourFactorAdapter,
} from './infra/kyb/aliyun-four-factor.adapter.js';
import {
  createProviderRegistry,
  type EnterpriseVerifyProviderPort,
  type FaceVerifyProviderPort,
  type ProviderRegistry,
} from './infra/kyb/kyb-provider.port.js';
import {
  createMockTencentHuiyanAdapter,
  createProdTencentHuiyanAdapter,
  type MockHuiyanState,
} from './infra/kyb/tencent-huiyan.adapter.js';
import {
  createStorageProviderRegistry,
  type StorageProviderRegistry,
} from '@lingshu/core-domains/infra/storage';
import {
  createMockTencentCosAdapter,
  createProdTencentCosAdapter,
  type MockTencentCosHandle,
} from '@lingshu/core-domains/infra/storage';
import { createFileQueryPort, type FileQueryPort } from '@lingshu/core-domains/file';
import {
  createFileScenePolicyRegistry,
  registerAgentFileScenePolicies,
  registerAssetFileScenePolicies,
  registerGeoFileScenePolicies,
  type FileScenePolicyRegistry,
} from '@lingshu/core-domains/file';
import { createFileService, type FileService } from '@lingshu/core-domains/file';
import { createPgFileStore } from '@lingshu/core-domains/file';
import { registerMerchantAssetRoutes } from './modules/assets/merchant-assets.routes.js';
import { createAssetDistribution, createAssetSubmission,createAssetQuote, createAssetManagement, createAssetService, createAssetIngest } from '@lingshu/core-domains/assets';
import { registerMerchantFileRoutes } from './modules/file/merchant-file.routes.js';
import { registerAdminFileRoutes } from './modules/file/admin-file.routes.js';
import { registerPublicMockStorageRoutes } from './modules/file/public-mock-storage.routes.js';
import { registerAdminKybRoutes } from './modules/kyb/admin-kyb.routes.js';
import { createRedisFaceSessionStore } from './modules/kyb/face-session.store.js';
import { createKybAdminService, type KybAdminService } from './modules/kyb/kyb-admin.service.js';
import { createKybQueryPort, type KybQueryPort } from './modules/kyb/kyb-query.port.js';
import { createKybService, type KybService } from './modules/kyb/kyb.service.js';
import { createPgKybStore } from './modules/kyb/kyb.store.js';
import { registerMerchantKybRoutes } from './modules/kyb/merchant-kyb.routes.js';
import { registerAdminOrderRoutes } from './modules/order/admin-order.routes.js';
import { registerMerchantOrderRoutes } from './modules/order/merchant-order.routes.js';
import {
  createOrderFulfillmentRegistry,
  type OrderFulfillmentRegistry,
} from '@lingshu/core-domains/order';
import { createOrderQueryPort, type OrderQueryPort } from '@lingshu/core-domains/order';
import { createOrderService, type OrderService } from '@lingshu/core-domains/order';
import { createPgOrderStore, type OrderStorePort } from '@lingshu/core-domains/order';
import {
  createRedisOrderSyncThrottle,
  type OrderSyncThrottlePort,
} from '@lingshu/core-domains/order';
import { registerPublicPaymentRoutes } from './modules/order/public-payment.routes.js';
import { createRefundService, type RefundService } from '@lingshu/core-domains/order';
import { registerAdminOverviewRoutes } from './modules/platform-overview/admin-overview.routes.js';
import type { StoreDataStorePort } from './modules/store/domain/store.types.js';
import { registerMerchantStoreRoutes } from './modules/store/merchant-store.routes.js';
import {
  createPgStoreSubscriptionPort,
  createStoreQueryPort,
  type StoreMemberPort,
} from './modules/store/store-query.port.js';
import { createStoreService } from './modules/store/store.service.js';
import { createPgStoreDataStore } from './modules/store/store.store.js';
import { registerAdminSubscriptionRoutes } from './modules/subscription/admin-subscription.routes.js';
import {
  createEntitlementSyncService,
  type EntitlementSyncService,
} from './modules/subscription/entitlement-sync.service.js';
import { registerMerchantSubscriptionRoutes } from './modules/subscription/merchant-subscription.routes.js';
import {
  createRefundPlanService,
  registerSubscriptionFulfillmentHandlers,
  type RefundPlanService,
} from '@lingshu/core-domains/subscription';
import {
  createSubscriptionManualService,
  type SubscriptionManualService,
} from './modules/subscription/subscription-manual.service.js';
import {
  createSubscriptionOrderService,
  type SubscriptionOrderService,
} from './modules/subscription/subscription-order.service.js';
import {
  createSubscriptionRefundService,
  type SubscriptionRefundService,
} from './modules/subscription/subscription-refund.service.js';
import { createPgSubscriptionStore } from '@lingshu/core-domains/subscription';
import { createInviteService } from './modules/team/invite.service.js';
import { registerMerchantTeamRoutes } from './modules/team/merchant-team.routes.js';
import {
  AgentToolGovernanceRegistry,
  createDbPresetResolverAdapter,
  createModelAsyncHandsAdapter,
  createRedisAgentCoordinator,
  createRedisDesktopHandsGateway,
  registerSystemPackGovernanceSpecs,
  type HandsDispatchPort,
} from '@lingshu/agent-runtime';
import { createWecomModelNurtureAdapter, createWecomNurtureRoutineTrigger } from '@lingshu/core-domains/wecom';
import { createAgentHitlService } from './modules/agent/agent-hitl.service.js';
import { createAgentMemoryService } from './modules/agent/agent-memory.service.js';
import { createAgentOpsService } from './modules/agent/agent-ops.service.js';
import { createAgentPresetService, type ModelRoutingQueryPort } from './modules/agent/agent-preset.service.js';
import { createAdminAgentTestService } from './modules/agent/admin-agent-test.service.js';
import { createAgentSkillService } from './modules/agent/agent-skill.service.js';
import { registerAdminAgentRoutes } from './modules/agent/admin-agent.routes.js';
import { createAgentSseStreamHub, type AgentSseStreamHub } from './modules/agent/agent-sse-hub.js';
import { createAgentWorkerHttpClient, type AgentWorkerClient } from './modules/agent/agent-worker.client.js';
import { createMerchantAgentService } from './modules/agent/agent.service.js';
import { createAgentMediaCancelService } from './modules/agent/agent-media-cancel.service.js';
import { createAgentReconcileService } from './modules/agent/agent-reconcile.service.js';
import { createAgentTurnControlService } from './modules/agent/agent-turn-control.service.js';
import { registerHandsWebhookRoutes } from './modules/agent/hands-webhook.routes.js';
import { createAgentDelegationService } from './modules/agent/agent-delegation.service.js';
import { createAgentHandoffService } from './modules/agent/agent-handoff.service.js';
import { registerMerchantAgentCollabRoutes } from './modules/agent/merchant-agent-collab.routes.js';
import { createAgentDossierService } from './modules/agent/agent-dossier.service.js';
import {
  createPgCustomRoutineTurnDispatchAdapter,
  createPgDesktopHandsGatewayStore,
  createProactiveBriefAggregator,
  createWeatherIntelService,
  createProactiveCreditQueryAdapter,
  createProactiveProbeRunner,
  createProactiveRoutineExecutor,
  createProactiveRoutineService,
  createRedisDesktopStatusPort,
} from '@lingshu/core-domains/agent-ops';
import { createDesktopService } from './modules/desktop/desktop.service.js';
import { createAdminDesktopService } from './modules/desktop/admin-desktop.service.js';
import { registerAdminDesktopRoutes } from './modules/desktop/admin-desktop.routes.js';
import { createAdminAuditService } from './modules/audit/admin-audit.service.js';
import { registerAdminAuditRoutes } from './modules/audit/admin-audit.routes.js';
import { createAdminMembersService } from './modules/auth/admin-members.service.js';
import { registerAdminMembersRoutes } from './modules/auth/admin-members.routes.js';
import { registerDesktopWssGateway } from './modules/desktop/desktop-wss.gateway.js';
import { registerMerchantDesktopRoutes } from './modules/desktop/merchant-desktop.routes.js';
import { registerPublicDesktopRoutes } from './modules/desktop/public-desktop.routes.js';
import { createDesktopReleaseService } from './modules/desktop/desktop-release.service.js';
import { createDesktopAssetSyncService, type DesktopAssetSyncService } from './modules/desktop/desktop-asset-sync.service.js';
import type { ProactiveRoutineRevocationPort } from '@lingshu/core-domains/org';
import { registerMerchantAgentGovernanceRoutes } from './modules/agent/merchant-agent-governance.routes.js';
import { registerMerchantAgentRoutineRoutes } from './modules/agent/merchant-agent-routine.routes.js';
import { createDashboardAskService } from './modules/dashboard/dashboard-ask.service.js';
import { createDashboardPinService } from './modules/dashboard/dashboard-pin.service.js';
import { createDashboardSnapshotService } from './modules/dashboard/dashboard-snapshot.service.js';
import { registerMerchantDashboardRoutes } from './modules/dashboard/merchant-dashboard.routes.js';
import { registerMerchantLeadRoutes } from './modules/lead/merchant-lead.routes.js';
import { registerMerchantCommentMiningRoutes } from './modules/comment-mining/merchant-comment-mining.routes.js';
import { createMapRadarModule } from './modules/map-radar/map-radar.module.js';
import { registerMerchantMapRoutes } from './modules/map-radar/merchant-map.routes.js';
import { createPrefillWaitBroker } from './modules/comment-mining/prefill-wait.js';
import {
  createCommentMiningBusinessContextAdapter,
  createCommentMiningComplianceAdapter,
  createCommentMiningDesktopDispatcherAdapter,
  createCommentMiningService,
} from '@lingshu/core-domains/comment-mining';
import { createDesktopSlotSelector } from '@lingshu/core-domains/agent-ops';
import { AppError as SharedAppError, IdFactory as SharedIdFactory, type AgentLedgerEntryId, type AgentTurnId } from '@lingshu/shared';
import { subscriptionRepository as commentSubRepo } from '@lingshu/db';
import {
  createLeadAttributionQueryService,
  createLeadDomainEventBus,
  createLeadHandoffBusService,
  createLeadIngestService,
  createLeadManagementService,
} from '@lingshu/core-domains/lead';
import { registerMerchantAgentRoutes } from './modules/agent/merchant-agent.routes.js';
import { registerMerchantAgentTurnRoutes } from './modules/agent/merchant-agent-turn.routes.js';
import { createCapabilityModule } from './modules/capability/capability.module.js';
import {
  createLegalFileStorageAdapter,
  createLegalLlmAdapter,
  createLegalOfficialKbFallbackAdapter,
} from '@lingshu/core-domains/legal';
import { createLegalApiModule } from './modules/legal/legal.module.js';
import { registerMerchantLegalRoutes } from './modules/legal/merchant-legal.routes.js';
import { registerMerchantCapabilityRoutes } from './modules/capability/merchant-capability.routes.js';
import { registerAdminCapabilityRoutes } from './modules/capability/admin-capability.routes.js';
import { registerPublicInviteRoutes } from './modules/team/public-invite.routes.js';
import { createPgTeamSubscriptionPort, createStoreMemberAdapter } from './modules/team/team-query.port.js';
import { createTeamService } from './modules/team/team.service.js';
import { createPgTeamDataStore, type TeamDataStorePort } from './modules/team/team.store.js';
import { registerAdminTenantRoutes } from './modules/tenant/admin-tenant.routes.js';
import {
  createPgTenantEntitlementPort,
  createTenantProvisioningPort,
  createTenantQueryPort,
} from './modules/tenant/tenant-query.port.js';
import { createTenantService } from './modules/tenant/tenant.service.js';
import { createPgTenantStore, type TenantStorePort } from './modules/tenant/tenant.store.js';
import { createAuthGuards } from './plugins/auth-guard.js';
import { registerErrorAndTraceHooks } from './plugins/error-handler.js';
import { registerPublicRateLimit } from './plugins/rate-limit.js';
import { registerSecurityHeaders } from './plugins/security-headers.js';
import { registerAdminComplianceRoutes } from './modules/compliance/admin-compliance.routes.js';
import { createGeoModule, type GeoModule } from './modules/geo/geo.module.js';
import { registerMerchantGeoRoutes } from './modules/geo/merchant-geo.routes.js';
import { registerMerchantTenantRoutes } from './modules/tenant/merchant-tenant.routes.js';
import { registerAdminGeoRoutes } from './modules/geo/admin-geo.routes.js';
import { registerPublicGeoRoutes } from './modules/geo/public-geo.routes.js';
import { createViralModule, type ViralModule } from './modules/viral/viral.module.js';
import {
  createViralBenchmarkSweepExecutor,
  createViralDesktopDispatchAdapter,
  createViralMeteringSettlementAdapter,
} from '@lingshu/core-domains/viral';
import { registerMerchantViralRoutes, registerPublicDesktopViralRoutes } from './modules/viral/viral.routes.js';
import {
  createComplianceAdminService,
  type ComplianceAdminService,
} from './modules/compliance/compliance-admin.service.js';
import {
  createComplianceMerchantService,
  type ComplianceMerchantService,
} from './modules/compliance/compliance-merchant.service.js';
import {
  createJiebaTokenizer,
  createKbAssetService,
  createKbManagementService,
  createKbReindexService,
  createKbSearchService,
  createOfficialKbMountService,
  type KbAssetService,
  type KbManagementService,
  type KbReindexService,
  type KbSearchService,
} from '@lingshu/kb';
import { registerMerchantKbRoutes } from './modules/kb/merchant-kb.routes.js';
import { registerAdminKbRoutes } from './modules/kb/admin-kb.routes.js';
import { registerMerchantComplianceRoutes } from './modules/compliance/merchant-compliance.routes.js';
import {
  createPgComplianceAuditSink,
  createPgComplianceCandidateRecorder,
  createPgComplianceSnapshotLoader,
} from './modules/compliance/pg-snapshot-loader.js';
import {
  createModelRuntimeCandidateScorerAdapter,
  createModelRuntimeComplianceRewriteAdapter,
  createModelRuntimeSemanticReviewAdapter,
} from './modules/compliance/adapters/model-runtime-compliance.adapters.js';
import { registerAdminModelGatewayRoutes } from './modules/model-gateway/model-gateway.routes.js';
import { registerModelRuntimeWebhookRoutes } from './modules/model-gateway/model-runtime-webhook.routes.js';
import {
  createModelGatewayService,
  type ModelGatewayService,
} from './modules/model-gateway/model-gateway.service.js';

export interface OrderCenterRuntime {
  readonly orderService: OrderService;
  readonly refundService: RefundService;
  readonly orderQueryPort: OrderQueryPort;
  readonly fulfillmentRegistry: OrderFulfillmentRegistry;
  readonly channelRegistry: PaymentChannelRegistry;
  readonly mockWechatState?: MockWechatGatewayState;
}

export interface CreditCenterRuntime {
  readonly creditService: CreditService;
  readonly creditQueryPort: CreditQueryPort;
  readonly creditGate: CreditGatePort;
}

export interface FileCenterRuntime {
  readonly fileService: FileService;
  readonly fileQueryPort: FileQueryPort;
  readonly policyRegistry: FileScenePolicyRegistry;
  readonly storageRegistry: StorageProviderRegistry;
  readonly mockCos?: MockTencentCosHandle;
}

export interface KybCenterRuntime {
  readonly kybService: KybService;
  readonly kybAdminService: KybAdminService;
  readonly kybQueryPort: KybQueryPort;
  readonly mockHuiyanState?: MockHuiyanState;
}

export interface CatalogPricingCenterRuntime {
  readonly catalogService: CatalogService;
  readonly pricingService: PricingService;
  readonly meteringService: MeteringService;
}

export interface SubscriptionCenterRuntime {
  readonly orderService: SubscriptionOrderService;
  readonly refundService: SubscriptionRefundService;
  readonly refundPlanService: RefundPlanService;
  readonly manualService: SubscriptionManualService;
  readonly entitlementSync: EntitlementSyncService;
}

export interface ComplianceCenterRuntime {
  readonly adminService: ComplianceAdminService;
  readonly merchantService: ComplianceMerchantService;
  readonly guardService: ComplianceGuardService;
  readonly snapshotCache: VersionedSnapshotCache;
}

export interface ModelRuntimeCenterRuntime {
  readonly runtime: ModelRuntimeInstance;
  readonly client: ModelRuntimeClient;
  readonly gatewayService: ModelGatewayService;
}

declare module 'fastify' {
  interface FastifyInstance {
    orderCenter: OrderCenterRuntime;
    creditCenter: CreditCenterRuntime;
    fileCenter?: FileCenterRuntime;
    kybCenter?: KybCenterRuntime;
    catalogPricingCenter?: CatalogPricingCenterRuntime;
    subscriptionCenter?: SubscriptionCenterRuntime;
    complianceCenter?: ComplianceCenterRuntime;
    modelRuntimeCenter?: ModelRuntimeCenterRuntime;
    jobControl?: JobControlPort;
  }
}

export interface BuildAppOptions {
  readonly env?: ApiEnv;
  readonly db?: DbPoolHandle;
  readonly redis?: RedisHandle;
  readonly lock?: DistributedLockPort;
  readonly enterpriseVerifyRegistry?: ProviderRegistry<EnterpriseVerifyProviderPort>;
  readonly faceVerifyRegistry?: ProviderRegistry<FaceVerifyProviderPort>;
  readonly storageProviderRegistry?: StorageProviderRegistry;
  readonly smsProvider?: SmsProviderPort;
  readonly smsService?: SmsService;
  readonly sessionStore?: SessionStorePort;
  readonly authDataStore?: AuthDataStorePort;
  readonly storeDataStore?: StoreDataStorePort;
  readonly teamDataStore?: TeamDataStorePort;
  readonly tenantStore?: TenantStorePort;
  readonly orderStore?: OrderStorePort;
  readonly creditStore?: CreditStorePort;
  readonly creditGate?: CreditGatePort;
  readonly creditEventHooks?: CreditEventHooks;
  readonly paymentChannelRegistry?: PaymentChannelRegistry;
  readonly orderFulfillmentRegistry?: OrderFulfillmentRegistry;
  readonly mockWechatGatewayState?: MockWechatGatewayState;
  readonly orderSyncThrottle?: OrderSyncThrottlePort;
  readonly catalogPricingStore?: CatalogPricingStorePort;
  readonly catalogPricingCache?: CatalogPricingCachePort;
  readonly jobControl?: JobControlPort;
  readonly complianceRewritePort?: ComplianceRewritePort;
  readonly complianceSemanticReviewPort?: ComplianceSemanticReviewPort;
  readonly complianceCandidateScorer?: RewriteCandidateScorerPort;
  readonly modelProtocolExecutor?: ProtocolExecutor;
  readonly openCatalogFetch?: typeof fetch;
  readonly agentWorkerClient?: AgentWorkerClient;
  readonly agentToolGovernanceRegistry?: AgentToolGovernanceRegistry;
  readonly handsDispatcher?: HandsDispatchPort;
  readonly bullmqPrefix?: string;
  readonly readinessCheck?: () => Promise<boolean>;
}

async function checkInfraReadiness(db?: DbPoolHandle, redis?: RedisHandle): Promise<boolean> {
  const checks: Promise<boolean>[] = [];
  if (db) checks.push(db.ping());
  if (redis) checks.push(redis.ping());
  if (checks.length === 0) return true;
  const results = await Promise.all(checks);
  return results.every(Boolean);
}

/**
 * Composition Root（组合根）：显式工厂装配 PG/Redis 基础设施、业务域 Port 与三域隔离路由
 */
export async function buildApp(opts: BuildAppOptions = {}): Promise<FastifyInstance> {
  const env = opts.env ?? loadEnv();
  const logger = createLogger('lingshu-api', env.LOG_LEVEL);

  const ownsDb = !opts.db && Boolean(env.DATABASE_URL);
  const dbHandle =
    opts.db ??
    (env.DATABASE_URL
      ? createDbPool({ connectionString: env.DATABASE_URL, applicationName: 'lingshu-api', logger })
      : undefined);

  const ownsRedis = !opts.redis && Boolean(env.REDIS_URL);
  const redisHandle =
    opts.redis ??
    (env.REDIS_URL ? createRedisClient({ url: env.REDIS_URL, purpose: 'general', logger }) : undefined);

  const requireDb = (name: string): DbPoolHandle => {
    if (!dbHandle) {
      throw new Error(`启动失败：缺少 PostgreSQL 连接且未显式注入 ${name}（生产禁止静默降级内存假库）`);
    }
    return dbHandle;
  };
  const requireRedis = (name: string): RedisHandle => {
    if (!redisHandle) {
      throw new Error(`启动失败：缺少 Redis 连接且未显式注入 ${name}（生产禁止静默降级内存假实现）`);
    }
    return redisHandle;
  };

  const lock: DistributedLockPort = opts.lock ?? createRedisLock(requireRedis('lock').client, logger);

  const tenantStore: TenantStorePort = opts.tenantStore ?? createPgTenantStore(requireDb('tenantStore').db);
  const tenantQueryPort = createTenantQueryPort(tenantStore);
  const tenantProvisioningPort = createTenantProvisioningPort(tenantStore);

  // 通过依赖倒置代理注入 StoreMemberPort，保证 store 与 team 严格保持编译期与运行期单向 DAG 依赖
  let storeMemberImpl: StoreMemberPort | undefined;
  const storeMemberProxy: StoreMemberPort = {
    countNonOwnerByStore: (tenantId, storeId, tx) => storeMemberImpl!.countNonOwnerByStore(tenantId, storeId, tx),
    listNonOwnerIdsByStore: (tenantId, storeId, tx) => storeMemberImpl!.listNonOwnerIdsByStore(tenantId, storeId, tx),
    reassignOwnerStoreIfMatched: (tenantId, deletedStoreId, nextStoreId, tx) =>
      storeMemberImpl!.reassignOwnerStoreIfMatched(tenantId, deletedStoreId, nextStoreId, tx),
    countStoreMembersMap: (tenantId, tx) => storeMemberImpl!.countStoreMembersMap(tenantId, tx),
  };

  // 通过延迟代理注入 ProactiveRoutineRevocationPort，使成员停用/降级/门店冻结同事务暂停失权托管任务（D6）
  let proactiveRevocationImpl: ProactiveRoutineRevocationPort | undefined;
  const proactiveRevocationProxy: ProactiveRoutineRevocationPort = {
    revokeOnMemberChangeInTx: (tx, tenantId, input) =>
      proactiveRevocationImpl
        ? proactiveRevocationImpl.revokeOnMemberChangeInTx(tx, tenantId, input)
        : Promise.resolve({ pausedCount: 0 }),
    revokeOnStoreFrozenInTx: (tx, tenantId, storeId) =>
      proactiveRevocationImpl
        ? proactiveRevocationImpl.revokeOnStoreFrozenInTx(tx, tenantId, storeId)
        : Promise.resolve({ pausedCount: 0 }),
  };

  const storeDataStore: StoreDataStorePort =
    opts.storeDataStore ??
    createPgStoreDataStore(requireDb('storeDataStore').db, {
      tenantQuery: tenantQueryPort,
      storeMember: storeMemberProxy,
      proactiveRevocation: proactiveRevocationProxy,
    });
  const storeQueryPort = createStoreQueryPort(storeDataStore);

  const teamDataStore: TeamDataStorePort =
    opts.teamDataStore ??
    createPgTeamDataStore(requireDb('teamDataStore').db, {
      tenantQuery: tenantQueryPort,
      storeQuery: storeQueryPort,
      proactiveRevocation: proactiveRevocationProxy,
    });
  storeMemberImpl = createStoreMemberAdapter(teamDataStore);

  const authDataStore: AuthDataStorePort =
    opts.authDataStore ?? createPgAuthDataStore(requireDb('authDataStore').db);

  const orderStore: OrderStorePort = opts.orderStore ?? createPgOrderStore(requireDb('orderStore').db);

  const creditStore: CreditStorePort = opts.creditStore ?? createPgCreditStore(requireDb('creditStore').db);

  const creditGate: CreditGatePort =
    opts.creditGate ?? createRedisCreditGateAdapter(requireRedis('creditGate').client);

  const channelRegistry = opts.paymentChannelRegistry ?? createPaymentChannelRegistry();
  let mockWechatState = opts.mockWechatGatewayState;
  if (!opts.paymentChannelRegistry) {
    const wechat = createWechatPayAdapters({
      mode: env.WECHAT_PAY_MODE,
      prodConfig:
        env.WECHAT_PAY_MODE === 'prod'
          ? {
              mchId: env.WECHAT_PAY_MCH_ID ?? '',
              appId: env.WECHAT_PAY_APP_ID ?? '',
              serialNo: env.WECHAT_PAY_SERIAL_NO ?? '',
              privateKey: env.WECHAT_PAY_PRIVATE_KEY ?? '',
              apiV3Key: env.WECHAT_PAY_API_V3_KEY ?? '',
              platformPublicKey: env.WECHAT_PAY_PLATFORM_PUBLIC_KEY ?? '',
              notifyUrl: env.WECHAT_PAY_NOTIFY_URL ?? '',
              refundNotifyUrl: env.WECHAT_PAY_REFUND_NOTIFY_URL ?? '',
            }
          : undefined,
      mockState: opts.mockWechatGatewayState,
      logger,
    });
    mockWechatState = wechat.mockState;
    channelRegistry.register(wechat.nativeAdapter);
    channelRegistry.register(wechat.jsapiAdapter);
    channelRegistry.register(createZeroAmountAdapter());
  }

  const orderFulfillmentRegistry = opts.orderFulfillmentRegistry ?? createOrderFulfillmentRegistry();
  // 仅非生产 mock 开发态注册零元演示单履约处理器，便于本地联调与走查（prod 模式严格按真实业务模块注册）
  if (env.NODE_ENV !== 'production' && env.WECHAT_PAY_MODE === 'mock' && !opts.orderFulfillmentRegistry) {
    orderFulfillmentRegistry.register('demo', 'ZERO_AMOUNT_TRIAL', {
      async onOrderPaid() {
        // 演示体验单无需变更外部资产，幂等返回成功
      },
    });
  }
  const orderSyncThrottle: OrderSyncThrottlePort =
    opts.orderSyncThrottle ?? createRedisOrderSyncThrottle(requireRedis('orderSyncThrottle').client);

  const sessionStore: SessionStorePort =
    opts.sessionStore ?? createRedisSessionStore(requireRedis('sessionStore').client);

  const smsProvider: SmsProviderPort =
    opts.smsProvider ??
    (env.SMS_PROVIDER === 'aliyun'
      ? createAliyunSmsAdapter(
          {
            accessKeyId: env.ALIYUN_SMS_ACCESS_KEY_ID ?? '',
            accessKeySecret: env.ALIYUN_SMS_ACCESS_KEY_SECRET ?? '',
            signName: env.ALIYUN_SMS_SIGN_NAME ?? '',
            templateCode: env.ALIYUN_SMS_TEMPLATE_CODE ?? '',
            notifyTemplateCodes: {
              member_created: env.ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_MEMBER_CREATED,
              password_reset: env.ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_PASSWORD_RESET,
              join_request_approved: env.ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_JOIN_APPROVED,
            },
          },
          logger,
        )
      : createDevFixedSmsAdapter(logger));

  const smsService: SmsService =
    opts.smsService ??
    createRedisSmsService({ redis: requireRedis('smsService').client, provider: smsProvider, env, logger });

  const creditAvailTtlSeconds = env.CREDIT_REDIS_AVAIL_TTL_SECONDS ?? 21_600;
  const creditService = createCreditService({
    store: creditStore,
    gate: creditGate,
    lock,
    logger,
    hooks: opts.creditEventHooks,
    config: {
      redisAvailTtlSeconds: creditAvailTtlSeconds,
      maxActiveHoldsPerTenant: env.CREDIT_MAX_ACTIVE_HOLDS_PER_TENANT ?? 100,
      maxSingleHoldPoints: env.CREDIT_MAX_SINGLE_HOLD_POINTS ?? 1_000_000,
      lowBalanceThresholdPoints: env.CREDIT_LOW_BALANCE_THRESHOLD_POINTS ?? 100,
    },
  });
  const creditQueryPort = createCreditQueryPort(creditStore);

  const guards = createAuthGuards({ sessionStore, dataStore: authDataStore, env });
  const officialKbMountService = dbHandle
    ? createOfficialKbMountService({ db: dbHandle.db, logger })
    : undefined;
  const authService = createAuthService({
    dataStore: authDataStore,
    tenantProvisioning: tenantProvisioningPort,
    sessionStore,
    smsService,
    officialKbMountService,
    logger,
  });
  const adminAuthService = createAdminAuthService({
    dataStore: authDataStore,
    sessionStore,
    logger,
  });
  const tenantService = createTenantService({ tenantStore, creditQueryPort, sessionStore, logger });
  const storeService = createStoreService({
    storeStore: storeDataStore,
    sessionStore,
    logger,
    db: dbHandle?.db,
    onStoreUpdated: async (tenantId, storeId, changedFields) => {
      if (!ownedQueueRegistry) return;
      const idempotencyKey = `geo_freshness_store_${tenantId}_${storeId}_${Math.floor(Date.now() / 10_000)}`;
      await ownedQueueRegistry.enqueue(
        JOB_QUEUES.ASYNC_WORKLOAD,
        ASYNC_WORKLOAD_JOB_NAMES.GEO_ANCHOR_FRESHNESS_CHECK,
        {
          tenantId,
          traceId: `geo_fresh_${storeId}` as import('@lingshu/shared').TraceId,
          idempotencyKey,
          deliveryId: buildFreshDeliveryId(),
          triggerSource: 'event',
          payload: { tenantId, storeId, source: 'store_update', changedFields },
        },
      );
    },
  });
  const teamService = createTeamService({ teamStore: teamDataStore, sessionStore, smsProvider, logger, db: dbHandle?.db });
  const inviteService = createInviteService({ teamStore: teamDataStore, smsService, smsProvider, logger, db: dbHandle?.db });
  const orderService = createOrderService({
    orderStore,
    channelRegistry,
    fulfillmentRegistry: orderFulfillmentRegistry,
    lock,
    syncThrottle: orderSyncThrottle,
    syncThrottleMs: env.ORDER_SYNC_THROTTLE_MS,
    logger,
  });
  const refundService = createRefundService({
    orderStore,
    channelRegistry,
    fulfillmentRegistry: orderFulfillmentRegistry,
    lock,
    logger,
  });
  const orderQueryPort = createOrderQueryPort(orderStore);

  // 993 通用对象存储直传中心与独立 KYB 认证中心（严格全环境真实 PG16 + Redis 7，零 in-memory）
  let mockCos: MockTencentCosHandle | undefined;
  let storageRegistry = opts.storageProviderRegistry;
  if (!storageRegistry) {
    storageRegistry = createStorageProviderRegistry('TENCENT_COS');
    if (env.TENCENT_COS_MODE === 'prod') {
      storageRegistry.register(
        createProdTencentCosAdapter({
          secretId: env.TENCENT_COS_SECRET_ID ?? '',
          secretKey: env.TENCENT_COS_SECRET_KEY ?? '',
          bucket: env.TENCENT_COS_BUCKET ?? '',
          region: env.TENCENT_COS_REGION ?? '',
          endpoint: env.TENCENT_COS_ENDPOINT,
          logger,
        }),
      );
    } else {
      mockCos = createMockTencentCosAdapter({ bucketName: env.TENCENT_COS_BUCKET || 'lingshu-mock-bucket' });
      storageRegistry.register(mockCos.adapter);
    }
  }

  const filePolicyRegistry = createFileScenePolicyRegistry();
  // 由 KYB 业务域启动期显式注册允许上传的场景策略
  filePolicyRegistry.register({
    bizDomain: 'kyb',
    bizScene: 'business_license',
    allowedMimeTypes: ['image/jpeg', 'image/png', 'application/pdf'],
    maxSizeBytes: 10 * 1024 * 1024,
    accessLevel: 'PRIVATE',
    requiredPermission: 'kyb.submit',
    readPermission: 'kyb.submit',
  });
  filePolicyRegistry.register({
    bizDomain: 'kyb',
    bizScene: 'supplement_doc',
    allowedMimeTypes: ['image/jpeg', 'image/png', 'application/pdf'],
    maxSizeBytes: 10 * 1024 * 1024,
    accessLevel: 'PRIVATE',
    requiredPermission: 'kyb.submit',
    readPermission: 'kyb.submit',
  });
  // 980 合规资质证件私有直传场景（业务简称 compliance_qualification）
  filePolicyRegistry.register({
    bizDomain: 'compliance',
    bizScene: 'qualification_doc',
    allowedMimeTypes: ['image/jpeg', 'image/png', 'application/pdf'],
    maxSizeBytes: 10 * 1024 * 1024,
    accessLevel: 'PRIVATE',
    requiredPermission: 'compliance.manage',
    readPermission: 'compliance.manage',
  });
  // 903/905 法务合同原件私有直传场景（支持 PDF / Word / 拍照图片，单文件 <= 20MB）
  filePolicyRegistry.register({
    bizDomain: 'legal',
    bizScene: 'contract_doc',
    allowedMimeTypes: [
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'image/jpeg',
      'image/png',
      'image/webp',
    ],
    maxSizeBytes: 20 * 1024 * 1024,
    accessLevel: 'PRIVATE',
    requiredPermission: 'legal.contract.review',
    readPermission: 'legal.contract.review',
  });

  let fileCenter: FileCenterRuntime | undefined;
  let kybCenter: KybCenterRuntime | undefined;
  let catalogPricingCenter: CatalogPricingCenterRuntime | undefined;
  let subscriptionCenter: SubscriptionCenterRuntime | undefined;
  let complianceCenter: ComplianceCenterRuntime | undefined;
  let modelRuntimeCenter: ModelRuntimeCenterRuntime | undefined;

  if (opts.catalogPricingStore && opts.catalogPricingCache) {
    const catalogService = createCatalogService({
      store: opts.catalogPricingStore,
      cache: opts.catalogPricingCache,
      logger,
      db: dbHandle?.db,
    });
    const pricingService = createPricingService({
      store: opts.catalogPricingStore,
      cache: opts.catalogPricingCache,
      logger,
      db: dbHandle?.db,
    });
    const tenantAccessGuard: TenantAccessGuardPort = dbHandle
      ? createPgTenantAccessGuard(dbHandle.db)
      : {
          async getTenantAccessState(tenantId) {
            return { tenantId, status: 'ACTIVE', isFrozen: false };
          },
        };
    const meteringService = createMeteringService({
      pricingService,
      creditService,
      creditQueryPort,
      tenantAccessGuard,
      logger,
    });
    catalogPricingCenter = { catalogService, pricingService, meteringService };
  } else if (dbHandle && redisHandle) {
    const catalogPricingStore = opts.catalogPricingStore ?? createPgCatalogPricingStore(dbHandle.db);
    const catalogPricingCache =
      opts.catalogPricingCache ?? createRedisCatalogPricingCache(redisHandle.client, logger);
    const catalogService = createCatalogService({
      store: catalogPricingStore,
      cache: catalogPricingCache,
      logger,
      db: dbHandle.db,
    });
    const pricingService = createPricingService({
      store: catalogPricingStore,
      cache: catalogPricingCache,
      logger,
      db: dbHandle.db,
    });
    const meteringService = createMeteringService({
      pricingService,
      creditService,
      creditQueryPort,
      tenantAccessGuard: createPgTenantAccessGuard(dbHandle.db),
      logger,
    });
    catalogPricingCenter = { catalogService, pricingService, meteringService };
  }

  if (dbHandle) {
    const fileStore = createPgFileStore(dbHandle.db);
    const fileService = createFileService({
      fileStore,
      policyRegistry: filePolicyRegistry,
      storageRegistry,
      logger,
    });
    const fileQueryPort = createFileQueryPort({ fileStore, storageRegistry });
    fileCenter = {
      fileService,
      fileQueryPort,
      policyRegistry: filePolicyRegistry,
      storageRegistry,
      mockCos,
    };

    if (redisHandle) {
      let enterpriseRegistry = opts.enterpriseVerifyRegistry;
      if (!enterpriseRegistry) {
        enterpriseRegistry = createProviderRegistry<EnterpriseVerifyProviderPort>(
          env.KYB_ENTERPRISE_PROVIDER,
          '企业四要素核验',
        );
        enterpriseRegistry.register(
          env.KYB_ENTERPRISE_MODE === 'prod'
            ? createProdAliyunFourFactorAdapter({
                appCode: env.ALIYUN_KYB_APPCODE ?? '',
                endpoint: env.ALIYUN_KYB_ENDPOINT,
                logger,
              })
            : createMockAliyunFourFactorAdapter(),
        );
      }

      let mockHuiyanState: MockHuiyanState | undefined;
      let faceRegistry = opts.faceVerifyRegistry;
      if (!faceRegistry) {
        faceRegistry = createProviderRegistry<FaceVerifyProviderPort>(env.KYB_FACE_PROVIDER, '人脸核身');
        if (env.KYB_FACE_MODE === 'prod') {
          faceRegistry.register(
            createProdTencentHuiyanAdapter({
              secretId: env.TENCENT_HUIYAN_SECRET_ID ?? '',
              secretKey: env.TENCENT_HUIYAN_SECRET_KEY ?? '',
              ruleId: env.TENCENT_HUIYAN_RULE_ID ?? '',
              region: env.TENCENT_HUIYAN_REGION,
              logger,
            }),
          );
        } else {
          const mockFace = createMockTencentHuiyanAdapter();
          mockHuiyanState = mockFace.state;
          faceRegistry.register(mockFace.adapter);
        }
      }

      const kybStore = createPgKybStore(dbHandle.db);
      const faceSessionStore = createRedisFaceSessionStore(redisHandle.client);
      const purchases = createPgSubscriptionStore(dbHandle.db);
      const kybService = createKybService({
        kybStore,
        faceSessionStore,
        enterpriseRegistry,
        faceRegistry,
        fileQueryPort,
        hasEligiblePurchase: async tenantId => orderQueryPort.hasPaidOrder(tenantId, {
          minOriginalAmountMicros: 1,
          paymentStatuses: ['PAID', 'PARTIAL_REFUNDED', 'REFUNDED'],
          retainedRefundIds: await purchases.listRetainedRefundIds(tenantId),
        }),
        smsService,
        lock,
        env,
        logger,
      });
      const kybAdminService = createKybAdminService({ kybStore, fileQueryPort, lock });
      const kybQueryPort = createKybQueryPort(kybStore);
      kybCenter = { kybService, kybAdminService, kybQueryPort, mockHuiyanState };

      filePolicyRegistry.register({
        bizDomain: 'model_runtime',
        bizScene: 'generated_media',
        allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'video/webm'],
        maxSizeBytes: 300 * 1024 * 1024,
        accessLevel: 'PRIVATE',
        uploadMode: 'SERVER_ONLY',
      });
      filePolicyRegistry.register({
        bizDomain: 'model_runtime',
        bizScene: 'generated_audio',
        allowedMimeTypes: ['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/opus', 'audio/flac', 'audio/pcm'],
        maxSizeBytes: 100 * 1024 * 1024,
        accessLevel: 'PRIVATE',
        uploadMode: 'SERVER_ONLY',
      });
      filePolicyRegistry.register({
        bizDomain: 'kb',
        bizScene: 'document',
        allowedMimeTypes: [
          'application/pdf',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'text/csv',
          'text/markdown',
          'text/plain',
        ],
        maxSizeBytes: 50 * 1024 * 1024,
        accessLevel: 'PRIVATE',
        uploadMode: 'CLIENT_PRESIGN',
        requiredPermissions: ['kb.manage', 'admin.kb.manage'],
        readPermission: 'kb.manage',
      });
      filePolicyRegistry.register({
        bizDomain: 'kb',
        bizScene: 'image',
        allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
        maxSizeBytes: 20 * 1024 * 1024,
        accessLevel: 'PRIVATE',
        uploadMode: 'CLIENT_PRESIGN',
        requiredPermissions: ['kb.manage', 'admin.kb.manage'],
        readPermission: 'kb.manage',
      });
      filePolicyRegistry.register({
        bizDomain: 'kb',
        bizScene: 'extracted_asset',
        allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
        maxSizeBytes: 20 * 1024 * 1024,
        accessLevel: 'PRIVATE',
        uploadMode: 'SERVER_ONLY',
      });
      registerAgentFileScenePolicies(filePolicyRegistry);
      registerAssetFileScenePolicies(filePolicyRegistry);
      registerGeoFileScenePolicies(filePolicyRegistry);

      // 979/978/977 全模态模型执行底座与控制面装配（真实 PG + Redis + 985 计费中心 + 993 COS）
      if (catalogPricingCenter) {
        const modelBillingPort = createModelBillingAdapter({
          pricingService: catalogPricingCenter.pricingService,
          meteringService: catalogPricingCenter.meteringService,
          calculateUsageMetering,
        });
        const modelFileResolver = createModelFileResolverAdapter({
          fileQueryPort,
        });
        const modelMediaStorage = createModelMediaStorageAdapter({
          fileService,
          fileQueryPort,
        });
        const modelRuntime = createModelRuntime({
          db: dbHandle.db,
          redis: redisHandle.client,
          credentialSecret: env.MODEL_CREDENTIAL_SECRET,
          webhookBaseUrl: env.MODEL_RUNTIME_WEBHOOK_BASE_URL,
          ssrfOptions: { allowHttpForLocalMock: env.NODE_ENV !== 'production' },
          billingPort: modelBillingPort,
          fileResolver: modelFileResolver,
          mediaStoragePort: modelMediaStorage,
          asyncQueuePort: {
            async enqueuePollJob(input) {
              if (!ownedQueueRegistry) return;
              await ownedQueueRegistry.enqueue(
                JOB_QUEUES.ASYNC_WORKLOAD,
                ASYNC_WORKLOAD_JOB_NAMES.MODEL_ASYNC_POLL,
                {
                  traceId: input.traceId,
                  tenantId: input.tenantId,
                  idempotencyKey: `poll:${input.jobId}`,
                  deliveryId: buildFreshDeliveryId(),
                  triggerSource: 'event',
                  payload: { jobId: input.jobId },
                },
                { delayMs: input.delayMs, priority: input.priority ?? 5, attempts: 1 },
              );
            },
          },
          protocolExecutor: opts.modelProtocolExecutor,
          l1TtlMs: env.MODEL_RUNTIME_L1_TTL_MS,
          openCatalogPrimaryUrl: env.MODEL_OPEN_CATALOG_URL,
          openCatalogMirrorUrl: env.MODEL_OPEN_CATALOG_MIRROR_URL || undefined,
          openCatalogFetch: opts.openCatalogFetch,
        });
        const gatewayService = createModelGatewayService({
          db: dbHandle.db,
          credentialSecret: env.MODEL_CREDENTIAL_SECRET,
          pricingService: catalogPricingCenter.pricingService,
          runtimeClient: modelRuntime.client,
          configCache: modelRuntime.configCache,
          circuitBreaker: modelRuntime.circuitBreaker,
          fileQueryPort,
          countBoundAgentsByProfile: () =>
            withPlatformAdminTransaction(dbHandle.db, (tx) =>
              agentPresetRepository.countActivePresetsByModelProfileKeyPlatform(tx),
            ),
        });
        modelRuntimeCenter = {
          runtime: modelRuntime,
          client: modelRuntime.client,
          gatewayService,
        };
      }

      // 980 全域合规闸门与词库治理装配（真实 PG + Redis 版本热刷新 + 979 模型底座接入）
      const complianceSnapshotCache = createVersionedSnapshotCache({
        redis: redisHandle.client,
        loader: createPgComplianceSnapshotLoader(dbHandle.db),
        logger,
      });
      const defaultRewritePort = modelRuntimeCenter
        ? createModelRuntimeComplianceRewriteAdapter(modelRuntimeCenter.client)
        : undefined;
      const defaultSemanticReviewPort = modelRuntimeCenter
        ? createModelRuntimeSemanticReviewAdapter(modelRuntimeCenter.client)
        : undefined;
      const defaultCandidateScorer = modelRuntimeCenter
        ? createModelRuntimeCandidateScorerAdapter(modelRuntimeCenter.client)
        : undefined;
      const complianceGuardService = createComplianceGuardService({
        snapshotCache: complianceSnapshotCache,
        logger,
        rewritePort: opts.complianceRewritePort ?? defaultRewritePort,
        semanticReviewPort: opts.complianceSemanticReviewPort ?? defaultSemanticReviewPort,
        auditSink: createPgComplianceAuditSink(dbHandle.db, logger),
        candidateRecorder: createPgComplianceCandidateRecorder(dbHandle.db, logger),
      });
      const complianceAdminService = createComplianceAdminService({
        db: dbHandle.db,
        snapshotCache: complianceSnapshotCache,
        fileQueryPort,
      });
      const complianceMerchantService = createComplianceMerchantService({
        db: dbHandle.db,
        snapshotCache: complianceSnapshotCache,
        guardService: complianceGuardService,
        fileQueryPort,
        candidateScorer: opts.complianceCandidateScorer ?? defaultCandidateScorer,
        logger,
      });
      complianceCenter = {
        adminService: complianceAdminService,
        merchantService: complianceMerchantService,
        guardService: complianceGuardService,
        snapshotCache: complianceSnapshotCache,
      };
    }

    if (catalogPricingCenter) {
      const subStore = createPgSubscriptionStore(dbHandle.db);
      const tenantEntitlementPort = createPgTenantEntitlementPort(dbHandle.db);
      const storeSubscriptionPort = createPgStoreSubscriptionPort(dbHandle.db, storeMemberProxy);
      const teamSubscriptionPort = createPgTeamSubscriptionPort(dbHandle.db);

      const entitlementSync = createEntitlementSyncService({
        subStore,
        tenantEntitlementPort,
        storeSubscriptionPort,
        teamSubscriptionPort,
      });
      const subscriptionOrderService = createSubscriptionOrderService({
        subStore,
        catalogService: catalogPricingCenter.catalogService,
        orderService,
        orderQueryPort,
        tenantEntitlementPort,
        entitlementSync,
      });
      const refundPlanService = createRefundPlanService({
        db: dbHandle.db,
        subStore,
        entitlementSync,
        logger,
        refundService,
        creditService,
      });
      const subscriptionRefundService = createSubscriptionRefundService({
        refundPlanService,
        subStore,
        orderService,
        refundService,
        creditService,
        creditQueryPort,
        entitlementSync,
        logger,
      });
      const fulfillmentDeps = {
        subStore,
        creditService,
        entitlementSync,
        logger,
      };
      registerSubscriptionFulfillmentHandlers(orderFulfillmentRegistry, {
        ...fulfillmentDeps,
        beforeRefundCreate: subscriptionRefundService.beforeRefundCreate,
        onOrderRefunded: subscriptionRefundService.onOrderRefunded,
        onOrderRefundFailed: subscriptionRefundService.onOrderRefundFailed,
      });
      const subscriptionManualService = createSubscriptionManualService({
        ...fulfillmentDeps,
        catalogService: catalogPricingCenter.catalogService,
      });
      subscriptionCenter = {
        orderService: subscriptionOrderService,
        refundService: subscriptionRefundService,
        refundPlanService,
        manualService: subscriptionManualService,
        entitlementSync,
      };
    }
  }

  let ownedQueueRegistry: BullMqQueueRegistry | undefined;
  let jobControl: JobControlPort | undefined = opts.jobControl;
  if (!jobControl && env.REDIS_URL) {
    ownedQueueRegistry = createBullMqQueueRegistry({
      redisUrl: env.REDIS_URL,
      logger,
      prefix: opts.bullmqPrefix,
    });
    jobControl = ownedQueueRegistry;
  }

  let kbCenter:
    | {
        managementService: KbManagementService;
        searchService: KbSearchService;
        assetService: KbAssetService;
        reindexService: KbReindexService;
      }
    | undefined;
  if (dbHandle && redisHandle && catalogPricingCenter && fileCenter && modelRuntimeCenter && ownedQueueRegistry) {
    const kbTokenizer = createJiebaTokenizer();
    kbCenter = {
      managementService: createKbManagementService({
        db: dbHandle.db,
        jobQueue: ownedQueueRegistry,
        fileService: fileCenter.fileService,
        fileQueryPort: fileCenter.fileQueryPort,
        modelRuntime: modelRuntimeCenter.client,
        meteringService: catalogPricingCenter.meteringService,
        tokenizer: kbTokenizer,
        logger,
      }),
      searchService: createKbSearchService({
        db: dbHandle.db,
        modelRuntime: modelRuntimeCenter.client,
        tokenizer: kbTokenizer,
        logger,
        checkCreditBalance: async (ctx, minCredits) => {
          const summary = await creditQueryPort.getSpendableSummary(ctx);
          if (summary.status === 'FROZEN') {
            throw AppError.of({
              code: 'CREDIT_ACCOUNT_FROZEN',
              httpStatus: 403,
              message: '积分账户已冻结，暂无法执行提问测试',
              action: 'TOPUP_CREDITS',
            });
          }
          if (summary.spendableNetAvailablePoints < minCredits) {
            throw AppError.of({
              code: 'BILLING_INSUFFICIENT_CREDITS',
              httpStatus: 402,
              message: '当前算力积分不足，请先充值后再进行提问测试',
              action: 'TOPUP_CREDITS',
            });
          }
        },
      }),
      assetService: createKbAssetService({
        db: dbHandle.db,
        fileService: fileCenter.fileService,
      }),
      reindexService: createKbReindexService({
        db: dbHandle.db,
        redis: redisHandle.client,
        modelRuntime: modelRuntimeCenter.client,
        jobQueue: ownedQueueRegistry,
        logger,
      }),
    };
  }

  const trustProxy = resolveTrustProxy(env);
  const app = Fastify({
    loggerInstance: logger as unknown as FastifyBaseLogger,
    trustProxy,
  });

  const opsAlertClient = createWecomOpsAlertClient({
    webhookUrl: env.OPS_ALERT_WECOM_WEBHOOK_URL,
    envLabel: env.OPS_ALERT_ENV_LABEL ?? env.NODE_ENV,
    defaultDedupSeconds: env.OPS_ALERT_DEDUP_SECONDS,
    dedupStore: redisHandle ? createRedisOpsAlertDedupStore(redisHandle.client) : undefined,
    logger,
  });
  const publicRateLimiter = redisHandle ? createRedisRateLimiter(redisHandle.client) : undefined;
  const publicRateLimitEnabled = resolveRateLimitEnabled(env);

  app.decorate('orderCenter', {
    orderService,
    refundService,
    orderQueryPort,
    fulfillmentRegistry: orderFulfillmentRegistry,
    channelRegistry,
    mockWechatState,
  });
  app.decorate('creditCenter', {
    creditService,
    creditQueryPort,
    creditGate,
  });
  if (fileCenter) app.decorate('fileCenter', fileCenter);
  if (kybCenter) app.decorate('kybCenter', kybCenter);
  if (catalogPricingCenter) app.decorate('catalogPricingCenter', catalogPricingCenter);
  if (subscriptionCenter) app.decorate('subscriptionCenter', subscriptionCenter);
  if (complianceCenter) app.decorate('complianceCenter', complianceCenter);
  if (modelRuntimeCenter) app.decorate('modelRuntimeCenter', modelRuntimeCenter);
  if (jobControl) app.decorate('jobControl', jobControl);

  let isShuttingDown = false;
  let agentSseHub: AgentSseStreamHub | undefined;
  let sharedAgentService: ReturnType<typeof createMerchantAgentService> | undefined;
  let sharedAgentHitlService: ReturnType<typeof createAgentHitlService> | undefined;
  const allowedOrigins = (env.CORS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const corsOrigin =
    env.NODE_ENV === 'production'
      ? allowedOrigins.length > 0
        ? allowedOrigins
        : false
      : true;

  await app.register(cors, {
    origin: corsOrigin,
    credentials: true,
    exposedHeaders: [MERCHANT_CONTEXT_HEADER],
  });
  await app.register(cookie, { secret: env.COOKIE_SECRET });
  // 限制单帧最大 512 KiB（远大于 HandsResultPayloadSchema.output 200K 上限，防止单连接超大包体 OOM）
  await app.register(websocket, { options: { maxPayload: 512 * 1024 } });

  // Feature 935：初始化桌面端服务、跨实例 RPC 网关与 WSS 网关（挂载在根 app 避免 /api/v1/merchant 前缀污染）
  const desktopInstanceId = process.env.HOSTNAME ?? `api-${process.pid}`;
  let desktopService: ReturnType<typeof createDesktopService> | undefined;
  let desktopAssetSyncServiceRef: DesktopAssetSyncService | undefined;
  let adminDesktopService: ReturnType<typeof createAdminDesktopService> | undefined;
  let geoModule: GeoModule | undefined;
  let sharedViralModule: ViralModule | undefined;
  let geoLeadIngestPort: import('@lingshu/core-domains/lead').LeadIngestPort | undefined;
  let desktopHandsGateway: Awaited<ReturnType<typeof createRedisDesktopHandsGateway>> | undefined;
  let desktopWssGateway: Awaited<ReturnType<typeof registerDesktopWssGateway>> | undefined;
  let desktopRpcSub: RedisHandle['client'] | undefined;
  let desktopWssSub: RedisHandle['client'] | undefined;
  if (dbHandle && redisHandle) {
    const enqueueGeoDesktopSettled = ownedQueueRegistry
      ? async (payload: {
          readonly tenantId: import('@lingshu/shared').TenantId;
          readonly desktopExecutionId?: string;
          readonly probeResultId?: string;
          readonly terminalClass: string;
          readonly evidence?: Record<string, unknown>;
          readonly publishedUrl?: string | null;
          readonly draftSaved?: boolean;
        }) => {
          const dedupSuffix = payload.probeResultId ?? payload.desktopExecutionId ?? Date.now();
          const idempotencyKey = `geo_settled_${payload.tenantId}_${dedupSuffix}_${payload.terminalClass}`;
          await ownedQueueRegistry!.enqueue(
            JOB_QUEUES.ASYNC_WORKLOAD,
            ASYNC_WORKLOAD_JOB_NAMES.GEO_DESKTOP_EXEC_SETTLED,
            {
              tenantId: payload.tenantId,
              traceId: `geo_settled_${dedupSuffix}` as import('@lingshu/shared').TraceId,
              idempotencyKey,
              deliveryId: buildFreshDeliveryId(),
              triggerSource: 'event',
              payload: payload as unknown as Record<string, unknown>,
            },
          );
        }
      : undefined;
    const enqueueViralDesktopSettled = ownedQueueRegistry
      ? async (payload: {
          readonly tenantId: import('@lingshu/shared').TenantId;
          readonly desktopExecutionId: string;
          readonly publishItemId?: string;
          readonly actionCode?: string;
          readonly outcome: string;
          readonly publishedUrl?: string | null;
          readonly platformWorkId?: string | null;
          readonly evidenceFileIds?: readonly string[];
        }) => {
          const dedupSuffix = payload.publishItemId ?? payload.desktopExecutionId;
          await ownedQueueRegistry!.enqueue(
            JOB_QUEUES.ASYNC_WORKLOAD,
            ASYNC_WORKLOAD_JOB_NAMES.VIRAL_DESKTOP_EXEC_SETTLED,
            {
              tenantId: payload.tenantId,
              traceId: `viral_settled_${dedupSuffix}` as import('@lingshu/shared').TraceId,
              idempotencyKey: `viral_settled_${payload.tenantId}_${dedupSuffix}_${payload.outcome}`,
              deliveryId: buildFreshDeliveryId(),
              triggerSource: 'event',
              payload: payload as unknown as Record<string, unknown>,
            },
          );
        }
      : undefined;
    const enqueueCommentScanSettled = ownedQueueRegistry
      ? async (payload: {
          readonly tenantId: import('@lingshu/shared').TenantId;
          readonly desktopExecutionId: string;
          readonly succeeded: boolean;
          readonly riskCircuitOpen?: boolean;
          readonly workId?: string | null;
          readonly workTitle?: string | null;
          readonly workAuthorName?: string | null;
          readonly comments?: ReadonlyArray<Record<string, unknown>>;
          readonly failureReasonZh?: string;
        }) => {
          await ownedQueueRegistry!.enqueue(
            JOB_QUEUES.ASYNC_WORKLOAD,
            ASYNC_WORKLOAD_JOB_NAMES.COMMENT_SCAN_SETTLED,
            {
              tenantId: payload.tenantId,
              traceId: `comment_settled_${payload.desktopExecutionId}` as import('@lingshu/shared').TraceId,
              idempotencyKey: `comment_settled_${payload.tenantId}_${payload.desktopExecutionId}`,
              deliveryId: buildFreshDeliveryId(),
              triggerSource: 'event',
              payload: payload as unknown as Record<string, unknown>,
            },
          );
        }
      : undefined;
    const enqueueMapPoiReviewsSettled = ownedQueueRegistry
      ? async (payload: {
          readonly tenantId: import('@lingshu/shared').TenantId;
          readonly executionId: string;
          readonly snapshotId: string;
          readonly status: 'COMPLETED' | 'FAILED' | 'CANCELLED';
          readonly platform: 'dianping' | 'douyin';
          readonly result?: Record<string, unknown>;
          readonly errorMessage?: string;
        }) => {
          await ownedQueueRegistry!.enqueue(
            JOB_QUEUES.ASYNC_WORKLOAD,
            ASYNC_WORKLOAD_JOB_NAMES.MAP_POI_REVIEWS_SETTLED,
            {
              tenantId: payload.tenantId,
              traceId: `map_poi_settled_${payload.executionId}` as import('@lingshu/shared').TraceId,
              idempotencyKey: `map_poi_settled_${payload.tenantId}_${payload.executionId}`,
              deliveryId: buildFreshDeliveryId(),
              triggerSource: 'event',
              payload: payload as unknown as Record<string, unknown>,
            },
          );
        }
      : undefined;
    const signVerifyMediaUrl = async (cosKey: string, ttlSec: number): Promise<string | null> => {
      const signed = await storageRegistry.getDefault().presignDownload({
        objectKey: cosKey,
        expiresInSeconds: ttlSec,
      });
      return signed.downloadUrl;
    };
    desktopService = createDesktopService({
      db: dbHandle.db,
      redis: redisHandle.client,
      logger,
      instanceId: desktopInstanceId,
      enqueueGeoDesktopSettled,
      enqueueViralDesktopSettled,
      enqueueCommentScanSettled,
      enqueueMapPoiReviewsSettled,
    });
    adminDesktopService = createAdminDesktopService({
      db: dbHandle.db,
      redis: redisHandle.client,
      logger,
      enqueueGeoDesktopSettled,
      enqueueViralDesktopSettled,
      enqueueCommentScanSettled,
      enqueueMapPoiReviewsSettled,
    });
    desktopRpcSub = redisHandle.client.duplicate();
    desktopHandsGateway = await createRedisDesktopHandsGateway({
      callerInstanceId: desktopInstanceId,
      redis: redisHandle.client,
      pubSubSubscriber: desktopRpcSub,
      store: createPgDesktopHandsGatewayStore(dbHandle.db),
      logger,
    });
    desktopWssSub = redisHandle.client.duplicate();
    desktopWssGateway = await registerDesktopWssGateway(app, {
      instanceId: desktopInstanceId,
      db: dbHandle.db,
      redis: redisHandle.client,
      pubSubSubscriber: desktopWssSub,
      desktopService,
      logger,
      enqueueGeoDesktopSettled,
      enqueueViralDesktopSettled,
      enqueueCommentScanSettled,
      enqueueMapPoiReviewsSettled,
      signVerifyMediaUrl,
    });
    const viralDesktopDispatch = desktopHandsGateway
      ? createViralDesktopDispatchAdapter({
          db: dbHandle.db,
          redis: redisHandle.client,
          handsGateway: desktopHandsGateway,
          logger,
        })
      : undefined;
    if (complianceCenter) {
      sharedViralModule = createViralModule({
        db: dbHandle.db,
        creditQueryPort,
        complianceGuard: complianceCenter.guardService,
        assetVersion: async (tenantId) =>
          (await complianceCenter.snapshotCache.getSnapshot({ tenantId, channel: 'GENERAL' })).version,
        dispatchDesktopPublish: viralDesktopDispatch?.dispatchPublishExecution,
        cancelDesktopExecution: async (tenantId, desktopExecutionId, reason) => {
          if (!desktopHandsGateway) return;
          await desktopHandsGateway.sendCancel(
            {
              traceId: `viral_cancel_${desktopExecutionId}` as import('@lingshu/shared').TraceId,
              tenantId,
              userId: 'usr_system' as import('@lingshu/shared').UserId,
              role: 'tenant_owner',
            },
            { executionId: desktopExecutionId as never, reason },
          );
        },
        creditSettlement: catalogPricingCenter
          ? createViralMeteringSettlementAdapter({
              pricingService: catalogPricingCenter.pricingService,
              meteringService: catalogPricingCenter.meteringService,
            })
          : {
              async reserveHold(ctx, input) {
                const res = await creditService.holdCredits(ctx, {
                  meterKey: input.meterKey,
                  estimatedPoints: input.estimatedPoints,
                  bizRefId: input.idempotencyKey,
                  idempotencyKey: input.idempotencyKey,
                });
                return { holdId: res.holdId };
              },
              async settleHold(ctx, input) {
                await creditService.commitHold(ctx, {
                  holdId: input.holdId as import('@lingshu/shared').HoldId,
                  actualPoints: input.actualPoints,
                  costCnyMicros: 0,
                });
              },
              async releaseHold(ctx, input) {
                await creditService.releaseHold(ctx, {
                  holdId: input.holdId as import('@lingshu/shared').HoldId,
                  reason: input.reason,
                });
              },
            },
      });
      registerPublicDesktopViralRoutes(app, {
        desktopService,
        viral: sharedViralModule,
      });
    }
    let desktopAssetSyncService: DesktopAssetSyncService | undefined;
    if (dbHandle && redisHandle) {
      const assetQuoteDeps = {
        db: dbHandle.db,
        credit: creditQueryPort,
        pricing: catalogPricingCenter?.pricingService,
        models: modelRuntimeCenter ? createAssetModelBounds(modelRuntimeCenter.runtime) : undefined,
      };
      const assetIngestForDesktop = createAssetIngest(dbHandle.db, storageRegistry);
      const assetSubmitForDesktop = createAssetSubmission({
        ...assetQuoteDeps,
        logger,
        queue: ownedQueueRegistry,
      });
      desktopAssetSyncService = createDesktopAssetSyncService({
        db: dbHandle.db,
        redis: redisHandle.client,
        logger,
        assetIngest: assetIngestForDesktop,
        assetQuoteDeps,
        assetSubmitUnderstand: assetSubmitForDesktop,
        handsGateway: desktopHandsGateway,
        enqueueOpportunityAgg: ownedQueueRegistry
          ? async (payload) => {
              await ownedQueueRegistry.enqueue(
                JOB_QUEUES.ASYNC_WORKLOAD,
                ASYNC_WORKLOAD_JOB_NAMES.DESKTOP_ASSET_SYNC_OPPORTUNITY,
                {
                  traceId: IdFactory.trace(),
                  tenantId: payload.tenantId,
                  idempotencyKey: `desktop_sync_agg:${payload.tenantId}:${payload.storeKey}:${payload.generation}`,
                  deliveryId: `desktop_sync_agg:${payload.tenantId}:${payload.storeKey}:${payload.generation}`,
                  triggerSource: 'event',
                  payload,
                },
                {
                  delayMs: payload.delayMs,
                },
              );
            }
          : undefined,
      });
    }
    desktopAssetSyncServiceRef = desktopAssetSyncService;
    const desktopReleaseService = createDesktopReleaseService({
      baseUrl: env.DESKTOP_RELEASE_BASE_URL,
      cacheTtlSeconds: env.DESKTOP_RELEASE_CACHE_TTL_SECONDS,
      allowHttpDownloadUrl: env.NODE_ENV !== 'production',
      redis: redisHandle.client,
    });
    await registerPublicDesktopRoutes(app, {
      signCode:(objectKey,contentLength)=>storageRegistry.getDefault().presignUpload({objectKey,contentLength,contentType:'image/png',expiresInSeconds:120}),
      desktopService,
      desktopAssetSyncService,
      desktopReleaseService,
      fileService: fileCenter?.fileService,
      fileQueryPort: fileCenter?.fileQueryPort,
    });
  }
  const otelTracer = createOtelGenAiTracer({
    serviceName: env.OTEL_SERVICE_NAME ?? 'lingshu-api',
    endpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT,
  });
  registerSecurityHeaders(app, {
    defaultFrameOptions: 'DENY',
    isProduction: env.NODE_ENV === 'production',
  });
  registerPublicRateLimit(app, {
    limiter: publicRateLimiter,
    enabled: publicRateLimitEnabled,
    logger,
  });
  registerErrorAndTraceHooks(app, {
    otelTracer,
    opsAlertClient,
    onServerErrorStatus: redisHandle
      ? async ({ statusCode, route, method, traceId }) => {
          const minuteBucket = Math.floor(Date.now() / 60_000);
          const key = RedisKeys.ops5xxMinute(minuteBucket);
          const count = await redisHandle.client.incr(key);
          if (count === 1) {
            await redisHandle.client.expire(key, 180);
          }
          if (count >= env.OPS_5XX_ALERT_THRESHOLD) {
            await opsAlertClient.notify({
              severity: 'WARN',
              fingerprint: 'api:5xx_spike',
              title: 'API 1 分钟 5xx 响应突增',
              module: 'apps/api',
              summary: `当前分钟窗口已累计 ${count} 次 5xx（阈值 ${env.OPS_5XX_ALERT_THRESHOLD}），最新触发：${method} ${route} (${statusCode})`,
              details: { count, threshold: env.OPS_5XX_ALERT_THRESHOLD, route, traceId },
              suggestion: '立即检索 api 错误日志并核查 PG/Redis 与外部上游依赖状态',
              dedupSeconds: env.OPS_ALERT_DEDUP_SECONDS,
            });
          }
        }
      : undefined,
  });

  // 健康探针：/healthz 与 /readyz
  app.get('/healthz', async (req) => ApiResult.ok({ status: 'ok' }, req.traceId));
  app.get('/readyz', async (req, reply) => {
    if (isShuttingDown) {
      return reply.status(503).send(ApiResult.ok({ status: 'draining' }, req.traceId));
    }
    const ready = opts.readinessCheck ? await opts.readinessCheck() : await checkInfraReadiness(dbHandle, redisHandle);
    return reply.status(ready ? 200 : 503).send(ApiResult.ok({ status: ready ? 'ready' : 'not_ready' }, req.traceId));
  });

  // 三域显式入口与 Path 物理隔离：merchant / admin / public
  await app.register(
    async (merchantApp) => {
      if (dbHandle && fileCenter) registerMerchantAssetRoutes(merchantApp, guards, createAssetService(dbHandle.db,
          modelRuntimeCenter?createAssetEncoder(modelRuntimeCenter.client):undefined, complianceCenter?.guardService),
        createAssetManagement(
          dbHandle.db,
          complianceCenter?.guardService,
          complianceCenter?.snapshotCache,
          async (tx, ctx, anchorPageIds) => {
            if (!geoModule) return;
            const slugs = await geoModule.anchorService.handleBlockedAssetInTx(
              tx,
              ctx,
              anchorPageIds as import('@lingshu/shared').GeoAnchorPageId[],
            );
            return () => geoModule!.anchorService.invalidatePublicAnchors(slugs);
          },
        ), fileCenter.storageRegistry, createAssetIngest(dbHandle.db,fileCenter.storageRegistry),
        createAssetQuote({db:dbHandle.db,credit:creditQueryPort,pricing:catalogPricingCenter?.pricingService,
          models:modelRuntimeCenter?createAssetModelBounds(modelRuntimeCenter.runtime):undefined}),
        createAssetSubmission({db:dbHandle.db,credit:creditQueryPort,pricing:catalogPricingCenter?.pricingService,
          models:modelRuntimeCenter?createAssetModelBounds(modelRuntimeCenter.runtime):undefined,logger,queue:ownedQueueRegistry}));
      registerMerchantAuthRoutes(merchantApp, { authService, guards, env });
      if (fileCenter) {
        registerMerchantFileRoutes(merchantApp, { fileService: fileCenter.fileService, guards });
      }
      if (kybCenter) {
        registerMerchantKybRoutes(merchantApp, { kybService: kybCenter.kybService, guards });
      } else {
        // 兼容未连真库的历史轻量测试对 /kyb/verification-check 门禁路由的验证
        merchantApp.get(
          '/kyb/verification-check',
          { preHandler: [guards.requireMerchantAuth({ requireKyb: true })] },
          async (req) => ApiResult.ok({ verified: true }, req.traceId),
        );
      }
      registerMerchantStoreRoutes(merchantApp, { storeService, guards });
      registerMerchantTeamRoutes(merchantApp, { teamService, inviteService, guards });
      registerMerchantOrderRoutes(merchantApp, { orderService, guards });
      registerMerchantCreditRoutes(merchantApp, { creditQueryPort, guards });
      if (catalogPricingCenter) {
        registerMerchantCatalogRoutes(merchantApp, {
          catalogService: catalogPricingCenter.catalogService,
          guards,
        });
      }
      if (subscriptionCenter) {
        registerMerchantSubscriptionRoutes(merchantApp, {
          subscriptionOrderService: subscriptionCenter.orderService,
          entitlementSync: subscriptionCenter.entitlementSync,
          guards,
        });
      }
      if (complianceCenter) {
        registerMerchantComplianceRoutes(merchantApp, {
          merchantService: complianceCenter.merchantService,
          guards,
        });
      }
      if (kbCenter) {
        registerMerchantKbRoutes(merchantApp, {
          managementService: kbCenter.managementService,
          searchService: kbCenter.searchService,
          assetService: kbCenter.assetService,
          guards,
        });
      }
      if (dbHandle && redisHandle && fileCenter) {
        const agentWorkerClient =
          opts.agentWorkerClient ??
          createAgentWorkerHttpClient({
            internalUrl: env.AGENT_WORKER_INTERNAL_URL,
            internalToken: env.AGENT_INTERNAL_TOKEN,
            logger,
          });
        const agentToolGovernanceRegistry =
          opts.agentToolGovernanceRegistry ?? new AgentToolGovernanceRegistry();
        registerSystemPackGovernanceSpecs(agentToolGovernanceRegistry);
        const agentPresetService = createAgentPresetService({
          db: dbHandle.db,
          redis: redisHandle.client,
        });
        const agentSkillService = createAgentSkillService({ db: dbHandle.db });
        const agentMemoryService = createAgentMemoryService({
          db: dbHandle.db,
          toolGovernanceRegistry: agentToolGovernanceRegistry,
        });
        const agentPresetResolver = createDbPresetResolverAdapter({ db: dbHandle.db });
        const webSearchProviderMode =
          process.env.WEB_SEARCH_PROVIDER ?? (env.NODE_ENV === 'production' ? 'disabled' : 'mock');
        const webSearchEnabled =
          webSearchProviderMode === 'mock' ||
          (webSearchProviderMode === 'bocha' && Boolean(process.env.BOCHA_API_KEY?.trim()));
        const handsDispatcher =
          opts.handsDispatcher ??
          (modelRuntimeCenter
            ? createModelAsyncHandsAdapter({ db: dbHandle.db, modelRuntime: modelRuntimeCenter.client })
            : undefined);
        const agentTurnControlService = createAgentTurnControlService({
          db: dbHandle.db,
          redis: redisHandle.client,
          creditService,
          creditQueryPort,
          meteringService: catalogPricingCenter?.meteringService,
          handsDispatcher,
          fileQueryPort: fileCenter.fileQueryPort,
          presetResolver: agentPresetResolver,
          modelRuntime: modelRuntimeCenter?.client,
          logger,
        });
        const merchantAgentService = createMerchantAgentService({
          db: dbHandle.db,
          redis: redisHandle.client,
          fileQueryPort: fileCenter.fileQueryPort,
          creditQueryPort,
          workerClient: agentWorkerClient,
          modelRuntime: modelRuntimeCenter?.client,
          webSearchEnabled,
          presetResolver: agentPresetResolver,
          resolvePresetVersion: agentPresetService.resolveVersionForNewSession,
          getPlanAgentPolicy: agentPresetService.getPlanAgentPolicy,
          cancelTurn: agentTurnControlService.cancelTurn,
          logger,
        });
        sharedAgentService = merchantAgentService;
        agentSseHub = createAgentSseStreamHub({
          redisUrl: env.REDIS_URL ?? 'redis://localhost:6379/0',
          maxConnections: env.AGENT_API_MAX_SSE_CONNECTIONS,
          logger,
        });
        registerMerchantAgentRoutes(merchantApp, {
          guards,
          agentService: merchantAgentService,
          sseHub: agentSseHub,
        });
        const agentReconcileService = createAgentReconcileService({
          db: dbHandle.db,
          redis: redisHandle.client,
          creditService,
          creditQueryPort,
          meteringService: catalogPricingCenter?.meteringService,
          logger,
        });
        registerMerchantAgentTurnRoutes(merchantApp, {
          guards,
          turnControlService: agentTurnControlService,
          reconcileService: agentReconcileService,
        });
        const agentDelegationService = createAgentDelegationService({
          db: dbHandle.db,
          redis: redisHandle.client,
          creditQueryPort,
        });
        const agentHandoffService = createAgentHandoffService({
          db: dbHandle.db,
          redis: redisHandle.client,
          creditQueryPort,
          modelRuntime: modelRuntimeCenter?.client,
        });
        registerMerchantAgentCollabRoutes(merchantApp, {
          guards,
          delegationService: agentDelegationService,
          handoffService: agentHandoffService,
        });
        const merchantCapability = createCapabilityModule({
          db: dbHandle.db,
          redis: redisHandle.client,
          pricingService: catalogPricingCenter?.pricingService,
          meteringService: catalogPricingCenter?.meteringService,
          creditQueryPort,
          workerClient: agentWorkerClient,
          logger,
        });
        const merchantLegal = createLegalApiModule({
          db: dbHandle.db,
          redis: redisHandle.client,
          credentialVault: merchantCapability.credentialVault,
          resilienceExecutor: merchantCapability.resilienceExecutor,
          fetchImpl: merchantCapability.fetchImpl,
          meteringService: catalogPricingCenter?.meteringService,
          creditQuery: creditQueryPort,
          fileStorage: fileCenter
            ? createLegalFileStorageAdapter({
                fileQueryPort: fileCenter.fileQueryPort,
                fileStore: createPgFileStore(dbHandle.db),
                storageRegistry: fileCenter.storageRegistry,
                logger,
              })
            : undefined,
          llm: modelRuntimeCenter
            ? createLegalLlmAdapter({ modelRuntime: modelRuntimeCenter.client, logger })
            : undefined,
          kbFallback: kbCenter
            ? createLegalOfficialKbFallbackAdapter({
                logger,
                async search({ tenantId, query, topK }) {
                  const res = await kbCenter.searchService.search(
                    {
                      tenantId,
                      userId: 'usr_system_legal' as import('@lingshu/shared').UserId,
                      role: 'tenant_owner',
                      traceId: `legal_kb_${Date.now()}` as import('@lingshu/shared').TraceId,
                    },
                    { query, topK, callerSource: 'agent_chat' },
                  );
                  return res.hits.map((h) => ({ title: h.documentTitle, content: h.content }));
                },
              })
            : undefined,
          compliancePort: complianceCenter
            ? {
                async checkText({ ctx, text, platform }) {
                  const channel =
                    platform === 'XHS' || platform === 'XIAOHONGSHU'
                      ? 'XIAOHONGSHU'
                      : platform === 'DOUYIN'
                        ? 'DOUYIN'
                        : platform === 'WECHAT'
                          ? 'WECHAT_MOMENTS'
                          : 'GENERAL';
                  const res = await complianceCenter.guardService.checkFields(ctx, {
                    text,
                    channel,
                  });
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
                      await complianceCenter.merchantService.createEntry(ctx, {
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
              }
            : undefined,
          queueRegistry: ownedQueueRegistry,
          logger,
        });
        registerMerchantLegalRoutes(merchantApp, { guards, legal: merchantLegal });
        const agentDossierService = createAgentDossierService({
          db: dbHandle.db,
          connectorService: merchantCapability.connectorService,
        });
        if (complianceCenter) {
          const viralModule = sharedViralModule;
          const agentHitlService = createAgentHitlService({
            db: dbHandle.db,
            redis: redisHandle.client,
            complianceGuard: complianceCenter.guardService,
            toolGovernanceRegistry: agentToolGovernanceRegistry,
            workerClient: agentWorkerClient,
            pricingService: catalogPricingCenter?.pricingService,
            creditQueryPort,
            creditService,
            handoffService: agentHandoffService,
            decideViralApproval: viralModule
              ? (ctx, input) => viralModule.publishService.decideApproval(ctx, input)
              : undefined,
            logger,
          });
          sharedAgentHitlService = agentHitlService;
          const agentMediaCancelService = createAgentMediaCancelService({
            db: dbHandle.db,
            redis: redisHandle.client,
            handsDispatcher,
          });
          registerMerchantAgentGovernanceRoutes(merchantApp, {
            guards,
            presetService: agentPresetService,
            dossierService: agentDossierService,
            hitlService: agentHitlService,
            skillService: agentSkillService,
            memoryService: agentMemoryService,
            mediaCancelService: agentMediaCancelService,
          });
        }
        registerMerchantCapabilityRoutes(merchantApp, {
          db: dbHandle.db,
          guards,
          capability: merchantCapability,
        });

        // Feature 946：主动托管服务、执行器、人事门店同事务联动与 REST 路由
        const proactiveCreditAdapter = createProactiveCreditQueryAdapter({
          db: dbHandle.db,
          creditQueryPort,
        });
        const proactiveRoutineService = createProactiveRoutineService({
          db: dbHandle.db,
          creditQueryPort: proactiveCreditAdapter,
        });
        proactiveRevocationImpl = proactiveRoutineService.revocationPort;
        const proactiveDesktopPort = createRedisDesktopStatusPort({
          db: dbHandle.db,
          redis: redisHandle.client,
        });
        const weatherIntelService = createWeatherIntelService({
          db: dbHandle.db,
          platformInvoker: merchantCapability.platformConnectorInvoker,
          logger,
        });
        const proactiveBriefAggregator = createProactiveBriefAggregator({
          db: dbHandle.db,
          creditQueryPort: proactiveCreditAdapter,
          desktopStatusPort: proactiveDesktopPort,
          weatherIntelService,
        });
        const proactiveProbeRunner = createProactiveProbeRunner({
          db: dbHandle.db,
          routineService: proactiveRoutineService,
          creditQueryPort: proactiveCreditAdapter,
          desktopStatusPort: proactiveDesktopPort,
        });
        let wecomNurtureRoutineTriggerFn:
          | ReturnType<typeof createWecomNurtureRoutineTrigger>
          | null = null;
        const proactiveRoutineExecutor = createProactiveRoutineExecutor({
          db: dbHandle.db,
          lock,
          routineService: proactiveRoutineService,
          creditQueryPort: proactiveCreditAdapter,
          briefAggregator: proactiveBriefAggregator,
          probeRunner: proactiveProbeRunner,
          customRoutineTurnDispatch: createPgCustomRoutineTurnDispatchAdapter({
            db: dbHandle.db,
            publishTurnWake: async (turnId) => {
              await redisHandle.client.publish(RedisKeys.agentTurnWakeChannel(), turnId);
            },
          }),
          wecomNurtureRoutineTrigger: async (input) => {
            if (!wecomNurtureRoutineTriggerFn) {
              return { summaryText: '企微养熟模块初始化中' };
            }
            return wecomNurtureRoutineTriggerFn(input);
          },
          geoPeriodicProbeTrigger: async ({ ctx, routine, windowKey }) => {
            if (!geoModule) throw new Error('GEO 模块尚未装配');
            const keywords = await geoModule.probeService.listKeywords(ctx);
            const activeIds = keywords.filter((k) => k.status === 'ACTIVE').map((k) => k.id as import('@lingshu/shared').GeoKeywordId);
            if (activeIds.length === 0) {
              return { reservedWords: 0, summaryText: '当前暂无活跃意图词，已跳过本次周期真探针' };
            }
            const res = await geoModule.probeService.triggerProbe(ctx, {
              probeMode: 'DESKTOP_REAL',
              keywordIds: activeIds,
              idempotencyKey: `routine_geo_probe:${routine.id}:${windowKey}`,
              triggerSource: 'PROACTIVE_ROUTINE',
            });
            return {
              probeRunId: res.probeRunId,
              reservedWords: res.reservedWords,
              summaryText: `已触发 ${res.reservedWords} 个意图词的桌面端三引擎周期真探针`,
            };
          },
          viralBenchmarkSweepTrigger: async ({ ctx }) => {
            const webSearch =
              process.env.WEB_SEARCH_PROVIDER === 'bocha' && process.env.BOCHA_API_KEY?.trim()
                ? createBochaWebSearchAdapter({
                    apiKey: process.env.BOCHA_API_KEY.trim(),
                    baseUrl: process.env.BOCHA_API_BASE_URL,
                    logger,
                  })
                : undefined;
            const dispatchAdapter = desktopHandsGateway
              ? createViralDesktopDispatchAdapter({
                  db: dbHandle.db,
                  redis: redisHandle.client,
                  handsGateway: desktopHandsGateway,
                  logger,
                })
              : undefined;
            const runSweep = createViralBenchmarkSweepExecutor({
              db: dbHandle.db,
              webSearchProvider: webSearch,
              dispatchBenchmarkSweep: dispatchAdapter?.dispatchBenchmarkSweep,
              logger,
            });
            return runSweep({ ctx });
          },
        });
        registerMerchantAgentRoutineRoutes(merchantApp, {
          guards,
          routineService: proactiveRoutineService,
          routineExecutor: proactiveRoutineExecutor,
        });

        // Feature 908：商家液态经营驾驶舱 REST 路由（/api/v1/merchant/dashboard/*）
        if (modelRuntimeCenter) {
          const dashboardSnapshotService = createDashboardSnapshotService({
            db: dbHandle.db,
            redis: redisHandle.client,
            logger,
          });
          const dashboardAskService = createDashboardAskService({
            db: dbHandle.db,
            modelRuntime: modelRuntimeCenter.client,
            logger,
          });
          const dashboardPinService = createDashboardPinService({
            db: dbHandle.db,
          });
          registerMerchantDashboardRoutes(merchantApp, {
            guards,
            snapshotService: dashboardSnapshotService,
            askService: dashboardAskService,
            pinService: dashboardPinService,
          });
        }

        // Feature 944：统一线索池与跨 Agent 线索交接总线 REST 路由
        const leadEventBus = createLeadDomainEventBus();
        // P1-2：订阅 944 归因迁移事件，异步入队重算受影响 931 作品的素材贡献与基因基线
        if (ownedQueueRegistry) {
          leadEventBus.onAttributionChanged(async (ev) => {
            await ownedQueueRegistry!.enqueue(
              JOB_QUEUES.ASYNC_WORKLOAD,
              ASYNC_WORKLOAD_JOB_NAMES.VIRAL_LEAD_ATTRIBUTION_RECALC,
              {
                tenantId: ev.tenantId,
                traceId: `viral_attr_${ev.leadId}` as import('@lingshu/shared').TraceId,
                idempotencyKey: `viral_attr_recalc:${ev.tenantId}:${ev.leadId}:${ev.occurredAtIso}`,
                deliveryId: buildFreshDeliveryId(),
                triggerSource: 'event',
                payload: {
                  tenantId: ev.tenantId,
                  storeId: ev.storeId,
                  leadId: ev.leadId,
                  affectedSourceObjectIds: [...ev.affectedSourceObjectIds],
                },
              },
            );
          });
        }
        const leadAttributionQueryPort = createLeadAttributionQueryService({ db: dbHandle.db });
        const leadManagementService = createLeadManagementService({
          db: dbHandle.db,
          eventBus: leadEventBus,
        });
        const leadHandoffBus = createLeadHandoffBusService({
          db: dbHandle.db,
          redis: redisHandle.client,
          creditQueryPort,
          handoffExecutor: agentHandoffService,
        });
        const leadIngestPort = createLeadIngestService({
          db: dbHandle.db,
          redis: redisHandle.client,
          handoffBus: leadHandoffBus,
          eventBus: leadEventBus,
        });
        registerMerchantLeadRoutes(merchantApp, {
          guards,
          leadIngestPort,
          leadHandoffBus,
          leadAttributionQueryPort,
          leadManagementService,
        });

        // Feature 924：公域评论区高意向线索挖掘与私域承接闭环路由（/api/v1/merchant/comment-mining/*）
        const commentSlotSelector = createDesktopSlotSelector({
          db: dbHandle.db,
          redis: redisHandle.client,
        });
        const commentCompliancePort = complianceCenter
          ? createCommentMiningComplianceAdapter(complianceCenter.guardService)
          : undefined;
        const commentBusinessContextPort = createCommentMiningBusinessContextAdapter({
          db: dbHandle.db,
          publicBaseUrl: process.env.GEO_PUBLIC_BASE_URL ?? 'https://geo.cyjhub.com',
        });
        const commentMiningService = createCommentMiningService({
          db: dbHandle.db,
          lock,
          slotSelector: commentSlotSelector,
          entitlementPort: {
            async getActivePlanCode(tenantId) {
              const sub = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
                commentSubRepo.findByTenant(tx, tenantId),
              );
              return sub?.planCode ?? 'TRIAL';
            },
          },
          creditPort: {
            async getAvailablePoints(tenantId) {
              const summary = await creditQueryPort.getAccountSummaryByTenantId(tenantId);
              return { availablePoints: summary.availablePoints };
            },
          },
          desktopDispatcher: createCommentMiningDesktopDispatcherAdapter({
            db: dbHandle.db,
            redis: redisHandle.client,
            slotSelector: commentSlotSelector,
            handsGateway: desktopHandsGateway,
          }),
          leadIngestPort,
          compliancePort: commentCompliancePort,
          businessContextPort: commentBusinessContextPort,
        });
        const prefillWaitBroker =
          desktopRpcSub && desktopHandsGateway
            ? createPrefillWaitBroker({
                pubSubSubscriber: desktopRpcSub,
                dispatchPrefillAction: async (ctx, input) => {
                  const slotsSnap = await commentSlotSelector.listEnrichedSlots(ctx);
                  const slot = slotsSnap.slots.find((s) => s.slotId === input.slotId);
                  if (!slot) throw SharedAppError.desktopOffline('目标桌面槽位当前不可用');
                  await desktopHandsGateway!.sendDispatch(ctx, {
                    executionId: input.executionId as unknown as AgentLedgerEntryId,
                    turnId: SharedIdFactory.agentTurn() as AgentTurnId,
                    toolName: 'comments.prefill_reply',
                    timeoutMs: 15_000,
                    idempotencyKey: `comment_prefill:${input.executionId}`,
                    args: {
                      ...input.args,
                      deviceId: slot.deviceId,
                      slotId: input.slotId,
                      actionCode: 'comments.prefill_reply',
                    },
                  });
                },
              })
            : undefined;
        registerMerchantCommentMiningRoutes(merchantApp, {
          guards,
          db: dbHandle.db,
          commentMiningService,
          slotSelector: commentSlotSelector,
          compliancePort: commentCompliancePort,
          prefillWaitBroker,
        });

        // Feature 923：地图拓客全闭环（B2B 官方地图找客与 C 端门店 POI 竞品雷达）
        const mapRadarModule = createMapRadarModule({
          db: dbHandle.db,
          redis: redisHandle.client,
          logger,
          leadDedupePort: leadManagementService,
          leadIngestPort,
          compliancePort: {
            async checkText(ctx, text) {
              if (!commentCompliancePort) return { passed: true };
              const res = await commentCompliancePort.checkAndRewritePublicReply(ctx, text);
              return { passed: res.passed, sanitizedText: res.finalText };
            },
          },
          creditQueryPort,
          slotSelector: commentSlotSelector,
          handsGateway: desktopHandsGateway,
          modelRuntime: modelRuntimeCenter?.client,
        });
        registerMerchantMapRoutes(merchantApp, { guards, ...mapRadarModule });

        // Feature 934：无官网 GEO 三明治获客系统三域路由与独立 SSR 实例（完整注入 980 合规、积分预检、935 派发与异步队列）
        geoLeadIngestPort = leadIngestPort;
        const geoComplianceCheck = complianceCenter
          ? createGeoComplianceAdapter(complianceCenter.guardService)
          : createPgGeoComplianceCheckPort({
              db: dbHandle.db,
              redis: redisHandle.client,
              logger,
            });
        const geoCreditPrecheck = createGeoCreditPrecheckAdapter(creditQueryPort);
        const geoDesktopDispatch = desktopHandsGateway
          ? createGeoDesktopDispatchAdapter({
              db: dbHandle.db,
              redis: redisHandle.client,
              handsGateway: desktopHandsGateway,
            })
          : undefined;
        const geoJobEnqueue = ownedQueueRegistry
          ? createGeoJobEnqueueAdapter(ownedQueueRegistry)
          : undefined;

        const search=process.env.WEB_SEARCH_PROVIDER==='bocha'&&process.env.BOCHA_API_KEY?.trim()
          ? createBochaWebSearchAdapter({apiKey:process.env.BOCHA_API_KEY.trim(),baseUrl:process.env.BOCHA_API_BASE_URL,logger})
          : env.NODE_ENV !== 'production' && process.env.WEB_SEARCH_PROVIDER !== 'disabled'
            ? createMockWebSearchAdapter()
            : undefined;
        const assetDistribution = createAssetDistribution({
          db: dbHandle.db,
          version: async (tenantId) =>
            complianceCenter?.snapshotCache
              ? (await complianceCenter.snapshotCache.getSnapshot({ tenantId, channel: 'GENERAL' })).version
              : 'v0',
        });
        geoModule = createGeoModule({
          assetPort: {
            async registerOrReleaseReference(ctx, input) {
              await assetDistribution.registerOrReleaseAssetReference(ctx.tenantId, ctx, input);
            },
            async syncReferencesInTx(tx, ctx, items, options) {
              await assetDistribution.syncAssetReferencesInTx(tx, ctx.tenantId, ctx, items, options);
            },
            async recordUsage(ctx, input) {
              await assetDistribution.recordAssetUsage(ctx.tenantId, ctx, { ...input, parentIds: [] });
            },
          },
          poiSearch: search,
          cloudSearch:search?{async searchPublicAnswers(query){
            const {items}=await search.search({query,limit:5});
            const citedUrls=items.map(({title,url})=>({title,url,domain:new URL(url).hostname}));
            return {citedUrls,citedDomains:[...new Set(citedUrls.map(c=>c.domain))],answerSummary:items.map(i=>i.title+' '+i.snippet).join('\n')};
          }}:undefined,
          db: dbHandle.db,
          redis: redisHandle.client,
          logger,
          publicBaseUrl: env.GEO_PUBLIC_BASE_URL,
          leadApiBaseUrl: env.GEO_PUBLIC_BASE_URL,
          trustProxy,
          leadAttributionQueryPort,
          complianceCheck: geoComplianceCheck,
          creditPrecheck: geoCreditPrecheck,
          creditDeduct: catalogPricingCenter
            ? createGeoMeteringCreditAdapter({
                pricingService: catalogPricingCenter.pricingService,
                meteringService: catalogPricingCenter.meteringService,
              })
            : createGeoCreditDeductAdapter(creditService),
          desktopDispatch: geoDesktopDispatch,
          jobEnqueue: geoJobEnqueue,
          contentRewriter: createModelGeoContentRewriter({
            modelRuntime: modelRuntimeCenter?.client,
          }),
          infoCardService: fileCenter
            ? createGeoInfoCardService({
                renderer: createResvgInfoCardRenderer(),
                ingestServerStream: (ctx, input) =>
                  fileCenter.fileService.ingestServerStream(ctx, {
                    bizDomain: input.bizDomain,
                    bizScene: input.bizScene,
                    fileName: input.fileName,
                    mimeType: input.mimeType,
                    stream: input.stream,
                    idempotencyKey: `geo_infocard:${ctx.tenantId}:${input.fileName}`,
                  }),
              })
            : undefined,
          fileQueryPort: fileCenter?.fileQueryPort,
        });
        registerMerchantTenantRoutes(merchantApp, {
          db: dbHandle.db,
          guards,
          publicCache: geoModule.publicCache,
          officialKbMountService,
        });
        if (sharedViralModule) {
          const routeViralDispatch = desktopHandsGateway
            ? createViralDesktopDispatchAdapter({
                db: dbHandle.db,
                redis: redisHandle.client,
                handsGateway: desktopHandsGateway,
                logger,
              })
            : undefined;
          const runRouteRadarSweep = createViralBenchmarkSweepExecutor({
            db: dbHandle.db,
            webSearchProvider: search,
            dispatchBenchmarkSweep: routeViralDispatch?.dispatchBenchmarkSweep,
            logger,
          });
          registerMerchantViralRoutes(merchantApp, {
            db: dbHandle.db,
            redis: redisHandle.client,
            guards,
            viral: sharedViralModule,
            queuePort: ownedQueueRegistry,
            getSpendablePoints: async (ctx) => {
              const summary = await creditQueryPort.getAccountSummary(ctx);
              return summary.signedNetAvailablePoints;
            },
            reserveRenderHold: catalogPricingCenter
              ? async (ctx, input) => {
                  const adapter = createViralMeteringSettlementAdapter({
                    pricingService: catalogPricingCenter!.pricingService,
                    meteringService: catalogPricingCenter!.meteringService,
                  });
                  return adapter.reserveHold(ctx, {
                    meterKey: 'viral.video_render',
                    estimatedPoints: input.estimatedPoints,
                    quantity: input.quantity ?? input.estimatedPoints,
                    idempotencyKey: input.idempotencyKey,
                  });
                }
              : async (ctx, input) => {
                  const res = await creditService.holdCredits(ctx, {
                    meterKey: 'viral.video_render',
                    estimatedPoints: input.estimatedPoints,
                    bizRefId: input.idempotencyKey,
                    idempotencyKey: input.idempotencyKey,
                  });
                  return { holdId: res.holdId };
                },
            triggerRadarSweep: async (ctx, storeId) => {
              await runRouteRadarSweep({ ctx, storeId });
            },
            triggerMetricsCollect: async (ctx, item) => {
              if (!routeViralDispatch) return;
              await routeViralDispatch.dispatchMetricsCollect(ctx.tenantId, {
                publishItemId: item.id as import('@lingshu/shared').ViralPublishItemId,
                storeId: item.storeId as import('@lingshu/shared').StoreId,
                accountSlotId: item.accountSlotId as import('@lingshu/shared').DesktopSlotId,
                platform: item.platform as import('@lingshu/shared').ViralPlatform,
                windowType: 'MANUAL',
              });
            },
          });
        }
        registerMerchantGeoRoutes(merchantApp, {
          publicBaseUrl: env.GEO_PUBLIC_BASE_URL,
          guards,
          redis: redisHandle.client,
          probeService: geoModule.probeService,
          anchorService: geoModule.anchorService,
          syndicateService: geoModule.syndicateService,
          mapPoiRadarService: mapRadarModule.poiRadarService,
          profileReader: geoModule.profileReader,
          getPublicationCode:async(tenantId,id)=>{
            const task=await withTenantTransaction(dbHandle.db,tenantId,tx=>desktopRepository.findLatestExecutionByLedgerId(tx,tenantId,id));
            const media=task?.humanVerifyMediaJson;
            if(!task||task.actionCode!=='wechat_mp.article'||task.status!=='NEED_HUMAN'||!media?.cosKey.startsWith(`tenants/${tenantId}/desktop/verify/${id}/`))return null;
            const ttl=Math.min(120,Math.floor((Date.parse(media.expiresAtIso)-Date.now())/1000));
            if(!(ttl>0))return null;
            const {downloadUrl}=await storageRegistry.getDefault().presignDownload({objectKey:media.cosKey,expiresInSeconds:ttl});
            return {downloadUrl,expiresAtIso:media.expiresAtIso};
          },
          sendRefreshVerifyMedia: async (tenantId, executionId) => {
            const exec = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
              desktopRepository.findLatestExecutionByLedgerId(tx, tenantId, executionId),
            );
            if (!exec||exec.status!=='NEED_HUMAN'||exec.actionCode!=='wechat_mp.article')throw GeoRequestError.desktopOffline('当前没有待验证的群发任务');
            const onlineRaw = await redisHandle.client.get(RedisKeys.desktopOnline(tenantId, exec.deviceId));
            if (!onlineRaw)throw GeoRequestError.desktopOffline();
            let instanceId: string | undefined;
            try {
              instanceId = (JSON.parse(onlineRaw) as { instanceId?: string }).instanceId;
            } catch {throw GeoRequestError.desktopOffline()}
            if (!instanceId)throw GeoRequestError.desktopOffline();
            await redisHandle.client.publish(
              RedisKeys.desktopInstanceChannel(instanceId),
              JSON.stringify({
                kind: 'REFRESH_VERIFY_MEDIA',
                tenantId,
                deviceId: exec.deviceId,
                payload: { executionId },
              }),
            );
          },
        });

        // Feature 935：桌面端设备/槽位管理 REST 路由（复用根级已初始化的 desktopService 与 desktopHandsGateway）
        if (desktopService && desktopHandsGateway) {
          const gw = desktopHandsGateway;
          await registerMerchantDesktopRoutes(merchantApp, {
            guards,
            desktopService,
            desktopAssetSyncService: desktopAssetSyncServiceRef,
            cancelExecution: (ctx, executionId, reason) =>
              gw.sendCancel(ctx, { executionId: executionId as never, reason }),
          });
        }

        // Feature 930：企微官方接入、活码归因与私域中心 (/api/v1/merchant/scrm/*)
        if (ownedQueueRegistry && geoLeadIngestPort) {
          const wecomLock = createRedisLock(redisHandle.client, logger);
          const getTenantPlanCode = async (ctx: import('@lingshu/shared').TenantContext) => {
            const sub = await withTenantTransaction(dbHandle.db, ctx.tenantId, (tx) =>
              subscriptionRepository.findByTenant(tx, ctx.tenantId),
            );
            return (sub?.planCode ?? 'TRIAL') as import('@lingshu/shared').PlanCode;
          };
          const wecomCoordinator = createRedisAgentCoordinator(redisHandle.client);
          const wecomAssetSearchPort =
            fileCenter
              ? {
                  async searchStorePhotos(
                    ctx: import('@lingshu/shared').TenantContext,
                    input: { readonly storeId: import('@lingshu/shared').StoreId; readonly query: string; readonly limit?: number },
                  ) {
                    const items = await assetDistribution.searchAssetsForSystem(
                      ctx.tenantId,
                      input.storeId,
                      input.query,
                      input.limit ?? 4,
                    );
                    return items.map((it) => ({
                      assetId: it.assetId,
                      title: it.title,
                      storageKey: `${ctx.tenantId}::${it.fileId}`,
                    }));
                  },
                  async resolveAssetsForWecomDispatch(
                    ctx: import('@lingshu/shared').TenantContext,
                    tenantId: import('@lingshu/shared').TenantId,
                    storeId: import('@lingshu/shared').StoreId | null,
                    assetIds: readonly import('@lingshu/shared').AssetId[],
                  ) {
                    return assetDistribution.resolveAssetsForWecomDispatch(ctx, tenantId, storeId, assetIds);
                  },
                  async searchSidebarAssets(
                    tenantId: import('@lingshu/shared').TenantId,
                    range: import('@lingshu/shared').StoreId | null | undefined,
                    query?: { readonly q?: string; readonly limit?: number },
                  ) {
                    return assetDistribution.searchSidebarAssets(tenantId, range, query);
                  },
                  async downloadAssetBuffer(
                    storageKey: string,
                    providerCode?: import('@lingshu/shared').StorageProviderCode,
                    mimeType?: string,
                  ) {
                    const sep = storageKey.indexOf('::');
                    if (sep > 0) {
                      const tid = storageKey.slice(0, sep) as import('@lingshu/shared').TenantId;
                      const fileId = storageKey.slice(sep + 2) as import('@lingshu/shared').FileId;
                      const res = await fileCenter.fileQueryPort.getObjectBuffer(tid, fileId);
                      return { buffer: res.buffer, filename: resolveAssetFilenameByMime(fileId, mimeType) };
                    }
                    const storage = providerCode
                      ? fileCenter.storageRegistry.get(providerCode)
                      : fileCenter.storageRegistry.getDefault();
                    const buffer = await storage.getObjectBuffer(storageKey);
                    return { buffer, filename: resolveAssetFilenameByMime(storageKey, mimeType) };
                  },
                }
              : undefined;
          const wecomModelPort = modelRuntimeCenter
            ? ({
                async transcribeSpeech() {
                  throw GeoRequestError.of({ code: 'SYS_INTERNAL_ERROR', httpStatus: 501, message: 'API 侧不直接执行语音转写' });
                },
                async describeImage() {
                  throw GeoRequestError.of({ code: 'SYS_INTERNAL_ERROR', httpStatus: 501, message: 'API 侧不直接执行图片理解' });
                },
                async generateKfReply() {
                  throw GeoRequestError.of({ code: 'SYS_INTERNAL_ERROR', httpStatus: 501, message: 'API 侧不直接执行客服回复' });
                },
                async extractLeadEnrichment() {
                  throw GeoRequestError.of({ code: 'SYS_INTERNAL_ERROR', httpStatus: 501, message: 'API 侧不直接执行意向抽取' });
                },
                ...createWecomModelNurtureAdapter(modelRuntimeCenter.client),
              } satisfies import('@lingshu/core-domains/wecom').WecomModelPort)
            : undefined;
          const wecomMod = createWecomApiModule({
            db: dbHandle.db,
            redis: redisHandle.client,
            lock: wecomLock,
            jobQueue: ownedQueueRegistry,
            leadIngestPort: geoLeadIngestPort,
            getTenantPlanCode,
            creditQuery: creditQueryPort,
            meteringService: catalogPricingCenter?.meteringService,
            complianceGuard: complianceCenter?.guardService,
            modelPort: wecomModelPort,
            assetSearchPort: wecomAssetSearchPort,
            hitlSyncPort: createWecomHitlSyncAdapter({ coordinator: wecomCoordinator }),
            leadEventBus,
            brandCardPort: geoModule.anchorService,
            resolveAssetForPublicWecomProxy: assetDistribution
              ? (tenantId, assetId) => assetDistribution.resolveAssetForPublicWecomProxy(tenantId, assetId)
              : undefined,
            signShortStorageUrl: fileCenter
              ? async ({ providerCode, storageKey, expiresInSeconds }) => {
                  const storage = providerCode
                    ? fileCenter.storageRegistry.get(providerCode)
                    : fileCenter.storageRegistry.getDefault();
                  const { downloadUrl } = await storage.presignDownload({
                    objectKey: storageKey,
                    expiresInSeconds,
                  });
                  return downloadUrl;
                }
              : undefined,
            kbSearchPort: kbCenter
              ? {
                  async search(ctx, input) {
                    const res = await kbCenter.searchService.search(ctx, {
                      query: input.query,
                      storeId: input.storeId,
                      topK: input.topK ?? 3,
                      callerSource: 'wecom_cs',
                    });
                    return res.hits.map((h) => ({
                      chunkId: h.parentChunkId,
                      title: h.documentTitle,
                      content: h.content,
                    }));
                  },
                }
              : undefined,
            onToggleHealthRoutine: async (ctx, enabled) => {
              const { items: existingList } = await proactiveRoutineService.listRoutines(ctx, 'ALL');
              const existing = existingList.find((r) => r.routineType === 'WECOM_GROUP_HEALTH_PATROL');
              if (enabled) {
                if (existing) {
                  if (existing.status !== 'ACTIVE') {
                    await proactiveRoutineService.resumeRoutine(ctx, existing.id);
                  }
                } else {
                  await proactiveRoutineService.createRoutine(ctx, {
                    routineType: 'WECOM_GROUP_HEALTH_PATROL',
                    name: '企微客户群每日健康巡检',
                    scope: 'TENANT',
                    storeId: null,
                    recipientPolicy: 'SCOPE_MANAGERS',
                    scheduleConfig: { cadence: 'DAILY', timeHm: '09:00' },
                  });
                }
              } else {
                await withTenantTransaction(dbHandle.db, ctx.tenantId, (tx) =>
                  proactiveRoutineService.pauseRoutinesByTypesForSystem(
                    tx,
                    ctx.tenantId,
                    ['WECOM_GROUP_HEALTH_PATROL'],
                    '商家在私域中心关闭客户群每日健康巡检',
                  ),
                );
              }
            },
            sidebarCnameTarget: env.WECOM_SIDEBAR_CNAME_TARGET,
            sidebarStateSecret: env.WECOM_SIDEBAR_STATE_SECRET,
            publicMediaSecret: env.WECOM_PUBLIC_MEDIA_SECRET,
            publicMediaBaseUrl: env.WECOM_PUBLIC_MEDIA_BASE_URL,
            geoPublicBaseUrl: env.GEO_PUBLIC_BASE_URL,
            isProduction: env.NODE_ENV === 'production',
            geoAnchor: geoModule.anchorService,
            viralRadar: sharedViralModule?.radarService,
            kbFeedbackPort: kbCenter
              ? {
                  async submitQaBatch(ctx, input) {
                    const { ownKbs } = await kbCenter.managementService.listMerchantKbs(ctx);
                    const storeKbs = ownKbs.filter((k) => k.scope === 'STORE_SCOPED' && (!input.storeId || k.storeId === input.storeId));
                    const globalKbs = ownKbs.filter((k) => k.scope === 'TENANT_GLOBAL');
                    const chosen =
                      ctx.role === 'store_manager'
                        ? storeKbs[0]
                        : (storeKbs[0] ?? globalKbs[0]);
                    if (!chosen) {
                      throw GeoRequestError.of({
                        code: 'KB_NOT_FOUND',
                        httpStatus: 404,
                        message: '当前暂无可写入的知识库，请先创建门店或品牌知识库',
                      });
                    }
                    const doc = await kbCenter.managementService.submitQaBatch(ctx, chosen.id as import('@lingshu/shared').KbId, {
                      title: `私域盲区反哺_${new Date().toISOString().slice(0, 10)}`,
                      items: input.items.map((it) => ({
                        question: it.question,
                        answer: it.answer,
                        similarQuestions: [],
                        attachmentFileIds: [],
                      })),
                      sourceChannel: input.sourceChannel,
                    });
                    return { id: doc.id };
                  },
                }
              : undefined,
            complianceChecker: complianceCenter
              ? {
                  async checkWelcomeText(ctx, text) {
                    const res = await complianceCenter.guardService.checkFields(ctx, {
                      text,
                      channel: 'WECHAT_PRIVATE',
                      scene: 'private_assist',
                      aiDisclosureIncluded: true,
                    });
                    const blocked = res.decision === 'BLOCK' || res.decision === 'WARN';
                    return {
                      blocked,
                      reason: blocked ? '文案触发合规限制或警告，请修改后再保存' : undefined,
                    };
                  },
                }
              : undefined,
            logger,
          });
          if (wecomMod.wakeupService && wecomMod.momentsService && wecomMod.feedbackService) {
            wecomNurtureRoutineTriggerFn = createWecomNurtureRoutineTrigger({
              wakeupService: wecomMod.wakeupService,
              momentsService: wecomMod.momentsService,
              feedbackService: wecomMod.feedbackService,
              groupHealthService: wecomMod.groupHealthService,
            });
          }
          registerWecomScrmRoutes(merchantApp, {
            db: dbHandle.db,
            guards,
            connectionService: wecomMod.connectionService,
            rulesService: wecomMod.rulesService,
            channelEntryService: wecomMod.channelEntryService,
            handoffMuteService: wecomMod.handoffMuteService,
            getTenantPlanCode,
          });
          if (wecomMod.wakeupService && wecomMod.momentsService && wecomMod.feedbackService) {
            registerWecomNurtureRoutes(merchantApp, {
              db: dbHandle.db,
              guards,
              contactSyncService: wecomMod.contactSyncService,
              wakeupService: wecomMod.wakeupService,
              momentsService: wecomMod.momentsService,
              feedbackService: wecomMod.feedbackService,
              getTenantPlanCode,
              signShortStorageUrl: fileCenter
                ? async ({ providerCode, storageKey, expiresInSeconds }) => {
                    const storage = providerCode
                      ? fileCenter.storageRegistry.get(providerCode)
                      : fileCenter.storageRegistry.getDefault();
                    const { downloadUrl } = await storage.presignDownload({
                      objectKey: storageKey,
                      expiresInSeconds,
                    });
                    return downloadUrl;
                  }
                : undefined,
              syncNurtureRoutines: async (ctx, input) => {
                const specs: Array<{
                  readonly enabled: boolean | undefined;
                  readonly routineType: 'WECOM_WAKEUP_SCAN' | 'WECOM_MOMENTS_SCHEDULE';
                  readonly name: string;
                  readonly scheduleConfig: {
                    readonly cadence: 'DAILY' | 'WEEKLY';
                    readonly dayOfWeek?: number;
                    readonly timeHm: string;
                  };
                }> = [
                  {
                    enabled: input.autoWakeupEnabled,
                    routineType: 'WECOM_WAKEUP_SCAN',
                    name: '企微沉默客户每日唤醒巡检',
                    scheduleConfig: { cadence: 'DAILY', timeHm: '10:00' },
                  },
                  {
                    enabled: input.autoMomentsEnabled,
                    routineType: 'WECOM_MOMENTS_SCHEDULE',
                    name: '企微合规朋友圈每周自动排期',
                    scheduleConfig: { cadence: 'WEEKLY', dayOfWeek: 1, timeHm: '10:00' },
                  },
                ];
                const { items: existingList } = await proactiveRoutineService.listRoutines(ctx, 'ALL');
                for (const spec of specs) {
                  if (spec.enabled === undefined) continue;
                  const existing = existingList.find(
                    (r) =>
                      r.routineType === spec.routineType &&
                      r.scope === input.scope &&
                      (r.storeId ?? null) === input.storeId,
                  );
                  if (spec.enabled) {
                    if (existing) {
                      if (existing.status !== 'ACTIVE') {
                        await proactiveRoutineService.resumeRoutine(ctx, existing.id);
                      }
                    } else {
                      await proactiveRoutineService.createRoutine(ctx, {
                        routineType: spec.routineType,
                        name: spec.name,
                        scope: input.scope,
                        storeId: input.storeId,
                        recipientPolicy: 'SCOPE_MANAGERS',
                        scheduleConfig: spec.scheduleConfig,
                      });
                    }
                  } else {
                    await withTenantTransaction(dbHandle.db, ctx.tenantId, (tx) =>
                      proactiveRoutineService.pauseRoutinesByTypesForSystem(
                        tx,
                        ctx.tenantId,
                        [spec.routineType],
                        '商家在企微设置中关闭自动巡检开关',
                      ),
                    );
                  }
                }
              },
            });
          }
          if (wecomMod.sidebarCopilotService && wecomMod.groupService && wecomMod.groupBroadcastService) {
            registerWecomGroupsRoutes(merchantApp, {
              guards,
              sidebarAuthService: wecomMod.sidebarAuthService,
              sidebarCopilotService: wecomMod.sidebarCopilotService,
              channelEntryService: wecomMod.channelEntryService,
              groupService: wecomMod.groupService,
              groupBroadcastService: wecomMod.groupBroadcastService,
              groupHealthService: wecomMod.groupHealthService,
            });
            registerWecomSidebarRoutes(app, {
              authService: wecomMod.sidebarAuthService,
              copilotService: wecomMod.sidebarCopilotService,
              cookieSecure: resolveCookieSecure(env),
              staticAllowedOrigins: (env.CORS_ALLOWED_ORIGINS ?? '')
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
            });
          }
          registerWecomVerifyFileRoutes(app, dbHandle.db);
          registerWecomPublicMediaRoutes(app, {
            publicMediaService: wecomMod.publicMediaService,
            redis: redisHandle.client,
          });
          registerWecomWebhookRoutes(app, {
            db: dbHandle.db,
            redis: redisHandle.client,
            keyRing: wecomMod.keyRing,
            jobQueue: ownedQueueRegistry,
            welcomeService: wecomMod.welcomeService,
            logger,
          });
        }
      }
    },
    { prefix: '/api/v1/merchant' },
  );

  await app.register(
    async (adminApp) => {
      registerAdminAuthRoutes(adminApp, { adminAuthService, guards, env });
      registerAdminTenantRoutes(adminApp, { tenantService, guards });
      registerAdminOverviewRoutes(adminApp, { tenantQueryPort, guards, adminDesktopService, logger });
      if (adminDesktopService) {
        registerAdminDesktopRoutes(adminApp, { service: adminDesktopService, guards });
      }
      if (dbHandle) {
        registerAdminAuditRoutes(adminApp, {
          service: createAdminAuditService({ db: dbHandle.db, logger }),
          guards,
        });
        registerAdminMembersRoutes(adminApp, {
          service: createAdminMembersService({ db: dbHandle.db, sessionStore, logger }),
          guards,
        });
      }
      registerAdminOrderRoutes(adminApp, { orderService, refundService, guards });
      registerAdminCreditRoutes(adminApp, { creditService, creditQueryPort, guards });
      if (dbHandle) registerRecoveryRoutes(adminApp, dbHandle.db, guards);
      if (dbHandle && geoModule) {
        registerAdminGeoRoutes(adminApp, {
          db: dbHandle.db,
          guards,
          publicCache: geoModule.publicCache,
          logger,
          notifyTenantForceOffline: async (tenantId, info) => {
            logger.warn(
              { tenantId, anchorPageId: info.anchorPageId, offline: info.offline, reason: info.reason },
              '托管名片页风控状态已变更，商家可在名片页查看',
            );
          },
        });
      }
      if (jobControl) {
        registerAdminJobRoutes(adminApp, { jobControl, guards, db: dbHandle?.db, logger });
      }
      if (catalogPricingCenter) {
        registerAdminCatalogRoutes(adminApp, {
          catalogService: catalogPricingCenter.catalogService,
          guards,
        });
        registerAdminPricingRoutes(adminApp, {
          pricingService: catalogPricingCenter.pricingService,
          guards,
        });
      }
      if (kybCenter) {
        registerAdminKybRoutes(adminApp, { kybAdminService: kybCenter.kybAdminService, guards });
      }
      if (subscriptionCenter) {
        registerAdminSubscriptionRoutes(adminApp, {
          entitlementSync: subscriptionCenter.entitlementSync,
          refundService: subscriptionCenter.refundService,
          refundPlanService: subscriptionCenter.refundPlanService,
          manualService: subscriptionCenter.manualService,
          guards,
        });
      }
      if (complianceCenter) {
        registerAdminComplianceRoutes(adminApp, {
          adminService: complianceCenter.adminService,
          guards,
        });
      }
      if (modelRuntimeCenter) {
        registerAdminModelGatewayRoutes(adminApp, {
          service: modelRuntimeCenter.gatewayService,
          runtimeClient: modelRuntimeCenter.client,
          guards,
        });
      }
      if (kbCenter) {
        if (fileCenter) {
          registerAdminFileRoutes(adminApp, {
            fileService: fileCenter.fileService,
            guards,
          });
        }
        registerAdminKbRoutes(adminApp, {
          managementService: kbCenter.managementService,
          reindexService: kbCenter.reindexService,
          searchService: kbCenter.searchService,
          guards,
        });
      }
      if (dbHandle && redisHandle && fileCenter) {
        const adminWorkerClient =
          opts.agentWorkerClient ??
          createAgentWorkerHttpClient({
            internalUrl: env.AGENT_WORKER_INTERNAL_URL,
            internalToken: env.AGENT_INTERNAL_TOKEN,
            logger,
          });
        const modelRoutingQueryPort: ModelRoutingQueryPort | undefined = modelRuntimeCenter
          ? {
              async listChatProfiles() {
                const all = await modelRuntimeCenter.gatewayService.listProfiles();
                const byKey = new Map(all.map((p) => [p.profileKey, p]));
                return BUILTIN_CHAT_PROFILE_KEYS.map((key) => byKey.get(key))
                  .filter((p): p is NonNullable<typeof p> => Boolean(p))
                  .map((p) => {
                    const caps: string[] = [];
                    if (p.thinkingPolicy === 'always_on') caps.push('强制深思');
                    else if (p.thinkingPolicy === 'user_controlled') caps.push('深度思考');
                    const imgMode = p.effectiveCapabilities?.modalities?.image?.mode;
                    if (imgMode === 'PRO_NATIVE') caps.push('图·仅强链原生');
                    else if (imgMode === 'NATIVE') caps.push('图·全链原生');
                    else if (imgMode === 'BRIDGE') caps.push('图·桥接');
                    if (p.routingMode === 'auto_tier') caps.push('双档智能分级');
                    const boundKeys =
                      p.routingMode === 'fixed'
                        ? p.fixedChainJson
                        : [...p.fastChainJson, ...p.proChainJson];
                    const hasBoundModels = Array.isArray(boundKeys) && boundKeys.length > 0;
                    return {
                      profileKey: p.profileKey,
                      displayName: p.displayName || p.profileKey,
                      description: p.description || '',
                      status: p.status === 'ACTIVE' ? ('ACTIVE' as const) : ('DISABLED' as const),
                      capabilitiesSummary: caps.join(' · ') || '标准对话',
                      hasBoundModels,
                    };
                  });
              },
              async findProfileByKey(profileKey: string) {
                const all = await modelRuntimeCenter.gatewayService.listProfiles();
                const found = all.find((p) => p.profileKey === profileKey);
                if (!found) return null;
                const isChat = (BUILTIN_CHAT_PROFILE_KEYS as readonly string[]).includes(found.profileKey);
                return {
                  profileKey: found.profileKey,
                  displayName: found.displayName || found.profileKey,
                  taskType: isChat ? 'CHAT' : 'OTHER',
                  status: found.status,
                };
              },
            }
          : undefined;
        const adminPresetService = createAgentPresetService({
          db: dbHandle.db,
          redis: redisHandle.client,
          modelRoutingQueryPort,
        });
        const adminSkillService = createAgentSkillService({ db: dbHandle.db });
        const adminOpsService = createAgentOpsService({
          db: dbHandle.db,
          redis: redisHandle.client,
          fileQueryPort: fileCenter.fileQueryPort,
          workerClient: adminWorkerClient,
        });
        const adminTestService =
          sharedAgentService && sharedAgentHitlService
            ? createAdminAgentTestService({
                db: dbHandle.db,
                redis: redisHandle.client,
                agentService: sharedAgentService,
                hitlService: sharedAgentHitlService,
                modelRoutingQueryPort,
              })
            : undefined;
        registerAdminAgentRoutes(adminApp, {
          guards,
          presetService: adminPresetService,
          skillService: adminSkillService,
          opsService: adminOpsService,
          testService: adminTestService,
          sseHub: agentSseHub,
        });
        const adminCapability = createCapabilityModule({
          db: dbHandle.db,
          redis: redisHandle.client,
          pricingService: catalogPricingCenter?.pricingService,
          meteringService: catalogPricingCenter?.meteringService,
          creditQueryPort,
          workerClient: adminWorkerClient,
          logger,
        });
        registerAdminCapabilityRoutes(adminApp, {
          guards,
          capability: adminCapability,
        });
      }
    },
    { prefix: '/api/v1/admin' },
  );

  await app.register(
    async (publicApp) => {
      registerPublicInviteRoutes(publicApp, { inviteService });
      registerPublicPaymentRoutes(publicApp, { orderService, refundService, channelRegistry, env });
      if (dbHandle && redisHandle && geoLeadIngestPort) {
        // 托管站点只挂载匿名转化端口，避免为访客放宽商家接口的跨域凭据策略。
        if (geoModule) {
          registerSecurityHeaders(geoModule.publicSsrApp, {
            defaultFrameOptions: 'SAMEORIGIN',
            isProduction: env.NODE_ENV === 'production',
            frameExemptPrefixes: [],
          });
          registerPublicRateLimit(geoModule.publicSsrApp, {
            limiter: publicRateLimiter,
            enabled: publicRateLimitEnabled,
            logger,
          });
          const publicDeps = { db: dbHandle.db, redis: redisHandle.client, leadIngestPort: geoLeadIngestPort };
          await geoModule.publicSsrApp.register(async (site) => registerPublicGeoRoutes(site, publicDeps), {
            prefix: '/api/v1/public',
          });
        }
        registerPublicGeoRoutes(publicApp, {
          db: dbHandle.db,
          redis: redisHandle.client,
          leadIngestPort: geoLeadIngestPort,
        });
      }
      if (env.TENCENT_COS_MODE === 'mock' && env.NODE_ENV !== 'production' && mockCos) {
        registerPublicMockStorageRoutes(publicApp, { mockCos });
      }
    },
    { prefix: '/api/v1/public' },
  );

  if (dbHandle) {
    await app.register(
      async (webhookApp) => {
        registerModelRuntimeWebhookRoutes(webhookApp, {
          db: dbHandle.db,
          jobQueuePort: ownedQueueRegistry,
        });
        if (redisHandle) {
          registerHandsWebhookRoutes(webhookApp, {
            db: dbHandle.db,
            redis: redisHandle.client,
          });
        }
      },
      { prefix: '/api/v1/webhooks' },
    );
  }

  if (geoModule) {
    (app as unknown as { geoPublicSsrApp?: import('fastify').FastifyInstance }).geoPublicSsrApp =
      geoModule.publicSsrApp;
  }

  app.addHook('onClose', async () => {
    isShuttingDown = true;
    if (geoModule) {
      await geoModule.publicSsrApp.close().catch((err) => {
        logger.warn({ err }, '关闭 GEO 公开 SSR 实例失败');
      });
    }
    if (desktopWssGateway) await desktopWssGateway.close();
    if (desktopHandsGateway) await desktopHandsGateway.close();
    if (desktopWssSub) await desktopWssSub.quit().catch(() => desktopWssSub?.disconnect());
    if (desktopRpcSub) await desktopRpcSub.quit().catch(() => desktopRpcSub?.disconnect());
    if (agentSseHub) await agentSseHub.close();
    if (ownedQueueRegistry) await ownedQueueRegistry.close();
    if (ownsRedis && redisHandle) await redisHandle.close();
    if (ownsDb && dbHandle) await dbHandle.close();
  });

  return app;
}
