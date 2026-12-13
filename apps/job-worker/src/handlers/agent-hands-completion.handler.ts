import { agentSignalRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import type { ModelAsyncJobDoneEvent } from '@lingshu/model-runtime';
import { RedisKeys, SignalKeys, type AgentLedgerEntryId } from '@lingshu/shared';

export interface AgentHandsCompletionDeps {
  readonly db: LingShuDb;
  readonly redis: { publish(channel: string, message: string): Promise<number> };
}

/**
 * D5：model_async_jobs 终态分发回调处理器（bizType = 'AGENT_HANDS_EXECUTION'）
 * 真实桥接异步模型作业完成/失败/取消事件至统一 signalTurn() 并发布 Redis turn_wake。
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

    const res = await withTenantTransaction(deps.db, tenantId, (tx) =>
      agentSignalRepository.signalTurn(tx, tenantId, {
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
      }),
    );

    if (res.shouldPublishWake && res.turnId) {
      await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), res.turnId).catch(() => {});
    }
  };
}
