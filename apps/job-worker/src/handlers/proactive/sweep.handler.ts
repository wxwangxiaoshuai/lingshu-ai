import {
  DEFAULT_REACH_WINDOW,
  buildBullmqRoutineJobId,
  buildScheduledWindowKey,
  computeNextScheduledRunAt,
} from '@lingshu/core-domains/agent-ops';
import {
  complianceTenantRepository,
  proactiveRoutineRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import { buildStableDeliveryId, type JobHandler } from '@lingshu/redis';
import {
  ASYNC_WORKLOAD_JOB_NAMES,
  IdFactory,
  JOB_QUEUES,
  type JobQueuePort,
  type Logger,
} from '@lingshu/shared';

export interface ProactiveSweepHandlerDeps {
  readonly db: LingShuDb;
  readonly queuePort: JobQueuePort;
  readonly logger: Logger;
}

/** PROACTIVE_ROUTINE_SWEEP（每分钟）：扫描到期周期任务，乐观推进 next_run_at 并无冒号幂等入队 */
export function createProactiveRoutineSweepHandler(deps: ProactiveSweepHandlerDeps): JobHandler {
  return async (ctx) => {
    const now = new Date();
    const dueRows = await withPlatformAdminTransaction(deps.db, (tx) =>
      proactiveRoutineRepository.findDueScheduledRoutinesPlatform(tx, now, 100),
    );

    let enqueued = 0;
    let skippedRace = 0;

    for (const row of dueRows) {
      if (!row.nextRunAt || !row.scheduleConfigJson) continue;
      const oldNextRunAt = row.nextRunAt;
      try {
        const policy = await withTenantTransaction(deps.db, row.tenantId, (tx) =>
          complianceTenantRepository.getTenantPolicy(tx, row.tenantId),
        );
        const reachWindow = policy
          ? { startMinute: policy.reachStartMinute, endMinute: policy.reachEndMinute }
          : DEFAULT_REACH_WINDOW;
        const nextAt = computeNextScheduledRunAt(row.scheduleConfigJson, now, reachWindow);
        const windowKey = buildScheduledWindowKey(oldNextRunAt);
        const jobId = buildBullmqRoutineJobId(row.id, windowKey);
        // 先以确定性 jobId 幂等入队，确认入队成功后再乐观推进 next_run_at，防止 Redis 瞬断静默丢任务（D-07）
        await deps.queuePort.enqueue(
          JOB_QUEUES.ASYNC_WORKLOAD,
          ASYNC_WORKLOAD_JOB_NAMES.PROACTIVE_ROUTINE_EXECUTE,
          {
            traceId: ctx.envelope.traceId ?? IdFactory.trace(),
            tenantId: row.tenantId,
            idempotencyKey: jobId,
            deliveryId: buildStableDeliveryId(row.tenantId, 'proactive.execute', jobId),
            triggerSource: 'schedule',
            payload: {
              tenantId: row.tenantId,
              routineId: row.id,
              windowKey,
              scheduledAtIso: oldNextRunAt.toISOString(),
            },
          },
          { attempts: 2, backoffDelayMs: 5_000 },
        );

        const advanced = await withPlatformAdminTransaction(deps.db, (tx) =>
          proactiveRoutineRepository.advanceNextRunAtOptimisticPlatform(
            tx,
            row.id,
            oldNextRunAt,
            nextAt,
          ),
        );
        if (!advanced) {
          skippedRace += 1;
          continue;
        }
        enqueued += 1;
      } catch (err) {
        deps.logger.error(
          { tenantId: row.tenantId, routineId: row.id, err },
          '扫描派发单个主动托管周期任务异常，已隔离跳过',
        );
      }
    }

    return { scanned: dueRows.length, enqueued, skippedRace };
  };
}
