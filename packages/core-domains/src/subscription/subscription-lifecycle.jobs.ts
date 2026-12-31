import { assertValidSubscriptionTransition } from '@lingshu/billing';
import { subscriptionSegmentRepository } from '@lingshu/db';
import type { DistributedLockPort } from '@lingshu/redis';
import {
  IdFactory,
  SYSTEM_SUBSCRIPTION_ACTOR_ID,
  type Logger,
  type TenantId,
} from '@lingshu/shared';
import type { CreditQueryPort } from '../credit/credit-query.port.js';
import type { CreditService } from '../credit/credit.service.js';
import { addDays } from './domain/subscription.types.js';
import { createCreditCarryoverJob } from './subscription-carryover.job.js';
import { createMonthlyGrantJob } from './subscription-monthly-grant.job.js';
import type { EntitlementSyncTxPort } from './tenant-entitlement.port.js';
import type { SubscriptionStore } from './subscription.store.js';

export interface SubscriptionLifecycleJobsDeps {
  readonly subStore: SubscriptionStore;
  readonly creditService: CreditService;
  readonly creditQueryPort: CreditQueryPort;
  readonly entitlementSync: EntitlementSyncTxPort;
  readonly lock: DistributedLockPort;
  readonly logger: Logger;
  /** Feature 934：订阅降级切换或到期跃迁提交后异步通知下游（如入队 geo.lifecycle-reconcile） */
  readonly onTenantLifecycleChanged?: (
    tenantId: TenantId,
    reason: 'DOWNGRADE_SWITCHED' | 'LIFECYCLE_EXPIRED',
  ) => Promise<void>;
}

export type SubscriptionLifecycleJobs = ReturnType<typeof createSubscriptionLifecycleJobs>;

const GRACE_PERIOD_DAYS = 7;
const ARCHIVE_AFTER_FROZEN_DAYS = 90;
// 全平台任务只能使用真实时间。指定业务时间时必须显式绑定租户，防止时间快进误改其他订阅。
type JobScope = { readonly now: Date; readonly tenantIds: readonly TenantId[] };

function jobWindow(scope?: JobScope) {
  if (scope === undefined) return { now: new Date(), tenantIds: undefined };
  if (!Array.isArray(scope?.tenantIds) || !scope.tenantIds.length || !Number.isFinite(scope.now?.getTime())) {
    throw new Error('指定订阅任务时间时必须提供有效时间与租户范围');
  }
  return { now: scope.now, tenantIds: [...new Set(scope.tenantIds)] };
}

/**
 * 984 订阅生命周期四大守护任务（按月发分、月赠 50% 单周期结转、预约降级无损切换、生命周期到期跃迁）：
 * - 多实例通过系统级 Redis 分布式锁互斥（waitTimeoutMs = 0）
 * - 严格遵守统一事务锁序：subscriptions (FOR UPDATE) -> schedules/carryovers -> credit_accounts
 */
