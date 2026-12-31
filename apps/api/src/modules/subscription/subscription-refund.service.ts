import { createRefundQuotes } from './refund-quote.service.js';
import { createEntitlementRecovery } from './recover-entitlements.js';
import {
  addCalendarMonths,
  allocateRefundPayments,
  billingCycleToMonths,
  evaluateSubscriptionRefundPolicy,
  PLAN_CATALOG,
  serviceMonthBoundary,
  subscriptionRefundValue,
  unusedPackValue,
  unusedServiceValue,
  type SubscriptionRefundPreviewResult,
} from '@lingshu/billing';
import { subscriptionSegmentRepository as segRepo, type TenantTx } from '@lingshu/db';
import {
  AppError,
  SUBSCRIPTION_BIZ_DOMAIN,
  SYSTEM_PAYMENT_ACTOR_ID,
  type RefundQuoteRequest,
  type RefundConfirmation,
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
  createPlanRefundHooks,
  runAllAfterCommits,
  type RefundPlanService,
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
  /** 预约退款计划服务：联合/预约退款成功后撤销服务段并重排 */
  readonly refundPlanService?: RefundPlanService;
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

/** 把精确分数结果经支付分摊取整为分；存在无法补足的尾差（manualReview）时阻断并转人工（P1-2） */
function finalizeStandard(
  basePreview: SubscriptionRefundPreviewResult,
  order: OrderEntity,
  raw: ReturnType<typeof subscriptionRefundValue>,
  paidMicros: bigint,
  returnedMicros: bigint,
  paymentRemainingMicros: bigint,
): SubscriptionRefundPreviewResult {
  const allocated = allocateRefundPayments([
    {
      paymentId: order.id,
      paidAt: order.paidAt ?? order.createdAt,
      paymentRemainingMicros,
      ranges: [{ raw, inheritedCapMicros: paidMicros, returnedMicros, pendingMicros: 0n }],
    },
  ]);
  if (allocated.manualReviewMicros > 0n) return { ...basePreview, allowed: false, maxRefundableMicros: 0 };
  const maxMicros = Number(allocated.payments[0]?.amountMicros ?? 0n);
  return { ...basePreview, allowed: maxMicros > 0, maxRefundableMicros: maxMicros };
}

/**
 * 984 商业退款试算、客诉折让旁路与逆向回滚服务（商业模式 v2：零 Add-on、零门店/子账号阻断、退款不恢复首月特惠资格）
 */
export function createSubscriptionRefundService(deps: SubscriptionRefundServiceDeps) {
  async function previewWithOrder(
    adminCtx: TenantContext,
    order: OrderEntity,
    input: {
      readonly refundMode: RefundQuoteRequest['refundMode'];
      readonly targetLineItemIds?: readonly string[];
    },
    now: Date = new Date(),
    tx?: TenantTx,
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

    // 禁止把越界段静默过滤成另一份可提交的报价，也不能把显式空集合扩大为整单。
    const requested = input.targetLineItemIds;
    const valid = new Set(snapshot.lineItems.map(line => line.lineItemId));
    if (requested && (!requested.length || new Set(requested).size !== requested.length ||
      requested.some(id => !valid.has(id)) || input.refundMode === 'GOODWILL_ALLOWANCE')) {
      throw AppError.validation({ targetLineItemIds: ['退款明细重复、不属于本单或与退款方式不匹配'] });
    }

    // 管理端上下文 tenantId 为 tn_platform，调用 995 前必须显式覆写为 order.tenantId
    const targetTenantCtx: TenantContext = { ...adminCtx, tenantId: order.tenantId };
    const creditUsage = await deps.creditQueryPort.getSourceBatchUsage(targetTenantCtx, SUBSCRIPTION_BIZ_DOMAIN, order.id, tx);
    const prevRecords = await deps.subStore.listRefundRecordsByOrder(order.tenantId, order.id, tx);

    const alreadyRefundedLineItemIds = prevRecords
      .filter((r) => r.rollbackStatus === 'ROLLED_BACK')
      .flatMap((r) => r.targetLineItemIds);

    if (requested?.some(id => alreadyRefundedLineItemIds.includes(id))) {
      throw AppError.conflict('所选明细已退款，请刷新订单');
    }
    const period = resolveOrderServicePeriod(order, snapshot);
    const basePreview = evaluateSubscriptionRefundPolicy({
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
      orderServicePeriod: period,
      now,
    });

    // 952 R1/R4/BR-02/03/06 + 899 B-07/D3：标准退订若仍有未退明细与实付余量且具备定价快照，直接进入精确分数与季度封顶算法，不再被 984 creditCap=0 阻断
    if (
      input.refundMode === 'STANDARD_REVOKE' &&
      basePreview.effectiveLineItemIds.length > 0 &&
      order.payableAmountMicros > order.refundedAmountMicros
    ) {
      const effectiveLines = snapshot.lineItems.filter((l) =>
        basePreview.effectiveLineItemIds.includes(l.lineItemId),
      );
      const singleLine = effectiveLines.length === 1 ? effectiveLines[0] : null;
      const paidMicros = BigInt(order.payableAmountMicros);
      const returnedMicros = BigInt(order.refundedAmountMicros);
      const paymentRemainingMicros = paidMicros > returnedMicros ? paidMicros - returnedMicros : 0n;
      const buckets = await deps.creditQueryPort.listSourceBuckets(targetTenantCtx, SUBSCRIPTION_BIZ_DOMAIN, order.id, tx);

      // P1-2 / AC-10 + 899 B-07：同周期升档按补差金额与剩余服务期估值；仅在增量桶未过期且处于首账单月时计入当月增量消耗，绝不用单月增量桶归零整年补差
      if (
        order.bizType === 'PLAN_UPGRADE' &&
        snapshot.upgradeContext?.upgradeMode === 'SAME_CYCLE' &&
        period
      ) {
        const delta = buckets.find((b) => b.sourceType === 'PLAN_UPGRADE_DELTA');
        const deltaActive = delta && delta.totalPoints > 0 && (!delta.expiresAt || now.getTime() < delta.expiresAt.getTime());
        const raw = unusedServiceValue(
          paidMicros,
          period.start,
          period.end,
          now,
          deltaActive
            ? {
                base: BigInt(delta.totalPoints),
                netUsed: BigInt(Math.max(0, delta.totalPoints - delta.remainingPoints)),
              }
            : { base: 1n, netUsed: 0n },
        );
        return finalizeStandard(basePreview, order, raw, paidMicros, returnedMicros, paymentRemainingMicros);
      }

      if (
        singleLine?.skuType === 'PLAN' &&
        singleLine.billingCycle &&
        singleLine.purchasePrices &&
        singleLine.purchasePrices.standardMonthlyMicros > 0 &&
        singleLine.purchasePrices.standardQuarterlyMicros > 0 &&
        period
      ) {
        const monthCount = billingCycleToMonths(singleLine.billingCycle);
        if (monthCount === 1 || monthCount === 3 || monthCount === 12) {
          const monthlyBase = BigInt(Math.max(0, singleLine.monthlyGrantPoints));
          // 仅当前服务月的基础月赠净消耗参与比例；历史已结束月按完整月价，未来月为零（不再把整单历史过期桶当作当月消耗）
          const months = Array.from({ length: monthCount }, (_, idx) => {
            const start = serviceMonthBoundary(period.start, idx);
            const end = serviceMonthBoundary(period.start, idx + 1);
            const inCurrentMonth = now >= start && now < end;
            const bucket = buckets.find(
              (b) => b.sourceType === 'PLAN_MONTHLY_GRANT' && Number(b.meta?.periodIndex) === idx + 1,
            );
            const used = bucket ? BigInt(Math.max(0, bucket.totalPoints - bucket.remainingPoints)) : 0n;
            return { base: monthlyBase, netUsed: inCurrentMonth ? (used > monthlyBase ? monthlyBase : used) : 0n };
          });
          // 额外赠分按购买时月价折价；缺折价约定（无赠分基数）时若已使用赠分则转人工
          const bonus = buckets.find((b) => b.sourceType === 'PLAN_YEARLY_BONUS');
          const bonusUsed = bonus ? BigInt(Math.max(0, bonus.totalPoints - bonus.remainingPoints)) : 0n;
          if (bonusUsed > 0n && monthlyBase === 0n) {
            return { ...basePreview, allowed: false, maxRefundableMicros: 0 };
          }
          const raw = subscriptionRefundValue({
            anchor: period.start,
            at: now,
            paidMicros,
            monthlyMicros: BigInt(singleLine.purchasePrices.standardMonthlyMicros),
            quarterlyMicros: BigInt(singleLine.purchasePrices.standardQuarterlyMicros),
            months,
            ...(bonusUsed > 0n ? { gift: { used: bonusUsed, agreedMonthlyBase: monthlyBase } } : {}),
          });
          return finalizeStandard(basePreview, order, raw, paidMicros, returnedMicros, paymentRemainingMicros);
        }
      }

      if (
        (singleLine?.skuType === 'CREDIT_PACK' || singleLine?.skuType === 'TRIAL_PACK') &&
        creditUsage.grantedPoints > 0
      ) {
        const raw = unusedPackValue(
          paidMicros,
          BigInt(creditUsage.grantedPoints),
          BigInt(Math.max(0, creditUsage.remainingPoints)),
        );
        const allocated = allocateRefundPayments([
          {
            paymentId: order.id,
            paidAt: order.paidAt ?? order.createdAt,
            paymentRemainingMicros,
            ranges: [{ raw, inheritedCapMicros: paidMicros, returnedMicros, pendingMicros: 0n }],
          },
        ]);
        const maxMicros = Number(allocated.payments[0]?.amountMicros ?? 0n);
        return { ...basePreview, allowed: maxMicros > 0, maxRefundableMicros: maxMicros };
      }
    }

    return basePreview;
  }

  const planHooks = () => {
    if (!deps.refundPlanService) throw AppError.conflict('退款计划服务不可用');
    return createPlanRefundHooks({
      subStore: deps.subStore,
      refundPlanService: deps.refundPlanService,
    });
  };
  const quotes = createRefundQuotes(deps, previewWithOrder);
  async function confirmRefund(ctx: TenantContext, command: RefundConfirmation) {
    const { request } = await quotes.resolve(ctx, command);
    const { tenantId, quoteId, reason, idempotencyKey } = command;
    const result = await deps.refundService.createRefund(ctx, {
      orderId: request.orderId, amountMicros: Number(command.amountMicros), reason, idempotencyKey,
    }, quoteId);
    // 资金单可幂等回放，仍须校验商业请求，防止不同报价共用一个退款键。
    const record = await deps.subStore.runInTenantTx(tenantId, tx =>
      deps.subStore.findRefundRecordByIdempotencyKey(tx, tenantId, idempotencyKey));
    if (!record || record.calcSnapshot.quoteId !== quoteId || record.operatorUserId !== ctx.userId ||
      record.reason !== reason || record.refundOrderId !== result.refund.id || result.refund.isDuplicatePaymentRefund) {
      throw AppError.conflict('该退款幂等键已绑定不同请求');
    }
    return { ...result, refundRecordId: record.id, refundMode: record.refundMode };
  }

  async function beforeRefundCreate(ctx: OrderBeforeRefundCreateContext): Promise<void> {
    const tx = ctx.tx as TenantTx;
    const { tenantId } = ctx.order;
    const { businessQuoteId: quoteId, operatorUserId, reason, idempotencyKey, amountMicros } = ctx;
    if (ctx.refundPlanId) return planHooks().beforeRefundCreate(ctx);
    if (!quoteId) throw AppError.of({
      code: 'REFUND_NOT_ALLOWED', httpStatus: 400, message: '缺少有效退款报价，请重新试算',
    });
    // 复核、消费报价、绑定商业记录与创建资金单共享订单事务，任何失败都不能留下占额。
    const { request, result } = await quotes.accept(tx, ctx.order, {
      tenantId, userId: operatorUserId, role: 'platform_admin', traceId: ctx.traceId,
    }, { tenantId, quoteId, amountMicros: String(amountMicros), idempotencyKey, reason });
    const record = await deps.subStore.upsertRefundRecordInitiated(tx, tenantId, {
      orderId: ctx.order.id, idempotencyKey, refundMode: request.refundMode, amountMicros, reason,
      targetLineItemIds: result.effectiveLineItemIds, calcSnapshot: { ...result }, operatorUserId,
    });
    if (record.calcSnapshot.quoteId !== quoteId || record.refundOrderId || record.rollbackStatus !== 'PENDING') {
      throw AppError.conflict('该退款键已被占用');
    }
    await deps.subStore.updateRefundRecordStatus(tx, tenantId, record.id, 'PENDING', { refundOrderId: ctx.refundId });
    if (request.refundMode === 'STANDARD_REVOKE' && deps.refundPlanService) {
      await deps.refundPlanService.pauseOrderSegmentsInTx(tx, tenantId, ctx.order.id, `pause:${ctx.refundId}`, await segRepo.clock(tx));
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
    if (refund.refundPlanId) return planHooks().onOrderRefunded({ tx, order, refund, traceId });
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

    const liveSegments = deps.refundPlanService
      ? await deps.refundPlanService.listLiveSegmentIds(pgTx, order.tenantId, order.id)
      : [];
    if (sub && order.bizType !== 'TRIAL_PACK_PURCHASE' && sub.lastOrderId !== order.id && !liveSegments.length) {
      throw AppError.conflict('订阅来源已变化，需核对后续订单再回收');
    }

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

    const segmentHandled = liveSegments.length > 0 && deps.refundPlanService
      ? (await deps.refundPlanService.applyImmediateSegmentRefundInTx(pgTx, order.tenantId, {
          orderId: order.id, now, sourceKey: `refund:${refund.id}`,
        })).handled
      : false;

    if (!segmentHandled && (order.bizType === 'TRIAL_PACK_PURCHASE' || order.bizType === 'PLAN_PURCHASE')) {
      // 体验包与正式套餐可先后购买，旧体验退款只撤销该来源剩余积分。
      if (sub && sub.lastOrderId === order.id) {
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
    } else if (!segmentHandled && order.bizType === 'PLAN_UPGRADE' && snapshot.upgradeContext && sub) {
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
    } else if (!segmentHandled && order.bizType === 'PLAN_RENEWAL' && snapshot.renewalContext && sub) {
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
    recoverEntitlements: createEntitlementRecovery(deps.orderService, deps.subStore, onOrderRefunded),
    quoteRefund: quotes.quote,
    confirmRefund,
    beforeRefundCreate,
    onOrderRefunded,
    onOrderRefundFailed: async (ctx: Parameters<NonNullable<OrderFulfillmentHandler['onOrderRefundFailed']>>[0]) => {
      if (ctx.refund.refundPlanId) return planHooks().onOrderRefundFailed(ctx);
      if (!deps.refundPlanService) return;
      const tx = ctx.tx as TenantTx;
      // 恢复暂停并顺延订阅终点、积分有效期，补发被拦住的到期发放（BR-20 / AC-40）
      const afterCommit = await deps.refundPlanService.recoverOrderPauseInTx(
        tx, ctx.order.tenantId, ctx.order.id, `resume:${ctx.refund.id}`, await segRepo.clock(tx),
      );
      return { afterCommit };
    },
  };
}
