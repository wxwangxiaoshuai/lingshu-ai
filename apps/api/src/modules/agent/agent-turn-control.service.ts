import type { MeteringService } from '@lingshu/core-domains/catalog-pricing';
import type { CreditQueryPort, CreditService } from '@lingshu/core-domains/credit';
import {
  agentLedgerRepository,
  agentSessionRepository,
  agentSignalRepository,
  agentThreadRepository,
  agentTurnRepository,
  capabilityAuthRequestRepository,
  hitlApprovalRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  createRedisAgentCoordinator,
  type HandsDispatchPort,
} from '@lingshu/agent-runtime';
import type { RedisHandle } from '@lingshu/redis';
import {
  AppError,
  WAIT_DEFAULT_DEADLINE_MS,
  type AgentLedgerEntryId,
  type AgentSessionVisibility,
  type AgentThreadId,
  type AgentTurnId,
  type AgentTurnStatus,
  type FileId,
  type HoldId,
  type Logger,
  type PendingSteerItem,
  type SessionId,
  type TenantContext,
  type UserRole,
} from '@lingshu/shared';
import { settleExistingToolHold } from './agent-hold-settle.helper.js';

/** 运行中控制面与 L4 异常核实统一权限守卫（BR-08） */
export function assertTurnOperatorPermission(input: {
  readonly ctx: TenantContext;
  readonly turnTriggeredBy: string;
  readonly sessionVisibilityScope: AgentSessionVisibility;
  readonly sessionStoreId: string | null;
  readonly personalOnly?: boolean;
}): void {
  const { ctx, turnTriggeredBy, sessionVisibilityScope, sessionStoreId, personalOnly } = input;
  const isOwnerOfTurn = ctx.userId === turnTriggeredBy;
  const role: UserRole = ctx.role;

  // 私密会话或 USER_PERSONAL 凭证异常核实：仅任务发起人本人可操作
  if (sessionVisibilityScope === 'PRIVATE' || personalOnly === true) {
    if (!isOwnerOfTurn) {
      throw AppError.forbidden('仅任务发起人本人可执行该操作');
    }
    return;
  }

  if (isOwnerOfTurn) return;
  if (role === 'tenant_owner') return;
  if (role === 'store_manager' && sessionStoreId && ctx.storeId === sessionStoreId) return;

  throw AppError.forbidden('无权操作该任务，仅发起人或同门店店长/老板可操作');
}

export interface AgentTurnControlServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly creditService?: CreditService;
  readonly creditQueryPort?: CreditQueryPort;
  readonly meteringService?: MeteringService;
  readonly handsDispatcher?: HandsDispatchPort;
  readonly logger: Logger;
}

