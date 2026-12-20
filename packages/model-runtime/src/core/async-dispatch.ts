import { randomUUID } from 'node:crypto';
import { AppError, type ModelAsyncJobId, type TenantContext } from '@lingshu/shared';
import { modelAsyncJobRepository, withPlatformAdminTransaction, withTenantTransaction, type ModelAsyncJobRow } from '@lingshu/db';
import type { AsyncEngineDeps } from './async-job-helpers.js';
import { finalizeJobAsTerminal, rebuildJobTenantContext, safeReleaseHold } from './async-job-helpers.js';

/** 延迟执行只有在 Worker 即将发出请求时才绑定冻结，排队中仍允许取消。 */
export async function claimDeferred(deps: AsyncEngineDeps, ctx: TenantContext, job: ModelAsyncJobRow) {
  if (job.status !== 'QUEUED' || job.dispatchState?.phase !== 'READY') return null;
  const state = job.dispatchState;
  return withTenantTransaction(deps.db, ctx.tenantId, async tx => {
    const claimed = await modelAsyncJobRepository.claimDeferred(tx, ctx.tenantId, job.id as ModelAsyncJobId,
      { ...state, phase: 'SENDING', claimId: randomUUID(), claimedAt: new Date().toISOString() }, state.claimId);
    if (claimed?.holdId && !await deps.billingPort.bindModelDispatch?.(ctx, {
      holdId: claimed.holdId, actionId: `${job.id}:${state.attempt}`,
    }, tx)) throw AppError.conflict('冻结已失效，禁止派发');
    return claimed;
  });
}

/** 调用方持有同一查单锁。超时只能结束等待，已派发费用保留至证据裁决。 */
export async function expireDispatch(deps: AsyncEngineDeps, job: ModelAsyncJobRow) {
  const jobCtx = rebuildJobTenantContext(job);
  const done = await finalizeJobAsTerminal(deps, {
    job, jobCtx, nextStatus: 'TIMEOUT', expectedStatuses: [job.status],
    errorCode: 'MODEL_ASYNC_JOB_TIMEOUT', errorMessage: '异步模型作业超出最大等待时长',
  });
  if (!done) return false;
  if (done.holdId) {
    if (done.dispatchState?.phase === 'READY' || done.dispatchState?.phase === 'REJECTED') {
      await safeReleaseHold(deps, jobCtx, done.holdId, 'MODEL_ASYNC_JOB_TIMEOUT', true);
    } else {
      await deps.billingPort.markInterrupted?.(jobCtx, {
        holdId: done.holdId, actionId: `${done.id}:${done.dispatchState?.attempt ?? 0}`,
      });
    }
  }
  return true;
}

/** 崩溃残留 SENDING / 未知结果只查证，禁止假定失败或自动解冻。 */
export async function recoverUnresolvedDispatch(deps: AsyncEngineDeps, job: ModelAsyncJobRow): Promise<boolean> {
  const phase = job.dispatchState?.phase;
  if (job.status !== 'PENDING' || (phase != null && phase !== 'SENDING' && phase !== 'UNKNOWN')) return false;
  const receipt = job.vendorTaskId ?? job.dispatchState?.receiptRef ?? null;
  if (receipt && job.dispatchState) {
    const promoted = await withPlatformAdminTransaction(deps.db, (tx) =>
      modelAsyncJobRepository.transitionStatusPlatform(tx, {
        jobId: job.id as ModelAsyncJobId,
        expectedStatuses: ['PENDING'],
        expectedClaim: job.dispatchState!.claimId,
        nextStatus: 'QUEUED',
        patch: {
          vendorTaskId: receipt,
          dispatchState: { ...job.dispatchState!, phase: 'ACCEPTED', receiptRef: receipt },
          nextPollAt: new Date(),
        },
      }),
    );
    return Boolean(promoted);
  }
  if (phase === 'SENDING' && job.dispatchState) {
    await withPlatformAdminTransaction(deps.db, (tx) =>
      modelAsyncJobRepository.transitionStatusPlatform(tx, {
        jobId: job.id as ModelAsyncJobId,
        expectedStatuses: ['PENDING'],
        expectedClaim: job.dispatchState!.claimId,
        nextStatus: 'PENDING',
        patch: { dispatchState: { ...job.dispatchState!, phase: 'UNKNOWN' } },
      }),
    );
  }
  deps.logger.warn(
    { jobId: job.id, tenantId: job.tenantId, traceId: job.traceId, phase: phase ?? 'NULL' },
    '异步派发结果未知，保留冻结等待查证',
  );
  return false;
}
