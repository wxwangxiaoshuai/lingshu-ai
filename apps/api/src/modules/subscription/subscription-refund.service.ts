import {
  addCalendarMonths,
  billingCycleToMonths,
  evaluateSubscriptionRefundPolicy,
  PLAN_CATALOG,
  type SubscriptionRefundPreviewResult,
} from '@lingshu/billing';
import type { TenantTx } from '@lingshu/db';
import {
  AppError,
  SUBSCRIPTION_BIZ_DOMAIN,
  SYSTEM_PAYMENT_ACTOR_ID,
  type AdminSubscriptionRefundCreateBody,
  type AdminSubscriptionRefundPreviewBody,
  type Logger,
  type TenantContext,
} from '@lingshu/shared';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import type { CreditService } from '@lingshu/core-domains/credit';
import type { OrderEntity } from '@lingshu/core-domains/order';
import type {
  OrderBeforeRefundCreateContext,
  OrderFulfillmentHandler,
} from '@lingshu/core-domains/order';
import type { OrderService } from '@lingshu/core-domains/order';
import type { RefundService } from '@lingshu/core-domains/order';
import {
  runAllAfterCommits,
  type SubscriptionOrderBizSnapshot,
} from '@lingshu/core-domains/subscription';
import type { EntitlementSyncService } from './entitlement-sync.service.js';
import type { SubscriptionStore } from '@lingshu/core-domains/subscription';

export interface SubscriptionRefundServiceDeps {
  readonly subStore: SubscriptionStore;
  readonly orderService: OrderService;
  readonly refundService: RefundService;
  readonly creditService: CreditService;
  readonly creditQueryPort: CreditQueryPort;
  readonly entitlementSync: EntitlementSyncService;
  readonly logger: Logger;
}

export type SubscriptionRefundService = ReturnType<typeof createSubscriptionRefundService>;

/** 按订单类型准确推算本单服务期，严禁依赖已被后续续费改写的 subscriptions 当前周期 */
function resolveOrderServicePeriod(
  order: OrderEntity,
  snapshot: SubscriptionOrderBizSnapshot,
): { readonly start: Date; readonly end: Date } | null {
  if (
    order.bizType === 'PLAN_PURCHASE' ||
    (order.bizType === 'PLAN_UPGRADE' && snapshot.upgradeContext?.upgradeMode === 'SHORT_TO_LONG')
  ) {
    const planLine = snapshot.lineItems.find((l) => l.skuType === 'PLAN');
    if (!planLine?.billingCycle) return null;
    const start = order.paidAt ?? order.createdAt;
    const end = addCalendarMonths(start, billingCycleToMonths(planLine.billingCycle));
    return { start, end };
  }
  if (snapshot.servicePeriodStart && snapshot.servicePeriodEnd) {
    return {
      start: new Date(snapshot.servicePeriodStart),
      end: new Date(snapshot.servicePeriodEnd),
    };
  }
  return null;
}

/**
 * 984 商业退款试算、客诉折让旁路与逆向回滚服务（商业模式 v2：零 Add-on、零门店/子账号阻断、退款不恢复首月特惠资格）
 */
