import {
  AppError,
  type AgentAbortTiming,
  type AgentTurnEndReason,
  type FileId,
  type Logger,
} from '@lingshu/shared';
import { resolveScopeAbortReason } from './engine-helpers.js';
import type { CapabilityProviderPort } from '../ports/extension-ports.js';
import type { HarnessGuardTracker } from './guard.js';
import type { AgentPluginPipeline, RunPluginContext } from './plugin.js';
import { executeToolCallsBatch } from './step-loop-tools.js';
import type { CoreToolPlane } from './tool-plane.js';
import type {
  ArchiveStorePort,
  CoreToolCall,
  LingshuSessionEvent,
  LingshuSessionHeader,
  LlmStreamPort,
  OutputPipelineInstance,
} from './types.js';

export interface StepLoopCounters {
  ttftMs: number | null;
  firstStepMs: number | null;
  toolCallCount: number;
  toolSuccessCount: number;
  toolErrorCount: number;
  toolTotalMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheHitTokens: number;
  archiveVersion: number;
  archiveFileId: FileId | null;
  errorCode: string | null;
  appError?: AppError;
  hitlApprovalId?: string;
  authRequestId?: string;
}

export interface RunStepLoopDeps {
  readonly pluginCtx: RunPluginContext;
  readonly plugins: AgentPluginPipeline;
  readonly guard: HarnessGuardTracker;
  readonly llmPort: LlmStreamPort;
  readonly toolPlane: CoreToolPlane;
  readonly capabilityProvider?: CapabilityProviderPort;
  readonly outputPipeline: OutputPipelineInstance;
  readonly archiveStore: ArchiveStorePort;
  readonly header: LingshuSessionHeader;
  readonly inheritedEventCount: number;
  readonly startedAtMs: number;
  readonly counters: StepLoopCounters;
  readonly pushEvent: (
    type: LingshuSessionEvent['type'],
    data: Record<string, unknown>,
    extra?: { readonly ignorable?: true; readonly surfaceOp?: LingshuSessionEvent['surfaceOp'] },
  ) => void;
  readonly logger: Logger;
}

function recordAbort(deps: RunStepLoopDeps): {
  readonly turnEndReason: AgentTurnEndReason;
  readonly abortTiming: AgentAbortTiming | null;
} {
  const res = resolveScopeAbortReason(deps.pluginCtx.scope, deps.guard);
  if (res.errorCode) deps.counters.errorCode = res.errorCode;
  if (res.appError) deps.counters.appError = res.appError;
  return { turnEndReason: res.turnEndReason, abortTiming: res.abortTiming };
}

