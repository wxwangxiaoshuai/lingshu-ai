import { ASYNC_WORKLOAD_JOB_NAMES, JOB_QUEUES, type JobQueuePort, type TenantContext, type TraceId } from '@lingshu/shared';
import { buildStableDeliveryId } from '@lingshu/redis';

/** 渲染任务入队所需的最小字段（来自已落库的 render job 与草稿） */
export interface RenderEnqueueInput {
  readonly jobId: string;
  readonly storeId: string;
  readonly draftId: string;
  readonly draftVersion: number;
}

/**
 * 判断是否需要（重新）入队渲染任务。
 * Why：任务落库与入队非同一事务，若进程在两步之间崩溃，客户端用同一幂等键重试会命中 created=false，
 * 此时任务仍停在 QUEUED 且队列中无记录；因此 QUEUED 状态的幂等重放必须补入队。
 * 补入队使用稳定 deliveryId，队列层按 jobId 去重，已入队则不会重复执行。
 */
export function shouldEnqueueRenderJob(created: boolean, status: string): boolean {
  return created || status === 'QUEUED';
}

/** 以稳定投递身份入队渲染任务（幂等，可安全重复调用） */
export async function enqueueViralRenderJob(
  queue: JobQueuePort,
  ctx: TenantContext,
  traceId: TraceId,
  job: RenderEnqueueInput,
): Promise<void> {
  try {
    await queue.enqueue(JOB_QUEUES.VIRAL_MEDIA_RENDER, ASYNC_WORKLOAD_JOB_NAMES.VIRAL_VIDEO_RENDER, {
      idempotencyKey: `viral_render:${ctx.tenantId}:${job.jobId}`,
      deliveryId: buildStableDeliveryId(ctx.tenantId, 'viral.render', job.jobId),
      triggerSource: 'event',
      tenantId: ctx.tenantId,
      traceId,
      payload: {
        renderJobId: job.jobId,
        tenantId: ctx.tenantId,
        storeId: job.storeId,
        draftId: job.draftId,
        draftVersion: job.draftVersion,
        userId: ctx.userId,
        role: ctx.role,
      },
    });
  } catch (err) {
    // 同一投递身份但操作者不同导致指纹冲突，说明任务已在队列中，视为已入队
    if ((err as { code?: string }).code === 'JOB_DELIVERY_CONFLICT') return;
    throw err;
  }
}