export function createSubscriptionRefundService(deps: SubscriptionRefundServiceDeps) {
  async function previewWithOrder(
    adminCtx: TenantContext,
    order: OrderEntity,
    input: {
      readonly refundMode: AdminSubscriptionRefundPreviewBody['refundMode'];
      readonly targetLineItemIds?: readonly string[];
    },
    now: Date = new Date(),
  ): Promise<SubscriptionRefundPreviewResult> {
    if (order.bizDomain !== SUBSCRIPTION_BIZ_DOMAIN) {
      throw AppError.of({
        code: 'REFUND_NOT_ALLOWED',
        httpStatus: 400,
        message: '目标订单不属于订阅商业域',
      });
    }
    const snapshot = order.bizSnapshot as unknown as SubscriptionOrderBizSnapshot | null;
    if (!snapshot || snapshot.schemaVersion !== 1) {
      throw AppError.of({
        code: 'REFUND_NOT_ALLOWED',
        httpStatus: 400,
        message: '目标订阅订单缺少有效 bizSnapshot，无法执行策略试算',
      });
    }

    // 管理端上下文 tenantId 为 tn_platform，调用 995 前必须显式覆写为 order.tenantId
    const targetTenantCtx: TenantContext = { ...adminCtx, tenantId: order.tenantId };
    const [creditUsage, prevRecords] = await Promise.all([
      deps.creditQueryPort.getSourceBatchUsage(targetTenantCtx, SUBSCRIPTION_BIZ_DOMAIN, order.id),
      deps.subStore.listRefundRecordsByOrder(order.tenantId, order.id),
    ]);

    const alreadyRefundedLineItemIds = prevRecords
      .filter((r) => r.rollbackStatus === 'ROLLED_BACK')
      .flatMap((r) => r.targetLineItemIds);

    return evaluateSubscriptionRefundPolicy({
      refundMode: input.refundMode,
      orderPayableMicros: order.payableAmountMicros,
      orderRefundedMicros: order.refundedAmountMicros,
      lineItems: snapshot.lineItems,
      alreadyRefundedLineItemIds,
      targetLineItemIds: input.targetLineItemIds,
      creditBatchUsage: {
        grantedPoints: creditUsage.grantedPoints,
        remainingPoints: creditUsage.remainingPoints,
      },
      orderServicePeriod: resolveOrderServicePeriod(order, snapshot),
      now,
    });
  }

  async function previewRefund(
    adminCtx: TenantContext,
    input: AdminSubscriptionRefundPreviewBody,
  ): Promise<SubscriptionRefundPreviewResult> {
    const { order } = await deps.orderService.getAdminOrderDetail(input.orderId);
    return previewWithOrder(adminCtx, order, input);
  }

  async function createRefund(adminCtx: TenantContext, input: AdminSubscriptionRefundCreateBody) {
    const { order } = await deps.orderService.getAdminOrderDetail(input.orderId);
    const preview = await previewWithOrder(adminCtx, order, input);

    if (input.amountMicros > preview.maxRefundableMicros) {
      throw AppError.of({
        code: 'REFUND_AMOUNT_EXCEEDED',
        httpStatus: 422,
        message: `申请退款金额超出策略允许上限（最大可退 ${preview.maxRefundableMicros} 微元）`,
        meta: { maxRefundableMicros: preview.maxRefundableMicros },
      });
    }

    const record = await deps.subStore.upsertRefundRecordInitiated(order.tenantId, {
      orderId: order.id,
      idempotencyKey: input.idempotencyKey,
      refundMode: input.refundMode,
      targetLineItemIds: preview.effectiveLineItemIds,
      amountMicros: input.amountMicros,
      reason: input.reason,
      calcSnapshot: preview as unknown as Record<string, unknown>,
      operatorUserId: adminCtx.userId,
    });

    try {
      const res = await deps.refundService.createRefund(adminCtx, {
        orderId: order.id,
        amountMicros: input.amountMicros,
        reason: input.reason,
        idempotencyKey: input.idempotencyKey,
      });
      await deps.subStore.bindRefundOrderId(order.tenantId, record.id, res.refund.id);
      return {
        refund: res.refund,
        order: res.order,
        refundRecordId: record.id,
        refundMode: input.refundMode,
      };
    } catch (err) {
      const isExplicit4xx =
        err instanceof AppError && !err.retryable && err.httpStatus >= 400 && err.httpStatus < 500;
      if (isExplicit4xx) {
        await deps.subStore.markRefundRecordFailedIfPending(order.tenantId, record.id);
      }
      throw err;
    }
  }

  /** 994 常规退款前置钩子，彻底阻断绕过 984 策略门禁直调 994 裸退款接口 */
  async function beforeRefundCreate(ctx: OrderBeforeRefundCreateContext): Promise<void> {
    const pgTx = ctx.tx as TenantTx;
    const record = await deps.subStore.findRefundRecordByIdempotencyKey(
      pgTx,
      ctx.order.tenantId,
      ctx.idempotencyKey,
    );
    if (!record || record.orderId !== ctx.order.id || record.amountMicros !== ctx.amountMicros) {
      throw AppError.of({
        code: 'REFUND_NOT_ALLOWED',
        httpStatus: 400,
        message: '订阅商业订单必须通过订阅商业退款入口（/api/v1/admin/subscriptions/refunds）经策略门禁发起退款',
      });
    }
  }

  /** 994 退款成功终态回调（降级无损不冻结门店/子账号，退款绝不重置 hasEverSubscribedFormal） */
  const onOrderRefunded: NonNullable<OrderFulfillmentHandler['onOrderRefunded']> = async ({
    tx,
    order,
    refund,
    traceId,
  }) => {
    const pgTx = tx as TenantTx;
    const now = refund.refundedAt ?? new Date();
    const record = await deps.subStore.findRefundRecordByIdempotencyKey(
      pgTx,
      order.tenantId,
      refund.idempotencyKey,
    );
    if (!record) {
      deps.logger.error(
        { traceId, orderId: order.id, refundId: refund.id, idempotencyKey: refund.idempotencyKey },
        'onOrderRefunded 未找到对应的 subscription_refund_records，跳过自动回滚',
      );
      return;
    }
    if (record.rollbackStatus === 'ROLLED_BACK' || record.rollbackStatus === 'SKIPPED_GOODWILL') {
      return;
    }

    if (record.refundMode === 'GOODWILL_ALLOWANCE') {
      await deps.subStore.updateRefundRecordStatus(pgTx, order.tenantId, record.id, 'SKIPPED_GOODWILL', {
        refundOrderId: refund.id,
        settledAt: now,
      });
      await deps.subStore.appendAudit(pgTx, {
        tenantId: order.tenantId,
        actorUserId: record.operatorUserId,
        action: 'subscription.refund.goodwill_allowance',
        targetType: 'order',
        targetId: order.id,
        traceId,
        afterSnapshot: {
          refundId: refund.id,
          refundRecordId: record.id,
          amountMicros: refund.amountMicros,
          reason: record.reason,
        },
      });
      return;
    }

    const snapshot = order.bizSnapshot as unknown as SubscriptionOrderBizSnapshot | null;
    if (!snapshot || snapshot.schemaVersion !== 1) return;

    const afterCommits: Array<() => Promise<void>> = [];
    const targetTenantCtx: TenantContext = {
      traceId,
      tenantId: order.tenantId,
      userId: SYSTEM_PAYMENT_ACTOR_ID,
      role: 'platform_admin',
    };

    const sub =
      order.bizType !== 'CREDIT_PACK_PURCHASE'
        ? await deps.subStore.ensureAndLockSubscription(pgTx, order.tenantId, now)
        : null;

    // 回收该订单来源的所有未用积分桶（含衍生月赠结转桶，因结转桶继承了 sourceRefId = order.id）
    await deps.subStore.cancelPendingSchedulesBySourceOrder(pgTx, order.tenantId, order.id, refund.id);
    const revokeRes = await deps.creditService.revokeBySource(targetTenantCtx, {
      tx: pgTx,
      idempotencyKey: `sub:revoke:${order.id}:${refund.id}`,
      sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
      sourceRefId: order.id,
      mode: 'REVOKE_REMAINING',
      reason: `订阅退款回收（${refund.id}）`,
    });
    if (revokeRes.afterCommit) afterCommits.push(revokeRes.afterCommit);

    if (order.bizType === 'TRIAL_PACK_PURCHASE' || order.bizType === 'PLAN_PURCHASE') {
      if (sub) {
        // BR-04：绝不重置 hasEverSubscribedFormal，防止退款后重复享受首月 ¥99 特惠
        await deps.subStore.updateSubscription(pgTx, order.tenantId, {
          status: 'FROZEN_READONLY',
          frozenAt: now,
          gracePeriodEnd: null,
          pendingPlanCode: null,
          pendingEffectiveAt: null,
          pendingBillingCycle: null,
          pendingPlanSnapshot: null,
          pendingOrderId: null,
        });
      }
    } else if (order.bizType === 'PLAN_UPGRADE' && snapshot.upgradeContext && sub) {
      const prev = snapshot.upgradeContext.previousSnapshot;
      await deps.subStore.updateSubscription(pgTx, order.tenantId, {
        planCode: prev.planCode,
        billingCycle: prev.billingCycle,
        skuCode: prev.skuCode,
        skuVersion: prev.skuVersion,
        status: prev.status,
        pendingPlanCode: prev.pendingPlanCode,
        planSnapshot: prev.planSnapshot,
        currentPeriodStart: new Date(prev.currentPeriodStart),
        currentPeriodEnd: new Date(prev.currentPeriodEnd),
        ...(prev.previousPeriodPaidMicros !== undefined
          ? { currentPeriodPaidMicros: prev.previousPeriodPaidMicros }
          : {}),
      });
      await deps.subStore.restoreSchedulesCancelledByOrder(pgTx, order.tenantId, order.id);
      if (snapshot.upgradeContext.upgradeMode === 'SAME_CYCLE') {
        const prevMonthlyPts = prev.monthlyGrantPoints ?? PLAN_CATALOG[prev.planCode].monthlyGrantPoints;
        await deps.subStore.updatePendingMonthlyGrantPoints(pgTx, order.tenantId, sub.id, prevMonthlyPts);
      }
    } else if (order.bizType === 'PLAN_RENEWAL' && snapshot.renewalContext && sub) {
      const renew = snapshot.renewalContext;
      await deps.subStore.updateSubscription(pgTx, order.tenantId, {
        planCode: renew.previousPlanCode,
        billingCycle: renew.previousBillingCycle,
        status: renew.previousStatus,
        planSnapshot: renew.previousPlanSnapshot,
        currentPeriodEnd: new Date(renew.previousPeriodEnd),
        pendingEffectiveAt: null,
        pendingBillingCycle: null,
        pendingPlanSnapshot: null,
        pendingOrderId: null,
        ...(renew.previousPeriodPaidMicros !== undefined
          ? { currentPeriodPaidMicros: renew.previousPeriodPaidMicros }
          : {}),
      });
    }

    if (order.bizType !== 'CREDIT_PACK_PURCHASE') {
      await deps.entitlementSync.syncInTx(pgTx, order.tenantId, now);
    }

    await deps.subStore.updateRefundRecordStatus(pgTx, order.tenantId, record.id, 'ROLLED_BACK', {
      refundOrderId: refund.id,
      settledAt: now,
    });
    await deps.subStore.appendAudit(pgTx, {
      tenantId: order.tenantId,
      actorUserId: record.operatorUserId,
      action: 'subscription.refund.rolled_back',
      targetType: 'order',
      targetId: order.id,
      traceId,
      afterSnapshot: {
        refundId: refund.id,
        refundRecordId: record.id,
        amountMicros: refund.amountMicros,
        targetLineItemIds: record.targetLineItemIds,
        revokedCredits: true,
      },
    });

    return { afterCommit: () => runAllAfterCommits(afterCommits) };
  };

  return {
    previewRefund,
    createRefund,
    beforeRefundCreate,
    onOrderRefunded,
  };
}
