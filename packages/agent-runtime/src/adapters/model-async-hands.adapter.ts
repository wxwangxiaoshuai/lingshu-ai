import { agentLedgerRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import {
  AppError,
  type AgentLedgerEntryId,
  type HandsExecutionStatus,
  type ModelAsyncJobId,
  type TenantContext,
} from '@lingshu/shared';
import type { HandsDispatchPort } from '../ports/hands-dispatch.port.js';

export const AGENT_HANDS_BIZ_TYPE = 'AGENT_HANDS_EXECUTION' as const;

export interface ModelAsyncHandsAdapterDeps {
  readonly db: LingShuDb;
  readonly modelRuntime: ModelRuntimeClient;
}

function mapModelJobStatusToHandsStatus(status: string): HandsExecutionStatus {
  switch (status) {
    case 'QUEUED':
    case 'PENDING':
      return 'ACCEPTED';
    case 'RUNNING':
    case 'POLLING':
      return 'RUNNING';
    case 'SUCCEEDED':
      return 'COMPLETED';
    case 'CANCELLED':
      return 'CANCELLED';
    default:
      return 'FAILED';
  }
}

/**
 * Brain-Hands 异步模型作业适配器（D5 / FR-04）：
 * - dispatchExecution 提交异步图片/视频/语音作业，透传 bizType='AGENT_HANDS_EXECUTION' 与 bizRefId=executionId；
 * - model_async_jobs 自身托管 hold_id，因此返回 billingHoldId: null，杜绝与 AGENT_WAIT_DEADLINE_SWEEP 交叉释放；
 * - queryExecution / cancelExecution 面向 modelRuntime.media.getJob / cancelJob 查证与取消（供 api 与 agent-worker 共用）。
 */
export function createModelAsyncHandsAdapter(deps: ModelAsyncHandsAdapterDeps): HandsDispatchPort {
  async function resolveModelJobId(
    ctx: TenantContext,
    executionId: AgentLedgerEntryId,
  ): Promise<ModelAsyncJobId | null> {
    const entry = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      agentLedgerRepository.findById(tx, ctx.tenantId, executionId),
    );
    const jobId = entry?.evidenceRefsJson?.['modelAsyncJobId'] ?? entry?.evidenceRefsJson?.['externalJobId'];
    return typeof jobId === 'string' && jobId.length > 0 ? (jobId as ModelAsyncJobId) : null;
  }

  return {
    channel: 'MODEL_ASYNC',

    async dispatchExecution(ctx, req) {
      const prompt = typeof req.args['prompt'] === 'string' ? req.args['prompt'] : '';
      const kind = typeof req.args['mediaKind'] === 'string' ? req.args['mediaKind'] : 'image';
      const profileKey =
        typeof req.args['profileKey'] === 'string'
          ? req.args['profileKey']
          : kind === 'video'
            ? 'media.video_gen'
            : 'media.image_gen';

      if (!prompt.trim()) {
        throw AppError.validation({ prompt: ['异步生成任务缺少 prompt 参数'] });
      }

      const handle =
        kind === 'video'
          ? await deps.modelRuntime.media.submitVideoJob(ctx, {
              target: { mode: 'profile', profileKey },
              idempotencyKey: req.executionId,
              prompt,
              bizType: AGENT_HANDS_BIZ_TYPE,
              bizRefId: req.executionId,
            })
          : await deps.modelRuntime.media.submitImageJob(ctx, {
              target: { mode: 'profile', profileKey },
              idempotencyKey: req.executionId,
              prompt,
              bizType: AGENT_HANDS_BIZ_TYPE,
              bizRefId: req.executionId,
            });

      return {
        status: 'ACCEPTED',
        externalJobId: handle.jobId,
        // model_async_jobs 自托管计费 Hold，账本 billingHoldId 显式置 null（D5）
        billingHoldId: null,
        evidenceRefs: { modelAsyncJobId: handle.jobId },
      };
    },

    async queryExecution(ctx, executionId) {
      const jobId = await resolveModelJobId(ctx, executionId);
      if (!jobId) return { status: 'NOT_FOUND' };
      const snap = await deps.modelRuntime.media.getJob(ctx, jobId);
      const mapped = mapModelJobStatusToHandsStatus(snap.status);
      return {
        status: mapped,
        ...(mapped === 'COMPLETED' ? { output: JSON.stringify({ jobId, outputFiles: snap.outputFiles }) } : {}),
        ...(snap.errorCode ? { errorCode: snap.errorCode } : {}),
        evidenceRefs: { modelAsyncJobId: jobId, outputFiles: snap.outputFiles },
      };
    },

    async cancelExecution(ctx, executionId) {
      const jobId = await resolveModelJobId(ctx, executionId);
      if (!jobId) return { status: 'UNREACHABLE' };
      try {
        const snap = await deps.modelRuntime.media.cancelJob(ctx, jobId);
        if (snap.status === 'SUCCEEDED') {
          return {
            status: 'ALREADY_COMPLETED',
            output: JSON.stringify({ jobId, outputFiles: snap.outputFiles }),
          };
        }
        if (snap.status === 'CANCELLED' || snap.status === 'FAILED' || snap.status === 'TIMEOUT') {
          return { status: 'CANCELLED' };
        }
        return { status: 'CANCELLING' };
      } catch {
        return { status: 'UNREACHABLE' };
      }
    },
  };
}
