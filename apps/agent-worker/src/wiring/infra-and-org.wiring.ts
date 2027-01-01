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
  createDesktopSlotSelector,
  createPgCustomRoutineTurnDispatchAdapter,
  createPgDesktopHandsGatewayStore,
  createProactiveBriefAggregator,
  createProactiveCreditQueryAdapter,
  createProactiveProbeRunner,
  createProactiveRoutineExecutor,
  createProactiveRoutineService,
  createRedisDesktopStatusPort,
  createWeatherIntelService,
  type AgentOpsConnectorQueryPort,
} from '@lingshu/core-domains/agent-ops';
import { createAssetDistribution } from '@lingshu/core-domains/assets';
import {
  createComplianceMerchantService,
  registerComplianceFileScenePolicies,
} from '@lingshu/core-domains/compliance';
import { createCreditQueryPort, createPgCreditStore, type CreditQueryPort } from '@lingshu/core-domains/credit';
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
} from '@lingshu/core-domains/infra/storage';
import {
  createLeadAttributionQueryService,
  createLeadDomainEventBus,
  createLeadHandoffBusService,
  createLeadIngestService,
  createLeadManagementService,
  type LeadAgentHandoffExecutorPort,
} from '@lingshu/core-domains/lead';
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
  capabilityConnectorRepository,
  capabilityCredentialRepository,
  complianceEvolutionRepository,
  complianceRepository,
  createDbPool,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  AgentToolGovernanceRegistry,
  createAgentCircuitBreaker,
  createDbMemorySlotAdapter,
  createDbPresetResolverAdapter,
  createDbSkillCatalogAdapter,
  createModelAsyncHandsAdapter,
  createPgTenantProfileAdapter,
  createRedisAgentCoordinator,
  createRedisDesktopHandsGateway,
  registerSystemPackGovernanceSpecs,
} from '@lingshu/agent-runtime';
import {
  createModelRuntimeComplianceRewriteAdapter,
  createModelRuntimeSemanticReviewAdapter,
  type ModelRuntimeClient,
} from '@lingshu/model-runtime';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import {
  COMPLIANCE_LIMITS,
  PLATFORM_TENANT_ID,
  createLogger,
  type ComplianceWordId,
  type Logger,
} from '@lingshu/shared';
import type { BuildAgentWorkerAppOptions } from '../worker-app.js';
import { createDesktopPackDispatcherAdapter } from '../adapters/desktop-pack-dispatcher.adapter.js';
import { createDesktopAssetSyncDispatcherAdapter } from '../adapters/desktop-asset-sync-dispatcher.adapter.js';
import { resolveWebSearchProvider } from '../infra/web-search/index.js';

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

