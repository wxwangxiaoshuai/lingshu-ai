import { createHash } from 'node:crypto';
import {
  DEFAULT_AGENT_CONNECTOR_POLICY,
  IdFactory,
  SignalKeys,
  WAIT_DEFAULT_DEADLINE_MS,
  type AgentAbortTiming,
  type AgentConnectorPolicy,
  type AgentLedgerEntryId,
  type AgentThreadId,
  type AgentTurnEndReason,
  type AgentTurnId,
  type HitlLevel,
  type ToolRecoveryPolicy,
  type WaitKind,
} from '@lingshu/shared';
import type { CapabilityProviderPort } from '../ports/extension-ports.js';
import type { DurableCommitPort, NewDurableEvent } from './durable-types.js';
import { resolveScopeAbortReason } from './engine-helpers.js';
import type { DryRunInterceptRecord } from './hitl-types.js';
import type { HarnessGuardTracker } from './guard.js';
import type { AgentPluginPipeline, RunPluginContext } from './plugin.js';
import type { StepLoopCounters } from './step-loop.js';
import type { CoreToolPlane } from './tool-plane.js';
import { extractPinnedEvidences } from './evidence-pinning.js';
import type { DelegationDispatchPort } from '../ports/delegation-handoff.port.js';
import { bindCollaborationCall } from './collaboration-call.js';
import type { CoreToolCall, LingshuSessionEvent, ToolSpec } from './types.js';
import {
  SYSTEM_PACK_PRUNED_VIEW_STATE_KEY,
  type PrunedPackView,
} from './system-capability-pack.js';

export interface DurableStepContext {
  readonly durableStore: DurableCommitPort;
  readonly threadId: AgentThreadId;
  readonly turnId: AgentTurnId;
  readonly fencingToken: number;
  readonly retryCount: number;
  readonly parentThreadId?: AgentThreadId | null;
  readonly threadDepth?: number;
  readonly delegationPort?: DelegationDispatchPort;
}

export interface ExecuteToolCallsBatchDeps {
  readonly pluginCtx: RunPluginContext;
  readonly plugins: AgentPluginPipeline;
  readonly guard: HarnessGuardTracker;
  readonly toolPlane: CoreToolPlane;
  readonly capabilityProvider?: CapabilityProviderPort;
  readonly counters: StepLoopCounters;
  readonly toolCalls: readonly CoreToolCall[];
  readonly stepSeq?: number;
  readonly durableCtx?: DurableStepContext;
  readonly pushEvent: (
    type: LingshuSessionEvent['type'],
    data: Record<string, unknown>,
    extra?: { readonly ignorable?: true; readonly surfaceOp?: LingshuSessionEvent['surfaceOp'] },
  ) => void;
}

/** 将动态发现的工具合入本轮 runToolSession 与 availableTools（不污染全局单例 toolMap） */
export function mountDynamicToolsIntoRun(
  pluginCtx: RunPluginContext,
  tools: readonly ToolSpec[],
): string[] {
  const existingNames = new Set(pluginCtx.availableTools.map((t) => t.name));
  const mountedNames: string[] = [];
  for (const spec of tools) {
    pluginCtx.runToolSession.set(spec.name, spec);
    if (!existingNames.has(spec.name)) {
      pluginCtx.availableTools.push({
        name: spec.name,
        description: spec.description,
        parameters: spec.parameters,
        ...(spec.rawJsonSchema ? { rawJsonSchema: spec.rawJsonSchema } : {}),
      });
      existingNames.add(spec.name);
    }
    mountedNames.push(spec.name);
  }
  return mountedNames;
}

