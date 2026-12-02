# 独立支付与订单中心模块 代码设计附录（for review check）

> 关联主技术方案：[TECH_DESIGN.md](./TECH_DESIGN.md) | 关联 PRD：[PRD.md](../spec/PRD.md) | 状态：设计示意（尚未写入生产源码、未编译运行）

本文档提供核心数据结构、关键接口、状态机不变量与并发/异常隔离骨架，供开发者与架构评审核对设计质量。外围 DTO 序列化、常规 CRUD 拼装与分页模板已省略。

---

## 1. 数据库 Schema 与受控反查仓储骨架

**拟新增文件**：`packages/db/src/schema/order.ts`、`packages/db/src/repositories/order.repository.ts`

```ts
// [设计示意] packages/db/src/schema/order.ts — 节选核心表定义与部分唯一索引
import { sql } from 'drizzle-orm';
import { bigint, boolean, index, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import type {
  OrderFulfillmentStatus,
  OrderPaymentStatus,
  PaymentChannelCode,
  PaymentTxStatus,
  RefundOrderStatus,
} from '@lingshu/shared';

export interface OrderItemSnapshot {
  readonly skuCode: string;
  readonly name: string;
  readonly quantity: number;
  readonly unitPriceMicros: number;
  readonly subtotalMicros: number;
  readonly meta?: Record<string, unknown>;
}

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
  ],
);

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
  ],
);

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
  ],
);
```

```ts
// [设计示意] packages/db/src/repositories/order.repository.ts — 受控最小列集系统级反查
// 严禁对外暴露 withPaymentLookupTransaction，仅提供最小路由键反查；反查后立即切回 withTenantTransaction
async function withPaymentLookupTransaction<T>(db: LingShuDb, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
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

export const orderRepository = {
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

  async findOrderForUpdate(tx: TenantTx, orderId: OrderId): Promise<OrderRow | null> {
    const rows = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update').limit(1);
    return rows[0] ?? null;
  },
};
```

**审查要点**：
- 三表均无 `.references()`，SQL 迁移同步补齐所有表/列 `COMMENT` 与 `FORCE RLS`。
- `lookupTxRouteByOutTradeNo` 仅返回路由三元组，不泄露订单金额、业务载荷或明细，真正的状态读取与更新全部在 `withTenantTransaction` 中执行。

---

## 2. 多渠道网关 `PaymentChannelPort` 与微信 v3 适配器骨架

**拟新增文件**：`apps/api/src/infra/payment/payment-channel.port.ts`、`payment-channel.registry.ts`、`wechat-pay.adapter.ts`、`zero-amount.adapter.ts`

```ts
// [设计示意] apps/api/src/infra/payment/payment-channel.port.ts
export interface ChannelPaymentResult {
  readonly outTradeNo: string;
  readonly providerTransactionId: string;
  readonly paidAmountMicros: number;
  readonly paidAt: Date;
  readonly tradeState: 'PAID' | 'PENDING' | 'CLOSED' | 'FAILED';
  readonly rawSummary?: Record<string, unknown>;
}

export interface ChannelRefundResult {
  readonly outRefundNo: string;
  readonly providerRefundId: string;
  readonly refundAmountMicros: number;
  readonly status: 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'CLOSED';
  readonly refundedAt?: Date;
  readonly failReason?: string;
}

export type CloseTransactionResult =
  | { readonly status: 'CLOSED' }
  | { readonly status: 'ALREADY_PAID'; readonly paymentResult: ChannelPaymentResult };

export interface PaymentChannelPort {
  readonly channelCode: PaymentChannelCode;
  /** 渠道大类（小写），用于公开回调大类归一化路由，如 'wechat' */
  readonly channelFamily: string;
  /** 渠道运行模式，决定是否允许挂载 mock 回调端点 */
  readonly mode: 'mock' | 'prod' | 'builtin';
  /** 渠道支持的最小金额单位（微元），微信为 10_000（1 分），ZERO_AMOUNT 为 0 */
  readonly minUnitMicros: number;
  readonly supportsRefund: boolean;

  createPrepay(input: {
    readonly outTradeNo: string;
    readonly amountMicros: number;
    readonly subject: string;
    readonly expiresAt: Date;
    readonly channelParams?: Record<string, unknown>;
  }): Promise<{ readonly payParams: Record<string, unknown>; readonly immediatePaymentResult?: ChannelPaymentResult }>;

  queryTransaction(input: { readonly outTradeNo: string }): Promise<ChannelPaymentResult>;

  closeTransaction(input: { readonly outTradeNo: string }): Promise<CloseTransactionResult>;

  verifyAndParsePayCallback(input: {
    readonly rawBody: string;
    readonly headers: Record<string, string | string[] | undefined>;
  }): Promise<ChannelPaymentResult>;

  createRefund(input: {
    readonly outTradeNo: string;
    readonly outRefundNo: string;
    readonly totalAmountMicros: number;
    readonly refundAmountMicros: number;
    readonly reason: string;
  }): Promise<ChannelRefundResult>;

  queryRefund(input: { readonly outRefundNo: string }): Promise<ChannelRefundResult>;

  verifyAndParseRefundCallback(input: {
    readonly rawBody: string;
    readonly headers: Record<string, string | string[] | undefined>;
  }): Promise<ChannelRefundResult>;
}
```

