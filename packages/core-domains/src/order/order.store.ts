import {
  auditRepository,
  orderRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type AppendAuditLogInput,
  type ExpiredOrderKey,
  type HasPaidOrderFilter,
  type LingShuDb,
  type ListOrdersFilter,
  type OrderRow,
  type PaymentTransactionRow,
  type PaymentTxRouteKey,
  type PlatformTx,
  type RefundOrderRow,
  type RefundRouteKey,
  type TenantTx,
} from '@lingshu/db';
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
import type {
  OrderEntity,
  OrderItemSnapshot,
  OrderTxHandle,
  PaymentTransactionEntity,
  RefundOrderEntity,
} from './domain/order.types.js';

export interface CreateOrderRecordInput {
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
  readonly itemsSnapshot: readonly OrderItemSnapshot[];
  readonly bizPayload: Record<string, unknown>;
  readonly bizSnapshot: Record<string, unknown> | null;
  readonly expiresAt: Date;
  readonly createdBy: UserId;
}

export interface CreatePaymentTxRecordInput {
  readonly id: PaymentTransactionId;
  readonly tenantId: TenantId;
  readonly orderId: OrderId;
  readonly idempotencyKey: string;
  readonly channelCode: PaymentChannelCode;
  readonly outTradeNo: string;
  readonly amountMicros: number;
  readonly channelMeta?: Record<string, unknown>;
}

export interface CreateRefundRecordInput {
  readonly id: RefundOrderId;
  readonly tenantId: TenantId;
  readonly orderId: OrderId;
  readonly paymentTransactionId: PaymentTransactionId;
  readonly isDuplicatePaymentRefund: boolean;
  readonly idempotencyKey: string;
  readonly channelCode: PaymentChannelCode;
  readonly outRefundNo: string;
  readonly amountMicros: number;
  readonly refundPlanId?: string | null;
  readonly dispatchState?: RefundDispatchState;
  readonly reason: string;
  readonly operatorUserId: UserId;
}

export interface OrderStorePort {
  runInTenantTx<T>(tenantId: TenantId, fn: (tx: OrderTxHandle) => Promise<T>): Promise<T>;
  runInPlatformAdminTx<T>(fn: (tx: OrderTxHandle) => Promise<T>): Promise<T>;
  runInSavepoint<T>(tx: OrderTxHandle, fn: (spTx: OrderTxHandle) => Promise<T>): Promise<T>;

  // 受控最小列集系统级反查
  lookupTxRouteByOutTradeNo(outTradeNo: string): Promise<PaymentTxRouteKey | null>;
  lookupRefundRouteByOutRefundNo(outRefundNo: string): Promise<RefundRouteKey | null>;
  lookupOrderTenantById(orderId: OrderId): Promise<TenantId | null>;
  findExpiredUnpaidOrderKeys(now: Date, batchSize: number): Promise<ExpiredOrderKey[]>;

  // 订单操作（全部在事务内执行，租户侧显式传入 tenantId；平台跨租户读单使用 *Platform）
  insertOrder(tx: OrderTxHandle, input: CreateOrderRecordInput): Promise<OrderEntity>;
  findOrderById(tx: OrderTxHandle, tenantId: TenantId, orderId: OrderId): Promise<OrderEntity | null>;
  findOrderByIdPlatform(tx: OrderTxHandle, orderId: OrderId): Promise<OrderEntity | null>;
  findOrderForUpdate(tx: OrderTxHandle, tenantId: TenantId, orderId: OrderId): Promise<OrderEntity | null>;
  findOrderByIdempotencyKey(tx: OrderTxHandle, tenantId: TenantId, key: string): Promise<OrderEntity | null>;
  findUnpaidOrdersByExclusiveGroup(
    tx: OrderTxHandle,
    tenantId: TenantId,
    exclusiveGroup: string,
  ): Promise<OrderEntity[]>;
  updateOrder(
    tx: OrderTxHandle,
    tenantId: TenantId,
    orderId: OrderId,
    patch: Partial<{
      paymentStatus: OrderPaymentStatus;
      fulfillmentStatus: OrderFulfillmentStatus;
      paidTxId: PaymentTransactionId | null;
      discountAmountMicros: number;
      payableAmountMicros: number;
      itemsSnapshot: OrderItemSnapshot[];
      bizSnapshot: Record<string, unknown>;
      expiresAt: Date;
      refundedAmountMicros: number;
      fulfillmentError: string | null;
      resolutionNote: string | null;
      resolvedBy: UserId | null;
      resolvedAt: Date | null;
      paidAt: Date | null;
      closedAt: Date | null;
      closeReason: string | null;
    }>,
  ): Promise<OrderEntity | null>;
  listOrders(tx: OrderTxHandle, filter: ListOrdersFilter): Promise<{ items: OrderEntity[]; total: number }>;
  hasPaidOrder(tx: OrderTxHandle, tenantId: TenantId, filter?: HasPaidOrderFilter): Promise<boolean>;
  listOrdersByBizRef(
    tx: OrderTxHandle,
    tenantId: TenantId,
    bizDomain: string,
    bizRefId: string,
    filter?: {
      readonly bizTypes?: readonly string[];
      readonly paymentStatuses?: readonly OrderPaymentStatus[];
      readonly fulfillmentStatuses?: readonly OrderFulfillmentStatus[];
    },
  ): Promise<OrderEntity[]>;