export function createSubscriptionLifecycleJobs(deps: SubscriptionLifecycleJobsDeps) {
  const runMonthlyGrantJob = createMonthlyGrantJob(deps);
  const carryoverJob = createCreditCarryoverJob({
    subStore: deps.subStore,
    creditService: deps.creditService,
    creditQueryPort: deps.creditQueryPort,
    lock: deps.lock,
    logger: deps.logger,
  });

  /** FR-CHG-03 / BR-09：预约降级生效日无损自动切换（绝不冻结门店、绝不禁用子账号、绝不踢会话） */
  async function runDowngradeSwitchJob(scope?: JobScope) {
    const { now, tenantIds: scopeIds } = jobWindow(scope);
    const traceId = IdFactory.trace();
    const handle = await deps.lock.acquire({
      target: { scope: 'system', resource: 'subscription:job:downgrade_switch' },
      ttlMs: 60_000,
      maxDurationMs: 900_000,
      autoRenew: true,
      waitTimeoutMs: 0,
      traceId,
    });
    if (!handle) {
      return { skipped: true, scannedTenants: 0, switchedCount: 0, failedCount: 0 };
    }

    try {
      const tenantIds = scopeIds ?? await deps.subStore.listDueDowngradeTenantsPlatform(now, 200);
      let switchedCount = 0;
      let failedCount = 0;

      for (const tenantId of tenantIds) {
        await handle.checkpoint('remote');
        try {
          let didSwitch = false;
          await deps.subStore.runInTenantTx(tenantId, async (tx) => {
            const sub = await deps.subStore.ensureAndLockSubscription(tx, tenantId, now);
            await handle.checkpoint('remote');
            if (
              sub.status !== 'PENDING_DOWNGRADE' ||
              !sub.pendingPlanCode ||
              !sub.pendingEffectiveAt ||
              sub.pendingEffectiveAt.getTime() > now.getTime()
            ) {
              return;
            }

            assertValidSubscriptionTransition(sub.status, 'ACTIVE');
            const targetPlan = sub.pendingPlanCode;
            const targetCycle = sub.pendingBillingCycle ?? sub.billingCycle;
            const rawPendingSnap = sub.pendingPlanSnapshot ?? {};
            const pendingPeriodPaid =
              typeof rawPendingSnap.pendingPeriodPaidMicros === 'number'
                ? rawPendingSnap.pendingPeriodPaidMicros
                : undefined;
            const { pendingPeriodPaidMicros: _discarded, ...cleanPlanSnapshot } = rawPendingSnap;

            const updated = await deps.subStore.updateSubscription(tx, tenantId, {
              planCode: targetPlan,
              billingCycle: targetCycle,
              planSnapshot: cleanPlanSnapshot,
              status: 'ACTIVE',
              currentPeriodStart: sub.pendingEffectiveAt ?? now,
              skuCode: null,
              skuVersion: null,
              pendingPlanCode: null,
              pendingEffectiveAt: null,
              pendingBillingCycle: null,
              pendingPlanSnapshot: null,
              pendingOrderId: null,
              ...(pendingPeriodPaid !== undefined ? { currentPeriodPaidMicros: pendingPeriodPaid } : {}),
            });

            await deps.entitlementSync.syncInTx(tx, tenantId, now);
            switchedCount += 1;
            didSwitch = true;

            await deps.subStore.appendAudit(tx, {
              tenantId,
              actorUserId: SYSTEM_SUBSCRIPTION_ACTOR_ID,
              action: 'subscription.downgrade.switched',
              targetType: 'subscription',
              targetId: updated.id,
              traceId,
              beforeSnapshot: { planCode: sub.planCode, status: sub.status },
              afterSnapshot: {
                planCode: updated.planCode,
                status: updated.status,
              },
            });
          });
          if (didSwitch && deps.onTenantLifecycleChanged) {
            await deps.onTenantLifecycleChanged(tenantId, 'DOWNGRADE_SWITCHED').catch((err) => {
              deps.logger.warn({ err, traceId, tenantId }, '订阅降级切换后触发下游生命周期联动失败');
            });
          }
        } catch (err) {
          failedCount += 1;
          deps.logger.warn({ err, traceId, tenantId }, '预约降级切换守护任务处理单租户失败，已隔离跳过');
        }
      }

      return { skipped: false, scannedTenants: tenantIds.length, switchedCount, failedCount };
    } finally {
      await handle.release();
    }
  }

  /** 体验期直转冻结、正式订阅宽限→冻结→90天冷归档守护任务 */
  async function runLifecycleExpiryJob(scope?: JobScope) {
    const { now, tenantIds: scopeIds } = jobWindow(scope);
    const traceId = IdFactory.trace();
    const handle = await deps.lock.acquire({
      target: { scope: 'system', resource: 'subscription:job:lifecycle_expiry' },
      ttlMs: 60_000,
      maxDurationMs: 900_000,
      autoRenew: true,
      waitTimeoutMs: 0,
      traceId,
    });
    if (!handle) {
      return { skipped: true, scannedTenants: 0, transitionedCount: 0, failedCount: 0 };
    }

    try {
      const archiveCutoff = addDays(now, -ARCHIVE_AFTER_FROZEN_DAYS);
      const tenantIds = scopeIds ?? await deps.subStore.listDueLifecycleTenantsPlatform(now, archiveCutoff, 200);
      let transitionedCount = 0;
      let failedCount = 0;

      for (const tenantId of tenantIds) {
        await handle.checkpoint('remote');
        try {
          let didTransition = false;
          await deps.subStore.runInTenantTx(tenantId, async (tx) => {
            const sub = await deps.subStore.ensureAndLockSubscription(tx, tenantId, now);
            await handle.checkpoint('remote');
            // 899 B-06 / BUG-8：先将已自然到期的 ACTIVE 段推进至 COMPLETED；存在 PAUSED 退款段时跳过生命周期冻结流转
            const allSegs = await subscriptionSegmentRepository.listSegmentsByTenant(tx, tenantId);
            for (const seg of allSegs) {
              if (seg.state === 'ACTIVE' && seg.endAt.getTime() <= now.getTime()) {
                await subscriptionSegmentRepository.updateSegmentSchedule(tx, tenantId, seg.id, seg.revision, {
                  state: 'COMPLETED',
                });
              }
            }
            if (allSegs.some((seg) => seg.state === 'PAUSED')) {
              return;
            }
            let changed = false;

            if (sub.status === 'TRIAL' && sub.currentPeriodEnd.getTime() <= now.getTime()) {
              assertValidSubscriptionTransition(sub.status, 'FROZEN_READONLY');
              await deps.subStore.updateSubscription(tx, tenantId, {
                status: 'FROZEN_READONLY',
                frozenAt: now,
                gracePeriodEnd: null,
              });
              changed = true;
            } else if (
              (sub.status === 'ACTIVE' || (sub.status === 'PENDING_DOWNGRADE' && sub.pendingEffectiveAt === null)) &&
              sub.currentPeriodEnd.getTime() <= now.getTime()
            ) {
              assertValidSubscriptionTransition(sub.status, 'GRACE_PERIOD');
              await deps.subStore.updateSubscription(tx, tenantId, {
                status: 'GRACE_PERIOD',
                gracePeriodEnd: addDays(sub.currentPeriodEnd, GRACE_PERIOD_DAYS),
              });
              changed = true;
            } else if (
              sub.status === 'GRACE_PERIOD' &&
              sub.gracePeriodEnd &&
              sub.gracePeriodEnd.getTime() <= now.getTime()
            ) {
              assertValidSubscriptionTransition(sub.status, 'FROZEN_READONLY');
              await deps.subStore.updateSubscription(tx, tenantId, {
                status: 'FROZEN_READONLY',
                frozenAt: now,
              });
              changed = true;
            } else if (
              sub.status === 'FROZEN_READONLY' &&
              sub.frozenAt &&
              sub.frozenAt.getTime() <= archiveCutoff.getTime()
            ) {
              assertValidSubscriptionTransition(sub.status, 'ARCHIVED');
              await deps.subStore.updateSubscription(tx, tenantId, {
                status: 'ARCHIVED',
              });
              changed = true;
            }

            if (changed) {
              await deps.entitlementSync.syncInTx(tx, tenantId, now);
              transitionedCount += 1;
              didTransition = true;
            }
          });
          if (didTransition && deps.onTenantLifecycleChanged) {
            await deps.onTenantLifecycleChanged(tenantId, 'LIFECYCLE_EXPIRED').catch((err) => {
              deps.logger.warn({ err, traceId, tenantId }, '订阅到期跃迁后触发下游生命周期联动失败');
            });
          }
        } catch (err) {
          failedCount += 1;
          deps.logger.warn({ err, traceId, tenantId }, '订阅到期守护任务处理单租户失败，已隔离跳过');
        }
      }

      return { skipped: false, scannedTenants: tenantIds.length, transitionedCount, failedCount };
    } finally {
      await handle.release();
    }
  }

  return {
    runMonthlyGrantJob,
    runCreditCarryoverJob: carryoverJob.runCreditCarryoverJob,
    runDowngradeSwitchJob,
    runLifecycleExpiryJob,
  };
}
