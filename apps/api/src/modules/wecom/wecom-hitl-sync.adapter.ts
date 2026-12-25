import {
  agentEventRepository,
  agentSignalRepository,
  agentThreadRepository,
  hitlApprovalRepository,
  type TenantTx,
} from '@lingshu/db';
import {
  formatConvergedResolvedState,
  IdFactory,
  SignalKeys,
  type AgentTurnId,
  type HitlApprovalResolvedState,
  type SessionId,
  type TenantContext,
} from '@lingshu/shared';
import type { WecomHitlSyncAfterCommit, WecomHitlSyncPort, WecomHitlSyncTxResult } from '@lingshu/core-domains/wecom';

export interface CreateWecomHitlSyncAdapterDeps {
  readonly coordinator?: {
    publishSessionCommitted(tenantId: TenantContext['tenantId'], sessionId: SessionId, lastSeq: number): Promise<void>;
    publishTurnWake(turnId: AgentTurnId): Promise<void>;
  };
}

/**
 * 928 双入口审批双向同步适配器（P0-5A）：
 * - 位于 apps/api 装配层，避免 core-domains 反向依赖 apps/api；
 * - 同事务调 transitionFromPending -> signalTurn(decidedViaScrm: true) -> appendEventsAtomic；
 * - 提交后调 AgentCoordinator.publishSessionCommitted + publishTurnWake，彻底阻断 24h 扫盘覆写 EXPIRED。
 */
export function createWecomHitlSyncAdapter(deps: CreateWecomHitlSyncAdapterDeps): WecomHitlSyncPort {
  return {
    async syncScrmDecisionInTx(tx: TenantTx, ctx, input): Promise<WecomHitlSyncTxResult> {
      const existing = await hitlApprovalRepository.findById(tx, ctx.tenantId, input.approvalId);
      if (!existing) {
        return { outcome: 'CONFLICT_TERMINAL', latestStatus: 'NOT_FOUND' };
      }
      if (existing.decisionIdempotencyKey && existing.decisionIdempotencyKey === input.decisionIdempotencyKey) {
        return { outcome: 'IDEMPOTENT_REPLAY', afterCommit: null };
      }
      // P1-06：校验 24h 有效期，防止扫盘尚未到达前误批准已过期审批单
      if (existing.status === 'PENDING' && existing.expiresAt && existing.expiresAt.getTime() <= input.decidedAt.getTime()) {
        await hitlApprovalRepository.markExpiredByIdIdempotent(tx, ctx.tenantId, input.approvalId, input.decidedAt);
        return { outcome: 'CONFLICT_TERMINAL', latestStatus: 'EXPIRED' };
      }

      const updated = await hitlApprovalRepository.transitionFromPending(tx, ctx.tenantId, input.approvalId, {
        status: input.decision,
        decidedBy: ctx.userId,
        decidedByRole: ctx.role,
        decisionReason: input.reason ?? (input.decision === 'APPROVED' ? '已在私域中心批准下发' : '已在私域中心驳回'),
        decisionIdempotencyKey: input.decisionIdempotencyKey,
        editedArgs: null,
        editDiff: null,
        editDistanceBps: null,
        decidedAt: input.decidedAt,
      });
      if (!updated) {
        const latest = await hitlApprovalRepository.findById(tx, ctx.tenantId, input.approvalId);
        return { outcome: 'CONFLICT_TERMINAL', latestStatus: latest?.status ?? 'UNKNOWN' };
      }

      const resolved: HitlApprovalResolvedState = {
        status: input.decision,
        decidedAt: input.decidedAt.toISOString(),
        decisionReason: input.reason ?? undefined,
      };

      const signalRes = await agentSignalRepository.signalTurn(tx, ctx.tenantId, {
        signalKey: SignalKeys.hitl(input.approvalId),
        idempotencyKey: input.decisionIdempotencyKey,
        targetStatus: 'COMPLETED',
        resultJson: {
          approvalId: input.approvalId,
          decision: input.decision,
          decidedBy: ctx.userId,
          decidedByRole: ctx.role,
          effectiveArgs: (updated.originalArgs ?? {}) as Record<string, unknown>,
          decisionReason: input.reason ?? null,
          decidedViaScrm: true,
        },
      });

      const sessionId = updated.sessionId as SessionId;
      const thread = await agentThreadRepository.findPrimaryBySession(tx, ctx.tenantId, sessionId);
      let committedSeq: number | null = null;
      if (thread) {
        const events: Array<{ readonly eventType: string; readonly payloadJson: Record<string, unknown> }> = [
          {
            eventType: 'card/state_updated',
            payloadJson: {
              approvalId: input.approvalId,
              component: input.cardKind,
              resolvedState: formatConvergedResolvedState(input.cardKind, resolved),
              canDecide: false,
            },
          },
        ];
        if (signalRes.applied && updated.turnId) {
          events.push({
            eventType: 'turn/state_changed',
            payloadJson: {
              turnId: updated.turnId,
              threadId: thread.id,
              status: 'RESUMING',
            },
          });
        }
        const appended = await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
          sessionId,
          threadId: thread.id as import('@lingshu/shared').AgentThreadId,
          turnId: (updated.turnId as AgentTurnId | null) ?? null,
          runId: null,
          events: events.map((ev) => ({
            id: IdFactory.agentEvent(),
            eventType: ev.eventType,
            payloadJson: ev.payloadJson,
          })),
        });
        committedSeq = appended.length > 0 ? appended[appended.length - 1]! : null;
      }

      return {
        outcome: 'TRANSITIONED',
        afterCommit: {
          sessionId,
          committedSeq,
          wakeTurnId: signalRes.applied && updated.turnId ? (updated.turnId as AgentTurnId) : null,
        },
      };
    },

    async publishAfterCommit(ctx: TenantContext, afterCommit: WecomHitlSyncAfterCommit): Promise<void> {
      if (!deps.coordinator) return;
      if (afterCommit.committedSeq !== null) {
        await deps.coordinator
          .publishSessionCommitted(ctx.tenantId, afterCommit.sessionId, afterCommit.committedSeq)
          .catch(() => undefined);
      }
      if (afterCommit.wakeTurnId) {
        await deps.coordinator.publishTurnWake(afterCommit.wakeTurnId).catch(() => undefined);
      }
    },
  };
}