  // 支付交易操作
  insertTransaction(tx: OrderTxHandle, input: CreatePaymentTxRecordInput): Promise<PaymentTransactionEntity>;
  findTransactionById(
    tx: OrderTxHandle,
    tenantId: TenantId,
    txId: PaymentTransactionId,
  ): Promise<PaymentTransactionEntity | null>;
  findTransactionByIdempotencyKey(
    tx: OrderTxHandle,
    tenantId: TenantId,
    key: string,
  ): Promise<PaymentTransactionEntity | null>;
  findPendingTransactionByOrderId(
    tx: OrderTxHandle,
    tenantId: TenantId,
    orderId: OrderId,
  ): Promise<PaymentTransactionEntity | null>;
  countTransactionsByOrderId(tx: OrderTxHandle, tenantId: TenantId, orderId: OrderId): Promise<number>;
  listTransactionsByOrderId(
    tx: OrderTxHandle,
    tenantId: TenantId,
    orderId: OrderId,
  ): Promise<PaymentTransactionEntity[]>;
  listTransactionsByOrderIdPlatform(tx: OrderTxHandle, orderId: OrderId): Promise<PaymentTransactionEntity[]>;
  updateTransaction(
    tx: OrderTxHandle,
    tenantId: TenantId,
    txId: PaymentTransactionId,
    patch: Partial<{
      status: PaymentTxStatus;
      providerTransactionId: string | null;
      payParamsSnapshot: Record<string, unknown> | null;
      channelMeta: Record<string, unknown>;
      failReason: string | null;
      paidAt: Date | null;
      closedAt: Date | null;
    }>,
  ): Promise<PaymentTransactionEntity | null>;

  // 退款单操作
  insertRefund(tx: OrderTxHandle, input: CreateRefundRecordInput): Promise<RefundOrderEntity>;
  findRefundById(tx: OrderTxHandle, tenantId: TenantId, refundId: RefundOrderId): Promise<RefundOrderEntity | null>;
  findRefundByIdempotencyKey(tx: OrderTxHandle, tenantId: TenantId, key: string): Promise<RefundOrderEntity | null>;
  listRefundsByOrderId(tx: OrderTxHandle, tenantId: TenantId, orderId: OrderId): Promise<RefundOrderEntity[]>;
  listRefundsByOrderIdPlatform(tx: OrderTxHandle, orderId: OrderId): Promise<RefundOrderEntity[]>;
  sumActiveRegularRefundsByOrder(tx: OrderTxHandle, tenantId: TenantId, orderId: OrderId): Promise<number>;
  sumActiveRefundsByTx(tx: OrderTxHandle, tenantId: TenantId, txId: PaymentTransactionId): Promise<number>;
  sumSucceededRegularRefunds(tx: OrderTxHandle, tenantId: TenantId, orderId: OrderId): Promise<number>;
  updateRefund(
    tx: OrderTxHandle,
    tenantId: TenantId,
    refundId: RefundOrderId,
    patch: Partial<{
      status: RefundOrderStatus;
      dispatchState: RefundDispatchState;
      providerRefundId: string | null;
      failReason: string | null;
      refundedAt: Date | null;
    }>,
  ): Promise<RefundOrderEntity | null>;

