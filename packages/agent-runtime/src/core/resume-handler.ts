import type { AgentTurnEndReason, FileId, HitlLevel, TenantContext, UserId } from '@lingshu/shared';
import type { CapabilityProviderPort } from '../ports/extension-ports.js';
import type { HarnessGuardTracker } from './guard.js';
import type { AuthResumeContext, HitlResumeContext, TempHireGatePort } from './hitl-types.js';
import type { RunPluginContext } from './plugin.js';
import type { CoreToolPlane } from './tool-plane.js';
import type { ExecuteAgentRunInput, LingshuSessionEvent, StreamSinkPort, ToolExecutionOutcome } from './types.js';

export type PushSessionEventFn = (
  type: LingshuSessionEvent['type'],
  data: Record<string, unknown>,
  extra?: { readonly ignorable?: true; readonly surfaceOp?: LingshuSessionEvent['surfaceOp'] },
) => void;

export interface ResumeEarlySuspend {
  readonly turnEndReason: Extract<AgentTurnEndReason, 'HITL_SUSPENDED' | 'AUTH_SUSPENDED' | 'BUDGET_EXCEEDED'>;
  readonly hitlApprovalId?: string;
  readonly authRequestId?: string;
}

export interface PrepareResumeTurnResult {
  readonly effectiveUserText: string;
  readonly effectiveFileIds: readonly FileId[];
  readonly earlySuspend?: ResumeEarlySuspend;
}

async function handleReplaySecondarySuspend(deps: {
  readonly outcome: ToolExecutionOutcome;
  readonly toolName: string;
  readonly sink: StreamSinkPort;
  readonly pushEvent: PushSessionEventFn;
}): Promise<ResumeEarlySuspend | null> {
  if (deps.outcome.suspendedAuth) {
    await deps.sink.emitA2ui(deps.outcome.suspendedAuth.a2uiCard);
    deps.pushEvent(
      'plugin:lingshu/auth-suspended',
      {
        authRequestId: deps.outcome.suspendedAuth.authRequestId,
        toolName: deps.toolName,
        a2uiCard: deps.outcome.suspendedAuth.a2uiCard,
      },
      { ignorable: true },
    );
    return { turnEndReason: 'AUTH_SUSPENDED', authRequestId: deps.outcome.suspendedAuth.authRequestId };
  }
  if (deps.outcome.suspendedHitl) {
    if (deps.outcome.suspendedHitl.a2uiCard) await deps.sink.emitA2ui(deps.outcome.suspendedHitl.a2uiCard);
    deps.pushEvent(
      'plugin:lingshu/hitl-suspended',
      {
        approvalId: deps.outcome.suspendedHitl.approvalId,
        toolName: deps.toolName,
        ...(deps.outcome.suspendedHitl.a2uiCard ? { a2uiCard: deps.outcome.suspendedHitl.a2uiCard } : {}),
      },
      { ignorable: true },
    );
    return { turnEndReason: 'HITL_SUSPENDED', hitlApprovalId: deps.outcome.suspendedHitl.approvalId };
  }
  if (deps.outcome.quotaBlocked) {
    if (deps.outcome.quotaBlocked.a2uiCard) await deps.sink.emitA2ui(deps.outcome.quotaBlocked.a2uiCard);
    return { turnEndReason: 'BUDGET_EXCEEDED' };
  }
  return null;
}

/**
 * 审批裁决 / OAuth 授权完成后无状态 Resume 统一准备分支（D3 / P0-3）：
 * - Resume 启动前若携带 connectorId + rawToolName，先调用 capabilityProvider.resolveSingleTool 预加载动态工具至 runToolSession；
 * - HITL 批准走升级后的 executeApprovedTool（复用 985 计费/401/Spill 尾链）；
 * - Auth Resume 走完整 executeTool（重新评估 HITL、计费与执行）；
 * - 若重放期间触发二次挂起（HITL/Auth/Quota），立即返回 earlySuspend 早退收敛。
 */
