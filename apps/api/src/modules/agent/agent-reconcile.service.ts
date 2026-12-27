import type { MeteringService } from '@lingshu/core-domains/catalog-pricing';
import type { CreditQueryPort, CreditService } from '@lingshu/core-domains/credit';
import {
  agentEventRepository,
  agentLedgerRepository,
  agentSessionRepository,
  agentSignalRepository,
  agentTurnRepository,
  auditRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import { buildManualReconcileA2uiCard, createRedisAgentCoordinator } from '@lingshu/agent-runtime';
import type { RedisHandle } from '@lingshu/redis';
import {
  AppError,
  formatAgentToolStepLabel,
  SignalKeys,
  type AgentLedgerEntryId,
  type AgentThreadId,
  type AgentTurnId,
  type AgentTurnStatus,
  type HoldId,
  type Logger,
  type ReconcileDecision,
  type SessionId,
  type TenantContext,
} from '@lingshu/shared';
import { settleExistingToolHold } from './agent-hold-settle.helper.js';
import { resolveAgentDisplayNames } from './agent-projection.helpers.js';
import { assertTurnOperatorPermission } from './agent-turn-control.service.js';

export interface AgentReconcileServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly creditService?: CreditService;
  readonly creditQueryPort?: CreditQueryPort;
  readonly meteringService?: MeteringService;
  readonly logger: Logger;
}

export interface DecideReconcileInput {
  readonly idempotencyKey: string;
  readonly decision: ReconcileDecision;
  readonly externalRef?: string;
  readonly note?: string;
}

/**
 * L4 异常核实三态裁决服务（FR-05 / D6 / BR-02）：
 * 严格遵循 D6「先短事务锁行抢占终态 -> 仅 applied=true 时事务外幂等 I/O」消除 TOCTOU 竞态：
 * - CONFIRMED_DONE：事务内 signalTurn(COMPLETED) 抢占终态 -> 事务外按实际估算/锁价幂等结算 Hold
 * - RETRY：仅非 CANCELLING 态允许；复用原 executionId 与 billingHoldId（严禁二次预冻结），写入单次放行标记
 * - ABORT：事务内 signalTurn(FAILED, RECONCILE_ABORTED) 抢占终态 -> 事务外幂等释放 Hold
 */