```ts
// [设计示意] apps/api/src/infra/payment/wechat-pay.adapter.ts — prod 回调验签与解密核心逻辑
function verifyWechatSignature(params: {
  rawBody: string;
  timestamp: string;
  nonce: string;
  signatureBase64: string;
  platformPublicKeyPem: string;
}): boolean {
  const tsSec = Number(params.timestamp);
  if (!Number.isFinite(tsSec) || Math.abs(Math.floor(Date.now() / 1000) - tsSec) > 300) {
    return false;
  }
  const message = `${params.timestamp}\n${params.nonce}\n${params.rawBody}\n`;
  return verify('RSA-SHA256', Buffer.from(message, 'utf8'), params.platformPublicKeyPem, Buffer.from(params.signatureBase64, 'base64'));
}

function decryptWechatAesGcm(params: {
  ciphertextBase64: string;
  nonce: string;
  associatedData: string;
  apiV3Key: string;
}): string {
  const buf = Buffer.from(params.ciphertextBase64, 'base64');
  // 微信支付 v3 AEAD_AES_256_GCM 规范：末尾 16 字节为 AuthTag
  const authTag = buf.subarray(buf.length - 16);
  const encrypted = buf.subarray(0, buf.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(params.apiV3Key, 'utf8'), Buffer.from(params.nonce, 'utf8'));
  decipher.setAAD(Buffer.from(params.associatedData, 'utf8'));
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}
```

**审查要点**：
- `WECHAT_PAY_MODE=prod` 时在 `loadEnv()` 即强制校验全部必填凭证，缺项直接抛出异常中止启动，不存在静默降级 `mock` 分支。
- 微信分与系统微元换算严格使用整数：`fen = Math.trunc(amountMicros / 10_000)`，入参先经 `validateChannelAmount(amountMicros, 10_000)` 校验整除无余数。

---

## 3. 核心状态流转与 `SAVEPOINT` 隔离骨架

**拟新增文件**：`apps/api/src/modules/order/order-fulfillment.registry.ts`、`apps/api/src/modules/order/order.service.ts`

```ts
// [设计示意] apps/api/src/modules/order/order-fulfillment.registry.ts
export interface OrderFulfillmentContext {
  readonly tx: TenantTx;
  readonly order: OrderEntity;
  readonly traceId: TraceId;
}

export interface OrderPaidFulfillmentResult {
  readonly afterCommit?: () => Promise<void>;
}

export interface OrderFulfillmentHandler {
  onOrderPaid(ctx: OrderFulfillmentContext): Promise<OrderPaidFulfillmentResult | void>;
  onOrderRefunded?(ctx: OrderFulfillmentContext & { readonly refund: RefundOrderEntity }): Promise<void>;
}
```

