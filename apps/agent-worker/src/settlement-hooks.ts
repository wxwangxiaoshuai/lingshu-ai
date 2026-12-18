import {
  agentHandoffRepository,
  type AgentHandoffRow,
  type TenantTx,
} from '@lingshu/db';
import type { ProactiveRoutineExecutor } from '@lingshu/core-domains/agent-ops';
import type {
  AgentRunId,
  AgentThreadId,
  AgentTurnId,
  HandoffId,
  ProactiveRoutineId,
  ProactiveRoutineRunId,
  SessionId,
  TenantId,
  UserId,
} from '@lingshu/shared';

export interface TurnSettlementNotification {
  readonly sessionId: SessionId;
  readonly seq: number;
}

export interface TurnSettlementContext {
  readonly tenantId: TenantId;
  readonly sessionId: SessionId;
  readonly threadId: AgentThreadId;
  readonly turnId: AgentTurnId;
  readonly runId: AgentRunId;
  readonly targetTurnStatus: 'COMPLETED' | 'FAILED' | 'CANCELLED';
  readonly finalText: string;
  readonly consumedCredits: number;
  readonly errorCode?: string | null;
  readonly executionOptions: Record<string, unknown>;
}

export interface TurnSettlementHook {
  readonly name: string;
  onTurnSettledInTx(
    tx: TenantTx,
    ctx: TurnSettlementContext,
  ): Promise<readonly TurnSettlementNotification[] | void>;
}

export type HandoffEntitySettlementHandler = (
  tx: TenantTx,
  tenantId: TenantId,
  input: {
    readonly handoffRow: AgentHandoffRow;
    readonly outcome: 'COMPLETED' | 'FAILED';
    readonly finalText: string;
    readonly errorCode?: string | null;
  },
) => Promise<{
  readonly outcomeExtra?: Record<string, unknown>;
  readonly cardStateSeq?: number | null;
}>;

/**
 * 946 主动托管 CUSTOM_ROUTINE 终态回写钩子（从 turn-poller.ts 无损迁移解耦）
 */
export function createProactiveRoutineSettlementHook(
  executor: ProactiveRoutineExecutor,
): TurnSettlementHook {
  return {
    name: 'proactive_routine_settlement',
    async onTurnSettledInTx(tx, ctx) {
      const proactiveMeta = ctx.executionOptions['proactiveRoutineRun'] as
        | {
            readonly routineId: ProactiveRoutineId;
            readonly runId: ProactiveRoutineRunId;
            readonly triggerMode: 'SCHEDULED' | 'MANUAL_TEST';
            readonly recipientUserIds: readonly UserId[];
          }
        | undefined;
      if (!proactiveMeta) return;
      await executor.finalizeCustomRoutineTurnInTx(tx, ctx.tenantId, {
        routineId: proactiveMeta.routineId,
        runId: proactiveMeta.runId,
        triggerMode: proactiveMeta.triggerMode,
        recipientUserIds: proactiveMeta.recipientUserIds,
        agentRunId: ctx.runId,
        succeeded: ctx.targetTurnStatus === 'COMPLETED',
        finalText: ctx.finalText,
        consumedCredits: ctx.consumedCredits,
        errorMessage: ctx.errorCode ?? null,
      });
    },
  };
}

/**
 * 960 + 944 + 未来 Wave 4 跨会话 Handoff 统一终态回写钩子（D8）：
 * - 推进 agent_handoffs 至 COMPLETED / FAILED；
 * - 按 bizEntityType 分发至注册的业务处理器（如 'LEAD' 解析《首响破冰建议》回写 outcome_json 与 leads.handoff_state）；
 * - 若来源会话非空且产生 card/state_updated 事件，返回通知让 turn-poller 事务外推 SSE。
 */
export function createHandoffSettlementHook(
  handlersByEntityType: Readonly<Record<string, HandoffEntitySettlementHandler>>,
): TurnSettlementHook {
  return {
    name: 'handoff_settlement',
    async onTurnSettledInTx(tx, ctx) {
      const handoffRow = await agentHandoffRepository.findByTargetSessionId(
        tx,
        ctx.tenantId,
        ctx.sessionId,
      );
      if (!handoffRow || (handoffRow.status !== 'DISPATCHED' && handoffRow.status !== 'ACCEPTED')) {
        return;
      }

      const outcome: 'COMPLETED' | 'FAILED' =
        ctx.targetTurnStatus === 'COMPLETED' ? 'COMPLETED' : 'FAILED';
      const now = new Date();
      let outcomeExtra: Record<string, unknown> = {};
      const notifications: TurnSettlementNotification[] = [];

      const entityType = handoffRow.bizEntityType;
      const handler = entityType ? handlersByEntityType[entityType] : undefined;
      if (handler && handoffRow.bizEntityId) {
        const res = await handler(tx, ctx.tenantId, {
          handoffRow,
          outcome,
          finalText: ctx.finalText,
          errorCode: ctx.errorCode ?? null,
        });
        if (res.outcomeExtra) outcomeExtra = res.outcomeExtra;
        if (res.cardStateSeq && handoffRow.sourceSessionId) {
          notifications.push({
            sessionId: handoffRow.sourceSessionId as SessionId,
            seq: res.cardStateSeq,
          });
        }
      }

      await agentHandoffRepository.transitionStatus(tx, ctx.tenantId, {
        handoffId: handoffRow.id as HandoffId,
        status: outcome,
        outcomeJson: {
          summary: (ctx.finalText || '').slice(0, 800),
          errorCode: ctx.errorCode ?? undefined,
          completedAt: now.toISOString(),
          ...outcomeExtra,
        },
        completedAt: now,
        now,
      });

      return notifications;
    },
  };
}
