import { notExists, notInArray, or, and, count, desc, eq, getTableColumns, gte, inArray, lt, lte, ne, sql, type SQL } from 'drizzle-orm';
import type {
  OrderFulfillmentStatus,
  OrderId,
  OrderPaymentStatus,
  PaymentTransactionId,
  RefundOrderId,
  TenantId,
} from '@lingshu/shared';
import type { AnyDbTx, LingShuDb, PlatformTx, RawTx, TenantTx } from '../client.js';
import { tenantGuardStorage } from '../tenant-guard.js';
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
import { subscriptionSegments } from '../schema/subscription-segments.js';

/**
 * 内部受控最小列集系统级反查事务（严禁对外导出）：
 * 仅用于无登录态公开回调反查路由键（tenantId, orderId, txId/refundId）与超时关单扫描，
 * 真正的状态读取与业务更新必须在反查后加 orderId 锁并切回 withTenantTransaction 执行。
 */
async function withPaymentLookupTransaction<T>(
  db: LingShuDb,
  fn: (tx: RawTx) => Promise<T>,
): Promise<T> {
  return tenantGuardStorage.run({ mode: 'platform' }, () =>
    db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.is_platform_admin', 'true', true)`);
      return fn(tx);
    }),
  );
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
  readonly createdFrom?: Date;
  readonly createdTo?: Date;
  /** 仅管理端传 true，通过单条 SQL EXISTS 派生每笔订单是否存在重复支付流水（零 N+1） */
  readonly includeDuplicatePaidFlag?: boolean;
  readonly page: number;
  readonly pageSize: number;
}

export type OrderListRow = OrderRow & { readonly hasDuplicatePaid?: boolean };

export interface HasPaidOrderFilter {
  /** 指定时仅保留已履约且未撤销的订单，折让只认商业域核实的原退款单。 */
  readonly retainedRefundIds?: readonly RefundOrderId[];
  readonly bizDomain?: string;
  readonly bizTypes?: readonly string[];
  readonly bizRefId?: string;
  readonly paymentStatuses?: readonly OrderPaymentStatus[];
  readonly fulfillmentStatuses?: readonly OrderFulfillmentStatus[];
  /** 实付金额下限（微元），传 1 可精准排除 ZERO_AMOUNT 零元单 */
  readonly minPayableAmountMicros?: number;
  /** 原价金额下限（微元）。管理端改价 / 全额优惠后实付为 0，但仍属已开通的付费商品履约单时用此字段判定 */
  readonly minOriginalAmountMicros?: number;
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

