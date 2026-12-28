import type { DistributedLockPort } from '@lingshu/redis';
import {
  wecomActionJobRepository,
  wecomConnectionRepository,
  wecomIdentityRepository,
  wecomSessionRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  JOB_QUEUES,
  ASYNC_WORKLOAD_JOB_NAMES,
  IdFactory,
  WECOM_STANDARD_COPY,
  type JobQueuePort,
  type Logger,
  type TenantContext,
  type WecomSessionHostState,
  type WecomSessionId,
} from '@lingshu/shared';
import { pushLeadBroadcastAlertsInTx, resolveLeadAlertRecipients } from '../../lead/lead-broadcast-helper.js';
import type { WecomGatewayPort } from '../ports.js';
import type { createWecomConnectionService } from './wecom-connection.service.js';

const TWO_HOURS_MS = 2 * 60 * 60_000;
const FIFTEEN_MINUTES_MS = 15 * 60_000;

async function runWithBoundedConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let idx = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const current = items[idx++]!;
      await worker(current);
    }
  });
  await Promise.all(runners);
}

export interface WecomHandoffMuteServiceDeps {
  readonly db: LingShuDb;
  readonly lock: DistributedLockPort;
  readonly gateway: WecomGatewayPort;
  readonly connectionService: ReturnType<typeof createWecomConnectionService>;
  readonly jobQueue: JobQueuePort;
  readonly logger: Logger;
}

/**
 * 企微转人工与 2 小时顺延静音状态机服务（FR-07 / P0-4 / P1-7 / P1-8）：
 * - 转人工同步调 kf/service_state/trans(2/3) + 本地 2h 静音 + 企微应用消息 + 946 pushLeadBroadcastAlertsInTx；
 * - service_state_retry 实时读取当前 host_state 推导方向，绝不按历史入参盲覆盖；
 * - sweepMuteExpiryBatch 经系统锁 autoRenew + PlatformTx LIMIT 100 + 有界并发 5 + 单会话短锁 + 版本冲突反向补偿。
 */
