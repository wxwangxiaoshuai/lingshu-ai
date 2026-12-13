import {
  agentEventRepository,
  agentRunRepository,
  agentSignalRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { ModelAsyncJobDoneEvent } from '@lingshu/model-runtime';
import { RedisKeys, SignalKeys, type AgentLedgerEntryId } from '@lingshu/shared';

export interface AgentHandsCompletionDeps {
  readonly db: LingShuDb;
  readonly redis: { publish(channel: string, message: string): Promise<number> };
}

/**
 * D5 / D8：model_async_jobs 终态分发回调处理器（bizType = 'AGENT_HANDS_EXECUTION'）
 * 真实桥接异步模型作业完成/失败/取消事件至统一 signalTurn()，
 * 同事务补写 turn/state_changed、归因 chargedPoints 至 agent_runs.consumed_credits，并在事务提交后发布 :committed 与 turn_wake。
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
          const seqs = await agentEventRepository.appendEventsAtomic(tx, tenantId, {
            sessionId: res.sessionId,
            threadId: res.threadId,
            turnId: res.turnId,
            runId: res.runId ?? null,
            events: [
              {
                eventType: 'turn/state_changed',
                payloadJson: {
                  turnId: res.turnId,
                  threadId: res.threadId,
                  status: res.turnStatus,
                },
                ignorable: true,
              },
            ],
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