```ts
// [设计示意] apps/api/src/modules/order/order.service.ts — 外层加锁入口与内层无锁核心分离（防非可重入锁自死锁）
interface SettlePaidParams {
  readonly tenantId: TenantId;
  readonly orderId: OrderId;
  readonly txId: PaymentTransactionId;
  readonly result: ChannelPaymentResult;
  readonly traceId: TraceId;
  readonly actorUserId: UserId;
}

/** 外层带锁入口：供公开回调与主动查单使用 */
async function settlePaidTransaction(params: SettlePaidParams): Promise<{ order: OrderEntity; alreadySettled: boolean }> {
  return deps.lock.withLock(
    {
      target: { scope: 'tenant', tenantId: params.tenantId, resource: `order:${params.orderId}` },
      ttlMs: 30_000,
      waitTimeoutMs: 10_000,
      autoRenew: true,
      traceId: params.traceId,
    },
    async () => settlePaidTransactionLocked(params),
  );
}

/**
 * 内层无锁结算核心：调用方必须已持有 order:${orderId} 分布式锁
 * 供 settlePaidTransaction、initiatePayment/closeOrder/closeExpiredOrder 遇 ALREADY_PAID 补单及 ZERO_AMOUNT 直通结算复用
 */
async function settlePaidTransactionLocked(params: SettlePaidParams): Promise<{ order: OrderEntity; alreadySettled: boolean }> {
  let afterCommitHook: (() => Promise<void>) | undefined;

  const outcome = await deps.orderStore.runInTenantTx(params.tenantId, async (tx) => {
    const order = await deps.orderStore.findOrderForUpdate(tx, params.orderId);
    if (!order) throw AppError.notFound('订单不存在');

    const payTx = await deps.orderStore.findTransactionById(tx, params.txId);
    if (!payTx) throw AppError.notFound('支付交易记录不存在');

    // 1. 幂等短路：仅对 SUCCEEDED / DUPLICATE_PAID 短路（极端情况下滞后回调落到 FAILED 交易仍可安全补单）
    if (payTx.status === 'SUCCEEDED' || payTx.status === 'DUPLICATE_PAID') {
      return { order, alreadySettled: true };
    }

    // 2. 金额强校验：不等直接拒履约并打 error 告警
    if (params.result.paidAmountMicros !== payTx.amountMicros) {
      deps.logger.error(
        { traceId: params.traceId, orderId: order.id, txId: payTx.id, expected: payTx.amountMicros, actual: params.result.paidAmountMicros },
        '支付回调实付金额与交易单金额不匹配，已拒绝履约',
      );
      throw AppError.of({
        code: 'PAYMENT_AMOUNT_MISMATCH',
        httpStatus: 400,
        message: '支付金额校验失败',
      });
    }

    // 3. 极端双付检测：订单已由另一笔交易确认收款，绝不重复履约
    if (order.paymentStatus !== 'UNPAID' && order.paymentStatus !== 'CLOSED') {
      await deps.orderStore.markTransactionDuplicatePaid(tx, payTx.id, {
        providerTransactionId: params.result.providerTransactionId,
        paidAt: params.result.paidAt,
      });
      await deps.orderStore.appendAudit(tx, {
        tenantId: params.tenantId,
        actorUserId: params.actorUserId,
        action: 'order.payment.duplicate_paid',
        targetType: 'payment_transaction',
        targetId: payTx.id,
        traceId: params.traceId,
        afterSnapshot: { severity: 'HIGH', orderId: order.id, paidTxId: order.paidTxId, duplicateTxId: payTx.id, amountMicros: payTx.amountMicros },
      });
      return { order, alreadySettled: false };
    }

    // 4. 先更新本交易 SUCCEEDED（保全收款事实）
    await deps.orderStore.markTransactionSucceeded(tx, payTx.id, {
      providerTransactionId: params.result.providerTransactionId,
      paidAt: params.result.paidAt,
    });

    // 5. 已关单或真实超时后付款（以渠道 paidAt 与 expiresAt 比对，避免误杀合法付款但回调延迟的订单）：置 PAID + CONFLICT
    const isExpiredOrClosed = order.paymentStatus === 'CLOSED' || params.result.paidAt.getTime() > order.expiresAt.getTime();
    if (isExpiredOrClosed) {
      const updated = await deps.orderStore.markOrderPaidWithFulfillment(tx, order.id, {
        paidTxId: payTx.id,
        paidAt: params.result.paidAt,
        fulfillmentStatus: 'CONFLICT',
        fulfillmentError: order.paymentStatus === 'CLOSED' ? '订单已关闭后收到延迟支付' : '订单超时后收到延迟支付',
      });
      await deps.orderStore.appendAudit(tx, {
        tenantId: params.tenantId,
        actorUserId: params.actorUserId,
        action: 'order.fulfillment.conflict',
        targetType: 'order',
        targetId: order.id,
        traceId: params.traceId,
        afterSnapshot: { severity: 'HIGH', reason: updated.fulfillmentError, txId: payTx.id },
      });
      return { order: updated, alreadySettled: false };
    }

    // 6. 正常支付：在 SAVEPOINT 内执行上层业务履约，异常仅回滚业务写，外层保全 PAID 事实
    const paidOrder = await deps.orderStore.markOrderPaidWithFulfillment(tx, order.id, {
      paidTxId: payTx.id,
      paidAt: params.result.paidAt,
      fulfillmentStatus: 'PENDING',
    });

    const handler = deps.fulfillmentRegistry.getRequired(order.bizDomain, order.bizType);
    try {
      const result = await deps.orderStore.runInSavepoint(tx, async (spTx) =>
        handler.onOrderPaid({ tx: spTx, order: paidOrder, traceId: params.traceId }),
      );
      afterCommitHook = result?.afterCommit;

      const succeeded = await deps.orderStore.updateFulfillmentStatus(tx, order.id, {
        fulfillmentStatus: 'SUCCEEDED',
        fulfillmentError: null,
      });
      await deps.orderStore.appendAudit(tx, {
        tenantId: params.tenantId,
        actorUserId: params.actorUserId,
        action: 'order.payment.succeeded',
        targetType: 'order',
        targetId: order.id,
        traceId: params.traceId,
        afterSnapshot: { paymentStatus: 'PAID', fulfillmentStatus: 'SUCCEEDED', txId: payTx.id },
      });
      return { order: succeeded, alreadySettled: false };
    } catch (err) {
      const isConflict = err instanceof OrderSnapshotConflictError;
      const nextFulfillmentStatus: OrderFulfillmentStatus = isConflict ? 'CONFLICT' : 'FAILED';
      const errMsg = err instanceof Error ? err.message : '履约处理发生未知异常';
      const failedOrder = await deps.orderStore.updateFulfillmentStatus(tx, order.id, {
        fulfillmentStatus: nextFulfillmentStatus,
        fulfillmentError: errMsg,
      });
      await deps.orderStore.appendAudit(tx, {
        tenantId: params.tenantId,
        actorUserId: params.actorUserId,
        action: isConflict ? 'order.fulfillment.conflict' : 'order.fulfillment.failed',
        targetType: 'order',
        targetId: order.id,
        traceId: params.traceId,
        afterSnapshot: { severity: 'HIGH', fulfillmentStatus: nextFulfillmentStatus, error: errMsg },
      });
      return { order: failedOrder, alreadySettled: false };
    }
  });

  // 7. 事务提交后执行 afterCommit（失败仅记录告警，不回滚已成功订单）
  if (afterCommitHook) {
    try {
      await afterCommitHook();
    } catch (err) {
      deps.logger.warn({ err, traceId: params.traceId, orderId: params.orderId }, '订单履约 afterCommit 钩子执行失败');
    }
  }

  return outcome;
}
```

