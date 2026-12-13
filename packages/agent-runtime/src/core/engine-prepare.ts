import {
  IdFactory,
  SignalKeys,
  WAIT_DEFAULT_DEADLINE_MS,
  type AgentAbortTiming,
  type AgentTurnEndReason,
  type Logger,
} from '@lingshu/shared';
import {
  DEFAULT_PLATFORM_BASELINE_PROMPT,
  type CapabilityProviderPort,
  type MemorySlotPort,
  type ResolvedAgentPreset,
  type SkillCatalogPort,
  type TenantProfilePort,
} from '../ports/extension-ports.js';
import { compactHistoryIfNeeded } from './compaction.js';
import { assembleFiveLayerMessages, formatShanghaiNowIso } from './context.js';
import {
  buildHandoffSeedData,
  formatHandoffPrefix,
  formatTenantProfileLayer3,
} from './engine-helpers.js';
import type { HarnessGuardTracker } from './guard.js';
import type { TempHireGatePort } from './hitl-types.js';
import type { AgentPluginPipeline, RunPluginContext } from './plugin.js';
import { projectHistoryWithSeqs } from './session-format.js';
import { mountDynamicToolsIntoRun, type DurableStepContext } from './step-loop-tools.js';
import type { CoreToolPlane } from './tool-plane.js';
import type { StepLoopCounters } from './step-loop.js';
import type {
  AttachmentResolverPort,
  ExecuteAgentRunInput,
  LingshuSessionEvent,
  LlmStreamPort,
  RunMetricsRecorderPort,
  StreamSinkPort,
} from './types.js';

export type PushSessionEventFn = (
  type: LingshuSessionEvent['type'],
  data: Record<string, unknown>,
  extra?: { readonly ignorable?: true; readonly surfaceOp?: LingshuSessionEvent['surfaceOp'] },
) => void;

/**
 * LITE 套餐单会话临时雇佣入口门禁（D3 / FR-01）：
 * 挂起时在 Durable 模式下落 stepSeq=0 的 WAIT_SIGNAL(HITL_APPROVAL) 账本与卡片事件，零孤立 tool/result。
 */
export async function evaluateTempHireEntryGate(deps: {
  readonly tempHireGate?: TempHireGatePort;
  readonly input: ExecuteAgentRunInput;
  readonly agentCode: string;
  readonly durableCtx?: DurableStepContext;
  readonly sink: StreamSinkPort;
  readonly pushEvent: PushSessionEventFn;
}): Promise<{ readonly suspendedApprovalId: string } | null> {
  if (!deps.tempHireGate || deps.input.dryRun || deps.input.preRecoveredOutcome) {
    return null;
  }
  const decision = await deps.tempHireGate.evaluateBeforeRun({
    ctx: deps.input.ctx,
    sessionId: deps.input.sessionId,
    runId: deps.input.runId,
    turnId: deps.durableCtx?.turnId,
    agentCode: deps.agentCode,
    userText: deps.input.userText,
    fileIds: deps.input.fileIds,
  });
  if (decision.decision !== 'SUSPEND_HITL') {
    return null;
  }

  await deps.sink.emitA2ui(decision.a2uiCard);
  const hitlPayload: Record<string, unknown> = {
    approvalId: decision.approvalId,
    actionType: 'agent.temp_hire',
    toolName: 'agent.temp_hire',
    a2uiCard: decision.a2uiCard,
  };
  deps.pushEvent('plugin:lingshu/hitl-suspended', hitlPayload, { ignorable: true });

  if (deps.durableCtx) {
    const entryId = IdFactory.agentLedgerEntry();
    await deps.durableCtx.durableStore.commitMilestone(deps.input.ctx, {
      sessionId: deps.input.sessionId,
      threadId: deps.durableCtx.threadId,
      turnId: deps.durableCtx.turnId,
      runId: deps.input.runId,
      fencingToken: deps.durableCtx.fencingToken,
      events: [{ type: 'plugin:lingshu/hitl-suspended', payload: hitlPayload, ignorable: true }],
      ledgerMutations: [
        {
          entryId,
          create: {
            stepSeq: 0,
            entryKind: 'WAIT_SIGNAL',
            idempotencyKey: `turn:${deps.durableCtx.turnId}:temp_hire:${decision.approvalId}`,
            status: 'WAITING',
            waitKind: 'HITL_APPROVAL',
            signalKey: SignalKeys.hitl(decision.approvalId),
            deadlineAt: new Date(Date.now() + WAIT_DEFAULT_DEADLINE_MS.HITL_APPROVAL),
            toolCallId: null,
            toolName: 'agent.temp_hire',
          },
        },
      ],
    });
  }

  await deps.sink.emitStepUpdate({
    step: 'temp_hire_confirm',
    status: 'done',
    summary: decision.summary,
  });
  return { suspendedApprovalId: decision.approvalId };
}