export function createAgentReconcileService(deps: AgentReconcileServiceDeps) {
  const coordinator = createRedisAgentCoordinator(deps.redis);

  return {
    async decideReconcile(
      ctx: TenantContext,
      turnId: AgentTurnId,
      entryId: AgentLedgerEntryId,
      input: DecideReconcileInput,
    ): Promise<{
      readonly turnId: AgentTurnId;
      readonly entryId: AgentLedgerEntryId;
      readonly decision: ReconcileDecision;
      readonly turnStatus: AgentTurnStatus;
      readonly applied: boolean;
      readonly idempotentReplay: boolean;
    }> {
      const now = new Date();
      const targetStatus =
        input.decision === 'CONFIRMED_DONE'
          ? 'COMPLETED'
          : input.decision === 'RETRY'
            ? 'DISPATCHED'
            : 'FAILED';
      const nowIso = now.toISOString();
      const baseReconcileMeta: Record<string, unknown> = {
        reconcileDecision: input.decision,
        reconcileDecidedBy: ctx.userId,
        reconcileDecidedAt: nowIso,
        ...(input.note ? { reconcileNote: input.note } : {}),
      };
      const resultJson: Record<string, unknown> =
        input.decision === 'CONFIRMED_DONE'
          ? {
              ...baseReconcileMeta,
              ok: true,
              confirmedByReconcile: true,
              ...(input.externalRef ? { externalRef: input.externalRef } : {}),
              ...(input.note ? { note: input.note } : {}),
            }
          : input.decision === 'RETRY'
            ? {
                ...baseReconcileMeta,
                reconcileRetryApproved: true,
                reconcileRetryBy: ctx.userId,
                ...(input.note ? { note: input.note } : {}),
              }
            : {
                ...baseReconcileMeta,
                ok: false,
                errorCode: 'RECONCILE_ABORTED',
                ...(input.note ? { note: input.note } : {}),
              };

      // 1. 单短事务按固定锁序（Turn -> Ledger）校验权限/状态并抢占终态，彻底消除 TOCTOU 资金竞态
      const txRes = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const turn = await agentTurnRepository.findByIdForUpdate(tx, ctx.tenantId, turnId);
        if (!turn) throw AppError.notFound('任务不存在');
        const session = await agentSessionRepository.findById(tx, ctx.tenantId, turn.sessionId as SessionId);
        if (!session) throw AppError.notFound('会话不存在');
        const entry = await agentLedgerRepository.findByIdForUpdate(tx, ctx.tenantId, entryId);
        if (!entry || entry.turnId !== turnId) throw AppError.notFound('待核实执行记录不存在');

        const personalOnly =
          entry.resultJson?.['personalOnly'] === true || entry.evidenceRefsJson?.['personalOnly'] === true;

        assertTurnOperatorPermission({
          ctx,
          turnTriggeredBy: turn.triggeredBy,
          sessionVisibilityScope: session.visibilityScope,
          sessionStoreId: session.storeId,
          personalOnly,
        });

        const consumedKeys = Array.isArray(entry.signalIdemKeysJson) ? entry.signalIdemKeysJson : [];
        if (consumedKeys.includes(input.idempotencyKey)) {
          return {
            applied: false,
            idempotentReplay: true,
            turnStatus: turn.status,
            shouldPublishWake: false,
            holdId: null as string | null,
            sessionId: turn.sessionId as SessionId,
            committedSeq: null as number | null,
          };
        }
        if (entry.status !== 'NEEDS_RECONCILE') {
          throw AppError.conflict(`该执行记录当前状态（${entry.status}）无需人工核实`);
        }
        if (turn.status === 'CANCELLING' && input.decision === 'RETRY') {
          throw AppError.conflict('任务正在取消中，仅允许核实「确认已生效」或「放弃本次操作」，不可重新执行');
        }

        const signalKey = entry.signalKey ?? SignalKeys.reconcile(entryId);
        const sig = await agentSignalRepository.signalTurn(tx, ctx.tenantId, {
          signalKey,
          idempotencyKey: input.idempotencyKey,
          targetStatus,
          resultJson,
          clearWaitMeta: input.decision === 'RETRY',
          now,
        });

        let committedSeq: number | null = null;
        if (sig.applied) {
          const actorLookup = await resolveAgentDisplayNames(deps.db, tx, ctx.tenantId, {
            userIds: [ctx.userId],
          });
          const decidedByName = actorLookup.users.get(ctx.userId) ?? '企业成员';
          const toolDisplayName = formatAgentToolStepLabel(entry.toolName ?? '');
          const resolvedState = {
            decision: input.decision,
            decidedByName,
            decidedAt: nowIso,
            ...(input.note ? { note: input.note } : {}),
          };
          const resolvedCard = buildManualReconcileA2uiCard({
            entryId,
            turnId,
            toolDisplayName,
            summary:
              input.decision === 'CONFIRMED_DONE'
                ? '已核实外部执行成功'
                : input.decision === 'RETRY'
                  ? '已确认重新执行该操作'
                  : '已放弃该操作并退回暂扣积分',
            deadlineAtIso: nowIso,
            personalOnly,
            resolvedState,
          });

          const seqs = await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
            sessionId: turn.sessionId as SessionId,
            threadId: turn.threadId as AgentThreadId,
            turnId,
            runId: null,
            events: [
              {
                eventType: 'a2ui/surface',
                payloadJson: { message: resolvedCard, entryId, turnId },
                ignorable: false,
              },
              {
                eventType: 'card/state_updated',
                payloadJson: {
                  cardKind: 'manual_reconcile',
                  refId: entryId,
                  status: input.decision,
                  resolvedState,
                },
                ignorable: true,
              },
              {
                eventType: 'turn/state_changed',
                payloadJson: {
                  turnId,
                  threadId: turn.threadId as AgentThreadId,
                  status: sig.turnStatus ?? turn.status,
                },
                ignorable: true,
              },
            ],
          });
          committedSeq = seqs[seqs.length - 1] ?? null;

          await auditRepository.append(tx, {
            tenantId: ctx.tenantId,
            actorUserId: ctx.userId,
            action: `agent.reconcile.${input.decision.toLowerCase()}`,
            targetType: 'agent_ledger_entry',
            targetId: entryId,
            traceId: ctx.traceId,
            clientIp: ctx.clientIp ?? null,
            afterSnapshot: {
              turnId,
              decision: input.decision,
              externalRef: input.externalRef ?? null,
              note: input.note ?? null,
              billingHoldId: entry.billingHoldId,
            },
          });
        }

        return {
          applied: sig.applied,
          idempotentReplay: sig.idempotentReplay,
          turnStatus: sig.turnStatus ?? turn.status,
          shouldPublishWake: sig.shouldPublishWake,
          holdId: entry.billingHoldId,
          sessionId: turn.sessionId as SessionId,
          committedSeq,
        };
      });

      if (txRes.committedSeq !== null) {
        await coordinator
          .publishSessionCommitted(ctx.tenantId, txRes.sessionId, txRes.committedSeq)
          .catch(() => {});
      }

      // 2. 仅当短事务抢占终态成功（applied=true）后，在事务外幂等结算/释放 Hold（RETRY 严禁动 Hold，BR-02）
      if (txRes.applied && txRes.holdId) {
        if (input.decision === 'CONFIRMED_DONE') {
          await settleExistingToolHold(deps, ctx, {
            holdId: txRes.holdId as HoldId,
            meta: {
              source: 'manual_reconcile_confirmed_done',
              entryId,
              ...(input.externalRef ? { externalRef: input.externalRef } : {}),
            },
          }).catch((err) => {
            deps.logger.error(
              { err, tenantId: ctx.tenantId, holdId: txRes.holdId, entryId },
              '人工核实 CONFIRMED_DONE 后事务外结算积分失败，交由 985 兜底对账',
            );
          });
        } else if (input.decision === 'ABORT' && deps.creditService) {
          await deps.creditService
            .releaseHold(ctx, {
              holdId: txRes.holdId as HoldId,
              reason: `reconcile_release:${entryId}`,
            })
            .catch((err) => {
              deps.logger.error(
                { err, tenantId: ctx.tenantId, holdId: txRes.holdId, entryId },
                '人工核实 ABORT 后事务外释放积分预冻结失败，交由 985 兜底回收',
              );
            });
        }
      }

      if (txRes.shouldPublishWake) {
        await coordinator.publishTurnWake(turnId).catch(() => {});
      }

      return {
        turnId,
        entryId,
        decision: input.decision,
        turnStatus: txRes.turnStatus,
        applied: txRes.applied,
        idempotentReplay: txRes.idempotentReplay,
      };
    },
  };
}

export type AgentReconcileService = ReturnType<typeof createAgentReconcileService>;
