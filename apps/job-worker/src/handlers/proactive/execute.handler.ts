import type { ProactiveRoutineExecutor } from '@lingshu/core-domains/agent-ops';
import type { JobHandler } from '@lingshu/redis';
import {
  ASYNC_WORKLOAD_JOB_NAMES,
  JOB_QUEUES,
  buildFreshDeliveryId,
  type JobQueuePort,
  type ProactiveRoutineId,
  type TenantId,
} from '@lingshu/shared';

export interface ProactiveExecuteHandlerDeps {
  readonly executor: ProactiveRoutineExecutor;
  readonly queuePort: JobQueuePort;
}

/** PROACTIVE_ROUTINE_EXECUTE（async_workload）：消费周期任务并在并发槽满时延迟重入队 */
export function createProactiveRoutineExecuteHandler(
  deps: ProactiveExecuteHandlerDeps,
): JobHandler {
  return async (ctx) => {
    const raw = ctx.envelope.payload as {
      readonly tenantId?: TenantId;
      readonly routineId?: ProactiveRoutineId;
      readonly windowKey?: string;
    } | null;
    if (!raw?.tenantId || !raw?.routineId || !raw?.windowKey) {
      return { skipped: true, reason: 'INVALID_PAYLOAD' };
    }

    const res = await deps.executor.executeScheduledRoutine(raw.tenantId, raw.routineId, {
      triggerMode: 'SCHEDULED',
      windowKey: raw.windowKey,
      bypassQuietWindow: false,
    });

    if (res.mode === 'CONCURRENCY_REQUEUE') {
      await deps.queuePort.enqueue(
        JOB_QUEUES.ASYNC_WORKLOAD,
        ASYNC_WORKLOAD_JOB_NAMES.PROACTIVE_ROUTINE_EXECUTE,
        {
          traceId: ctx.envelope.traceId,
          tenantId: ctx.envelope.tenantId,
          idempotencyKey: ctx.envelope.idempotencyKey,
          deliveryId: buildFreshDeliveryId(),
          triggerSource: 'schedule',
          payload: raw,
        },
        { delayMs: res.delayMs, attempts: 2, backoffDelayMs: 5_000 },
      );
      return { requeued: true, delayMs: res.delayMs };
    }

    return res;
  };
}