/** 挂载按需系统能力包（支持 system_pack_load 直接解锁与 skill_load requiredSystemPacks 联动） */
function maybeMountSystemPacksFromMetaOutput(
  pluginCtx: RunPluginContext,
  toolName: 'system_pack_load' | 'skill_load',
  parsed: Record<string, unknown>,
): Record<string, unknown> | null {
  const rawCodes =
    toolName === 'system_pack_load'
      ? parsed.packCodes
      : parsed.requiredSystemPacks;
  if (!Array.isArray(rawCodes) || rawCodes.length === 0) return null;

  const prunedView = pluginCtx.state.get(SYSTEM_PACK_PRUNED_VIEW_STATE_KEY) as PrunedPackView | undefined;
  const mountedPacks: string[] = [];
  const mountedTools: string[] = [];
  const usageGuides: Record<string, string> = {};
  const deniedPacks: Array<{ readonly packCode: string; readonly reason: string }> = Array.isArray(parsed.deniedPacks)
    ? [...(parsed.deniedPacks as Array<{ readonly packCode: string; readonly reason: string }>)]
    : [];

  for (const code of rawCodes) {
    if (typeof code !== 'string') continue;
    // 若该能力包已随本轮预载生效，直接视为就绪，严禁写入 deniedPacks 误导模型
    if (prunedView?.preloadedPackCodes.has(code as never)) {
      continue;
    }
    const pack = prunedView?.onDemandPacks.get(code as never);
    if (!pack) {
      if (!deniedPacks.some((d) => d.packCode === code)) {
        deniedPacks.push({
          packCode: code,
          reason: '当前数字员工或账号角色/套餐无权解锁该系统能力包',
        });
      }
      continue;
    }
    const mounted = mountDynamicToolsIntoRun(pluginCtx, pack.tools);
    mountedPacks.push(pack.packCode);
    mountedTools.push(...mounted);
    if (pack.usageGuide) {
      usageGuides[pack.packCode] = pack.usageGuide;
    }
  }

  return {
    ...parsed,
    mountedPacks,
    mountedSystemTools: mountedTools,
    ...(toolName === 'system_pack_load' ? { mountedTools } : {}),
    ...(Object.keys(usageGuides).length > 0 ? { usageGuides } : {}),
    ...(deniedPacks.length > 0 ? { deniedPacks } : {}),
  };
}

/** 根据 system_pack_load、connector_load 或 skill_load 输出动态挂载关联工具（FR-01 / FR-10 / FR-11 / F-07） */
async function maybeMountToolsFromMetaOutput(
  pluginCtx: RunPluginContext,
  capabilityProvider: CapabilityProviderPort | undefined,
  toolName: string,
  rawOutput: string,
): Promise<string> {
  if (toolName !== 'system_pack_load' && toolName !== 'connector_load' && toolName !== 'skill_load') {
    return rawOutput;
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawOutput) as Record<string, unknown>;
  } catch {
    return rawOutput;
  }
  if (parsed.ok !== true) return rawOutput;

  // 1) 系统能力包挂载位于 !capabilityProvider 判定之前，避免无外部连接器环境误跳过（F-07）
  let working = parsed;
  if (toolName === 'system_pack_load' || toolName === 'skill_load') {
    const withSystemPacks = maybeMountSystemPacksFromMetaOutput(pluginCtx, toolName, working);
    if (withSystemPacks) {
      working = withSystemPacks;
    }
    if (toolName === 'system_pack_load') {
      return JSON.stringify(working);
    }
  }

  if (!capabilityProvider) {
    return JSON.stringify(working);
  }

  const connectorPolicy =
    (pluginCtx.state.get('agentConnectorPolicy') as AgentConnectorPolicy | undefined) ??
    DEFAULT_AGENT_CONNECTOR_POLICY;

  if (toolName === 'connector_load') {
    const ids = Array.isArray(working.connectorIds) ? (working.connectorIds as string[]) : [];
    if (ids.length === 0) return JSON.stringify(working);
    if (connectorPolicy.mode === 'NONE') {
      return JSON.stringify({
        ...working,
        mountedTools: [],
        blockedByPolicyConnectors: ids,
        degradedMessage:
          '当前数字员工岗位权限禁止接入外部系统，已跳过外部工具挂载；请基于已有资料直接产出草稿或建议。',
      });
    }
    const agentConnectorScope = pluginCtx.state.get('agentConnectorScope') as
      | { readonly isOrchestrator: boolean; readonly boundConnectorIds: readonly string[] | null }
      | undefined;
    const resolved = await capabilityProvider.resolveConnectorTools(
      pluginCtx.scope.tenantContext,
      ids,
      pluginCtx.input.selectedConnectorIds,
      connectorPolicy,
      agentConnectorScope,
    );
    const mounted = mountDynamicToolsIntoRun(pluginCtx, resolved.tools);
    const blocked = resolved.blockedByPolicyConnectors ?? [];
    const degradedParts: string[] = [];
    if (blocked.length > 0) {
      degradedParts.push(
        `受岗位权限边界限制，未挂载外部连接器：${blocked.join(', ')}；请先基于已有资料降级产出草稿。`,
      );
    }
    if (resolved.missingConnectors.length > 0) {
      degradedParts.push(`以下连接器不可用或已停用，已跳过挂载：${resolved.missingConnectors.join(', ')}`);
    }
    return JSON.stringify({
      ...working,
      mountedTools: mounted,
      ...(blocked.length > 0 ? { blockedByPolicyConnectors: blocked } : {}),
      ...(resolved.missingConnectors.length > 0 ? { missingConnectors: resolved.missingConnectors } : {}),
      ...(degradedParts.length > 0 ? { degradedMessage: degradedParts.join('；') } : {}),
    });
  }

  // skill_load 2.0：自动联动挂载 Skill 声明的 requiredConnectors / requiredTools（P0-1 强制过 connectorPolicy 三方交集）
  const reqConns = Array.isArray(working.requiredConnectors) ? (working.requiredConnectors as string[]) : [];
  const reqTools = Array.isArray(working.requiredTools) ? (working.requiredTools as string[]) : [];
  if (reqConns.length === 0) return JSON.stringify(working);
  if (connectorPolicy.mode === 'NONE') {
    return JSON.stringify({
      ...working,
      mountedTools: [],
      blockedByPolicyConnectors: reqConns,
      degradedMessage:
        '当前数字员工岗位权限禁止接入外部系统，已跳过外部工具挂载；请基于已有资料直接产出草稿或建议。',
    });
  }
  const agentConnectorScope = pluginCtx.state.get('agentConnectorScope') as
    | { readonly isOrchestrator: boolean; readonly boundConnectorIds: readonly string[] | null }
    | undefined;
  const resolved = await capabilityProvider.resolveToolsForSkill(
    pluginCtx.scope.tenantContext,
    reqConns,
    reqTools,
    pluginCtx.input.selectedConnectorIds,
    connectorPolicy,
    agentConnectorScope,
  );
  const mounted = mountDynamicToolsIntoRun(pluginCtx, resolved.tools);
  const blocked = resolved.blockedByPolicyConnectors ?? [];
  const degradedParts: string[] = [];
  if (blocked.length > 0) {
    degradedParts.push(
      `受岗位权限边界限制，未挂载外部连接器：${blocked.join(', ')}；请先基于已有资料降级产出草稿。`,
    );
  }
  if (resolved.missingConnectors.length > 0) {
    degradedParts.push(`该技能依赖的连接器当前未启用或不可用：${resolved.missingConnectors.join(', ')}`);
  }
  return JSON.stringify({
    ...working,
    mountedTools: mounted,
    ...(blocked.length > 0 ? { blockedByPolicyConnectors: blocked } : {}),
    ...(resolved.missingConnectors.length > 0 ? { missingConnectors: resolved.missingConnectors } : {}),
    ...(degradedParts.length > 0 ? { degradedMessage: degradedParts.join('；') } : {}),
  });
}

