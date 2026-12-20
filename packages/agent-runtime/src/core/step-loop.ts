import {
  AppError,
  IdFactory,
  type AgentAbortTiming,
  type AgentTurnEndReason,
  type FileId,
  type Logger,
} from '@lingshu/shared';
import { resolveScopeAbortReason } from './engine-helpers.js';
import type { CapabilityProviderPort } from '../ports/extension-ports.js';
import type { HarnessGuardTracker } from './guard.js';
import type { AgentPluginPipeline, RunPluginContext } from './plugin.js';
import { executeToolCallsBatch, type DurableStepContext } from './step-loop-tools.js';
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
  /** 本轮写入 PG agent_events 的 assistant/message 事件序号列表（用于终态回填 usagePoints / BUFFER_BEFORE_SEND 审改） */
  assistantEventSeqs?: number[];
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
  readonly durableCtx?: DurableStepContext;
  /** 崩溃恢复续跑起点（默认 1） */
  readonly initialStepSeqOffset?: number;
  /** 步骤 4.5 尾部未完成工具补齐 */
  readonly pendingToolCallsOnStart?: {
    readonly stepSeq: number;
    readonly toolCalls: readonly CoreToolCall[];
  };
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

/** Step 边界消费控制面标记（优先级：Cancel > Pause > Steer，BR-05/06/07） */
async function checkStepBoundaryControl(deps: RunStepLoopDeps): Promise<{
  readonly turnEndReason: AgentTurnEndReason;
  readonly abortTiming: AgentAbortTiming | null;
} | null> {
  const { durableCtx, pluginCtx } = deps;
  if (!durableCtx?.durableStore.checkTurnControlAndConsumeSteers) return null;
  const { scope, input } = pluginCtx;

  const ctrl = await durableCtx.durableStore.checkTurnControlAndConsumeSteers(scope.tenantContext, {
    turnId: durableCtx.turnId,
    fencingToken: durableCtx.fencingToken,
  });
  if (ctrl.cancelRequested) {
    return { turnEndReason: 'USER_ABORTED', abortTiming: 'BETWEEN_STEPS' };
  }
  if (ctrl.paused) {
    return { turnEndReason: 'TURN_PAUSED', abortTiming: 'BETWEEN_STEPS' };
  }
  if (ctrl.consumedSteers.length > 0) {
    const steerText = ctrl.consumedSteers.map((s) => s.text).join('\n');
    const payload = { steers: ctrl.consumedSteers, text: steerText };
    deps.pushEvent('user/steer', payload, { surfaceOp: 'append' });
    await durableCtx.durableStore.commitMilestone(scope.tenantContext, {
      sessionId: input.sessionId,
      threadId: durableCtx.threadId,
      turnId: durableCtx.turnId,
      runId: input.runId,
      fencingToken: durableCtx.fencingToken,
      events: [{ type: 'user/steer', payload, surfaceOp: 'append' }],
      ledgerMutations: [],
    });
    pluginCtx.loopMessages.push({
      role: 'user',
      content: `[运行中纠偏指令]\n${steerText}`,
    });
  }
  return null;
}

