import {
  AGENT_KERNEL_INVARIANTS,
  AppError,
  resolveHarnessRunPolicy,
  type Logger,
} from '@lingshu/shared';
import {
  createDefaultPresetResolverPort,
  createFallbackTenantProfilePort,
  createNoopMemorySlotPort,
  createNoopSkillCatalogPort,
  type CapabilityProviderPort,
  type MemorySlotPort,
  type PresetResolverPort,
  type SkillCatalogPort,
  type TenantProfilePort,
} from '../ports/extension-ports.js';
import {
  finalizeTurnOutput,
  resolveRunTerminalAppError,
  startRunTimers,
} from './engine-helpers.js';
import { persistRunMetrics, prepareRunContext } from './engine-prepare.js';
import { HarnessGuardTracker } from './guard.js';
import { AgentPluginPipeline, type AgentHarnessPlugin, type RunPluginContext } from './plugin.js';
import { buildTempHireSuspendResult, evaluateTempHireEntryGate } from './resume-handler.js';
import { createRunScope } from './run-scope.js';
import type { TempHireGatePort } from './hitl-types.js';
import { executeAgentStepLoop, type StepLoopCounters } from './step-loop.js';
import type { CoreToolPlane } from './tool-plane.js';
import type {
  ArchiveStorePort,
  AttachmentResolverPort,
  ExecuteAgentRunInput,
  ExecuteAgentRunResult,
  LingshuSessionEvent,
  LlmStreamPort,
  OutputPipelineFactory,
  RunCoordinationPort,
  RunMetricsRecorderPort,
  StreamSinkPort,
} from './types.js';

export { resolveRunTerminalAppError };

export interface AgentRuntimeEngineDeps {
  readonly llmPort: LlmStreamPort;
  readonly archiveStore: ArchiveStorePort;
  readonly toolPlane: CoreToolPlane;
  readonly outputPipelineFactory: OutputPipelineFactory;
  readonly attachmentResolver: AttachmentResolverPort;
  readonly coordination: RunCoordinationPort;
  readonly metricsRecorder: RunMetricsRecorderPort;
  readonly createStreamSink: (input: ExecuteAgentRunInput) => StreamSinkPort;
  readonly presetResolver?: PresetResolverPort;
  readonly capabilityProvider?: CapabilityProviderPort;
  readonly skillCatalog?: SkillCatalogPort;
  readonly memorySlot?: MemorySlotPort;
  readonly tenantProfile?: TenantProfilePort;
  readonly tempHireGate?: TempHireGatePort;
  readonly plugins?: readonly AgentHarnessPlugin[];
  readonly maxHistoryTokens?: number;
  readonly keepRecentMessages?: number;
  readonly logger: Logger;
}

function createInitialCounters(): StepLoopCounters {
  return {
    ttftMs: null,
    firstStepMs: null,
    toolCallCount: 0,
    toolSuccessCount: 0,
    toolErrorCount: 0,
    toolTotalMs: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheHitTokens: 0,
    archiveVersion: 0,
    archiveFileId: null,
    errorCode: null,
  };
}

