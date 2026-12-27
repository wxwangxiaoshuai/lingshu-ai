import { AppError, SUBSCRIPTION_BIZ_DOMAIN, type RecoverEntitlements, type TenantContext } from '@lingshu/shared';
import type { OrderFulfillmentHandler, OrderService } from '@lingshu/core-domains/order';
import type { SubscriptionStore } from '@lingshu/core-domains/subscription';

// 只注入读订单与回收钩子，补办路径没有渠道派发能力。幂等键沿用原退款键。
export function createEntitlementRecovery(
  orders: Pick<OrderService, 'getAdminOrderDetail'>,
  store: SubscriptionStore,
  recover: NonNullable<OrderFulfillmentHandler['onOrderRefunded']>,
) {
  return async (ctx: TenantContext, input: RecoverEntitlements) => {
    const { tenantId, orderId, refundId, recordId, idempotencyKey } = input;
    const { order, refunds } = await orders.getAdminOrderDetail(orderId);
    const refund = refunds.find(row => row.id === refundId);
    if (order.tenantId !== tenantId || order.bizDomain !== SUBSCRIPTION_BIZ_DOMAIN ||
      !refund || refund.tenantId !== tenantId || refund.orderId !== orderId) throw AppError.notFound('退款单不存在');
    if (refund.status !== 'SUCCEEDED' || refund.isDuplicatePaymentRefund ||
      refund.paymentTransactionId !== order.paidTxId || refund.idempotencyKey !== idempotencyKey) {
      throw AppError.conflict('仅可补办原支付已成功退款的权益回收');
    }
    const result = await store.runInTenantTx(tenantId, async tx => {
      const record = await store.findRefundRecordByIdempotencyKey(tx, tenantId, idempotencyKey);
      if (!record || record.id !== recordId || record.orderId !== orderId || record.amountMicros !== refund.amountMicros ||
        record.refundMode !== 'STANDARD_REVOKE' || (record.refundOrderId && record.refundOrderId !== refundId)) {
        throw AppError.conflict('退款记录不匹配或无需回收');
      }
      if (record.rollbackStatus === 'ROLLED_BACK') return;
      // 旧单不得覆盖之后购买或续费形成的权益，变更链必须先重算。
      if (order.bizType !== 'CREDIT_PACK_PURCHASE' && order.bizType !== 'TRIAL_PACK_PURCHASE') {
        const sub = await store.ensureAndLockSubscription(tx, tenantId, new Date());
        if (sub.lastOrderId !== orderId || (sub.pendingOrderId && sub.pendingOrderId !== orderId)) {
          throw AppError.conflict('订阅来源已变化，需要先核对后续订单');
        }
      }
      const hook = await recover({ tx, order, refund, traceId: ctx.traceId });
      const updated = await store.findRefundRecordByIdempotencyKey(tx, tenantId, idempotencyKey);
      if (updated?.rollbackStatus !== 'ROLLED_BACK') throw AppError.conflict('缺少权益回收凭据');
      await store.appendAudit(tx, { tenantId, actorUserId: ctx.userId, traceId: ctx.traceId, clientIp: ctx.clientIp ?? null,
        action: 'subscription.refund.recovered', targetType: 'order', targetId: orderId, afterSnapshot: { refundId, recordId } });
      return hook;
    });
    await result?.afterCommit?.();
    return { refundId, recordId, rollbackStatus: 'ROLLED_BACK' as const };
  };
}
