import type { ListOrdersFilter } from '@lingshu/db';
import type { DistributedLockPort } from '@lingshu/redis';
import {
  AppError,
  IdFactory,
  PagedResult,
  SYSTEM_PAYMENT_ACTOR_ID,
  type Logger,
  type OrderId,
  type PaymentChannelCode,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { PaymentChannelRegistry } from '../infra/payment/payment-channel.registry.js';
import {
  MOCK_WECHAT_SIGNATURE_HEADER,
  MOCK_WECHAT_VALID_SIGNATURE,
} from '../infra/payment/wechat-pay.adapter.js';
import { OrderSnapshotConflictError } from './domain/order.errors.js';
import {
  assertOrderCreateIdempotencyMatch,
  canRetryFulfillment,
  validateChannelAmount,
  validatePriceTriple,
} from './domain/order.rules.js';
import type {
  OrderEntity,
  OrderItemSnapshot,
  PaymentTransactionEntity,
  RefundOrderEntity,
} from './domain/order.types.js';
import type { OrderFulfillmentRegistry } from './order-fulfillment.registry.js';
import { createOrderSettlement } from './order-settlement.js';
import type { OrderStorePort } from './order.store.js';
import type { OrderSyncThrottlePort } from './order-throttle.js';

export interface CreateOrderInput {
  readonly bizDomain: string;
  readonly bizType: string;
  readonly bizRefId?: string;
  readonly exclusiveGroup?: string;
  readonly subject: string;
  readonly currency?: string;
  readonly originalAmountMicros: number;
  readonly discountAmountMicros?: number;
  readonly payableAmountMicros: number;
  readonly itemsSnapshot?: readonly OrderItemSnapshot[];
  readonly bizPayload?: Record<string, unknown>;
  readonly bizSnapshot?: Record<string, unknown>;
  readonly idempotencyKey: string;
  readonly ttlMinutes?: number;
  readonly initialChannelCode?: PaymentChannelCode;
  readonly channelParams?: Record<string, unknown>;
}

export interface InitiatePaymentInput {
  readonly orderId: OrderId;
  readonly channelCode: PaymentChannelCode;
  readonly idempotencyKey: string;
  readonly channelParams?: Record<string, unknown>;
}

export interface OrderDetailResult {
  readonly order: OrderEntity;
  readonly transactions: readonly PaymentTransactionEntity[];
  readonly refunds: readonly RefundOrderEntity[];
}

export interface OrderServiceDeps {
  readonly orderStore: OrderStorePort;
  readonly channelRegistry: PaymentChannelRegistry;
  readonly fulfillmentRegistry: OrderFulfillmentRegistry;
  readonly lock: DistributedLockPort;
  readonly syncThrottle: OrderSyncThrottlePort;
  readonly syncThrottleMs: number;
  readonly logger: Logger;
}

export type OrderService = ReturnType<typeof createOrderService>;

/**
 * 独立订单编排服务：
 * 严禁在 PG 事务内执行外部支付网关 HTTP I/O；统一按 orderId 加分布式锁并区分带锁外层与无锁内层防自死锁。
 */
export function createOrderService(deps: OrderServiceDeps) {
  const settlement = createOrderSettlement({
    orderStore: deps.orderStore,
    fulfillmentRegistry: deps.fulfillmentRegistry,
    lock: deps.lock,
    logger: deps.logger,
  });

  /** 在已持有 order:${orderId} 锁前提下，关闭订单的旧活跃 PENDING 交易；遇渠道已付则自动转补单流 */
  async function closeActiveTxIfExistsLocked(params: {
    readonly lease: import('@lingshu/redis').LeaseGuard;
    readonly tenantId: TenantId;
    readonly orderId: OrderId;
    readonly traceId: TraceId;
    readonly actorUserId: UserId;
    readonly closeReason: string;
  }): Promise<{ closedTxId: string | null; compensatedPaid: boolean }> {
    const pendingTx = await deps.orderStore.runInTenantTx(params.tenantId, (tx) =>
      deps.orderStore.findPendingTransactionByOrderId(tx, params.tenantId, params.orderId),
    );
    if (!pendingTx) return { closedTxId: null, compensatedPaid: false };

    const lease = params.lease;
    const channel = deps.channelRegistry.getByCode(pendingTx.channelCode);
    // 铁律：外部渠道关单 HTTP I/O 严格在 PG 事务外执行
    await params.lease.checkpoint('remote');
    const closeRes = await channel.closeTransaction({ outTradeNo: pendingTx.outTradeNo });
    await params.lease.checkpoint('remote');
    if (closeRes.status === 'ALREADY_PAID') {
      await settlement.settlePaidTransactionLocked({ lease,
        tenantId: params.tenantId,
        orderId: params.orderId,
        txId: pendingTx.id,
        result: closeRes.paymentResult,
        traceId: params.traceId,
        actorUserId: params.actorUserId,
      });
      return { closedTxId: null, compensatedPaid: true };
    }

    await deps.orderStore.runInTenantTx(params.tenantId, async (tx) => {
      await deps.orderStore.updateTransaction(tx, params.tenantId, pendingTx.id, {
        status: 'CLOSED',
        closedAt: new Date(),
        failReason: params.closeReason,
      });
    });
    return { closedTxId: pendingTx.id, compensatedPaid: false };
  }

  async function initiatePayment(
    ctx: TenantContext,
    input: InitiatePaymentInput,
  ): Promise<{
    order: OrderEntity;
    transaction: PaymentTransactionEntity;
    payParams: Record<string, unknown>;
  }> {
    return deps.lock.withLock(
      {
        autoRenew: true,
        target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `order:${input.orderId}` },
        ttlMs: 30_000,
        waitTimeoutMs: 10_000,
        traceId: ctx.traceId,
      },
      async (lease) => {
        // 1. 幂等检查 + 订单状态与渠道校验（短事务）
        await lease.checkpoint('remote');
        const preCheck = await deps.orderStore.runInTenantTx(ctx.tenantId, async (tx) => {
          await lease.checkpoint('remote');
          const order = await deps.orderStore.findOrderById(tx, ctx.tenantId, input.orderId);
          if (!order) {
            throw AppError.of({ code: 'ORDER_NOT_FOUND', httpStatus: 404, message: '订单不存在' });
          }
          await lease.checkpoint('remote');
          const existingTx = await deps.orderStore.findTransactionByIdempotencyKey(
            tx,
            ctx.tenantId,
            input.idempotencyKey,
          );
          if (existingTx) {
            if (existingTx.orderId !== order.id || existingTx.channelCode !== input.channelCode) {
              throw AppError.conflict('支付尝试幂等键参数冲突', 'BILLING_IDEMPOTENCY_CONFLICT');
            }
            return { idempotentHit: true as const, order, existingTx };
          }
          if (order.paymentStatus === 'PAID' || order.paymentStatus === 'PARTIAL_REFUNDED' || order.paymentStatus === 'REFUNDED') {
            throw AppError.conflict('订单已完成支付，无需重复发起支付', 'ORDER_ALREADY_PAID');
          }
          if (order.paymentStatus === 'CLOSED') {
            throw AppError.of({ code: 'ORDER_CLOSED', httpStatus: 409, message: '订单已关闭，无法发起支付' });
          }
          if (Date.now() > order.expiresAt.getTime()) {
            throw AppError.of({ code: 'ORDER_EXPIRED', httpStatus: 409, message: '订单已超过支付有效期' });
          }
          return { idempotentHit: false as const, order };
        });

        if (preCheck.idempotentHit) {
          if (preCheck.existingTx.status === 'FAILED' || preCheck.existingTx.status === 'CLOSED') {
            throw AppError.conflict('该支付尝试已失败或关闭，请更换幂等键重新发起支付', 'BILLING_IDEMPOTENCY_CONFLICT');
          }
          return {
            order: preCheck.order,
            transaction: preCheck.existingTx,
            payParams: preCheck.existingTx.payParamsSnapshot ?? {},
          };
        }

        const order = preCheck.order;
        const channel = deps.channelRegistry.getByCode(input.channelCode);
        validateChannelAmount(order.payableAmountMicros, channel.minUnitMicros);

        // 2. 事务外关闭旧活跃 PENDING 尝试（遇渠道已付直接无锁补单并返 409 ORDER_ALREADY_PAID）
        await lease.checkpoint('remote');
        const closeOld = await closeActiveTxIfExistsLocked({ lease,
          tenantId: ctx.tenantId,
          orderId: order.id,
          traceId: ctx.traceId,
          actorUserId: ctx.userId,
          closeReason: 'SUPERSEDED_BY_NEW_ATTEMPT',
        });
        if (closeOld.compensatedPaid) {
          throw AppError.conflict('该订单在渠道侧已完成支付，已自动为您补单', 'ORDER_ALREADY_PAID');
        }

        // 3. 短事务落库新 PENDING 交易（outTradeNo 与 txId 一致，pay_ 前缀 28 字符 <= 32）
        const txId = IdFactory.paymentTx();
        await lease.checkpoint('remote');
        const createdTx = await deps.orderStore.runInTenantTx(ctx.tenantId, (tx) =>
          deps.orderStore.insertTransaction(tx, {
            id: txId,
            tenantId: ctx.tenantId,
            orderId: order.id,
            idempotencyKey: input.idempotencyKey,
            channelCode: input.channelCode,
            outTradeNo: txId,
            amountMicros: order.payableAmountMicros,
            channelMeta: input.channelParams ?? {},
          }),
        );

        // 4. 铁律：在 PG 事务外调用外部渠道预下单
        try {
          await lease.checkpoint('remote');
          const prepayRes = await channel.createPrepay({
            outTradeNo: createdTx.outTradeNo,
            amountMicros: order.payableAmountMicros,
            subject: order.subject,
            expiresAt: order.expiresAt,
            channelParams: input.channelParams,
          });
          await lease.checkpoint('remote');
          const updatedTx = (await deps.orderStore.runInTenantTx(ctx.tenantId, (tx) =>
            deps.orderStore.updateTransaction(tx, ctx.tenantId, createdTx.id, {
              payParamsSnapshot: prepayRes.payParams,
            }),
          ))!;
          // 零元抵扣单等即时完成渠道：预下单后直接走统一结算履约闭环（修复 DR-01）
          if (prepayRes.immediatePaymentResult) {
            await lease.checkpoint('remote');
            const settled = await settlement.settlePaidTransactionLocked({ lease,
              tenantId: ctx.tenantId,
              orderId: order.id,
              txId: createdTx.id,
              result: prepayRes.immediatePaymentResult,
              traceId: ctx.traceId,
              actorUserId: ctx.userId,
            });
            await lease.checkpoint('remote');
            const latestTx = (await deps.orderStore.runInTenantTx(ctx.tenantId, (tx) =>
              deps.orderStore.findTransactionById(tx, ctx.tenantId, createdTx.id),
            ))!;
            return { order: settled.order, transaction: latestTx, payParams: prepayRes.payParams };
          }
          return { order, transaction: updatedTx, payParams: prepayRes.payParams };
        } catch (err) {
          // P2-2 + 899 B-13：仅在尚未回填 payParamsSnapshot 时置 FAILED 释放 PENDING 槽位；清理异常不掩盖原始支付错误
          const errMsg = err instanceof Error ? err.message : '渠道预下单失败';
          try {
            await deps.orderStore.runInTenantTx(ctx.tenantId, async (tx) => {
              const latest = await deps.orderStore.findTransactionById(tx, ctx.tenantId, createdTx.id);
              if (latest && latest.status === 'PENDING' && latest.payParamsSnapshot === null) {
                await deps.orderStore.updateTransaction(tx, ctx.tenantId, createdTx.id, {
                  status: 'FAILED',
                  failReason: errMsg,
                });
              }
            });
          } catch (cleanupErr) {
            deps.logger.warn({ cleanupErr, traceId: ctx.traceId, txId: createdTx.id }, '预下单失败后清理 PENDING 交易状态失败');
          }
          throw err;
        }
      },
    );
  }

  async function createOrder(
    ctx: TenantContext,
    input: CreateOrderInput,
  ): Promise<{
    order: OrderEntity;
    transaction?: PaymentTransactionEntity;
    payParams?: Record<string, unknown>;
  }> {
    const discountMicros = input.discountAmountMicros ?? 0;
    validatePriceTriple(input.originalAmountMicros, discountMicros, input.payableAmountMicros);

    // 校验 (bizDomain, bizType) 已注册
    deps.fulfillmentRegistry.getRequired(input.bizDomain, input.bizType);

    if (input.payableAmountMicros > 0 && input.initialChannelCode) {
      const ch = deps.channelRegistry.getByCode(input.initialChannelCode);
      validateChannelAmount(input.payableAmountMicros, ch.minUnitMicros);
    }

    const doCreate = async (creationLease: import('@lingshu/redis').LeaseGuard): Promise<OrderEntity> => {
      // 1. 建单幂等检查
      await creationLease.checkpoint('remote');
      const existing = await deps.orderStore.runInTenantTx(ctx.tenantId, (tx) =>
        deps.orderStore.findOrderByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey),
      );
      if (existing) {
        assertOrderCreateIdempotencyMatch(existing, {
          bizDomain: input.bizDomain,
          bizType: input.bizType,
          bizRefId: input.bizRefId ?? null,
          payableAmountMicros: input.payableAmountMicros,
          exclusiveGroup: input.exclusiveGroup ?? null,
        });
        return existing;
      }

      // 2. 若配置互斥分组，先逐笔锁住旧 UNPAID 订单并在事务外关旧渠道单
      if (input.exclusiveGroup) {
        const oldUnpaidOrders = await deps.orderStore.runInTenantTx(ctx.tenantId, (tx) =>
          deps.orderStore.findUnpaidOrdersByExclusiveGroup(tx, ctx.tenantId, input.exclusiveGroup!),
        );
        for (const oldOrder of oldUnpaidOrders) {
          await creationLease.checkpoint('remote');
          await deps.lock.withLock(
            {
              autoRenew: true,
              target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `order:${oldOrder.id}` },
              ttlMs: 30_000,
              waitTimeoutMs: 10_000,
              traceId: ctx.traceId,
            },
            async (lease) => {
              await lease.checkpoint('remote');
              const closeRes = await closeActiveTxIfExistsLocked({ lease,
                tenantId: ctx.tenantId,
                orderId: oldOrder.id,
                traceId: ctx.traceId,
                actorUserId: ctx.userId,
                closeReason: 'EXCLUSIVE_SUPERSEDED',
              });
              if (closeRes.compensatedPaid) {
                throw AppError.conflict('原待支付订单已完成付款，已自动为您补单，请勿重复下单', 'ORDER_ALREADY_PAID');
              }
              await lease.checkpoint('remote');
              await deps.orderStore.runInTenantTx(ctx.tenantId, async (tx) => {
                const locked = await deps.orderStore.findOrderForUpdate(tx, ctx.tenantId, oldOrder.id);
                if (!locked || locked.paymentStatus !== 'UNPAID') return;
                await deps.orderStore.updateOrder(tx, ctx.tenantId, oldOrder.id, {
                  paymentStatus: 'CLOSED',
                  closedAt: new Date(),
                  closeReason: 'EXCLUSIVE_SUPERSEDED',
                });
                await deps.orderStore.appendAudit(tx, {
                  tenantId: ctx.tenantId,
                  actorUserId: ctx.userId,
                  action: 'order.closed',
                  targetType: 'order',
                  targetId: oldOrder.id,
                  traceId: ctx.traceId,
                  clientIp: ctx.clientIp ?? null,
                  afterSnapshot: { closeReason: 'EXCLUSIVE_SUPERSEDED' },
                });
                await lease.checkpoint('remote');
              });
            },
          );
        }
      }

      await creationLease.checkpoint('remote');
      // 3. 落库新订单
      const orderId = IdFactory.order();
      const ttlMinutes = input.ttlMinutes ?? 30;
      const expiresAt = new Date(Date.now() + ttlMinutes * 60_000);
      return deps.orderStore.runInTenantTx(ctx.tenantId, async (tx) => {
        const created = await deps.orderStore.insertOrder(tx, {
          id: orderId,
          tenantId: ctx.tenantId,
          idempotencyKey: input.idempotencyKey,
          bizDomain: input.bizDomain,
          bizType: input.bizType,
          bizRefId: input.bizRefId ?? null,
          exclusiveGroup: input.exclusiveGroup ?? null,
          subject: input.subject,
          currency: input.currency ?? 'CNY',
          originalAmountMicros: input.originalAmountMicros,
          discountAmountMicros: discountMicros,
          payableAmountMicros: input.payableAmountMicros,
          itemsSnapshot: input.itemsSnapshot ?? [],
          bizPayload: input.bizPayload ?? {},
          bizSnapshot: input.bizSnapshot ?? null,
          expiresAt,
          createdBy: ctx.userId,
        });
        await deps.orderStore.appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'order.created',
          targetType: 'order',
          targetId: created.id,
          traceId: ctx.traceId,
          clientIp: ctx.clientIp ?? null,
          afterSnapshot: {
            bizDomain: created.bizDomain,
            bizType: created.bizType,
            payableAmountMicros: created.payableAmountMicros,
          },
        });
        return created;
      });
    };

    // P1-4：无 exclusiveGroup 时按 idempotencyKey 加租户级锁，确保并发幂等重放严格返回原单
    const lockResource = input.exclusiveGroup
      ? `order:exclusive:${input.exclusiveGroup}`
      : `order:idem:${input.idempotencyKey}`;
    const order = await deps.lock.withLock(
      {
        target: {
          scope: 'tenant',
          tenantId: ctx.tenantId,
          resource: lockResource,
        },
        autoRenew: true,
        ttlMs: 30_000,
        waitTimeoutMs: 10_000,
        traceId: ctx.traceId,
      },
      doCreate,
    );

    // 4. P1-3 零元单直通 ZERO_AMOUNT 渠道并立即履约
    if (order.payableAmountMicros === 0) {
      if (order.paymentStatus !== 'UNPAID') {
        const txs = await deps.orderStore.runInTenantTx(ctx.tenantId, (tx) =>
          deps.orderStore.listTransactionsByOrderId(tx, ctx.tenantId, order.id),
        );
        return { order, transaction: txs[0], payParams: txs[0]?.payParamsSnapshot ?? { mode: 'ZERO_AMOUNT' } };
      }
      const zeroResult = await deps.lock.withLock(
        {
          autoRenew: true,
          target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `order:${order.id}` },
          ttlMs: 30_000,
          waitTimeoutMs: 10_000,
          traceId: ctx.traceId,
        },
        async (lease) => {
          await lease.checkpoint('remote');
          const zeroTx = await deps.orderStore.runInTenantTx(ctx.tenantId, async (tx) => {
            await lease.checkpoint('remote');
            const existingZero = await deps.orderStore.findTransactionByIdempotencyKey(
              tx,
              ctx.tenantId,
              `zero:${order.id}`,
            );
            if (existingZero) return existingZero;
            const txId = IdFactory.paymentTx();
            await lease.checkpoint('remote');
            return deps.orderStore.insertTransaction(tx, {
              id: txId,
              tenantId: ctx.tenantId,
              orderId: order.id,
              idempotencyKey: `zero:${order.id}`,
              channelCode: 'ZERO_AMOUNT',
              outTradeNo: txId,
              amountMicros: 0,
            });
          });
          await lease.checkpoint('remote');
          const settled = await settlement.settlePaidTransactionLocked({ lease,
            tenantId: ctx.tenantId,
            orderId: order.id,
            txId: zeroTx.id,
            result: {
              outTradeNo: zeroTx.outTradeNo,
              providerTransactionId: `zero_${zeroTx.id}`,
              paidAmountMicros: 0,
              paidAt: new Date(),
              tradeState: 'PAID',
            },
            traceId: ctx.traceId,
            actorUserId: ctx.userId,
          });
          await lease.checkpoint('remote');
          const latestTx = (await deps.orderStore.runInTenantTx(ctx.tenantId, (tx) =>
            deps.orderStore.findTransactionById(tx, ctx.tenantId, zeroTx.id),
          ))!;
          return { order: settled.order, transaction: latestTx, payParams: { mode: 'ZERO_AMOUNT' } };
        },
      );
      return zeroResult;
    }

    // 5. P1-2 + 899 B-13 若携带 initialChannelCode：在单笔订单锁下幂等复用活跃 PENDING 或首笔 init:${order.id}:1，消除并发重放误关二维码
    if (input.initialChannelCode && order.paymentStatus === 'UNPAID') {
      const existingCheck = await deps.orderStore.runInTenantTx(ctx.tenantId, async (tx) => {
        const pending = await deps.orderStore.findPendingTransactionByOrderId(tx, ctx.tenantId, order.id);
        if (pending && pending.payParamsSnapshot) {
          return { pending, nextSeq: 1 };
        }
        const attemptCount = await deps.orderStore.countTransactionsByOrderId(tx, ctx.tenantId, order.id);
        // 若存在尚未回填 payParamsSnapshot 的在途 PENDING，沿用首笔幂等键交由 initiatePayment 串行复用
        const nextSeq = pending ? Math.max(1, attemptCount) : attemptCount + 1;
        return { pending: null, nextSeq };
      });
      if (existingCheck.pending) {
        return {
          order,
          transaction: existingCheck.pending,
          payParams: existingCheck.pending.payParamsSnapshot ?? {},
        };
      }
      return initiatePayment(ctx, {
        orderId: order.id,
        channelCode: input.initialChannelCode,
        idempotencyKey: `init:${order.id}:${existingCheck.nextSeq}`,
        channelParams: input.channelParams,
      });
    }

    return { order };
  }

  async function handlePayCallback(
    channelParam: string,
    rawBody: string,
    headers: Record<string, string | string[] | undefined>,
    traceId: TraceId,
  ): Promise<{ order: OrderEntity | null; alreadySettled: boolean; ignored?: boolean }> {
    const adapter = deps.channelRegistry.resolveForCallback(channelParam);
    const result = await adapter.verifyAndParsePayCallback({ rawBody, headers });
    // P0-1：非支付成功状态通知（如 CLOSED/FAILED/PENDING）直接忽略并向网关返回成功，绝不触发入账履约
    if (result.tradeState !== 'PAID') {
      deps.logger.info(
        { traceId, channel: channelParam, outTradeNo: result.outTradeNo, tradeState: result.tradeState },
        '收到非支付成功状态异步回调，已忽略不触发订单入账',
      );
      return { order: null, alreadySettled: false, ignored: true };
    }
    const route = await deps.orderStore.lookupTxRouteByOutTradeNo(result.outTradeNo);
    if (!route) {
      throw AppError.of({
        code: 'ORDER_NOT_FOUND',
        httpStatus: 404,
        message: '未找到匹配的支付交易记录',
      });
    }
    return settlement.settlePaidTransaction({
      tenantId: route.tenantId,
      orderId: route.orderId,
      txId: route.txId,
      result,
      traceId,
      actorUserId: SYSTEM_PAYMENT_ACTOR_ID,
      verifyChannelCode: (code) => deps.channelRegistry.getByCode(code).channelFamily === adapter.channelFamily,
    });
  }

  async function handleMockPayCallback(
    channelParam: string,
    rawBody: string,
    traceId: TraceId,
  ): Promise<{ order: OrderEntity | null; alreadySettled: boolean; ignored?: boolean }> {
    const adapter = deps.channelRegistry.resolveForCallback(channelParam);
    if (adapter.mode !== 'mock') {
      throw AppError.of({
        code: 'PAYMENT_CHANNEL_UNAVAILABLE',
        httpStatus: 404,
        message: '目标渠道未运行在 mock 模式',
      });
    }
    return handlePayCallback(
      channelParam,
      rawBody,
      { [MOCK_WECHAT_SIGNATURE_HEADER]: MOCK_WECHAT_VALID_SIGNATURE },
      traceId,
    );
  }

  async function syncOrderStatus(
    ctx: TenantContext,
    orderId: OrderId,
  ): Promise<{ order: OrderEntity; synced: boolean; throttled: boolean }> {
    const snapshot = await deps.orderStore.runInTenantTx(ctx.tenantId, async (tx) => {
      const order = await deps.orderStore.findOrderById(tx, ctx.tenantId, orderId);
      if (!order) {
        throw AppError.of({ code: 'ORDER_NOT_FOUND', httpStatus: 404, message: '订单不存在' });
      }
      const pendingTx =
        order.paymentStatus === 'UNPAID'
          ? await deps.orderStore.findPendingTransactionByOrderId(tx, ctx.tenantId, orderId)
          : null;
      return { order, pendingTx };
    });

    if (snapshot.order.paymentStatus !== 'UNPAID' || !snapshot.pendingTx) {
      return { order: snapshot.order, synced: false, throttled: false };
    }

    const allowed = await deps.syncThrottle.tryAcquire(ctx.tenantId, orderId, deps.syncThrottleMs);
    if (!allowed) {
      return { order: snapshot.order, synced: false, throttled: true };
    }

    // 铁律：主动查单 HTTP I/O 严格在 PG 事务外执行
    const channel = deps.channelRegistry.getByCode(snapshot.pendingTx.channelCode);
    const queryRes = await channel.queryTransaction({ outTradeNo: snapshot.pendingTx.outTradeNo });
    if (queryRes.tradeState !== 'PAID') {
      return { order: snapshot.order, synced: false, throttled: false };
    }

    const settled = await settlement.settlePaidTransaction({
      tenantId: ctx.tenantId,
      orderId,
      txId: snapshot.pendingTx.id,
      result: queryRes,
      traceId: ctx.traceId,
      actorUserId: ctx.userId,
    });
    return { order: settled.order, synced: true, throttled: false };
  }

  async function closeOrder(
    ctx: TenantContext,
    orderId: OrderId,
    reason = 'MERCHANT_CANCEL',
  ): Promise<{ order: OrderEntity }> {
    return deps.lock.withLock(
      {
        autoRenew: true,
        target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `order:${orderId}` },
        ttlMs: 30_000,
        waitTimeoutMs: 10_000,
        traceId: ctx.traceId,
      },
      async (lease) => {
        await lease.checkpoint('remote');
        const order = await deps.orderStore.runInTenantTx(ctx.tenantId, (tx) =>
          deps.orderStore.findOrderById(tx, ctx.tenantId, orderId),
        );
        if (!order) {
          throw AppError.of({ code: 'ORDER_NOT_FOUND', httpStatus: 404, message: '订单不存在' });
        }
        if (order.paymentStatus === 'CLOSED') {
          return { order };
        }
        if (order.paymentStatus !== 'UNPAID') {
          throw AppError.conflict('已支付或已退款订单不可取消关闭', 'ORDER_ALREADY_PAID');
        }

        await lease.checkpoint('remote');
        const closeOld = await closeActiveTxIfExistsLocked({ lease,
          tenantId: ctx.tenantId,
          orderId,
          traceId: ctx.traceId,
          actorUserId: ctx.userId,
          closeReason: reason,
        });
        if (closeOld.compensatedPaid) {
          throw AppError.conflict('该订单在渠道侧已完成支付，已自动为您补单', 'ORDER_ALREADY_PAID');
        }

        await lease.checkpoint('remote');
        const closed = await deps.orderStore.runInTenantTx(ctx.tenantId, async (tx) => {
          await lease.checkpoint('remote');
          const locked = await deps.orderStore.findOrderForUpdate(tx, ctx.tenantId, orderId);
          if (!locked) {
            throw AppError.of({ code: 'ORDER_NOT_FOUND', httpStatus: 404, message: '订单不存在' });
          }
          if (locked.paymentStatus !== 'UNPAID') return locked;
          await lease.checkpoint('remote');
          const updated = (await deps.orderStore.updateOrder(tx, ctx.tenantId, orderId, {
            paymentStatus: 'CLOSED',
            closedAt: new Date(),
            closeReason: reason,
          }))!;
          await lease.checkpoint('remote');
          await deps.orderStore.appendAudit(tx, {
            tenantId: ctx.tenantId,
            actorUserId: ctx.userId,
            action: 'order.closed',
            targetType: 'order',
            targetId: orderId,
            traceId: ctx.traceId,
            clientIp: ctx.clientIp ?? null,
            afterSnapshot: { closeReason: reason },
          });
          return updated;
        });
        return { order: closed };
      },
    );
  }

  /** 超时自动关单任务逐笔执行入口 */
  async function closeExpiredOrder(
    tenantId: TenantId,
    orderId: OrderId,
    traceId: TraceId,
  ): Promise<'closed' | 'compensated_paid' | 'skipped'> {
    return deps.lock.withLock(
      {
        autoRenew: true,
        target: { scope: 'tenant', tenantId, resource: `order:${orderId}` },
        ttlMs: 30_000,
        waitTimeoutMs: 5_000,
        traceId,
      },
      async (lease) => {
        await lease.checkpoint('remote');
        const order = await deps.orderStore.runInTenantTx(tenantId, (tx) =>
          deps.orderStore.findOrderById(tx, tenantId, orderId),
        );
        if (!order || order.paymentStatus !== 'UNPAID' || Date.now() < order.expiresAt.getTime()) return 'skipped';

        await lease.checkpoint('remote');
        const closeOld = await closeActiveTxIfExistsLocked({ lease,
          tenantId,
          orderId,
          traceId,
          actorUserId: SYSTEM_PAYMENT_ACTOR_ID,
          closeReason: 'TIMEOUT_SWEEP',
        });
        if (closeOld.compensatedPaid) return 'compensated_paid';

        await deps.orderStore.runInTenantTx(tenantId, async (tx) => {
          const locked = await deps.orderStore.findOrderForUpdate(tx, tenantId, orderId);
          if (!locked || locked.paymentStatus !== 'UNPAID' || Date.now() < locked.expiresAt.getTime()) return;
          await deps.orderStore.updateOrder(tx, tenantId, orderId, {
            paymentStatus: 'CLOSED',
            closedAt: new Date(),
            closeReason: 'TIMEOUT_SWEEP',
          });
          await deps.orderStore.appendAudit(tx, {
            tenantId,
            actorUserId: SYSTEM_PAYMENT_ACTOR_ID,
            action: 'order.timeout_closed',
            targetType: 'order',
            targetId: orderId,
            traceId,
            afterSnapshot: { closeReason: 'TIMEOUT_SWEEP' },
          });
          await lease.checkpoint('remote');
        });
        return 'closed';
      },
    );
  }

  /** 管理端：幂等重试履约（严禁对非 PAID+FAILED 或已退款单执行） */
  async function retryFulfillment(
    adminCtx: TenantContext,
    orderId: OrderId,
    reason?: string,
  ): Promise<{ order: OrderEntity }> {
    const tenantId = await deps.orderStore.lookupOrderTenantById(orderId);
    if (!tenantId) {
      throw AppError.of({ code: 'ORDER_NOT_FOUND', httpStatus: 404, message: '订单不存在' });
    }

    let afterCommitHook: (() => Promise<void>) | undefined;
    const updatedOrder = await deps.lock.withLock(
      {
        autoRenew: true,
        target: { scope: 'tenant', tenantId, resource: `order:${orderId}` },
        ttlMs: 30_000,
        waitTimeoutMs: 10_000,
        traceId: adminCtx.traceId,
      },
      async (lease) => {
        await lease.checkpoint('remote');
        return deps.orderStore.runInTenantTx(tenantId, async (tx) => {
          const order = await deps.orderStore.findOrderForUpdate(tx, tenantId, orderId);
          if (!order) {
            throw AppError.of({ code: 'ORDER_NOT_FOUND', httpStatus: 404, message: '订单不存在' });
          }
          if (!canRetryFulfillment(order)) {
            throw AppError.conflict(
              '仅允许对已支付且履约失败（PAID + FAILED）的订单重试履约',
              'ORDER_INVALID_STATE',
            );
          }
          const handler = deps.fulfillmentRegistry.getRequired(order.bizDomain, order.bizType);
          try {
            const res = await deps.orderStore.runInSavepoint(tx, (spTx) =>
              handler.onOrderPaid({ tx: spTx, order, traceId: adminCtx.traceId }),
            );
            afterCommitHook = res?.afterCommit;
            const succeeded = (await deps.orderStore.updateOrder(tx, tenantId, order.id, {
              fulfillmentStatus: 'SUCCEEDED',
              fulfillmentError: null,
            }))!;
            await deps.orderStore.appendAudit(tx, {
              tenantId,
              actorUserId: adminCtx.userId,
              action: 'order.fulfillment.retry_succeeded',
              targetType: 'order',
              targetId: order.id,
              traceId: adminCtx.traceId,
              clientIp: adminCtx.clientIp ?? null,
              afterSnapshot: { reason: reason ?? null, fulfillmentStatus: 'SUCCEEDED' },
            });
            return succeeded;
          } catch (err) {
            const isConflict = err instanceof OrderSnapshotConflictError;
            const nextStatus = isConflict ? 'CONFLICT' : 'FAILED';
            const errMsg = err instanceof Error ? err.message : '重试履约失败';
            const nextOrder = (await deps.orderStore.updateOrder(tx, tenantId, order.id, {
              fulfillmentStatus: nextStatus,
              fulfillmentError: errMsg,
            }))!;
            await deps.orderStore.appendAudit(tx, {
              tenantId,
              actorUserId: adminCtx.userId,
              action: isConflict ? 'order.fulfillment.retry_conflict' : 'order.fulfillment.retry_failed',
              targetType: 'order',
              targetId: order.id,
              traceId: adminCtx.traceId,
              clientIp: adminCtx.clientIp ?? null,
              afterSnapshot: { reason: reason ?? null, fulfillmentStatus: nextStatus, error: errMsg },
            });
            return nextOrder;
          }
        });
      },
    );

    if (afterCommitHook) {
      try {
        await afterCommitHook();
      } catch (err) {
        deps.logger.warn({ err, traceId: adminCtx.traceId, orderId }, '重试履约 afterCommit 钩子执行失败');
      }
    }
    return { order: updatedOrder };
  }

  /** 管理端：人工处置快照/超时冲突单 */
  async function resolveConflict(
    adminCtx: TenantContext,
    orderId: OrderId,
    resolutionNote: string,
  ): Promise<{ order: OrderEntity }> {
    const tenantId = await deps.orderStore.lookupOrderTenantById(orderId);
    if (!tenantId) {
      throw AppError.of({ code: 'ORDER_NOT_FOUND', httpStatus: 404, message: '订单不存在' });
    }
    const order = await deps.lock.withLock(
      {
        autoRenew: true,
        target: { scope: 'tenant', tenantId, resource: `order:${orderId}` },
        ttlMs: 30_000,
        waitTimeoutMs: 10_000,
        traceId: adminCtx.traceId,
      },
      async (lease) => {
        await lease.checkpoint('remote');
        return deps.orderStore.runInTenantTx(tenantId, async (tx) => {
          const locked = await deps.orderStore.findOrderForUpdate(tx, tenantId, orderId);
          if (!locked) {
            throw AppError.of({ code: 'ORDER_NOT_FOUND', httpStatus: 404, message: '订单不存在' });
          }
          if (locked.fulfillmentStatus !== 'CONFLICT') {
            throw AppError.conflict('仅允许对履约冲突（CONFLICT）订单执行人工处置', 'ORDER_INVALID_STATE');
          }
          const updated = (await deps.orderStore.updateOrder(tx, tenantId, orderId, {
            fulfillmentStatus: 'MANUAL_RESOLVED',
            resolutionNote,
            resolvedBy: adminCtx.userId,
            resolvedAt: new Date(),
          }))!;
          await deps.orderStore.appendAudit(tx, {
            tenantId,
            actorUserId: adminCtx.userId,
            action: 'order.conflict.manual_resolved',
            targetType: 'order',
            targetId: orderId,
            traceId: adminCtx.traceId,
            clientIp: adminCtx.clientIp ?? null,
            beforeSnapshot: { fulfillmentStatus: locked.fulfillmentStatus },
            afterSnapshot: { fulfillmentStatus: 'MANUAL_RESOLVED', resolutionNote },
          });
          return updated;
        });
      },
    );
    return { order };
  }

  /**
   * 管理端待支付订单改价（FR-16 / AC-09）：
   * - 仅允许 UNPAID 且未过期订单降价或免单（0 <= newPayable <= originalAmountMicros，精确到分）；
   * - 在订单分布式锁内先核验并作废已有 PENDING 微信预支付单，防止旧码错付；
   * - 同步更新单行订阅 bizSnapshot.lineItems[0].payAmountMicros 与 itemsSnapshot，杜绝升档/退款套利；
   * - 距过期不足 10 分钟时自动顺延至 now + 30 分钟，并写入完整审计日志。
   */
  async function adjustOrderPrice(
    adminCtx: TenantContext,
    orderId: OrderId,
    input: { readonly payableAmountMicros: number; readonly reason: string },
  ): Promise<{ readonly order: OrderEntity; readonly closedPendingTxId: string | null }> {
    const newPayable = input.payableAmountMicros;
    if (!Number.isSafeInteger(newPayable) || newPayable < 0 || newPayable % 10_000 !== 0) {
      throw AppError.validation({ payableAmountMicros: ['应付金额必须为非负整数分（¥0.01 的整数倍）'] });
    }

    const found = await deps.orderStore.runInPlatformAdminTx((tx) =>
      deps.orderStore.findOrderByIdPlatform(tx, orderId),
    );
    if (!found) {
      throw AppError.of({ code: 'ORDER_NOT_FOUND', httpStatus: 404, message: '订单不存在' });
    }
    const tenantId = found.tenantId;

    return deps.lock.withLock(
      {
        autoRenew: true,
        target: { scope: 'tenant', tenantId, resource: `order:${orderId}` },
        ttlMs: 30_000,
        waitTimeoutMs: 10_000,
        traceId: adminCtx.traceId,
      },
      async (lease) => {
        // 0. 899 B-13：先校验订单状态、有效期、原价上限及单行限制，全部合法后再作废渠道 PENDING 单
        const preOrder = await deps.orderStore.runInTenantTx(tenantId, (tx) =>
          deps.orderStore.findOrderById(tx, tenantId, orderId),
        );
        if (!preOrder) {
          throw AppError.of({ code: 'ORDER_NOT_FOUND', httpStatus: 404, message: '订单不存在' });
        }
        if (preOrder.paymentStatus !== 'UNPAID') {
          throw AppError.conflict('仅待支付订单支持调整应付金额', 'ORDER_INVALID_STATE');
        }
        if (Date.now() > preOrder.expiresAt.getTime()) {
          throw AppError.of({ code: 'ORDER_EXPIRED', httpStatus: 409, message: '订单已超过支付有效期，无法改价' });
        }
        if (newPayable > preOrder.originalAmountMicros) {
          throw AppError.validation({ payableAmountMicros: ['调整后应付金额不能高于订单原价'] });
        }
        if (preOrder.itemsSnapshot.length > 1) {
          throw AppError.validation({ payableAmountMicros: ['暂不支持对多明细行订单直接整体改价'] });
        }

        // 1. 事务外关闭已有活跃 PENDING 流水（若微信侧已付则自动补单并返 409 拒绝改价）
        await lease.checkpoint('remote');
        const closeRes = await closeActiveTxIfExistsLocked({ lease,
          tenantId,
          orderId,
          traceId: adminCtx.traceId,
          actorUserId: adminCtx.userId,
          closeReason: 'SUPERSEDED_BY_PRICE_ADJUSTMENT',
        });
        if (closeRes.compensatedPaid) {
          throw AppError.conflict('该订单在支付渠道侧已完成付款，已自动补单，无法改价', 'ORDER_ALREADY_PAID');
        }

        // 2. 事务内行锁二次校验并更新金额、快照与有效期
        const updatedOrder = await deps.orderStore.runInTenantTx(tenantId, async (tx) => {
          const locked = await deps.orderStore.findOrderForUpdate(tx, tenantId, orderId);
          if (!locked) {
            throw AppError.of({ code: 'ORDER_NOT_FOUND', httpStatus: 404, message: '订单不存在' });
          }
          if (locked.paymentStatus !== 'UNPAID') {
            throw AppError.conflict('仅待支付订单支持调整应付金额', 'ORDER_INVALID_STATE');
          }
          const now = Date.now();
          if (now > locked.expiresAt.getTime()) {
            throw AppError.of({ code: 'ORDER_EXPIRED', httpStatus: 409, message: '订单已超过支付有效期，无法改价' });
          }
          if (newPayable > locked.originalAmountMicros) {
            throw AppError.validation({ payableAmountMicros: ['调整后应付金额不能高于订单原价'] });
          }

          const nextDiscount = locked.originalAmountMicros - newPayable;
          const remainingMs = locked.expiresAt.getTime() - now;
          const nextExpiresAt = remainingMs < 10 * 60_000 ? new Date(now + 30 * 60_000) : locked.expiresAt;

          // 单行订单同步修正 itemsSnapshot 与订阅 bizSnapshot.lineItems[0].payAmountMicros，防升档残值/退款套利
          const nextItemsSnapshot =
            locked.itemsSnapshot.length === 1
              ? locked.itemsSnapshot.map((item) => ({
                  ...item,
                  unitPriceMicros: Math.trunc(newPayable / Math.max(1, item.quantity)),
                  subtotalMicros: newPayable,
                }))
              : locked.itemsSnapshot;

          let nextBizSnapshot = locked.bizSnapshot;
          if (
            locked.bizDomain === 'subscription' &&
            Array.isArray(locked.bizSnapshot?.lineItems) &&
            locked.bizSnapshot.lineItems.length === 1
          ) {
            const firstLine = locked.bizSnapshot.lineItems[0] as Record<string, unknown>;
            nextBizSnapshot = {
              ...locked.bizSnapshot,
              lineItems: [{ ...firstLine, payAmountMicros: newPayable }],
            };
          }

          await lease.checkpoint('remote');
          const saved = (await deps.orderStore.updateOrder(tx, tenantId, orderId, {
            payableAmountMicros: newPayable,
            discountAmountMicros: nextDiscount,
            itemsSnapshot: [...nextItemsSnapshot],
            ...(nextBizSnapshot ? { bizSnapshot: nextBizSnapshot } : {}),
            expiresAt: nextExpiresAt,
          }))!;

          await lease.checkpoint('remote');
          await deps.orderStore.appendAudit(tx, {
            tenantId,
            actorUserId: adminCtx.userId,
            action: 'order.admin.adjust_price',
            targetType: 'order',
            targetId: orderId,
            traceId: adminCtx.traceId,
            clientIp: adminCtx.clientIp ?? null,
            beforeSnapshot: {
              originalAmountMicros: locked.originalAmountMicros,
              payableAmountMicros: locked.payableAmountMicros,
              discountAmountMicros: locked.discountAmountMicros,
              expiresAt: locked.expiresAt.toISOString(),
            },
            afterSnapshot: {
              payableAmountMicros: newPayable,
              discountAmountMicros: nextDiscount,
              expiresAt: nextExpiresAt.toISOString(),
              closedPendingTxId: closeRes.closedTxId,
              reason: input.reason,
            },
          });

          return saved;
        });

        deps.logger.info(
          {
            traceId: adminCtx.traceId,
            tenantId,
            orderId,
            actorUserId: adminCtx.userId,
            previousPayableMicros: found.payableAmountMicros,
            nextPayableMicros: newPayable,
            closedPendingTxId: closeRes.closedTxId,
          },
          '管理端待支付订单改价成功',
        );

        return { order: updatedOrder, closedPendingTxId: closeRes.closedTxId };
      },
    );
  }

  async function listMerchantOrders(
    ctx: TenantContext,
    filter: Omit<ListOrdersFilter, 'tenantId'>,
  ): Promise<PagedResult<OrderEntity>> {
    const res = await deps.orderStore.runInTenantTx(ctx.tenantId, (tx) =>
      deps.orderStore.listOrders(tx, { ...filter, tenantId: ctx.tenantId }),
    );
    return PagedResult.of(res.items, { page: filter.page, pageSize: filter.pageSize, total: res.total });
  }

  async function getMerchantOrderDetail(ctx: TenantContext, orderId: OrderId): Promise<OrderDetailResult> {
    return deps.orderStore.runInTenantTx(ctx.tenantId, async (tx) => {
      const order = await deps.orderStore.findOrderById(tx, ctx.tenantId, orderId);
      if (!order) {
        throw AppError.of({ code: 'ORDER_NOT_FOUND', httpStatus: 404, message: '订单不存在' });
      }
      const [transactions, refunds] = await Promise.all([
        deps.orderStore.listTransactionsByOrderId(tx, ctx.tenantId, orderId),
        deps.orderStore.listRefundsByOrderId(tx, ctx.tenantId, orderId),
      ]);
      return { order, transactions, refunds };
    });
  }

  async function listAdminOrders(filter: ListOrdersFilter): Promise<PagedResult<OrderEntity>> {
    const res = await deps.orderStore.runInPlatformAdminTx((tx) =>
      deps.orderStore.listOrders(tx, { ...filter, includeDuplicatePaidFlag: true }),
    );
    return PagedResult.of(res.items, { page: filter.page, pageSize: filter.pageSize, total: res.total });
  }

  async function getAdminOrderDetail(orderId: OrderId): Promise<OrderDetailResult> {
    return deps.orderStore.runInPlatformAdminTx(async (tx) => {
      const order = await deps.orderStore.findOrderByIdPlatform(tx, orderId);
      if (!order) {
        throw AppError.of({ code: 'ORDER_NOT_FOUND', httpStatus: 404, message: '订单不存在' });
      }
      const [transactions, refunds] = await Promise.all([
        deps.orderStore.listTransactionsByOrderIdPlatform(tx, orderId),
        deps.orderStore.listRefundsByOrderIdPlatform(tx, orderId),
      ]);
      return { order, transactions, refunds };
    });
  }

  return {
    createOrder,
    initiatePayment,
    handlePayCallback,
    handleMockPayCallback,
    syncOrderStatus,
    closeOrder,
    closeExpiredOrder,
    retryFulfillment,
    resolveConflict,
    adjustOrderPrice,
    listMerchantOrders,
    getMerchantOrderDetail,
    listAdminOrders,
    getAdminOrderDetail,
  };
}
