import { subscriptionSegmentRepository as segRepo } from '@lingshu/db';
import {
  IdFactory,
  SUBSCRIPTION_BIZ_DOMAIN,
  SYSTEM_SUBSCRIPTION_ACTOR_ID,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import { runAllAfterCommits } from './domain/subscription.types.js';
import type { SubscriptionLifecycleJobsDeps } from './subscription-lifecycle.jobs.js';

type JobScope = { readonly now: Date; readonly tenantIds: readonly TenantId[] };

function jobWindow(scope?: JobScope) {
  if (scope === undefined) return { now: new Date(), tenantIds: undefined };
  if (!Array.isArray(scope?.tenantIds) || !scope.tenantIds.length || !Number.isFinite(scope.now?.getTime())) {
    throw new Error('指定订阅任务时间时必须提供有效时间与租户范围');
  }
  return { now: scope.now, tenantIds: [...new Set(scope.tenantIds)] };
}

async function grantTenantSchedules(
  deps: SubscriptionLifecycleJobsDeps,
  tenantId: TenantId,
  now: Date,
  traceId: ReturnType<typeof IdFactory.trace>,
  handle: import('@lingshu/redis').LeaseGuard,
  counts: { grantedCount: number; skippedCount: number },
): Promise<void> {
  const afterCommits: Array<() => Promise<void>> = [];
  await deps.subStore.runInTenantTx(tenantId, async (tx) => {
    const sub = await deps.subStore.ensureAndLockSubscription(tx, tenantId, now);
    const schedules = await deps.subStore.listDueSchedulesForTenant(tx, tenantId, now);
    if (sub.status !== 'ACTIVE' && sub.status !== 'PENDING_DOWNGRADE') {
      counts.skippedCount += schedules.length;
      return;
    }
    // 退款已受理的订单暂停发分，恢复或失败后再按原计划补一次
    const pausedOrders = new Set(await segRepo.listPausedOrderIds(tx, tenantId));
    const ctx: TenantContext = {
      traceId,
      tenantId,
      userId: SYSTEM_SUBSCRIPTION_ACTOR_ID,
      role: 'platform_admin',
    };
    for (const sched of schedules) {
      if (pausedOrders.has(sched.sourceOrderId)) {
        counts.skippedCount += 1;
        continue;
      }
      await handle.checkpoint('remote');
      const grantRes = await deps.creditService.grantCredits(ctx, {
        tx,
        now,
        idempotencyKey: sched.idempotencyKey,
        points: sched.grantPoints,
        bucketCategory: 'SUBSCRIPTION',
        priority: 2,
        expiresAt: sched.bucketExpiresAt,
        refundable: true,
        unitValueMicros: 0,
        sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
        sourceType: sched.grantType === 'YEARLY_BONUS' ? 'PLAN_YEARLY_BONUS' : 'PLAN_MONTHLY_GRANT',
        sourceRefId: sched.sourceOrderId,
        meta: { scheduleId: sched.id, periodIndex: sched.periodIndex, grantType: sched.grantType },
      });
      const ledgerId = grantRes.grantLedgerId ?? grantRes.repayLedgerId ?? '';
      await deps.subStore.markScheduleGranted(tx, tenantId, sched.id, ledgerId, now);
      if (grantRes.afterCommit) afterCommits.push(grantRes.afterCommit);
      counts.grantedCount += 1;
    }
  });
  if (afterCommits.length > 0) await runAllAfterCommits(afterCommits);
}

/** 按月发分与提前续费到期发分守护任务 */
export function createMonthlyGrantJob(deps: SubscriptionLifecycleJobsDeps) {
  return async function runMonthlyGrantJob(scope?: JobScope) {
    const { now, tenantIds: scopeIds } = jobWindow(scope);
    const traceId = IdFactory.trace();
    const handle = await deps.lock.acquire({
      target: { scope: 'system', resource: 'subscription:job:monthly_grant' },
      ttlMs: 60_000,
      maxDurationMs: 900_000,
      autoRenew: true,
      waitTimeoutMs: 0,
      traceId,
    });
    if (!handle) {
      return { skipped: true, scannedTenants: 0, grantedCount: 0, skippedCount: 0 };
    }

    try {
      const counts = { grantedCount: 0, skippedCount: 0 };
      let failedCount = 0;
      let scannedTenants = 0;
      if (scopeIds) {
        scannedTenants = scopeIds.length;
        for (const tenantId of scopeIds) {
          await handle.checkpoint('remote');
          try {
            await grantTenantSchedules(deps, tenantId, now, traceId, handle, counts);
          } catch (err) {
            failedCount += 1;
            deps.logger.warn({ err, traceId, tenantId }, '按月发分守护任务处理单租户失败，已隔离跳过');
          }
        }
      } else {
        // 899 P1-3：有界多页排空并跳过本轮已处理/已暂停租户，防止队头毒丸或暂停单阻塞全平台月赠发分
        const pageSize = 200;
        const MAX_PAGES = 20;
        const attemptedTenants = new Set<TenantId>();
        for (let page = 0; page < MAX_PAGES; page += 1) {
          const dueItems = await deps.subStore.listDueCreditScheduleTenantsPlatform(now, pageSize + attemptedTenants.size * 2);
          const freshTenants = [...new Set(dueItems.map((i) => i.tenantId))].filter((id) => !attemptedTenants.has(id));
          if (freshTenants.length === 0) break;
          for (const tenantId of freshTenants) {
            attemptedTenants.add(tenantId);
            scannedTenants += 1;
            await handle.checkpoint('remote');
            try {
              await grantTenantSchedules(deps, tenantId, now, traceId, handle, counts);
            } catch (err) {
              failedCount += 1;
              deps.logger.warn({ err, traceId, tenantId }, '按月发分守护任务处理单租户失败，已隔离跳过');
            }
          }
          if (dueItems.length < pageSize) break;
        }
      }
      return { skipped: false, scannedTenants, ...counts, failedCount };
    } finally {
      await handle.release();
    }
  };
}