  // 审计日志
  appendAudit(tx: OrderTxHandle, input: AppendAuditLogInput): Promise<void>;
}

function toOrderEntity(row: OrderRow & { readonly hasDuplicatePaid?: boolean }): OrderEntity {
  return {
    id: row.id as OrderId,
    tenantId: row.tenantId as TenantId,
    idempotencyKey: row.idempotencyKey,
    bizDomain: row.bizDomain,
    bizType: row.bizType,
    bizRefId: row.bizRefId ?? null,
    exclusiveGroup: row.exclusiveGroup ?? null,
    subject: row.subject,
    currency: row.currency,
    originalAmountMicros: Number(row.originalAmountMicros),
    discountAmountMicros: Number(row.discountAmountMicros),
    payableAmountMicros: Number(row.payableAmountMicros),
    refundedAmountMicros: Number(row.refundedAmountMicros),
    paymentStatus: row.paymentStatus,
    fulfillmentStatus: row.fulfillmentStatus,
    paidTxId: (row.paidTxId as PaymentTransactionId | null) ?? null,
    itemsSnapshot: row.itemsSnapshot ?? [],
    bizPayload: row.bizPayload ?? {},
    bizSnapshot: row.bizSnapshot ?? null,
    fulfillmentError: row.fulfillmentError ?? null,
    resolutionNote: row.resolutionNote ?? null,
    resolvedBy: (row.resolvedBy as UserId | null) ?? null,
    resolvedAt: row.resolvedAt ?? null,
    expiresAt: row.expiresAt,
    paidAt: row.paidAt ?? null,
    closedAt: row.closedAt ?? null,
    closeReason: row.closeReason ?? null,
    createdBy: row.createdBy as UserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(typeof row.hasDuplicatePaid === 'boolean' ? { hasDuplicatePaid: row.hasDuplicatePaid } : {}),
  };
}

