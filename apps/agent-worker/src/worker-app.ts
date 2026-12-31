import {
  createComplianceGuardService,
  createVersionedSnapshotCache,
  type ComplianceGuardService,
  type DfaRuleEntry,
} from '@lingshu/compliance';
import {
  createCredentialVaultService,
  createPlatformConnectorInvoker,
  createResilienceExecutor,
  createRuntimeBridgeService,
  createSsrfSafeFetch,
  resolveCredentialKeyRing,
} from '@lingshu/capability-hub';
import {
  createAgentDossierOpsService,
  createAgentMemoryService,
  createAgentSkillService,
  createPgDesktopHandsGatewayStore,
  createDesktopSlotSelector,
  createRedisDesktopStatusPort,
  createPgCustomRoutineTurnDispatchAdapter,
  createProactiveBriefAggregator,
  createWeatherIntelService,
  createProactiveCreditQueryAdapter,
  createProactiveProbeRunner,
  createProactiveRoutineExecutor,
  createProactiveRoutineService,
  type AgentOpsConnectorQueryPort,
} from '@lingshu/core-domains/agent-ops';
import { createAssetDistribution } from '@lingshu/core-domains/assets';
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
  createCommentMiningBusinessContextAdapter,
  createCommentMiningComplianceAdapter,
  createCommentMiningDesktopDispatcherAdapter,
  createCommentMiningService,
} from '@lingshu/core-domains/comment-mining';
import {
  createComplianceMerchantService,
  registerComplianceFileScenePolicies,
} from '@lingshu/core-domains/compliance';
import {
  createBillingQuoteService,
  createPgCatalogPricingStore,
  createPricingService,
  createRedisCatalogPricingCache,
  loadPlanAgentAccessPolicy,
  type MeteringService,
  type PricingService,
} from '@lingshu/core-domains/catalog-pricing';
import {
  createCreditQueryPort,
  createPgCreditStore,
  type CreditQueryPort,
  type CreditService,
} from '@lingshu/core-domains/credit';
import {
  createFileQueryPort,
  createFileScenePolicyRegistry,
  createFileService,
  createPgFileStore,
  registerAgentFileScenePolicies,
} from '@lingshu/core-domains/file';
import { createRedisSessionStore } from '@lingshu/core-domains/infra/session';
import { createAliyunSmsAdapter, createDevFixedSmsAdapter } from '@lingshu/core-domains/infra/sms';
import {
  createMockTencentCosAdapter,
  createProdTencentCosAdapter,
  createStorageProviderRegistry,
  type StorageProviderPort,
} from '@lingshu/core-domains/infra/storage';
import {
  createInviteService,
  createPgStoreDataStore,
  createPgTeamDataStore,
  createPgTenantQueryPort,
  createStoreMemberAdapter,
  createStoreQueryPort,
  createStoreService,
  createTeamService,
  type StoreMemberPort,
} from '@lingshu/core-domains/org';
import {
  agentSessionRepository,
  agentHandoffRepository,
  capabilityConnectorRepository,
  capabilityCredentialRepository,
  complianceEvolutionRepository,
  complianceRepository,
  createDbPool,
  desktopRepository,
  fileParseCacheRepository,
  listAssets,
  subscriptionRepository,
  tenantRepository,
  userRepository,
  wecomGroupRepository,
  wecomNurtureRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { getViralPlanEntitlements } from '@lingshu/billing';
import {
  createViralBenchmarkSweepExecutor,
  createViralDesktopDispatchAdapter,
  createViralDraftService,
  createViralMeteringSettlementAdapter,
  createViralPublishService,
  createViralRadarService,
  createViralRoiService,
  type ViralCoreDeps,
} from '@lingshu/core-domains/viral';
import {
  createGeoAnchorService,
  createGeoBusinessProfileReader,
  createGeoComplianceAdapter,
  createGeoCreditPrecheckAdapter,createGeoCreditDeductAdapter,createGeoMeteringCreditAdapter,
  createGeoDesktopDispatchAdapter,
  createGeoProbeService,
  createGeoSyndicateService,
  type GeoPublicCachePort,
  type GeoSubscriptionReaderPort,
} from '@lingshu/core-domains/geo';
import { createLeadAttributionRuleSyncService, createLeadNurtureQueryPort } from '@lingshu/core-domains/lead';
import {
  AgentToolGovernanceRegistry,
  createAgentHandoffService,
  createAgentCircuitBreaker,
  createAgentRunExecutor,
  createBuiltinAgentTools,
  createRedisDesktopHandsGateway,
  createCircuitBreakerPlugin,
  createDbHitlGateAdapter,
  createDbMemorySlotAdapter,
  createDbPlanBoardStore,
  createDbPresetResolverAdapter,
  createDbSkillCatalogAdapter,
  createDbTempHireGateAdapter,
  createDualChannelOutputPipeline,
  createModelAsyncHandsAdapter,
  createModelRecoveryAdapter,
  createModelRuntimeLlmAdapter,
  createOrchestratorIntrospectionPlugin,
  createPgDurableStore,
  createPgReadOnlyArchiveStore,
  createPgTenantProfileAdapter,
  createRedisAgentCoordinator,
  createSessionReplayQueryAdapter,
  createToolPlane,
  executeForkSandboxRun,
  registerSystemPackGovernanceSpecs,
  type AgentSessionLauncherPort,
  type HitlGatePort,
  type ToolSpec,
} from '@lingshu/agent-runtime';
import type { KbManagementService, KbSearchPort } from '@lingshu/kb';
import {
  createModelRuntimeComplianceRewriteAdapter,
  createModelRuntimeSemanticReviewAdapter,
  type ModelRuntimeClient,
} from '@lingshu/model-runtime';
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
import { createBullMqQueueRegistry, createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import {
  COMPLIANCE_LIMITS,
  IdFactory,
  createLogger,
  createOtelGenAiTracer,
  PLATFORM_TENANT_ID,
  type ComplianceWordId,
  type HoldId,
  type Logger,
  RedisKeys,
} from '@lingshu/shared';
import type { AgentWorkerEnv } from './config/env.js';
import { createInFlightRegistry } from './in-flight-registry.js';
import {
  startAgentWorkerInternalServer,
  type AgentWorkerInternalServer,
} from './internal-server.js';
import { createTurnPoller } from './turn-poller.js';
import { checkAgentAccess } from '@lingshu/billing';
import { createPgDelegationDispatchAdapter } from './adapters/pg-delegation-handoff.adapter.js';
import {
  createWorkerIntrospectionPort,
  createWorkerKbRosterPort,
} from './introspection-adapter.js';
import {
  createLeadAttributionQueryService,
  createLeadDomainEventBus,
  createLeadHandoffBusService,
  createLeadIngestService,
  createLeadManagementService,
  type LeadAgentHandoffExecutorPort,
} from '@lingshu/core-domains/lead';
import {
  createMapLeadProspectService,
  createMapPoiRadarService,
  createMapProviderFromEnv,
  createModelMapAiGeneratorAdapter,
  createRedisMapGridCacheAdapter,
  type MapDesktopPoiScanPort,
} from '@lingshu/core-domains/map-radar';
import { createDesktopPackDispatcherAdapter } from './adapters/desktop-pack-dispatcher.adapter.js';
import { createDesktopAssetSyncDispatcherAdapter } from './adapters/desktop-asset-sync-dispatcher.adapter.js';
import { createSelectedAssetResolverAdapter } from './adapters/selected-asset-resolver.adapter.js';
import { assembleWorkerSystemPacks } from './system-packs/index.js';
import {
  createHandoffSettlementHook,
  createProactiveRoutineSettlementHook,
} from './settlement-hooks.js';
import { resolveWebSearchProvider } from './infra/web-search/index.js';

export interface BuildAgentWorkerAppOptions {
  readonly env: AgentWorkerEnv;
  readonly modelRuntime: ModelRuntimeClient;
  readonly dbHandle?: DbPoolHandle;
  readonly redisHandle?: RedisHandle;
  readonly creditQueryPort?: CreditQueryPort;
  readonly creditService?: CreditService;
  readonly pricingService?: PricingService;
  readonly meteringService?: MeteringService;
  readonly kbSearchPort?: KbSearchPort;
  readonly kbManagementService?: KbManagementService;
  readonly complianceGuard?: ComplianceGuardService;
  readonly hitlGate?: HitlGatePort;
  readonly toolGovernanceRegistry?: AgentToolGovernanceRegistry;
  readonly extraTools?: readonly ToolSpec[];
  readonly storageProviderOverride?: StorageProviderPort;
  readonly logger?: Logger;
}

export interface AgentWorkerApp {
  readonly logger: Logger;
  readonly launcher: AgentSessionLauncherPort;
  readonly port: number;
  readonly workerId: string;
  isReady(): Promise<boolean>;
  triggerPoll(): Promise<void>;
  close(): Promise<void>;
}

/** 构建默认基于真实 PG 词库、Redis 版本号与 979 合规 LLM 端口的合规服务（R2-P1-3 / D8） */
function buildDefaultComplianceGuard(
  db: DbPoolHandle['db'],
  redis: RedisHandle['client'],
  modelRuntime: ModelRuntimeClient,
  logger: Logger,
) {
  const snapshotCache = createVersionedSnapshotCache({
    redis,
    logger,
    loader: {
      async load(input) {
        return withTenantTransaction(db, input.tenantId, async (tx) => {
          const [entries, evolvedReplacements, policy] = await Promise.all([
            complianceRepository.loadEffectiveWordEntries(tx, input.tenantId, input.industry, input.channel),
            complianceEvolutionRepository.loadActiveEvolvedReplacements(tx, input.tenantId),
            complianceRepository.getTenantPolicy(tx, input.tenantId),
          ]);
          const nowMs = Date.now();
          const rules: DfaRuleEntry[] = [];
          const activeWhitelist = new Set<string>();
          for (const row of entries) {
            if (row.layer === 'TENANT_WHITELIST') {
              if (!row.expiresAt || row.expiresAt.getTime() > nowMs) activeWhitelist.add(row.normalizedWord);
              continue;
            }
            rules.push({
              wordId: row.id as ComplianceWordId,
              word: row.word,
              normalizedWord: row.normalizedWord,
              matchMode: row.matchMode,
              safePhrases: Array.isArray(row.safePhrases) ? row.safePhrases : [],
              severity: row.severity,
              allowTenantWhitelist: row.allowTenantWhitelist,
              layer: row.layer,
              category: row.category,
              legalBasis: row.legalBasis,
              suggestedReplacement: row.suggestedReplacement,
            });
          }
          return {
            rules,
            activeWhitelist,
            evolvedReplacements,
            reachStartMinute: policy?.reachStartMinute ?? COMPLIANCE_LIMITS.DEFAULT_REACH_START_MINUTE,
            reachEndMinute: policy?.reachEndMinute ?? COMPLIANCE_LIMITS.DEFAULT_REACH_END_MINUTE,
          };
        });
      },
    },
  });
  const guardService = createComplianceGuardService({
    snapshotCache,
    rewritePort: createModelRuntimeComplianceRewriteAdapter(modelRuntime),
    semanticReviewPort: createModelRuntimeSemanticReviewAdapter(modelRuntime),
    logger,
  });
  return { guardService, snapshotCache };
}

/** 组装无状态 apps/agent-worker 宿主应用（全量装配 W2-5b DB Adapters、熔断插件与 Fork 沙箱） */
export async function buildAgentWorkerApp(opts: BuildAgentWorkerAppOptions): Promise<AgentWorkerApp> {
  const logger = opts.logger ?? createLogger('agent-worker');
  const ownsDb = !opts.dbHandle;
  const ownsRedis = !opts.redisHandle;
  const dbHandle = opts.dbHandle ?? createDbPool({ connectionString: opts.env.DATABASE_URL, logger });
  const redisHandle = opts.redisHandle ?? createRedisClient({ url: opts.env.REDIS_URL, purpose: 'general', logger });
  const pubsubHandle = createRedisClient({ url: opts.env.REDIS_URL, purpose: 'pubsub', logger });

  const storageRegistry = createStorageProviderRegistry('TENCENT_COS');
  if (opts.storageProviderOverride) {
    storageRegistry.register(opts.storageProviderOverride);
  } else if (opts.env.TENCENT_COS_MODE === 'prod') {
    storageRegistry.register(
      createProdTencentCosAdapter({
        secretId: opts.env.TENCENT_COS_SECRET_ID!,
        secretKey: opts.env.TENCENT_COS_SECRET_KEY!,
        bucket: opts.env.TENCENT_COS_BUCKET!,
        region: opts.env.TENCENT_COS_REGION!,
        endpoint: opts.env.TENCENT_COS_ENDPOINT,
        logger,
      }),
    );
  } else {
    storageRegistry.register(createMockTencentCosAdapter().adapter);
  }

  const filePolicyRegistry = createFileScenePolicyRegistry();
  registerAgentFileScenePolicies(filePolicyRegistry);
  registerComplianceFileScenePolicies(filePolicyRegistry);
  const fileStore = createPgFileStore(dbHandle.db);
  const fileService = createFileService({ fileStore, policyRegistry: filePolicyRegistry, storageRegistry, logger });
  const fileQueryPort = createFileQueryPort({ fileStore, storageRegistry });

  const defaultCompliance = buildDefaultComplianceGuard(dbHandle.db, redisHandle.client, opts.modelRuntime, logger);
  const complianceGuard = opts.complianceGuard ?? defaultCompliance.guardService;
  const complianceMerchantService = createComplianceMerchantService({
    db: dbHandle.db,
    snapshotCache: defaultCompliance.snapshotCache,
    guardService: complianceGuard,
    fileQueryPort,
    fileService,
    logger,
  });

  // 装配与 apps/api 共用 Redis Key 命名空间的会话存储、分布式锁、短信适配器及 org/agent-ops 领域服务（F-06）
  const authSessionStore = createRedisSessionStore(redisHandle.client);
  const smsProvider =
    opts.env.SMS_PROVIDER === 'aliyun'
      ? createAliyunSmsAdapter(
          {
            accessKeyId: opts.env.ALIYUN_SMS_ACCESS_KEY_ID!,
            accessKeySecret: opts.env.ALIYUN_SMS_ACCESS_KEY_SECRET!,
            signName: opts.env.ALIYUN_SMS_SIGN_NAME!,
            templateCode: opts.env.ALIYUN_SMS_TEMPLATE_CODE!,
            notifyTemplateCodes: {
              member_created: opts.env.ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_MEMBER_CREATED!,
              password_reset: opts.env.ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_PASSWORD_RESET!,
              join_request_approved: opts.env.ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_JOIN_APPROVED!,
            },
          },
          logger,
        )
      : createDevFixedSmsAdapter(logger);
  const redisLock = createRedisLock(redisHandle.client, logger);
  const tenantQueryPort = createPgTenantQueryPort(dbHandle.db);
  let resolvedStoreMember: StoreMemberPort | null = null;
  const storeMemberProxy: StoreMemberPort = {
    countNonOwnerByStore: (tenantId, storeId, tx) =>
      resolvedStoreMember!.countNonOwnerByStore(tenantId, storeId, tx),
    listNonOwnerIdsByStore: (tenantId, storeId, tx) =>
      resolvedStoreMember!.listNonOwnerIdsByStore(tenantId, storeId, tx),
    reassignOwnerStoreIfMatched: (tenantId, deletedStoreId, nextStoreId, tx) =>
      resolvedStoreMember!.reassignOwnerStoreIfMatched(tenantId, deletedStoreId, nextStoreId, tx),
    countStoreMembersMap: (tenantId, tx) =>
      resolvedStoreMember!.countStoreMembersMap(tenantId, tx),
  };
  const proactiveCreditQueryAdapter = createProactiveCreditQueryAdapter({
    db: dbHandle.db,
    creditQueryPort: opts.creditQueryPort,
  });
  const proactiveRoutineService = createProactiveRoutineService({
    db: dbHandle.db,
    creditQueryPort: proactiveCreditQueryAdapter,
  });
  const storeStore = createPgStoreDataStore(dbHandle.db, {
    tenantQuery: tenantQueryPort,
    storeMember: storeMemberProxy,
    proactiveRevocation: proactiveRoutineService.revocationPort,
  });
  const storeQueryPort = createStoreQueryPort(storeStore);
  const teamStore = createPgTeamDataStore(dbHandle.db, {
    storeQuery: storeQueryPort,
    tenantQuery: tenantQueryPort,
    proactiveRevocation: proactiveRoutineService.revocationPort,
  });
  resolvedStoreMember = createStoreMemberAdapter(teamStore);
  const storeService = createStoreService({
    storeStore,
    sessionStore: authSessionStore,
    logger,
  });
  const teamService = createTeamService({
    teamStore,
    sessionStore: authSessionStore,
    smsProvider,
    logger,
  });
  const inviteService = createInviteService({
    teamStore,
    smsProvider,
    logger,
  });

  const connectorQueryPort: AgentOpsConnectorQueryPort = {
    async listConnectorsSummary(ctx) {
      const [officialRows, tenantRows, activeCreds] = await Promise.all([
        withPlatformAdminTransaction(dbHandle.db, (tx) =>
          capabilityConnectorRepository.listByTenant(tx, PLATFORM_TENANT_ID, { status: 'ACTIVE' }),
        ),
        withTenantTransaction(dbHandle.db, ctx.tenantId, (tx) =>
          capabilityConnectorRepository.listVisibleInTenant(tx, ctx.tenantId, ctx.userId),
        ),
        withTenantTransaction(dbHandle.db, ctx.tenantId, (tx) =>
          capabilityCredentialRepository.listActiveForUser(tx, ctx.tenantId, ctx.userId),
        ),
      ]);
      const credConnIds = new Set(activeCreds.map((c) => c.connectorId));
      const seen = new Set<string>();
      const all = [...officialRows, ...tenantRows].filter((c) => {
        if (seen.has(c.id)) return false;
        seen.add(c.id);
        return true;
      });
      return all.map((c) => ({
        id: c.id,
        code: c.slug,
        name: c.name,
        category: c.category,
        authMode: c.authType,
        authScope: c.authScope,
        isOfficial: c.ownerScope === 'PLATFORM',
        authorized: c.authType === 'NONE' || credConnIds.has(c.id),
      }));
    },
  };

  const coordinator = createRedisAgentCoordinator(redisHandle.client);
  const circuitBreaker = createAgentCircuitBreaker(redisHandle.client);
  const tenantProfile = createPgTenantProfileAdapter({ db: dbHandle.db, logger });
  const presetResolver = createDbPresetResolverAdapter({ db: dbHandle.db });
  const skillCatalog = createDbSkillCatalogAdapter({ db: dbHandle.db, tenantProfile });
  const memorySlot = createDbMemorySlotAdapter({ db: dbHandle.db });
  const toolGovernanceRegistry = opts.toolGovernanceRegistry ?? new AgentToolGovernanceRegistry();
  registerSystemPackGovernanceSpecs(toolGovernanceRegistry);
  const agentSkillService = createAgentSkillService({ db: dbHandle.db });
  const agentMemoryService = createAgentMemoryService({
    db: dbHandle.db,
    governancePort: toolGovernanceRegistry,
  });
  const agentDossierOpsService = createAgentDossierOpsService({
    db: dbHandle.db,
    connectorQueryPort,
  });
  const desktopStatusPort = createRedisDesktopStatusPort({
    db: dbHandle.db,
    redis: redisHandle.client,
  });
  const desktopSlotSelector = createDesktopSlotSelector({
    db: dbHandle.db,
    redis: redisHandle.client,
  });
  const weatherFetch = createSsrfSafeFetch({
    allowLocalhostDev: process.env.CAPABILITY_ALLOW_LOCALHOST_DEV === 'true',
  });
  const weatherPlatformInvoker = createPlatformConnectorInvoker({
    db: dbHandle.db,
    redis: redisHandle.client,
    credentialVault: createCredentialVaultService({
      db: dbHandle.db,
      redis: redisHandle.client,
      keyRing: resolveCredentialKeyRing(process.env),
      fetchImpl: weatherFetch,
      logger,
    }),
    resilienceExecutor: createResilienceExecutor(redisHandle.client),
    meteringService: opts.meteringService,
    fetchImpl: weatherFetch,
    logger,
  });
  const weatherIntelService = createWeatherIntelService({
    db: dbHandle.db,
    platformInvoker: weatherPlatformInvoker,
    logger,
  });
  const proactiveBriefAggregator = createProactiveBriefAggregator({
    db: dbHandle.db,
    creditQueryPort: proactiveCreditQueryAdapter,
    desktopStatusPort,
    weatherIntelService,
  });
  const proactiveProbeRunner = createProactiveProbeRunner({
    db: dbHandle.db,
    routineService: proactiveRoutineService,
    creditQueryPort: proactiveCreditQueryAdapter,
    desktopStatusPort,
  });
  let viralBenchmarkSweepFn:
    | ((input: { readonly ctx: import('@lingshu/shared').TenantContext }) => Promise<{
        readonly newHighPotentialCount: number;
        readonly summaryText: string;
        readonly bullets: readonly string[];
      }>)
    | null = null;
  let wecomNurtureRoutineTriggerFn:
    | ReturnType<typeof createWecomNurtureRoutineTrigger>
    | null = null;
  const proactiveRoutineExecutor = createProactiveRoutineExecutor({
    db: dbHandle.db,
    lock: redisLock,
    routineService: proactiveRoutineService,
    creditQueryPort: proactiveCreditQueryAdapter,
    briefAggregator: proactiveBriefAggregator,
    probeRunner: proactiveProbeRunner,
    customRoutineTurnDispatch: createPgCustomRoutineTurnDispatchAdapter({
      db: dbHandle.db,
      publishTurnWake: async (turnId) => {
        await coordinator.publishTurnWake(turnId as import('@lingshu/shared').AgentTurnId);
      },
    }),
    // R2-P0-5：agent-worker 侧同步注入真实 946 追爆巡检执行器
    viralBenchmarkSweepTrigger: async ({ ctx }) => {
      if (!viralBenchmarkSweepFn) {
        return { newHighPotentialCount: 0, summaryText: '追爆巡检执行器初始化中', bullets: [] };
      }
      return viralBenchmarkSweepFn({ ctx });
    },
    // P0-05：agent-worker 侧同步注入真实 946 企微养熟巡检执行器
    wecomNurtureRoutineTrigger: async (input) => {
      if (!wecomNurtureRoutineTriggerFn) {
        return { summaryText: '企微养熟巡检执行器初始化中' };
      }
      return wecomNurtureRoutineTriggerFn(input);
    },
  });
  const webSearchProvider = resolveWebSearchProvider({
    nodeEnv: opts.env.NODE_ENV,
    provider: opts.env.WEB_SEARCH_PROVIDER,
    bochaApiKey: opts.env.BOCHA_API_KEY,
    bochaApiBaseUrl: opts.env.BOCHA_API_BASE_URL,
    timeoutMs: opts.env.WEB_SEARCH_TIMEOUT_MS,
    logger,
  });
  const openWebFetch = createSsrfSafeFetch({
    allowLocalhostDev: false,
    maxRedirects: 3,
    defaultTimeoutMs: 10_000,
  });
  const modelAsyncHandsAdapter = createModelAsyncHandsAdapter({
    db: dbHandle.db,
    modelRuntime: opts.modelRuntime,
    logger,
  });

  let handoffExecutorImpl: LeadAgentHandoffExecutorPort | null = null;
  const leadEventBus = createLeadDomainEventBus();
  const leadAttributionQueryPort = createLeadAttributionQueryService({ db: dbHandle.db });
  const leadManagementService = createLeadManagementService({ db: dbHandle.db, eventBus: leadEventBus });
  const leadHandoffBus = createLeadHandoffBusService({
    db: dbHandle.db,
    redis: redisHandle.client,
    creditQueryPort:
      opts.creditQueryPort ??
      ({
        getAccountSummary: async () => ({
          tenantId: '' as import('@lingshu/shared').TenantId,
          status: 'ACTIVE',
          availablePoints: 0,
          signedNetAvailablePoints: 0,
          heldPoints: 0,
          overdraftPoints: 0,
          expiringWithin7DaysPoints: 0,
          frozenReason: null,
          frozenAt: null,
          updatedAt: null,
        }),
      } as unknown as CreditQueryPort),
    handoffExecutor: {
      initiateBackgroundOrSessionHandoff: async (ctx, input) => {
        if (!handoffExecutorImpl) throw new Error('AgentHandoffService 尚未初始化');
        return handoffExecutorImpl.initiateBackgroundOrSessionHandoff(ctx, input);
      },
    },
  });
  const leadIngestPort = createLeadIngestService({
    db: dbHandle.db,
    redis: redisHandle.client,
    handoffBus: leadHandoffBus,
    eventBus: leadEventBus,
  });

  const desktopRpcSub = redisHandle.client.duplicate();
  const desktopHandsGateway = await createRedisDesktopHandsGateway({
    callerInstanceId: `worker-${process.pid}-${Math.random().toString(36).slice(2, 8)}`,
    redis: redisHandle.client,
    pubSubSubscriber: desktopRpcSub,
    store: createPgDesktopHandsGatewayStore(dbHandle.db),
    logger,
  });
  const desktopDispatcher = createDesktopPackDispatcherAdapter({
    db: dbHandle.db,
    redis: redisHandle.client,
    handsGateway: desktopHandsGateway,
    slotSelector: desktopSlotSelector,
  });

  // Feature 934：装配 sys_geo 完整依赖（980 合规、积分最前置预检、935 桌面端派发、公开缓存与 944 归因）
  const geoCreditQueryPort = opts.creditQueryPort ?? createCreditQueryPort(createPgCreditStore(dbHandle.db));
  const geoSubscriptionReader: GeoSubscriptionReaderPort = {
    async getTenantSubscriptionSnapshot(tenantId) {
      const sub = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        subscriptionRepository.findByTenant(tx, tenantId),
      );
      if (!sub) {
        return { planCode: 'TRIAL' as const, status: 'TRIAL' as const, gracePeriodEnd: null };
      }
      return {
        planCode: sub.planCode as import('@lingshu/shared').PlanCode,
        status: sub.status as import('@lingshu/shared').SubscriptionStatus,
        gracePeriodEnd: sub.gracePeriodEnd ?? null,
      };
    },
  };
  const geoPublicCache: GeoPublicCachePort = {
    async invalidateAnchorSlug(tenantSlug, storeSlug) {
      await redisHandle.client.del(
        RedisKeys.geoSsrPage(tenantSlug, storeSlug),
        RedisKeys.geoLlmsTxt(tenantSlug, storeSlug),
      );
    },
    async bumpIndexVersion() {
      return redisHandle.client.incr(RedisKeys.geoIndexVersion());
    },
    async recordCrawlerHit(anchorPageId, dayKey) {
      await redisHandle.client.hincrby(RedisKeys.geoCrawlerHitsDay(dayKey), anchorPageId, 1);
    },
  };
  const geoComplianceCheck = createGeoComplianceAdapter(complianceGuard);
  const geoCreditPrecheck = createGeoCreditPrecheckAdapter(geoCreditQueryPort);
  const geoDesktopDispatch = createGeoDesktopDispatchAdapter({
    db: dbHandle.db,
    redis: redisHandle.client,
    handsGateway: desktopHandsGateway,
  });
  const geoProfileReader = createGeoBusinessProfileReader(dbHandle.db);
  const geoPublicBaseUrl = process.env.GEO_PUBLIC_BASE_URL || 'http://localhost:3010';
  const geoCloudSearch = webSearchProvider
    ? {
        async searchPublicAnswers(query: string) {
          const res = await webSearchProvider.search({ query, limit: 5 });
          const citedUrls = res.items.map((h) => {
            let domain = '';
            try {
              domain = new URL(h.url).hostname.replace(/^www\./, '');
            } catch {
              domain = 'web';
            }
            return { title: h.title, url: h.url, domain };
          });
          const citedDomains = Array.from(new Set(citedUrls.map((u) => u.domain)));
          const answerSummary =
            res.items
              .slice(0, 3)
              .map((h) => `${h.title}：${h.snippet}`)
              .join('\n') || `围绕「${query}」暂未检索到高权重公开结果。`;
          return { answerSummary, citedDomains, citedUrls };
        },
      }
    : undefined;
  const geoProbeService = createGeoProbeService({
    db: dbHandle.db,
    publicBaseUrl: geoPublicBaseUrl,
    subscriptionReader: geoSubscriptionReader,
    creditPrecheck: geoCreditPrecheck,
    // 开发环境默认 mock 搜索；仅生产且未配置检索时才关闭云端探测
    cloudSearch: geoCloudSearch,
    creditDeduct:
      opts.pricingService && opts.meteringService
        ? createGeoMeteringCreditAdapter({
            pricingService: opts.pricingService,
            meteringService: opts.meteringService,
          })
        : opts.creditService
          ? createGeoCreditDeductAdapter(opts.creditService)
          : undefined,
    profileReader: geoProfileReader,
    desktopDispatch: geoDesktopDispatch,
    logger,
  });
  const assetDistribution = createAssetDistribution({
    db: dbHandle.db,
    version: async (tenantId) => {
      const { version } = await defaultCompliance.snapshotCache.getSnapshot({ tenantId, channel: 'GENERAL' });
      return version.startsWith('degraded') ? '' : version;
    },
  });
  const geoAnchorService = createGeoAnchorService({
    profileReader: geoProfileReader,
    db: dbHandle.db,
    subscriptionReader: geoSubscriptionReader,
    complianceCheck: geoComplianceCheck,
    publicCache: geoPublicCache,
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
  });
  const geoSyndicateService = createGeoSyndicateService({
    profileReader: geoProfileReader,
    db: dbHandle.db,
    subscriptionReader: geoSubscriptionReader,
    complianceCheck: geoComplianceCheck,
    creditPrecheck: geoCreditPrecheck,
    desktopDispatch: geoDesktopDispatch,
    poiSearch: webSearchProvider ?? undefined,
    leadAttributionQuery: leadAttributionQueryPort,
    leadAttributionRuleSync: createLeadAttributionRuleSyncService(),
  });

  // R2-P0-4 / R2-P0-5 / R2-P1-6：在 agent-worker 真实装配 931 服务，向 sys_viral 注入 viralPackDeps 并订阅 944 归因冲正
  const viralDesktopDispatch = createViralDesktopDispatchAdapter({
    db: dbHandle.db,
    redis: redisHandle.client,
    handsGateway: desktopHandsGateway,
    logger,
  });
  viralBenchmarkSweepFn = createViralBenchmarkSweepExecutor({
    db: dbHandle.db,
    webSearchProvider: webSearchProvider ?? undefined,
    dispatchBenchmarkSweep: viralDesktopDispatch.dispatchBenchmarkSweep,
    logger,
  });
  const viralCoreDeps: ViralCoreDeps = {
    db: dbHandle.db,
    creditGate: {
      async getSpendablePoints(tCtx) {
        const summary = await geoCreditQueryPort.getAccountSummary(tCtx);
        return summary.signedNetAvailablePoints;
      },
    },
    compliance: {
      async checkFields(tCtx, fields) {
        const res = await complianceGuard.checkFields(tCtx, {
          channel: 'GENERAL',
          fields,
          scene: 'public_publish',
        });
        const status = res.decision === 'BLOCK' ? 'BLOCKED' : res.decision === 'WARN' ? 'WARNING' : 'PASS';
        return {
          status,
          hits: res.fields.flatMap((f) =>
            f.hits.map((h) => ({ field: f.fieldPath, matchedText: h.matchedText, severity: h.severity })),
          ),
        };
      },
    },
    assets: {
      async syncAssetReferencesInTx(tx, tenantId, tCtx, items, options) {
        await assetDistribution.syncAssetReferencesInTx(tx, tenantId, tCtx, items, options);
        return { count: items.length };
      },
      syncAssetReferencesSystemInTx: (tx, tenantId, items) =>
        assetDistribution.syncAssetReferencesSystemInTx(tx, tenantId, items),
      recordAssetUsageSystemInTx: (tx, tenantId, item) =>
        assetDistribution.recordAssetUsageSystemInTx(tx, tenantId, item),
      syncWorkAttributionContributionInTx: (tx, tenantId, input) =>
        assetDistribution.syncWorkAttributionContributionInTx(tx, tenantId, input),
      async pickCandidateAssets(tx, tenantId, input) {
        const res = await listAssets(tx, tenantId, input.storeId, {
          sort: 'latest',
          status: 'ACTIVE',
          limit: input.limit,
        });
        return res.items.map((item) => ({
          id: item.id as import('@lingshu/shared').AssetId,
          title: item.title,
        }));
      },
    },
    hands: {
      async assertSlotAuthorizedForPublish(tx, tenantId, input) {
        const slot = await desktopRepository.findSlotById(tx, tenantId, input.slotId);
        if (!slot) throw new Error('目标桌面端账号槽位不存在');
        if (slot.storeId && slot.storeId !== input.storeId) throw new Error('目标账号槽位不属于当前门店');
        if (slot.platform !== input.platform) throw new Error('目标账号槽位与发布平台不匹配');
        const dev = await desktopRepository.findDeviceById(tx, tenantId, slot.deviceId as never);
        if (!dev || dev.status !== 'ACTIVE') throw new Error('目标桌面设备已离线或停用');
        return { accountDisplayName: slot.accountLabel || `${slot.platform}账号` };
      },
      dispatchPublishExecution: viralDesktopDispatch.dispatchPublishExecution,
      async cancelExecutionBestEffort(tenantId, desktopExecutionId, reason) {
        await desktopHandsGateway
          .sendCancel(
            {
              traceId: `viral_cancel_${desktopExecutionId}` as import('@lingshu/shared').TraceId,
              tenantId,
              userId: 'usr_system' as import('@lingshu/shared').UserId,
              role: 'tenant_owner',
            },
            { executionId: desktopExecutionId as never, reason },
          )
          .catch(() => {});
      },
    },
    entitlements: {
      async resolve(tx, tenantId) {
        const [tenant, sub] = await Promise.all([
          tenantRepository.findById(tx, tenantId),
          subscriptionRepository.findByTenant(tx, tenantId),
        ]);
        const planCode = (sub?.planCode ?? 'TRIAL') as import('@lingshu/shared').PlanCode;
        const baseViral = getViralPlanEntitlements(planCode);
        const snap = (tenant?.entitlementsSnapshot ?? {}) as { viral?: Partial<import('@lingshu/shared').ViralPlanEntitlements> };
        const now = new Date();
        return {
          planCode,
          viral: { ...baseViral, ...(snap.viral ?? {}) },
          currentPeriodStart: sub?.currentPeriodStart ?? new Date(now.getTime() - 86_400_000),
          currentPeriodEnd: sub?.currentPeriodEnd ?? new Date(now.getTime() + 30 * 86_400_000),
        };
      },
    },
    actorVerifier: {
      async assertActorAndTenantActiveInTx(tx, tCtx, storeId, requiredPermissions) {
        const [tenant, user] = await Promise.all([
          tenantRepository.findById(tx, tCtx.tenantId),
          userRepository.findById(tx, tCtx.tenantId, tCtx.userId),
        ]);
        if (!tenant || tenant.status === 'FROZEN_READONLY' || tenant.status === 'ARCHIVED' || tenant.status === 'INACTIVE') {
          throw new Error('TENANT_FROZEN_READONLY');
        }
        if (!user || user.status !== 'ACTIVE') throw new Error('AUTH_ACCOUNT_DISABLED');
        const { hasAllPermissions } = await import('@lingshu/shared');
        if (!hasAllPermissions(user.role, requiredPermissions)) throw new Error('FORBIDDEN');
        if (user.role !== 'tenant_owner' && user.storeId !== storeId) throw new Error('FORBIDDEN');
      },
    },
    creditSettlement:
      opts.pricingService && opts.meteringService
        ? createViralMeteringSettlementAdapter({
            pricingService: opts.pricingService,
            meteringService: opts.meteringService,
          })
        : opts.creditService
          ? {
              async reserveHold(tCtx, input) {
                const res = await opts.creditService!.holdCredits(tCtx, {
                  meterKey: input.meterKey,
                  estimatedPoints: input.estimatedPoints,
                  bizRefId: input.idempotencyKey,
                  idempotencyKey: input.idempotencyKey,
                });
                return { holdId: res.holdId };
              },
              async settleHold(tCtx, input) {
                await opts.creditService!.commitHold(tCtx, {
                  holdId: input.holdId as import('@lingshu/shared').HoldId,
                  actualPoints: input.actualPoints,
                  costCnyMicros: 0,
                });
              },
              async releaseHold(tCtx, input) {
                await opts.creditService!.releaseHold(tCtx, {
                  holdId: input.holdId as import('@lingshu/shared').HoldId,
                  reason: input.reason,
                });
              },
            }
          : undefined,
    leadRuleSync: createLeadAttributionRuleSyncService(),
    leadQuery: leadAttributionQueryPort,
  };
  const viralRadarService = createViralRadarService(viralCoreDeps);
  const viralDraftService = createViralDraftService(viralCoreDeps);
  const viralPublishService = createViralPublishService(viralCoreDeps);
  const viralRoiService = createViralRoiService(viralCoreDeps);

  // R2-P1-6：agent-worker 同步订阅 944 归因迁移冲正事件，即时重算受影响 931 作品贡献
  leadEventBus.onAttributionChanged(async (ev) => {
    await viralRoiService
      .recalcAttributionForSourceObjects(ev.tenantId, [...ev.affectedSourceObjectIds])
      .catch((err: unknown) => {
        logger.warn({ err, tenantId: ev.tenantId, leadId: ev.leadId }, 'agent-worker 931 归因冲正重算失败');
      });
  });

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
  // P0-06 & P0-05：装配 928 企微养熟 4 个服务并注入 wecomPackDeps 与 946 巡检执行器
  const wecomLeadNurtureQuery = createLeadNurtureQueryPort(dbHandle.db);
  const wecomContactSyncService = createWecomContactSyncService({
    db: dbHandle.db,
    lock: redisLock,
    gateway: wecomGateway,
    keyRing: wecomKeyRing,
    leadIngest: leadIngestPort,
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
    wecomNurtureRoutineTriggerFn = createWecomNurtureRoutineTrigger({
      wakeupService: wecomWakeupService,
      momentsService: wecomMomentsService,
      feedbackService: wecomFeedbackService,
      groupHealthService: wecomGroupHealthService,
    });
  }

  const allowLocalhostDev = process.env.CAPABILITY_ALLOW_LOCALHOST_DEV === 'true';
  const capabilityFetch = createSsrfSafeFetch({ allowLocalhostDev });
  const capabilityKeyRing = resolveCredentialKeyRing();
  const credentialVault = createCredentialVaultService({
    db: dbHandle.db,
    redis: redisHandle.client,
    keyRing: capabilityKeyRing,
    fetchImpl: capabilityFetch,
    logger,
  });
  const resilienceExecutor = createResilienceExecutor(redisHandle.client);
  const runtimeBridge = createRuntimeBridgeService({
    db: dbHandle.db,
    credentialVault,
    resilienceExecutor,
    fetchImpl: capabilityFetch,
    pricingService: opts.pricingService,
    meteringService: opts.meteringService,
    creditQueryPort: opts.creditQueryPort,
    logger,
  });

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
    leadIngestPort,
    compliancePort: createCommentMiningComplianceAdapter(complianceGuard),
    businessContextPort: createCommentMiningBusinessContextAdapter({
      db: dbHandle.db,
      publicBaseUrl: geoPublicBaseUrl,
    }),
  });

  const desktopAssetSyncDispatcher = createDesktopAssetSyncDispatcherAdapter({
    db: dbHandle.db,
    redis: redisHandle.client,
    handsGateway: desktopHandsGateway,
  });
  const { registry: systemPackRegistry, customCardBuilders } = assembleWorkerSystemPacks({
    desktopAssetSyncDispatcher,
    assetVersion:async tenantId=>{
      const {version}=await defaultCompliance.snapshotCache.getSnapshot({tenantId,channel:'GENERAL'});
      return version.startsWith('degraded')?'':version;
    },
    db: dbHandle.db,
    creditQueryPort: opts.creditQueryPort,
    skillCatalog,
    kbSearchPort: opts.kbSearchPort,
    kbManagementService: opts.kbManagementService,
    storeService,
    teamService,
    inviteService,
    agentDossierOpsService,
    agentSkillService,
    connectorQueryPort,
    complianceMerchantService,
    agentMemoryService,
    proactiveRoutineService,
    proactiveRoutineExecutor,
    leadIngestPort,
    leadHandoffBus,
    leadAttributionQueryPort,
    leadManagementService,
    webSearchProvider,
    webFetchImpl: openWebFetch,
    handsDispatcher: modelAsyncHandsAdapter,
    modelRuntime: opts.modelRuntime,
    pricingService: opts.pricingService,
    complianceGuard,
    fileQueryPort,
    desktopDispatcher,
    desktopStatusPort,
    desktopSlotSelector,
    commentMiningService,
    weatherIntelService,
    toolBillingGate: runtimeBridge.toolBillingGate,
    geoPackDeps: {
      publicBaseUrl:geoPublicBaseUrl,
      probeService: geoProbeService,
      anchorService: geoAnchorService,
      syndicateService: geoSyndicateService,
    },
    mapPackDeps: (() => {
      const mapProvider = createMapProviderFromEnv(process.env);
      const gridCache = createRedisMapGridCacheAdapter(redisHandle.client);
      const entitlementPort = {
        async getActivePlanCode(tenantId: import('@lingshu/shared').TenantId) {
          const sub = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
            subscriptionRepository.findByTenant(tx, tenantId),
          );
          return sub?.planCode ?? 'TRIAL';
        },
      };
      const creditPrecheck = {
        async assertSufficientPoints(tenantId: import('@lingshu/shared').TenantId, minPoints: number) {
          const summary = await geoCreditQueryPort.getAccountSummaryByTenantId(tenantId);
          if (summary.availablePoints < minPoints) {
            throw new Error(`可用能量点不足（剩余 ${summary.availablePoints} 点）`);
          }
        },
      };
      const compliancePort = {
        async checkText(ctx: import('@lingshu/shared').TenantContext, text: string) {
          const res = await geoComplianceCheck.checkFields(ctx, { content: text });
          return { passed: res.passed };
        },
      };
      const businessProfilePort = {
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
      const aiGenerator = createModelMapAiGeneratorAdapter({
        modelRuntime: opts.modelRuntime,
      });
      // R2-P1-1：agent-worker 装配桌面端 poi.reviews.scan 异步增强派发端口，复用既有 RedisKeys.desktopSlotCooldown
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
          if (!targetSlot) {
            return { dispatched: false, reason: 'NO_ONLINE_LOGGED_IN_SLOT' };
          }
          const cooldownRaw = await redisHandle.client.get(
            RedisKeys.desktopSlotCooldown(ctx.tenantId, targetSlot.slotId),
          );
          if (cooldownRaw) {
            return { dispatched: false, reason: 'SLOT_IN_COOLDOWN' };
          }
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
        entitlementPort,
        creditPrecheck,
        leadDedupePort: leadManagementService,
        leadIngestPort,
        compliancePort,
        aiGenerator,
        businessProfilePort,
        logger,
      });
      const poiRadarService = createMapPoiRadarService({
        db: dbHandle.db,
        mapProvider,
        entitlementPort,
        creditPrecheck,
        compliancePort,
        aiGenerator,
        businessProfilePort,
        desktopPoiScanPort,
        openWebSnippetPort: webSearchProvider
          ? {
              async searchStoreReviews(_ctx, q) {
                const res = await webSearchProvider.search({
                  query: `${q.city} ${q.storeName} 差评 评价 口碑`,
                  limit: 4,
                });
                return res.items.map((h) => `${h.title}：${h.snippet}`);
              },
            }
          : undefined,
        logger,
      });
      return { db: dbHandle.db, prospectService, poiRadarService, webSearchProvider };
    })(),
    viralPackDeps: {
      async feedAndDeconstruct(tCtx, input) {
        const inputType = input.referenceLink ? 'MANUAL_LINK' : 'MANUAL_TEXT';
        const task = await viralDraftService.feedAndDeconstruct(tCtx, {
          inputType,
          referenceLink: input.referenceLink,
          referenceText: input.referenceText,
          idempotencyKey: `agent_viral_feed_${tCtx.traceId}_${Date.now()}`,
        });
        const deconstruct = (task.deconstructJson ?? {}) as { hookType?: string; rhythmSegments?: string[] };
        return {
          id: task.id,
          title: task.title,
          hookType: deconstruct.hookType,
          highlights: deconstruct.rhythmSegments,
        };
      },
      async generateDrafts(tCtx, input) {
        const res = await viralDraftService.generateDrafts(tCtx, input.taskId, {
          platforms: [...input.platforms],
          formats: [...input.formats],
          attributionHookType: 'SECRET_CODE',
          idempotencyKey: `agent_viral_gen_${tCtx.traceId}_${Date.now()}`,
        });
        return {
          taskId: res.taskId,
          drafts: res.drafts.map((d) => ({
            id: d.id as import('@lingshu/shared').ViralDraftId,
            version: d.version,
            platform: d.platform,
            contentFormat: d.contentFormat,
            title: d.title,
            bodyText: d.bodyText,
            complianceStatus: d.complianceStatus as 'PASS' | 'WARNING' | 'BLOCKED',
            diffCheckStatus: d.diffCheckStatus as 'PASS' | 'BLOCKED',
          })),
        };
      },
      async submitOrPublish(tCtx, input) {
        const { viralRepository } = await import('@lingshu/db');
        const { drafts, slots } = await withTenantTransaction(dbHandle.db, tCtx.tenantId, async (tx) => {
          const [d, s] = await Promise.all([
            viralRepository.listDraftsByTask(tx, tCtx.tenantId, input.taskId),
            desktopRepository.listSlots(tx, tCtx.tenantId, {}),
          ]);
          return { drafts: d, slots: s };
        });
        const targets = drafts
          .map((d) => {
            const slot = slots.find((s) => s.platform === d.platform && s.health === 'READY');
            if (!slot) return null;
            return {
              draftId: d.id as import('@lingshu/shared').ViralDraftId,
              expectedVersion: d.version,
              contentSnapshotHash: d.contentSnapshotHash,
              accountSlotId: slot.id as import('@lingshu/shared').DesktopSlotId,
            };
          })
          .filter((t): t is NonNullable<typeof t> => t !== null);
        if (targets.length === 0) {
          return {
            mode: 'APPROVAL_REQUESTED' as const,
            summaryText: '当前暂无与草稿平台匹配的已就绪桌面端账号，请先在桌面端绑定账号或在追爆中心指定账号发布。',
            items: [],
          };
        }
        const res = await viralPublishService.submitOrPublish(tCtx, input.taskId, {
          targets,
          idempotencyKey: `agent_viral_pub_${tCtx.traceId}_${Date.now()}`,
        });
        if (res.mode === 'APPROVAL_REQUESTED') {
          return {
            mode: 'APPROVAL_REQUESTED' as const,
            summaryText: `已提交 ${res.approvals.length} 条发布审批单，请等待老板或店长审批。`,
            items: res.approvals.map((a) => ({
              publishItemId: a.id,
              platform: a.platform,
              platformLabel: a.platform,
              accountDisplayName: a.accountSlotId,
              status: a.status,
            })),
          };
        }
        return {
          mode: 'PUBLISHED_ENQUEUED' as const,
          summaryText: `已向桌面端派发 ${res.publishItems.length} 条矩阵发布任务。`,
          items: res.publishItems.map((it) => ({
            publishItemId: it.id,
            platform: it.platform,
            platformLabel: it.platform,
            accountDisplayName: it.accountDisplayName,
            status: it.status,
          })),
        };
      },
      async queryRadar(tCtx) {
        const items = await viralRadarService.listRadarItems(tCtx, { includeIgnored: false });
        return items.map((r) => ({ id: r.id, title: r.title, isHighPotential: r.isHighPotential }));
      },
      async queryRoi(tCtx) {
        const roi = await viralRoiService.getRoiOverview(tCtx);
        return { publishedCount: roi.summary.publishedCount, totalExposure: roi.summary.totalExposure };
      },
    },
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
    legalPackDeps: (() => {
      const legalCreditQuery = opts.creditQueryPort ?? createCreditQueryPort(createPgCreditStore(dbHandle.db));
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
      const authorityService = createLegalAuthorityService({
        invoker: legalInvoker,
        kbFallback,
      });
      const counterpartyService = createCounterpartyRiskService({
        db: dbHandle.db,
        invoker: legalInvoker,
        creditQuery: legalCreditQuery,
      });
      const fileStorage = createLegalFileStorageAdapter({
        fileQueryPort,
        fileStore,
        storageRegistry,
        logger,
      });
      const llm = opts.modelRuntime
        ? createLegalLlmAdapter({ modelRuntime: opts.modelRuntime, logger })
        : undefined;
      const playbookService = createLegalPlaybookService({ db: dbHandle.db });
      const contractReviewService = createContractReviewService({
        db: dbHandle.db,
        redis: redisHandle.client,
        authorityService,
        counterpartyService,
        creditQuery: legalCreditQuery,
        playbookQuery: playbookService,
        fileStorage,
        llm,
      });
      const ledgerService = createContractLedgerService({
        db: dbHandle.db,
        redis: redisHandle.client,
        creditQuery: legalCreditQuery,
        fileStorage,
        llm,
      });
      const templateDraftService = createLegalTemplateDraftService({
        db: dbHandle.db,
        redis: redisHandle.client,
        playbookQuery: playbookService,
        creditQuery: legalCreditQuery,
        fileStorage,
        llm,
      });
      const marketingAuditService = createMarketingAuditService({
        db: dbHandle.db,
        authorityService,
        creditQuery: legalCreditQuery,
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
        authorityService,
        counterpartyService,
        contractReviewService,
        marketingAuditService,
        ledgerService,
        templateDraftService,
        playbookService,
      };
    })(),
  });
  const kbRosterPort = createWorkerKbRosterPort({ db: dbHandle.db });
  const planBoardStore = createDbPlanBoardStore(dbHandle.db);
  const tempHireCatalogCache = createRedisCatalogPricingCache(redisHandle.client, logger);
  const introspectionPlugin = createOrchestratorIntrospectionPlugin({
    introspectionPort: createWorkerIntrospectionPort({
      db: dbHandle.db,
      cache: tempHireCatalogCache,
      creditQueryPort: opts.creditQueryPort,
    }),
  });
  const hitlGate =
    opts.hitlGate ??
    createDbHitlGateAdapter({
      db: dbHandle.db,
      toolGovernanceRegistry,
      customCardBuilders,
      async onApprovalCreatedInTx(tx, ctx, { created, cancelledApprovalIds }) {
        const now = new Date();
        if (cancelledApprovalIds.length > 0) {
          await wecomNurtureRepository.cancelPendingDraftsByApprovalIdsInTx(tx, ctx.tenantId, cancelledApprovalIds, now);
          await wecomGroupRepository.cancelPendingBroadcastsByApprovalIdsInTx(tx, ctx.tenantId, cancelledApprovalIds, now);
        }
        const args = (created.originalArgs ?? {}) as Record<string, unknown>;
        if (created.toolName === 'sys_wecom_prepare_wakeup' && typeof args.campaignId === 'string') {
          await wecomNurtureRepository.bindApprovalIdToWakeupInTx(
            tx,
            ctx.tenantId,
            args.campaignId as import('@lingshu/shared').WecomWakeupCampaignId,
            created.id as import('@lingshu/shared').HitlApprovalId,
            now,
          );
        } else if (created.toolName === 'sys_wecom_prepare_moments' && typeof args.taskId === 'string') {
          await wecomNurtureRepository.bindApprovalIdToMomentsInTx(
            tx,
            ctx.tenantId,
            args.taskId as import('@lingshu/shared').WecomMomentsTaskId,
            created.id as import('@lingshu/shared').HitlApprovalId,
            now,
          );
        } else if (created.toolName === 'sys_wecom_draft_group_broadcast' && typeof args.broadcastId === 'string') {
          await wecomGroupRepository.attachBroadcastApprovalIdInTx(
            tx,
            ctx.tenantId,
            args.broadcastId as import('@lingshu/shared').WecomGroupBroadcastId,
            created.id as import('@lingshu/shared').HitlApprovalId,
          );
        }
      },
    });
  const tempHirePricingService =
    opts.pricingService ??
    createPricingService({
      store: createPgCatalogPricingStore(dbHandle.db),
      cache: tempHireCatalogCache,
      logger,
    });
  // tempHireGate 严禁接入返回 0 余额的假 stub，未显式注入时直接装配真实 PG creditQueryPort
  const tempHireCreditQueryPort = opts.creditQueryPort ?? createCreditQueryPort(createPgCreditStore(dbHandle.db));
  const tempHireBillingQuoteService = createBillingQuoteService({
    pricingService: tempHirePricingService,
    creditQueryPort: tempHireCreditQueryPort,
    logger,
  });
  const tempHireGate = createDbTempHireGateAdapter({
    db: dbHandle.db,
    billingQuoteService: tempHireBillingQuoteService,
    getPlanAgentPolicy: (planCode) =>
      loadPlanAgentAccessPolicy({ db: dbHandle.db, cache: tempHireCatalogCache, planCode }),
  });
  const durableStore = createPgDurableStore({
    db: dbHandle.db,
    fileService,
    fileQueryPort,
    logger,
    onEventsCommitted: (tenantId, sessionId, lastSeq) =>
      coordinator.publishSessionCommitted(tenantId, sessionId, lastSeq),
  });
  const sessionStore = createPgReadOnlyArchiveStore({ db: dbHandle.db, fileQueryPort });
  const llmRecovery = createModelRecoveryAdapter({
    db: dbHandle.db,
    logger,
    ...(opts.creditService
      ? {
          releaseHold: async (ctx, holdId) => {
            await opts.creditService!.markFeeUnknown(ctx, { holdId: holdId as HoldId, kind: 'model', actionId: holdId });
          },
        }
      : {}),
  });

  const fileParseCachePort = {
    findLatestByFile: (tenantId: import('@lingshu/shared').TenantId, fileId: import('@lingshu/shared').FileId) =>
      withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        fileParseCacheRepository.findLatestByFile(tx, tenantId, fileId),
      ),
  };

  const allTools: ToolSpec[] = [
    ...createBuiltinAgentTools({
      kbSearchPort: opts.kbSearchPort,
      complianceGuard,
      fileQueryPort,
      fileParseCachePort,
      skillCatalog,
    }),
    ...(opts.extraTools ?? []),
  ];
  const toolPlane = createToolPlane({
    tools: allTools,
    complianceGuard,
    hitlGate,
    toolAuthGate: runtimeBridge.toolAuthGate,
    toolBillingGate: runtimeBridge.toolBillingGate,
    fileService,
    spillThresholdChars: opts.env.AGENT_TOOL_SPILL_THRESHOLD_CHARS,
    logger,
  });

  const selectedAssetResolver = createSelectedAssetResolverAdapter({
    db: dbHandle.db,
    fileQueryPort,
    logger,
  });

  const executor = createAgentRunExecutor({
    db: dbHandle.db,
    redis: redisHandle.client,
    fileParseCacheRepo: fileParseCacheRepository,
    modelRuntime: opts.modelRuntime,
    complianceGuard,
    fileQueryPort,
    selectedAssetResolver,
    sessionStore,
    durableStore,
    coordinator,
    toolPlane,
    capabilityProvider: runtimeBridge.capabilityProvider,
    presetResolver,
    skillCatalog,
    kbSearchPort: opts.kbSearchPort,
    kbRosterPort,
    systemPackRegistry,
    planBoardStore,
    memorySlot,
    tenantProfile,
    tempHireGate,
    plugins: [createCircuitBreakerPlugin(circuitBreaker), introspectionPlugin],
    logger,
  });

  const replayQuery = createSessionReplayQueryAdapter({ db: dbHandle.db, fileQueryPort });
  const llmPort = createModelRuntimeLlmAdapter(opts.modelRuntime);

  const inFlight = createInFlightRegistry(opts.env.AGENT_WORKER_MAX_CONCURRENCY);
  const collabDeps = { db: dbHandle.db, redis: redisHandle.client, creditQueryPort: opts.creditQueryPort };
  const checkAccess = async (ctx: import('@lingshu/shared').TenantContext, code: string) => {
    const ent = ctx.entitlements;
    if (!ent?.canExecuteActiveAiTasks || !(await presetResolver.exists?.(ctx, code))) return { allowed: false };
    const policy = ent.planCode
      ? await loadPlanAgentAccessPolicy({ db: dbHandle.db, cache: tempHireCatalogCache, planCode: ent.planCode })
      : undefined;
    const access = checkAgentAccess({
      ...ent, canExecuteActiveAiTasks: true, enabledAgents: ent.enabledAgents ?? [], allowTempHire: ent.allowTempHire ?? false,
    }, code, policy);
    return { allowed: access.decision !== 'DENIED' };
  };
  const service = createAgentHandoffService({
    ...collabDeps,
    modelRuntime: opts.modelRuntime,
    presetResolver,
    checkCommercialAccess: checkAccess,
  });
  handoffExecutorImpl = service;
  const otelTracer = createOtelGenAiTracer({
    serviceName: opts.env.OTEL_SERVICE_NAME ?? 'lingshu-agent-worker',
    endpoint: opts.env.OTEL_EXPORTER_OTLP_ENDPOINT,
  });
  const settlementHooks = [
    createProactiveRoutineSettlementHook(proactiveRoutineExecutor),
    createHandoffSettlementHook({
      LEAD: async (tx, tenantId, hInput) => {
        const res = await leadHandoffBus.onHandoffSettledInTx(tx, tenantId, {
          handoffId: hInput.handoffRow.id as import('@lingshu/shared').HandoffId,
          leadId: hInput.handoffRow.bizEntityId as import('@lingshu/shared').LeadId,
          toAgentCode: hInput.handoffRow.toAgentCode,
          sourceSessionId: hInput.handoffRow.sourceSessionId,
          sourceThreadId: hInput.handoffRow.sourceThreadId,
          sourceTurnId: hInput.handoffRow.sourceTurnId,
          outcome: hInput.outcome,
          finalText: hInput.finalText,
          errorCode: hInput.errorCode,
        });
        return {
          ...(res.icebreakerAdvisory ? { outcomeExtra: { icebreakerAdvisory: res.icebreakerAdvisory } } : {}),
          cardStateSeq: res.cardStateSeq,
        };
      },
    }),
  ];
  const poller = createTurnPoller({
    otelTracer,
    delegation: createPgDelegationDispatchAdapter({ ...collabDeps, presetResolver, checkAgentAccess: checkAccess }),
    handoff: {
      async initiateHandoff(ctx, input) {
        // 从可信会话血缘恢复根和上一跳，模型不能通过指定新根绕过防环。
        const lineage = await withTenantTransaction(dbHandle.db, ctx.tenantId, async (tx) => {
          const source = await agentSessionRepository.findById(tx, ctx.tenantId, input.sourceSessionId);
          if (!source) throw new Error('交接来源会话不存在');
          const previous = await agentHandoffRepository.findByTargetSessionId(tx, ctx.tenantId, input.sourceSessionId);
          return {
            rootSessionId: (source.rootSessionId ?? source.id) as import('@lingshu/shared').SessionId,
            parentHandoffId: previous?.id as import('@lingshu/shared').HandoffId | undefined,
          };
        });
        return service.initiateHandoff(ctx, { ...input, ...lineage });
      },
    },
    env: opts.env,
    db: dbHandle.db,
    pubsub: pubsubHandle.client,
    coordinator,
    durableStore,
    llmRecovery,
    toolPlane,
    capabilityProvider: runtimeBridge.capabilityProvider,
    resolveSystemPackTool: async (ctx, packCode, toolName, agentCode, presetVersion) => {
      const planCode = ctx.entitlements?.planCode ?? 'TRIAL';
      if (!agentCode || agentCode === 'orchestrator') {
        return systemPackRegistry.resolveToolForContext(ctx, planCode, packCode, toolName);
      }
      const preset = await presetResolver
        .resolve(ctx, agentCode, { pinnedVersion: presetVersion ?? undefined })
        .catch(() => null);
      const packBindings = preset?.harnessPolicy?.systemPackBindings ?? [];
      return systemPackRegistry.resolveToolForContext(ctx, planCode, packCode, toolName, { packBindings });
    },
    executor,
    proactiveRoutineExecutor,
    settlementHooks,
    inFlight,
    logger,
  });
  await poller.start();

  async function isReady(): Promise<boolean> {
    if (!inFlight.canAccept()) return false;
    const [pgOk, redisOk] = await Promise.all([
      dbHandle.pool.query('SELECT 1').then(() => true).catch(() => false),
      redisHandle.ping().catch(() => false),
    ]);
    return pgOk && redisOk;
  }

  const internalServer: AgentWorkerInternalServer = await startAgentWorkerInternalServer({
    host: opts.env.AGENT_WORKER_HOST,
    port: opts.env.AGENT_WORKER_PORT,
    internalToken: opts.env.AGENT_INTERNAL_TOKEN,
    isReady,
    inFlightCount: () => inFlight.count(),
    onFork: (forkPayload) =>
      executeForkSandboxRun(
        {
          replayQuery,
          llmPort,
          toolPlane,
          outputPipelineFactory: ({ ctx, mode, sink }) =>
            createDualChannelOutputPipeline({ ctx, mode, complianceGuard, emitter: sink, logger }),
          attachmentResolver: {
            async resolve() {
              return { userImages: [], documentAttachments: [] };
            },
          },
          presetResolver,
          skillCatalog,
          memorySlot,
          tenantProfile,
          logger,
        },
        forkPayload,
      ),
    logger,
  });

  return {
    logger,
    launcher: executor.launcher,
    port: internalServer.port,
    workerId: poller.workerId,
    isReady,
    triggerPoll: poller.triggerDrain,
    async close() {
      await poller.stop();
      await inFlight.beginGracefulDrain(opts.env.AGENT_SHUTDOWN_GRACE_MS);
      await internalServer.close();
      await desktopHandsGateway.close();
      await wecomQueueRegistry.close().catch(() => undefined);
      await desktopRpcSub.quit().catch(() => desktopRpcSub.disconnect());
      await otelTracer.flush();
      await pubsubHandle.close();
      if (ownsRedis) await redisHandle.close();
      if (ownsDb) await dbHandle.close();
    },
  };
}
