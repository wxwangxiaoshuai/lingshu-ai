import {
  AGENT_KERNEL_INVARIANTS,
  AppError,
  DEFAULT_AGENT_CONNECTOR_POLICY,
  resolveHarnessRunPolicy,
  type EffectiveCapabilities,
  type Logger,
} from '@lingshu/shared';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import type { KbSearchPort } from '@lingshu/kb';
import type { InputMaterializerPort } from '../adapters/input-materializer.js';
import {
  createDefaultPresetResolverPort,
  createFallbackTenantProfilePort,
  createNoopMemorySlotPort,
  createNoopSkillCatalogPort,
  type CapabilityProviderPort,
  type MemorySlotPort,
  type PresetResolverPort,
  type SkillCatalogPort,
  type TenantAgentBindingPort,
  type TenantProfilePort,
} from '../ports/extension-ports.js';
import {
  finalizeTurnOutput,
  resolveRunTerminalAppError,
  startRunTimers,
} from './engine-helpers.js';
import {
  buildTempHireSuspendResult,
  evaluateTempHireEntryGate,
  persistRunMetrics,
  prepareRunContext,
} from './engine-prepare.js';
import { HarnessGuardTracker } from './guard.js';
import { AgentPluginPipeline, type AgentHarnessPlugin, type RunPluginContext } from './plugin.js';
import { createRunScope } from './run-scope.js';
import type { TempHireGatePort } from './hitl-types.js';
import { executeAgentStepLoop, type StepLoopCounters } from './step-loop.js';
import { createDelegateToAgentTool, createHandoffToAgentTool } from '../adapters/builtin-tools.js';
import { mountDynamicToolsIntoRun, type DurableStepContext } from './step-loop-tools.js';
import type { CoreToolPlane } from './tool-plane.js';
import type { PlanBoardStorePort } from '../adapters/plan-board-tools.js';
import type { KbRosterPort } from '../ports/kb-roster.port.js';
import type { SystemCapabilityPackRegistry } from './system-capability-pack.js';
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
  SelectedAssetResolverPort,
  StreamSinkPort,
} from './types.js';

export { resolveRunTerminalAppError };

export interface AgentRuntimeEngineDeps {
  readonly llmPort: LlmStreamPort;
  readonly archiveStore: ArchiveStorePort;
  readonly toolPlane: CoreToolPlane;
  readonly outputPipelineFactory: OutputPipelineFactory;
  readonly attachmentResolver: AttachmentResolverPort;
  readonly selectedAssetResolver?: SelectedAssetResolverPort;
  readonly capabilityIntrospector?: (profileKey: string) => Promise<EffectiveCapabilities>;
  readonly inputMaterializer?: InputMaterializerPort;
  readonly fileQueryPort?: FileQueryPort;
  readonly coordination: RunCoordinationPort;
  readonly metricsRecorder: RunMetricsRecorderPort;
  readonly createStreamSink: (input: ExecuteAgentRunInput) => StreamSinkPort;
  readonly presetResolver?: PresetResolverPort;
  readonly capabilityProvider?: CapabilityProviderPort;
  readonly skillCatalog?: SkillCatalogPort;
  readonly kbSearchPort?: KbSearchPort;
  readonly kbRosterPort?: KbRosterPort;
  readonly systemPackRegistry?: SystemCapabilityPackRegistry;
  readonly planBoardStore?: PlanBoardStorePort;
  readonly tenantAgentBindingPort?: TenantAgentBindingPort;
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

