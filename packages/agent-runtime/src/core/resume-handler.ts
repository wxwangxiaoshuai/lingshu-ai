import type { FileId, TenantContext, UserId } from '@lingshu/shared';
import type { HitlResumeContext, TempHireGatePort } from './hitl-types.js';
import type { CoreToolPlane } from './tool-plane.js';
import type { ExecuteAgentRunInput, LingshuSessionEvent, StreamSinkPort } from './types.js';

export type PushSessionEventFn = (
  type: LingshuSessionEvent['type'],
  data: Record<string, unknown>,
  extra?: { readonly ignorable?: true; readonly surfaceOp?: LingshuSessionEvent['surfaceOp'] },
) => void;

/**
 * 审批裁决后无状态 Resume 独立准备分支（DR-14）：
 * - 严禁写入空 user/message（避免第 5 层残留空 user 消息报 LLM 400）；
 * - 批准/改稿批准：以审批人角色背书调用 executeApprovedTool（双审计），写 hitl-resumed 并返回 effectiveUserText；
 * - 拒绝（含修改意见）：写 hitl-resumed 并将驳回意见作为 effectiveUserText 交给模型重试；
 * - agent.temp_hire 批准：写入 hitl-resumed 与原始提问 user/message，以原始提问唤醒首轮推理。
 */
export async function prepareResumeTurn(deps: {
  readonly input: ExecuteAgentRunInput;
  readonly toolPlane: CoreToolPlane;
  readonly signal: AbortSignal;
  readonly pushEvent: PushSessionEventFn;
}): Promise<{ readonly effectiveUserText: string; readonly effectiveFileIds: readonly FileId[] }> {
  const rc: HitlResumeContext = deps.input.resumeContext!;

  if (rc.actionType === 'agent.temp_hire' && rc.decision === 'APPROVED') {
    deps.pushEvent('plugin:lingshu/hitl-resumed', {
      approvalId: rc.approvalId,
      actionType: rc.actionType,
      decision: rc.decision,
      requestedBy: rc.requestedBy,
      decidedBy: rc.decidedBy,
      decidedByRole: rc.decidedByRole,
    });
    const promptText = rc.originalUserText?.trim() || '请继续执行刚才的任务';
    const fileIds = rc.originalFileIds ?? [];
    deps.pushEvent(
      'user/message',
      { text: promptText, ...(fileIds.length > 0 ? { fileIds } : {}) },
      { surfaceOp: 'append' },
    );
    return { effectiveUserText: promptText, effectiveFileIds: fileIds };
  }

  if (rc.decision === 'APPROVED' || rc.decision === 'APPROVED_WITH_EDITS') {
    const endorsedCtx: TenantContext = {
      ...deps.input.ctx,
      userId: rc.decidedBy as UserId,
      role: rc.decidedByRole,
    };
    const execOutcome = await deps.toolPlane.executeApprovedTool({
      ctx: endorsedCtx,
      requestedBy: rc.requestedBy,
      toolName: rc.toolName ?? '',
      args: rc.effectiveArgs ?? {},
      signal: deps.signal,
    });
    const resumeSummary = `[系统续跑回执] 审批单 ${rc.approvalId}（${rc.decision}）已由 ${rc.decidedByRole} 批准并执行工具 ${rc.toolName ?? 'unknown'}，执行结果：${execOutcome.output}。请基于该结果向用户汇报或继续后续步骤。`;
    deps.pushEvent('plugin:lingshu/hitl-resumed', {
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
  deps.pushEvent('plugin:lingshu/hitl-resumed', {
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
  if (!deps.tempHireGate || deps.input.dryRun || deps.input.resumeContext) {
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