/** 多步 LLM 流式推理 + ToolPlane 执行循环 */
export async function executeAgentStepLoop(deps: RunStepLoopDeps): Promise<{
  readonly turnEndReason: AgentTurnEndReason;
  readonly abortTiming: AgentAbortTiming | null;
}> {
  const { pluginCtx, plugins, guard, counters } = deps;
  const { scope, input, sink } = pluginCtx;

  while (true) {
    if (scope.signal.aborted) return recordAbort(deps);

    const preStepStop = guard.checkBeforeStep();
    if (preStepStop) return { turnEndReason: preStepStop, abortTiming: null };
    const currentStep = guard.summary().stepCount;

    const pluginStepStop = await plugins.runBeforeStep(pluginCtx, currentStep);
    if (pluginStepStop) return { turnEndReason: pluginStepStop, abortTiming: null };

    if (counters.firstStepMs === null) counters.firstStepMs = Date.now() - deps.startedAtMs;
    await sink.emitStepUpdate({ step: `step_${currentStep}`, status: 'running', summary: '正在思考与规划' });
    deps.pushEvent('step/start', { step: currentStep });

    let stepThinking = '';
    const stepToolCalls: CoreToolCall[] = [];

    try {
      const stream = deps.llmPort.stream(scope.tenantContext, {
        profileKey: pluginCtx.modelProfileKey,
        idempotencyKey: `${input.runId}:step:${currentStep}`,
        messages: pluginCtx.loopMessages,
        tools: pluginCtx.availableTools,
        ...(scope.policy.thinkingMode === 'DEEP' ? { reasoningEffort: 'high' as const } : {}),
        signal: scope.signal,
      });

      for await (const chunk of stream) {
        if (chunk.type === 'reasoning-delta') {
          // AUTO 档（未开启深度思考）禁用思考：丢弃模型思考增量，不展示、不归档，前端无思考块
          if (scope.policy.thinkingMode !== 'DEEP') continue;
          if (counters.ttftMs === null) counters.ttftMs = Date.now() - deps.startedAtMs;
          guard.markFirstToken();
          stepThinking += chunk.delta;
          await sink.emitThinking(chunk.delta);
        } else if (chunk.type === 'text-delta') {
          if (counters.ttftMs === null) counters.ttftMs = Date.now() - deps.startedAtMs;
          guard.markFirstToken();
          await deps.outputPipeline.pushModelText(chunk.delta);
        } else if (chunk.type === 'tool-call') {
          stepToolCalls.push(chunk.toolCall);
        } else if (chunk.type === 'finish') {
          counters.inputTokens += chunk.usage.inputTokens;
          counters.outputTokens += chunk.usage.outputTokens;
          counters.cacheHitTokens += chunk.usage.cacheHitTokens;
          guard.recordStepCredits(chunk.usage.chargedPoints, false);
        }
      }
    } catch (err) {
      if (scope.signal.aborted) {
        guard.recordStepCredits(0, true);
        return recordAbort(deps);
      }
      counters.appError =
        err instanceof AppError
          ? err
          : AppError.of({
              code: 'MODEL_PROVIDER_UNAVAILABLE',
              httpStatus: 503,
              message: '模型服务暂时不可用，请稍后重试',
              retryable: true,
            });
      counters.errorCode = counters.appError.code;
      deps.logger.error(
        { err, traceId: scope.tenantContext.traceId, tenantId: scope.tenantContext.tenantId, runId: input.runId },
        'Agent Run 调用模型推理失败',
      );
      return { turnEndReason: 'MODEL_ERROR', abortTiming: null };
    }

    if (scope.signal.aborted) {
      guard.recordStepCredits(0, true);
      return recordAbort(deps);
    }

    const stepSnapshot = await deps.outputPipeline.drainStepSnapshot();
    deps.pushEvent(
      'assistant/message',
      {
        text: stepSnapshot.plainText,
        ...(stepSnapshot.a2uiSurfaces.length > 0 ? { a2uiSurfaces: stepSnapshot.a2uiSurfaces } : {}),
        ...(stepThinking ? { thinking: stepThinking } : {}),
        ...(stepToolCalls.length > 0 ? { toolCalls: stepToolCalls } : {}),
      },
      { surfaceOp: 'append' },
    );
    pluginCtx.loopMessages.push({
      role: 'assistant',
      content: stepSnapshot.plainText,
      ...(stepToolCalls.length > 0 ? { toolCalls: stepToolCalls } : {}),
    });

    if (stepToolCalls.length === 0) {
      deps.pushEvent('step/end', { step: currentStep, toolCount: 0 });
      await sink.emitStepUpdate({ step: `step_${currentStep}`, status: 'done' });
      await plugins.runAfterStep(pluginCtx, currentStep);
      return { turnEndReason: 'COMPLETED', abortTiming: null };
    }

    guard.enterToolPhase();
    const { circuitBroken, abortTiming } = await executeToolCallsBatch({
      pluginCtx,
      plugins,
      guard,
      toolPlane: deps.toolPlane,
      capabilityProvider: deps.capabilityProvider,
      counters,
      toolCalls: stepToolCalls,
      pushEvent: deps.pushEvent,
    });

    if (!scope.isLockLost()) {
      const cp = await deps.archiveStore.saveSessionCheckpoint(scope.tenantContext, {
        sessionId: input.sessionId,
        runId: input.runId,
        header: deps.header,
        inheritedEventCount: deps.inheritedEventCount,
        events: pluginCtx.events,
        expectedVersion: counters.archiveVersion,
        previousArchiveFileId: counters.archiveFileId,
        skipLockCheck: input.skipLockCheck,
      });
      if (cp.saved) {
        counters.archiveVersion = cp.nextVersion;
        if (cp.archiveFileId) counters.archiveFileId = cp.archiveFileId;
      }
    }

    deps.pushEvent('step/end', { step: currentStep, toolCount: stepToolCalls.length });
    await plugins.runAfterStep(pluginCtx, currentStep);
    if (circuitBroken) return { turnEndReason: circuitBroken, abortTiming };
    guard.enterStreamingPhase();
  }
}