**审查要点**：
- 并发两笔交易 `T1`/`T2` 同时回调时，`orderId` 锁 + `FOR UPDATE` 保证严格串行；第一笔落 `PAID + SUCCEEDED`，第二笔必然进入分支 3 标记 `DUPLICATE_PAID`，履约处理器严格执行 1 次。
- `InMemoryOrderStore` 的 `runInSavepoint` 需实现内存快照回滚或捕获语义，确保无 PG 单测行为与 PG `SAVEPOINT` 一致（核心验收以 PG16 真库集成为准）。

---

## 4. 退款编排与双付退款隔离骨架

**拟新增文件**：`apps/api/src/modules/order/refund.service.ts`

```ts
// [设计示意] apps/api/src/modules/order/refund.service.ts — 外层带锁入口与内层无锁核心分离（防同步退款终态自死锁）
interface SettleRefundParams {
  readonly tenantId: TenantId;
  readonly orderId: OrderId;
  readonly refundId: RefundOrderId;
  readonly result: ChannelRefundResult;
  readonly traceId: TraceId;
  readonly actorUserId: UserId;
}

/** 外层带锁入口：供退款异步回调与管理端 sync-status 使用 */
async function settleRefundResult(params: SettleRefundParams): Promise<{ refund: RefundOrderEntity; order: OrderEntity }> {
  return deps.lock.withLock(
    {
      target: { scope: 'tenant', tenantId: params.tenantId, resource: `order:${params.orderId}` },
      ttlMs: 30_000,
      waitTimeoutMs: 10_000,
      traceId: params.traceId,
    },
    async () => settleRefundResultLocked(params),
  );
}

/** 内层无锁核心：调用方必须已持有 order:${orderId} 锁（供 settleRefundResult 与 createRefund 同步终态分支复用） */
async function settleRefundResultLocked(params: SettleRefundParams): Promise<{ refund: RefundOrderEntity; order: OrderEntity }> {
  return deps.orderStore.runInTenantTx(params.tenantId, async (tx) => {
        const order = await deps.orderStore.findOrderForUpdate(tx, params.orderId);
        if (!order) throw AppError.notFound('订单不存在');
        const refund = await deps.orderStore.findRefundById(tx, params.refundId);
        if (!refund) throw AppError.notFound('退款单不存在');

        // 幂等短路：非 PENDING 终态直接返回
        if (refund.status !== 'PENDING') {
          return { refund, order };
        }
        if (params.result.status === 'PENDING') {
          return { refund, order };
        }

        const updatedRefund = await deps.orderStore.updateRefundStatus(tx, refund.id, {
          status: params.result.status,
          providerRefundId: params.result.providerRefundId,
          refundedAt: params.result.refundedAt ?? new Date(),
          failReason: params.result.failReason ?? null,
        });

        // 双付独立退款：不影响原正常订单状态与 refundedAmountMicros
        if (updatedRefund.status !== 'SUCCEEDED' || refund.isDuplicatePaymentRefund) {
          await deps.orderStore.appendAudit(tx, {
            tenantId: params.tenantId,
            actorUserId: params.actorUserId,
            action: refund.isDuplicatePaymentRefund ? 'order.refund.duplicate_settled' : 'order.refund.failed',
            targetType: 'refund_order',
            targetId: refund.id,
            traceId: params.traceId,
            afterSnapshot: { status: updatedRefund.status, isDuplicatePaymentRefund: refund.isDuplicatePaymentRefund },
          });
          return { refund: updatedRefund, order };
        }

        // 常规退款成功：重算累计退款额与 paymentStatus
        const totalRefundedMicros = await deps.orderStore.sumSucceededRegularRefunds(tx, order.id);
        const nextPaymentStatus = resolveOrderPaymentStatusAfterRefund(order.payableAmountMicros, totalRefundedMicros);
        const autoResolve = shouldAutoResolveFulfillmentOnFullRefund(order.fulfillmentStatus, nextPaymentStatus);

        const updatedOrder = await deps.orderStore.updateOrderRefundSummary(tx, order.id, {
          refundedAmountMicros: totalRefundedMicros,
          paymentStatus: nextPaymentStatus,
          ...(autoResolve
            ? {
                fulfillmentStatus: 'MANUAL_RESOLVED',
                resolutionNote: `全额退款（${refund.id}）成功后自动收敛`,
                resolvedBy: params.actorUserId,
                resolvedAt: new Date(),
              }
            : {}),
        });

        // 可选 onOrderRefunded 钩子：SAVEPOINT 异常隔离，绝不回滚已退款终态
        const handler = deps.fulfillmentRegistry.getOptional(order.bizDomain, order.bizType);
        if (handler?.onOrderRefunded) {
          try {
            await deps.orderStore.runInSavepoint(tx, async (spTx) =>
              handler.onOrderRefunded!({ tx: spTx, order: updatedOrder, refund: updatedRefund, traceId: params.traceId }),
            );
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : '退款业务钩子异常';
            deps.logger.error({ err, traceId: params.traceId, orderId: order.id, refundId: refund.id }, 'onOrderRefunded 执行失败，已隔离保留退款终态');
            await deps.orderStore.appendAudit(tx, {
              tenantId: params.tenantId,
              actorUserId: params.actorUserId,
              action: 'order.refund.hook_failed',
              targetType: 'refund_order',
              targetId: refund.id,
              traceId: params.traceId,
              afterSnapshot: { severity: 'HIGH', error: errMsg },
            });
          }
        }

        await deps.orderStore.appendAudit(tx, {
          tenantId: params.tenantId,
          actorUserId: params.actorUserId,
          action: 'order.refund.succeeded',
          targetType: 'refund_order',
          targetId: refund.id,
          traceId: params.traceId,
          afterSnapshot: { orderId: order.id, totalRefundedMicros, paymentStatus: nextPaymentStatus, autoResolved: autoResolve },
        });
        return { refund: updatedRefund, order: updatedOrder };
  });
}
```

