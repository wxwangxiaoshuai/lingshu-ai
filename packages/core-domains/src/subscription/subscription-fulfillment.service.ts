import {
  addCalendarMonths,
  assertValidSubscriptionTransition,
  billingCycleToMonths,
  calculateRenewalPeriod,
} from '@lingshu/billing';
import type { CreateCreditScheduleInput, TenantTx } from '@lingshu/db';
import {
  PLAN_CODE_RANKS,
  removeOrgPlanLimits,
  SUBSCRIPTION_BIZ_DOMAIN,
  SUBSCRIPTION_ORDER_BIZ_TYPES,
  SYSTEM_PAYMENT_ACTOR_ID,
  type BillingCycle,
  type Logger,
  type SubscriptionId,
  type SubscriptionOrderBizType,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { CreditService } from '../credit/credit.service.js';
import { OrderSnapshotConflictError } from '../order/domain/order.errors.js';
import type {
  OrderFulfillmentHandler,
  OrderFulfillmentRegistry,
} from '../order/order-fulfillment.registry.js';
import {
  addDays,
  runAllAfterCommits,
  type SubscriptionEntity,
  type SubscriptionOrderBizSnapshot,
} from './domain/subscription.types.js';
import type { EntitlementSyncTxPort } from './tenant-entitlement.port.js';
import type { SubscriptionStore } from './subscription.store.js';
import { recordFulfilledSegmentInTx } from './subscription-segment-sync.js';

export interface SubscriptionFulfillmentDeps {
  readonly subStore: SubscriptionStore;
  readonly creditService: CreditService;
  readonly entitlementSync: EntitlementSyncTxPort;
  readonly logger: Logger;
}

export interface ApplyFulfillmentParams {
  readonly tx: TenantTx;
  readonly tenantId: TenantId;
  readonly sourceRefId: string;
  readonly bizType: SubscriptionOrderBizType;
  readonly snapshot: SubscriptionOrderBizSnapshot;
  readonly actorUserId: UserId;
  readonly traceId: TraceId;
  /** 严格锚定 order.paidAt ?? order.createdAt（人工开通锚定持久化时刻），防止重放触发 995 reqFp 冲突 */
  readonly anchorTime: Date;
  /**
   * 仅限管理端人工开通/线下升档（manualActivate）传入 true：
   * 放行 ACTIVE / PENDING_DOWNGRADE / GRACE_PERIOD 状态的覆盖开通，并在开启新周期前作废既有 PENDING 发分计划。
   */
  readonly allowActiveOverride?: boolean;
}

/** 构造第 startPeriod..months 期月度发分计划（及可选提前续费年付赠分计划） */
function buildCreditSchedules(params: {
  readonly subscriptionId: SubscriptionId;
  readonly sourceOrderId: string;
  readonly periodStart: Date;
  readonly periodEnd: Date;
  readonly cycle: BillingCycle;
  readonly monthlyGrantPoints: number;
  readonly yearlyBonusPoints: number;
  readonly startPeriodIndex: number;
  readonly includeYearlyBonusSchedule: boolean;
}): CreateCreditScheduleInput[] {
  const months = billingCycleToMonths(params.cycle);
  const items: CreateCreditScheduleInput[] = [];

  if (params.monthlyGrantPoints > 0) {
    for (let idx = params.startPeriodIndex; idx <= months; idx++) {
      const scheduledAt = addCalendarMonths(params.periodStart, idx - 1);
      const nextMonth = addCalendarMonths(params.periodStart, idx);
      const bucketExpiresAt = nextMonth.getTime() > params.periodEnd.getTime() ? params.periodEnd : nextMonth;
      items.push({
        subscriptionId: params.subscriptionId,
        sourceOrderId: params.sourceOrderId,
        periodIndex: idx,
        grantType: 'MONTHLY_GRANT',
        grantPoints: params.monthlyGrantPoints,
        scheduledAt,
        bucketExpiresAt,
        idempotencyKey: `sub:sched:${params.subscriptionId}:${params.sourceOrderId}:MONTHLY_GRANT:${idx}`,
      });
    }
  }

  if (params.includeYearlyBonusSchedule && params.yearlyBonusPoints > 0) {
    items.push({
      subscriptionId: params.subscriptionId,
      sourceOrderId: params.sourceOrderId,
      periodIndex: 0,
      grantType: 'YEARLY_BONUS',
      grantPoints: params.yearlyBonusPoints,
      scheduledAt: params.periodStart,
      bucketExpiresAt: params.periodEnd,
      idempotencyKey: `sub:sched:${params.subscriptionId}:${params.sourceOrderId}:YEARLY_BONUS:0`,
    });
  }

  return items;
}

/** 校验快照前提一致性（含 D-03 首月特惠二次防并发双享校验），不满足时抛出 OrderSnapshotConflictError 转入 994 CONFLICT */
function assertFulfillmentPreconditionOrThrowConflict(
  bizType: SubscriptionOrderBizType,
  sub: SubscriptionEntity,
  snapshot: SubscriptionOrderBizSnapshot,
  allowActiveOverride = false,
): void {
  if (bizType === 'TRIAL_PACK_PURCHASE' && sub.status !== 'INACTIVE') {
    throw new OrderSnapshotConflictError(`体验包履约前提冲突：当前订阅状态为 ${sub.status}，非 INACTIVE`);
  }
  if (bizType === 'PLAN_PURCHASE') {
    if (
      !allowActiveOverride &&
      sub.status !== 'INACTIVE' &&
      sub.status !== 'TRIAL' &&
      sub.status !== 'FROZEN_READONLY'
    ) {
      throw new OrderSnapshotConflictError(`主套餐首购前提冲突：当前订阅已处于 ${sub.status}`);
    }
    if (snapshot.isFirstMonthPromo && sub.hasEverSubscribedFormal) {
      throw new OrderSnapshotConflictError('首月特惠履约冲突：该租户已使用过正式主套餐首购资格');
    }
  }
  if (bizType === 'PLAN_UPGRADE') {
    const prev = snapshot.upgradeContext?.previousSnapshot;
    if (!prev) throw new OrderSnapshotConflictError('升级订单缺少 upgradeContext.previousSnapshot');
    if (
      sub.planCode !== prev.planCode ||
      sub.billingCycle !== prev.billingCycle ||
      sub.currentPeriodEnd.toISOString() !== prev.currentPeriodEnd
    ) {
      throw new OrderSnapshotConflictError(
        `升级前提冲突：订阅已变更（当前 ${sub.planCode}/${sub.billingCycle}，快照 ${prev.planCode}/${prev.billingCycle}）`,
      );
    }
  }
  if (bizType === 'PLAN_RENEWAL') {
    const renew = snapshot.renewalContext;
    if (!renew) throw new OrderSnapshotConflictError('续费订单缺少 renewalContext');
    if (sub.currentPeriodEnd.toISOString() !== renew.previousPeriodEnd) {
      throw new OrderSnapshotConflictError(
        `续费前提冲突：订阅周期已变化（当前到期 ${sub.currentPeriodEnd.toISOString()}，快照 ${renew.previousPeriodEnd}）`,
      );
    }
  }
}

/**
 * 984 统一幂等履约引擎（商业模式 v2：零 Add-on、降级无损、全路径维护 hasEverSubscribedFormal 与 currentPeriodPaidMicros）
 * 统一事务锁序：subscriptions (FOR UPDATE) -> subscription_credit_schedules -> credit_accounts。
 */
export async function applyFulfillmentInTx(
  deps: SubscriptionFulfillmentDeps,
  params: ApplyFulfillmentParams,
): Promise<{ readonly afterCommit: () => Promise<void> }> {
  const afterCommits: Array<() => Promise<void>> = [];
  const ctx: TenantContext = {
    traceId: params.traceId,
    tenantId: params.tenantId,
    userId: params.actorUserId,
    role: 'platform_admin',
  };

  // 1. 纯算力加油包：直接入账 995 TOPUP 桶，不改变主订阅周期与状态
  if (params.bizType === 'CREDIT_PACK_PURCHASE') {
    const line = params.snapshot.lineItems[0]!;
    const grantRes = await deps.creditService.grantCredits(ctx, {
      tx: params.tx,
      now: params.anchorTime,
      idempotencyKey: `sub:grant:${params.sourceRefId}:credit_pack`,
      points: line.monthlyGrantPoints * line.quantity,
      bucketCategory: 'TOPUP',
      priority: 3,
      expiresAt: addDays(params.anchorTime, line.validDays ?? 365),
      refundable: true,
      unitValueMicros: line.effectiveUnitValueMicros ?? 0,
      sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
      sourceType: 'CREDIT_PACK_PURCHASE',
      sourceRefId: params.sourceRefId,
      meta: {
        skuCode: line.skuCode,
        skuVersion: line.skuVersion,
        quantity: line.quantity,
        creditPackDiscountBps: params.snapshot.creditPackDiscountBps ?? 10_000,
      },
    });
    if (grantRes.afterCommit) afterCommits.push(grantRes.afterCommit);
    return { afterCommit: () => runAllAfterCommits(afterCommits) };
  }

  // 2. 先锁 subscriptions 行（统一事务锁序第 1 步）
  const sub = await deps.subStore.ensureAndLockSubscription(params.tx, params.tenantId, params.anchorTime);

  // 幂等短路
  if (sub.lastOrderId === params.sourceRefId) {
    return { afterCommit: async () => undefined };
  }

  // 快照前提一致性校验
  assertFulfillmentPreconditionOrThrowConflict(
    params.bizType,
    sub,
    params.snapshot,
    params.allowActiveOverride ?? false,
  );

  const grantBucket = async (opts: {
    readonly keySuffix: string;
    readonly points: number;
    readonly bucketCategory: 'GIFT' | 'SUBSCRIPTION';
    readonly priority: number;
    readonly expiresAt: Date;
    readonly sourceType: string;
    readonly meta?: Record<string, unknown>;
  }) => {
    if (opts.points <= 0) return;
    const res = await deps.creditService.grantCredits(ctx, {
      tx: params.tx,
      now: params.anchorTime,
      idempotencyKey: `sub:grant:${params.sourceRefId}:${opts.keySuffix}`,
      points: opts.points,
      bucketCategory: opts.bucketCategory,
      priority: opts.priority,
      expiresAt: opts.expiresAt,
      refundable: true,
      unitValueMicros: 0,
      sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
      sourceType: opts.sourceType,
      sourceRefId: params.sourceRefId,
      meta: opts.meta,
    });
    if (res.afterCommit) afterCommits.push(res.afterCommit);
  };

  const planLine = params.snapshot.lineItems.find((l) => l.skuType === 'PLAN' || l.skuType === 'TRIAL_PACK');

  if (params.bizType === 'TRIAL_PACK_PURCHASE') {
    const line = planLine!;
    assertValidSubscriptionTransition(sub.status, 'TRIAL');
    const periodEnd = addDays(params.anchorTime, line.validDays ?? 30);
    await deps.subStore.updateSubscription(params.tx, params.tenantId, {
      planCode: 'TRIAL',
      billingCycle: 'MONTHLY',
      status: 'TRIAL',
      skuCode: line.skuCode,
      skuVersion: line.skuVersion,
      planSnapshot: removeOrgPlanLimits(line.quotaSnapshot),
      currentPeriodStart: params.anchorTime,
      currentPeriodEnd: periodEnd,
      gracePeriodEnd: null,
      frozenAt: null,
      pendingPlanCode: null,
      pendingEffectiveAt: null,
      pendingBillingCycle: null,
      pendingPlanSnapshot: null,
      pendingOrderId: null,
      lastOrderId: params.sourceRefId,
      currentPeriodPaidMicros: line.payAmountMicros,
    });
    await grantBucket({
      keySuffix: 'trial_pack',
      points: line.monthlyGrantPoints,
      bucketCategory: 'GIFT',
      priority: 1,
      expiresAt: periodEnd,
      sourceType: 'TRIAL_PACK_PURCHASE',
      meta: { skuCode: line.skuCode },
    });
  } else if (params.bizType === 'PLAN_PURCHASE') {
    const line = planLine!;
    const cycle = line.billingCycle ?? 'MONTHLY';
    assertValidSubscriptionTransition(sub.status, 'ACTIVE');
    const periodEnd = addCalendarMonths(params.anchorTime, billingCycleToMonths(cycle));
    const firstMonthEnd = addCalendarMonths(params.anchorTime, 1);
    const boundedFirstMonthEnd = firstMonthEnd.getTime() > periodEnd.getTime() ? periodEnd : firstMonthEnd;

    if (params.allowActiveOverride) {
      // 管理端人工覆盖升档/续约：先作废原周期尚未发放的 PENDING 计划，避免新旧计划叠加重复发分
      await deps.subStore.cancelPendingSchedulesBySubscription(
        params.tx,
        params.tenantId,
        sub.id,
        params.sourceRefId,
      );
    }

    await deps.subStore.updateSubscription(params.tx, params.tenantId, {
      planCode: line.planCode!,
      billingCycle: cycle,
      status: 'ACTIVE',
      skuCode: line.skuCode,
      skuVersion: line.skuVersion,
      planSnapshot: removeOrgPlanLimits(line.quotaSnapshot),
      currentPeriodStart: params.anchorTime,
      currentPeriodEnd: periodEnd,
      gracePeriodEnd: null,
      frozenAt: null,
      pendingPlanCode: null,
      pendingEffectiveAt: null,
      pendingBillingCycle: null,
      pendingPlanSnapshot: null,
      pendingOrderId: null,
      lastOrderId: params.sourceRefId,
      // D-02 / DR-02：一经开通正式主套餐永久置 true，并记录当期实付金额
      hasEverSubscribedFormal: true,
      currentPeriodPaidMicros: line.payAmountMicros,
    });

    const schedules = buildCreditSchedules({
      subscriptionId: sub.id,
      sourceOrderId: params.sourceRefId,
      periodStart: params.anchorTime,
      periodEnd,
      cycle,
      monthlyGrantPoints: line.monthlyGrantPoints,
      yearlyBonusPoints: 0,
      startPeriodIndex: 2,
      includeYearlyBonusSchedule: false,
    });
    await deps.subStore.insertCreditSchedulesIdempotent(params.tx, params.tenantId, schedules);

    await grantBucket({
      keySuffix: 'month_1',
      points: line.monthlyGrantPoints,
      bucketCategory: 'SUBSCRIPTION',
      priority: 2,
      expiresAt: boundedFirstMonthEnd,
      sourceType: 'PLAN_MONTHLY_GRANT',
      meta: { skuCode: line.skuCode, periodIndex: 1 },
    });
    await grantBucket({
      keySuffix: 'yearly_bonus',
      points: line.bonusGrantPoints,
      bucketCategory: 'SUBSCRIPTION',
      priority: 2,
      expiresAt: periodEnd,
      sourceType: 'PLAN_YEARLY_BONUS',
      meta: { skuCode: line.skuCode },
    });
    await recordFulfilledSegmentInTx(params.tx, params.tenantId, {
      subscriptionId: sub.id,
      orderId: params.sourceRefId,
      planCode: line.planCode!,
      billingCycle: cycle,
      startAt: params.anchorTime,
      endAt: periodEnd,
      anchorAt: params.anchorTime,
      state: 'ACTIVE',
      paidMicros: line.payAmountMicros,
      purchasePrices: line.purchasePrices ?? null,
      monthlyGrantPoints: line.monthlyGrantPoints,
    });
  } else if (params.bizType === 'PLAN_UPGRADE') {
    const line = planLine!;
    const upg = params.snapshot.upgradeContext!;
    const targetCycle = line.billingCycle ?? sub.billingCycle;
    assertValidSubscriptionTransition(sub.status, 'ACTIVE');

    if (upg.upgradeMode === 'SAME_CYCLE') {
      const nextPeriodPaidMicros =
        (sub.currentPeriodPaidMicros ?? upg.oldResidualMicros) + line.payAmountMicros;
      await deps.subStore.updateSubscription(params.tx, params.tenantId, {
        planCode: line.planCode!,
        billingCycle: targetCycle,
        status: 'ACTIVE',
        skuCode: line.skuCode,
        skuVersion: line.skuVersion,
        planSnapshot: removeOrgPlanLimits(line.quotaSnapshot),
        pendingPlanCode: null,
        pendingEffectiveAt: null,
        pendingBillingCycle: null,
        pendingPlanSnapshot: null,
        pendingOrderId: null,
        lastOrderId: params.sourceRefId,
        hasEverSubscribedFormal: true,
        currentPeriodPaidMicros: nextPeriodPaidMicros,
      });

      // 899 B-09：仅更新当前主订单对应的待发月赠点数，严禁污染后续已付费提前续费订单的待发计划
      await deps.subStore.updatePendingMonthlyGrantPoints(
        params.tx,
        params.tenantId,
        sub.id,
        line.monthlyGrantPoints,
        sub.lastOrderId,
      );

      const nextBillMonthEnd = addCalendarMonths(params.anchorTime, 1);
      const boundedMonthEnd =
        nextBillMonthEnd.getTime() > sub.currentPeriodEnd.getTime() ? sub.currentPeriodEnd : nextBillMonthEnd;

      await grantBucket({
        keySuffix: 'upgrade_month_delta',
        points: upg.immediateMonthlyGrantPoints,
        bucketCategory: 'SUBSCRIPTION',
        priority: 2,
        expiresAt: boundedMonthEnd,
        sourceType: 'PLAN_UPGRADE_DELTA',
        meta: { skuCode: line.skuCode },
      });
      await grantBucket({
        keySuffix: 'upgrade_yearly_bonus_delta',
        points: upg.immediateYearlyBonusPoints,
        bucketCategory: 'SUBSCRIPTION',
        priority: 2,
        expiresAt: sub.currentPeriodEnd,
        sourceType: 'PLAN_UPGRADE_YEARLY_BONUS',
        meta: { skuCode: line.skuCode },
      });
      await recordFulfilledSegmentInTx(params.tx, params.tenantId, {
        subscriptionId: sub.id,
        orderId: params.sourceRefId,
        planCode: line.planCode!,
        billingCycle: targetCycle,
        startAt: params.anchorTime,
        endAt: sub.currentPeriodEnd,
        anchorAt: sub.currentPeriodStart,
        state: 'ACTIVE',
        paidMicros: line.payAmountMicros,
        purchasePrices: line.purchasePrices ?? null,
        monthlyGrantPoints: line.monthlyGrantPoints,
        carryOverFromOrderId: sub.lastOrderId,
        carryOverResidualMicros: upg.oldResidualMicros,
      });
    } else {
      // SHORT_TO_LONG：取消原未发计划（记录 cancelledByOrderId 支撑退款精准恢复），开启新长周期
      const newPeriodEnd = addCalendarMonths(params.anchorTime, billingCycleToMonths(targetCycle));
      const firstMonthEnd = addCalendarMonths(params.anchorTime, 1);
      const nextPeriodPaidMicros = upg.oldResidualMicros + line.payAmountMicros;

      await deps.subStore.cancelPendingSchedulesBySubscription(
        params.tx,
        params.tenantId,
        sub.id,
        params.sourceRefId,
      );

      await deps.subStore.updateSubscription(params.tx, params.tenantId, {
        planCode: line.planCode!,
        billingCycle: targetCycle,
        status: 'ACTIVE',
        skuCode: line.skuCode,
        skuVersion: line.skuVersion,
        planSnapshot: removeOrgPlanLimits(line.quotaSnapshot),
        currentPeriodStart: params.anchorTime,
        currentPeriodEnd: newPeriodEnd,
        gracePeriodEnd: null,
        frozenAt: null,
        pendingPlanCode: null,
        pendingEffectiveAt: null,
        pendingBillingCycle: null,
        pendingPlanSnapshot: null,
        pendingOrderId: null,
        lastOrderId: params.sourceRefId,
        hasEverSubscribedFormal: true,
        currentPeriodPaidMicros: nextPeriodPaidMicros,
      });

      const schedules = buildCreditSchedules({
        subscriptionId: sub.id,
        sourceOrderId: params.sourceRefId,
        periodStart: params.anchorTime,
        periodEnd: newPeriodEnd,
        cycle: targetCycle,
        monthlyGrantPoints: line.monthlyGrantPoints,
        yearlyBonusPoints: 0,
        startPeriodIndex: 2,
        includeYearlyBonusSchedule: false,
      });
      await deps.subStore.insertCreditSchedulesIdempotent(params.tx, params.tenantId, schedules);

      await grantBucket({
        keySuffix: 'upgrade_month_1',
        points: upg.immediateMonthlyGrantPoints,
        bucketCategory: 'SUBSCRIPTION',
        priority: 2,
        expiresAt: firstMonthEnd.getTime() > newPeriodEnd.getTime() ? newPeriodEnd : firstMonthEnd,
        sourceType: 'PLAN_MONTHLY_GRANT',
        meta: { skuCode: line.skuCode, periodIndex: 1 },
      });
      await grantBucket({
        keySuffix: 'upgrade_yearly_bonus',
        points: upg.immediateYearlyBonusPoints,
        bucketCategory: 'SUBSCRIPTION',
        priority: 2,
        expiresAt: newPeriodEnd,
        sourceType: 'PLAN_YEARLY_BONUS',
        meta: { skuCode: line.skuCode },
      });
      await recordFulfilledSegmentInTx(params.tx, params.tenantId, {
        subscriptionId: sub.id,
        orderId: params.sourceRefId,
        planCode: line.planCode!,
        billingCycle: targetCycle,
        startAt: params.anchorTime,
        endAt: newPeriodEnd,
        anchorAt: params.anchorTime,
        state: 'ACTIVE',
        paidMicros: line.payAmountMicros,
        purchasePrices: line.purchasePrices ?? null,
        monthlyGrantPoints: line.monthlyGrantPoints,
        carryOverFromOrderId: sub.lastOrderId,
        carryOverResidualMicros: upg.oldResidualMicros,
      });
    }
  } else if (params.bizType === 'PLAN_RENEWAL') {
    const line = planLine!;
    const renew = params.snapshot.renewalContext!;
    const targetCycle = renew.targetBillingCycle;
    const targetPlan = renew.targetPlanCode;
    const period = calculateRenewalPeriod({
      status: sub.status,
      currentPeriodEnd: sub.currentPeriodEnd,
      targetCycle,
      now: params.anchorTime,
    });

    if (period.isAdvanceRenewal) {
      const isDowngradeRenewal = PLAN_CODE_RANKS[targetPlan] < PLAN_CODE_RANKS[sub.planCode];
      if (isDowngradeRenewal) {
        // DR-02：提前续费低配时当期实付不变，将下周期新实付写入 pendingPlanSnapshot.pendingPeriodPaidMicros 待切档生效日写入
        assertValidSubscriptionTransition(sub.status, 'PENDING_DOWNGRADE');
        await deps.subStore.updateSubscription(params.tx, params.tenantId, {
          status: 'PENDING_DOWNGRADE',
          currentPeriodEnd: period.newPeriodEnd,
          pendingPlanCode: targetPlan,
          pendingEffectiveAt: period.newPeriodStart,
          pendingBillingCycle: targetCycle,
          pendingPlanSnapshot: {
            ...removeOrgPlanLimits(line.quotaSnapshot),
            pendingPeriodPaidMicros: line.payAmountMicros,
          },
          pendingOrderId: params.sourceRefId,
          gracePeriodEnd: null,
          frozenAt: null,
          lastOrderId: params.sourceRefId,
          hasEverSubscribedFormal: true,
        });
      } else {
        // DR-02：同档提前续费叠加实付金额，与顺延后的 currentPeriodEnd 总周期一致；
        // 若为 0011 迁移前未回填的存量行（currentPeriodPaidMicros === null），保持 null 让后续升档走目录价兜底，避免将 NULL 当 0 漏算原周期实付
        assertValidSubscriptionTransition(sub.status, 'ACTIVE');
        const nextPeriodPaidMicros =
          sub.currentPeriodPaidMicros === null ? null : sub.currentPeriodPaidMicros + line.payAmountMicros;
        await deps.subStore.updateSubscription(params.tx, params.tenantId, {
          planCode: targetPlan,
          billingCycle: targetCycle,
          status: 'ACTIVE',
          skuCode: line.skuCode,
          skuVersion: line.skuVersion,
          planSnapshot: removeOrgPlanLimits(line.quotaSnapshot),
          currentPeriodEnd: period.newPeriodEnd,
          pendingPlanCode: null,
          pendingEffectiveAt: null,
          pendingBillingCycle: null,
          pendingPlanSnapshot: null,
          pendingOrderId: null,
          gracePeriodEnd: null,
          frozenAt: null,
          lastOrderId: params.sourceRefId,
          hasEverSubscribedFormal: true,
          currentPeriodPaidMicros: nextPeriodPaidMicros,
        });
      }

      const schedules = buildCreditSchedules({
        subscriptionId: sub.id,
        sourceOrderId: params.sourceRefId,
        periodStart: period.newPeriodStart,
        periodEnd: period.newPeriodEnd,
        cycle: targetCycle,
        monthlyGrantPoints: line.monthlyGrantPoints,
        yearlyBonusPoints: line.bonusGrantPoints,
        startPeriodIndex: 1,
        includeYearlyBonusSchedule: true,
      });
      await deps.subStore.insertCreditSchedulesIdempotent(params.tx, params.tenantId, schedules);
      await recordFulfilledSegmentInTx(params.tx, params.tenantId, {
        subscriptionId: sub.id,
        orderId: params.sourceRefId,
        planCode: targetPlan,
        billingCycle: targetCycle,
        startAt: period.newPeriodStart,
        endAt: period.newPeriodEnd,
        anchorAt: sub.currentPeriodStart,
        state: 'SCHEDULED',
        paidMicros: line.payAmountMicros,
        purchasePrices: line.purchasePrices ?? null,
        monthlyGrantPoints: line.monthlyGrantPoints,
      });
    } else {
      // 宽限期/冻结期恢复续费：立即切换为目标套餐并重启新周期，降级无损不冻结门店或子账号
      assertValidSubscriptionTransition(sub.status, 'ACTIVE');
      const firstMonthEnd = addCalendarMonths(period.newPeriodStart, 1);

      await deps.subStore.updateSubscription(params.tx, params.tenantId, {
        planCode: targetPlan,
        billingCycle: targetCycle,
        status: 'ACTIVE',
        skuCode: line.skuCode,
        skuVersion: line.skuVersion,
        planSnapshot: removeOrgPlanLimits(line.quotaSnapshot),
        currentPeriodStart: period.newPeriodStart,
        currentPeriodEnd: period.newPeriodEnd,
        gracePeriodEnd: null,
        frozenAt: null,
        pendingPlanCode: null,
        pendingEffectiveAt: null,
        pendingBillingCycle: null,
        pendingPlanSnapshot: null,
        pendingOrderId: null,
        lastOrderId: params.sourceRefId,
        hasEverSubscribedFormal: true,
        currentPeriodPaidMicros: line.payAmountMicros,
      });

      const schedules = buildCreditSchedules({
        subscriptionId: sub.id,
        sourceOrderId: params.sourceRefId,
        periodStart: period.newPeriodStart,
        periodEnd: period.newPeriodEnd,
        cycle: targetCycle,
        monthlyGrantPoints: line.monthlyGrantPoints,
        yearlyBonusPoints: 0,
        startPeriodIndex: 2,
        includeYearlyBonusSchedule: false,
      });
      await deps.subStore.insertCreditSchedulesIdempotent(params.tx, params.tenantId, schedules);

      await grantBucket({
        keySuffix: 'renew_month_1',
        points: line.monthlyGrantPoints,
        bucketCategory: 'SUBSCRIPTION',
        priority: 2,
        expiresAt: firstMonthEnd.getTime() > period.newPeriodEnd.getTime() ? period.newPeriodEnd : firstMonthEnd,
        sourceType: 'PLAN_MONTHLY_GRANT',
        meta: { skuCode: line.skuCode, periodIndex: 1 },
      });
      await grantBucket({
        keySuffix: 'renew_yearly_bonus',
        points: line.bonusGrantPoints,
        bucketCategory: 'SUBSCRIPTION',
        priority: 2,
        expiresAt: period.newPeriodEnd,
        sourceType: 'PLAN_YEARLY_BONUS',
        meta: { skuCode: line.skuCode },
      });
      await recordFulfilledSegmentInTx(params.tx, params.tenantId, {
        subscriptionId: sub.id,
        orderId: params.sourceRefId,
        planCode: targetPlan,
        billingCycle: targetCycle,
        startAt: period.newPeriodStart,
        endAt: period.newPeriodEnd,
        anchorAt: period.newPeriodStart,
        state: 'ACTIVE',
        paidMicros: line.payAmountMicros,
        purchasePrices: line.purchasePrices ?? null,
        monthlyGrantPoints: line.monthlyGrantPoints,
      });
    }
  }

  // 3. 原子刷新 tenants.status 与 tenants.entitlements_snapshot
  await deps.entitlementSync.syncInTx(params.tx, params.tenantId, params.anchorTime);

  return { afterCommit: () => runAllAfterCommits(afterCommits) };
}

/** 向 994 OrderFulfillmentRegistry 注册 subscription 域全部 5 类 bizType 处理器 */
export function registerSubscriptionFulfillmentHandlers(
  registry: OrderFulfillmentRegistry,
  deps: SubscriptionFulfillmentDeps & {
    readonly beforeRefundCreate?: OrderFulfillmentHandler['beforeRefundCreate'];
    readonly onOrderRefunded?: OrderFulfillmentHandler['onOrderRefunded'];
    readonly onOrderRefundFailed?: OrderFulfillmentHandler['onOrderRefundFailed'];
  },
): void {
  const handler: OrderFulfillmentHandler = {
    async onOrderPaid({ tx, order, traceId }) {
      const snapshot = order.bizSnapshot as unknown as SubscriptionOrderBizSnapshot | null;
      if (!snapshot || snapshot.schemaVersion !== 1) {
        throw new OrderSnapshotConflictError('订阅订单缺少有效的 bizSnapshot v1');
      }
      const anchorTime = order.paidAt ?? order.createdAt;
      return applyFulfillmentInTx(deps, {
        tx: tx as TenantTx,
        tenantId: order.tenantId,
        sourceRefId: order.id,
        bizType: order.bizType as SubscriptionOrderBizType,
        snapshot,
        actorUserId: SYSTEM_PAYMENT_ACTOR_ID,
        traceId,
        anchorTime,
      });
    },

    beforeRefundCreate: deps.beforeRefundCreate,
    onOrderRefunded: deps.onOrderRefunded,
    onOrderRefundFailed: deps.onOrderRefundFailed,
  };

  for (const bizType of SUBSCRIPTION_ORDER_BIZ_TYPES) {
    registry.register(SUBSCRIPTION_BIZ_DOMAIN, bizType, handler);
  }
}