  async function executeRun(input: ExecuteAgentRunInput): Promise<ExecuteAgentRunResult> {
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

      const connectorPolicy = preset.connectorPolicy ?? DEFAULT_AGENT_CONNECTOR_POLICY;
      const allowExternal = connectorPolicy.mode !== 'NONE';
      const baseAllowedTools = allowExternal
        ? preset.allowedTools
        : preset.allowedTools.filter((t) => t !== 'connector_load');
      const effectiveAllowedTools =
        allowExternal &&
        deps.capabilityProvider &&
        deps.toolPlane.hasStaticTool('connector_load') &&
        !baseAllowedTools.includes('connector_load')
          ? [...baseAllowedTools, 'connector_load']
          : baseAllowedTools;

      const initialStateEntries: Array<[string, unknown]> = [
        ['agentConnectorPolicy', connectorPolicy],
        [
          'presetCollaborationMeta',
          {
            delegateTargetCodes: preset.delegateTargetCodes ?? null,
            handoffTargetCodes: preset.handoffTargetCodes ?? null,
            hitlActionOverrides: preset.hitlActionOverrides,
          },
        ],
      ];
      if (preset.hitlActionOverrides) {
        initialStateEntries.push(['hitlActionOverrides', preset.hitlActionOverrides]);
      }

      const pluginCtx: RunPluginContext = {
        scope,
        input,
        agentCode,
        sink,
        events,
        loadedEventCount: loaded.events.length,
        systemPromptExtras: [],
        dynamicTailHints: [],
        modelProfileKey: preset.modelProfileKey ?? 'chat.standard',
        effectiveEnableThinking: policy.thinkingMode === 'DEEP',
        availableTools: deps.toolPlane.getToolDefinitions(effectiveAllowedTools),
        runToolSession: new Map(),
        loopMessages: [],
        stablePrefixHash: '',
        state: new Map<string, unknown>(initialStateEntries),
      };
      const collab = input.collaboration;
      if (collab && !input.dryRun) {
        // P0-3：保留子员工自身版本 allowedTools，不再用父员工工具交集误杀专项工具
        const tools = [];
        if (preset.allowedTools.includes('handoff_to_agent')) {
          tools.push(createHandoffToAgentTool());
        }
        if (collab.depth < 2 && preset.allowedTools.includes('delegate_to_agent')) {
          tools.push(createDelegateToAgentTool());
        }
        mountDynamicToolsIntoRun(pluginCtx, tools);
      }
      await pluginPipeline.runBeforeRun(pluginCtx);

      const durableCtx: DurableStepContext | undefined =
        input.durableStore && input.threadId && input.turnId && input.fencingToken !== undefined
          ? {
              delegationPort: collab?.delegation,
              parentThreadId: collab?.parentThreadId,
              threadDepth: collab?.depth,
              durableStore: input.durableStore,
              threadId: input.threadId,
              turnId: input.turnId,
              fencingToken: input.fencingToken,
              retryCount: input.retryCount ?? 0,
            }
          : undefined;

      const tempHireOutcome = await evaluateTempHireEntryGate({
        tempHireGate: deps.tempHireGate,
        input,
        agentCode,
        durableCtx,
        sink,
        pushEvent,
      });
      if (tempHireOutcome) {
        if (tempHireOutcome.kind === 'BLOCK_CREDIT_INSUFFICIENT') {
          if (!scope.isLockLost()) {
            await deps.archiveStore.saveSessionCheckpoint(input.ctx, {
              sessionId: input.sessionId, runId: input.runId, header: loaded.header,
              inheritedEventCount: loaded.inheritedEventCount, events, expectedVersion: counters.archiveVersion,
              previousArchiveFileId: counters.archiveFileId, skipLockCheck: input.skipLockCheck,
            });
          }
          await persistRunMetrics({
            metricsRecorder: deps.metricsRecorder, input, counters, guard, startedAtMs,
            status: 'COMPLETED', turnEndReason: 'COMPLETED', abortTiming: null, errorCode: 'BILLING_INSUFFICIENT_CREDITS',
          });
          const blockRes = {
            runId: input.runId,
            sessionId: input.sessionId,
            status: 'COMPLETED' as const,
            turnEndReason: 'COMPLETED' as const,
            abortTiming: null,
            finalText: tempHireOutcome.assistantText,
            consumedCredits: 0,
            stepCount: 0,
            stablePrefixHash: '',
            errorCode: 'BILLING_INSUFFICIENT_CREDITS',
          };
          await pluginPipeline.runAfterRun(pluginCtx, blockRes);
          return blockRes;
        }
        counters.hitlApprovalId = tempHireOutcome.suspendedApprovalId;
        pushEvent('turn/end', { runId: input.runId, turnEndReason: 'HITL_SUSPENDED', hitlApprovalId: tempHireOutcome.suspendedApprovalId });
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
        const suspendRes = buildTempHireSuspendResult(input, tempHireOutcome.suspendedApprovalId);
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
        kbSearchPort: deps.kbSearchPort,
        kbRosterPort: deps.kbRosterPort,
        systemPackRegistry: deps.systemPackRegistry,
        planBoardStore: deps.planBoardStore,
        tenantAgentBindingPort: deps.tenantAgentBindingPort,
        memorySlot,
        tenantProfile,
        attachmentResolver: deps.attachmentResolver,
        selectedAssetResolver: deps.selectedAssetResolver,
        capabilityIntrospector: deps.capabilityIntrospector,
        inputMaterializer: deps.inputMaterializer,
        fileQueryPort: deps.fileQueryPort,
        guard,
        counters,
        durableCtx,
        maxHistoryTokens: deps.maxHistoryTokens,
        keepRecentMessages: deps.keepRecentMessages,
        pushEvent,
        logger: deps.logger,
      });
      stablePrefixHash = prepared.stablePrefixHash;

      const outputPipeline = deps.outputPipelineFactory({ ctx: input.ctx, mode: policy.outputComplianceMode, sink });
      let turnEndReason: ExecuteAgentRunResult['turnEndReason'];
      let abortTiming: ExecuteAgentRunResult['abortTiming'] = null;

      // 恢复期预加载的动态连接器工具合入本轮 runToolSession 与 availableTools（P0-2）
      const preRecovered = input.preRecoveredOutcome;
      if (
        preRecovered &&
        'recoveredDynamicTools' in preRecovered &&
        preRecovered.recoveredDynamicTools &&
        preRecovered.recoveredDynamicTools.size > 0
      ) {
        mountDynamicToolsIntoRun(pluginCtx, [...preRecovered.recoveredDynamicTools.values()]);
      }