**审查要点**：
- 确认 `createRefund` 发起阶段在 PG 事务外调 `channel.createRefund`，且 4xx 明确拒绝才回置 `FAILED` 释放额度、网络超时保留 `PENDING` 交由 `sync-status` 查单确认，杜绝超时后重复退同一笔钱。

---

## 5. 公开回调 Raw Body 验签与渠道大类路由骨架

**拟新增文件**：`apps/api/src/modules/order/public-payment.routes.ts`

```ts
// [设计示意] apps/api/src/modules/order/public-payment.routes.ts
export function registerPublicPaymentRoutes(
  app: FastifyInstance,
  deps: {
    orderService: OrderService;
    refundService: RefundService;
    channelRegistry: PaymentChannelRegistry;
    env: ApiEnv;
  },
): void {
  // 独立子作用域注册 raw-body parser，不污染其他 /api/v1/public/* 路由
  app.register(async (paymentApp) => {
    paymentApp.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
      done(null, typeof body === 'string' ? body : body.toString('utf8'));
    });

    paymentApp.post('/payments/:channel/notify', async (req, reply) => {
      const { channel } = req.params as { channel: string };
      const rawBody = typeof req.body === 'string' ? req.body : '';
      try {
        await deps.orderService.handlePayCallback(channel, rawBody, req.headers, req.traceId);
        return reply.status(200).send({ code: 'SUCCESS', message: '成功' });
      } catch (err) {
        const status = err instanceof AppError ? err.httpStatus : 500;
        const message = err instanceof AppError ? err.message : '回调处理失败';
        return reply.status(status).send({ code: 'FAIL', message });
      }
    });

    paymentApp.post('/payments/:channel/refund-notify', async (req, reply) => {
      const { channel } = req.params as { channel: string };
      const rawBody = typeof req.body === 'string' ? req.body : '';
      try {
        await deps.refundService.handleRefundCallback(channel, rawBody, req.headers, req.traceId);
        return reply.status(200).send({ code: 'SUCCESS', message: '成功' });
      } catch (err) {
        const status = err instanceof AppError ? err.httpStatus : 500;
        const message = err instanceof AppError ? err.message : '退款回调处理失败';
        return reply.status(status).send({ code: 'FAIL', message });
      }
    });

    // 双重物理门禁：仅非生产环境且存在 mock 渠道时挂载，生产环境物理 404
    if (deps.env.NODE_ENV !== 'production' && deps.channelRegistry.hasAnyMockChannel()) {
      paymentApp.post('/payments/:channel/mock-notify', async (req) => {
        const { channel } = req.params as { channel: string };
        const rawBody = typeof req.body === 'string' ? req.body : '';
        const res = await deps.orderService.handleMockPayCallback(channel, rawBody, req.traceId);
        return ApiResult.ok(res, req.traceId);
      });

      paymentApp.post('/payments/:channel/mock-refund-notify', async (req) => {
        const { channel } = req.params as { channel: string };
        const rawBody = typeof req.body === 'string' ? req.body : '';
        const res = await deps.refundService.handleMockRefundCallback(channel, rawBody, req.traceId);
        return ApiResult.ok(res, req.traceId);
      });
    }
  });
}
```
