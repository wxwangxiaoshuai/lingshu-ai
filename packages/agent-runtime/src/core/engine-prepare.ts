import {
  DEFAULT_AGENT_CONNECTOR_POLICY,
  DEFAULT_AGENT_KB_POLICY,
  IdFactory,
  SignalKeys,
  WAIT_DEFAULT_DEADLINE_MS,
  WORKBENCH_MAX_VISION_ASSETS,
  resolveEffectiveEnableThinking,
  type A2UIV1Message,
  type AgentAbortTiming,
  type AgentTurnEndReason,
  type AssetId,
  type EffectiveCapabilities,
  type FileId,
  type Logger,
} from '@lingshu/shared';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import type { KbSearchPort } from '@lingshu/kb';
import {
  createScopedKbSearchTool,
  resolveEffectiveKbSearchScope,
} from '../adapters/builtin-tools.js';
import {
  createPlanBoardTools,
  formatActivePlanBoardTailHint,
  type PlanBoardStorePort,
} from '../adapters/plan-board-tools.js';
import { createScopedSkillLoadTool } from '../adapters/db-skill-catalog.js';
import {
  formatKbRosterPromptSection,
  type KbRosterPort,
} from '../ports/kb-roster.port.js';
import {
  SYSTEM_PACK_PRUNED_VIEW_STATE_KEY,
  createSystemPackLoadTool,
  type SystemCapabilityPackRegistry,
} from './system-capability-pack.js';
import {
  DEFAULT_PLATFORM_BASELINE_PROMPT,
  type CapabilityProviderPort,
  type MemorySlotPort,
  type ResolvedAgentPreset,
  type SkillCatalogPort,
  type SkillResolveOptions,
  type TenantAgentBindingPort,
  type TenantProfilePort,
} from '../ports/extension-ports.js';
import { compactHistoryIfNeeded } from './compaction.js';
import {
  applyMultimodalHistoryRetention,
  assembleFiveLayerMessages,
  formatShanghaiNowIso,
  type HistoryAttachmentMeta,
} from './context.js';
import {
  computeDynamicCompactionBudget,
  type InputMaterializerPort,
  type MaterializedAttachmentsResult,
} from '../adapters/input-materializer.js';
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
import {
  isAllowedInUnattendedReadOnlyMode,
  type CoreToolPlane,
} from './tool-plane.js';
import type { StepLoopCounters } from './step-loop.js';
import type {
  AttachmentResolverPort,
  ExecuteAgentRunInput,
  LingshuSessionEvent,
  LlmStreamPort,
  ResolvedSelectedAssetsResult,
  RunMetricsRecorderPort,
  SelectedAssetResolverPort,
  StreamSinkPort,
} from './types.js';

export type PushSessionEventFn = (
  type: LingshuSessionEvent['type'],
  data: Record<string, unknown>,
  extra?: { readonly ignorable?: true; readonly surfaceOp?: LingshuSessionEvent['surfaceOp'] },
) => void;

const ROLEPLAY_SKILL_CODE = 'sales_newbie_roleplay';
const ROLEPLAY_EXIT_PATTERN = /结束对练|退出对练|停止对练|结束演练|不练了/;
const ROLEPLAY_MAX_CONTINUATION_TURNS = 12;

/**
 * 识别工作台单会话内「AI 销冠教练」新人实战对练的连续多轮续态（抗历史压缩防漂移）：
 * 从未压缩的完整 loadedEvents 倒序扫描，避免 keepRecentMessages=6 触发压缩后丢失对练身份。
 */
export function detectSalesRoleplayState(
  loadedEvents: readonly LingshuSessionEvent[],
  currentUserText: string,
  currentSelectedSkillCodes: readonly string[],
  excludeTurnId?: string,
): 'NONE' | 'CONTINUE' | 'WRAP_UP' {
  // 本轮已显式预载该技能或显式切入其他技能时不再追加续态尾注
  if (currentSelectedSkillCodes.includes(ROLEPLAY_SKILL_CODE)) return 'NONE';
  if (currentSelectedSkillCodes.length > 0) return 'NONE';

  let turnsSinceActivation = 0;
  let activated = false;
  for (let i = loadedEvents.length - 1; i >= 0; i -= 1) {
    const evt = loadedEvents[i]!;
    if (evt.type === 'user/message') {
      // Durable 重试时跳过本轮已落库的 user/message，避免将本轮“结束对练”误判为历史退出或重复计轮
      if (excludeTurnId && evt.data['turnId'] === excludeTurnId) {
        continue;
      }
      const text = typeof evt.data['text'] === 'string' ? evt.data['text'] : '';
      const codes = Array.isArray(evt.data['selectedSkillCodes'])
        ? evt.data['selectedSkillCodes'].filter((x): x is string => typeof x === 'string')
        : [];
      if (codes.includes(ROLEPLAY_SKILL_CODE)) {
        activated = true;
        break;
      }
      if (codes.length > 0 || ROLEPLAY_EXIT_PATTERN.test(text)) {
        return 'NONE';
      }
      turnsSinceActivation += 1;
      if (turnsSinceActivation > ROLEPLAY_MAX_CONTINUATION_TURNS) return 'NONE';
    } else if (evt.type === 'tool/result' && evt.data['toolName'] === 'skill_load') {
      const output = typeof evt.data['output'] === 'string' ? evt.data['output'] : '';
      if (output.includes(ROLEPLAY_SKILL_CODE)) {
        activated = true;
        break;
      }
    }
  }
  if (!activated) return 'NONE';
  return ROLEPLAY_EXIT_PATTERN.test(currentUserText) ? 'WRAP_UP' : 'CONTINUE';
}