/** 构造临时雇佣挂起终态结果 */
export function buildTempHireSuspendResult(
  input: ExecuteAgentRunInput,
  approvalId: string,
) {
  return {
    runId: input.runId,
    sessionId: input.sessionId,
    status: 'COMPLETED' as const,
    turnEndReason: 'HITL_SUSPENDED' as const,
    abortTiming: null,
    finalText: '' as const,
    consumedCredits: 0,
    stepCount: 0,
    stablePrefixHash: '',
    errorCode: null,
    hitlApprovalId: approvalId,
  };
}

/** H-01 & H-13：在写入 user/message 前执行宏观压缩，归因消耗，再完成 5 层上下文装配 */
export async function prepareRunContext(deps: {
  readonly pluginCtx: RunPluginContext;
  readonly plugins: AgentPluginPipeline;
  readonly preset: ResolvedAgentPreset;
  readonly loadedEvents: readonly LingshuSessionEvent[];
  readonly llmPort: LlmStreamPort;
  readonly toolPlane: CoreToolPlane;
  readonly capabilityProvider?: CapabilityProviderPort;
  readonly skillCatalog: SkillCatalogPort;
  readonly memorySlot: MemorySlotPort;
  readonly tenantProfile: TenantProfilePort;
  readonly attachmentResolver: AttachmentResolverPort;
  readonly guard: HarnessGuardTracker;
  readonly counters: StepLoopCounters;
  readonly durableCtx?: DurableStepContext;
  readonly maxHistoryTokens?: number;
  readonly keepRecentMessages?: number;
  readonly pushEvent: (
    type: LingshuSessionEvent['type'],
    data: Record<string, unknown>,
    extra?: { readonly ignorable?: true; readonly surfaceOp?: LingshuSessionEvent['surfaceOp'] },
  ) => void;
  readonly logger: Logger;
}): Promise<{
  readonly turnStartIndex: number;
  readonly stablePrefixHash: string;
}> {
  const { pluginCtx, preset, guard, counters, pushEvent } = deps;
  const { input, scope, agentCode } = pluginCtx;

  const compacted = await compactHistoryIfNeeded({
    ctx: input.ctx,
    llmPort: deps.llmPort,
    sequencedHistory: projectHistoryWithSeqs(deps.loadedEvents),
    maxHistoryTokens: deps.maxHistoryTokens,
    keepRecentMessages: deps.keepRecentMessages,
    profileKey: pluginCtx.modelProfileKey,
    idempotencyKey: `compact:${input.runId}`,
    logger: deps.logger,
  });
  if (compacted.usage) {
    counters.inputTokens += compacted.usage.inputTokens;
    counters.outputTokens += compacted.usage.outputTokens;
    counters.cacheHitTokens += compacted.usage.cacheHitTokens;
    guard.recordStepCredits(compacted.usage.chargedPoints, false);
  }
  if (compacted.compacted && compacted.summaryText && compacted.coveredUntilSeq !== undefined) {
    pushEvent(
      'compaction/summary',
      { summary: compacted.summaryText, coveredUntilSeq: compacted.coveredUntilSeq },
      { surfaceOp: { op: 'replace', startSeq: compacted.startSeq ?? 0, endSeq: compacted.coveredUntilSeq } },
    );
  }

  for (const seed of input.seedEvents ?? []) {
    pushEvent(seed.type, seed.data, seed.ignorable ? { ignorable: true } : undefined);
  }

  const turnStartIndex = pluginCtx.events.length;
  // P2-3：崩溃接管路径严禁重复写入 turn/start 与 user/message
  const alreadyHasUserMessage = deps.durableCtx
    ? await deps.durableCtx.durableStore.hasTurnEventType(
        input.ctx.tenantId,
        deps.durableCtx.turnId,
        'user/message',
      )
    : false;

  if (!alreadyHasUserMessage) {
    pushEvent('turn/start', { runId: input.runId, agentCode, thinkingMode: scope.policy.thinkingMode });
    if (input.handoffPacket) {
      pushEvent('plugin:lingshu/handoff-seed', buildHandoffSeedData(input.handoffPacket), { ignorable: true });
    }
  }

  const effectiveFileIds = input.fileIds ?? [];
  const selectedSkillCodes = input.selectedSkillCodes?.filter(Boolean) ?? [];
  const userMessagePayload: Record<string, unknown> = {
    text: input.userText,
    ...(effectiveFileIds.length > 0 ? { fileIds: effectiveFileIds } : {}),
    ...(selectedSkillCodes.length > 0 ? { selectedSkillCodes } : {}),
  };
  if (!alreadyHasUserMessage) {
    pushEvent('user/message', userMessagePayload, { surfaceOp: 'append' });
    if (deps.durableCtx) {
      const initEvents: Array<{
        readonly type: LingshuSessionEvent['type'];
        readonly payload: Record<string, unknown>;
        readonly surfaceOp?: LingshuSessionEvent['surfaceOp'];
      }> = [];
      if (compacted.compacted && compacted.summaryText && compacted.coveredUntilSeq !== undefined) {
        initEvents.push({
          type: 'compaction/summary',
          payload: { summary: compacted.summaryText, coveredUntilSeq: compacted.coveredUntilSeq },
          surfaceOp: { op: 'replace', startSeq: compacted.startSeq ?? 0, endSeq: compacted.coveredUntilSeq },
        });
      }
      initEvents.push(
        { type: 'turn/start', payload: { runId: input.runId, agentCode, thinkingMode: scope.policy.thinkingMode } },
        { type: 'user/message', payload: userMessagePayload, surfaceOp: 'append' },
      );
      await deps.durableCtx.durableStore.commitMilestone(input.ctx, {
        sessionId: input.sessionId,
        threadId: deps.durableCtx.threadId,
        turnId: deps.durableCtx.turnId,
        runId: input.runId,
        fencingToken: deps.durableCtx.fencingToken,
        events: initEvents,
        ledgerMutations: [],
      });
    }
  }
  const actionContext = input.a2uiAction
    ? `\n\n[受控卡片动作回传]\nactionName=${input.a2uiAction.actionName}\nsurfaceId=${input.a2uiAction.surfaceId}\ncomponentId=${input.a2uiAction.componentId}${
        input.a2uiAction.targetRefId ? `\ntargetRefId=${input.a2uiAction.targetRefId}` : ''
      }${
        input.a2uiAction.formValues ? `\nformValues=${JSON.stringify(input.a2uiAction.formValues)}` : ''
      }`
    : '';
  const baseText = `${input.userText}${actionContext}`;
  const effectiveUserText = input.handoffPacket
    ? `${formatHandoffPrefix(input.handoffPacket)}\n\n${baseText}`
    : baseText;

  const allowExternal = preset.allowExternalConnectors !== false;
  const mergedBoundSkills = input.selectedSkillCodes?.length
    ? [...new Set([...(preset.boundSkillCodes ?? []), ...input.selectedSkillCodes])]
    : preset.boundSkillCodes;
  const [skillSummary, memorySummary, profileSnapshot, attachments, connectorCatalogSummary] = await Promise.all([
    deps.skillCatalog.buildCatalogSummary(input.ctx, agentCode, { boundSkillCodes: mergedBoundSkills }),
    deps.memorySlot.buildMemorySummary(input.ctx, agentCode),
    deps.tenantProfile.getProfile(input.ctx.tenantId, input.ctx.storeId),
    deps.attachmentResolver.resolve(input.ctx, effectiveFileIds),
    allowExternal && deps.capabilityProvider
      ? deps.capabilityProvider.buildCatalogSummary(input.ctx, input.selectedConnectorIds).catch(() => '')
      : Promise.resolve(''),
  ]);
  if (connectorCatalogSummary) {
    pluginCtx.systemPromptExtras.push(connectorCatalogSummary);
  }
  if (input.selectedSkillCodes?.length) {
    pluginCtx.systemPromptExtras.push(
      `本轮用户显式点选了以下技能，请优先遵循对应技能规范执行：${input.selectedSkillCodes.join(', ')}`,
    );
  }
  // 若用户显式勾选连接器，首轮直接预挂载其工具 Schema 至 runToolSession 与 availableTools
  if (allowExternal && deps.capabilityProvider && input.selectedConnectorIds?.length) {
    const preMounted = await deps.capabilityProvider
      .resolveConnectorTools(input.ctx, input.selectedConnectorIds, input.selectedConnectorIds)
      .catch(() => ({ tools: [], missingConnectors: [] }));
    if (preMounted.tools.length > 0) {
      mountDynamicToolsIntoRun(pluginCtx, preMounted.tools);
    }
  }
  await deps.plugins.runAssembleContext(pluginCtx);

  const assembled = assembleFiveLayerMessages({
    platformBaselinePrompt: DEFAULT_PLATFORM_BASELINE_PROMPT,
    presetPrompt: preset.prompt,
    toolDefinitions: pluginCtx.availableTools,
    skillCatalogSummary: skillSummary,
    tenantProfileSummary: formatTenantProfileLayer3(profileSnapshot),
    memorySlotSummary: memorySummary,
    extraSystemSections: pluginCtx.systemPromptExtras,
    historyMessages: compacted.messages,
    shanghaiNowIso: formatShanghaiNowIso(),
    storeRuntimeHint: profileSnapshot.storeName
      ? `${profileSnapshot.storeName}(${profileSnapshot.storeId})`
      : input.ctx.storeId
        ? `门店ID=${input.ctx.storeId}`
        : undefined,
    documentAttachments: attachments.documentAttachments,
    userText: effectiveUserText,
    userImages: attachments.userImages,
  });

  pluginCtx.stablePrefixHash = assembled.stablePrefixHash;
  pluginCtx.availableTools = [...assembled.sortedTools];
  pluginCtx.loopMessages = [...assembled.messages];

  return { turnStartIndex, stablePrefixHash: assembled.stablePrefixHash };
}

