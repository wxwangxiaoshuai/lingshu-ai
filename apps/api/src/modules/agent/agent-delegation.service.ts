import { projectMerchantTaskGraph } from '@lingshu/agent-runtime';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import {
  agentLedgerRepository,
  agentSessionRepository,
  agentSignalRepository,
  agentTaskGraphRepository,
  agentThreadRepository,
  agentTurnRepository,
  canReadAgentSession,
  canWriteAgentSession,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { RedisHandle } from '@lingshu/redis';
import {
  AGENT_DELEGATION_INVARIANTS,
  AppError,
  RedisKeys,
  SignalKeys,
  type AgentLedgerEntryId,
  type AgentThreadId,
  type AgentTurnId,
  type MerchantTaskGraphDto,
  type SessionId,
  type TenantContext,
} from '@lingshu/shared';

/** 商家端协同任务（TaskGraph 查询、单点补跑重试、单点取消）服务 */
export function createAgentDelegationService(deps: {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly creditQueryPort?: CreditQueryPort;
}) {
  return {
    async getTurnTaskGraph(
      ctx: TenantContext,
      sessionId: SessionId,
      turnId: AgentTurnId,
    ): Promise<MerchantTaskGraphDto> {
      const bundle = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const session = await agentSessionRepository.findById(tx, ctx.tenantId, sessionId);
        if (!session) {
          throw AppError.of({ code: 'AGENT_SESSION_NOT_FOUND', httpStatus: 404, message: '会话不存在' });
        }
        const actor = { userId: ctx.userId, role: ctx.role, storeId: ctx.storeId };
        if (!canReadAgentSession(session, actor)) {
          throw AppError.of({ code: 'AUTH_FORBIDDEN', httpStatus: 403, message: '无权查看该会话协同进度' });
        }
        return agentTaskGraphRepository.queryTurnTaskGraph(tx, ctx.tenantId, sessionId, turnId);
      });

      return projectMerchantTaskGraph(bundle, { sessionId, turnId });
    },

    /** DIRECT_API: delegation.retry 补跑单条失败/超时/已取消子任务（积分预检最前置，不修改已完结父 Turn） */
    async retryDelegation(
      ctx: TenantContext,
      delegationId: string,
      idempotencyKey: string,
    ): Promise<{ readonly delegationId: string; readonly retryTurnId: AgentTurnId; readonly status: 'QUEUED' }> {
      if (deps.creditQueryPort) {
        const bal = await deps.creditQueryPort.getAccountSummary(ctx);
        if (bal.availablePoints < AGENT_DELEGATION_INVARIANTS.MIN_CHILD_ESTIMATE_CREDITS) {
          throw AppError.of({
            code: 'BILLING_INSUFFICIENT_CREDITS',
            httpStatus: 402,
            message: '当前可用积分不足以重新执行该协同子任务，请先充值积分',
          });
        }
      }

      const now = new Date();
      const res = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const entry = await agentLedgerRepository.findDelegationByDelegationId(tx, ctx.tenantId, delegationId);
        if (!entry) {
          throw AppError.of({ code: 'AGENT_DELEGATION_NOT_FOUND', httpStatus: 404, message: '协同子任务不存在' });
        }
        const session = await agentSessionRepository.findById(tx, ctx.tenantId, entry.sessionId as SessionId);
        const actor = { userId: ctx.userId, role: ctx.role, storeId: ctx.storeId };
        if (!session || !canWriteAgentSession(session, actor)) {
          throw AppError.of({ code: 'AUTH_FORBIDDEN', httpStatus: 403, message: '无权操作该会话的协同任务' });
        }
        if (entry.status !== 'FAILED' && entry.status !== 'CANCELLED') {
          throw AppError.of({
            code: 'AGENT_DELEGATION_INVALID_STATE',
            httpStatus: 422,
            message: '仅执行失败或已取消的协同子任务支持重试',
          });
        }

        const inp = (entry.inputJson ?? {}) as Record<string, unknown>;
        const childThreadId = inp.childThreadId as AgentThreadId | undefined;
        const childThread = childThreadId
          ? await agentThreadRepository.findById(tx, ctx.tenantId, childThreadId)
          : null;
        if (!childThread) {
          throw AppError.of({ code: 'AGENT_DELEGATION_NOT_FOUND', httpStatus: 404, message: '子任务分支不存在' });
        }

        const receipt = await agentTurnRepository.intakeMessage(tx, ctx.tenantId, {
          sessionId: entry.sessionId as SessionId,
          thread: childThread,
          triggeredBy: ctx.userId,
          actorRole: ctx.role,
          storeId: ctx.storeId ?? null,
          traceId: ctx.traceId,
          clientRequestId: `dlg_retry:${delegationId}:${idempotencyKey}`,
          content: `【补跑协同任务】${String(inp.goal ?? '重新执行该子任务')}`,
          fileIds: [],
          executionOptions: {
            delegationId,
            retryOfDelegationId: delegationId,
            delegationMode: 'ASYNC_DELEGATE',
            ...(ctx.traceparent ? { traceparent: ctx.traceparent } : {}),
          },
          now,
        });

        await agentLedgerRepository.applyMutation(tx, ctx.tenantId, {
          entryId: entry.id as AgentLedgerEntryId,
          status: 'DISPATCHED',
          now,
        });

        return { retryTurnId: receipt.turnId };
      });

      await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), res.retryTurnId).catch(() => {});
      return { delegationId, retryTurnId: res.retryTurnId, status: 'QUEUED' };
    },

    /** DIRECT_API: delegation.cancel 单点取消在途子任务 */
    async cancelDelegation(
      ctx: TenantContext,
      delegationId: string,
      idempotencyKey: string,
      reason?: string,
    ): Promise<{ readonly delegationId: string; readonly turnStatus: string }> {
      const now = new Date();
      const res = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const entry = await agentLedgerRepository.findDelegationByDelegationId(tx, ctx.tenantId, delegationId);
        if (!entry) {
          throw AppError.of({ code: 'AGENT_DELEGATION_NOT_FOUND', httpStatus: 404, message: '协同子任务不存在' });
        }
        const session = await agentSessionRepository.findById(tx, ctx.tenantId, entry.sessionId as SessionId);
        const actor = { userId: ctx.userId, role: ctx.role, storeId: ctx.storeId };
        if (!session || !canWriteAgentSession(session, actor)) {
          throw AppError.of({ code: 'AUTH_FORBIDDEN', httpStatus: 403, message: '无权取消该会话的协同任务' });
        }

        const inp = (entry.inputJson ?? {}) as Record<string, unknown>;
        const childTurnId = inp.childTurnId as AgentTurnId | undefined;
        let nextTurnStatus = 'CANCELLED';
        let needCtrlCancel = false;
        if (childTurnId) {
          const childTurn = await agentTurnRepository.findByIdForUpdate(tx, ctx.tenantId, childTurnId);
          if (childTurn) {
            if (childTurn.status === 'QUEUED' || childTurn.status === 'WAITING' || childTurn.status === 'PAUSED') {
              await agentTurnRepository.markCancelled(tx, ctx.tenantId, childTurnId, now);
              nextTurnStatus = 'CANCELLED';
            } else if (childTurn.status === 'RUNNING') {
              await agentTurnRepository.markCancelling(tx, ctx.tenantId, childTurnId, now);
              nextTurnStatus = 'CANCELLING';
              needCtrlCancel = true;
            } else {
              nextTurnStatus = childTurn.status;
            }
          }
        }

        let wakeTurnId: AgentTurnId | undefined;
        if (inp.mode === 'SYNC_WAIT' && entry.signalKey) {
          const sig = await agentSignalRepository.signalTurn(tx, ctx.tenantId, {
            signalKey: entry.signalKey || SignalKeys.subagent(delegationId),
            idempotencyKey: `dlg_cancel:${delegationId}:${idempotencyKey}`,
            targetStatus: 'CANCELLED',
            resultJson: { ok: false, errorCode: 'USER_ABORTED', summary: reason ?? '商家手动取消该协同子任务' },
            now,
          });
          if (sig.shouldPublishWake) wakeTurnId = sig.turnId;
        } else {
          await agentLedgerRepository.applyMutation(tx, ctx.tenantId, {
            entryId: entry.id as AgentLedgerEntryId,
            status: 'CANCELLED',
            resultJson: { ok: false, errorCode: 'USER_ABORTED', summary: reason ?? '商家手动取消该协同子任务' },
            now,
          });
        }

        return { childTurnId, nextTurnStatus, needCtrlCancel, wakeTurnId };
      });

      if (res.needCtrlCancel && res.childTurnId) {
        await deps.redis
          .publish(
            RedisKeys.agentTurnControlChannel(ctx.tenantId, res.childTurnId),
            JSON.stringify({ action: 'CANCEL', reason: reason ?? 'USER_ABORTED' }),
          )
          .catch(() => {});
      }
      if (res.wakeTurnId) {
        await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), res.wakeTurnId).catch(() => {});
      }

      return { delegationId, turnStatus: res.nextTurnStatus };
    },
  };
}

export type AgentDelegationService = ReturnType<typeof createAgentDelegationService>;
