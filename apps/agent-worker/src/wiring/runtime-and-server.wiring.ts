import { checkAgentAccess } from '@lingshu/billing';
import {
  createBillingQuoteService,
  createPgCatalogPricingStore,
  createPricingService,
  createRedisCatalogPricingCache,
  loadPlanAgentAccessPolicy,
} from '@lingshu/core-domains/catalog-pricing';
import {
  agentHandoffRepository,
  agentSessionRepository,
  fileParseCacheRepository,
  wecomGroupRepository,
  wecomNurtureRepository,
  withTenantTransaction,
} from '@lingshu/db';
import {
  createAgentHandoffService,
  createAgentRunExecutor,
  createBuiltinAgentTools,
  createCircuitBreakerPlugin,
  createDbHitlGateAdapter,
  createDbPlanBoardStore,
  createDbTempHireGateAdapter,
  createDualChannelOutputPipeline,
  createModelRecoveryAdapter,
  createModelRuntimeLlmAdapter,
  createOrchestratorIntrospectionPlugin,
  createPgDurableStore,
  createPgReadOnlyArchiveStore,
  createSessionReplayQueryAdapter,
  createToolPlane,
  executeForkSandboxRun,
  type HitlCustomCardBuilder,
  type ToolSpec,
} from '@lingshu/agent-runtime';
import { createOtelGenAiTracer, type HoldId } from '@lingshu/shared';
import type { BuildAgentWorkerAppOptions } from '../worker-app.js';
import type { WorkerBaseContext } from './infra-and-org.wiring.js';
import { createPgDelegationDispatchAdapter } from '../adapters/pg-delegation-handoff.adapter.js';
import { createSelectedAssetResolverAdapter } from '../adapters/selected-asset-resolver.adapter.js';
import { createInFlightRegistry } from '../in-flight-registry.js';
import { startAgentWorkerInternalServer, type AgentWorkerInternalServer } from '../internal-server.js';
import { createWorkerIntrospectionPort, createWorkerKbRosterPort } from '../introspection-adapter.js';
import { createHandoffSettlementHook, createProactiveRoutineSettlementHook } from '../settlement-hooks.js';
import { createTurnPoller } from '../turn-poller.js';

/** 装配 Agent Runtime 内核、HITL/TempHire/ToolPlane、TurnPoller 与 Fork 内部服务 */
export async function wireRuntimeAndServer(
  opts: BuildAgentWorkerAppOptions,
  base: WorkerBaseContext,
  packs: {
    readonly systemPackRegistry: ReturnType<typeof import('../system-packs/index.js').assembleWorkerSystemPacks>['registry'];
    readonly customCardBuilders: ReadonlyMap<string, HitlCustomCardBuilder>;
  },
) {
  const {
    dbHandle,
    redisHandle,
    pubsubHandle,
    logger,
    complianceGuard,
    fileService,
    fileQueryPort,
    coordinator,
    circuitBreaker,
    tenantProfile,
    presetResolver,
    skillCatalog,
    memorySlot,
    toolGovernanceRegistry,
    runtimeBridge,
    proactiveRoutineExecutor,
    leadHandoffBus,
    creditQueryPort,
  } = base;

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
      customCardBuilders: packs.customCardBuilders,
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
  const tempHireBillingQuoteService = createBillingQuoteService({
    pricingService: tempHirePricingService,
    creditQueryPort,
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
    systemPackRegistry: packs.systemPackRegistry,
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
    const access = checkAgentAccess(
      {
        ...ent,
        canExecuteActiveAiTasks: true,
        enabledAgents: ent.enabledAgents ?? [],
        allowTempHire: ent.allowTempHire ?? false,
      },
      code,
      policy,
    );
    return { allowed: access.decision !== 'DENIED' };
  };

  const handoffService = createAgentHandoffService({
    ...collabDeps,
    modelRuntime: opts.modelRuntime,
    presetResolver,
    checkCommercialAccess: checkAccess,
  });
  base.lateHooks.handoffExecutorImpl = handoffService;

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
        const lineage = await withTenantTransaction(dbHandle.db, ctx.tenantId, async (tx) => {
          const source = await agentSessionRepository.findById(tx, ctx.tenantId, input.sourceSessionId);
          if (!source) throw new Error('交接来源会话不存在');
          const previous = await agentHandoffRepository.findByTargetSessionId(tx, ctx.tenantId, input.sourceSessionId);
          return {
            rootSessionId: (source.rootSessionId ?? source.id) as import('@lingshu/shared').SessionId,
            parentHandoffId: previous?.id as import('@lingshu/shared').HandoffId | undefined,
          };
        });
        return handoffService.initiateHandoff(ctx, { ...input, ...lineage });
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
        return packs.systemPackRegistry.resolveToolForContext(ctx, planCode, packCode, toolName);
      }
      const preset = await presetResolver
        .resolve(ctx, agentCode, { pinnedVersion: presetVersion ?? undefined })
        .catch(() => null);
      const packBindings = preset?.harnessPolicy?.systemPackBindings ?? [];
      return packs.systemPackRegistry.resolveToolForContext(ctx, planCode, packCode, toolName, { packBindings });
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
    launcher: executor.launcher,
    poller,
    inFlight,
    otelTracer,
    internalServer,
    isReady,
  };
}