/** 统一持久化单轮 4 维观测指标 */
export async function persistRunMetrics(deps: {
  readonly metricsRecorder: RunMetricsRecorderPort;
  readonly input: ExecuteAgentRunInput;
  readonly counters: StepLoopCounters;
  readonly guard: HarnessGuardTracker;
  readonly startedAtMs: number;
  readonly status: 'COMPLETED' | 'ABORTED' | 'FAILED';
  readonly turnEndReason: AgentTurnEndReason;
  readonly abortTiming: AgentAbortTiming | null;
  readonly errorCode: string | null;
  readonly forceAllWasted?: boolean;
}): Promise<void> {
  const g = deps.guard.summary();
  const { counters } = deps;
  const cacheHitRateBps =
    counters.inputTokens > 0
      ? Math.min(10_000, Math.round((counters.cacheHitTokens * 10_000) / counters.inputTokens))
      : 0;
  const wastedCredits = deps.forceAllWasted ? g.consumedCredits : g.wastedCredits;
  const wastedCreditRatioBps = deps.forceAllWasted
    ? g.consumedCredits > 0
      ? 10_000
      : 0
    : g.wastedCreditRatioBps;

  await deps.metricsRecorder.completeRun(deps.input.ctx.tenantId, deps.input.runId, {
    status: deps.status,
    turnEndReason: deps.turnEndReason,
    abortTiming: deps.abortTiming,
    stepCount: g.stepCount,
    ttftMs: counters.ttftMs,
    firstStepMs: counters.firstStepMs,
    totalDurationMs: Math.max(0, Date.now() - deps.startedAtMs),
    toolCallCount: counters.toolCallCount,
    toolSuccessCount: counters.toolSuccessCount,
    toolErrorCount: counters.toolErrorCount,
    toolTotalMs: counters.toolTotalMs,
    inputTokens: counters.inputTokens,
    outputTokens: counters.outputTokens,
    cacheHitTokens: counters.cacheHitTokens,
    cacheHitRateBps,
    consumedCredits: g.consumedCredits,
    wastedCredits,
    wastedCreditRatioBps,
    errorCode: deps.errorCode,
  });
}
