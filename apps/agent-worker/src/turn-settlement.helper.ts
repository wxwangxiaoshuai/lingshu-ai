import {
  agentHandoffRepository,
  agentThreadRepository,
  type TenantTx,
} from '@lingshu/db';
import type {
  AgentRunId,
  AgentThreadId,
  AgentTurnId,
  AgentTurnStatus,
  ProactiveRoutineId,
  ProactiveRoutineRunId,
  SessionId,
  TenantContext,
  TenantId,
  UserId,
} from '@lingshu/shared';
import {
  deliverChildOutcomeInTx,
  drainAsyncInboxOnParentTurnFinishInTx,
} from '@lingshu/agent-runtime';
import type { TurnSettlementHook, TurnSettlementNotification } from './settlement-hooks.js';

export interface ProactiveRoutineFinalizerPort {
  finalizeCustomRoutineTurnInTx(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly routineId: ProactiveRoutineId;
      readonly runId: ProactiveRoutineRunId;
      readonly triggerMode: 'SCHEDULED' | 'MANUAL_TEST';
      readonly recipientUserIds: readonly UserId[];
      readonly agentRunId: AgentRunId;
      readonly succeeded: boolean;
      readonly finalText: string;
      readonly consumedCredits: number;
      readonly errorMessage: string | null;
    },
  ): Promise<void>;
}

/**
 * 统一 Turn 终态副作用收口（DR-02 / D8）：
 * 由主成功路径与异常 catch 路径共同调用，确保 async_inbox 唤醒、子任务回报、
 * Handoff 终态回写与主动托管任务收敛 100% 一致，杜绝分叉遗漏。
 */
export async function settleTerminalTurnSideEffectsInTx(
  tx: TenantTx,
  input: {
    readonly ctx: TenantContext;
    readonly tenantId: TenantId;
    readonly sessionId: SessionId;
    readonly threadId: AgentThreadId;
    readonly turnId: AgentTurnId;
    readonly runId: AgentRunId;
    readonly targetTurnStatus: Extract<AgentTurnStatus, 'COMPLETED' | 'FAILED' | 'CANCELLED'>;
    readonly finalText: string;
    readonly consumedCredits: number;
    readonly errorCode: string | null;
    readonly executionOptions: Record<string, unknown>;
    readonly settlementHooks?: readonly TurnSettlementHook[];
    readonly proactiveRoutineExecutor?: ProactiveRoutineFinalizerPort;
  },
): Promise<{
  readonly wakeTurnIds: AgentTurnId[];
  readonly extraNotifications: TurnSettlementNotification[];
}> {
  const {
    ctx,
    tenantId,
    sessionId,
    threadId,
    turnId,
    runId,
    targetTurnStatus,
    finalText,
    consumedCredits,
    errorCode,
    executionOptions,
    settlementHooks,
    proactiveRoutineExecutor,
  } = input;

  const wakeTurnIds: AgentTurnId[] = [];
  const extraNotifications: TurnSettlementNotification[] = [];

  // 1. 父 Turn 终态同事务原子消费 async_inbox（彻底消除 Lost Wakeup，DR-02）
  const drained = await drainAsyncInboxOnParentTurnFinishInTx(tx, ctx, sessionId, threadId, turnId);
  if (drained.wakeTurnId) wakeTurnIds.push(drained.wakeTurnId);

  // 2. 若本 Thread 为子员工 Thread，同事务回报父 Thread
  const threadRow = await agentThreadRepository.findById(tx, tenantId, threadId);
  if (threadRow?.parentThreadId) {
    const childRes = await deliverChildOutcomeInTx(tx, ctx, {
      childThreadId: threadId,
      childTurnId: turnId,
      status: targetTurnStatus,
      summary: finalText || (errorCode ? `任务异常：${errorCode}` : '子任务已结束'),
    });
    if (childRes.wakeTurnId) wakeTurnIds.push(childRes.wakeTurnId);
  }

  // 3. 统一终态钩子（D8：解耦主动托管与跨员工交接回写）
  if (settlementHooks && settlementHooks.length > 0) {
    const settlementCtx = {
      tenantId,
      sessionId,
      threadId,
      turnId,
      runId,
      targetTurnStatus,
      finalText,
      consumedCredits,
      errorCode,
      executionOptions,
    };
    for (const hook of settlementHooks) {
      const hookNotifs = await hook.onTurnSettledInTx(tx, settlementCtx);
      if (hookNotifs && hookNotifs.length > 0) {
        extraNotifications.push(...hookNotifs);
      }
    }
    return { wakeTurnIds, extraNotifications };
  }

  // 向后兼容未注入 settlementHooks 的单测调用方
  const handoffRow = await agentHandoffRepository.findByTargetSessionId(tx, tenantId, sessionId);
  if (handoffRow && (handoffRow.status === 'DISPATCHED' || handoffRow.status === 'ACCEPTED')) {
    await agentHandoffRepository.transitionStatus(tx, tenantId, {
      handoffId: handoffRow.id as never,
      status: targetTurnStatus === 'COMPLETED' ? 'COMPLETED' : 'FAILED',
      outcomeJson: {
        summary: (finalText || '').slice(0, 800),
        errorCode: errorCode ?? undefined,
        completedAt: new Date().toISOString(),
      },
      completedAt: new Date(),
    });
  }

  const proactiveMeta = executionOptions['proactiveRoutineRun'] as
    | {
        readonly routineId: ProactiveRoutineId;
        readonly runId: ProactiveRoutineRunId;
        readonly triggerMode: 'SCHEDULED' | 'MANUAL_TEST';
        readonly recipientUserIds: readonly UserId[];
      }
    | undefined;
  if (proactiveMeta && proactiveRoutineExecutor) {
    await proactiveRoutineExecutor.finalizeCustomRoutineTurnInTx(tx, tenantId, {
      routineId: proactiveMeta.routineId,
      runId: proactiveMeta.runId,
      triggerMode: proactiveMeta.triggerMode,
      recipientUserIds: proactiveMeta.recipientUserIds,
      agentRunId: runId,
      succeeded: targetTurnStatus === 'COMPLETED',
      finalText,
      consumedCredits,
      errorMessage: errorCode,
    });
  }

  return { wakeTurnIds, extraNotifications };
}
