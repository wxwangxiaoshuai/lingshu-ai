import { and, count, desc, eq, gte, inArray, lt, sql, type SQL } from 'drizzle-orm';
import type {
  OrderFulfillmentStatus,
  OrderId,
  OrderPaymentStatus,
  PaymentTransactionId,
  RefundOrderId,
  TenantId,
} from '@lingshu/shared';
import { getTenantIdFromTx, type LingShuDb, type TenantTx } from '../client.js';
import {
  orders,
  paymentTransactions,
  refundOrders,
  type NewOrderRow,
  type NewPaymentTransactionRow,
  type NewRefundOrderRow,
  type OrderRow,
  type PaymentTransactionRow,
  type RefundOrderRow,
} from '../schema/order.js';

/**
 * 内部受控最小列集系统级反查事务（严禁对外导出）：
 * 仅用于无登录态公开回调反查路由键（tenantId, orderId, txId/refundId）与超时关单扫描，
 * 真正的状态读取与业务更新必须在反查后加 orderId 锁并切回 withTenantTransaction 执行。
 */
async function withPaymentLookupTransaction<T>(
  db: LingShuDb,
  fn: (tx: TenantTx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.is_platform_admin', 'true', true)`);
    return fn(tx);
  });
}

export interface PaymentTxRouteKey {
  readonly tenantId: TenantId;
  readonly orderId: OrderId;
  readonly txId: PaymentTransactionId;
}

export interface RefundRouteKey {
  readonly tenantId: TenantId;
  readonly orderId: OrderId;
  readonly refundId: RefundOrderId;
}

export interface ExpiredOrderKey {
  readonly tenantId: TenantId;
  readonly orderId: OrderId;
}

export interface ListOrdersFilter {
  readonly tenantId?: TenantId;
  readonly orderId?: OrderId;
  readonly outTradeNo?: string;
  readonly bizDomain?: string;
  readonly bizType?: string;
  readonly paymentStatus?: OrderPaymentStatus;
  readonly fulfillmentStatus?: OrderFulfillmentStatus;
  readonly hasDuplicatePaid?: boolean;
  readonly page: number;
  readonly pageSize: number;
}

export interface HasPaidOrderFilter {
  readonly bizDomain?: string;
  readonly bizTypes?: readonly string[];
  readonly bizRefId?: string;
  readonly paymentStatuses?: readonly OrderPaymentStatus[];
  readonly fulfillmentStatuses?: readonly OrderFulfillmentStatus[];
  /** 实付金额下限（微元），传 1 可精准排除 ZERO_AMOUNT 零元单 */
  readonly minPayableAmountMicros?: number;
}

