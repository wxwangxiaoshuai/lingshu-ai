import type { MeteringService } from '@lingshu/core-domains/catalog-pricing';
import type { CreditQueryPort, CreditService } from '@lingshu/core-domains/credit';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import {
  agentEventRepository,
  agentLedgerRepository,
  agentSessionRepository,
  agentSignalRepository,
  agentThreadRepository,
  agentTurnRepository,
  capabilityAuthRequestRepository,
  hitlApprovalRepository,
  wecomNurtureRepository,
  withTenantTransaction,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import {
  createRedisAgentCoordinator,
  type HandsDispatchPort,
  type PresetResolverPort,
} from '@lingshu/agent-runtime';
import type { RedisHandle } from '@lingshu/redis';
import {
  AppError,
  WAIT_DEFAULT_DEADLINE_MS,
  validateAttachmentAgainstCapabilities,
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
  type TurnStateEventPayload,
  type UserRole,
} from '@lingshu/shared';
import { settleExistingToolHold } from './agent-hold-settle.helper.js';
import { toQueuedTurnViewDto } from './agent-session-snapshot.service.js';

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
  readonly fileQueryPort?: FileQueryPort;
  readonly presetResolver?: PresetResolverPort;
  readonly modelRuntime?: Pick<ModelRuntimeClient, 'resolveEffectiveCapabilities'>;
  readonly logger: Logger;
}