/** 基础设施装配上下文（显式接口以兼容 declaration emit） */
export interface WorkerBaseContext {
  readonly logger: Logger;
  readonly ownsDb: boolean;
  readonly ownsRedis: boolean;
  readonly dbHandle: DbPoolHandle;
  readonly redisHandle: RedisHandle;
  readonly pubsubHandle: RedisHandle;
  readonly storageRegistry: ReturnType<typeof createStorageProviderRegistry>;
  readonly fileStore: ReturnType<typeof createPgFileStore>;
  readonly fileService: ReturnType<typeof createFileService>;
  readonly fileQueryPort: ReturnType<typeof createFileQueryPort>;
  readonly defaultCompliance: ReturnType<typeof buildDefaultComplianceGuard>;
  readonly complianceGuard: ComplianceGuardService;
  readonly complianceMerchantService: ReturnType<typeof createComplianceMerchantService>;
  readonly redisLock: ReturnType<typeof createRedisLock>;
  readonly storeService: Parameters<typeof import('../system-packs/index.js').assembleWorkerSystemPacks>[0]['storeService'];
  readonly teamService: Parameters<typeof import('../system-packs/index.js').assembleWorkerSystemPacks>[0]['teamService'];
  readonly inviteService: Parameters<typeof import('../system-packs/index.js').assembleWorkerSystemPacks>[0]['inviteService'];
  readonly connectorQueryPort: AgentOpsConnectorQueryPort;
  readonly coordinator: ReturnType<typeof createRedisAgentCoordinator>;
  readonly circuitBreaker: ReturnType<typeof createAgentCircuitBreaker>;
  readonly tenantProfile: ReturnType<typeof createPgTenantProfileAdapter>;
  readonly presetResolver: ReturnType<typeof createDbPresetResolverAdapter>;
  readonly skillCatalog: ReturnType<typeof createDbSkillCatalogAdapter>;
  readonly memorySlot: ReturnType<typeof createDbMemorySlotAdapter>;
  readonly toolGovernanceRegistry: AgentToolGovernanceRegistry;
  readonly agentSkillService: ReturnType<typeof createAgentSkillService>;
  readonly agentMemoryService: ReturnType<typeof createAgentMemoryService>;
  readonly agentDossierOpsService: ReturnType<typeof createAgentDossierOpsService>;
  readonly desktopStatusPort: ReturnType<typeof createRedisDesktopStatusPort>;
  readonly desktopSlotSelector: ReturnType<typeof createDesktopSlotSelector>;
  readonly capabilityFetch: ReturnType<typeof createSsrfSafeFetch>;
  readonly credentialVault: ReturnType<typeof createCredentialVaultService>;
  readonly resilienceExecutor: ReturnType<typeof createResilienceExecutor>;
  readonly runtimeBridge: ReturnType<typeof createRuntimeBridgeService>;
  readonly weatherIntelService: ReturnType<typeof createWeatherIntelService>;
  readonly proactiveRoutineService: ReturnType<typeof createProactiveRoutineService>;
  readonly proactiveRoutineExecutor: ReturnType<typeof createProactiveRoutineExecutor>;
  readonly webSearchProvider: ReturnType<typeof resolveWebSearchProvider>;
  readonly openWebFetch: ReturnType<typeof createSsrfSafeFetch>;
  readonly modelAsyncHandsAdapter: ReturnType<typeof createModelAsyncHandsAdapter>;
  readonly leadEventBus: ReturnType<typeof createLeadDomainEventBus>;
  readonly leadAttributionQueryPort: ReturnType<typeof createLeadAttributionQueryService>;
  readonly leadManagementService: ReturnType<typeof createLeadManagementService>;
  readonly leadHandoffBus: ReturnType<typeof createLeadHandoffBusService>;
  readonly leadIngestPort: ReturnType<typeof createLeadIngestService>;
  readonly desktopRpcSub: RedisHandle['client'];
  readonly desktopHandsGateway: Awaited<ReturnType<typeof createRedisDesktopHandsGateway>>;
  readonly desktopDispatcher: ReturnType<typeof createDesktopPackDispatcherAdapter>;
  readonly desktopAssetSyncDispatcher: ReturnType<typeof createDesktopAssetSyncDispatcherAdapter>;
  readonly creditQueryPort: CreditQueryPort;
  readonly assetDistribution: {
    readonly registerOrReleaseAssetReference: ReturnType<typeof createAssetDistribution>['registerOrReleaseAssetReference'];
    readonly syncAssetReferencesInTx: ReturnType<typeof createAssetDistribution>['syncAssetReferencesInTx'];
    readonly syncAssetReferencesSystemInTx: ReturnType<typeof createAssetDistribution>['syncAssetReferencesSystemInTx'];
    readonly recordAssetUsage: ReturnType<typeof createAssetDistribution>['recordAssetUsage'];
    readonly recordAssetUsageSystemInTx: ReturnType<typeof createAssetDistribution>['recordAssetUsageSystemInTx'];
    readonly syncWorkAttributionContributionInTx: ReturnType<typeof createAssetDistribution>['syncWorkAttributionContributionInTx'];
    readonly searchAssetsForSystem: ReturnType<typeof createAssetDistribution>['searchAssetsForSystem'];
    readonly resolveAssetsForWecomDispatch: ReturnType<typeof createAssetDistribution>['resolveAssetsForWecomDispatch'];
  };
  readonly geoPublicBaseUrl: string;
  readonly lateHooks: {
    viralBenchmarkSweepFn:
      | ((input: { readonly ctx: import('@lingshu/shared').TenantContext }) => Promise<{
          readonly newHighPotentialCount: number;
          readonly summaryText: string;
          readonly bullets: readonly string[];
        }>)
      | null;
    wecomNurtureRoutineTriggerFn:
      | ReturnType<typeof import('@lingshu/core-domains/wecom').createWecomNurtureRoutineTrigger>
      | null;
    handoffExecutorImpl: LeadAgentHandoffExecutorPort | null;
  };
}