export const orderRepository = {
  /** 公开支付回调最小列集反查：按 outTradeNo 定位路由三元组 */
  async lookupTxRouteByOutTradeNo(db: LingShuDb, outTradeNo: string): Promise<PaymentTxRouteKey | null> {
    return withPaymentLookupTransaction(db, async (tx) => {
      const rows = await tx
        .select({
          tenantId: paymentTransactions.tenantId,
          orderId: paymentTransactions.orderId,
          txId: paymentTransactions.id,
        })
        .from(paymentTransactions)
        .where(eq(paymentTransactions.outTradeNo, outTradeNo))
        .limit(1);
      const row = rows[0];
      if (!row) return null;
      return {
        tenantId: row.tenantId as TenantId,
        orderId: row.orderId as OrderId,
        txId: row.txId as PaymentTransactionId,
      };
    });
  },

  /** 公开退款回调最小列集反查：按 outRefundNo 定位路由三元组 */
  async lookupRefundRouteByOutRefundNo(db: LingShuDb, outRefundNo: string): Promise<RefundRouteKey | null> {
    return withPaymentLookupTransaction(db, async (tx) => {
      const rows = await tx
        .select({
          tenantId: refundOrders.tenantId,
          orderId: refundOrders.orderId,
          refundId: refundOrders.id,
        })
        .from(refundOrders)
        .where(eq(refundOrders.outRefundNo, outRefundNo))
        .limit(1);
      const row = rows[0];
      if (!row) return null;
      return {
        tenantId: row.tenantId as TenantId,
        orderId: row.orderId as OrderId,
        refundId: row.refundId as RefundOrderId,
      };
    });
  },

  /** 管理端写操作最小列集反查：按 orderId 定位所属 tenantId 以便加租户锁并切回 RLS 事务 */
  async lookupOrderTenantById(db: LingShuDb, orderId: OrderId): Promise<TenantId | null> {
    return withPaymentLookupTransaction(db, async (tx) => {
      const rows = await tx
        .select({ tenantId: orders.tenantId })
        .from(orders)
        .where(eq(orders.id, orderId))
        .limit(1);
      return (rows[0]?.tenantId as TenantId | undefined) ?? null;
    });
  },

  /** 超时关单定时任务：扫描过期未支付订单的最小路由键 */
  async findExpiredUnpaidOrderKeys(
    db: LingShuDb,
    now: Date,
    batchSize: number,
  ): Promise<ExpiredOrderKey[]> {
    return withPaymentLookupTransaction(db, async (tx) => {
      const rows = await tx
        .select({
          tenantId: orders.tenantId,
          orderId: orders.id,
        })
        .from(orders)
        .where(and(eq(orders.paymentStatus, 'UNPAID'), lt(orders.expiresAt, now)))
        .orderBy(orders.expiresAt)
        .limit(batchSize);
      return rows.map((r) => ({
        tenantId: r.tenantId as TenantId,
        orderId: r.orderId as OrderId,
      }));
    });
  },

  async insertOrder(tx: TenantTx, values: NewOrderRow): Promise<OrderRow> {
    const rows = await tx.insert(orders).values(values).returning();
    return rows[0]!;
  },

  async findOrderById(tx: TenantTx, orderId: OrderId): Promise<OrderRow | null> {
    const scopedTenantId = getTenantIdFromTx(tx);
    const cond = scopedTenantId
      ? and(eq(orders.tenantId, scopedTenantId), eq(orders.id, orderId))
      : eq(orders.id, orderId);
    const rows = await tx.select().from(orders).where(cond).limit(1);
    return rows[0] ?? null;
  },

  async findOrderForUpdate(tx: TenantTx, orderId: OrderId): Promise<OrderRow | null> {
    const scopedTenantId = getTenantIdFromTx(tx);
    const cond = scopedTenantId
      ? and(eq(orders.tenantId, scopedTenantId), eq(orders.id, orderId))
      : eq(orders.id, orderId);
    const rows = await tx.select().from(orders).where(cond).for('update').limit(1);
    return rows[0] ?? null;
  },

  async findOrderByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<OrderRow | null> {
    const rows = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.tenantId, tenantId), eq(orders.idempotencyKey, idempotencyKey)))
      .limit(1);
    return rows[0] ?? null;
  },

  async findUnpaidOrdersByExclusiveGroup(
    tx: TenantTx,
    tenantId: TenantId,
    exclusiveGroup: string,
  ): Promise<OrderRow[]> {
    return tx
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.exclusiveGroup, exclusiveGroup),
          eq(orders.paymentStatus, 'UNPAID'),
        ),
      );
  },

  async updateOrder(
    tx: TenantTx,
    orderId: OrderId,
    patch: Partial<Omit<NewOrderRow, 'id' | 'tenantId' | 'createdAt'>>,
  ): Promise<OrderRow | null> {
    const scopedTenantId = getTenantIdFromTx(tx);
    const cond = scopedTenantId
      ? and(eq(orders.tenantId, scopedTenantId), eq(orders.id, orderId))
      : eq(orders.id, orderId);
    const rows = await tx
      .update(orders)
      .set({ ...patch, updatedAt: new Date() })
      .where(cond)
      .returning();
    return rows[0] ?? null;
  },

  async listOrders(
    tx: TenantTx,
    filter: ListOrdersFilter,
  ): Promise<{ items: OrderRow[]; total: number }> {
    const conditions: SQL[] = [];
    const effectiveTenantId = filter.tenantId ?? getTenantIdFromTx(tx);
    if (effectiveTenantId) conditions.push(eq(orders.tenantId, effectiveTenantId));
    if (filter.orderId) conditions.push(eq(orders.id, filter.orderId));
    if (filter.bizDomain) conditions.push(eq(orders.bizDomain, filter.bizDomain));
    if (filter.bizType) conditions.push(eq(orders.bizType, filter.bizType));
    if (filter.paymentStatus) conditions.push(eq(orders.paymentStatus, filter.paymentStatus));
    if (filter.fulfillmentStatus) conditions.push(eq(orders.fulfillmentStatus, filter.fulfillmentStatus));
    if (filter.outTradeNo) {
      conditions.push(
        sql`EXISTS (SELECT 1 FROM payment_transactions pt WHERE pt.order_id = ${orders.id} AND pt.out_trade_no = ${filter.outTradeNo})`,
      );
    }
    if (filter.hasDuplicatePaid === true) {
      conditions.push(
        sql`EXISTS (SELECT 1 FROM payment_transactions pt WHERE pt.order_id = ${orders.id} AND pt.status = 'DUPLICATE_PAID')`,
      );
    } else if (filter.hasDuplicatePaid === false) {
      conditions.push(
        sql`NOT EXISTS (SELECT 1 FROM payment_transactions pt WHERE pt.order_id = ${orders.id} AND pt.status = 'DUPLICATE_PAID')`,
      );
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const offset = (filter.page - 1) * filter.pageSize;

    const [items, totalRows] = await Promise.all([
      tx
        .select()
        .from(orders)
        .where(whereClause)
        .orderBy(desc(orders.createdAt))
        .limit(filter.pageSize)
        .offset(offset),
      tx.select({ total: count() }).from(orders).where(whereClause),
    ]);

    return { items, total: Number(totalRows[0]?.total ?? 0) };
  },

  async hasPaidOrder(
    tx: TenantTx,
    tenantId: TenantId,
    filter: HasPaidOrderFilter = {},
  ): Promise<boolean> {
    const paymentStatuses = filter.paymentStatuses ?? ['PAID'];
    const fulfillmentStatuses = filter.fulfillmentStatuses ?? ['SUCCEEDED'];
    const conditions: SQL[] = [eq(orders.tenantId, tenantId)];

    if (paymentStatuses.length > 0) {
      conditions.push(inArray(orders.paymentStatus, [...paymentStatuses]));
    }
    if (fulfillmentStatuses.length > 0) {
      conditions.push(inArray(orders.fulfillmentStatus, [...fulfillmentStatuses]));
    }
    if (filter.bizDomain) conditions.push(eq(orders.bizDomain, filter.bizDomain));
    if (filter.bizTypes && filter.bizTypes.length > 0) {
      conditions.push(inArray(orders.bizType, [...filter.bizTypes]));
    }
    if (filter.bizRefId) conditions.push(eq(orders.bizRefId, filter.bizRefId));
    if (filter.minPayableAmountMicros !== undefined) {
      conditions.push(gte(orders.payableAmountMicros, filter.minPayableAmountMicros));
    }

    const rows = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(and(...conditions))
      .limit(1);
    return rows.length > 0;
  },

  async listOrdersByBizRef(
    tx: TenantTx,
    tenantId: TenantId,
    bizDomain: string,
    bizRefId: string,
    filter?: {
      readonly bizTypes?: readonly string[];
      readonly paymentStatuses?: readonly OrderPaymentStatus[];
      readonly fulfillmentStatuses?: readonly OrderFulfillmentStatus[];
    },
  ): Promise<OrderRow[]> {
    const conditions: SQL[] = [
      eq(orders.tenantId, tenantId),
      eq(orders.bizDomain, bizDomain),
      eq(orders.bizRefId, bizRefId),
    ];
    if (filter?.bizTypes && filter.bizTypes.length > 0) {
      conditions.push(inArray(orders.bizType, [...filter.bizTypes]));
    }
    if (filter?.paymentStatuses && filter.paymentStatuses.length > 0) {
      conditions.push(inArray(orders.paymentStatus, [...filter.paymentStatuses]));
    }
    if (filter?.fulfillmentStatuses && filter.fulfillmentStatuses.length > 0) {
      conditions.push(inArray(orders.fulfillmentStatus, [...filter.fulfillmentStatuses]));
    }
    return tx
      .select()
      .from(orders)
      .where(and(...conditions))
      .orderBy(desc(orders.createdAt));
  },

  async insertTransaction(
    tx: TenantTx,
    values: NewPaymentTransactionRow,
  ): Promise<PaymentTransactionRow> {
    const rows = await tx.insert(paymentTransactions).values(values).returning();
    return rows[0]!;
  },

  async findTransactionById(
    tx: TenantTx,
    txId: PaymentTransactionId,
  ): Promise<PaymentTransactionRow | null> {
    const scopedTenantId = getTenantIdFromTx(tx);
    const cond = scopedTenantId
      ? and(eq(paymentTransactions.tenantId, scopedTenantId), eq(paymentTransactions.id, txId))
      : eq(paymentTransactions.id, txId);
    const rows = await tx.select().from(paymentTransactions).where(cond).limit(1);
    return rows[0] ?? null;
  },

  async findTransactionByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<PaymentTransactionRow | null> {
    const rows = await tx
      .select()
      .from(paymentTransactions)
      .where(
        and(
          eq(paymentTransactions.tenantId, tenantId),
          eq(paymentTransactions.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  async findPendingTransactionByOrderId(
    tx: TenantTx,
    orderId: OrderId,
  ): Promise<PaymentTransactionRow | null> {
    const scopedTenantId = getTenantIdFromTx(tx);
    const cond = scopedTenantId
      ? and(
          eq(paymentTransactions.tenantId, scopedTenantId),
          eq(paymentTransactions.orderId, orderId),
          eq(paymentTransactions.status, 'PENDING'),
        )
      : and(eq(paymentTransactions.orderId, orderId), eq(paymentTransactions.status, 'PENDING'));
    const rows = await tx.select().from(paymentTransactions).where(cond).limit(1);
    return rows[0] ?? null;
  },

  async countTransactionsByOrderId(tx: TenantTx, orderId: OrderId): Promise<number> {
    const scopedTenantId = getTenantIdFromTx(tx);
    const cond = scopedTenantId
      ? and(eq(paymentTransactions.tenantId, scopedTenantId), eq(paymentTransactions.orderId, orderId))
      : eq(paymentTransactions.orderId, orderId);
    const rows = await tx.select({ total: count() }).from(paymentTransactions).where(cond);
    return Number(rows[0]?.total ?? 0);
  },

  async listTransactionsByOrderId(tx: TenantTx, orderId: OrderId): Promise<PaymentTransactionRow[]> {
    const scopedTenantId = getTenantIdFromTx(tx);
    const cond = scopedTenantId
      ? and(eq(paymentTransactions.tenantId, scopedTenantId), eq(paymentTransactions.orderId, orderId))
      : eq(paymentTransactions.orderId, orderId);
    return tx.select().from(paymentTransactions).where(cond).orderBy(desc(paymentTransactions.createdAt));
  },

  async updateTransaction(
    tx: TenantTx,
    txId: PaymentTransactionId,
    patch: Partial<Omit<NewPaymentTransactionRow, 'id' | 'tenantId' | 'orderId' | 'createdAt'>>,
  ): Promise<PaymentTransactionRow | null> {
    const scopedTenantId = getTenantIdFromTx(tx);
    const cond = scopedTenantId
      ? and(eq(paymentTransactions.tenantId, scopedTenantId), eq(paymentTransactions.id, txId))
      : eq(paymentTransactions.id, txId);
    const rows = await tx
      .update(paymentTransactions)
      .set({ ...patch, updatedAt: new Date() })
      .where(cond)
      .returning();
    return rows[0] ?? null;
  },

  async insertRefund(tx: TenantTx, values: NewRefundOrderRow): Promise<RefundOrderRow> {
    const rows = await tx.insert(refundOrders).values(values).returning();
    return rows[0]!;
  },

  async findRefundById(tx: TenantTx, refundId: RefundOrderId): Promise<RefundOrderRow | null> {
    const scopedTenantId = getTenantIdFromTx(tx);
    const cond = scopedTenantId
      ? and(eq(refundOrders.tenantId, scopedTenantId), eq(refundOrders.id, refundId))
      : eq(refundOrders.id, refundId);
    const rows = await tx.select().from(refundOrders).where(cond).limit(1);
    return rows[0] ?? null;
  },

  async findRefundByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<RefundOrderRow | null> {
    const rows = await tx
      .select()
      .from(refundOrders)
      .where(and(eq(refundOrders.tenantId, tenantId), eq(refundOrders.idempotencyKey, idempotencyKey)))
      .limit(1);
    return rows[0] ?? null;
  },

  async listRefundsByOrderId(tx: TenantTx, orderId: OrderId): Promise<RefundOrderRow[]> {
    const scopedTenantId = getTenantIdFromTx(tx);
    const cond = scopedTenantId
      ? and(eq(refundOrders.tenantId, scopedTenantId), eq(refundOrders.orderId, orderId))
      : eq(refundOrders.orderId, orderId);
    return tx.select().from(refundOrders).where(cond).orderBy(desc(refundOrders.createdAt));
  },

  async sumActiveRegularRefundsByOrder(tx: TenantTx, orderId: OrderId): Promise<number> {
    const scopedTenantId = getTenantIdFromTx(tx);
    const conds: SQL[] = [
      eq(refundOrders.orderId, orderId),
      eq(refundOrders.isDuplicatePaymentRefund, false),
      inArray(refundOrders.status, ['PENDING', 'SUCCEEDED']),
    ];
    if (scopedTenantId) conds.unshift(eq(refundOrders.tenantId, scopedTenantId));
    const rows = await tx
      .select({
        total: sql<string>`COALESCE(SUM(${refundOrders.amountMicros}), 0)`,
      })
      .from(refundOrders)
      .where(and(...conds));
    return Number(rows[0]?.total ?? 0);
  },

  async sumActiveRefundsByTx(tx: TenantTx, txId: PaymentTransactionId): Promise<number> {
    const scopedTenantId = getTenantIdFromTx(tx);
    const conds: SQL[] = [
      eq(refundOrders.paymentTransactionId, txId),
      inArray(refundOrders.status, ['PENDING', 'SUCCEEDED']),
    ];
    if (scopedTenantId) conds.unshift(eq(refundOrders.tenantId, scopedTenantId));
    const rows = await tx
      .select({
        total: sql<string>`COALESCE(SUM(${refundOrders.amountMicros}), 0)`,
      })
      .from(refundOrders)
      .where(and(...conds));
    return Number(rows[0]?.total ?? 0);
  },

  async sumSucceededRegularRefunds(tx: TenantTx, orderId: OrderId): Promise<number> {
    const scopedTenantId = getTenantIdFromTx(tx);
    const conds: SQL[] = [
      eq(refundOrders.orderId, orderId),
      eq(refundOrders.isDuplicatePaymentRefund, false),
      eq(refundOrders.status, 'SUCCEEDED'),
    ];
    if (scopedTenantId) conds.unshift(eq(refundOrders.tenantId, scopedTenantId));
    const rows = await tx
      .select({
        total: sql<string>`COALESCE(SUM(${refundOrders.amountMicros}), 0)`,
      })
      .from(refundOrders)
      .where(and(...conds));
    return Number(rows[0]?.total ?? 0);
  },

  async updateRefund(
    tx: TenantTx,
    refundId: RefundOrderId,
    patch: Partial<Omit<NewRefundOrderRow, 'id' | 'tenantId' | 'orderId' | 'createdAt'>>,
  ): Promise<RefundOrderRow | null> {
    const scopedTenantId = getTenantIdFromTx(tx);
    const cond = scopedTenantId
      ? and(eq(refundOrders.tenantId, scopedTenantId), eq(refundOrders.id, refundId))
      : eq(refundOrders.id, refundId);
    const rows = await tx
      .update(refundOrders)
      .set({ ...patch, updatedAt: new Date() })
      .where(cond)
      .returning();
    return rows[0] ?? null;
  },
};