/** 运行中控制面服务：Steer / Pause / Resume / Cancel(30s 无状态核实) / 排队编辑与撤回 */
export function createAgentTurnControlService(deps: AgentTurnControlServiceDeps) {
  const coordinator = createRedisAgentCoordinator(deps.redis);

  return {
    async steerTurn(
      ctx: TenantContext,
      turnId: AgentTurnId,
      input: { readonly steerId: string; readonly text: string },
    ): Promise<{
      readonly turnId: AgentTurnId;
      readonly turnStatus: AgentTurnStatus;
      readonly steerId: string;
      readonly accepted: true;
      readonly idempotentReplay: boolean;
    }> {
      const now = new Date();
      const txRes = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const turn = await agentTurnRepository.findByIdForUpdate(tx, ctx.tenantId, turnId);
        if (!turn) throw AppError.notFound('任务不存在');
        const session = await agentSessionRepository.findById(tx, ctx.tenantId, turn.sessionId as SessionId);
        if (!session) throw AppError.notFound('会话不存在');

        assertTurnOperatorPermission({
          ctx,
          turnTriggeredBy: turn.triggeredBy,
          sessionVisibilityScope: session.visibilityScope,
          sessionStoreId: session.storeId,
        });

        if (turn.status !== 'RUNNING' && turn.status !== 'WAITING' && turn.status !== 'PAUSED') {
          throw AppError.conflict(`当前任务状态（${turn.status}）不支持运行中纠偏`);
        }

        const item: PendingSteerItem = {
          steerId: input.steerId,
          text: input.text,
          actorUserId: ctx.userId,
          createdAt: now.toISOString(),
        };
        const appended = await agentTurnRepository.appendPendingSteer(tx, ctx.tenantId, turnId, item, now);
        if (!appended) throw AppError.notFound('任务不存在');
        return appended;
      });

      if (!txRes.idempotentReplay) {
        await coordinator.publishTurnControl(ctx.tenantId, turnId, { action: 'STEER' }).catch(() => {});
      }
      return {
        turnId,
        turnStatus: txRes.turnStatus,
        steerId: input.steerId,
        accepted: true,
        idempotentReplay: txRes.idempotentReplay,
      };
    },

    async pauseTurn(
      ctx: TenantContext,
      turnId: AgentTurnId,
    ): Promise<{
      readonly turnId: AgentTurnId;
      readonly turnStatus: AgentTurnStatus;
      readonly pausedAt: string;
    }> {
      const now = new Date();
      const txRes = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const turn = await agentTurnRepository.findByIdForUpdate(tx, ctx.tenantId, turnId);
        if (!turn) throw AppError.notFound('任务不存在');
        const session = await agentSessionRepository.findById(tx, ctx.tenantId, turn.sessionId as SessionId);
        if (!session) throw AppError.notFound('会话不存在');

        assertTurnOperatorPermission({
          ctx,
          turnTriggeredBy: turn.triggeredBy,
          sessionVisibilityScope: session.visibilityScope,
          sessionStoreId: session.storeId,
        });

        if (turn.status === 'PAUSED') {
          return { turnStatus: turn.status, pausedAt: (turn.pausedAt ?? now).toISOString(), changed: false };
        }
        if (turn.status !== 'QUEUED' && turn.status !== 'RUNNING' && turn.status !== 'WAITING') {
          throw AppError.conflict(`当前任务状态（${turn.status}）无法暂停`);
        }
        const nextStatus = await agentTurnRepository.markPaused(tx, ctx.tenantId, turnId, turn.status, now);
        return { turnStatus: nextStatus, pausedAt: now.toISOString(), changed: true };
      });

      if (txRes.changed) {
        await coordinator.publishTurnControl(ctx.tenantId, turnId, { action: 'PAUSE' }).catch(() => {});
      }
      return { turnId, turnStatus: txRes.turnStatus, pausedAt: txRes.pausedAt };
    },

    async resumeTurn(
      ctx: TenantContext,
      turnId: AgentTurnId,
    ): Promise<{
      readonly turnId: AgentTurnId;
      readonly turnStatus: AgentTurnStatus;
      readonly resumed: boolean;
    }> {
      const now = new Date();
      const txRes = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const turn = await agentTurnRepository.findByIdForUpdate(tx, ctx.tenantId, turnId);
        if (!turn) throw AppError.notFound('任务不存在');
        const session = await agentSessionRepository.findById(tx, ctx.tenantId, turn.sessionId as SessionId);
        if (!session) throw AppError.notFound('会话不存在');

        assertTurnOperatorPermission({
          ctx,
          turnTriggeredBy: turn.triggeredBy,
          sessionVisibilityScope: session.visibilityScope,
          sessionStoreId: session.storeId,
        });

        if (turn.status === 'COMPLETED' || turn.status === 'FAILED' || turn.status === 'CANCELLED' || turn.status === 'CANCELLING') {
          throw AppError.conflict(`当前任务状态（${turn.status}）无法恢复执行`);
        }
        return agentTurnRepository.clearPausedAndMaybeQueue(tx, ctx.tenantId, turnId, turn.status, now);
      });

      if (txRes.shouldPublishWake) {
        await coordinator.publishTurnWake(turnId).catch(() => {});
      }
      return { turnId, turnStatus: txRes.turnStatus, resumed: txRes.resumed };
    },

    async cancelTurn(
      ctx: TenantContext,
      turnId: AgentTurnId,
      reason?: string,
    ): Promise<{
      readonly turnId: AgentTurnId;
      readonly turnStatus: 'CANCELLED' | 'CANCELLING';
      readonly cancelledApprovals: number;
      readonly expiredAuthRequests: number;
    }> {
      const now = new Date();
      const txRes = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const turn = await agentTurnRepository.findByIdForUpdate(tx, ctx.tenantId, turnId);
        if (!turn) throw AppError.notFound('任务不存在');
        const session = await agentSessionRepository.findById(tx, ctx.tenantId, turn.sessionId as SessionId);
        if (!session) throw AppError.notFound('会话不存在');

        assertTurnOperatorPermission({
          ctx,
          turnTriggeredBy: turn.triggeredBy,
          sessionVisibilityScope: session.visibilityScope,
          sessionStoreId: session.storeId,
        });

        if (turn.status === 'COMPLETED' || turn.status === 'FAILED') {
          throw AppError.conflict('任务已结束，无法取消');
        }
        if (turn.status === 'CANCELLED' || turn.status === 'CANCELLING') {
          return {
            turnStatus: turn.status,
            cancelledApprovals: 0,
            expiredAuthRequests: 0,
            handsToCancel: [],
            holdsToRelease: [],
          };
        }

        const activeHands = await agentLedgerRepository.listActiveHandsByTurn(tx, ctx.tenantId, turnId);
        if (activeHands.length > 0) {
          const verifyDeadline = new Date(now.getTime() + WAIT_DEFAULT_DEADLINE_MS.CANCEL_VERIFY_TIMEOUT_MS);
          await agentTurnRepository.markCancelling(tx, ctx.tenantId, turnId, now);
          await agentLedgerRepository.tightenHandsDeadlinesForCancel(tx, ctx.tenantId, turnId, verifyDeadline, now);
          return {
            turnStatus: 'CANCELLING' as const,
            cancelledApprovals: 0,
            expiredAuthRequests: 0,
            handsToCancel: activeHands,
            holdsToRelease: [],
          };
        }

        const cancelledApprovals = await hitlApprovalRepository.cancelPendingByTurnId(tx, ctx.tenantId, turnId, now);
        const expiredAuthRequests = await capabilityAuthRequestRepository.expirePendingByTurnId(
          tx,
          ctx.tenantId,
          turnId,
          now,
        );
        const holdsToRelease = await agentLedgerRepository.cancelWaitingByTurnId(tx, ctx.tenantId, turnId, now);
        await agentTurnRepository.markCancelled(tx, ctx.tenantId, turnId, now);
        return {
          turnStatus: 'CANCELLED' as const,
          cancelledApprovals,
          expiredAuthRequests,
          handsToCancel: [],
          holdsToRelease,
        };
      });

      // 事务外：即时广播中断 + 幂等释放 Hold + 异步下发 Hands cancelExecution（零进程内 setTimeout）
      await coordinator.publishTurnControl(ctx.tenantId, turnId, { action: 'CANCEL', reason }).catch(() => {});

      if (deps.creditService) {
        for (const hold of txRes.holdsToRelease) {
          await deps.creditService
            .releaseHold(ctx, { holdId: hold.holdId as HoldId, reason: `turn_cancel:${hold.entryId}` })
            .catch((err) => {
              deps.logger.error({ err, tenantId: ctx.tenantId, holdId: hold.holdId }, '取消任务后释放 Hold 失败');
            });
        }
      }

      if (deps.handsDispatcher) {
        for (const entry of txRes.handsToCancel) {
          void deps.handsDispatcher
            .cancelExecution(ctx, entry.id as AgentLedgerEntryId, reason)
            .then(async (cancelResult) => {
              if (cancelResult.status !== 'CANCELLED' && cancelResult.status !== 'ALREADY_COMPLETED') return;
              const isDone = cancelResult.status === 'ALREADY_COMPLETED';
              // 先短事务抢占终态，再仅当 applied=true 时事务外幂等结算/释放 Hold（D6 防 TOCTOU）
              let applied = true;
              if (entry.signalKey) {
                const sigRes = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
                  agentSignalRepository.signalTurn(tx, ctx.tenantId, {
                    signalKey: entry.signalKey!,
                    idempotencyKey: `cancel_sync:${entry.id}:${cancelResult.status}`,
                    targetStatus: isDone ? 'COMPLETED' : 'CANCELLED',
                    resultJson: isDone
                      ? { ok: true, output: cancelResult.output ?? '' }
                      : { ok: false, errorCode: 'USER_CANCELLED' },
                  }),
                );
                applied = sigRes.applied;
              }
              if (applied && entry.billingHoldId) {
                if (isDone) {
                  await settleExistingToolHold(deps, ctx, {
                    holdId: entry.billingHoldId as HoldId,
                    meta: { source: 'cancel_already_completed', entryId: entry.id },
                  }).catch((err) => {
                    deps.logger.error(
                      { err, tenantId: ctx.tenantId, holdId: entry.billingHoldId, entryId: entry.id },
                      '取消回报 ALREADY_COMPLETED 后结算 Hold 失败',
                    );
                  });
                } else if (deps.creditService) {
                  await deps.creditService
                    .releaseHold(ctx, { holdId: entry.billingHoldId as HoldId, reason: `cancel_sync:${entry.id}` })
                    .catch((err) => {
                      deps.logger.error(
                        { err, tenantId: ctx.tenantId, holdId: entry.billingHoldId, entryId: entry.id },
                        '取消回报 CANCELLED 后释放 Hold 失败',
                      );
                    });
                }
              }
            })
            .catch((err) => {
              deps.logger.warn(
                { err, tenantId: ctx.tenantId, turnId, executionId: entry.id },
                '异步下发 Hands cancelExecution 失败，交由 30s Deadline 守护降级核实',
              );
            });
        }
      }

      return {
        turnId,
        turnStatus: txRes.turnStatus,
        cancelledApprovals: txRes.cancelledApprovals,
        expiredAuthRequests: txRes.expiredAuthRequests,
      };
    },

    async editQueuedTurn(
      ctx: TenantContext,
      turnId: AgentTurnId,
      input: { readonly text: string; readonly fileIds?: readonly FileId[] },
    ): Promise<{ readonly turnId: AgentTurnId; readonly turnStatus: 'QUEUED'; readonly updatedAt: string }> {
      const now = new Date();
      const updated = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const turn = await agentTurnRepository.findByIdForUpdate(tx, ctx.tenantId, turnId);
        if (!turn) throw AppError.notFound('任务不存在');
        const [session, thread] = await Promise.all([
          agentSessionRepository.findById(tx, ctx.tenantId, turn.sessionId as SessionId),
          agentThreadRepository.findById(tx, ctx.tenantId, turn.threadId as AgentThreadId),
        ]);
        if (!session || !thread) throw AppError.notFound('会话或线程不存在');

        assertTurnOperatorPermission({
          ctx,
          turnTriggeredBy: turn.triggeredBy,
          sessionVisibilityScope: session.visibilityScope,
          sessionStoreId: session.storeId,
        });

        if (thread.intakePolicyJson.inFlightPolicy !== 'SEPARATE_QUEUE') {
          throw AppError.conflict('防抖合并渠道（COALESCE_NEXT）不支持编辑排队消息，仅允许撤回');
        }
        if (turn.status !== 'QUEUED' || turn.leaseOwner !== null) {
          throw AppError.conflict('任务已被认领或不再处于排队状态，无法编辑');
        }
        const edited = await agentTurnRepository.editQueuedTurn(tx, ctx.tenantId, turnId, {
          text: input.text,
          fileIds: input.fileIds,
          triggeredBy: ctx.userId,
          clientRequestId: turn.clientRequestId,
          now,
        });
        if (!edited) throw AppError.conflict('任务已被认领，无法编辑');
        return edited;
      });
      return { turnId, turnStatus: 'QUEUED', updatedAt: updated.updatedAt.toISOString() };
    },

    async withdrawQueuedTurn(
      ctx: TenantContext,
      turnId: AgentTurnId,
    ): Promise<{ readonly turnId: AgentTurnId; readonly turnStatus: 'CANCELLED' }> {
      const now = new Date();
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const turn = await agentTurnRepository.findByIdForUpdate(tx, ctx.tenantId, turnId);
        if (!turn) throw AppError.notFound('任务不存在');
        const session = await agentSessionRepository.findById(tx, ctx.tenantId, turn.sessionId as SessionId);
        if (!session) throw AppError.notFound('会话不存在');

        assertTurnOperatorPermission({
          ctx,
          turnTriggeredBy: turn.triggeredBy,
          sessionVisibilityScope: session.visibilityScope,
          sessionStoreId: session.storeId,
        });

        if (turn.status !== 'QUEUED' || turn.leaseOwner !== null) {
          throw AppError.conflict('任务已被认领或不再处于排队状态，无法撤回');
        }
        const ok = await agentTurnRepository.withdrawQueuedTurn(tx, ctx.tenantId, turnId, now);
        if (!ok) throw AppError.conflict('任务已被认领，无法撤回');
      });
      return { turnId, turnStatus: 'CANCELLED' };
    },
  };
}

export type AgentTurnControlService = ReturnType<typeof createAgentTurnControlService>;