      if (preRecovered?.action === 'ALREADY_COMPLETED') {
        turnEndReason = 'COMPLETED';
        finalPlainText = preRecovered.finalPlainText;
      } else if (preRecovered?.action === 'TERMINATE_TURN') {
        turnEndReason =
          preRecovered.targetStatus === 'CANCELLED'
            ? 'USER_ABORTED'
            : preRecovered.targetStatus === 'FAILED'
              ? 'INTERNAL_ERROR'
              : 'COMPLETED';
      } else {
        if (preRecovered && preRecovered.loopMessages.length > 0) {
          const systemPrefix = pluginCtx.loopMessages.filter((m) => m.role === 'system');
          // 保留本轮 prepareRunContext 拼装在末尾 user 消息上的 Layer 5 动态尾注、预载技能正文与多模态 nativeParts
          const preparedLastUser = [...pluginCtx.loopMessages].reverse().find((m) => m.role === 'user');
          const mergedRecovered = [...preRecovered.loopMessages];
          if (preparedLastUser) {
            let lastUserIdx = -1;
            for (let i = mergedRecovered.length - 1; i >= 0; i -= 1) {
              if (mergedRecovered[i]?.role === 'user') {
                lastUserIdx = i;
                break;
              }
            }
            if (lastUserIdx >= 0) {
              mergedRecovered[lastUserIdx] = {
                ...mergedRecovered[lastUserIdx]!,
                content: preparedLastUser.content,
              };
            }
          }
          pluginCtx.loopMessages = [...systemPrefix, ...mergedRecovered];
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
            preRecovered?.action === 'RESUME_LOOP'
              ? preRecovered.resumeFromStepSeq
              : preRecovered?.action === 'RESUME_PENDING_TOOLS'
                ? preRecovered.stepSeq + 1
                : 1,
          pendingToolCallsOnStart:
            preRecovered?.action === 'RESUME_PENDING_TOOLS'
              ? {
                  stepSeq: preRecovered.stepSeq,
                  toolCalls: preRecovered.pendingToolCalls,
                }
              : undefined,
          pushEvent,
          logger: deps.logger,
        });
        turnEndReason = loopRes.turnEndReason;
        abortTiming = loopRes.abortTiming;
      }

      const eventsBeforeFinalize = events.length;
      if (preRecovered?.action !== 'ALREADY_COMPLETED' && preRecovered?.action !== 'TERMINATE_TURN') {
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
            if (input.leaseGuard) throw commitErr;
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
        turnEndReason === 'AUTH_SUSPENDED' ||
        turnEndReason === 'TURN_PAUSED' ||
        turnEndReason === 'ASYNC_DISPATCHED' ||
        turnEndReason === 'TIMER_SCHEDULED'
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

      // 936 P0-1：BUFFER_BEFORE_SEND 模式下若合规校验不可用或异常中断，必须清空已落盘草稿原文防泄漏
      if (policy.outputComplianceMode === 'BUFFER_BEFORE_SEND') {
        finalPlainText = '';
        const assistantSeqs = counters.assistantEventSeqs ?? [];
        if (
          input.durableStore &&
          input.threadId &&
          input.turnId &&
          input.fencingToken !== undefined &&
          !scope.isLockLost() &&
          assistantSeqs.length > 0
        ) {
          await input.durableStore
            .commitMilestone(input.ctx, {
              sessionId: input.sessionId,
              threadId: input.threadId,
              turnId: input.turnId,
              runId: input.runId,
              fencingToken: input.fencingToken,
              events: [],
              eventPayloadPatches: assistantSeqs.map((seq) => ({ seq, patch: { text: '' } })),
              ledgerMutations: [],
            })
            .catch((patchErr: unknown) => {
              deps.logger.error(
                { err: patchErr, traceId: input.ctx.traceId, tenantId: input.ctx.tenantId, turnId: input.turnId },
                '异常兜底清空 BUFFER_BEFORE_SEND 草稿原文失败（不掩盖原始异常）',
              );
            });
        }
      }
      const isMaterializeBusinessErr =
        appErr.code === 'MEDIA_DURATION_EXCEEDED' ||
        appErr.code === 'ATTACHMENT_MATERIALIZE_FAILED' ||
        appErr.code === 'MODEL_CAPABILITY_MISMATCH' ||
        appErr.code === 'BILLING_INSUFFICIENT_CREDITS' ||
        appErr.code === 'CREDIT_ACCOUNT_FROZEN';
      const failedReason =
        appErr.code === 'MODEL_ABORTED'
          ? 'USER_ABORTED'
          : isMaterializeBusinessErr
            ? 'MODEL_ERROR'
            : 'INTERNAL_ERROR';
      await persistRunMetrics({
        metricsRecorder: deps.metricsRecorder,
        input,
        counters,
        guard,
        startedAtMs,
        status: failedReason === 'USER_ABORTED' ? 'ABORTED' : 'FAILED',
        turnEndReason: failedReason,
        abortTiming: null,
        errorCode: appErr.code,
        forceAllWasted: true,
      }).catch(() => {});

      const g = guard.summary();
      return {
        runId: input.runId,
        sessionId: input.sessionId,
        status: failedReason === 'USER_ABORTED' ? 'ABORTED' : 'FAILED',
        turnEndReason: failedReason,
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