/** 运行中控制面服务：Steer / Pause / Resume / Cancel(30s 无状态核实) / 排队编辑、撤回与失败原位重试 */
export function createAgentTurnControlService(deps: AgentTurnControlServiceDeps) {
  const coordinator = createRedisAgentCoordinator(deps.redis);

  /** 批量校验附件租户归属 + CONFIRMED + 当前策略模态契约（供 editQueuedTurn 与 retryFailedTurn 共用，修正 F-04） */
  async function assertTurnFilesCompatibleWithPolicy(
    ctx: TenantContext,
    session: { readonly agentCode: string; readonly presetVersion: number | null },
    fileIds: readonly FileId[],
  ): Promise<void> {
    if (fileIds.length === 0) return;
    if (!deps.fileQueryPort) return;
    const uniqueIds = [...new Set(fileIds)];
    const chatAttachmentScenes = [{ bizDomain: 'agent', bizScene: 'chat_attachment' }] as const;
    const confirmedFiles = deps.fileQueryPort.getConfirmedFilesBatch
      ? await deps.fileQueryPort.getConfirmedFilesBatch(ctx.tenantId, uniqueIds, ctx, chatAttachmentScenes)
      : await Promise.all(uniqueIds.map((fid) => deps.fileQueryPort!.getConfirmedFile(ctx.tenantId, fid, {actor:ctx,allowedScenes:chatAttachmentScenes})));
    if (confirmedFiles.length !== uniqueIds.length) {
      throw AppError.of({
        code: 'FILE_NOT_FOUND',
        httpStatus: 404,
        message: '附件不存在或尚未完成上传',
      });
    }
    if (!deps.modelRuntime) return;
    const preset = deps.presetResolver
      ? await deps.presetResolver.resolve(ctx, session.agentCode, {
          pinnedVersion: session.presetVersion ?? undefined,
        })
      : { modelProfileKey: 'chat.standard' };
    let capabilities;
    try {
      capabilities = await deps.modelRuntime.resolveEffectiveCapabilities(
        preset.modelProfileKey ?? 'chat.standard',
      );
    } catch (err) {
      // 携带附件时能力自省异常必须 fail-closed 拦截，防止绕过 BR-04 入口强门禁
      if (err instanceof AppError) throw err;
      throw AppError.of({
        code: 'MODEL_CAPABILITY_UNAVAILABLE',
        httpStatus: 503,
        message: '当前数字员工多模态能力校验暂时不可用，请稍后重试',
      });
    }
    if (uniqueIds.length > capabilities.maxAttachmentsPerMessage) {
      throw AppError.validation({
        fileIds: [`单条消息最多附带 ${capabilities.maxAttachmentsPerMessage} 个附件`],
      });
    }
    for (const file of confirmedFiles) {
      const verdict = validateAttachmentAgainstCapabilities(
        {
          fileName: file.originalFileName,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
        },
        capabilities,
      );
      if (!verdict.ok) {
        throw AppError.of({
          code: 'MODEL_CAPABILITY_MISMATCH',
          httpStatus: 400,
          message: verdict.reason,
        });
      }
    }
  }

  async function appendTurnStateInTx(
    tx: TenantTx,
    ctx: TenantContext,
    sessionId: SessionId,
    threadId: AgentThreadId,
    turnId: AgentTurnId,
    payload: TurnStateEventPayload,
  ): Promise<number | null> {
    const seqs = await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
      sessionId,
      threadId,
      turnId,
      runId: null,
      events: [
        {
          eventType: 'turn/state_changed',
          payloadJson: payload as unknown as Record<string, unknown>,
          ignorable: true,
        },
      ],
    });
    return seqs[seqs.length - 1] ?? null;
  }

  async function notifyCommitted(ctx: TenantContext, sessionId: SessionId, lastSeq: number | null): Promise<void> {
    if (lastSeq === null) return;
    await coordinator.publishSessionCommitted(ctx.tenantId, sessionId, lastSeq).catch(() => {});
  }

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
        const sessionId = turn.sessionId as SessionId;
        const threadId = turn.threadId as AgentThreadId;
        const nextSteersCount = (Array.isArray(turn.pendingSteersJson) ? turn.pendingSteersJson.length : 0) + (appended.idempotentReplay ? 0 : 1);
        const lastSeq = appended.idempotentReplay
          ? null
          : await appendTurnStateInTx(tx, ctx, sessionId, threadId, turnId, {
              turnId,
              threadId,
              status: appended.turnStatus,
              pendingSteersCount: nextSteersCount,
            });
        return { ...appended, sessionId, lastSeq };
      });

      if (!txRes.idempotentReplay) {
        await notifyCommitted(ctx, txRes.sessionId, txRes.lastSeq);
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
          return {
            turnStatus: turn.status,
            pausedAt: (turn.pausedAt ?? now).toISOString(),
            changed: false,
            sessionId: turn.sessionId as SessionId,
            lastSeq: null as number | null,
          };
        }
        if (turn.status !== 'QUEUED' && turn.status !== 'RUNNING' && turn.status !== 'WAITING') {
          throw AppError.conflict(`当前任务状态（${turn.status}）无法暂停`);
        }
        const nextStatus = await agentTurnRepository.markPaused(tx, ctx.tenantId, turnId, turn.status, now);
        const sessionId = turn.sessionId as SessionId;
        const threadId = turn.threadId as AgentThreadId;
        const lastSeq = await appendTurnStateInTx(tx, ctx, sessionId, threadId, turnId, {
          turnId,
          threadId,
          status: nextStatus,
        });
        return { turnStatus: nextStatus, pausedAt: now.toISOString(), changed: true, sessionId, lastSeq };
      });

      if (txRes.changed) {
        await notifyCommitted(ctx, txRes.sessionId, txRes.lastSeq);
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
        const res = await agentTurnRepository.clearPausedAndMaybeQueue(tx, ctx.tenantId, turnId, turn.status, now);
        const sessionId = turn.sessionId as SessionId;
        const threadId = turn.threadId as AgentThreadId;
        const lastSeq = res.resumed
          ? await appendTurnStateInTx(tx, ctx, sessionId, threadId, turnId, {
              turnId,
              threadId,
              status: res.turnStatus,
            })
          : null;
        return { ...res, sessionId, lastSeq };
      });

      await notifyCommitted(ctx, txRes.sessionId, txRes.lastSeq);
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
      readonly skippedAsyncDelegations: number;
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
        const sessionId = turn.sessionId as SessionId;
        const threadId = turn.threadId as AgentThreadId;
        if (turn.status === 'CANCELLED' || turn.status === 'CANCELLING') {
          return {
            sessionId,
            threadId,
            turnStatus: turn.status,
            cancelledApprovals: 0,
            expiredAuthRequests: 0,
            skippedAsyncDelegations: 0,
            cascadedChildTurnIds: [] as AgentTurnId[],
            handsToCancel: [],
            holdsToRelease: [],
            lastSeq: null as number | null,
          };
        }

        // BR-12：取消父 Turn 时级联取消在途 SYNC_WAIT 子任务，跳过 ASYNC_DELEGATE 并在响应中返回计数
        const activeDelegations = await agentLedgerRepository.listActiveDelegationsByTurn(tx, ctx.tenantId, turnId);
        let skippedAsyncDelegations = 0;
        const cascadedChildTurnIds: AgentTurnId[] = [];
        for (const dlg of activeDelegations) {
          const inp = (dlg.inputJson ?? {}) as Record<string, unknown>;
          if (inp.mode === 'ASYNC_DELEGATE') {
            skippedAsyncDelegations += 1;
            continue;
          }
          const childTurnId = inp.childTurnId as AgentTurnId | undefined;
          if (childTurnId) {
            const childTurn = await agentTurnRepository.findByIdForUpdate(tx, ctx.tenantId, childTurnId);
            if (childTurn && (childTurn.status === 'QUEUED' || childTurn.status === 'WAITING' || childTurn.status === 'PAUSED')) {
              await agentTurnRepository.markCancelled(tx, ctx.tenantId, childTurnId, now);
              await agentThreadRepository.updateActiveTurn(tx, ctx.tenantId, childTurn.threadId as AgentThreadId, null);
              await agentLedgerRepository.applyMutation(tx, ctx.tenantId, {
                entryId: dlg.id as AgentLedgerEntryId,
                status: 'CANCELLED',
                resultJson: { reason: reason ?? 'PARENT_CANCELLED', cancelledAt: now.toISOString() },
                now,
              });
            } else if (childTurn && childTurn.status === 'RUNNING') {
              const childActiveHands = await agentLedgerRepository.listActiveHandsByTurn(tx, ctx.tenantId, childTurnId);
              if (childActiveHands.length > 0) {
                const verifyDeadline = new Date(now.getTime() + WAIT_DEFAULT_DEADLINE_MS.CANCEL_VERIFY_TIMEOUT_MS);
                await agentTurnRepository.markCancelling(tx, ctx.tenantId, childTurnId, now);
                await agentLedgerRepository.tightenHandsDeadlinesForCancel(
                  tx,
                  ctx.tenantId,
                  childTurnId,
                  verifyDeadline,
                  now,
                );
              } else {
                // 无在途 Hands 账本的 RUNNING 子 Turn 直接收口为 CANCELLED 并清 activeTurn，防止租约失效后永久卡死 CANCELLING
                await agentTurnRepository.markCancelled(tx, ctx.tenantId, childTurnId, now);
                await agentThreadRepository.updateActiveTurn(tx, ctx.tenantId, childTurn.threadId as AgentThreadId, null);
                await agentLedgerRepository.applyMutation(tx, ctx.tenantId, {
                  entryId: dlg.id as AgentLedgerEntryId,
                  status: 'CANCELLED',
                  resultJson: { reason: reason ?? 'PARENT_CANCELLED', cancelledAt: now.toISOString() },
                  now,
                });
              }
              cascadedChildTurnIds.push(childTurnId);
            }
          }
        }

        const activeHands = await agentLedgerRepository.listActiveHandsByTurn(tx, ctx.tenantId, turnId);
        if (activeHands.length > 0) {
          const verifyDeadline = new Date(now.getTime() + WAIT_DEFAULT_DEADLINE_MS.CANCEL_VERIFY_TIMEOUT_MS);
          await agentTurnRepository.markCancelling(tx, ctx.tenantId, turnId, now);
          await agentLedgerRepository.tightenHandsDeadlinesForCancel(tx, ctx.tenantId, turnId, verifyDeadline, now);
          const lastSeq = await appendTurnStateInTx(tx, ctx, sessionId, threadId, turnId, {
            turnId,
            threadId,
            status: 'CANCELLING',
            deadlineAt: verifyDeadline.toISOString(),
          });
          return {
            sessionId,
            threadId,
            turnStatus: 'CANCELLING' as const,
            cancelledApprovals: 0,
            expiredAuthRequests: 0,
            skippedAsyncDelegations,
            cascadedChildTurnIds,
            handsToCancel: activeHands,
            holdsToRelease: [],
            lastSeq,
          };
        }

        const cancelledApprovalIds = await hitlApprovalRepository.cancelPendingByTurnIdReturningIds(
          tx,
          ctx.tenantId,
          turnId,
          now,
        );
        if (cancelledApprovalIds.length > 0) {
          await wecomNurtureRepository.cancelPendingDraftsByApprovalIdsInTx(
            tx,
            ctx.tenantId,
            cancelledApprovalIds,
            now,
          );
        }
        const cancelledApprovals = cancelledApprovalIds.length;
        const expiredAuthRequests = await capabilityAuthRequestRepository.expirePendingByTurnId(
          tx,
          ctx.tenantId,
          turnId,
          now,
        );
        const holdsToRelease = await agentLedgerRepository.cancelWaitingByTurnId(tx, ctx.tenantId, turnId, now);
        await agentTurnRepository.markCancelled(tx, ctx.tenantId, turnId, now);
        // 同步清空 thread.active_turn_id，防止后续 retryFailedTurn 永久报 409 THREAD_BUSY
        await agentThreadRepository.updateActiveTurn(tx, ctx.tenantId, threadId, null);
        const lastSeq = await appendTurnStateInTx(tx, ctx, sessionId, threadId, turnId, {
          turnId,
          threadId,
          status: 'CANCELLED',
          removedFromQueue: turn.status === 'QUEUED',
        });
        return {
          sessionId,
          threadId,
          turnStatus: 'CANCELLED' as const,
          cancelledApprovals,
          expiredAuthRequests,
          skippedAsyncDelegations,
          cascadedChildTurnIds,
          handsToCancel: [],
          holdsToRelease,
          lastSeq,
        };
      });

      await notifyCommitted(ctx, txRes.sessionId, txRes.lastSeq);
      // 事务外：即时广播中断 + 级联通知在途 SYNC_WAIT 子任务 + 幂等释放 Hold + 异步下发 Hands cancelExecution
      await coordinator.publishTurnControl(ctx.tenantId, turnId, { action: 'CANCEL', reason }).catch(() => {});
      for (const childId of txRes.cascadedChildTurnIds) {
        await coordinator.publishTurnControl(ctx.tenantId, childId, { action: 'CANCEL', reason: reason ?? 'PARENT_CANCELLED' }).catch(() => {});
      }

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
                const sigOut = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
                  const sigRes = await agentSignalRepository.signalTurn(tx, ctx.tenantId, {
                    signalKey: entry.signalKey!,
                    idempotencyKey: `cancel_sync:${entry.id}:${cancelResult.status}`,
                    targetStatus: isDone ? 'COMPLETED' : 'CANCELLED',
                    resultJson: isDone
                      ? { ok: true, output: cancelResult.output ?? '' }
                      : { ok: false, errorCode: 'USER_CANCELLED' },
                  });
                  let seq: number | null = null;
                  if (sigRes.applied && sigRes.sessionId && sigRes.threadId && sigRes.turnId && sigRes.turnStatus) {
                    seq = await appendTurnStateInTx(tx, ctx, sigRes.sessionId, sigRes.threadId, sigRes.turnId, {
                      turnId: sigRes.turnId,
                      threadId: sigRes.threadId,
                      status: sigRes.turnStatus,
                    });
                  }
                  return { sigRes, seq };
                });
                applied = sigOut.sigRes.applied;
                if (sigOut.seq !== null && sigOut.sigRes.sessionId) {
                  await notifyCommitted(ctx, sigOut.sigRes.sessionId, sigOut.seq);
                }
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
        skippedAsyncDelegations: txRes.skippedAsyncDelegations,
      };
    },

    async editQueuedTurn(
      ctx: TenantContext,
      turnId: AgentTurnId,
      input: { readonly text: string; readonly fileIds?: readonly FileId[] },
    ): Promise<{ readonly turnId: AgentTurnId; readonly turnStatus: 'QUEUED'; readonly updatedAt: string }> {
      const fileIds = input.fileIds ?? [];
      if (input.text.trim().length === 0 && fileIds.length === 0) {
        throw AppError.validation({ text: ['编辑后的消息内容与附件不能同时为空'] });
      }
      // 事务外预先读取会话以执行附件归属与模态强校验（防止在事务内调用外部缓存/Redis）
      if (fileIds.length > 0) {
        const preCheck = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const turn = await agentTurnRepository.findById(tx, ctx.tenantId, turnId);
          if (!turn) return null;
          const session = await agentSessionRepository.findById(tx, ctx.tenantId, turn.sessionId as SessionId);
          return session ? { turn, session } : null;
        });
        if (!preCheck) throw AppError.notFound('任务或会话不存在');
        await assertTurnFilesCompatibleWithPolicy(ctx, preCheck.session, fileIds);
      }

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
        const sessionId = turn.sessionId as SessionId;
        const threadId = turn.threadId as AgentThreadId;
        const lastSeq = await appendTurnStateInTx(tx, ctx, sessionId, threadId, turnId, {
          turnId,
          threadId,
          status: 'QUEUED',
          queuedItem: toQueuedTurnViewDto(edited, true),
        });
        return { edited, sessionId, lastSeq };
      });
      await notifyCommitted(ctx, updated.sessionId, updated.lastSeq);
      return { turnId, turnStatus: 'QUEUED', updatedAt: updated.edited.updatedAt.toISOString() };
    },

    async withdrawQueuedTurn(
      ctx: TenantContext,
      turnId: AgentTurnId,
    ): Promise<{ readonly turnId: AgentTurnId; readonly turnStatus: 'CANCELLED' }> {
      const now = new Date();
      const txOut = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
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
        const sessionId = turn.sessionId as SessionId;
        const threadId = turn.threadId as AgentThreadId;
        const lastSeq = await appendTurnStateInTx(tx, ctx, sessionId, threadId, turnId, {
          turnId,
          threadId,
          status: 'CANCELLED',
          removedFromQueue: true,
        });
        return { sessionId, lastSeq };
      });
      await notifyCommitted(ctx, txOut.sessionId, txOut.lastSeq);
      return { turnId, turnStatus: 'CANCELLED' };
    },

    /** 失败 Turn 原位重试：最前置积分余额预检 + 模态策略复检 + 事务内锁 Thread 重置为 QUEUED（不产生重复用户气泡） */
    async retryFailedTurn(
      ctx: TenantContext,
      turnId: AgentTurnId,
    ): Promise<{ readonly turnId: AgentTurnId; readonly status: 'QUEUED' }> {
      // ① 最前置积分余额只读预检
      if (deps.creditQueryPort) {
        const balance = await deps.creditQueryPort.getAccountSummary(ctx);
        if (balance.status === 'FROZEN') {
          throw AppError.of({
            code: 'CREDIT_ACCOUNT_FROZEN',
            httpStatus: 403,
            message: '积分账户已冻结，暂无法重试对话',
          });
        }
        if (balance.signedNetAvailablePoints <= 0) {
          throw AppError.insufficientCredits('算力积分不足，请先充值后再重试');
        }
      }

      // ② 读取 Turn 与 Session，校验权限、FAILED 状态及附件模态契约
      const loaded = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const turn = await agentTurnRepository.findById(tx, ctx.tenantId, turnId);
        if (!turn) return null;
        const session = await agentSessionRepository.findById(tx, ctx.tenantId, turn.sessionId as SessionId);
        return session ? { turn, session } : null;
      });
      if (!loaded) {
        throw AppError.of({ code: 'AGENT_TURN_NOT_FOUND', httpStatus: 404, message: '未找到对应的对话轮次' });
      }
      assertTurnOperatorPermission({
        ctx,
        turnTriggeredBy: loaded.turn.triggeredBy,
        sessionVisibilityScope: loaded.session.visibilityScope,
        sessionStoreId: loaded.session.storeId,
      });
      if (loaded.turn.status !== 'FAILED') {
        throw AppError.of({
          code: 'TURN_NOT_RETRYABLE',
          httpStatus: 409,
          message: '仅失败状态的轮次支持原位重试',
        });
      }

      const fileIds = [
        ...new Set(loaded.turn.inputSegmentsJson.flatMap((seg) => seg.fileIds ?? [])),
      ] as FileId[];
      if (fileIds.length > 0) {
        await assertTurnFilesCompatibleWithPolicy(ctx, loaded.session, fileIds);
      }

      // ③ 单租户事务内锁 Thread 并原位重置为 QUEUED（复用原 turnId 与 user/message）
      const now = new Date();
      const sessionId = loaded.turn.sessionId as SessionId;
      const threadId = loaded.turn.threadId as AgentThreadId;
      const lastSeq = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const thread = await agentThreadRepository.lockByIdForUpdate(tx, ctx.tenantId, threadId, sessionId);
        if (!thread) {
          throw AppError.of({ code: 'AGENT_THREAD_NOT_FOUND', httpStatus: 404, message: '对话线程不存在' });
        }
        if (thread.activeTurnId) {
          throw AppError.of({
            code: 'THREAD_BUSY',
            httpStatus: 409,
            message: '当前会话有正在执行的任务，请稍后重试',
          });
        }
        await agentTurnRepository.resetFailedTurnToQueued(tx, ctx.tenantId, {
          turnId,
          threadId,
          now,
        });
        return appendTurnStateInTx(tx, ctx, sessionId, threadId, turnId, {
          turnId,
          threadId,
          status: 'QUEUED',
        });
      });

      await notifyCommitted(ctx, sessionId, lastSeq);
      await coordinator.publishTurnWake(turnId);
      return { turnId, status: 'QUEUED' };
    },
  };
}

export type AgentTurnControlService = ReturnType<typeof createAgentTurnControlService>;