export async function prepareResumeTurn(deps: {
  readonly pluginCtx: RunPluginContext;
  readonly input: ExecuteAgentRunInput;
  readonly toolPlane: CoreToolPlane;
  readonly capabilityProvider?: CapabilityProviderPort;
  readonly guard: HarnessGuardTracker;
  readonly signal: AbortSignal;
  readonly pushEvent: PushSessionEventFn;
}): Promise<PrepareResumeTurnResult> {
  const { pluginCtx, input, guard, pushEvent } = deps;
  const remainingRunCredits = Math.max(0, pluginCtx.scope.policy.maxRunCredits - guard.summary().consumedCredits);

  // 分支 A：OAuth 2.1 / API Key 授权完成后的 Auth Resume
  if (input.authResumeContext) {
    const arc: AuthResumeContext = input.authResumeContext;
    if (arc.connectorId && arc.rawToolName && deps.capabilityProvider &&
      (input.selectedConnectorIds?.includes(arc.connectorId) ?? true)) {
      const dynamicSpec = await deps.capabilityProvider.resolveSingleTool(
        input.ctx,
        arc.connectorId,
        arc.rawToolName,
      );
      if (dynamicSpec) pluginCtx.runToolSession.set(dynamicSpec.name, dynamicSpec);
    }

    const hitlOverrides = pluginCtx.state.get('hitlActionOverrides') as Readonly<Record<string, HitlLevel>> | undefined;
    const execOutcome = await deps.toolPlane.executeTool({
      ctx: input.ctx,
      sessionId: input.sessionId,
      runId: input.runId,
      agentCode: pluginCtx.agentCode,
      toolCallId: arc.toolCallId,
      toolName: arc.toolName,
      rawArgs: arc.toolArgs,
      runSignal: deps.signal,
      isHeadless: input.isHeadless,
      remainingRunCredits,
      dynamicTools: pluginCtx.runToolSession,
      hitlActionOverrides: hitlOverrides,
      checkpointRef: arc.checkpointRef ?? undefined,
    });

    if (execOutcome.chargedPoints && execOutcome.chargedPoints > 0) {
      guard.recordStepCredits(execOutcome.chargedPoints, false);
    }
    const earlySuspend = await handleReplaySecondarySuspend({
      outcome: execOutcome,
      toolName: arc.toolName,
      sink: pluginCtx.sink,
      pushEvent,
    });
    if (earlySuspend) {
      return { effectiveUserText: '', effectiveFileIds: [], earlySuspend };
    }

    const resumeSummary = `[系统授权续跑回执] 连接器授权请求 ${arc.authRequestId} 已完成并重放工具 ${arc.toolName}，执行结果：${execOutcome.output}。请基于该结果向用户汇报或继续后续步骤。`;
    pushEvent('plugin:lingshu/auth-resumed', {
      authRequestId: arc.authRequestId,
      connectorId: arc.connectorId,
      toolName: arc.toolName,
      ok: execOutcome.ok,
      output: execOutcome.output,
      summaryText: resumeSummary,
    });
    return { effectiveUserText: resumeSummary, effectiveFileIds: [] };
  }

  // 分支 B：HITL 人工审批裁决后的 Resume
  const rc: HitlResumeContext = input.resumeContext!;

  if (rc.actionType === 'agent.temp_hire' && rc.decision === 'APPROVED') {
    pushEvent('plugin:lingshu/hitl-resumed', {
      approvalId: rc.approvalId,
      actionType: rc.actionType,
      decision: rc.decision,
      requestedBy: rc.requestedBy,
      decidedBy: rc.decidedBy,
      decidedByRole: rc.decidedByRole,
    });
    const promptText = rc.originalUserText?.trim() || '请继续执行刚才的任务';
    const fileIds = rc.originalFileIds ?? [];
    pushEvent(
      'user/message',
      { text: promptText, ...(fileIds.length > 0 ? { fileIds } : {}) },
      { surfaceOp: 'append' },
    );
    return { effectiveUserText: promptText, effectiveFileIds: fileIds };
  }

  if (rc.decision === 'APPROVED' || rc.decision === 'APPROVED_WITH_EDITS') {
    const endorsedCtx: TenantContext = {
      ...input.ctx,
      userId: rc.decidedBy as UserId,
      role: rc.decidedByRole,
    };
    if (rc.connectorId && rc.rawToolName && deps.capabilityProvider &&
      (input.selectedConnectorIds?.includes(rc.connectorId) ?? true)) {
      const dynamicSpec = await deps.capabilityProvider.resolveSingleTool(
        endorsedCtx,
        rc.connectorId,
        rc.rawToolName,
      );
      if (dynamicSpec) pluginCtx.runToolSession.set(dynamicSpec.name, dynamicSpec);
    }

    const execOutcome = await deps.toolPlane.executeApprovedTool({
      ctx: endorsedCtx,
      requestedBy: rc.requestedBy,
      toolName: rc.toolName ?? '',
      args: rc.effectiveArgs ?? {},
      signal: deps.signal,
      sessionId: input.sessionId,
      runId: input.runId,
      agentCode: pluginCtx.agentCode,
      toolCallId: rc.toolCallId,
      remainingRunCredits,
      isHeadless: input.isHeadless,
      dynamicTools: pluginCtx.runToolSession,
    });
    if (execOutcome.chargedPoints && execOutcome.chargedPoints > 0) {
      guard.recordStepCredits(execOutcome.chargedPoints, false);
    }
    const earlySuspend = await handleReplaySecondarySuspend({
      outcome: execOutcome,
      toolName: rc.toolName ?? '',
      sink: pluginCtx.sink,
      pushEvent,
    });
    if (earlySuspend) {
      return { effectiveUserText: '', effectiveFileIds: [], earlySuspend };
    }

    const resumeSummary = `[系统续跑回执] 审批单 ${rc.approvalId}（${rc.decision}）已由 ${rc.decidedByRole} 批准并执行工具 ${rc.toolName ?? 'unknown'}，执行结果：${execOutcome.output}。请基于该结果向用户汇报或继续后续步骤。`;
    pushEvent('plugin:lingshu/hitl-resumed', {
      approvalId: rc.approvalId,
      actionType: rc.actionType,
      decision: rc.decision,
      toolName: rc.toolName,
      requestedBy: rc.requestedBy,
      decidedBy: rc.decidedBy,
      decidedByRole: rc.decidedByRole,
      ok: execOutcome.ok,
      output: execOutcome.output,
      summaryText: resumeSummary,
    });
    return { effectiveUserText: resumeSummary, effectiveFileIds: [] };
  }

  const rejectSummary = `[系统审批驳回反馈] 审批单 ${rc.approvalId} 被审批人拒绝，修改意见：「${rc.rejectionReason?.trim() ?? ''}」。请严格按该意见调整方案并重新生成。`;
  pushEvent('plugin:lingshu/hitl-resumed', {
    approvalId: rc.approvalId,
    actionType: rc.actionType,
    decision: 'REJECTED',
    requestedBy: rc.requestedBy,
    decidedBy: rc.decidedBy,
    decidedByRole: rc.decidedByRole,
    rejectionReason: rc.rejectionReason,
    summaryText: rejectSummary,
  });
  return { effectiveUserText: rejectSummary, effectiveFileIds: [] };
}