export function createWecomHandoffMuteService(deps: WecomHandoffMuteServiceDeps) {
  return {
    async triggerHandoffToHuman(
      ctx: TenantContext,
      input: {
        readonly sessionId: WecomSessionId;
        readonly reason: string;
        readonly triggerSource: 'KEYWORD_L0' | 'CREDIT_EXHAUSTED' | 'AI_OR_COMPLIANCE' | 'MANUAL_TAKEOVER';
        readonly suggestedReplyText?: string | null;
      },
    ): Promise<void> {
      const now = new Date();
      const mutedUntil = new Date(now.getTime() + TWO_HOURS_MS);
      const nextHostState = input.triggerSource === 'MANUAL_TAKEOVER' ? 'HUMAN_ACTIVE' : 'PENDING_HUMAN';

      const ctxData = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const session = await wecomSessionRepository.lockById(tx, ctx.tenantId, input.sessionId);
        if (!session) throw AppError.of({ code: 'WECOM_SESSION_NOT_FOUND', httpStatus: 404, message: '未找到会话' });
        const connCtx = await deps.connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId);
        const kf = session.kfAccountId
          ? await wecomConnectionRepository.findKfAccountById(tx, ctx.tenantId, session.kfAccountId)
          : null;
        const identity = await wecomIdentityRepository.findById(tx, ctx.tenantId, session.contactIdentityId);

        const targetServicer =
          session.assignedServicerWecomUserId ?? kf?.defaultServicerWecomUserId ?? null;
        const targetOfficialState: 2 | 3 = targetServicer ? 3 : 2;

        const updated = await wecomSessionRepository.applyHumanMute(tx, ctx.tenantId, {
          sessionId: session.id,
          hostState: nextHostState,
          mutedUntil,
          muteReason: input.reason,
          assignedServicerWecomUserId: targetServicer,
          officialServiceState: targetOfficialState,
          officialSyncPending: true,
          suggestedReplyText: input.suggestedReplyText ?? session.suggestedReplyText,
        });

        // 同事务登记 HANDOFF 触发标签任务（v1.4 §2.3.7：不等客服回复或官方重试）
        let readyTagJobId: import('@lingshu/shared').WecomActionJobId | null = null;
        if (identity) {
          const hasFriend = Boolean(identity.isFriend && identity.contactExternalUserId);
          const tagJob = await wecomActionJobRepository.createOrGet(tx, ctx.tenantId, {
            connectionId: session.connectionId,
            storeId: session.storeId,
            subjectId: identity.id,
            kind: 'TAG',
            sourceSeq: updated?.muteVersion ?? session.muteVersion + 1,
            idempotencyKey: `tag:handoff:${session.id}:${updated?.muteVersion ?? session.muteVersion + 1}`,
            status: hasFriend ? 'READY' : 'WAIT_FRIEND',
            nextRunAt: now,
          });
          if (hasFriend) readyTagJobId = tagJob.row.id;
        }

        // 946 管家播报（复用 resolveLeadAlertRecipients + pushLeadBroadcastAlertsInTx）
        if (input.triggerSource !== 'MANUAL_TAKEOVER') {
          const recipients = await resolveLeadAlertRecipients(tx, ctx.tenantId, session.storeId, null);
          if (recipients.length > 0) {
            await pushLeadBroadcastAlertsInTx(tx, ctx.tenantId, recipients, {
              broadcastId: IdFactory.proactiveBroadcastItem(),
              broadcastKind: 'THRESHOLD_ALERT',
              title: `私域待人工接管：${identity?.nickname ?? '微信客户'}`,
              timestampLabel: '刚刚',
              tone: 'warning',
              summaryText: `${input.reason}（已同步转入企微客服，AI 静音 2 小时）`,
              primaryNavPath: `/scrm?tab=hosting&sessionId=${session.id}`,
              primaryNavLabel: '去私域中心查看',
            });
          }
        }

        return {
          session,
          updatedMuteVersion: updated?.muteVersion ?? session.muteVersion + 1,
          readyTagJobId,
          connCtx,
          kf,
          identity,
          targetServicer,
          targetOfficialState,
        };
      });

      // P0-8：主动入队 READY TAG 任务
      if (ctxData.readyTagJobId) {
        await deps.jobQueue.enqueue(
          JOB_QUEUES.ASYNC_WORKLOAD,
          ASYNC_WORKLOAD_JOB_NAMES.WECOM_TAG,
          {
            traceId: ctx.traceId,
            tenantId: ctx.tenantId,
            idempotencyKey: `wecom:tag:${ctxData.readyTagJobId}`,
            deliveryId: IdFactory.trace(),
            triggerSource: 'event',
            payload: { actionJobId: ctxData.readyTagJobId },
          },
          { attempts: 3, backoffDelayMs: 3_000 },
        );
      }

      // 调用企微官方 kf/service_state/trans（失败则走 wecom.service_state_retry 异步补偿）
      if (ctxData.connCtx && ctxData.kf && ctxData.identity?.kfExternalUserId) {
        try {
          const res = await deps.gateway.transKfServiceState(
            ctx.tenantId,
            ctxData.connCtx.connection.id,
            ctxData.connCtx.creds,
            {
              openKfId: ctxData.kf.openKfId,
              externalUserId: ctxData.identity.kfExternalUserId,
              targetState: ctxData.targetOfficialState,
              servicerUserId: ctxData.targetServicer ?? undefined,
            },
          );
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            wecomSessionRepository.markOfficialSyncPending(tx, ctx.tenantId, input.sessionId, false, res.officialState),
          );
        } catch (err) {
          deps.logger.warn({ traceId: ctx.traceId, tenantId: ctx.tenantId, sessionId: input.sessionId, err }, '转人工同步企微状态失败，入队重试');
          await deps.jobQueue.enqueue(
            JOB_QUEUES.ASYNC_WORKLOAD,
            ASYNC_WORKLOAD_JOB_NAMES.WECOM_SERVICE_STATE_RETRY,
            {
              traceId: ctx.traceId,
              tenantId: ctx.tenantId,
              idempotencyKey: `wecom:state-retry:${input.sessionId}:v${ctxData.updatedMuteVersion}`,
              deliveryId: IdFactory.trace(),
              triggerSource: 'event',
              payload: { sessionId: input.sessionId },
            },
            { attempts: 3, backoffDelayMs: 3_000 },
          );
        }

        // 推送企微原生应用消息至手机（best-effort）
        if (ctxData.targetServicer && input.triggerSource !== 'MANUAL_TAKEOVER') {
          await deps.gateway
            .sendAppMessage(ctx.tenantId, ctxData.connCtx.connection.id, ctxData.connCtx.creds, {
              toWecomUserId: ctxData.targetServicer,
              content: `【畅营家私域待接管】客户「${ctxData.identity.nickname}」触发转人工：${input.reason}。请在企业微信「微信客服」中直接回复接管。`,
            })
            .catch((err) => deps.logger.warn({ err, sessionId: input.sessionId }, '转人工应用消息推送失败'));
        }
      }
    },

    /** 一键交回 AI 托管（P1-5：复用会话短锁 + 检查乐观锁返回值 + 并发冲突反向补偿） */
    async handbackToAi(ctx: TenantContext, sessionId: WecomSessionId): Promise<{ hostState: WecomSessionHostState }> {
      const sessionLease = await deps.lock.acquire({
        target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `wecom:session-state:${sessionId}` },
        ttlMs: 10_000,
      });
      if (!sessionLease) {
        throw AppError.of({
          code: 'RESOURCE_CONFLICT',
          httpStatus: 409,
          message: '当前会话正在切换托管状态，请稍后重试',
        });
      }

      try {
        const ctxData = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const session = await wecomSessionRepository.findById(tx, ctx.tenantId, sessionId);
          if (!session) throw AppError.of({ code: 'WECOM_SESSION_NOT_FOUND', httpStatus: 404, message: '未找到会话' });
          if (ctx.role !== 'tenant_owner' && ctx.storeId && ctx.storeId !== session.storeId) {
            throw AppError.forbidden('仅允许操作本门店的私域会话');
          }
          const connCtx = await deps.connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId);
          const kf = session.kfAccountId
            ? await wecomConnectionRepository.findKfAccountById(tx, ctx.tenantId, session.kfAccountId)
            : null;
          const identity = await wecomIdentityRepository.findById(tx, ctx.tenantId, session.contactIdentityId);
          return { session, connCtx, kf, identity };
        });

        let officialState: 0 | 1 | 2 | 3 | 4 = 1;
        if (ctxData.connCtx && ctxData.kf && ctxData.identity?.kfExternalUserId) {
          const res = await deps.gateway.transKfServiceState(
            ctx.tenantId,
            ctxData.connCtx.connection.id,
            ctxData.connCtx.creds,
            {
              openKfId: ctxData.kf.openKfId,
              externalUserId: ctxData.identity.kfExternalUserId,
              targetState: 1,
            },
          );
          officialState = res.officialState;
        }

        const nextHostState: WecomSessionHostState = officialState === 4 ? 'CLOSED' : 'AI_HOSTED';
        const outcome = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const applied = await wecomSessionRepository.applyMuteExpiryTransition(tx, ctx.tenantId, {
            sessionId,
            expectedMuteVersion: ctxData.session.muteVersion,
            nextHostState,
            officialServiceState: officialState,
          });
          if (applied) return { kind: 'APPLIED' as const, hostState: nextHostState };

          const latest = await wecomSessionRepository.lockById(tx, ctx.tenantId, sessionId);
          if (latest && (latest.hostState === 'HUMAN_ACTIVE' || latest.hostState === 'PENDING_HUMAN')) {
            await wecomSessionRepository.markOfficialSyncPending(tx, ctx.tenantId, sessionId, true);
            return {
              kind: 'NEEDS_REVERSE_COMPENSATE' as const,
              hostState: latest.hostState,
              muteVersion: latest.muteVersion,
            };
          }
          return { kind: 'CONFLICT' as const, hostState: latest?.hostState ?? nextHostState };
        });

        if (outcome.kind === 'NEEDS_REVERSE_COMPENSATE') {
          await deps.jobQueue.enqueue(
            JOB_QUEUES.ASYNC_WORKLOAD,
            ASYNC_WORKLOAD_JOB_NAMES.WECOM_SERVICE_STATE_RETRY,
            {
              traceId: ctx.traceId,
              tenantId: ctx.tenantId,
              idempotencyKey: `wecom:reverse-comp:${sessionId}:v${outcome.muteVersion}`,
              deliveryId: IdFactory.trace(),
              triggerSource: 'event',
              payload: { sessionId },
            },
            { attempts: 3, backoffDelayMs: 3_000 },
          );
          return { hostState: outcome.hostState };
        }
        return { hostState: outcome.hostState };
      } finally {
        await sessionLease.release().catch(() => undefined);
      }
    },

    /** 实时态推导补偿（P1-7：绝不按历史入参盲覆盖，按当前 host_state 推导目标状态） */
    async retryServiceStateSync(ctx: TenantContext, sessionId: WecomSessionId): Promise<void> {
      const data = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const session = await wecomSessionRepository.findById(tx, ctx.tenantId, sessionId);
        if (!session || !session.officialSyncPending) return null;
        const connCtx = await deps.connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId);
        const kf = session.kfAccountId
          ? await wecomConnectionRepository.findKfAccountById(tx, ctx.tenantId, session.kfAccountId)
          : null;
        const identity = await wecomIdentityRepository.findById(tx, ctx.tenantId, session.contactIdentityId);
        return { session, connCtx, kf, identity };
      });
      if (!data || !data.connCtx || !data.kf || !data.identity?.kfExternalUserId) return;

      const targetState: 1 | 2 | 3 =
        data.session.hostState === 'AI_HOSTED'
          ? 1
          : data.session.assignedServicerWecomUserId
            ? 3
            : 2;

      const res = await deps.gateway.transKfServiceState(
        ctx.tenantId,
        data.connCtx.connection.id,
        data.connCtx.creds,
        {
          openKfId: data.kf.openKfId,
          externalUserId: data.identity.kfExternalUserId,
          targetState,
          servicerUserId: targetState === 3 ? data.session.assignedServicerWecomUserId ?? undefined : undefined,
        },
      );
      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomSessionRepository.markOfficialSyncPending(tx, ctx.tenantId, sessionId, false, res.officialState),
      );
    },

    /** 每分钟巡检：到期前 15 分钟发 COPY-03 提醒 + 已到期恢复 AI（系统锁 + LIMIT 100 + 单会话短锁 + 反向补偿） */
    async sweepMuteExpiryBatch(now = new Date()): Promise<void> {
      const sweepLease = await deps.lock.acquire({
        target: { scope: 'system', resource: 'wecom:mute-expiry-sweep' },
        ttlMs: 45_000,
        autoRenew: true,
        maxDurationMs: 120_000,
      });
      if (!sweepLease) return;

      try {
        const remindTargets = await withPlatformAdminTransaction(deps.db, (tx) =>
          wecomSessionRepository.listPendingMuteRemindersPlatform(tx, now, FIFTEEN_MINUTES_MS, 100),
        );
        await runWithBoundedConcurrency(remindTargets, 5, async (item) => {
          try {
            if (!item.assignedServicerWecomUserId) return;
            const marked = await withTenantTransaction(deps.db, item.tenantId, (tx) =>
              wecomSessionRepository.markMuteRemindSentAtomically(tx, item.tenantId, item.id, item.muteVersion, now),
            );
            if (!marked) return;
            const connCtx = await withTenantTransaction(deps.db, item.tenantId, (tx) =>
              deps.connectionService.getActiveConnectionWithCreds(tx, item.tenantId),
            );
            if (!connCtx) return;
            await deps.gateway.sendAppMessage(item.tenantId, connCtx.connection.id, connCtx.creds, {
              toWecomUserId: item.assignedServicerWecomUserId,
              content: WECOM_STANDARD_COPY.COPY_03_MUTE_REMIND(item.customerNickname),
            });
          } catch (err) {
            deps.logger.warn({ tenantId: item.tenantId, sessionId: item.id, err }, '静音到期提醒单条失败跳过');
          }
        });

        const expiredTargets = await withPlatformAdminTransaction(deps.db, (tx) =>
          wecomSessionRepository.listExpiredMutedSessionsPlatform(tx, now, 100),
        );
        await runWithBoundedConcurrency(expiredTargets, 5, async (item) => {
          try {
            const sessionLease = await deps.lock.acquire({
              target: { scope: 'tenant', tenantId: item.tenantId, resource: `wecom:session-state:${item.id}` },
              ttlMs: 10_000,
            });
            if (!sessionLease) return;
            try {
              const fresh = await withTenantTransaction(deps.db, item.tenantId, (tx) =>
                wecomSessionRepository.findById(tx, item.tenantId, item.id),
              );
              if (!fresh || fresh.muteVersion !== item.muteVersion || !fresh.mutedUntil || fresh.mutedUntil > now) {
                return;
              }
              const connCtx = await withTenantTransaction(deps.db, item.tenantId, (tx) =>
                deps.connectionService.getActiveConnectionWithCreds(tx, item.tenantId),
              );
              let officialState: 0 | 1 | 2 | 3 | 4 = 1;
              if (connCtx && item.openKfId && item.kfExternalUserId) {
                const transRes = await deps.gateway.transKfServiceState(
                  item.tenantId,
                  connCtx.connection.id,
                  connCtx.creds,
                  { openKfId: item.openKfId, externalUserId: item.kfExternalUserId, targetState: 1, timeoutMs: 5_000 },
                );
                officialState = transRes.officialState;
              }

              const outcome = await withTenantTransaction(deps.db, item.tenantId, async (tx) => {
                const nextHostState: WecomSessionHostState = officialState === 4 ? 'CLOSED' : 'AI_HOSTED';
                const applied = await wecomSessionRepository.applyMuteExpiryTransition(tx, item.tenantId, {
                  sessionId: item.id,
                  expectedMuteVersion: item.muteVersion,
                  nextHostState,
                  officialServiceState: officialState === 4 ? 4 : 1,
                });
                if (applied) return 'APPLIED' as const;

                const latest = await wecomSessionRepository.lockById(tx, item.tenantId, item.id);
                if (latest && (latest.hostState === 'HUMAN_ACTIVE' || latest.hostState === 'PENDING_HUMAN')) {
                  await wecomSessionRepository.markOfficialSyncPending(tx, item.tenantId, item.id, true);
                  return 'NEEDS_REVERSE_COMPENSATE' as const;
                }
                return 'IGNORED' as const;
              });

              if (outcome === 'NEEDS_REVERSE_COMPENSATE') {
                await deps.jobQueue.enqueue(
                  JOB_QUEUES.ASYNC_WORKLOAD,
                  ASYNC_WORKLOAD_JOB_NAMES.WECOM_SERVICE_STATE_RETRY,
                  {
                    traceId: IdFactory.trace(),
                    tenantId: item.tenantId,
                    idempotencyKey: `wecom:reverse-comp:${item.id}:v${item.muteVersion}`,
                    deliveryId: IdFactory.trace(),
                    triggerSource: 'schedule',
                    payload: { sessionId: item.id },
                  },
                  { attempts: 3, backoffDelayMs: 3_000 },
                );
              }
            } finally {
              await sessionLease.release();
            }
          } catch (err) {
            deps.logger.warn({ tenantId: item.tenantId, sessionId: item.id, err }, '静音到期恢复单条失败跳过');
          }
        });
      } finally {
        await sweepLease.release();
      }
    },
  };
}