  async findOrderById(tx: TenantTx, tenantId: TenantId, orderId: OrderId): Promise<OrderRow | null> {
    const rows = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 平台管理端跨租户按 orderId 读取单据详情（仅限 withPlatformAdminTransaction 调用） */
  async findOrderByIdPlatform(tx: PlatformTx, orderId: OrderId): Promise<OrderRow | null> {
    const rows = await tx.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    return rows[0] ?? null;
  },

  async findOrderForUpdate(tx: TenantTx, tenantId: TenantId, orderId: OrderId): Promise<OrderRow | null> {
    const rows = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)))
      .for('update')
      .limit(1);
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
    tenantId: TenantId,
    orderId: OrderId,
    patch: Partial<Omit<NewOrderRow, 'id' | 'tenantId' | 'createdAt'>>,
  ): Promise<OrderRow | null> {
    const rows = await tx
      .update(orders)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)))
      .returning();
    return rows[0] ?? null;
  },

  async listOrders(
    tx: TenantTx,
    filter: ListOrdersFilter,
  ): Promise<{ items: OrderListRow[]; total: number }> {
    const conditions: SQL[] = [];
    if (filter.tenantId) conditions.push(eq(orders.tenantId, filter.tenantId));
    if (filter.orderId) conditions.push(eq(orders.id, filter.orderId));
    if (filter.bizDomain) conditions.push(eq(orders.bizDomain, filter.bizDomain));
    if (filter.bizType) conditions.push(eq(orders.bizType, filter.bizType));
    if (filter.paymentStatus) conditions.push(eq(orders.paymentStatus, filter.paymentStatus));
    if (filter.fulfillmentStatus) conditions.push(eq(orders.fulfillmentStatus, filter.fulfillmentStatus));
    if (filter.createdFrom) conditions.push(gte(orders.createdAt, filter.createdFrom));
    if (filter.createdTo) conditions.push(lte(orders.createdAt, filter.createdTo));
    if (filter.outTradeNo) {
      conditions.push(
        sql`EXISTS (SELECT 1 FROM payment_transactions pt WHERE pt.order_id = orders.id AND pt.out_trade_no = ${filter.outTradeNo})`,
      );
    }
    if (filter.hasDuplicatePaid === true) {
      conditions.push(
        sql`EXISTS (SELECT 1 FROM payment_transactions pt WHERE pt.order_id = orders.id AND pt.status = 'DUPLICATE_PAID')`,
      );
    } else if (filter.hasDuplicatePaid === false) {
      conditions.push(
        sql`NOT EXISTS (SELECT 1 FROM payment_transactions pt WHERE pt.order_id = orders.id AND pt.status = 'DUPLICATE_PAID')`,
      );
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const offset = (filter.page - 1) * filter.pageSize;

    // 仅管理端启用双付预警标记：单条 SQL EXISTS 显式限定 orders.id 防内层表列遮蔽，零 N+1
    const duplicatePaidExpr = sql<boolean>`EXISTS (
      SELECT 1 FROM payment_transactions pt
      WHERE pt.order_id = orders.id AND pt.status = 'DUPLICATE_PAID'
    )`.mapWith(Boolean);

    const itemsQuery: Promise<OrderListRow[]> = filter.includeDuplicatePaidFlag
      ? tx
          .select({ ...getTableColumns(orders), hasDuplicatePaid: duplicatePaidExpr })
          .from(orders)
          .where(whereClause)
          .orderBy(desc(orders.createdAt))
          .limit(filter.pageSize)
          .offset(offset)
      : tx
          .select()
          .from(orders)
          .where(whereClause)
          .orderBy(desc(orders.createdAt))
          .limit(filter.pageSize)
          .offset(offset);

    const [items, totalRows] = await Promise.all([
      itemsQuery,
      tx.select({ total: count() }).from(orders).where(whereClause),
    ]);

    return { items, total: Number(totalRows[0]?.total ?? 0) };
  },

  async hasPaidOrder(
    tx: TenantTx,
    tenantId: TenantId,
    filter: HasPaidOrderFilter = {},
  ): Promise<boolean> {
    const paymentStatuses = filter.paymentStatuses ?? (filter.retainedRefundIds ? ['PAID', 'PARTIAL_REFUNDED'] : ['PAID']);
    const fulfillmentStatuses = filter.fulfillmentStatuses ?? ['SUCCEEDED'];
    const conditions: SQL[] = [eq(orders.tenantId, tenantId)];

    if (filter.retainedRefundIds) {
      const r = refundOrders;
      const seg = subscriptionSegments;
      const matches = and(eq(r.tenantId, tenantId), eq(r.orderId, orders.id), eq(r.isDuplicatePaymentRefund, false));
      // 952 P1-12：逐订单排除在途退款；部分标准退款后若订单仍处于 PARTIAL_REFUNDED 且存在未撤销的有效服务段，保留 KYB/付费资格
      const retained: string[] = [...filter.retainedRefundIds];
      const hasRetainedSegment = sql`exists (${tx.select({ id: seg.id }).from(seg).where(and(
        eq(seg.tenantId, tenantId),
        eq(seg.orderId, orders.id),
        ne(seg.state, 'REVOKED'),
      ))})`;
      const revoked = retained.length
        ? and(eq(r.status, 'SUCCEEDED'), notInArray(r.id, retained))
        : eq(r.status, 'SUCCEEDED');
      conditions.push(notExists(tx.select({ id: r.id }).from(r).where(and(matches, eq(r.status, 'PENDING')))));
      const noUnretainedRevoke = notExists(tx.select({ id: r.id }).from(r).where(and(matches, revoked)));
      const keptByGoodwill = retained.length
        ? sql`exists (${tx.select({ id: r.id }).from(r).where(and(
            matches, eq(r.status, 'SUCCEEDED'), inArray(r.id, retained),
          ))})`
        : sql`false`;
      const keptByPartialService = and(eq(orders.paymentStatus, 'PARTIAL_REFUNDED'), hasRetainedSegment)!;
      conditions.push(
        or(
          and(eq(orders.paymentStatus, 'PAID'), noUnretainedRevoke),
          and(keptByGoodwill, noUnretainedRevoke),
          keptByPartialService,
        )!,
      );
    }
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
    if (filter.minOriginalAmountMicros !== undefined) {
      conditions.push(gte(orders.originalAmountMicros, filter.minOriginalAmountMicros));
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
    tenantId: TenantId,
    txId: PaymentTransactionId,
  ): Promise<PaymentTransactionRow | null> {
    const rows = await tx
      .select()
      .from(paymentTransactions)
      .where(and(eq(paymentTransactions.tenantId, tenantId), eq(paymentTransactions.id, txId)))
      .limit(1);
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
    tenantId: TenantId,
    orderId: OrderId,
  ): Promise<PaymentTransactionRow | null> {
    const rows = await tx
      .select()
      .from(paymentTransactions)
      .where(
        and(
          eq(paymentTransactions.tenantId, tenantId),
          eq(paymentTransactions.orderId, orderId),
          eq(paymentTransactions.status, 'PENDING'),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  async countTransactionsByOrderId(tx: TenantTx, tenantId: TenantId, orderId: OrderId): Promise<number> {
    const rows = await tx
      .select({ total: count() })
      .from(paymentTransactions)
      .where(and(eq(paymentTransactions.tenantId, tenantId), eq(paymentTransactions.orderId, orderId)));
    return Number(rows[0]?.total ?? 0);
  },

  async listTransactionsByOrderId(
    tx: TenantTx,
    tenantId: TenantId,
    orderId: OrderId,
  ): Promise<PaymentTransactionRow[]> {
    return tx
      .select()
      .from(paymentTransactions)
      .where(and(eq(paymentTransactions.tenantId, tenantId), eq(paymentTransactions.orderId, orderId)))
      .orderBy(desc(paymentTransactions.createdAt));
  },

  /** 平台管理端跨租户按 orderId 查支付流水（仅限 withPlatformAdminTransaction 调用） */
  async listTransactionsByOrderIdPlatform(tx: PlatformTx, orderId: OrderId): Promise<PaymentTransactionRow[]> {
    return tx
      .select()
      .from(paymentTransactions)
      .where(eq(paymentTransactions.orderId, orderId))
      .orderBy(desc(paymentTransactions.createdAt));
  },

  async updateTransaction(
    tx: TenantTx,
    tenantId: TenantId,
    txId: PaymentTransactionId,
    patch: Partial<Omit<NewPaymentTransactionRow, 'id' | 'tenantId' | 'orderId' | 'createdAt'>>,
  ): Promise<PaymentTransactionRow | null> {
    const rows = await tx
      .update(paymentTransactions)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(paymentTransactions.tenantId, tenantId), eq(paymentTransactions.id, txId)))
      .returning();
    return rows[0] ?? null;
  },

  async insertRefund(tx: TenantTx, values: NewRefundOrderRow): Promise<RefundOrderRow> {
    const rows = await tx.insert(refundOrders).values(values).returning();
    return rows[0]!;
  },

  async findRefundById(
    tx: TenantTx,
    tenantId: TenantId,
    refundId: RefundOrderId,
  ): Promise<RefundOrderRow | null> {
    const rows = await tx
      .select()
      .from(refundOrders)
      .where(and(eq(refundOrders.tenantId, tenantId), eq(refundOrders.id, refundId)))
      .limit(1);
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

  async listRefundsByOrderId(tx: TenantTx, tenantId: TenantId, orderId: OrderId): Promise<RefundOrderRow[]> {
    return tx
      .select()
      .from(refundOrders)
      .where(and(eq(refundOrders.tenantId, tenantId), eq(refundOrders.orderId, orderId)))
      .orderBy(desc(refundOrders.createdAt));
  },

  /** 平台管理端跨租户按 orderId 查退款单（仅限 withPlatformAdminTransaction 调用） */
  async listRefundsByOrderIdPlatform(tx: PlatformTx, orderId: OrderId): Promise<RefundOrderRow[]> {
    return tx
      .select()
      .from(refundOrders)
      .where(eq(refundOrders.orderId, orderId))
      .orderBy(desc(refundOrders.createdAt));
  },

  async sumActiveRegularRefundsByOrder(tx: TenantTx, tenantId: TenantId, orderId: OrderId): Promise<number> {
    const rows = await tx
      .select({
        total: sql<string>`COALESCE(SUM(${refundOrders.amountMicros}), 0)`,
      })
      .from(refundOrders)
      .where(
        and(
          eq(refundOrders.tenantId, tenantId),
          eq(refundOrders.orderId, orderId),
          eq(refundOrders.isDuplicatePaymentRefund, false),
          inArray(refundOrders.status, ['PENDING', 'SUCCEEDED']),
        ),
      );
    return Number(rows[0]?.total ?? 0);
  },

  async sumActiveRefundsByTx(
    tx: TenantTx,
    tenantId: TenantId,
    txId: PaymentTransactionId,
  ): Promise<number> {
    const rows = await tx
      .select({
        total: sql<string>`COALESCE(SUM(${refundOrders.amountMicros}), 0)`,
      })
      .from(refundOrders)
      .where(
        and(
          eq(refundOrders.tenantId, tenantId),
          eq(refundOrders.paymentTransactionId, txId),
          inArray(refundOrders.status, ['PENDING', 'SUCCEEDED']),
        ),
      );
    return Number(rows[0]?.total ?? 0);
  },

  async sumSucceededRegularRefunds(tx: TenantTx, tenantId: TenantId, orderId: OrderId): Promise<number> {
    const rows = await tx
      .select({
        total: sql<string>`COALESCE(SUM(${refundOrders.amountMicros}), 0)`,
      })
      .from(refundOrders)
      .where(
        and(
          eq(refundOrders.tenantId, tenantId),
          eq(refundOrders.orderId, orderId),
          eq(refundOrders.isDuplicatePaymentRefund, false),
          eq(refundOrders.status, 'SUCCEEDED'),
        ),
      );
    return Number(rows[0]?.total ?? 0);
  },

  async updateRefund(
    tx: TenantTx,
    tenantId: TenantId,
    refundId: RefundOrderId,
    patch: Partial<Omit<NewRefundOrderRow, 'id' | 'tenantId' | 'orderId' | 'createdAt'>>,
  ): Promise<RefundOrderRow | null> {
    const rows = await tx
      .update(refundOrders)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(refundOrders.tenantId, tenantId), eq(refundOrders.id, refundId)))
      .returning();
    return rows[0] ?? null;
  },
};
