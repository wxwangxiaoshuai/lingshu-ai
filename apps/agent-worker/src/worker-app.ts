import {
  createComplianceGuardService,
  createVersionedSnapshotCache,
  type ComplianceGuardService,
  type DfaRuleEntry,
} from '@lingshu/compliance';
import {
  createCredentialVaultService,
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
  createRedisDesktopStatusPort,
  createPgCustomRoutineTurnDispatchAdapter,
  createProactiveBriefAggregator,
  createProactiveCreditQueryAdapter,
  createProactiveProbeRunner,
  createProactiveRoutineExecutor,
  createProactiveRoutineService,
  type AgentOpsConnectorQueryPort,
} from '@lingshu/core-domains/agent-ops';
import { createAssetDistribution } from '@lingshu/core-domains/assets';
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
  fileParseCacheRepository,
  subscriptionRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  createGeoAnchorService,
  createGeoBusinessProfileReader,
  createGeoComplianceAdapter,
  createGeoCreditPrecheckAdapter,createGeoCreditDeductAdapter,
  createGeoDesktopDispatchAdapter,
  createGeoProbeService,
  createGeoSyndicateService,
  type GeoPublicCachePort,
  type GeoSubscriptionReaderPort,
} from '@lingshu/core-domains/geo';
import { createLeadAttributionRuleSyncService } from '@lingshu/core-domains/lead';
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
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import {
  COMPLIANCE_LIMITS,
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
import { createDesktopPackDispatcherAdapter } from './adapters/desktop-pack-dispatcher.adapter.js';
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
  const proactiveBriefAggregator = createProactiveBriefAggregator({
    db: dbHandle.db,
    creditQueryPort: proactiveCreditQueryAdapter,
    desktopStatusPort,
  });
  const proactiveProbeRunner = createProactiveProbeRunner({
    db: dbHandle.db,
    routineService: proactiveRoutineService,
    creditQueryPort: proactiveCreditQueryAdapter,
    desktopStatusPort,
  });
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
    cloudSearch: opts.env.WEB_SEARCH_PROVIDER==='bocha'?geoCloudSearch:undefined,
    creditDeduct:opts.creditService?createGeoCreditDeductAdapter(opts.creditService):undefined,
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
    leadAttributionQuery: leadAttributionQueryPort,
    leadAttributionRuleSync: createLeadAttributionRuleSyncService(),
  });

  const { registry: systemPackRegistry, customCardBuilders } = assembleWorkerSystemPacks({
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
    geoPackDeps: {
      publicBaseUrl:geoPublicBaseUrl,
      probeService: geoProbeService,
      anchorService: geoAnchorService,
      syndicateService: geoSyndicateService,
    },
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

  const executor = createAgentRunExecutor({
    db: dbHandle.db,
    redis: redisHandle.client,
    fileParseCacheRepo: fileParseCacheRepository,
    modelRuntime: opts.modelRuntime,
    complianceGuard,
    fileQueryPort,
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
    resolveSystemPackTool: async (ctx, packCode, toolName) =>
      systemPackRegistry.resolveToolForContext(ctx, ctx.entitlements?.planCode ?? 'LITE', packCode, toolName),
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
      await desktopRpcSub.quit().catch(() => desktopRpcSub.disconnect());
      await otelTracer.flush();
      await pubsubHandle.close();
      if (ownsRedis) await redisHandle.close();
      if (ownsDb) await dbHandle.close();
    },
  };
}