/**
 * LITE 套餐单会话临时雇佣入口门禁（D3 / BR-05）：
 * 若当前会话尚未放行目标高阶员工，则下发 temp_hire_confirm A2UI 卡并挂起等待确认扣费。
 */
export async function evaluateTempHireEntryGate(deps: {
  readonly tempHireGate?: TempHireGatePort;
  readonly input: ExecuteAgentRunInput;
  readonly agentCode: string;
  readonly sink: StreamSinkPort;
  readonly pushEvent: PushSessionEventFn;
}): Promise<{ readonly suspendedApprovalId: string } | null> {
  if (!deps.tempHireGate || deps.input.dryRun || deps.input.resumeContext || deps.input.authResumeContext) {
    return null;
  }
  const decision = await deps.tempHireGate.evaluateBeforeRun({
    ctx: deps.input.ctx,
    sessionId: deps.input.sessionId,
    runId: deps.input.runId,
    agentCode: deps.agentCode,
    userText: deps.input.userText,
    fileIds: deps.input.fileIds,
  });
  if (decision.decision !== 'SUSPEND_HITL') {
    return null;
  }

  await deps.sink.emitA2ui(decision.a2uiCard);
  deps.pushEvent(
    'plugin:lingshu/hitl-suspended',
    {
      approvalId: decision.approvalId,
      actionType: 'agent.temp_hire',
      toolName: 'agent.temp_hire',
      a2uiCard: decision.a2uiCard,
    },
    { ignorable: true },
  );
  await deps.sink.emitStepUpdate({
    step: 'temp_hire_confirm',
    status: 'done',
    summary: decision.summary,
  });
  return { suspendedApprovalId: decision.approvalId };
}

/** 构造临时雇佣挂起终态结果（供 engine.ts 精简收敛） */
export function buildTempHireSuspendResult(
  input: ExecuteAgentRunInput,
  approvalId: string,
): {
  readonly runId: ExecuteAgentRunInput['runId'];
  readonly sessionId: ExecuteAgentRunInput['sessionId'];
  readonly status: 'COMPLETED';
  readonly turnEndReason: 'HITL_SUSPENDED';
  readonly abortTiming: null;
  readonly finalText: '';
  readonly consumedCredits: 0;
  readonly stepCount: 0;
  readonly stablePrefixHash: '';
  readonly errorCode: null;
  readonly hitlApprovalId: string;
} {
  return {
    runId: input.runId,
    sessionId: input.sessionId,
    status: 'COMPLETED',
    turnEndReason: 'HITL_SUSPENDED',
    abortTiming: null,
    finalText: '',
    consumedCredits: 0,
    stepCount: 0,
    stablePrefixHash: '',
    errorCode: null,
    hitlApprovalId: approvalId,
  };
}
