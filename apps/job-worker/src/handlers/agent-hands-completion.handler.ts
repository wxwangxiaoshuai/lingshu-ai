import {
  agentEventRepository,
  agentRunRepository,
  agentSignalRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { ModelAsyncJobDoneEvent } from '@lingshu/model-runtime';
import {
  RedisKeys,
  SignalKeys,
  type AgentLedgerEntryId,
  type MediaGenerationCardPatch,
  type ModelAsyncCapabilityFamily,
} from '@lingshu/shared';

export interface AgentHandsCompletionDeps {
  readonly db: LingShuDb;
  readonly redis: { publish(channel: string, message: string): Promise<number> };
}

const OPEN_MEDIA_FAMILIES = new Set<ModelAsyncCapabilityFamily>([
  'media.image_gen',
  'media.video_gen',
  'speech.tts',
]);

/** 去研发化清洗媒资异步作业失败原因（严禁透出底层堆栈或英文报错码） */
function sanitizeMediaErrorReason(errorCode: string | null, errorMessage: string | null): string {
  if (errorCode === 'TIMEOUT' || errorCode === 'MODEL_JOB_TIMEOUT') {
    return '生成耗时较长已超时，未扣除积分，请稍后重试';
  }
  if (errorCode === 'CONTENT_FILTERED' || errorCode === 'COMPLIANCE_BLOCKED') {
    return '画面描述触发内容安全拦截，请调整描述后重试';
  }
  if (errorMessage && /[\u4e00-\u9fa5]/.test(errorMessage) && errorMessage.length <= 200) {
    return errorMessage;
  }
  return '素材生成服务暂时繁忙，未扣除积分，请稍后重试';
}

/**
 * D5 / D8：model_async_jobs 终态分发回调处理器（bizType = 'AGENT_HANDS_EXECUTION'）
 * 真实桥接异步模型作业完成/失败/取消事件至统一 signalTurn()，
 * 同事务补写 turn/state_changed、media_generation 的 card/state_updated、归因 chargedPoints 至 agent_runs.consumed_credits，
 * 并在事务提交后发布 :committed 与 turn_wake。
 */
export function createAgentHandsCompletionHandler(deps: AgentHandsCompletionDeps) {
  return async (doneEvent: ModelAsyncJobDoneEvent): Promise<void> => {
    if (!doneEvent.bizRefId) return;
    const executionId = doneEvent.bizRefId as AgentLedgerEntryId;
    const tenantId = doneEvent.tenantId;
    const signalKey = SignalKeys.exec(executionId);
    const idempotencyKey = `model_job:${doneEvent.jobId}:${doneEvent.status}`;
    const isSuccess = doneEvent.status === 'SUCCEEDED';
    const targetStatus =
      doneEvent.status === 'CANCELLED' ? 'CANCELLED' : isSuccess ? 'COMPLETED' : 'FAILED';
    const isOpenMedia = OPEN_MEDIA_FAMILIES.has(doneEvent.capabilityFamily);

    const outcome = await withTenantTransaction(deps.db, tenantId, async (tx) => {
      const res = await agentSignalRepository.signalTurn(tx, tenantId, {
        signalKey,
        idempotencyKey,
        targetStatus,
        resultJson: isSuccess
          ? {
              ok: true,
              jobId: doneEvent.jobId,
              outputFiles: doneEvent.outputFiles,
              result: doneEvent.result,
            }
          : {
              ok: false,
              jobId: doneEvent.jobId,
              errorCode: doneEvent.errorCode ?? `MODEL_JOB_${doneEvent.status}`,
              message: doneEvent.errorMessage ?? '异步生成任务未成功完成',
            },
        evidenceRefsJson: { modelAsyncJobId: doneEvent.jobId, outputFiles: doneEvent.outputFiles },
      });

      let lastSeq: number | undefined;
      if (res.applied) {
        // D8：若异步作业产生了真实扣分，原子累加至对应 agent_runs.consumed_credits
        if (res.runId && typeof doneEvent.chargedPoints === 'number' && doneEvent.chargedPoints > 0) {
          await agentRunRepository.addConsumedCredits(tx, tenantId, res.runId, doneEvent.chargedPoints);
        }
        if (res.sessionId && res.threadId && res.turnId && res.turnStatus) {
          const events: Array<{
            readonly eventType: string;
            readonly payloadJson: Record<string, unknown>;
            readonly ignorable?: boolean;
          }> = [
            {
              eventType: 'turn/state_changed',
              payloadJson: {
                turnId: res.turnId,
                threadId: res.threadId,
                status: res.turnStatus,
              },
              ignorable: true,
            },
          ];

          if (isOpenMedia) {
            const mediaPatch: MediaGenerationCardPatch = isSuccess
              ? {
                  status: 'COMPLETED',
                  executionId,
                  outputAssets: (doneEvent.outputFiles ?? []).map((f) => ({
                    fileId: f.fileId,
                    mimeType: f.mimeType,
                    ...(f.width ? { width: f.width } : {}),
                    ...(f.height ? { height: f.height } : {}),
                    ...(f.durationSeconds ? { durationSeconds: f.durationSeconds } : {}),
                  })),
                  chargedPoints: doneEvent.chargedPoints ?? 0,
                  resolvedAt: doneEvent.finishedAt || new Date().toISOString(),
                }
              : {
                  status: doneEvent.status === 'CANCELLED' ? 'CANCELLED' : 'FAILED',
                  executionId,
                  chargedPoints: 0,
                  ...(doneEvent.status === 'CANCELLED'
                    ? {}
                    : { errorReason: sanitizeMediaErrorReason(doneEvent.errorCode, doneEvent.errorMessage) }),
                  resolvedAt: doneEvent.finishedAt || new Date().toISOString(),
                };

            events.push({
              eventType: 'card/state_updated',
              payloadJson: {
                cardKind: 'media_generation',
                refId: executionId,
                status: mediaPatch.status,
                mediaPatch,
              },
              ignorable: true,
            });
          }

          const seqs = await agentEventRepository.appendEventsAtomic(tx, tenantId, {
            sessionId: res.sessionId,
            threadId: res.threadId,
            turnId: res.turnId,
            runId: res.runId ?? null,
            events,
          });
          lastSeq = seqs[seqs.length - 1];
        }
      }
      return { res, lastSeq };
    });

    if (outcome.lastSeq !== undefined && outcome.res.sessionId) {
      await deps.redis
        .publish(
          RedisKeys.agentSessionCommittedChannel(tenantId, outcome.res.sessionId),
          String(outcome.lastSeq),
        )
        .catch(() => {});
    }
    if (outcome.res.shouldPublishWake && outcome.res.turnId) {
      await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), outcome.res.turnId).catch(() => {});
    }
  };
}