/**
 * 执行单步中的工具调用批次（升级支持 10 步治理、动态挂载、985 积分归因与 AUTH_SUSPENDED）
 */
export async function executeToolCallsBatch(deps: ExecuteToolCallsBatchDeps): Promise<{
  readonly circuitBroken: AgentTurnEndReason | null;
  readonly abortTiming: AgentAbortTiming | null;
}> {
  const { pluginCtx, plugins, guard, counters, toolCalls } = deps;
  const { scope, input, sink } = pluginCtx;
  const hitlOverrides = pluginCtx.state.get('hitlActionOverrides') as Readonly<Record<string, HitlLevel>> | undefined;
  const dryRunIntercepts = pluginCtx.state.get('dryRunIntercepts') as DryRunInterceptRecord[] | undefined;

  const recordAbort = () => {
    const res = resolveScopeAbortReason(scope, guard);
    if (res.errorCode) counters.errorCode = res.errorCode;
    if (res.appError) counters.appError = res.appError;
    return { circuitBroken: res.turnEndReason, abortTiming: res.abortTiming };
  };

  const l1Calls: CoreToolCall[] = [];
  const hitlCandidates: CoreToolCall[] = [];
  for (const tc of toolCalls) {
    if (deps.toolPlane.isPotentialHitlTool(tc.toolName, hitlOverrides, pluginCtx.runToolSession)) {
      hitlCandidates.push(tc);
    } else {
      l1Calls.push(tc);
    }
  }
  const orderedCalls = [...l1Calls, ...hitlCandidates];

  /** 构建动态工具元信息（同时覆盖外部连接器 connectorId 与按需系统能力包 systemPackCode，供跨 Worker 恢复重装） */
  const extractDynamicConnectorEvidence = (toolName: string): Record<string, unknown> | undefined => {
    const dynSpec = pluginCtx.runToolSession.get(toolName);
    if (!dynSpec) return undefined;
    if (dynSpec.connectorId) {
      return {
        connectorId: dynSpec.connectorId,
        rawToolName: dynSpec.rawToolName ?? dynSpec.name,
        ...(dynSpec.dynamicGovernance?.authScope === 'USER_PERSONAL' ? { personalOnly: true } : {}),
      };
    }
    if (dynSpec.systemPackCode) {
      return {
        systemPackCode: dynSpec.systemPackCode,
        rawToolName: dynSpec.name,
      };
    }
    return undefined;
  };

  /** 统一挂起落账辅助：严禁写假 tool/result，不调用 closeDeferredCalls（FR-02 / D4） */
  const suspendToolWaitAndCommit = async (suspendInput: {
    readonly stepSeq: number;
    readonly tc: CoreToolCall;
    readonly entryId?: AgentLedgerEntryId;
    readonly waitKind: WaitKind;
    readonly signalKey: string;
    readonly deadlineAt: Date;
    readonly billingHoldId?: string | null;
    readonly recoveryPolicy?: ToolRecoveryPolicy;
    readonly inputHash?: string | null;
    readonly inputJson: Record<string, unknown>;
    readonly evidenceRefsJson?: Record<string, unknown> | null;
    readonly alreadyDispatched: boolean;
    readonly extraEventsStartIdx: number;
  }) => {
    const durableCtx = deps.durableCtx;
    if (!durableCtx || !suspendInput.entryId) return;
    const extraEvents: NewDurableEvent[] = pluginCtx.events.slice(suspendInput.extraEventsStartIdx).map((evt) => ({
      type: evt.type,
      payload: evt.data,
      ...(evt.ignorable ? { ignorable: true } : {}),
      ...(evt.surfaceOp ? { surfaceOp: evt.surfaceOp } : {}),
    }));
    const idemKey = `turn:${durableCtx.turnId}:tool:step:${suspendInput.stepSeq}:${suspendInput.tc.toolCallId}`;
    await durableCtx.durableStore.commitMilestone(scope.tenantContext, {
      sessionId: input.sessionId,
      threadId: durableCtx.threadId,
      turnId: durableCtx.turnId,
      runId: input.runId,
      fencingToken: durableCtx.fencingToken,
      events: extraEvents,
      ledgerMutations: [
        suspendInput.alreadyDispatched
          ? {
              entryId: suspendInput.entryId,
              status: 'WAITING',
              waitKind: suspendInput.waitKind,
              signalKey: suspendInput.signalKey,
              deadlineAt: suspendInput.deadlineAt,
              ...(suspendInput.billingHoldId !== undefined ? { billingHoldId: suspendInput.billingHoldId } : {}),
              ...(suspendInput.evidenceRefsJson !== undefined
                ? { evidenceRefsJson: suspendInput.evidenceRefsJson }
                : {}),
            }
          : {
              entryId: suspendInput.entryId,
              create: {
                stepSeq: suspendInput.stepSeq,
                entryKind: 'TOOL_CALL',
                idempotencyKey: idemKey,
                status: 'WAITING',
                recoveryPolicy: suspendInput.recoveryPolicy ?? null,
                billingHoldId: suspendInput.billingHoldId ?? null,
                toolCallId: suspendInput.tc.toolCallId,
                toolName: suspendInput.tc.toolName,
                waitKind: suspendInput.waitKind,
                signalKey: suspendInput.signalKey,
                deadlineAt: suspendInput.deadlineAt,
                inputHash: suspendInput.inputHash ?? null,
                inputJson: suspendInput.inputJson,
                evidenceRefsJson: suspendInput.evidenceRefsJson ?? null,
              },
            },
      ],
    });
  };

  for (let idx = 0; idx < orderedCalls.length; idx += 1) {
    const tc = orderedCalls[idx]!;
    if (scope.signal.aborted) return recordAbort();

    const loopStop = guard.checkAndRecordToolCall(tc.toolName, tc.args);
    if (loopStop) return { circuitBroken: loopStop, abortTiming: null };

    const durableCtx = deps.durableCtx;
    const effectiveStepSeq = deps.stepSeq ?? guard.summary().stepCount;
    const toolExecutionId: AgentLedgerEntryId | undefined = durableCtx ? IdFactory.agentLedgerEntry() : undefined;
    const toolArgsObj =
      tc.args && typeof tc.args === 'object' && !Array.isArray(tc.args)
        ? (tc.args as Record<string, unknown>)
        : { raw: tc.args };
    const toolInputHash = durableCtx
      ? createHash('sha256').update(JSON.stringify(toolArgsObj)).digest('hex').slice(0, 32)
      : undefined;
    const dynEvidence = extractDynamicConnectorEvidence(tc.toolName);

    const pluginDecision = await plugins.runBeforeTool(pluginCtx, tc);
    if (pluginDecision?.decision === 'SUSPEND_HITL') {
      const suspendStartIdx = pluginCtx.events.length;
      counters.hitlApprovalId = pluginDecision.approvalId;
      if (pluginDecision.a2uiCard) await sink.emitA2ui(pluginDecision.a2uiCard);
      deps.pushEvent(
        'plugin:lingshu/hitl-suspended',
        {
          approvalId: pluginDecision.approvalId,
          toolCallId: tc.toolCallId,
          toolName: tc.toolName,
          ...(pluginDecision.a2uiCard ? { a2uiCard: pluginDecision.a2uiCard } : {}),
        },
        { ignorable: true },
      );
      await suspendToolWaitAndCommit({
        stepSeq: effectiveStepSeq,
        tc,
        entryId: toolExecutionId,
        waitKind: 'HITL_APPROVAL',
        signalKey: SignalKeys.hitl(pluginDecision.approvalId),
        deadlineAt: new Date(Date.now() + WAIT_DEFAULT_DEADLINE_MS.HITL_APPROVAL),
        recoveryPolicy: deps.toolPlane.getRecoveryPolicy(tc.toolName, pluginCtx.runToolSession),
        inputHash: toolInputHash ?? null,
        inputJson: toolArgsObj,
        evidenceRefsJson: dynEvidence ?? null,
        alreadyDispatched: false,
        extraEventsStartIdx: suspendStartIdx,
      });
      await sink.emitStepUpdate({
        step: `tool_${tc.toolName}`,
        status: 'done',
        summary: pluginDecision.summary ?? '等待人工审批确认',
      });
      return { circuitBroken: 'HITL_SUSPENDED', abortTiming: null };
    }

    deps.pushEvent('tool/call', { toolCallId: tc.toolCallId, toolName: tc.toolName });
    await sink.emitStepUpdate({
      step: `tool_${tc.toolName}`,
      status: 'running',
      summary: `正在调用 ${tc.toolName}`,
    });

    const remainingRunCredits = Math.max(0, scope.policy.maxRunCredits - guard.summary().consumedCredits);
    const bound = bindCollaborationCall(pluginCtx, tc, effectiveStepSeq, remainingRunCredits);
    let toolLedgerDispatched = false;

    // 基于当前 Turn 耐久事件流（最后一个 turn/start 之后的 tool/result）统计已执行次数，作为 maxCallsPerTurn 单一事实源
    const turnToolCallCounts = new Map<string, number>();
    let lastTurnStartIdx = -1;
    for (let i = pluginCtx.events.length - 1; i >= 0; i -= 1) {
      if (pluginCtx.events[i]!.type === 'turn/start') {
        lastTurnStartIdx = i;
        break;
      }
    }
    for (let i = Math.max(0, lastTurnStartIdx + 1); i < pluginCtx.events.length; i += 1) {
      const evt = pluginCtx.events[i]!;
      if (evt.type === 'tool/result') {
        const name = typeof evt.data['toolName'] === 'string' ? evt.data['toolName'] : '';
        if (name) {
          turnToolCallCounts.set(name, (turnToolCallCounts.get(name) ?? 0) + 1);
        }
      }
    }

    await input.leaseGuard?.checkpoint('remote');
    const outcome =
      pluginDecision?.decision === 'DENY'
        ? {
            ok: false,
            output: JSON.stringify({
              ok: false,
              errorCode: 'TOOL_DENIED_BY_POLICY',
              message: pluginDecision.reason ?? '该工具调用被插件策略拒绝',
              retryable: false,
            }),
            durationMs: 0,
            spilled: false,
            errorCode: 'TOOL_DENIED_BY_POLICY',
          }
        : await deps.toolPlane.executeTool({
            ctx: scope.tenantContext,
            sessionId: input.sessionId,
            runId: input.runId,
            turnId: durableCtx?.turnId,
            agentCode: pluginCtx.agentCode,
            toolCallId: tc.toolCallId,
            toolName: tc.toolName,
            rawArgs: tc.args,
            runSignal: scope.signal,
            dryRun: input.dryRun,
            isHeadless: input.isHeadless,
            unattendedReadOnlyMode: input.unattendedReadOnlyMode,
            remainingRunCredits,
            dynamicTools: bound.tools,
            hitlActionOverrides: hitlOverrides,
            turnToolCallCounts,
            turnState: pluginCtx.state,
            checkpointRef: {
              archiveVersion: counters.archiveVersion,
              selectedConnectorIds: input.selectedConnectorIds,
              stepIndex: effectiveStepSeq,
              toolCallId: tc.toolCallId,
            },
            executionId: toolExecutionId,
            onBeforeExecute:
              durableCtx && toolExecutionId && !bound.isCollaboration
                ? async (meta) => {
                    const idemKey = `turn:${durableCtx.turnId}:tool:step:${effectiveStepSeq}:${tc.toolCallId}`;
                    await durableCtx.durableStore.commitMilestone(scope.tenantContext, {
                      sessionId: input.sessionId,
                      threadId: durableCtx.threadId,
                      turnId: durableCtx.turnId,
                      runId: input.runId,
                      fencingToken: durableCtx.fencingToken,
                      events: [],
                      ledgerMutations: [
                        {
                          entryId: meta.executionId,
                          create: {
                            stepSeq: effectiveStepSeq,
                            entryKind: 'TOOL_CALL',
                            idempotencyKey: idemKey,
                            status: 'DISPATCHED',
                            recoveryPolicy: meta.recoveryPolicy,
                            billingHoldId: meta.billingHoldId,
                            toolCallId: tc.toolCallId,
                            toolName: tc.toolName,
                            inputHash: toolInputHash ?? null,
                            inputJson: toolArgsObj,
                            evidenceRefsJson: dynEvidence ?? null,
                          },
                        },
                      ],
                    });
                    toolLedgerDispatched = true;
                  }
                : undefined,
            onDryRunIntercept: dryRunIntercepts ? (rec) => dryRunIntercepts.push(rec) : undefined,
          });

    if (scope.signal.aborted) return recordAbort();
    await plugins.runAfterTool(pluginCtx, tc, outcome);

    // P1-2：官方付费工具实扣积分归因计入本轮 consumedCredits 与 maxRunCredits 预算
    if (outcome.chargedPoints && outcome.chargedPoints > 0) {
      guard.recordStepCredits(outcome.chargedPoints, false);
    }

    // 同步派发已在事务中写入逐项 WAITING 账本；恢复时整批只生成一条工具响应。
    if (bound.waiting()) {
      await sink.emitStepUpdate({ step: 'tool_delegate_to_agent', status: 'done', summary: '等待协同任务完成' });
      return { circuitBroken: 'ASYNC_DISPATCHED', abortTiming: null };
    }

    if (outcome.suspendedAuth) {
      const suspendStartIdx = pluginCtx.events.length;
      counters.authRequestId = outcome.suspendedAuth.authRequestId;
      await sink.emitA2ui(outcome.suspendedAuth.a2uiCard);
      deps.pushEvent(
        'plugin:lingshu/auth-suspended',
        {
          authRequestId: outcome.suspendedAuth.authRequestId,
          toolCallId: tc.toolCallId,
          toolName: tc.toolName,
          a2uiCard: outcome.suspendedAuth.a2uiCard,
        },
        { ignorable: true },
      );
      await suspendToolWaitAndCommit({
        stepSeq: effectiveStepSeq,
        tc,
        entryId: toolExecutionId,
        waitKind: 'OAUTH_AUTH',
        signalKey: SignalKeys.auth(outcome.suspendedAuth.authRequestId),
        deadlineAt: new Date(Date.now() + WAIT_DEFAULT_DEADLINE_MS.OAUTH_AUTH),
        recoveryPolicy: deps.toolPlane.getRecoveryPolicy(tc.toolName, pluginCtx.runToolSession),
        inputHash: toolInputHash ?? null,
        inputJson: toolArgsObj,
        evidenceRefsJson: dynEvidence ?? null,
        alreadyDispatched: toolLedgerDispatched,
        extraEventsStartIdx: suspendStartIdx,
      });
      await sink.emitStepUpdate({ step: `tool_${tc.toolName}`, status: 'done', summary: '等待连接器授权确认' });
      return { circuitBroken: 'AUTH_SUSPENDED', abortTiming: null };
    }

    if (outcome.suspendedHitl) {
      const suspendStartIdx = pluginCtx.events.length;
      counters.hitlApprovalId = outcome.suspendedHitl.approvalId;
      if (outcome.suspendedHitl.a2uiCard) await sink.emitA2ui(outcome.suspendedHitl.a2uiCard);
      deps.pushEvent(
        'plugin:lingshu/hitl-suspended',
        {
          approvalId: outcome.suspendedHitl.approvalId,
          toolCallId: tc.toolCallId,
          toolName: tc.toolName,
          ...(outcome.suspendedHitl.a2uiCard ? { a2uiCard: outcome.suspendedHitl.a2uiCard } : {}),
        },
        { ignorable: true },
      );
      const hitlDeadlineAt = new Date(Date.now() + WAIT_DEFAULT_DEADLINE_MS.HITL_APPROVAL);
      await suspendToolWaitAndCommit({
        stepSeq: effectiveStepSeq,
        tc,
        entryId: toolExecutionId,
        waitKind: 'HITL_APPROVAL',
        signalKey: SignalKeys.hitl(outcome.suspendedHitl.approvalId),
        deadlineAt: hitlDeadlineAt,
        recoveryPolicy: deps.toolPlane.getRecoveryPolicy(tc.toolName, pluginCtx.runToolSession),
        inputHash: toolInputHash ?? null,
        inputJson: toolArgsObj,
        evidenceRefsJson: dynEvidence ?? null,
        alreadyDispatched: toolLedgerDispatched,
        extraEventsStartIdx: suspendStartIdx,
      });
      if (durableCtx?.parentThreadId && durableCtx.delegationPort) {
        await durableCtx.delegationPort.extendParentDelegationDeadline(scope.tenantContext, {
          childThreadId: durableCtx.threadId,
          newDeadlineAt: hitlDeadlineAt,
        });
      }
      await sink.emitStepUpdate({ step: `tool_${tc.toolName}`, status: 'done', summary: '等待人工审批确认' });
      return { circuitBroken: 'HITL_SUSPENDED', abortTiming: null };
    }

    if (outcome.asyncDispatched && toolExecutionId) {
      const suspendStartIdx = pluginCtx.events.length;
      if (outcome.asyncDispatched.a2uiCard) {
        await sink.emitA2ui(outcome.asyncDispatched.a2uiCard);
        deps.pushEvent('a2ui/surface', { message: outcome.asyncDispatched.a2uiCard }, { ignorable: true });
      }
      if (outcome.asyncDispatched.cardStateUpdate) {
        await sink.emitCardState?.(outcome.asyncDispatched.cardStateUpdate);
        deps.pushEvent(
          'card/state_updated',
          outcome.asyncDispatched.cardStateUpdate as unknown as Record<string, unknown>,
          { ignorable: true },
        );
      }
      const timeoutMs =
        outcome.asyncDispatched.timeoutMs ??
        deps.toolPlane.getDefaultTimeoutMs(tc.toolName, pluginCtx.runToolSession) ??
        WAIT_DEFAULT_DEADLINE_MS.ASYNC_TOOL_HANDS;
      const mergedEvidence: Record<string, unknown> = {
        ...(dynEvidence ?? {}),
        ...(outcome.asyncDispatched.evidenceRefs ?? {}),
        ...(outcome.asyncDispatched.externalJobId ? { externalJobId: outcome.asyncDispatched.externalJobId } : {}),
      };
      await suspendToolWaitAndCommit({
        stepSeq: effectiveStepSeq,
        tc,
        entryId: toolExecutionId,
        waitKind: 'ASYNC_TOOL_HANDS',
        signalKey: SignalKeys.exec(toolExecutionId),
        deadlineAt: new Date(Date.now() + timeoutMs),
        billingHoldId: outcome.asyncDispatched.billingHoldId,
        recoveryPolicy: deps.toolPlane.getRecoveryPolicy(tc.toolName, pluginCtx.runToolSession),
        inputHash: toolInputHash ?? null,
        inputJson: toolArgsObj,
        evidenceRefsJson: Object.keys(mergedEvidence).length > 0 ? mergedEvidence : null,
        alreadyDispatched: toolLedgerDispatched,
        extraEventsStartIdx: suspendStartIdx,
      });
      await sink.emitStepUpdate({ step: `tool_${tc.toolName}`, status: 'done', summary: '已派发异步执行，等待回执' });
      return { circuitBroken: 'ASYNC_DISPATCHED', abortTiming: null };
    }

    if (outcome.timerScheduled && toolExecutionId) {
      const suspendStartIdx = pluginCtx.events.length;
      await suspendToolWaitAndCommit({
        stepSeq: effectiveStepSeq,
        tc,
        entryId: toolExecutionId,
        waitKind: 'TIMER',
        signalKey: SignalKeys.timer(toolExecutionId),
        deadlineAt: new Date(outcome.timerScheduled.scheduledWakeAtIso),
        recoveryPolicy: deps.toolPlane.getRecoveryPolicy(tc.toolName, pluginCtx.runToolSession),
        inputHash: toolInputHash ?? null,
        inputJson: toolArgsObj,
        evidenceRefsJson: dynEvidence ?? null,
        alreadyDispatched: toolLedgerDispatched,
        extraEventsStartIdx: suspendStartIdx,
      });
      await sink.emitStepUpdate({
        step: `tool_${tc.toolName}`,
        status: 'done',
        summary: outcome.timerScheduled.summary ?? '已设置定时唤醒',
      });
      return { circuitBroken: 'TIMER_SCHEDULED', abortTiming: null };
    }

    if (outcome.quotaBlocked?.a2uiCard) {
      await sink.emitA2ui(outcome.quotaBlocked.a2uiCard);
    }

    const finalOutput = outcome.ok
      ? await maybeMountToolsFromMetaOutput(pluginCtx, deps.capabilityProvider, tc.toolName, outcome.output)
      : outcome.output;

    // 工具成功产出受信任 A2UI 业务卡时：实时推送 + 写入 a2ui/surface 持久化事件（确保刷新回放不丢卡，F-06）
    const a2uiDurableEvents: NewDurableEvent[] = [];
    if (outcome.ok && outcome.emittedA2uiCards?.length) {
      for (const card of outcome.emittedA2uiCards) {
        await sink.emitA2ui(card);
        deps.pushEvent('a2ui/surface', { message: card }, { ignorable: true });
        a2uiDurableEvents.push({ type: 'a2ui/surface', payload: { message: card }, ignorable: true });
      }
    }

    counters.toolCallCount += 1;
    counters.toolTotalMs += outcome.durationMs;
    if (outcome.ok) counters.toolSuccessCount += 1;
    else counters.toolErrorCount += 1;

    const toolResultPayload: Record<string, unknown> = {
      toolCallId: tc.toolCallId,
      toolName: tc.toolName,
      ok: outcome.ok,
      output: finalOutput,
      ...(outcome.spillFileId ? { spillFileId: outcome.spillFileId } : {}),
    };
    deps.pushEvent('tool/result', toolResultPayload, { surfaceOp: 'append' });

    if (durableCtx && toolExecutionId) {
      const pinnedEvidences = outcome.ok ? extractPinnedEvidences(tc.toolName, finalOutput) : [];
      const mergedEvidenceRefs: Record<string, unknown> | null =
        pinnedEvidences.length > 0 || dynEvidence
          ? { ...(dynEvidence ?? {}), ...(pinnedEvidences.length > 0 ? { pinnedEvidences } : {}) }
          : null;
      await durableCtx.durableStore.commitMilestone(scope.tenantContext, {
        sessionId: input.sessionId,
        threadId: durableCtx.threadId,
        turnId: durableCtx.turnId,
        runId: input.runId,
        fencingToken: durableCtx.fencingToken,
        events: [
          { type: 'tool/result', payload: toolResultPayload, surfaceOp: 'append' },
          ...a2uiDurableEvents,
        ],
        ledgerMutations: toolLedgerDispatched
          ? [
              {
                entryId: toolExecutionId,
                status: outcome.ok ? 'COMPLETED' : 'FAILED',
                resultJson: {
                  ok: outcome.ok,
                  output: finalOutput,
                  ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
                  ...(outcome.spillFileId ? { spillFileId: outcome.spillFileId } : {}),
                },
                ...(mergedEvidenceRefs ? { evidenceRefsJson: mergedEvidenceRefs } : {}),
                bindAppliedToEventIndex: 0,
              },
            ]
          : [
              {
                entryId: toolExecutionId,
                create: {
                  stepSeq: effectiveStepSeq,
                  entryKind: 'TOOL_CALL',
                  idempotencyKey: `turn:${durableCtx.turnId}:tool:step:${effectiveStepSeq}:${tc.toolCallId}`,
                  status: 'COMPLETED',
                  recoveryPolicy: deps.toolPlane.getRecoveryPolicy(tc.toolName, pluginCtx.runToolSession),
                  toolCallId: tc.toolCallId,
                  toolName: tc.toolName,
                  inputHash: toolInputHash ?? null,
                  inputJson: toolArgsObj,
                  evidenceRefsJson: mergedEvidenceRefs,
                },
                status: outcome.ok ? 'COMPLETED' : 'FAILED',
                resultJson: {
                  ok: outcome.ok,
                  output: finalOutput,
                  ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
                },
                ...(mergedEvidenceRefs ? { evidenceRefsJson: mergedEvidenceRefs } : {}),
                bindAppliedToEventIndex: 0,
              },
            ],
      });
    }
    pluginCtx.loopMessages.push({
      role: 'tool',
      toolCallId: tc.toolCallId,
      toolName: tc.toolName,
      content: finalOutput,
    });
    await sink.emitStepUpdate({ step: `tool_${tc.toolName}`, status: 'done' });

    const failStop = guard.recordToolOutcome(outcome.ok);
    if (failStop) return { circuitBroken: failStop, abortTiming: null };
  }

  return { circuitBroken: null, abortTiming: null };
}
