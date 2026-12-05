import { assertValidSubscriptionTransition } from '@lingshu/billing';
import type { DistributedLockPort } from '@lingshu/redis';
import {
  IdFactory,
  SUBSCRIPTION_BIZ_DOMAIN,
  SYSTEM_SUBSCRIPTION_ACTOR_ID,
  type Logger,
  type TenantContext,
  type UserId,
} from '@lingshu/shared';
import type { SessionStorePort } from '../../infra/session/session.store.js';
import type { CreditService } from '../credit/credit.service.js';
import type { StoreSubscriptionPort } from '../store/store-query.port.js';
import type { TeamSubscriptionPort } from '../team/team-query.port.js';
import { addDays, runAllAfterCommits } from './domain/subscription.types.js';
import type { EntitlementSyncService } from './entitlement-sync.service.js';
import type { SubscriptionStore } from './subscription.store.js';

export interface SubscriptionLifecycleJobsDeps {
  readonly subStore: SubscriptionStore;
  readonly creditService: CreditService;
  readonly entitlementSync: EntitlementSyncService;
  readonly storeSubscriptionPort: StoreSubscriptionPort;
  readonly teamSubscriptionPort: TeamSubscriptionPort;
  readonly sessionStore: SessionStorePort;
  readonly lock: DistributedLockPort;
  readonly logger: Logger;
}

export type SubscriptionLifecycleJobs = ReturnType<typeof createSubscriptionLifecycleJobs>;

const GRACE_PERIOD_DAYS = 7;
const ARCHIVE_AFTER_FROZEN_DAYS = 90;

/**
 * 984 订阅生命周期三大守护任务（FR-14 ~ FR-16）：
 * - 多实例通过系统级 Redis 分布式锁互斥（waitTimeoutMs = 0）
 * - 严格遵守统一事务锁序：subscriptions (FOR UPDATE) -> subscription_credit_schedules -> credit_accounts
 */
