import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import { agentRunRepository, hitlApprovalRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import {
  coalesceQueuedMessages,
  type AgentRunExecutor,
  type ExecuteAgentRunResult,
  type RedisAgentCoordinator,
} from '@lingshu/agent-runtime';
import type { RedisHandle } from '@lingshu/redis';
import {
  AppError,
  IdFactory,
  RedisKeys,
  resolveHarnessRunPolicy,
  SseEvent,
  type Logger,
  type TenantContext,
} from '@lingshu/shared';
import type { AgentWorkerEnv } from './config/env.js';
import type { InFlightRegistry } from './in-flight-registry.js';
import type { RunDispatchPayload } from './internal-server.js';

export interface RunSchedulerDeps {
  readonly env: AgentWorkerEnv;
  readonly db: LingShuDb;
  readonly pubsub: RedisHandle['client'];
  readonly coordinator: RedisAgentCoordinator;
  readonly executor: AgentRunExecutor;
  readonly inFlight: InFlightRegistry;
  readonly creditQueryPort?: CreditQueryPort;
  readonly logger: Logger;
}

/** H-07：规范化 SSE 终态帧——COMPLETED / USER_ABORTED / HITL_SUSPENDED 发 done，其余异常终态发 SseEvent.error */
function buildTerminalSseEvent(
  payload: RunDispatchPayload,
  result: ExecuteAgentRunResult,
  nextRunId?: string,
): Omit<SseEvent, 'id'> {
  if (
    result.turnEndReason === 'COMPLETED' ||
    result.turnEndReason === 'USER_ABORTED' ||
    result.turnEndReason === 'HITL_SUSPENDED' ||
    result.turnEndReason === 'AUTH_SUSPENDED'
  ) {
    return {
      event: 'done',
      data: {
        runId: payload.runId,
        turnEndReason: result.turnEndReason,
        usagePoints: result.consumedCredits,
        ...(result.authRequestId ? { authRequestId: result.authRequestId } : {}),
        ...(nextRunId ? { nextRunId } : {}),
      },
    };
  }
  const err = result.appError ?? AppError.internal();
  const evt = SseEvent.error('0-0', err, payload.traceId);
  return { event: evt.event, data: evt.data };
}

/** 构造 Worker 调度与 COALESCE_NEXT 收尾执行器（含 H-04 兜底释锁/error 帧、H-07 终态规范、H-12 续跑积分预检） */
export function createAgentRunScheduler(deps: RunSchedulerDeps) {
  const { env, db, pubsub, coordinator, executor, inFlight, logger } = deps;

  async function forwardNextRunDuringDrain(nextPayload: RunDispatchPayload): Promise<boolean> {
    try {
      const targetUrl = `${env.AGENT_WORKER_INTERNAL_URL.replace(/\/+$/, '')}/internal/runs/dispatch`;
      const res = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-internal-token': env.AGENT_INTERNAL_TOKEN,
        },
        body: JSON.stringify(nextPayload),
        signal: AbortSignal.timeout(5_000),
      });
      return res.status === 202;
    } catch (err) {
      logger.warn({ err, runId: nextPayload.runId }, '停机排空期间转派 nextRunId 失败');
      return false;
    }
  }

  async function emitEvent(tenantId: RunDispatchPayload['tenantId'], runId: RunDispatchPayload['runId'], event: Omit<SseEvent, 'id'>) {
    await coordinator.appendStreamEvent({
      tenantId,
      runId,
      event,
      maxLen: env.AGENT_STREAM_MAXLEN,
      ttlSeconds: env.AGENT_STREAM_TTL_SECONDS,
    });
  }

  function scheduleRun(payload: RunDispatchPayload): void {
    const abortController = new AbortController();
    const cancelChannel = RedisKeys.agentRunCancelChannel(payload.tenantId, payload.runId);

    const onPubSubMessage = (channel: string, message: string) => {
      if (channel === cancelChannel) {
        abortController.abort(message === 'ADMIN_KILLED' ? 'ADMIN_KILLED' : 'USER_ABORTED');
      }
    };

    const donePromise = (async () => {
      await pubsub.subscribe(cancelChannel).catch(() => {});
      pubsub.on('message', onPubSubMessage);

      try {
        const ctx: TenantContext = {
          traceId: payload.traceId,
          tenantId: payload.tenantId,
          storeId: payload.storeId,
          userId: payload.userId,
          role: payload.role,
          ...(payload.entitlements ? { entitlements: payload.entitlements } : {}),
        };

        const result = await executor.executeRun({
          ctx,
          sessionId: payload.sessionId,
          runId: payload.runId,
          agentCode: payload.agentCode,
          presetVersion: payload.presetVersion,
          userText: payload.userText,
          fileIds: payload.fileIds,
          selectedConnectorIds: payload.selectedConnectorIds,
          selectedSkillCodes: payload.selectedSkillCodes,
          a2uiAction: payload.a2uiAction,
          resumeContext: payload.resumeContext,
          authResumeContext: payload.authResumeContext as never,
          policy: payload.policy,
          streamTtlSeconds: env.AGENT_STREAM_TTL_SECONDS,
          streamMaxLen: env.AGENT_STREAM_MAXLEN,
          publishToStream: true,
          externalAbortSignal: abortController.signal,
        });

        const candidateNextRunId = IdFactory.agentRun();
        // DR-12：移除 HITL_SUSPENDED 的 skipDequeue，防止挂起收尾瞬间误删排队消息
        const finishOutcome = await coordinator.finishOrDequeue({
          tenantId: payload.tenantId,
          sessionId: payload.sessionId,
          currentRunId: payload.runId,
          nextRunId: candidateNextRunId,
          skipDequeue: result.turnEndReason === 'USER_ABORTED' || result.turnEndReason === 'ADMIN_KILLED',
        });

        if (finishOutcome.outcome === 'COALESCE_NEXT') {
          // H-12：拉起 nextRunId 前补一次轻量只读积分预检，防止余额耗尽/冻结继续空转
          if (deps.creditQueryPort) {
            const balance = await deps.creditQueryPort.getAccountSummary(ctx);
            if (balance.status === 'FROZEN' || balance.signedNetAvailablePoints <= 0) {
              const creditErr =
                balance.status === 'FROZEN'
                  ? AppError.of({
                      code: 'CREDIT_ACCOUNT_FROZEN',
                      httpStatus: 403,
                      message: '积分账户已冻结，排队消息已终止执行',
                    })
                  : AppError.insufficientCredits('算力积分不足，请充值后继续对话');
              await coordinator.releaseLockIfOwner(payload.tenantId, payload.sessionId, finishOutcome.nextRunId);
              await coordinator.releaseConcurrencySlot(payload.tenantId, payload.runId);
              const errEvt = SseEvent.error('0-0', creditErr, payload.traceId);
              await emitEvent(payload.tenantId, payload.runId, { event: errEvt.event, data: errEvt.data });
              return;
            }
          }

          const kind = finishOutcome.items[0]?.kind;
          const isResumeItem = finishOutcome.items.length === 1 && (kind === 'HITL_RESUME' || kind === 'AUTH_RESUME');
          const resumeItem = isResumeItem ? finishOutcome.items[0]! : undefined;
          const coalesced = coalesceQueuedMessages(payload.runId, finishOutcome.nextRunId, finishOutcome.items);
          const nextPolicy = resolveHarnessRunPolicy({ ...payload.policy, thinkingMode: coalesced.thinkingMode });
          const nextRole = resumeItem?.role ?? finishOutcome.items[finishOutcome.items.length - 1]?.role ?? payload.role;
          const nextPresetVersion = resumeItem?.presetVersion ?? payload.presetVersion;
          const queuedAuth = resumeItem?.authResumeContext;
          const resumedFromApprovalId = resumeItem?.resumeContext?.approvalId ?? null;

          await coordinator.swapConcurrencySlot({
            tenantId: payload.tenantId,
            oldRunId: payload.runId,
            nextRunId: finishOutcome.nextRunId,
          });

          if (!queuedAuth) {
            await withTenantTransaction(db, payload.tenantId, async (tx) => {
              await agentRunRepository.create(tx, payload.tenantId, {
                id: finishOutcome.nextRunId,
                sessionId: payload.sessionId,
                storeId: payload.storeId ?? null,
                triggeredBy: coalesced.triggeredBy,
                traceId: coalesced.traceId,
                idempotencyKey: resumeItem ? resumeItem.idempotencyKey : coalesced.idempotencyKey,
                agentCode: payload.agentCode,
                presetVersion: nextPresetVersion ?? null,
                resumedFromApprovalId,
                thinkingMode: nextPolicy.thinkingMode,
                outputComplianceMode: nextPolicy.outputComplianceMode,
                coalescedMessageCount: coalesced.coalescedMessageCount,
                maxSteps: nextPolicy.maxSteps,
                maxRunCredits: nextPolicy.maxRunCredits,
              });
              if (resumedFromApprovalId) {
                await hitlApprovalRepository.attachResumeRunId(
                  tx,
                  payload.tenantId,
                  resumedFromApprovalId,
                  finishOutcome.nextRunId,
                );
              }
            });
          }
          await emitEvent(payload.tenantId, finishOutcome.nextRunId, {
            event: 'step.update',
            data: {
              step: queuedAuth ? 'auth_resume_start' : resumeItem ? 'hitl_resume_start' : 'coalesce_start',
              status: 'running',
              summary: queuedAuth ? '授权已完成，正在恢复执行任务' : resumeItem ? '审批已生效，正在恢复执行任务' : '正在处理合并后的新消息',
            },
          });

          const nextPayload: RunDispatchPayload = {
            runId: finishOutcome.nextRunId,
            sessionId: payload.sessionId,
            tenantId: payload.tenantId,
            storeId: payload.storeId,
            userId: coalesced.triggeredBy,
            role: nextRole,
            traceId: coalesced.traceId,
            agentCode: payload.agentCode,
            ...(nextPresetVersion !== undefined ? { presetVersion: nextPresetVersion } : {}),
            ...(queuedAuth ? { authResumeContext: { ...queuedAuth, checkpointRef: queuedAuth.checkpointRef ? { ...queuedAuth.checkpointRef } : null } } : {}),
            ...(resumeItem?.resumeContext
              ? {
                  resumeContext: {
                    ...resumeItem.resumeContext,
                    selectedConnectorIds: resumeItem.resumeContext.selectedConnectorIds
                      ? [...resumeItem.resumeContext.selectedConnectorIds]
                      : undefined,
                    effectiveArgs: resumeItem.resumeContext.effectiveArgs
                      ? { ...resumeItem.resumeContext.effectiveArgs }
                      : undefined,
                    originalFileIds: resumeItem.resumeContext.originalFileIds
                      ? [...resumeItem.resumeContext.originalFileIds]
                      : undefined,
                  },
                  userText: '',
                }
              : { userText: coalesced.content }),
            fileIds: [...coalesced.fileIds],
            ...(coalesced.selectedConnectorIds ? { selectedConnectorIds: [...coalesced.selectedConnectorIds] } : {}),
            ...(coalesced.selectedSkillCodes?.length ? { selectedSkillCodes: [...coalesced.selectedSkillCodes] } : {}),
            ...(coalesced.a2uiAction ? { a2uiAction: coalesced.a2uiAction } : {}),
            ...(payload.entitlements ? { entitlements: payload.entitlements } : {}),
            policy: { ...payload.policy, thinkingMode: coalesced.thinkingMode },
            alreadyLocked: true,
          };

          if (!inFlight.isDraining()) {
            await emitEvent(payload.tenantId, payload.runId, buildTerminalSseEvent(payload, result, finishOutcome.nextRunId));
            scheduleRun(nextPayload);
          } else {
            const forwarded = await forwardNextRunDuringDrain(nextPayload);
            if (forwarded) {
              await emitEvent(payload.tenantId, payload.runId, buildTerminalSseEvent(payload, result, finishOutcome.nextRunId));
            } else {
              await coordinator.requeueHeadAndRelease({
                tenantId: payload.tenantId,
                sessionId: payload.sessionId,
                lockOwnerRunId: finishOutcome.nextRunId,
                items: finishOutcome.items,
              });
              await withTenantTransaction(db, payload.tenantId, (tx) =>
                agentRunRepository.completeRun(tx, payload.tenantId, finishOutcome.nextRunId, {
                  status: 'FAILED',
                  turnEndReason: 'INTERNAL_ERROR',
                  stepCount: 0,
                  totalDurationMs: 0,
                  toolCallCount: 0,
                  toolSuccessCount: 0,
                  toolErrorCount: 0,
                  toolTotalMs: 0,
                  inputTokens: 0,
                  outputTokens: 0,
                  cacheHitTokens: 0,
                  cacheHitRateBps: 0,
                  consumedCredits: 0,
                  wastedCredits: 0,
                  wastedCreditRatioBps: 0,
                  errorCode: 'AGENT_WORKER_UNAVAILABLE',
                }),
              );
              await emitEvent(payload.tenantId, payload.runId, buildTerminalSseEvent(payload, result));
            }
          }
          return;
        }

        await emitEvent(payload.tenantId, payload.runId, buildTerminalSseEvent(payload, result));
        await coordinator.releaseConcurrencySlot(payload.tenantId, payload.runId);
      } catch (err) {
        // H-04：兜底原子释放写锁 + 并发槽 + 写入 SseEvent.error(SYS_INTERNAL_ERROR)，杜绝 30s 卡死与 SSE 干等
        logger.error({ err, runId: payload.runId, tenantId: payload.tenantId }, 'Worker 执行/收尾 Run 异常');
        await coordinator.releaseLockIfOwner(payload.tenantId, payload.sessionId, payload.runId).catch(() => {});
        await coordinator.releaseConcurrencySlot(payload.tenantId, payload.runId).catch(() => {});
        const fallbackErr = SseEvent.error('0-0', AppError.internal(err), payload.traceId);
        await emitEvent(payload.tenantId, payload.runId, { event: fallbackErr.event, data: fallbackErr.data }).catch(() => {});
      } finally {
        pubsub.off('message', onPubSubMessage);
        await pubsub.unsubscribe(cancelChannel).catch(() => {});
      }
    })();

    inFlight.register(payload.runId, () => abortController.abort('WORKER_SHUTDOWN'), donePromise);
  }

  return { scheduleRun };
}