/** 极简独立多租户 AgentRuntimeEngine（零业务域耦合） */
export function createAgentRuntimeEngine(deps: AgentRuntimeEngineDeps) {
  const presetResolver = deps.presetResolver ?? createDefaultPresetResolverPort();
  const skillCatalog = deps.skillCatalog ?? createNoopSkillCatalogPort();
  const memorySlot = deps.memorySlot ?? createNoopMemorySlotPort();
  const tenantProfile = deps.tenantProfile ?? createFallbackTenantProfilePort();
  const pluginPipeline = new AgentPluginPipeline(deps.plugins ?? []);

  async function executeRun(dispatchInput: ExecuteAgentRunInput): Promise<ExecuteAgentRunResult> {
    // 挂起恢复沿用发起轮的范围，空数组仍表示禁用全部外部工具。
    const input = {
      ...dispatchInput,
      selectedConnectorIds: dispatchInput.authResumeContext?.checkpointRef?.selectedConnectorIds
        ?? dispatchInput.resumeContext?.selectedConnectorIds
        ?? dispatchInput.selectedConnectorIds,
    };
    const startedAtMs = Date.now();
    const agentCode = input.agentCode ?? AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
    const preset = await presetResolver.resolve(input.ctx, agentCode, { pinnedVersion: input.presetVersion });
    const policy = resolveHarnessRunPolicy({ ...preset.harnessPolicy, ...input.policy });
    const scope = createRunScope({
      tenantContext: input.ctx,
      sessionId: input.sessionId,
      runId: input.runId,
      policy,
      parentSignal: input.externalAbortSignal,
    });
    const guard = new HarnessGuardTracker(policy);
    const sink = input.streamSinkOverride ?? deps.createStreamSink(input);
    const stopTimers = startRunTimers({
      scope,
      coordination: deps.coordination,
      skipLockCheck: input.skipLockCheck,
      publishToStream: input.publishToStream ?? true,
      streamTtlSeconds: input.streamTtlSeconds ?? 900,
      logger: deps.logger,
    });

    const counters = createInitialCounters();
    let finalPlainText = '';
    let stablePrefixHash = '';

    try {
      const initialCancelReason = deps.coordination.getCancelReason
        ? await deps.coordination.getCancelReason(input.ctx.tenantId, input.runId)
        : (await deps.coordination.isCancelled(input.ctx.tenantId, input.runId))
          ? 'USER_ABORTED'
          : null;
      if (initialCancelReason) scope.abortWithReason(initialCancelReason);

      const loaded = await deps.archiveStore.loadSessionArchive(input.ctx.tenantId, input.sessionId);
      counters.archiveVersion = loaded.archiveVersion;
      counters.archiveFileId = loaded.archiveFileId;
      const events: LingshuSessionEvent[] = [...loaded.events];
      const pushEvent = (
        type: LingshuSessionEvent['type'],
        data: Record<string, unknown>,
        extra?: { readonly ignorable?: true; readonly surfaceOp?: LingshuSessionEvent['surfaceOp'] },
      ) => {
        events.push({
          type,
          seq: events.length,
          time: Date.now(),
          data,
          ...(extra?.ignorable ? { ignorable: true } : {}),
          ...(extra?.surfaceOp ? { surfaceOp: extra.surfaceOp } : {}),
        });
      };

      const allowExternal = preset.allowExternalConnectors !== false;
      const effectiveAllowedTools =
        allowExternal &&
        deps.capabilityProvider &&
        deps.toolPlane.hasStaticTool('connector_load') &&
        !preset.allowedTools.includes('connector_load')
          ? [...preset.allowedTools, 'connector_load']
          : preset.allowedTools;

      const pluginCtx: RunPluginContext = {
        scope,
        input,
        agentCode,
        sink,
        events,
        loadedEventCount: loaded.events.length,
        systemPromptExtras: [],
        modelProfileKey: preset.modelProfileKey ?? 'chat.default',
        availableTools: deps.toolPlane.getToolDefinitions(effectiveAllowedTools),
        runToolSession: new Map(),
        loopMessages: [],
        stablePrefixHash: '',
        state: new Map<string, unknown>(
          preset.hitlActionOverrides ? [['hitlActionOverrides', preset.hitlActionOverrides]] : [],
        ),
      };
      await pluginPipeline.runBeforeRun(pluginCtx);

      const tempHireSuspend = await evaluateTempHireEntryGate({
        tempHireGate: deps.tempHireGate, input, agentCode, sink, pushEvent,
      });
      if (tempHireSuspend) {
        counters.hitlApprovalId = tempHireSuspend.suspendedApprovalId;
        pushEvent('turn/end', { runId: input.runId, turnEndReason: 'HITL_SUSPENDED', hitlApprovalId: tempHireSuspend.suspendedApprovalId });
        if (!scope.isLockLost()) {
          await deps.archiveStore.saveSessionCheckpoint(input.ctx, {
            sessionId: input.sessionId, runId: input.runId, header: loaded.header,
            inheritedEventCount: loaded.inheritedEventCount, events, expectedVersion: counters.archiveVersion,
            previousArchiveFileId: counters.archiveFileId, skipLockCheck: input.skipLockCheck,
          });
        }
        await persistRunMetrics({
          metricsRecorder: deps.metricsRecorder, input, counters, guard, startedAtMs,
          status: 'COMPLETED', turnEndReason: 'HITL_SUSPENDED', abortTiming: null, errorCode: null,
        });
        const suspendRes = buildTempHireSuspendResult(input, tempHireSuspend.suspendedApprovalId);
        await pluginPipeline.runAfterRun(pluginCtx, suspendRes);
        return suspendRes;
      }

      const prepared = await prepareRunContext({
        pluginCtx,
        plugins: pluginPipeline,
        preset,
        loadedEvents: loaded.events,
        llmPort: deps.llmPort,
        toolPlane: deps.toolPlane,
        capabilityProvider: deps.capabilityProvider,
        skillCatalog,
        memorySlot,
        tenantProfile,
        attachmentResolver: deps.attachmentResolver,
        guard,
        counters,
        maxHistoryTokens: deps.maxHistoryTokens,
        keepRecentMessages: deps.keepRecentMessages,
        pushEvent,
        logger: deps.logger,
      });
      if (prepared.earlySuspend) {
        const es = prepared.earlySuspend;
        if (es.hitlApprovalId) counters.hitlApprovalId = es.hitlApprovalId;
        if (es.authRequestId) counters.authRequestId = es.authRequestId;
        pushEvent('turn/end', {
          runId: input.runId,
          turnEndReason: es.turnEndReason,
          ...(es.hitlApprovalId ? { hitlApprovalId: es.hitlApprovalId } : {}),
          ...(es.authRequestId ? { authRequestId: es.authRequestId } : {}),
        });
        if (!scope.isLockLost()) {
          await deps.archiveStore.saveSessionCheckpoint(input.ctx, {
            sessionId: input.sessionId,
            runId: input.runId,
            header: loaded.header,
            inheritedEventCount: loaded.inheritedEventCount,
            events,
            expectedVersion: counters.archiveVersion,
            previousArchiveFileId: counters.archiveFileId,
            skipLockCheck: input.skipLockCheck,
          });
        }
        const earlyStatus: 'COMPLETED' | 'FAILED' =
          es.turnEndReason === 'BUDGET_EXCEEDED' ? 'FAILED' : 'COMPLETED';
        await persistRunMetrics({
          metricsRecorder: deps.metricsRecorder,
          input,
          counters,
          guard,
          startedAtMs,
          status: earlyStatus,
          turnEndReason: es.turnEndReason,
          abortTiming: null,
          errorCode: es.turnEndReason === 'BUDGET_EXCEEDED' ? 'BILLING_INSUFFICIENT_CREDITS' : null,
        });
        const gEarly = guard.summary();
        const earlyRes: ExecuteAgentRunResult = {
          runId: input.runId,
          sessionId: input.sessionId,
          status: earlyStatus,
          turnEndReason: es.turnEndReason,
          abortTiming: null,
          finalText: '',
          consumedCredits: gEarly.consumedCredits,
          stepCount: gEarly.stepCount,
          stablePrefixHash: '',
          errorCode: es.turnEndReason === 'BUDGET_EXCEEDED' ? 'BILLING_INSUFFICIENT_CREDITS' : null,
          ...(es.hitlApprovalId ? { hitlApprovalId: es.hitlApprovalId } : {}),
          ...(es.authRequestId ? { authRequestId: es.authRequestId } : {}),
        };
        await pluginPipeline.runAfterRun(pluginCtx, earlyRes);
        return earlyRes;
      }
      stablePrefixHash = prepared.stablePrefixHash;

      const outputPipeline = deps.outputPipelineFactory({ ctx: input.ctx, mode: policy.outputComplianceMode, sink });
      const { turnEndReason, abortTiming } = await executeAgentStepLoop({
        pluginCtx,
        plugins: pluginPipeline,
        guard,
        llmPort: deps.llmPort,
        toolPlane: deps.toolPlane,
        capabilityProvider: deps.capabilityProvider,
        outputPipeline,
        archiveStore: deps.archiveStore,
        header: loaded.header,
        inheritedEventCount: loaded.inheritedEventCount,
        startedAtMs,
        counters,
        pushEvent,
        logger: deps.logger,
      });

      finalPlainText = await finalizeTurnOutput({
        turnEndReason,
        mode: policy.outputComplianceMode,
        outputPipeline,
        events,
        turnStartIndex: prepared.turnStartIndex,
        guard,
        pushEvent,
      });

      const turnConsumedCredits = guard.summary().consumedCredits;
      for (let i = events.length - 1; i >= prepared.turnStartIndex; i -= 1) {
        const evt = events[i];
        if (evt && evt.type === 'assistant/message') {
          events[i] = { ...evt, data: { ...evt.data, usagePoints: turnConsumedCredits } };
          break;
        }
      }

      pushEvent('turn/end', {
        runId: input.runId,
        turnEndReason,
        usagePoints: turnConsumedCredits,
        ...(abortTiming ? { abortTiming } : {}),
        ...(counters.hitlApprovalId ? { hitlApprovalId: counters.hitlApprovalId } : {}),
        ...(counters.authRequestId ? { authRequestId: counters.authRequestId } : {}),
      });

      const terminalAppError = resolveRunTerminalAppError(turnEndReason, counters.appError);
      const effectiveErrorCode = counters.errorCode ?? terminalAppError?.code ?? null;
      const finalStatus: 'COMPLETED' | 'ABORTED' | 'FAILED' =
        turnEndReason === 'COMPLETED' ||
        turnEndReason === 'HITL_SUSPENDED' ||
        turnEndReason === 'AUTH_SUSPENDED'
          ? 'COMPLETED'
          : turnEndReason === 'USER_ABORTED' || turnEndReason === 'ADMIN_KILLED'
            ? 'ABORTED'
            : 'FAILED';

      // 归档（COS）与指标持久化（PG）互不依赖，并行执行以缩短 done 帧下发前的收尾耗时
      await Promise.all([
        scope.isLockLost()
          ? Promise.resolve()
          : deps.archiveStore.saveSessionCheckpoint(input.ctx, {
              sessionId: input.sessionId,
              runId: input.runId,
              header: loaded.header,
              inheritedEventCount: loaded.inheritedEventCount,
              events,
              expectedVersion: counters.archiveVersion,
              previousArchiveFileId: counters.archiveFileId,
              skipLockCheck: input.skipLockCheck,
            }),
        persistRunMetrics({
          metricsRecorder: deps.metricsRecorder,
          input,
          counters,
          guard,
          startedAtMs,
          status: finalStatus,
          turnEndReason,
          abortTiming,
          errorCode: effectiveErrorCode,
        }),
      ]);

      const g = guard.summary();
      const result: ExecuteAgentRunResult = {
        runId: input.runId,
        sessionId: input.sessionId,
        status: finalStatus,
        turnEndReason,
        abortTiming,
        finalText: finalPlainText,
        consumedCredits: g.consumedCredits,
        stepCount: g.stepCount,
        stablePrefixHash,
        errorCode: effectiveErrorCode,
        appError: terminalAppError,
        ...(counters.hitlApprovalId ? { hitlApprovalId: counters.hitlApprovalId } : {}),
        ...(counters.authRequestId ? { authRequestId: counters.authRequestId } : {}),
      };
      await pluginPipeline.runAfterRun(pluginCtx, result);
      return result;
    } catch (err) {
      deps.logger.error(
        { err, traceId: input.ctx.traceId, tenantId: input.ctx.tenantId, runId: input.runId },
        'Agent Run 执行发生未预期异常',
      );
      const appErr = err instanceof AppError ? err : AppError.internal(err);
      await persistRunMetrics({
        metricsRecorder: deps.metricsRecorder,
        input,
        counters,
        guard,
        startedAtMs,
        status: 'FAILED',
        turnEndReason: 'INTERNAL_ERROR',
        abortTiming: null,
        errorCode: appErr.code,
        forceAllWasted: true,
      }).catch(() => {});

      const g = guard.summary();
      return {
        runId: input.runId,
        sessionId: input.sessionId,
        status: 'FAILED',
        turnEndReason: 'INTERNAL_ERROR',
        abortTiming: null,
        finalText: finalPlainText,
        consumedCredits: g.consumedCredits,
        stepCount: g.stepCount,
        stablePrefixHash,
        errorCode: appErr.code,
        appError: appErr,
      };
    } finally {
      stopTimers();
      scope.dispose();
    }
  }

  return { executeRun };
}