export function createSubscriptionLifecycleJobs(deps: SubscriptionLifecycleJobsDeps) {
  /** FR-14：按月发分与提前续费到期发分守护任务 */
  async function runMonthlyGrantJob(now: Date = new Date()) {
    const traceId = IdFactory.trace();
    const handle = await deps.lock.acquire({
      target: { scope: 'system', resource: 'subscription:job:monthly_grant' },
      ttlMs: 60_000,
      waitTimeoutMs: 0,
      traceId,
    });
    if (!handle) {
      return { skipped: true, scannedTenants: 0, grantedCount: 0, skippedCount: 0 };
    }

    try {
      const dueItems = await deps.subStore.listDueCreditScheduleTenantsPlatform(now, 200);
      const tenantIds = [...new Set(dueItems.map((i) => i.tenantId))];
      let grantedCount = 0;
      let skippedCount = 0;
      let failedCount = 0;

      for (const tenantId of tenantIds) {
        try {
          const afterCommits: Array<() => Promise<void>> = [];
          await deps.subStore.runInTenantTx(tenantId, async (tx) => {
            // P1-6：先锁 subscriptions 行再读/改 schedules，杜绝与升级并发死锁
            const sub = await deps.subStore.ensureAndLockSubscription(tx, tenantId, now);
            const schedules = await deps.subStore.listDueSchedulesForTenant(tx, tenantId, now);
            if (sub.status !== 'ACTIVE' && sub.status !== 'PENDING_DOWNGRADE') {
              skippedCount += schedules.length;
              return;
            }

            const ctx: TenantContext = {
              traceId,
              tenantId,
              userId: SYSTEM_SUBSCRIPTION_ACTOR_ID,
              role: 'platform_admin',
            };

            for (const sched of schedules) {
              const grantRes = await deps.creditService.grantCredits(ctx, {
                tx,
                idempotencyKey: sched.idempotencyKey,
                points: sched.grantPoints,
                bucketCategory: 'SUBSCRIPTION',
                priority: 2,
                expiresAt: sched.bucketExpiresAt,
                refundable: true,
                unitValueMicros: 0,
                sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
                sourceType:
                  sched.grantType === 'YEARLY_BONUS' ? 'PLAN_YEARLY_BONUS' : 'PLAN_MONTHLY_GRANT',
                sourceRefId: sched.sourceOrderId,
                meta: { scheduleId: sched.id, periodIndex: sched.periodIndex, grantType: sched.grantType },
              });
              const ledgerId = grantRes.grantLedgerId ?? grantRes.repayLedgerId ?? '';
              await deps.subStore.markScheduleGranted(tx, tenantId, sched.id, ledgerId, now);
              if (grantRes.afterCommit) afterCommits.push(grantRes.afterCommit);
              grantedCount += 1;
            }
          });

          if (afterCommits.length > 0) {
            await runAllAfterCommits(afterCommits);
          }
        } catch (err) {
          failedCount += 1;
          deps.logger.warn({ err, traceId, tenantId }, '按月发分守护任务处理单租户失败，已隔离跳过');
        }
      }

      return { skipped: false, scannedTenants: tenantIds.length, grantedCount, skippedCount, failedCount };
    } finally {
      await handle.release();
    }
  }

  /** FR-15 + P0-4：预约降级生效日自动切换与超额门店/非老板子账号倒序冻结 */
  async function runDowngradeSwitchJob(now: Date = new Date()) {
    const traceId = IdFactory.trace();
    const handle = await deps.lock.acquire({
      target: { scope: 'system', resource: 'subscription:job:downgrade_switch' },
      ttlMs: 60_000,
      waitTimeoutMs: 0,
      traceId,
    });
    if (!handle) {
      return {
        skipped: true,
        scannedTenants: 0,
        switchedCount: 0,
        frozenStoresTotal: 0,
        disabledSubAccountsTotal: 0,
      };
    }

    try {
      const tenantIds = await deps.subStore.listDueDowngradeTenantsPlatform(now, 200);
      let switchedCount = 0;
      let frozenStoresTotal = 0;
      let disabledSubAccountsTotal = 0;
      let failedCount = 0;

      for (const tenantId of tenantIds) {
        try {
          let kickUserIds: UserId[] = [];
          await deps.subStore.runInTenantTx(tenantId, async (tx) => {
            const sub = await deps.subStore.ensureAndLockSubscription(tx, tenantId, now);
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
            const targetSnapshot = sub.pendingPlanSnapshot ?? {};

            const updated = await deps.subStore.updateSubscription(tx, tenantId, {
              planCode: targetPlan,
              billingCycle: targetCycle,
              planSnapshot: targetSnapshot,
              status: 'ACTIVE',
              pendingPlanCode: null,
              pendingEffectiveAt: null,
              pendingBillingCycle: null,
              pendingPlanSnapshot: null,
              pendingOrderId: null,
            });

            const refreshedSnap = await deps.entitlementSync.syncInTx(tx, tenantId, now);
            const frozenStores = await deps.storeSubscriptionPort.freezeExcessStoresDesc(
              tx,
              tenantId,
              refreshedSnap.maxStores,
            );
            const disabledSubs = await deps.teamSubscriptionPort.disableExcessSubAccountsDesc(
              tx,
              tenantId,
              refreshedSnap.maxSubAccounts,
            );

            frozenStoresTotal += frozenStores.frozenStoreIds.length;
            disabledSubAccountsTotal += disabledSubs.disabledUserIds.length;
            kickUserIds = [...new Set([...frozenStores.affectedUserIds, ...disabledSubs.disabledUserIds])];
            switchedCount += 1;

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
                frozenStoreIds: frozenStores.frozenStoreIds,
                disabledUserIds: disabledSubs.disabledUserIds,
              },
            });
          });

          if (kickUserIds.length > 0) {
            await deps.sessionStore.revokeUsersSessions('merchant', kickUserIds);
          }
        } catch (err) {
          failedCount += 1;
          deps.logger.warn({ err, traceId, tenantId }, '预约降级切换守护任务处理单租户失败，已隔离跳过');
        }
      }

      return {
        skipped: false,
        scannedTenants: tenantIds.length,
        switchedCount,
        frozenStoresTotal,
        disabledSubAccountsTotal,
        failedCount,
      };
    } finally {
      await handle.release();
    }
  }

  /** FR-16 + BR-09 + P0-4：体验期直转冻结、正式订阅宽限→冻结→90天冷归档、Add-on 到期置 EXPIRED 并检查超额冻结 */
  async function runLifecycleExpiryJob(now: Date = new Date()) {
    const traceId = IdFactory.trace();
    const handle = await deps.lock.acquire({
      target: { scope: 'system', resource: 'subscription:job:lifecycle_expiry' },
      ttlMs: 60_000,
      waitTimeoutMs: 0,
      traceId,
    });
    if (!handle) {
      return { skipped: true, scannedTenants: 0, transitionedCount: 0, expiredAddonCount: 0 };
    }

    try {
      const archiveCutoff = addDays(now, -ARCHIVE_AFTER_FROZEN_DAYS);
      const tenantIds = await deps.subStore.listDueLifecycleTenantsPlatform(now, archiveCutoff, 200);
      let transitionedCount = 0;
      let expiredAddonCount = 0;
      let failedCount = 0;

      for (const tenantId of tenantIds) {
        try {
          let kickUserIds: UserId[] = [];
          await deps.subStore.runInTenantTx(tenantId, async (tx) => {
            const sub = await deps.subStore.ensureAndLockSubscription(tx, tenantId, now);
            let changed = false;

            if (sub.status === 'TRIAL' && sub.currentPeriodEnd.getTime() <= now.getTime()) {
              // BR-03：体验期到期无宽限期，直接进入 FROZEN_READONLY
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

            const expiredAddons = await deps.subStore.expireDueAddons(tx, tenantId, now);
            expiredAddonCount += expiredAddons.length;

            if (changed || expiredAddons.length > 0) {
              const refreshedSnap = await deps.entitlementSync.syncInTx(tx, tenantId, now);
              if (changed) transitionedCount += 1;

              // P0-4：续费移除的 Add-on 自然到期变 EXPIRED 后，若导致活跃门店/非老板子账号超限，同步倒序冻结
              if (expiredAddons.length > 0) {
                const frozenStores = await deps.storeSubscriptionPort.freezeExcessStoresDesc(
                  tx,
                  tenantId,
                  refreshedSnap.maxStores,
                );
                const disabledSubs = await deps.teamSubscriptionPort.disableExcessSubAccountsDesc(
                  tx,
                  tenantId,
                  refreshedSnap.maxSubAccounts,
                );
                kickUserIds = [...new Set([...frozenStores.affectedUserIds, ...disabledSubs.disabledUserIds])];
              }
            }
          });

          if (kickUserIds.length > 0) {
            await deps.sessionStore.revokeUsersSessions('merchant', kickUserIds);
          }
        } catch (err) {
          failedCount += 1;
          deps.logger.warn({ err, traceId, tenantId }, '订阅到期守护任务处理单租户失败，已隔离跳过');
        }
      }

      return { skipped: false, scannedTenants: tenantIds.length, transitionedCount, expiredAddonCount, failedCount };
    } finally {
      await handle.release();
    }
  }

  return {
    runMonthlyGrantJob,
    runDowngradeSwitchJob,
    runLifecycleExpiryJob,
  };
}
