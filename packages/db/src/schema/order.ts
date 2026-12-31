import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import type {
  OrderFulfillmentStatus,
  OrderPaymentStatus,
  PaymentChannelCode,
  PaymentTxStatus,
  RefundDispatchState,
  RefundOrderStatus,
} from '@lingshu/shared';

/** 订单明细行快照结构（持久化于 orders.items_snapshot） */
export interface OrderItemSnapshot {
  readonly skuCode: string;
  readonly name: string;
  readonly quantity: number;
  readonly unitPriceMicros: number;
  readonly subtotalMicros: number;
  readonly meta?: Record<string, unknown>;
}

/** 业务无关订单主表（无物理外键，强制携带 tenant_id + FORCE RLS） */
export const orders = pgTable(
  'orders',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    bizDomain: text('biz_domain').notNull(),
    bizType: text('biz_type').notNull(),
    bizRefId: text('biz_ref_id'),
    exclusiveGroup: text('exclusive_group'),
    subject: text('subject').notNull(),
    currency: text('currency').notNull().default('CNY'),
    originalAmountMicros: bigint('original_amount_micros', { mode: 'number' }).notNull(),
    discountAmountMicros: bigint('discount_amount_micros', { mode: 'number' }).notNull().default(0),
    payableAmountMicros: bigint('payable_amount_micros', { mode: 'number' }).notNull(),
    refundedAmountMicros: bigint('refunded_amount_micros', { mode: 'number' }).notNull().default(0),
    paymentStatus: text('payment_status').$type<OrderPaymentStatus>().notNull().default('UNPAID'),
    fulfillmentStatus: text('fulfillment_status').$type<OrderFulfillmentStatus>().notNull().default('PENDING'),
    paidTxId: text('paid_tx_id'),
    itemsSnapshot: jsonb('items_snapshot').$type<OrderItemSnapshot[]>().notNull().default([]),
    bizPayload: jsonb('biz_payload').$type<Record<string, unknown>>().notNull().default({}),
    bizSnapshot: jsonb('biz_snapshot').$type<Record<string, unknown>>(),
    fulfillmentError: text('fulfillment_error'),
    resolutionNote: text('resolution_note'),
    resolvedBy: text('resolved_by'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closeReason: text('close_reason'),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_orders_tenant_idem').on(t.tenantId, t.idempotencyKey),
    uniqueIndex('uq_orders_tenant_exclusive_unpaid')
      .on(t.tenantId, t.exclusiveGroup)
      .where(sql`${t.paymentStatus} = 'UNPAID' AND ${t.exclusiveGroup} IS NOT NULL`),
    index('idx_orders_tenant_created').on(t.tenantId, t.createdAt),
    index('idx_orders_tenant_biz').on(t.tenantId, t.bizDomain, t.bizType, t.bizRefId),
    index('idx_orders_unpaid_expires').on(t.expiresAt).where(sql`${t.paymentStatus} = 'UNPAID'`),
    index('idx_orders_admin_status').on(t.paymentStatus, t.fulfillmentStatus, t.createdAt),
  ],
);

/** 1:N 支付尝试与渠道交易流水表（无物理外键，强制 FORCE RLS） */
export const paymentTransactions = pgTable(
  'payment_transactions',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    orderId: text('order_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    channelCode: text('channel_code').$type<PaymentChannelCode>().notNull(),
    outTradeNo: text('out_trade_no').notNull(),
    providerTransactionId: text('provider_transaction_id'),
    amountMicros: bigint('amount_micros', { mode: 'number' }).notNull(),
    status: text('status').$type<PaymentTxStatus>().notNull().default('PENDING'),
    payParamsSnapshot: jsonb('pay_params_snapshot').$type<Record<string, unknown>>(),
    channelMeta: jsonb('channel_meta').$type<Record<string, unknown>>().notNull().default({}),
    failReason: text('fail_reason'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_pay_tx_tenant_idem').on(t.tenantId, t.idempotencyKey),
    uniqueIndex('uq_pay_tx_order_pending').on(t.orderId).where(sql`${t.status} = 'PENDING'`),
    uniqueIndex('uq_pay_tx_out_trade_no').on(t.outTradeNo),
    uniqueIndex('uq_pay_tx_provider_tx_id')
      .on(t.providerTransactionId)
      .where(sql`${t.providerTransactionId} IS NOT NULL`),
    index('idx_pay_tx_tenant_order').on(t.tenantId, t.orderId, t.createdAt),
    index('idx_pay_tx_order_created').on(t.orderId, t.createdAt),
    index('idx_pay_tx_status_duplicate')
      .on(t.status, t.createdAt)
      .where(sql`${t.status} = 'DUPLICATE_PAID'`),
  ],
);

/** 1:N 逆向原路退款单表（无物理外键，强制 FORCE RLS） */
export const refundOrders = pgTable(
  'refund_orders',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    orderId: text('order_id').notNull(),
    paymentTransactionId: text('payment_transaction_id').notNull(),
    isDuplicatePaymentRefund: boolean('is_duplicate_payment_refund').notNull().default(false),
    idempotencyKey: text('idempotency_key').notNull(),
    channelCode: text('channel_code').$type<PaymentChannelCode>().notNull(),
    outRefundNo: text('out_refund_no').notNull(),
    providerRefundId: text('provider_refund_id'),
    amountMicros: bigint('amount_micros', { mode: 'number' }).notNull(),
    status: text('status').$type<RefundOrderStatus>().notNull().default('PENDING'),
    refundPlanId: text('refund_plan_id'),
    dispatchState: text('dispatch_state').$type<RefundDispatchState>().notNull().default('SENT'),
    reason: text('reason').notNull(),
    failReason: text('fail_reason'),
    operatorUserId: text('operator_user_id').notNull(),
    refundedAt: timestamp('refunded_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_refund_orders_tenant_idem').on(t.tenantId, t.idempotencyKey),
    uniqueIndex('uq_refund_orders_out_refund_no').on(t.outRefundNo),
    uniqueIndex('uq_refund_orders_provider_refund_id')
      .on(t.providerRefundId)
      .where(sql`${t.providerRefundId} IS NOT NULL`),
    index('idx_refund_orders_tenant_order').on(t.tenantId, t.orderId, t.createdAt),
    index('idx_refund_orders_order_created').on(t.orderId, t.createdAt),
    index('idx_refund_orders_tx_id').on(t.paymentTransactionId, t.status),
    index('idx_refund_orders_tenant_plan')
      .on(t.tenantId, t.refundPlanId)
      .where(sql`${t.refundPlanId} IS NOT NULL`),
  ],
);

export type OrderRow = typeof orders.$inferSelect;
export type NewOrderRow = typeof orders.$inferInsert;
export type PaymentTransactionRow = typeof paymentTransactions.$inferSelect;
export type NewPaymentTransactionRow = typeof paymentTransactions.$inferInsert;
export type RefundOrderRow = typeof refundOrders.$inferSelect;
export type NewRefundOrderRow = typeof refundOrders.$inferInsert;