/** 多步 LLM 流式推理 + ToolPlane 执行循环 */
export async function executeAgentStepLoop(deps: RunStepLoopDeps): Promise<{
  readonly turnEndReason: AgentTurnEndReason;
  readonly abortTiming: AgentAbortTiming | null;
}> {
  const { pluginCtx, plugins, guard, counters, durableCtx } = deps;
  const { scope, input, sink } = pluginCtx;
  const stepSeqOffset = Math.max(0, (deps.initialStepSeqOffset ?? 1) - 1);

  // 步骤 4.5 崩溃恢复补齐：若上一推理步已有已落盘 assistant/message 但剩余 toolCalls 未执行，先补齐再推进下一步
  if (deps.pendingToolCallsOnStart && deps.pendingToolCallsOnStart.toolCalls.length > 0) {
    guard.enterToolPhase();
    const pendingRes = await executeToolCallsBatch({
      pluginCtx,
      plugins,
      guard,
      toolPlane: deps.toolPlane,
      capabilityProvider: deps.capabilityProvider,
      counters,
      toolCalls: deps.pendingToolCallsOnStart.toolCalls,
      stepSeq: deps.pendingToolCallsOnStart.stepSeq,
      durableCtx,
      pushEvent: deps.pushEvent,
    });
    if (pendingRes.circuitBroken) {
      return { turnEndReason: pendingRes.circuitBroken, abortTiming: pendingRes.abortTiming };
    }
    const postPendingCtrl = await checkStepBoundaryControl(deps);
    if (postPendingCtrl) return postPendingCtrl;
    guard.enterStreamingPhase();
  }

  while (true) {
    if (scope.signal.aborted) return recordAbort(deps);
    const preStepCtrl = await checkStepBoundaryControl(deps);
    if (preStepCtrl) return preStepCtrl;

    const preStepStop = guard.checkBeforeStep();
    if (preStepStop) return { turnEndReason: preStepStop, abortTiming: null };
    const currentStep = guard.summary().stepCount;
    const durableStepSeq = stepSeqOffset + currentStep;

    const pluginStepStop = await plugins.runBeforeStep(pluginCtx, currentStep);
    if (pluginStepStop) return { turnEndReason: pluginStepStop, abortTiming: null };

    if (counters.firstStepMs === null) counters.firstStepMs = Date.now() - deps.startedAtMs;
    await sink.emitStepUpdate({ step: `step_${currentStep}`, status: 'running', summary: '正在思考与规划' });
    deps.pushEvent('step/start', { step: durableStepSeq });

    // FR-05：LLM 幂等键升级为 turnId 级；若为崩溃重算则追加 :r{retryCount} 防撞唯一键
    const llmIdempotencyKey = durableCtx
      ? durableCtx.retryCount > 0
        ? `turn:${durableCtx.turnId}:llm:step:${durableStepSeq}:r${durableCtx.retryCount}`
        : `turn:${durableCtx.turnId}:llm:step:${durableStepSeq}`
      : `${input.runId}:step:${currentStep}`;
    const llmLedgerEntryId = durableCtx ? IdFactory.agentLedgerEntry() : undefined;

    if (durableCtx && llmLedgerEntryId) {
      await durableCtx.durableStore.commitMilestone(scope.tenantContext, {
        sessionId: input.sessionId,
        threadId: durableCtx.threadId,
        turnId: durableCtx.turnId,
        runId: input.runId,
        fencingToken: durableCtx.fencingToken,
        events: [],
        ledgerMutations: [
          {
            entryId: llmLedgerEntryId,
            create: {
              stepSeq: durableStepSeq,
              entryKind: 'LLM_STEP',
              idempotencyKey: llmIdempotencyKey,
              status: 'DISPATCHED',
            },
          },
        ],
      });
    }

    let stepThinking = '';
    const stepToolCalls: CoreToolCall[] = [];

    try {
      await input.leaseGuard?.checkpoint('remote');
      const stream = deps.llmPort.stream(scope.tenantContext, {
        profileKey: pluginCtx.modelProfileKey,
        idempotencyKey: llmIdempotencyKey,
        messages: pluginCtx.loopMessages,
        tools: pluginCtx.availableTools,
        enableThinking: pluginCtx.effectiveEnableThinking,
        ...(pluginCtx.effectiveEnableThinking ? { reasoningEffort: 'high' as const } : {}),
        affinityKey: input.sessionId,
        ...(durableCtx
          ? {
              agentTrace: {
                sessionId: input.sessionId,
                threadId: durableCtx.threadId,
                turnId: durableCtx.turnId,
                runId: input.runId,
                stepSeq: durableStepSeq,
                agentCode: pluginCtx.agentCode,
              },
            }
          : {}),
        signal: scope.signal,
      });

      for await (const chunk of stream) {
        if (input.leaseGuard?.checkLocal() === 'paused') await input.leaseGuard.checkpoint('local');
        if (chunk.type === 'reasoning-delta') {
          // 仅在归一化后禁用深度思考时丢弃；修复 thinkingPolicy=always_on 丢弃思考流问题
          if (!pluginCtx.effectiveEnableThinking) continue;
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
    const assistantPayload: Record<string, unknown> = {
      text: stepSnapshot.plainText,
      ...(stepSnapshot.a2uiSurfaces.length > 0 ? { a2uiSurfaces: stepSnapshot.a2uiSurfaces } : {}),
      ...(stepThinking ? { thinking: stepThinking } : {}),
      ...(stepToolCalls.length > 0 ? { toolCalls: stepToolCalls } : {}),
    };
    deps.pushEvent('assistant/message', assistantPayload, { surfaceOp: 'append' });

    if (durableCtx && llmLedgerEntryId) {
      const commitRes = await durableCtx.durableStore.commitMilestone(scope.tenantContext, {
        sessionId: input.sessionId,
        threadId: durableCtx.threadId,
        turnId: durableCtx.turnId,
        runId: input.runId,
        fencingToken: durableCtx.fencingToken,
        events: [{ type: 'assistant/message', payload: assistantPayload, surfaceOp: 'append' }],
        ledgerMutations: [
          {
            entryId: llmLedgerEntryId,
            status: 'COMPLETED',
            resultJson: {
              text: stepSnapshot.plainText,
              ...(stepThinking ? { reasoningText: stepThinking } : {}),
              ...(stepToolCalls.length > 0 ? { toolCalls: stepToolCalls } : {}),
            },
            bindAppliedToEventIndex: 0,
          },
        ],
      });
      const seq = commitRes.assignedSeqs[0];
      if (seq !== undefined) {
        if (!counters.assistantEventSeqs) counters.assistantEventSeqs = [];
        counters.assistantEventSeqs.push(seq);
      }
    }

    pluginCtx.loopMessages.push({
      role: 'assistant',
      content: stepSnapshot.plainText,
      ...(stepToolCalls.length > 0 ? { toolCalls: stepToolCalls } : {}),
    });

    if (stepToolCalls.length === 0) {
      deps.pushEvent('step/end', { step: durableStepSeq, toolCount: 0 });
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
      stepSeq: durableStepSeq,
      durableCtx,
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
    const postToolCtrl = await checkStepBoundaryControl(deps);
    if (postToolCtrl) return postToolCtrl;
    guard.enterStreamingPhase();
  }
}