export type TempHireEntryGateOutcome =
  | { readonly kind: 'SUSPEND_HITL'; readonly suspendedApprovalId: string }
  | {
      readonly kind: 'BLOCK_CREDIT_INSUFFICIENT';
      readonly assistantText: string;
      readonly a2uiSurfaces?: readonly A2UIV1Message[];
    };

/**
 * LITE 套餐单会话临时雇佣入口门禁（D3 / FR-01 / 938）：
 * - BLOCK_CREDIT_INSUFFICIENT：前置拦截不建审批单，原子落盘 turn/start + user/message + assistant/message + turn/end；
 * - SUSPEND_HITL：在 Durable 模式下落 stepSeq=0 的 WAIT_SIGNAL(HITL_APPROVAL) 账本与卡片事件。
 */
export async function evaluateTempHireEntryGate(deps: {
  readonly tempHireGate?: TempHireGatePort;
  readonly input: ExecuteAgentRunInput;
  readonly agentCode: string;
  readonly durableCtx?: DurableStepContext;
  readonly sink: StreamSinkPort;
  readonly pushEvent: PushSessionEventFn;
}): Promise<TempHireEntryGateOutcome | null> {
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
  if (decision.decision === 'ALLOW') {
    return null;
  }

  if (decision.decision === 'BLOCK_CREDIT_INSUFFICIENT') {
    const alreadyHasTurnEnd = deps.durableCtx
      ? await deps.durableCtx.durableStore.hasTurnEventType(
          deps.input.ctx.tenantId,
          deps.durableCtx.turnId,
          'turn/end',
        )
      : false;
    if (alreadyHasTurnEnd) {
      return {
        kind: 'BLOCK_CREDIT_INSUFFICIENT',
        assistantText: decision.assistantText,
        a2uiSurfaces: decision.a2uiSurfaces,
      };
    }
    const alreadyHasUserMessage = deps.durableCtx
      ? await deps.durableCtx.durableStore.hasTurnEventType(
          deps.input.ctx.tenantId,
          deps.durableCtx.turnId,
          'user/message',
        )
      : false;
    const newDurableEvents: Array<{
      readonly type: LingshuSessionEvent['type'];
      readonly payload: Record<string, unknown>;
      readonly surfaceOp?: LingshuSessionEvent['surfaceOp'];
    }> = [
      ...(!alreadyHasUserMessage
        ? [
            {
              type: 'turn/start' as const,
              payload: { runId: deps.input.runId, turnId: deps.durableCtx?.turnId, agentCode: deps.agentCode },
            },
            {
              type: 'user/message' as const,
              payload: { turnId: deps.durableCtx?.turnId, text: deps.input.userText, fileIds: deps.input.fileIds ?? [] },
            },
          ]
        : []),
      {
        type: 'assistant/message' as const,
        payload: {
          turnId: deps.durableCtx?.turnId,
          text: decision.assistantText,
          ...(decision.a2uiSurfaces ? { a2uiSurfaces: [...decision.a2uiSurfaces] } : {}),
        },
        ...(decision.a2uiSurfaces ? { surfaceOp: 'append' as const } : {}),
      },
      {
        type: 'turn/end' as const,
        payload: { runId: deps.input.runId, turnEndReason: 'COMPLETED' },
      },
    ];
    for (const evt of newDurableEvents) {
      deps.pushEvent(evt.type, evt.payload, evt.surfaceOp ? { surfaceOp: evt.surfaceOp } : undefined);
    }
    if (decision.a2uiSurfaces) {
      for (const frame of decision.a2uiSurfaces) {
        await deps.sink.emitA2ui(frame);
      }
    }
    await deps.sink.emitText(decision.assistantText);
    if (deps.durableCtx) {
      await deps.durableCtx.durableStore.commitMilestone(deps.input.ctx, {
        sessionId: deps.input.sessionId,
        threadId: deps.durableCtx.threadId,
        turnId: deps.durableCtx.turnId,
        runId: deps.input.runId,
        fencingToken: deps.durableCtx.fencingToken,
        events: newDurableEvents,
        ledgerMutations: [],
      });
    }
    return {
      kind: 'BLOCK_CREDIT_INSUFFICIENT',
      assistantText: decision.assistantText,
      a2uiSurfaces: decision.a2uiSurfaces,
    };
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
  return { kind: 'SUSPEND_HITL', suspendedApprovalId: decision.approvalId };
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
  readonly kbSearchPort?: KbSearchPort;
  readonly kbRosterPort?: KbRosterPort;
  readonly systemPackRegistry?: SystemCapabilityPackRegistry;
  readonly planBoardStore?: PlanBoardStorePort;
  readonly tenantAgentBindingPort?: TenantAgentBindingPort;
  readonly memorySlot: MemorySlotPort;
  readonly tenantProfile: TenantProfilePort;
  readonly attachmentResolver: AttachmentResolverPort;
  readonly selectedAssetResolver?: SelectedAssetResolverPort;
  readonly capabilityIntrospector?: (profileKey: string) => Promise<EffectiveCapabilities>;
  readonly inputMaterializer?: InputMaterializerPort;
  readonly fileQueryPort?: FileQueryPort;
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

  // 1. 解析当前策略有效能力：动态 Compaction 阈值 + thinkingPolicy 归一化（BR-02 / BR-09）
  let effectiveCapabilities: EffectiveCapabilities | null = null;
  if (deps.capabilityIntrospector) {
    try {
      effectiveCapabilities = await deps.capabilityIntrospector(pluginCtx.modelProfileKey);
    } catch (err) {
      deps.logger.warn(
        { err, traceId: input.ctx.traceId, profileKey: pluginCtx.modelProfileKey },
        '解析策略有效能力失败，回落默认上下文预算与思考策略',
      );
    }
  }
  pluginCtx.effectiveEnableThinking = effectiveCapabilities
    ? resolveEffectiveEnableThinking(effectiveCapabilities.thinkingPolicy, scope.policy.thinkingMode)
    : scope.policy.thinkingMode === 'DEEP';

  const effectiveMaxHistoryTokens =
    deps.maxHistoryTokens ??
    (effectiveCapabilities
      ? computeDynamicCompactionBudget(effectiveCapabilities.effectiveContextWindowTokens)
      : undefined);

  // P2-3 & F-01：提前检查是否已落库 user/message，重试时在内存中排除当轮已落库 user/message 避免双 user 连续消息
  const alreadyHasUserMessage = deps.durableCtx
    ? await deps.durableCtx.durableStore.hasTurnEventType(
        input.ctx.tenantId,
        deps.durableCtx.turnId,
        'user/message',
      )
    : false;

  const rawSequencedHistory = projectHistoryWithSeqs(deps.loadedEvents);
  const sequencedHistory =
    alreadyHasUserMessage && deps.durableCtx
      ? rawSequencedHistory.filter(
          (item) => !(item.message.role === 'user' && item.turnId === deps.durableCtx!.turnId),
        )
      : rawSequencedHistory;

  const hasExplicitKeepRecent =
    preset.harnessPolicy?.keepRecentMessages !== undefined || input.policy?.keepRecentMessages !== undefined;
  const compacted = await compactHistoryIfNeeded({
    ctx: input.ctx,
    llmPort: deps.llmPort,
    sequencedHistory,
    maxHistoryTokens: effectiveMaxHistoryTokens,
    keepRecentMessages: hasExplicitKeepRecent
      ? scope.policy.keepRecentMessages
      : (deps.keepRecentMessages ?? scope.policy.keepRecentMessages),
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

  if (!alreadyHasUserMessage) {
    pushEvent('turn/start', { runId: input.runId, agentCode, thinkingMode: scope.policy.thinkingMode });
    if (input.handoffPacket) {
      pushEvent('plugin:lingshu/handoff-seed', buildHandoffSeedData(input.handoffPacket), { ignorable: true });
    }
  }

  const effectiveFileIds = input.fileIds ?? [];
  const effectiveSelectedAssetIds = (input.selectedAssetIds?.filter(Boolean) ?? []) as readonly AssetId[];
  const selectedSkillCodes = input.selectedSkillCodes?.filter(Boolean) ?? [];
  const userMessagePayload: Record<string, unknown> = {
    text: input.userText,
    ...(deps.durableCtx ? { turnId: deps.durableCtx.turnId } : {}),
    ...(effectiveFileIds.length > 0 ? { fileIds: effectiveFileIds } : {}),
    ...(effectiveSelectedAssetIds.length > 0 ? { selectedAssetIds: effectiveSelectedAssetIds } : {}),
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

  const isOrchestrator =
    preset.interactionMode === 'orchestrator_hub' || agentCode === 'orchestrator';
  const connectorPolicy = preset.connectorPolicy ?? DEFAULT_AGENT_CONNECTOR_POLICY;
  const kbPolicy = preset.kbPolicy ?? DEFAULT_AGENT_KB_POLICY;
  const allowExternal = connectorPolicy.mode !== 'NONE';
  pluginCtx.state.set('isOrchestrator', isOrchestrator);
  pluginCtx.state.set('agentConnectorPolicy', connectorPolicy);

  // 统一 SystemCapabilityPack 前置剪枝与预载工具挂载：
  // - 总管家（orchestrator）：packBindings=undefined，沿用全量 18 包预载 + 按需解锁
  // - 专项员工：仅当 preset.harnessPolicy.systemPackBindings 非空时按岗位白名单与 access 强制剪枝挂载
  const unattendedReadOnlyMode = input.unattendedReadOnlyMode === true;
  const webSearchMode = input.webSearchMode ?? 'AUTO';
  const effectiveBindings = isOrchestrator ? undefined : preset.harnessPolicy?.systemPackBindings;
  if (deps.systemPackRegistry && (isOrchestrator || (effectiveBindings && effectiveBindings.length > 0))) {
    const tenantPlanCode = input.ctx.entitlements?.planCode ?? 'TRIAL';
    const prunedView = deps.systemPackRegistry.pruneForContext(input.ctx, tenantPlanCode, {
      unattendedReadOnlyMode,
      ...(webSearchMode === 'OFF' ? { excludePackCodes: ['open_web'] } : {}),
      ...(effectiveBindings ? { packBindings: effectiveBindings } : {}),
    });
    pluginCtx.state.set(SYSTEM_PACK_PRUNED_VIEW_STATE_KEY, prunedView);
    const toolsToMount = [
      ...prunedView.preloadedTools,
      ...(prunedView.onDemandPacks.size > 0 ? [createSystemPackLoadTool(prunedView)] : []),
    ];
    // 跨轮延续已解锁的按需系统能力包：若历史消息中曾通过 system_pack_load / skill_load 挂载过某能力包，
    // 且当前操作人/套餐/岗位在 prunedView 中仍有权使用，则自动重新挂载，避免后续轮次复用历史工具名失败
    const previouslyMountedPackCodes = new Set<string>();
    for (const msg of compacted.messages) {
      if (msg.role !== 'tool') continue;
      if (msg.toolName !== 'system_pack_load' && msg.toolName !== 'skill_load') continue;
      const raw = typeof msg.content === 'string' ? msg.content : '';
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw) as {
          readonly mountedPacks?: unknown;
          readonly packCodes?: unknown;
          readonly requiredSystemPacks?: unknown;
        };
        for (const list of [parsed.mountedPacks, parsed.packCodes, parsed.requiredSystemPacks]) {
          if (!Array.isArray(list)) continue;
          for (const code of list) {
            if (typeof code === 'string') previouslyMountedPackCodes.add(code);
          }
        }
      } catch {
        // 忽略非 JSON 工具输出
      }
    }
    for (const packCode of previouslyMountedPackCodes) {
      const pack = prunedView.onDemandPacks.get(packCode as never);
      if (pack) {
        toolsToMount.push(...pack.tools);
      }
    }
    if (toolsToMount.length > 0) {
      mountDynamicToolsIntoRun(pluginCtx, toolsToMount);
    }
    // 专项员工注入精简版岗位原生能力包清单（总管家继续由 orchestrator-introspection 插件负责全局自省）
    if (!isOrchestrator && prunedView.catalogSummaryLines.length > 0) {
      pluginCtx.systemPromptExtras.push(
        `【本岗位专属原生能力包】\n以下能力包已按你的岗位权限与套餐完成剪枝，需要调用按需包时请先调用 system_pack_load 解锁：\n${prunedView.catalogSummaryLines.join('\n')}`,
      );
    }
    // 当用户显式开启本轮联网搜索（ON）且 open_web 工具已放行时，注入轻量指令引导优先联网检索
    const hasWebSearchTool = prunedView.preloadedTools.some((t) => t.name === 'web_search');
    if (webSearchMode === 'ON' && hasWebSearchTool) {
      pluginCtx.dynamicTailHints.push(
        '【本轮联网搜索已开启】用户本轮已显式开启联网搜索，请优先调用 web_search 获取最新公开信息并基于检索结果作答。',
      );
    }
  }

  // AI 销冠教练连续多轮「新人实战对练」续态防漂移尾注（仅总管家单会话直驱对练生效）
  if (isOrchestrator) {
    const excludeTurnId = alreadyHasUserMessage && deps.durableCtx ? deps.durableCtx.turnId : undefined;
    const roleplayState = detectSalesRoleplayState(
      deps.loadedEvents,
      input.userText,
      selectedSkillCodes,
      excludeTurnId,
    );
    if (roleplayState === 'CONTINUE') {
      pluginCtx.dynamicTailHints.push(
        '【新人实战对练进行中】当前会话处于「AI 销冠教练」多轮实战对练模式：请继续保持挑剔顾客扮演并严格按「① 顾客下一句真实回应 → ② 本轮点评与 0~10 分打分 → ③ 更好参考话术」输出；严禁把演练话术当作普通业务需求委派给其他员工。用户说“结束对练”时输出总评。',
      );
    } else if (roleplayState === 'WRAP_UP') {
      pluginCtx.dynamicTailHints.push(
        '【新人实战对练收官】用户已发出结束对练指令：请跳出顾客角色，以「AI 销冠教练」身份给出本次对练综合评分、Top 3 核心短板、对应可直接套用的改进话术，并在有优秀话术时温和询问是否一键沉淀进企业技能或知识库。',
      );
    }
  }

  // 总管家专属多步规划白板：仅在存在 threadId 时挂载工具并注入活跃白板尾注（Layer 5）
  if (isOrchestrator && deps.planBoardStore && deps.durableCtx?.threadId) {
    mountDynamicToolsIntoRun(
      pluginCtx,
      createPlanBoardTools({ store: deps.planBoardStore, threadId: deps.durableCtx.threadId }),
    );
    const activePlan = await deps.planBoardStore
      .getPlanBoard(input.ctx, deps.durableCtx.threadId)
      .catch(() => null);
    if (activePlan) {
      const planHint = formatActivePlanBoardTailHint(activePlan);
      if (planHint) {
        pluginCtx.dynamicTailHints.push(planHint);
      }
    }
  }

  // 并发提前拉取租户绑定与租户行业画像（P0-1：零额外往返，为 SCOPED 员工注入同行业官方知识包 ID）
  const [tenantBinding, profileSnapshot] = await Promise.all([
    deps.tenantAgentBindingPort
      ? deps.tenantAgentBindingPort.findByAgentCode(input.ctx.tenantId, agentCode).catch(() => null)
      : Promise.resolve(null),
    deps.tenantProfile.getProfile(input.ctx.tenantId, input.ctx.storeId),
  ]);

  // P0-2 / BR-06：透传 agentCode 支持专项员工按行业自动换装 INDUSTRY 技能，同时保持 system_ops 隔离
  const skillResolveOpts: SkillResolveOptions = {
    agentCode,
    boundSkillCodes: isOrchestrator ? null : (preset.boundSkillCodes ?? null),
    tenantAssignedSkillCodes: isOrchestrator ? undefined : (tenantBinding?.assignedSkillCodes ?? []),
    isOrchestrator,
  };

  // 按当前 run 作用域重绑定 skill_load（静态工具初始 runToolSession 为空，必须检测 availableTools）
  if (
    pluginCtx.availableTools.some((t) => t.name === 'skill_load') &&
    deps.skillCatalog.loadSkillContent
  ) {
    pluginCtx.runToolSession.set(
      'skill_load',
      createScopedSkillLoadTool(deps.skillCatalog, skillResolveOpts),
    );
  }

  // P0-3 & P0-1：分岗 kb_search 作用域注入（SCOPED 模式自动并入当前主行业官方知识包 ID，保持交集校验严苛）
  const kbScope = resolveEffectiveKbSearchScope(
    kbPolicy,
    tenantBinding?.boundKbIds ?? [],
    isOrchestrator,
    profileSnapshot?.industry,
  );
  if (kbScope.mode === 'NONE') {
    pluginCtx.availableTools = pluginCtx.availableTools.filter((t) => t.name !== 'kb_search');
    pluginCtx.runToolSession.delete('kb_search');
  } else if (
    pluginCtx.availableTools.some((t) => t.name === 'kb_search') &&
    deps.kbSearchPort
  ) {
    pluginCtx.runToolSession.set('kb_search', createScopedKbSearchTool(deps.kbSearchPort, kbScope));
  }

  const agentConnectorScope = {
    isOrchestrator,
    boundConnectorIds: tenantBinding?.boundConnectorIds ?? null,
  };
  pluginCtx.state.set('agentConnectorScope', agentConnectorScope);

  const [skillSummary, memorySummary, connectorCatalogSummary, kbRosterResult] = await Promise.all([
    deps.skillCatalog.buildCatalogSummary(input.ctx, agentCode, skillResolveOpts),
    scope.policy.memoryEnabled === false
      ? Promise.resolve(undefined)
      : deps.memorySlot.buildMemorySummary(input.ctx, agentCode),
    allowExternal && deps.capabilityProvider
      ? deps.capabilityProvider
          .buildCatalogSummary(
            input.ctx,
            input.selectedConnectorIds,
            connectorPolicy,
            agentConnectorScope,
          )
          .catch(() => '')
      : Promise.resolve(''),
    kbScope.mode !== 'NONE' && deps.kbRosterPort
      ? deps.kbRosterPort.listAuthorizedKbs(input.ctx, kbScope, isOrchestrator).catch(() => null)
      : Promise.resolve(null),
  ]);
  if (kbRosterResult && kbRosterResult.items.length > 0) {
    const rosterSection = formatKbRosterPromptSection(
      kbRosterResult.items,
      kbRosterResult.totalCount,
      isOrchestrator,
    );
    if (rosterSection) {
      pluginCtx.systemPromptExtras.push(rosterSection);
    }
  }

  let materialized: MaterializedAttachmentsResult | null = null;
  let fallbackAttachments: {
    readonly userImages: readonly { readonly imageUrl: string; readonly mimeType: string }[];
    readonly documentAttachments: readonly { readonly fileId: string; readonly fileName: string; readonly mimeType: string }[];
  } = { userImages: [], documentAttachments: [] };

  if (effectiveFileIds.length > 0) {
    if (deps.inputMaterializer && effectiveCapabilities) {
      materialized = await deps.inputMaterializer.materialize({
        ctx: input.ctx,
        fileIds: effectiveFileIds,
        capabilities: effectiveCapabilities,
        sessionId: input.sessionId,
        threadId: deps.durableCtx?.threadId,
        turnId: deps.durableCtx?.turnId,
        runId: input.runId,
        agentCode,
        sink: pluginCtx.sink,
        signal: scope.signal,
        onAttachmentBilling: (pts) => {
          if (pts > 0) guard.recordStepCredits(pts, false);
        },
      });
      // F-02：写入轻量内部事件 attachment/materialized（ignorable: true，UI 忽略不渲染），供次轮零扣费追问
      if (materialized.materializedRecords.length > 0 && deps.durableCtx) {
        const matPayload = { turnId: deps.durableCtx.turnId, items: materialized.materializedRecords };
        pushEvent('attachment/materialized', matPayload, { ignorable: true });
        await deps.durableCtx.durableStore.commitMilestone(input.ctx, {
          sessionId: input.sessionId,
          threadId: deps.durableCtx.threadId,
          turnId: deps.durableCtx.turnId,
          runId: input.runId,
          fencingToken: deps.durableCtx.fencingToken,
          events: [{ type: 'attachment/materialized', payload: matPayload, ignorable: true }],
          ledgerMutations: [],
        });
      }
    } else {
      fallbackAttachments = await deps.attachmentResolver.resolve(input.ctx, effectiveFileIds);
    }
  }

  // 多轮历史多模态分级保留（方案 C，含 Compaction 当轮尾部未压缩消息：刷新最近 2 轮/4 张 NATIVE 图片签名 URL）
  let finalHistoryMessages = compacted.messages;
  const retentionItems = compacted.compacted ? compacted.retainedItems : sequencedHistory;
  if (deps.fileQueryPort && effectiveCapabilities && retentionItems.length > 0) {
    const historyFileIds = [
      ...new Set(retentionItems.flatMap((item) => item.fileIds ?? [])),
    ];
    if (historyFileIds.length > 0) {
      const metaMap = new Map<FileId, HistoryAttachmentMeta>();
      const confirmedFiles = deps.fileQueryPort.getConfirmedFilesBatch
        ? await deps.fileQueryPort.getConfirmedFilesBatch(input.ctx.tenantId, historyFileIds, input.ctx).catch(() => [])
        : (
            await Promise.all(
              historyFileIds.map((fid) =>
                deps.fileQueryPort!.getConfirmedFile(input.ctx.tenantId, fid, {actor:input.ctx}).catch(() => null),
              ),
            )
          ).filter((f): f is NonNullable<typeof f> => f !== null);
      for (const info of confirmedFiles) {
        metaMap.set(info.fileId, {
          fileId: info.fileId,
          fileName: info.originalFileName,
          mimeType: info.mimeType,
          modality: null,
        });
      }
      const retainedMessages = await applyMultimodalHistoryRetention(retentionItems, {
        nativeImageEnabled: effectiveCapabilities.modalities.image.status === 'NATIVE',
        attachmentMetaMap: metaMap,
        signUrlFn: async (fid) => {
          const signed = await deps.fileQueryPort!.getSignedReadUrl(input.ctx.tenantId, fid, 300, input.ctx).catch(() => null);
          return signed?.url ?? null;
        },
      });
      finalHistoryMessages = compacted.compacted && compacted.messages[0]
        ? [compacted.messages[0], ...retainedMessages]
        : retainedMessages;
    }
  }
  if (connectorCatalogSummary) {
    pluginCtx.systemPromptExtras.push(connectorCatalogSummary);
  }
  const skillConnectorPairs: Array<{ readonly connectors: readonly string[]; readonly tools: readonly string[] }> = [];
  if (input.selectedSkillCodes?.length) {
    // 单次批量解析预载技能，联动解锁 requiredSystemPacks / requiredConnectors（严格遵守 requiredTools 工具级白名单），并写入 Layer 5 dynamicTailHints
    const MAX_PRELOADED_SKILLS_CHARS = 24_000;
    const loadedSkills = deps.skillCatalog.loadSkillsContentBatch
      ? await deps.skillCatalog
          .loadSkillsContentBatch(input.ctx, input.selectedSkillCodes, skillResolveOpts)
          .catch(() => [])
      : deps.skillCatalog.loadSkillContent
        ? (
            await Promise.all(
              input.selectedSkillCodes.map((code) =>
                deps.skillCatalog.loadSkillContent!(input.ctx, code, skillResolveOpts).catch(() => null),
              ),
            )
          ).filter((s): s is NonNullable<typeof s> => s !== null)
        : [];

    if (loadedSkills.length > 0) {
      const prunedView = pluginCtx.state.get(SYSTEM_PACK_PRUNED_VIEW_STATE_KEY) as
        | { readonly onDemandPacks?: ReadonlyMap<string, { readonly tools: readonly import('./types.js').ToolSpec[]; readonly usageGuide?: string }> }
        | undefined;
      const packGuides: string[] = [];
      const mountedPackSet = new Set<string>();
      const preloadedContents: string[] = [];
      let totalChars = 0;

      for (const skill of loadedSkills) {
        for (const packCode of skill.requiredSystemPacks ?? []) {
          if (mountedPackSet.has(packCode)) continue;
          const pack = prunedView?.onDemandPacks?.get(packCode);
          if (pack) {
            mountedPackSet.add(packCode);
            mountDynamicToolsIntoRun(pluginCtx, [...pack.tools]);
            if (pack.usageGuide) {
              packGuides.push(`[已联动解锁能力包 ${packCode}]\n${pack.usageGuide}`);
            }
          }
        }
        const cleanedConns = (skill.requiredConnectors ?? []).map((c) => c.trim()).filter(Boolean);
        if (cleanedConns.length > 0) {
          skillConnectorPairs.push({
            connectors: cleanedConns,
            tools: (skill.requiredTools ?? []).map((t) => t.trim()).filter(Boolean),
          });
        }
        const block = `### [已预载技能] ${skill.title} (${skill.skillCode})\n${skill.content}`;
        if (totalChars + block.length <= MAX_PRELOADED_SKILLS_CHARS) {
          preloadedContents.push(block);
          totalChars += block.length;
        } else if (totalChars < MAX_PRELOADED_SKILLS_CHARS) {
          const remain = Math.max(0, MAX_PRELOADED_SKILLS_CHARS - totalChars);
          if (remain > 200) {
            preloadedContents.push(`${block.slice(0, remain)}\n...（已达预载总字数上限截断）`);
          }
          totalChars = MAX_PRELOADED_SKILLS_CHARS;
        }
      }
      if (packGuides.length > 0) {
        pluginCtx.dynamicTailHints.push(packGuides.join('\n\n'));
      }
      if (preloadedContents.length > 0) {
        pluginCtx.dynamicTailHints.push(preloadedContents.join('\n\n'));
      }
    } else if (!deps.skillCatalog.loadSkillContent && !deps.skillCatalog.loadSkillsContentBatch) {
      pluginCtx.dynamicTailHints.push(
        `本轮用户显式点选了以下技能，请优先遵循对应技能规范执行：${input.selectedSkillCodes.join(', ')}`,
      );
    }
  }
  // 若用户显式勾选连接器或预载技能声明了 requiredConnectors，首轮按 connectorPolicy 三方交集预挂载其工具 Schema
  // 严守单轮屏蔽（selectedConnectorIds: []）与 allowedIds 原始语义；技能维度必须走 resolveToolsForSkill 遵守 requiredTools 白名单
  const isConnectorsExplicitlyDisabled =
    input.selectedConnectorIds !== undefined && input.selectedConnectorIds.length === 0;
  if (allowExternal && deps.capabilityProvider && !isConnectorsExplicitlyDisabled) {
    const explicitConnectorIds = input.selectedConnectorIds ?? [];
    if (explicitConnectorIds.length > 0) {
      const preMounted = await deps.capabilityProvider
        .resolveConnectorTools(
          input.ctx,
          explicitConnectorIds,
          input.selectedConnectorIds,
          connectorPolicy,
          agentConnectorScope,
        )
        .catch(() => ({ tools: [], missingConnectors: [], blockedByPolicyConnectors: [] }));
      if (preMounted.tools.length > 0) {
        mountDynamicToolsIntoRun(pluginCtx, preMounted.tools);
      }
    }
    if (skillConnectorPairs.length > 0) {
      const missingSet = new Set<string>();
      const blockedSet = new Set<string>();
      for (const pair of skillConnectorPairs) {
        const resolved = await deps.capabilityProvider
          .resolveToolsForSkill(
            input.ctx,
            pair.connectors,
            pair.tools,
            input.selectedConnectorIds,
            connectorPolicy,
            agentConnectorScope,
          )
          .catch(() => ({ tools: [], missingConnectors: [], blockedByPolicyConnectors: [] }));
        if (resolved.tools.length > 0) {
          mountDynamicToolsIntoRun(pluginCtx, resolved.tools);
        }
        for (const m of resolved.missingConnectors ?? []) missingSet.add(m);
        for (const b of resolved.blockedByPolicyConnectors ?? []) blockedSet.add(b);
      }
      const degradedHints: string[] = [];
      if (blockedSet.size > 0) {
        degradedHints.push(
          `受岗位权限边界限制，未挂载外部连接器：${[...blockedSet].join(', ')}；请先基于已有资料降级产出草稿。`,
        );
      }
      if (missingSet.size > 0) {
        degradedHints.push(`预载技能依赖的连接器当前未启用或不可用：${[...missingSet].join(', ')}`);
      }
      if (degradedHints.length > 0) {
        pluginCtx.dynamicTailHints.push(degradedHints.join('\n'));
      }
    }
  }
  await deps.plugins.runAssembleContext(pluginCtx);

  // D3 第一层前置剪枝：无人值守只读模式过滤所有非白名单工具（覆盖静态工具、runToolSession 与插件注入工具）
  if (unattendedReadOnlyMode) {
    for (const [name, spec] of [...pluginCtx.runToolSession.entries()]) {
      const level = spec.dynamicGovernance?.hitlLevel ?? spec.hitlLevel ?? 'L1_AUTO';
      if (!isAllowedInUnattendedReadOnlyMode(spec, level)) {
        pluginCtx.runToolSession.delete(name);
      }
    }
    pluginCtx.availableTools = pluginCtx.availableTools.filter((def) => {
      const spec = deps.toolPlane.getToolSpec(def.name, pluginCtx.runToolSession);
      if (!spec) return false;
      const level = spec.dynamicGovernance?.hitlLevel ?? spec.hitlLevel ?? 'L1_AUTO';
      return isAllowedInUnattendedReadOnlyMode(spec, level);
    });
    pluginCtx.systemPromptExtras.push(
      '【无人值守主动托管模式】本轮由定时托管自动触发，仅允许使用只读分析工具并输出中文播报/草稿建议，严禁执行任何写操作或发起审批挂起。如发现需要人工处理的事项，请直接在播报正文中给出清晰建议与操作指引。',
    );
  }

  let resolvedAssets: ResolvedSelectedAssetsResult | null = null;
  if (effectiveSelectedAssetIds.length > 0 && deps.selectedAssetResolver) {
    const imgStatus = effectiveCapabilities?.modalities.image.status;
    const supportsVision = imgStatus === 'NATIVE';
    resolvedAssets = await deps.selectedAssetResolver
      .resolve({
        ctx: input.ctx,
        assetIds: effectiveSelectedAssetIds,
        supportsVision,
        maxVisionImages: WORKBENCH_MAX_VISION_ASSETS,
      })
      .catch((err: unknown) => {
        deps.logger.warn(
          { err, traceId: input.ctx.traceId, tenantId: input.ctx.tenantId },
          '解析本轮直选企业素材失败，降级继续执行',
        );
        return null;
      });
  }

  const mergedInlineBlocks = [
    ...(materialized?.inlineBlocks ?? []),
    ...(resolvedAssets?.contextBlock
      ? [{ fileName: '企业素材库直选清单', text: resolvedAssets.contextBlock }]
      : []),
  ];
  const assetVisionParts = (resolvedAssets?.visionImages ?? []).map((img) => ({
    type: 'image' as const,
    imageUrl: img.imageUrl,
    mimeType: img.mimeType,
  }));
  const mergedNativeParts = materialized
    ? [...materialized.nativeParts, ...assetVisionParts]
    : assetVisionParts.length > 0
      ? assetVisionParts
      : undefined;

  const assembled = assembleFiveLayerMessages({
    platformBaselinePrompt: DEFAULT_PLATFORM_BASELINE_PROMPT,
    presetPrompt: preset.prompt,
    toolDefinitions: pluginCtx.availableTools,
    skillCatalogSummary: skillSummary,
    tenantProfileSummary: formatTenantProfileLayer3(profileSnapshot),
    memorySlotSummary: memorySummary,
    extraSystemSections: pluginCtx.systemPromptExtras,
    historyMessages: finalHistoryMessages,
    shanghaiNowIso: formatShanghaiNowIso(),
    dynamicTailHints: pluginCtx.dynamicTailHints,
    storeRuntimeHint: profileSnapshot.storeName
      ? `${profileSnapshot.storeName}(${profileSnapshot.storeId})`
      : input.ctx.storeId
        ? `门店ID=${input.ctx.storeId}`
        : undefined,
    documentAttachments: materialized ? materialized.pointerAttachments : fallbackAttachments.documentAttachments,
    inlineAttachmentBlocks: mergedInlineBlocks.length > 0 ? mergedInlineBlocks : undefined,
    userText: effectiveUserText,
    userImages: materialized ? [] : fallbackAttachments.userImages,
    nativeParts: mergedNativeParts,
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
