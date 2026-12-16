import type { AnyDbTx, OrderItemSnapshot } from '@lingshu/db';
import type {
  OrderFulfillmentStatus,
  OrderId,
  OrderPaymentStatus,
  PaymentChannelCode,
  PaymentTransactionId,
  PaymentTxStatus,
  RefundDispatchState,
  RefundOrderId,
  RefundOrderStatus,
  TenantId,
  UserId,
} from '@lingshu/shared';

export type { OrderItemSnapshot };

/** 订单实体领域视图 */
export interface OrderEntity {
  readonly id: OrderId;
  readonly tenantId: TenantId;
  readonly idempotencyKey: string;
  readonly bizDomain: string;
  readonly bizType: string;
  readonly bizRefId: string | null;
  readonly exclusiveGroup: string | null;
  readonly subject: string;
  readonly currency: string;
  readonly originalAmountMicros: number;
  readonly discountAmountMicros: number;
  readonly payableAmountMicros: number;
  readonly refundedAmountMicros: number;
  readonly paymentStatus: OrderPaymentStatus;
  readonly fulfillmentStatus: OrderFulfillmentStatus;
  readonly paidTxId: PaymentTransactionId | null;
  readonly itemsSnapshot: readonly OrderItemSnapshot[];
  readonly bizPayload: Record<string, unknown>;
  readonly bizSnapshot: Record<string, unknown> | null;
  readonly fulfillmentError: string | null;
  readonly resolutionNote: string | null;
  readonly resolvedBy: UserId | null;
  readonly resolvedAt: Date | null;
  readonly expiresAt: Date;
  readonly paidAt: Date | null;
  readonly closedAt: Date | null;
  readonly closeReason: string | null;
  readonly createdBy: UserId;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  /** 管理端列表单条 SQL EXISTS 派生的极端双付预警标记 */
  readonly hasDuplicatePaid?: boolean;
}

/** 1:N 支付尝试与交易实体视图 */
export interface PaymentTransactionEntity {
  readonly id: PaymentTransactionId;
  readonly tenantId: TenantId;
  readonly orderId: OrderId;
  readonly idempotencyKey: string;
  readonly channelCode: PaymentChannelCode;
  readonly outTradeNo: string;
  readonly providerTransactionId: string | null;
  readonly amountMicros: number;
  readonly status: PaymentTxStatus;
  readonly payParamsSnapshot: Record<string, unknown> | null;
  readonly channelMeta: Record<string, unknown>;
  readonly failReason: string | null;
  readonly paidAt: Date | null;
  readonly closedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** 1:N 逆向退款单实体视图 */
export interface RefundOrderEntity {
  readonly id: RefundOrderId;
  readonly tenantId: TenantId;
  readonly orderId: OrderId;
  readonly paymentTransactionId: PaymentTransactionId;
  readonly isDuplicatePaymentRefund: boolean;
  readonly idempotencyKey: string;
  readonly channelCode: PaymentChannelCode;
  readonly outRefundNo: string;
  readonly providerRefundId: string | null;
  readonly amountMicros: number;
  readonly status: RefundOrderStatus;
  readonly refundPlanId?: string | null;
  readonly dispatchState?: RefundDispatchState;
  readonly reason: string;
  readonly failReason: string | null;
  readonly operatorUserId: UserId;
  readonly refundedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** 订单事务句柄：PG 模式下承载真实 TenantTx，内存模式下为标记对象 */
export type OrderTxHandle = AnyDbTx | { readonly __inMemoryTx: true };
