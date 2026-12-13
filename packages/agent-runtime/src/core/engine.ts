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
import type { DurableStepContext } from './step-loop-tools.js';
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

      const durableCtx: DurableStepContext | undefined =
        input.durableStore && input.threadId && input.turnId && input.fencingToken !== undefined
          ? {
              durableStore: input.durableStore,
              threadId: input.threadId,
              turnId: input.turnId,
              fencingToken: input.fencingToken,
              retryCount: input.retryCount ?? 0,
            }
          : undefined;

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
        durableCtx,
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
      let turnEndReason: ExecuteAgentRunResult['turnEndReason'];
      let abortTiming: ExecuteAgentRunResult['abortTiming'] = null;

      if (input.preRecoveredOutcome?.action === 'ALREADY_COMPLETED') {
        turnEndReason = 'COMPLETED';
        finalPlainText = input.preRecoveredOutcome.finalPlainText;
      } else {
        if (input.preRecoveredOutcome && input.preRecoveredOutcome.loopMessages.length > 0) {
          const systemPrefix = pluginCtx.loopMessages.filter((m) => m.role === 'system');
          pluginCtx.loopMessages = [...systemPrefix, ...input.preRecoveredOutcome.loopMessages];
        }
        const loopRes = await executeAgentStepLoop({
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
          durableCtx,
          initialStepSeqOffset:
            input.preRecoveredOutcome?.action === 'RESUME_LOOP'
              ? input.preRecoveredOutcome.resumeFromStepSeq
              : input.preRecoveredOutcome?.action === 'RESUME_PENDING_TOOLS'
                ? input.preRecoveredOutcome.stepSeq + 1
                : 1,
          pendingToolCallsOnStart:
            input.preRecoveredOutcome?.action === 'RESUME_PENDING_TOOLS'
              ? {
                  stepSeq: input.preRecoveredOutcome.stepSeq,
                  toolCalls: input.preRecoveredOutcome.pendingToolCalls,
                }
              : undefined,
          pushEvent,
          logger: deps.logger,
        });
        turnEndReason = loopRes.turnEndReason;
        abortTiming = loopRes.abortTiming;
      }

      const eventsBeforeFinalize = events.length;
      if (input.preRecoveredOutcome?.action !== 'ALREADY_COMPLETED') {
        finalPlainText = await finalizeTurnOutput({
          turnEndReason,
          mode: policy.outputComplianceMode,
          outputPipeline,
          events,
          turnStartIndex: prepared.turnStartIndex,
          guard,
          pushEvent,
        });
      }
      const finalizedExtraEvents = events.slice(eventsBeforeFinalize).map((evt) => ({
        type: evt.type,
        payload: evt.data,
        ...(evt.ignorable ? { ignorable: true } : {}),
        ...(evt.surfaceOp ? { surfaceOp: evt.surfaceOp } : {}),
      }));

      const turnConsumedCredits = guard.summary().consumedCredits;
      for (let i = events.length - 1; i >= prepared.turnStartIndex; i -= 1) {
        const evt = events[i];
        if (evt && evt.type === 'assistant/message') {
          events[i] = { ...evt, data: { ...evt.data, usagePoints: turnConsumedCredits } };
          break;
        }
      }

      const turnEndPayload: Record<string, unknown> = {
        runId: input.runId,
        turnEndReason,
        usagePoints: turnConsumedCredits,
        ...(abortTiming ? { abortTiming } : {}),
        ...(counters.hitlApprovalId ? { hitlApprovalId: counters.hitlApprovalId } : {}),
        ...(counters.authRequestId ? { authRequestId: counters.authRequestId } : {}),
      };
      pushEvent('turn/end', turnEndPayload);

      if (durableCtx && !scope.isLockLost()) {
        // P2-1：将 finalizeTurnOutput 的合规注解、BUFFER_BEFORE_SEND 审改文本与 usagePoints 一并原子落盘 PG
        const assistantSeqs = counters.assistantEventSeqs ?? [];
        const eventPayloadPatches: Array<{ readonly seq: number; readonly patch: Record<string, unknown> }> = [];
        if (assistantSeqs.length > 0) {
          const lastSeq = assistantSeqs[assistantSeqs.length - 1]!;
          if (policy.outputComplianceMode === 'BUFFER_BEFORE_SEND') {
            for (const seq of assistantSeqs) {
              if (seq === lastSeq) {
                eventPayloadPatches.push({
                  seq,
                  patch: {
                    text: turnEndReason === 'COMPLETED' ? finalPlainText : '',
                    usagePoints: turnConsumedCredits,
                  },
                });
              } else {
                eventPayloadPatches.push({ seq, patch: { text: '' } });
              }
            }
          } else {
            eventPayloadPatches.push({ seq: lastSeq, patch: { usagePoints: turnConsumedCredits } });
          }
        }

        await durableCtx.durableStore
          .commitMilestone(input.ctx, {
            sessionId: input.sessionId,
            threadId: durableCtx.threadId,
            turnId: durableCtx.turnId,
            runId: input.runId,
            fencingToken: durableCtx.fencingToken,
            events: [...finalizedExtraEvents, { type: 'turn/end', payload: turnEndPayload }],
            ...(eventPayloadPatches.length > 0 ? { eventPayloadPatches } : {}),
            ledgerMutations: [],
          })
          .catch((commitErr) => {
            deps.logger.warn(
              { err: commitErr, traceId: input.ctx.traceId, tenantId: input.ctx.tenantId, turnId: durableCtx.turnId },
              '写入 turn/end 里程碑失败（可能已失锁）',
            );
          });
      }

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