function toTxEntity(row: PaymentTransactionRow): PaymentTransactionEntity {
  return {
    id: row.id as PaymentTransactionId,
    tenantId: row.tenantId as TenantId,
    orderId: row.orderId as OrderId,
    idempotencyKey: row.idempotencyKey,
    channelCode: row.channelCode,
    outTradeNo: row.outTradeNo,
    providerTransactionId: row.providerTransactionId ?? null,
    amountMicros: Number(row.amountMicros),
    status: row.status,
    payParamsSnapshot: row.payParamsSnapshot ?? null,
    channelMeta: row.channelMeta ?? {},
    failReason: row.failReason ?? null,
    paidAt: row.paidAt ?? null,
    closedAt: row.closedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toRefundEntity(row: RefundOrderRow): RefundOrderEntity {
  return {
    id: row.id as RefundOrderId,
    tenantId: row.tenantId as TenantId,
    orderId: row.orderId as OrderId,
    paymentTransactionId: row.paymentTransactionId as PaymentTransactionId,
    isDuplicatePaymentRefund: row.isDuplicatePaymentRefund,
    idempotencyKey: row.idempotencyKey,
    channelCode: row.channelCode,
    outRefundNo: row.outRefundNo,
    providerRefundId: row.providerRefundId ?? null,
    amountMicros: Number(row.amountMicros),
    status: row.status,
    refundPlanId: row.refundPlanId ?? null,
    dispatchState: row.dispatchState,
    reason: row.reason,
    failReason: row.failReason ?? null,
    operatorUserId: row.operatorUserId as UserId,
    refundedAt: row.refundedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function asPgTx(tx: OrderTxHandle): TenantTx {
  return tx as TenantTx;
}

function asPlatformPgTx(tx: OrderTxHandle): PlatformTx {
  return tx as PlatformTx;
}

/** 生产级 PostgreSQL 订单存储适配器（全租户 RLS + Drizzle SAVEPOINT 支持） */
export function createPgOrderStore(db: LingShuDb): OrderStorePort {
  return {
    runInTenantTx(tenantId, fn) {
      return withTenantTransaction(db, tenantId, (tx) => fn(tx));
    },
    runInPlatformAdminTx(fn) {
      return withPlatformAdminTransaction(db, (tx) => fn(tx));
    },
    runInSavepoint(tx, fn) {
      // Drizzle 嵌套 transaction 在 PG 底层自动映射为 SAVEPOINT / RELEASE / ROLLBACK TO SAVEPOINT
      return asPgTx(tx).transaction((spTx) => fn(spTx as TenantTx));
    },

    lookupTxRouteByOutTradeNo: (outTradeNo) => orderRepository.lookupTxRouteByOutTradeNo(db, outTradeNo),
    lookupRefundRouteByOutRefundNo: (outRefundNo) => orderRepository.lookupRefundRouteByOutRefundNo(db, outRefundNo),
    lookupOrderTenantById: (orderId) => orderRepository.lookupOrderTenantById(db, orderId),
    findExpiredUnpaidOrderKeys: (now, batchSize) => orderRepository.findExpiredUnpaidOrderKeys(db, now, batchSize),

    async insertOrder(tx, input) {
      const row = await orderRepository.insertOrder(asPgTx(tx), {
        id: input.id,
        tenantId: input.tenantId,
        idempotencyKey: input.idempotencyKey,
        bizDomain: input.bizDomain,
        bizType: input.bizType,
        bizRefId: input.bizRefId,
        exclusiveGroup: input.exclusiveGroup,
        subject: input.subject,
        currency: input.currency,
        originalAmountMicros: input.originalAmountMicros,
        discountAmountMicros: input.discountAmountMicros,
        payableAmountMicros: input.payableAmountMicros,
        itemsSnapshot: [...input.itemsSnapshot],
        bizPayload: input.bizPayload,
        bizSnapshot: input.bizSnapshot,
        expiresAt: input.expiresAt,
        createdBy: input.createdBy,
      });
      return toOrderEntity(row);
    },
    async findOrderById(tx, tenantId, orderId) {
      const row = await orderRepository.findOrderById(asPgTx(tx), tenantId, orderId);
      return row ? toOrderEntity(row) : null;
    },
    async findOrderByIdPlatform(tx, orderId) {
      const row = await orderRepository.findOrderByIdPlatform(asPlatformPgTx(tx), orderId);
      return row ? toOrderEntity(row) : null;
    },
    async findOrderForUpdate(tx, tenantId, orderId) {
      const row = await orderRepository.findOrderForUpdate(asPgTx(tx), tenantId, orderId);
      return row ? toOrderEntity(row) : null;
    },
    async findOrderByIdempotencyKey(tx, tenantId, key) {
      const row = await orderRepository.findOrderByIdempotencyKey(asPgTx(tx), tenantId, key);
      return row ? toOrderEntity(row) : null;
    },
    async findUnpaidOrdersByExclusiveGroup(tx, tenantId, exclusiveGroup) {
      const rows = await orderRepository.findUnpaidOrdersByExclusiveGroup(asPgTx(tx), tenantId, exclusiveGroup);
      return rows.map(toOrderEntity);
    },
    async updateOrder(tx, tenantId, orderId, patch) {
      const row = await orderRepository.updateOrder(asPgTx(tx), tenantId, orderId, patch);
      return row ? toOrderEntity(row) : null;
    },
    async listOrders(tx, filter) {
      const res = await orderRepository.listOrders(asPgTx(tx), filter);
      return { items: res.items.map(toOrderEntity), total: res.total };
    },
    hasPaidOrder: (tx, tenantId, filter) => orderRepository.hasPaidOrder(asPgTx(tx), tenantId, filter),
    async listOrdersByBizRef(tx, tenantId, bizDomain, bizRefId, filter) {
      const rows = await orderRepository.listOrdersByBizRef(asPgTx(tx), tenantId, bizDomain, bizRefId, filter);
      return rows.map(toOrderEntity);
    },

    async insertTransaction(tx, input) {
      const row = await orderRepository.insertTransaction(asPgTx(tx), {
        id: input.id,
        tenantId: input.tenantId,
        orderId: input.orderId,
        idempotencyKey: input.idempotencyKey,
        channelCode: input.channelCode,
        outTradeNo: input.outTradeNo,
        amountMicros: input.amountMicros,
        channelMeta: input.channelMeta ?? {},
      });
      return toTxEntity(row);
    },
    async findTransactionById(tx, tenantId, txId) {
      const row = await orderRepository.findTransactionById(asPgTx(tx), tenantId, txId);
      return row ? toTxEntity(row) : null;
    },
    async findTransactionByIdempotencyKey(tx, tenantId, key) {
      const row = await orderRepository.findTransactionByIdempotencyKey(asPgTx(tx), tenantId, key);
      return row ? toTxEntity(row) : null;
    },
    async findPendingTransactionByOrderId(tx, tenantId, orderId) {
      const row = await orderRepository.findPendingTransactionByOrderId(asPgTx(tx), tenantId, orderId);
      return row ? toTxEntity(row) : null;
    },
    countTransactionsByOrderId: (tx, tenantId, orderId) =>
      orderRepository.countTransactionsByOrderId(asPgTx(tx), tenantId, orderId),
    async listTransactionsByOrderId(tx, tenantId, orderId) {
      const rows = await orderRepository.listTransactionsByOrderId(asPgTx(tx), tenantId, orderId);
      return rows.map(toTxEntity);
    },
    async listTransactionsByOrderIdPlatform(tx, orderId) {
      const rows = await orderRepository.listTransactionsByOrderIdPlatform(asPlatformPgTx(tx), orderId);
      return rows.map(toTxEntity);
    },
    async updateTransaction(tx, tenantId, txId, patch) {
      const row = await orderRepository.updateTransaction(asPgTx(tx), tenantId, txId, patch);
      return row ? toTxEntity(row) : null;
    },

    async insertRefund(tx, input) {
      const row = await orderRepository.insertRefund(asPgTx(tx), {
        id: input.id,
        tenantId: input.tenantId,
        orderId: input.orderId,
        paymentTransactionId: input.paymentTransactionId,
        isDuplicatePaymentRefund: input.isDuplicatePaymentRefund,
        idempotencyKey: input.idempotencyKey,
        channelCode: input.channelCode,
        outRefundNo: input.outRefundNo,
        amountMicros: input.amountMicros,
        refundPlanId: input.refundPlanId ?? null,
        dispatchState: input.dispatchState ?? 'SENT',
        reason: input.reason,
        operatorUserId: input.operatorUserId,
      });
      return toRefundEntity(row);
    },
    async findRefundById(tx, tenantId, refundId) {
      const row = await orderRepository.findRefundById(asPgTx(tx), tenantId, refundId);
      return row ? toRefundEntity(row) : null;
    },
    async findRefundByIdempotencyKey(tx, tenantId, key) {
      const row = await orderRepository.findRefundByIdempotencyKey(asPgTx(tx), tenantId, key);
      return row ? toRefundEntity(row) : null;
    },
    async listRefundsByOrderId(tx, tenantId, orderId) {
      const rows = await orderRepository.listRefundsByOrderId(asPgTx(tx), tenantId, orderId);
      return rows.map(toRefundEntity);
    },
    async listRefundsByOrderIdPlatform(tx, orderId) {
      const rows = await orderRepository.listRefundsByOrderIdPlatform(asPlatformPgTx(tx), orderId);
      return rows.map(toRefundEntity);
    },
    sumActiveRegularRefundsByOrder: (tx, tenantId, orderId) =>
      orderRepository.sumActiveRegularRefundsByOrder(asPgTx(tx), tenantId, orderId),
    sumActiveRefundsByTx: (tx, tenantId, txId) =>
      orderRepository.sumActiveRefundsByTx(asPgTx(tx), tenantId, txId),
    sumSucceededRegularRefunds: (tx, tenantId, orderId) =>
      orderRepository.sumSucceededRegularRefunds(asPgTx(tx), tenantId, orderId),
    async updateRefund(tx, tenantId, refundId, patch) {
      const row = await orderRepository.updateRefund(asPgTx(tx), tenantId, refundId, patch);
      return row ? toRefundEntity(row) : null;
    },

    async appendAudit(tx, input) {
      await auditRepository.append(asPgTx(tx), input);
    },
  };
}
