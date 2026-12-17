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
import type { MeteringService, PricingService } from '@lingshu/core-domains/catalog-pricing';
import type { CreditQueryPort, CreditService } from '@lingshu/core-domains/credit';
import {
  createFileQueryPort,
  createFileScenePolicyRegistry,
  createFileService,
  createPgFileStore,
  registerAgentFileScenePolicies,
} from '@lingshu/core-domains/file';
import {
  createMockTencentCosAdapter,
  createProdTencentCosAdapter,
  createStorageProviderRegistry,
  type StorageProviderPort,
} from '@lingshu/core-domains/infra/storage';
import {
  agentSessionRepository,
  agentHandoffRepository,
  complianceEvolutionRepository,
  complianceRepository,
  createDbPool,
  fileParseCacheRepository,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  AgentToolGovernanceRegistry,
  createAgentHandoffService,
  createAgentCircuitBreaker,
  createAgentRunExecutor,
  createBuiltinAgentTools,
  createCircuitBreakerPlugin,
  createDbHitlGateAdapter,
  createDbMemorySlotAdapter,
  createDbPlanBoardStore,
  createDbPresetResolverAdapter,
  createDbSkillCatalogAdapter,
  createDbTempHireGateAdapter,
  createDualChannelOutputPipeline,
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
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  COMPLIANCE_LIMITS,
  createLogger,
  createOtelGenAiTracer,
  type ComplianceWordId,
  type HoldId,
  type Logger,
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
import { loadWorkerPlanAgentPolicy, loadWorkerTempHireUnitPoints } from './plan-policy.js';
import { assembleWorkerSystemPacks } from './system-packs/index.js';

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
): ComplianceGuardService {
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
  return createComplianceGuardService({
    snapshotCache,
    rewritePort: createModelRuntimeComplianceRewriteAdapter(modelRuntime),
    semanticReviewPort: createModelRuntimeSemanticReviewAdapter(modelRuntime),
    logger,
  });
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
  const fileStore = createPgFileStore(dbHandle.db);
  const fileService = createFileService({ fileStore, policyRegistry: filePolicyRegistry, storageRegistry, logger });
  const fileQueryPort = createFileQueryPort({ fileStore, storageRegistry });

  const complianceGuard =
    opts.complianceGuard ??
    buildDefaultComplianceGuard(dbHandle.db, redisHandle.client, opts.modelRuntime, logger);
  const coordinator = createRedisAgentCoordinator(redisHandle.client);
  const circuitBreaker = createAgentCircuitBreaker(redisHandle.client);
  const tenantProfile = createPgTenantProfileAdapter({ db: dbHandle.db, logger });
  const presetResolver = createDbPresetResolverAdapter({ db: dbHandle.db });
  const skillCatalog = createDbSkillCatalogAdapter({ db: dbHandle.db, tenantProfile });
  const memorySlot = createDbMemorySlotAdapter({ db: dbHandle.db });
  const toolGovernanceRegistry = opts.toolGovernanceRegistry ?? new AgentToolGovernanceRegistry();
  registerSystemPackGovernanceSpecs(toolGovernanceRegistry);
  const { registry: systemPackRegistry, customCardBuilders } = assembleWorkerSystemPacks({
    db: dbHandle.db,
    creditQueryPort: opts.creditQueryPort,
    skillCatalog,
    kbSearchPort: opts.kbSearchPort,
    kbManagementService: opts.kbManagementService,
  });
  const kbRosterPort = createWorkerKbRosterPort({ db: dbHandle.db });
  const planBoardStore = createDbPlanBoardStore(dbHandle.db);
  const introspectionPlugin = createOrchestratorIntrospectionPlugin({
    introspectionPort: createWorkerIntrospectionPort({
      db: dbHandle.db,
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
  const tempHireGate = createDbTempHireGateAdapter({
    db: dbHandle.db,
    getPlanAgentPolicy: (planCode) => loadWorkerPlanAgentPolicy(dbHandle.db, planCode),
    getTempHireUnitPoints: () => loadWorkerTempHireUnitPoints(dbHandle.db),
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
    const policy = ent.planCode ? await loadWorkerPlanAgentPolicy(dbHandle.db, ent.planCode) : undefined;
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
  const otelTracer = createOtelGenAiTracer({
    serviceName: opts.env.OTEL_SERVICE_NAME ?? 'lingshu-agent-worker',
    endpoint: opts.env.OTEL_EXPORTER_OTLP_ENDPOINT,
  });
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
      await otelTracer.flush();
      await pubsubHandle.close();
      if (ownsRedis) await redisHandle.close();
      if (ownsDb) await dbHandle.close();
    },
  };
}
