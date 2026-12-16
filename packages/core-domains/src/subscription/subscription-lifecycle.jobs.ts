import {
  addCalendarMonths,
  assertValidSubscriptionTransition,
  buildTenantEntitlementsSnapshot,
} from '@lingshu/billing';
import { subscriptionSegmentRepository as segRepo } from '@lingshu/db';
import type { DistributedLockPort } from '@lingshu/redis';
import {
  IdFactory,
  SUBSCRIPTION_BIZ_DOMAIN,
  SYSTEM_SUBSCRIPTION_ACTOR_ID,
  type Logger,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import type { CreditQueryPort } from '../credit/credit-query.port.js';
import type { CreditService } from '../credit/credit.service.js';
import type { CreditBucketEntity } from '../credit/domain/credit.types.js';
import {
  addDays,
  extractPlanQuotaOverride,
  runAllAfterCommits,
} from './domain/subscription.types.js';
import type { EntitlementSyncTxPort } from './tenant-entitlement.port.js';
import type { SubscriptionStore } from './subscription.store.js';

export interface SubscriptionLifecycleJobsDeps {
  readonly subStore: SubscriptionStore;
  readonly creditService: CreditService;
  readonly creditQueryPort: CreditQueryPort;
  readonly entitlementSync: EntitlementSyncTxPort;
  readonly lock: DistributedLockPort;
  readonly logger: Logger;
}

export type SubscriptionLifecycleJobs = ReturnType<typeof createSubscriptionLifecycleJobs>;

const GRACE_PERIOD_DAYS = 7;
const ARCHIVE_AFTER_FROZEN_DAYS = 90;
const CARRYOVER_SCAN_WINDOW_DAYS = 35;

// 全平台任务只能使用真实时间。指定业务时间时必须显式绑定租户，防止时间快进误改其他订阅。
type JobScope = { readonly now: Date; readonly tenantIds: readonly TenantId[] };

function jobWindow(scope?: JobScope) {
  if (scope === undefined) return { now: new Date(), tenantIds: undefined };
  if (!Array.isArray(scope?.tenantIds) || !scope.tenantIds.length || !Number.isFinite(scope.now?.getTime())) {
    throw new Error('指定订阅任务时间时必须提供有效时间与租户范围');
  }
  return { now: scope.now, tenantIds: [...new Set(scope.tenantIds)] };
}

function groupBucketsByTenant(buckets: readonly CreditBucketEntity[]): Map<TenantId, CreditBucketEntity[]> {
  const map = new Map<TenantId, CreditBucketEntity[]>();
  for (const b of buckets) {
    const list = map.get(b.tenantId) ?? [];
    list.push(b);
    map.set(b.tenantId, list);
  }
  return map;
}

/**
 * 984 订阅生命周期四大守护任务（按月发分、月赠 50% 单周期结转、预约降级无损切换、生命周期到期跃迁）：
 * - 多实例通过系统级 Redis 分布式锁互斥（waitTimeoutMs = 0）
 * - 严格遵守统一事务锁序：subscriptions (FOR UPDATE) -> schedules/carryovers -> credit_accounts
 */
export function createSubscriptionLifecycleJobs(deps: SubscriptionLifecycleJobsDeps) {
  /** 按月发分与提前续费到期发分守护任务 */
  async function runMonthlyGrantJob(scope?: JobScope) {
    const { now, tenantIds: scopeIds } = jobWindow(scope);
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
      const dueItems = scopeIds ? [] : await deps.subStore.listDueCreditScheduleTenantsPlatform(now, 200);
      const tenantIds = scopeIds ?? [...new Set(dueItems.map((i) => i.tenantId))];
      let grantedCount = 0;
      let skippedCount = 0;
      let failedCount = 0;

      for (const tenantId of tenantIds) {
        try {
          const afterCommits: Array<() => Promise<void>> = [];
          await deps.subStore.runInTenantTx(tenantId, async (tx) => {
            const sub = await deps.subStore.ensureAndLockSubscription(tx, tenantId, now);
            const schedules = await deps.subStore.listDueSchedulesForTenant(tx, tenantId, now);
            if (sub.status !== 'ACTIVE' && sub.status !== 'PENDING_DOWNGRADE') {
              skippedCount += schedules.length;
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
                skippedCount += 1;
                continue;
              }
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

  /**
   * FR-04 / BR-07 / BR-08 / DR-03：正式订阅原始月赠积分 50% 单周期结转守护任务
   * 1. 命中 idx_credit_buckets_source_expires 局部索引扫描 35 天保护窗口内到期原始月赠桶（排除 isCarryover=true）
   * 2. 若仍有 ACTIVE 到期桶，先触发 995 expireTenantBuckets(tenantId, traceId, now) 写入不可变 EXPIRE 流水
   * 3. 统一以 EXPIRE 流水 abs(deltaPoints) 为权威过期余量，彻底免疫 995 惰性过期抢先清零竞态
   * 4. 事务内先锁 subscriptions 再按 carryoverRateBps 发放单周期结转桶（有效期 min(30天, 1自然月)-1秒，继承 sourceRefId）
   */
  async function runCreditCarryoverJob(scope?: JobScope) {
    const { now, tenantIds: scopeIds } = jobWindow(scope);
    const traceId = IdFactory.trace();
    const handle = await deps.lock.acquire({
      target: { scope: 'system', resource: 'subscription:job:credit_carryover' },
      ttlMs: 60_000,
      waitTimeoutMs: 0,
      traceId,
    });
    if (!handle) {
      return { skipped: true, scannedTenants: 0, grantedCount: 0, skippedCount: 0, failedCount: 0 };
    }

    try {
      const candidates = await deps.creditQueryPort.listExpiredBucketsBySourcePlatform({
        ...(scopeIds ? { tenantIds: scopeIds } : {}),
        sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
        sourceType: 'PLAN_MONTHLY_GRANT',
        expiredAfter: addDays(now, -CARRYOVER_SCAN_WINDOW_DAYS),
        expiredBefore: now,
        excludeMetaFlag: 'isCarryover',
        limit: 500,
      });
      const allowed = scopeIds && new Set(scopeIds);
      const byTenant = groupBucketsByTenant(allowed ? candidates.filter(b => allowed.has(b.tenantId)) : candidates);
      let grantedCount = 0;
      let skippedCount = 0;
      let failedCount = 0;

      for (const [tenantId, buckets] of byTenant) {
        try {
          const processedIds = await deps.subStore.findProcessedCarryoverBucketIds(
            tenantId,
            buckets.map((b) => b.id),
          );
          const pending = buckets.filter((b) => !processedIds.has(b.id));
          if (pending.length === 0) continue;

          if (pending.some((b) => b.status === 'ACTIVE')) {
            await deps.creditService.expireTenantBuckets(tenantId, traceId, now);
          }

          const expiredPointsMap = await deps.creditQueryPort.findExpiredBucketLedgerPoints(
            tenantId,
            pending.map((b) => b.id),
          );

          const afterCommits: Array<() => Promise<void>> = [];
          await deps.subStore.runInTenantTx(tenantId, async (tx) => {
            const sub = await deps.subStore.ensureAndLockSubscription(tx, tenantId, now);
            const snap = buildTenantEntitlementsSnapshot({
              planCode: sub.planCode,
              subscriptionStatus: sub.status,
              planQuotaOverride: extractPlanQuotaOverride(sub.planSnapshot),
              now,
            });
            const eligibleSub = sub.status === 'ACTIVE' || sub.status === 'PENDING_DOWNGRADE';
            const ctx: TenantContext = {
              traceId,
              tenantId,
              userId: SYSTEM_SUBSCRIPTION_ACTOR_ID,
              role: 'platform_admin',
            };

            for (const bucket of pending) {
              const expiredPoints = expiredPointsMap.get(bucket.id) ?? 0;
              const carryoverPoints =
                eligibleSub && expiredPoints > 0
                  ? Math.floor((expiredPoints * snap.carryoverRateBps) / 10_000)
                  : 0;

              if (!eligibleSub || expiredPoints <= 0 || carryoverPoints <= 0 || !bucket.expiresAt) {
                const skipReason = !eligibleSub
                  ? 'SUBSCRIPTION_INELIGIBLE'
                  : expiredPoints <= 0
                    ? 'EXPIRED_ZERO'
                    : 'CARRYOVER_ZERO';
                await deps.subStore.insertCarryoverRecordIdempotent(tx, tenantId, {
                  sourceBucketId: bucket.id,
                  sourceOrderId: bucket.sourceRefId,
                  expiredPoints,
                  carryoverRateBps: snap.carryoverRateBps,
                  carryoverPoints: 0,
                  status: 'SKIPPED',
                  skipReason,
                  carryoverBucketId: null,
                  creditLedgerId: null,
                  processedAt: now,
                });
                skippedCount += 1;
                continue;
              }

              // 有效期取 min(30天, 1自然月) - 1秒，确保 2 月短月场景下同 priority=2 恒严格早于新月赠桶优先扣减
              const thirtyDays = addDays(bucket.expiresAt, 30);
              const oneCalMonth = addCalendarMonths(bucket.expiresAt, 1);
              const carryoverExpiresAt = new Date(
                Math.min(thirtyDays.getTime(), oneCalMonth.getTime()) - 1_000,
              );

              const grantRes = await deps.creditService.grantCredits(ctx, {
                tx,
                now,
                idempotencyKey: `carryover:${bucket.id}`,
                points: carryoverPoints,
                bucketCategory: 'SUBSCRIPTION',
                priority: 2,
                expiresAt: carryoverExpiresAt,
                refundable: true,
                unitValueMicros: 0,
                sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
                sourceType: 'PLAN_MONTHLY_CARRYOVER',
                sourceRefId: bucket.sourceRefId,
                meta: { isCarryover: true, sourceBucketId: bucket.id },
              });
              if (grantRes.afterCommit) afterCommits.push(grantRes.afterCommit);

              await deps.subStore.insertCarryoverRecordIdempotent(tx, tenantId, {
                sourceBucketId: bucket.id,
                sourceOrderId: bucket.sourceRefId,
                expiredPoints,
                carryoverRateBps: snap.carryoverRateBps,
                carryoverPoints,
                status: 'GRANTED',
                skipReason: null,
                carryoverBucketId: grantRes.bucketId ?? null,
                creditLedgerId: grantRes.grantLedgerId ?? grantRes.repayLedgerId ?? null,
                processedAt: now,
              });
              grantedCount += 1;
            }
          });

          if (afterCommits.length > 0) {
            await runAllAfterCommits(afterCommits);
          }
        } catch (err) {
          failedCount += 1;
          deps.logger.warn({ err, traceId, tenantId }, '月赠积分结转守护任务单租户处理失败，已隔离跳过');
        }
      }

      return { skipped: false, scannedTenants: byTenant.size, grantedCount, skippedCount, failedCount };
    } finally {
      await handle.release();
    }
  }

  /** FR-CHG-03 / BR-09：预约降级生效日无损自动切换（绝不冻结门店、绝不禁用子账号、绝不踢会话） */
  async function runDowngradeSwitchJob(scope?: JobScope) {
    const { now, tenantIds: scopeIds } = jobWindow(scope);
    const traceId = IdFactory.trace();
    const handle = await deps.lock.acquire({
      target: { scope: 'system', resource: 'subscription:job:downgrade_switch' },
      ttlMs: 60_000,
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
        try {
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
              pendingPlanCode: null,
              pendingEffectiveAt: null,
              pendingBillingCycle: null,
              pendingPlanSnapshot: null,
              pendingOrderId: null,
              ...(pendingPeriodPaid !== undefined ? { currentPeriodPaidMicros: pendingPeriodPaid } : {}),
            });

            await deps.entitlementSync.syncInTx(tx, tenantId, now);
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
              },
            });
          });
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
        try {
          await deps.subStore.runInTenantTx(tenantId, async (tx) => {
            const sub = await deps.subStore.ensureAndLockSubscription(tx, tenantId, now);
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
            }
          });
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
    runCreditCarryoverJob,
    runDowngradeSwitchJob,
    runLifecycleExpiryJob,
  };
}