/** 装配 Worker 基础设施、组织/合规/主动任务、线索与桌面网关底座 */
export async function wireInfraAndOrg(opts: BuildAgentWorkerAppOptions): Promise<WorkerBaseContext> {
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
  const complianceGuard: ComplianceGuardService = opts.complianceGuard ?? defaultCompliance.guardService;
  const complianceMerchantService = createComplianceMerchantService({
    db: dbHandle.db,
    snapshotCache: defaultCompliance.snapshotCache,
    guardService: complianceGuard,
    fileQueryPort,
    fileService,
    logger,
  });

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
    countNonOwnerByStore: (tenantId, storeId, tx) => resolvedStoreMember!.countNonOwnerByStore(tenantId, storeId, tx),
    listNonOwnerIdsByStore: (tenantId, storeId, tx) => resolvedStoreMember!.listNonOwnerIdsByStore(tenantId, storeId, tx),
    reassignOwnerStoreIfMatched: (tenantId, deletedStoreId, nextStoreId, tx) =>
      resolvedStoreMember!.reassignOwnerStoreIfMatched(tenantId, deletedStoreId, nextStoreId, tx),
    countStoreMembersMap: (tenantId, tx) => resolvedStoreMember!.countStoreMembersMap(tenantId, tx),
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
  const storeService = createStoreService({ storeStore, sessionStore: authSessionStore, logger });
  const teamService = createTeamService({ teamStore, sessionStore: authSessionStore, smsProvider, logger });
  const inviteService = createInviteService({ teamStore, smsProvider, logger });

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
  const agentMemoryService = createAgentMemoryService({ db: dbHandle.db, governancePort: toolGovernanceRegistry });
  const agentDossierOpsService = createAgentDossierOpsService({ db: dbHandle.db, connectorQueryPort });
  const desktopStatusPort = createRedisDesktopStatusPort({ db: dbHandle.db, redis: redisHandle.client });
  const desktopSlotSelector = createDesktopSlotSelector({ db: dbHandle.db, redis: redisHandle.client });

  const allowLocalhostDev = process.env.CAPABILITY_ALLOW_LOCALHOST_DEV === 'true';
  const capabilityFetch = createSsrfSafeFetch({ allowLocalhostDev });
  const capabilityKeyRing = resolveCredentialKeyRing(process.env);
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

  const weatherPlatformInvoker = createPlatformConnectorInvoker({
    db: dbHandle.db,
    redis: redisHandle.client,
    credentialVault,
    resilienceExecutor,
    meteringService: opts.meteringService,
    fetchImpl: capabilityFetch,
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

  const lateHooks: {
    viralBenchmarkSweepFn:
      | ((input: { readonly ctx: import('@lingshu/shared').TenantContext }) => Promise<{
          readonly newHighPotentialCount: number;
          readonly summaryText: string;
          readonly bullets: readonly string[];
        }>)
      | null;
    wecomNurtureRoutineTriggerFn:
      | ReturnType<typeof import('@lingshu/core-domains/wecom').createWecomNurtureRoutineTrigger>
      | null;
    handoffExecutorImpl: LeadAgentHandoffExecutorPort | null;
  } = {
    viralBenchmarkSweepFn: null,
    wecomNurtureRoutineTriggerFn: null,
    handoffExecutorImpl: null,
  };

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
    viralBenchmarkSweepTrigger: async ({ ctx }) => {
      if (!lateHooks.viralBenchmarkSweepFn) {
        return { newHighPotentialCount: 0, summaryText: '追爆巡检执行器初始化中', bullets: [] };
      }
      return lateHooks.viralBenchmarkSweepFn({ ctx });
    },
    wecomNurtureRoutineTrigger: async (input) => {
      if (!lateHooks.wecomNurtureRoutineTriggerFn) {
        return { summaryText: '企微养熟巡检执行器初始化中' };
      }
      return lateHooks.wecomNurtureRoutineTriggerFn(input);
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
        if (!lateHooks.handoffExecutorImpl) throw new Error('AgentHandoffService 尚未初始化');
        return lateHooks.handoffExecutorImpl.initiateBackgroundOrSessionHandoff(ctx, input);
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
  const desktopAssetSyncDispatcher = createDesktopAssetSyncDispatcherAdapter({
    db: dbHandle.db,
    redis: redisHandle.client,
    handsGateway: desktopHandsGateway,
  });

  const creditQueryPort = opts.creditQueryPort ?? createCreditQueryPort(createPgCreditStore(dbHandle.db));
  const assetDistribution = createAssetDistribution({
    db: dbHandle.db,
    version: async (tenantId) => {
      const { version } = await defaultCompliance.snapshotCache.getSnapshot({ tenantId, channel: 'GENERAL' });
      return version.startsWith('degraded') ? '' : version;
    },
  });

  return {
    logger,
    ownsDb,
    ownsRedis,
    dbHandle,
    redisHandle,
    pubsubHandle,
    storageRegistry,
    fileStore,
    fileService,
    fileQueryPort,
    defaultCompliance,
    complianceGuard,
    complianceMerchantService,
    redisLock,
    storeService,
    teamService,
    inviteService,
    connectorQueryPort,
    coordinator,
    circuitBreaker,
    tenantProfile,
    presetResolver,
    skillCatalog,
    memorySlot,
    toolGovernanceRegistry,
    agentSkillService,
    agentMemoryService,
    agentDossierOpsService,
    desktopStatusPort,
    desktopSlotSelector,
    capabilityFetch,
    credentialVault,
    resilienceExecutor,
    runtimeBridge,
    weatherIntelService,
    proactiveRoutineService,
    proactiveRoutineExecutor,
    webSearchProvider,
    openWebFetch,
    modelAsyncHandsAdapter,
    leadEventBus,
    leadAttributionQueryPort,
    leadManagementService,
    leadHandoffBus,
    leadIngestPort,
    desktopRpcSub,
    desktopHandsGateway,
    desktopDispatcher,
    desktopAssetSyncDispatcher,
    creditQueryPort,
    assetDistribution,
    geoPublicBaseUrl: process.env.GEO_PUBLIC_BASE_URL || 'http://localhost:3010',
    lateHooks,
  };
}
