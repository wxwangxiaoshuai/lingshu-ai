import type { TenantTx } from '@lingshu/db';
import { subscriptionSegmentRepository as segRepo } from '@lingshu/db';
import { AppError } from '@lingshu/shared';
import type { OrderFulfillmentHandler } from '../order/order-fulfillment.registry.js';
import type { RefundPlanService } from './refund-plan.service.js';
import type { SubscriptionStore } from './subscription.store.js';

export interface PlanRefundHooksDeps {
  readonly subStore: SubscriptionStore;
  readonly refundPlanService: RefundPlanService;
}

/**
 * 952 预约/联合退款订单钩子（api 与 job-worker 共用）：
 * - beforeRefundCreate：以已受理计划背书，校验分摊额；
 * - onOrderRefunded：成功回调只确认这笔已入账。等齐应退支付后才按计划范围回收一次并撤段；父支付没有服务段也不抛错；
 * - onOrderRefundFailed：没有任何成功支付时才解除暂停并补发。已有成功支付则转人工，禁止整段恢复。
 */
export function createPlanRefundHooks(deps: PlanRefundHooksDeps) {
  const beforeRefundCreate = async (ctx: Parameters<NonNullable<OrderFulfillmentHandler['beforeRefundCreate']>>[0]) => {
    const tx = ctx.tx as TenantTx;
    const plan = ctx.refundPlanId
      ? await segRepo.findRefundPlanById(tx, ctx.order.tenantId, ctx.refundPlanId)
      : null;
    const alloc = plan?.allocations.find((a) => a.paymentId === ctx.order.id);
    if (!plan || plan.status !== 'ACCEPTED' || !alloc || ctx.amountMicros > Number(alloc.amountMicros)) {
      throw AppError.conflict('退款计划未受理或金额超出计划分摊额');
    }
  };

  const onOrderRefunded: NonNullable<OrderFulfillmentHandler['onOrderRefunded']> = async ({ tx, order, refund, traceId }) => {
    if (!refund.refundPlanId) throw AppError.conflict('非预约退款须由订阅退款服务处理');
    const pgTx = tx as TenantTx;
    const now = refund.refundedAt ?? new Date();
    // 退款单已在钩子外写成成功。这里只等齐应退支付；父支付对不上服务段也不得抛错。
    const settled = await deps.refundPlanService.settlePlanRefundInTx(pgTx, order.tenantId, {
      planId: refund.refundPlanId,
      now,
      traceId,
    });
    return { afterCommit: settled.afterCommit ?? (async () => undefined) };
  };

  const onOrderRefundFailed: NonNullable<OrderFulfillmentHandler['onOrderRefundFailed']> = async ({ tx, order, refund }) => {
    if (!refund.refundPlanId) return;
    return deps.refundPlanService.failPlanRefundInTx(tx as TenantTx, order.tenantId, refund.refundPlanId);
  };

  return { beforeRefundCreate, onOrderRefunded, onOrderRefundFailed };
}
