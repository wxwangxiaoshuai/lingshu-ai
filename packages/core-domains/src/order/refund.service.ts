import type { DistributedLockPort } from '@lingshu/redis';
import {
  AppError,
  IdFactory,
  SYSTEM_PAYMENT_ACTOR_ID,
  SUBSCRIPTION_BIZ_DOMAIN,
  type Logger,
  type OrderId,
  type PaymentTransactionId,
  type RefundOrderId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { ChannelRefundResult } from '../infra/payment/payment-channel.port.js';
import type { PaymentChannelRegistry } from '../infra/payment/payment-channel.registry.js';
import {
  MOCK_WECHAT_SIGNATURE_HEADER,
  MOCK_WECHAT_VALID_SIGNATURE,
} from '../infra/payment/wechat-pay.adapter.js';
import {
  assertRefundCreateIdempotencyMatch,
  resolveOrderPaymentStatusAfterRefund,
  shouldAutoResolveFulfillmentOnFullRefund,
  validateChannelAmount,
} from './domain/order.rules.js';
import type { OrderEntity, RefundOrderEntity } from './domain/order.types.js';
import type { OrderFulfillmentRegistry } from './order-fulfillment.registry.js';
import type { OrderStorePort } from './order.store.js';

export interface CreateRefundInput {
  readonly orderId: OrderId;
  readonly paymentTransactionId?: PaymentTransactionId;
  readonly amountMicros: number;
  readonly reason: string;
  readonly idempotencyKey: string;
  readonly refundPlanId?: string;
  readonly dispatchState?: 'READY' | 'SENT';
}

export interface RefundServiceDeps {
  readonly orderStore: OrderStorePort;
  readonly channelRegistry: PaymentChannelRegistry;
  readonly fulfillmentRegistry: OrderFulfillmentRegistry;
  readonly lock: DistributedLockPort;
  readonly logger: Logger;
  /** 查退返回渠道 404 NOT_FOUND 时允许收敛为 FAILED 的最短保护窗口（毫秒），默认 60_000 */
  readonly refundNotFoundGraceMs?: number;
}

export type RefundService = ReturnType<typeof createRefundService>;

interface SettleRefundParams {
  readonly tenantId: TenantId;
  readonly orderId: OrderId;
  readonly refundId: RefundOrderId;
  readonly result: ChannelRefundResult;
  readonly traceId: TraceId;
  readonly actorUserId: UserId;
  /** 公开回调传入，校验退款单归属渠道族与回调入口一致，防跨渠道伪造 */
  readonly expectedChannelFamily?: string;
}

/**
 * 退款编排服务（外层带锁入口 + 内层无锁核心分离，防同步退款终态自死锁）：
 * 支持常规部分/全额退款与 DUPLICATE_PAID 重复支付独立退款、SAVEPOINT 隔离 onOrderRefunded 异常。
 */
export function createRefundService(deps: RefundServiceDeps) {
  /** 内层无锁核心：调用方必须已持有 order:${orderId} 分布式锁 */
  async function settleRefundResultLocked(
    params: SettleRefundParams,
  ): Promise<{ refund: RefundOrderEntity; order: OrderEntity }> {
    let refundAfterCommit: (() => Promise<void>) | undefined;

    const settled = await deps.orderStore.runInTenantTx(params.tenantId, async (tx) => {
      const order = await deps.orderStore.findOrderForUpdate(tx, params.tenantId, params.orderId);
      if (!order) {
        throw AppError.of({ code: 'ORDER_NOT_FOUND', httpStatus: 404, message: '订单不存在' });
      }
      const refund = await deps.orderStore.findRefundById(tx, params.tenantId, params.refundId);
      if (!refund || refund.orderId !== order.id) {
        throw AppError.notFound('退款单不存在');
      }

      // 幂等短路：已终态或渠道仍为 PENDING/NOT_FOUND 直接返回
      if (refund.status !== 'PENDING' || params.result.status === 'PENDING' || params.result.status === 'NOT_FOUND') {
        return { refund, order };
      }

      // 跨渠道回调隔离：校验退款单渠道归属与回调入口渠道族一致
      if (params.expectedChannelFamily) {
        const refundChannel = deps.channelRegistry.getByCode(refund.channelCode);
        if (refundChannel.channelFamily !== params.expectedChannelFamily) {
          throw AppError.of({
            code: 'PAYMENT_SIGNATURE_INVALID',
            httpStatus: 400,
            message: '退款回调渠道与退款单归属渠道不匹配',
          });
        }
      }

      // 锁内二次防线（D1）：若渠道 404 收敛到达时该单已获得 providerRefundId，绝不覆写为 FAILED
      if (params.result.failReason === 'CHANNEL_REFUND_NOT_FOUND' && refund.providerRefundId !== null) {
        return { refund, order };
      }

      // P1-4：退款成功时强校验渠道实退金额与本地退款单金额一致，防篡改与账务漂移
      if (
        params.result.status === 'SUCCEEDED' &&
        params.result.refundAmountMicros !== refund.amountMicros
      ) {
        deps.logger.error(
          {
            traceId: params.traceId,
            tenantId: params.tenantId,
            orderId: order.id,
            refundId: refund.id,
            expectedMicros: refund.amountMicros,
            actualMicros: params.result.refundAmountMicros,
          },
          '退款回调实退金额与退款单金额不匹配，已拒绝入账',
        );
        throw AppError.of({
          code: 'PAYMENT_AMOUNT_MISMATCH',
          httpStatus: 400,
          message: '退款回调实退金额校验失败',
        });
      }

      const updatedRefund = (await deps.orderStore.updateRefund(tx, params.tenantId, refund.id, {
        status: params.result.status,
        providerRefundId: params.result.providerRefundId || refund.providerRefundId,
        refundedAt: params.result.status === 'SUCCEEDED' ? (params.result.refundedAt ?? new Date()) : null,
        failReason: params.result.failReason ?? null,
      }))!;

      // 双付独立退款或退款失败/关闭：严禁改变原正常订单的有效 PAID 状态与 refundedAmountMicros
      if (updatedRefund.status !== 'SUCCEEDED' || refund.isDuplicatePaymentRefund) {
        // 952 P1-4 + 899 B-01：常规退款明确失败或关闭（FAILED/CLOSED）时均触发业务域 onOrderRefundFailed 钩子，SAVEPOINT 隔离异常
        if ((updatedRefund.status === 'FAILED' || updatedRefund.status === 'CLOSED') && !refund.isDuplicatePaymentRefund) {
          const handler = deps.fulfillmentRegistry.getOptional(order.bizDomain, order.bizType);
          if (handler?.onOrderRefundFailed) {
            try {
              const hookRes = await deps.orderStore.runInSavepoint(tx, async (spTx) =>
                handler.onOrderRefundFailed!({
                  tx: spTx,
                  order,
                  refund: updatedRefund,
                  traceId: params.traceId,
                }),
              );
              if (hookRes && typeof hookRes === 'object' && typeof hookRes.afterCommit === 'function') {
                refundAfterCommit = hookRes.afterCommit;
              }
            } catch (err) {
              const errMsg = err instanceof Error ? err.message : '退款失败恢复钩子异常';
              deps.logger.error(
                { err, traceId: params.traceId, orderId: order.id, refundId: refund.id },
                'onOrderRefundFailed 执行失败，已在 SAVEPOINT 内隔离',
              );
              await deps.orderStore.appendAudit(tx, {
                tenantId: params.tenantId,
                actorUserId: params.actorUserId,
                action: 'order.refund.fail_hook_error',
                targetType: 'refund_order',
                targetId: refund.id,
                traceId: params.traceId,
                afterSnapshot: { severity: 'HIGH', error: errMsg },
              });
            }
          }
        }
        await deps.orderStore.appendAudit(tx, {
          tenantId: params.tenantId,
          actorUserId: params.actorUserId,
          action: refund.isDuplicatePaymentRefund ? 'order.refund.duplicate_settled' : 'order.refund.failed',
          targetType: 'refund_order',
          targetId: refund.id,
          traceId: params.traceId,
          afterSnapshot: {
            status: updatedRefund.status,
            isDuplicatePaymentRefund: refund.isDuplicatePaymentRefund,
            failReason: updatedRefund.failReason,
          },
        });
        return { refund: updatedRefund, order };
      }

      // 常规退款成功：重算累计退款额与 paymentStatus，必要时自动收敛 CONFLICT/FAILED -> MANUAL_RESOLVED
      const totalRefundedMicros = await deps.orderStore.sumSucceededRegularRefunds(tx, params.tenantId, order.id);
      const nextPaymentStatus = resolveOrderPaymentStatusAfterRefund(
        order.payableAmountMicros,
        totalRefundedMicros,
      );
      const autoResolve = shouldAutoResolveFulfillmentOnFullRefund(
        order.fulfillmentStatus,
        nextPaymentStatus,
      );

      const updatedOrder = (await deps.orderStore.updateOrder(tx, params.tenantId, order.id, {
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
      }))!;

      // 可选业务退款钩子：SAVEPOINT 异常隔离，绝不回滚已退款终态
      const handler = deps.fulfillmentRegistry.getOptional(order.bizDomain, order.bizType);
      if (handler?.onOrderRefunded) {
        try {
          const hookRes = await deps.orderStore.runInSavepoint(tx, async (spTx) =>
            handler.onOrderRefunded!({
              tx: spTx,
              order: updatedOrder,
              refund: updatedRefund,
              traceId: params.traceId,
            }),
          );
          if (hookRes && typeof hookRes === 'object' && typeof hookRes.afterCommit === 'function') {
            refundAfterCommit = hookRes.afterCommit;
          }
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : '退款业务钩子异常';
          deps.logger.error(
            { err, traceId: params.traceId, orderId: order.id, refundId: refund.id },
            'onOrderRefunded 执行失败，已在 SAVEPOINT 内隔离并保全退款终态',
          );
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
        afterSnapshot: {
          orderId: order.id,
          totalRefundedMicros,
          paymentStatus: nextPaymentStatus,
          autoResolved: autoResolve,
        },
      });
      return { refund: updatedRefund, order: updatedOrder };
    });

    // PG 事务已提交：容错执行业务退款后置副作用（如刷新 995 Redis 缓存与强踢会话）
    if (refundAfterCommit) {
      try {
        await refundAfterCommit();
      } catch (err) {
        deps.logger.warn(
          { err, traceId: params.traceId, orderId: params.orderId, refundId: params.refundId },
          'onOrderRefunded afterCommit 副作用执行失败（退款终态已落库，不影响主流程）',
        );
      }
    }

    return settled;
  }

  /** 外层带锁入口：供退款异步回调与管理端 sync-status 使用 */
  async function settleRefundResult(
    params: SettleRefundParams,
  ): Promise<{ refund: RefundOrderEntity; order: OrderEntity }> {
    return deps.lock.withLock(
      {
        autoRenew: true,
        target: { scope: 'tenant', tenantId: params.tenantId, resource: `order:${params.orderId}` },
        ttlMs: 30_000,
        waitTimeoutMs: 10_000,
        traceId: params.traceId,
      },
      async (lease) => {
        await lease.checkpoint('remote');
        return  settleRefundResultLocked(params);
      },
    );
  }

  async function createRefund(
    adminCtx: TenantContext,
    input: CreateRefundInput,
    businessQuoteId?: string,
  ): Promise<{ refund: RefundOrderEntity; order: OrderEntity }> {
    const tenantId = await deps.orderStore.lookupOrderTenantById(input.orderId);
    if (!tenantId) {
      throw AppError.of({ code: 'ORDER_NOT_FOUND', httpStatus: 404, message: '订单不存在' });
    }

    return deps.lock.withLock(
      {
        autoRenew: true,
        target: { scope: 'tenant', tenantId, resource: `order:${input.orderId}` },
        ttlMs: 30_000,
        waitTimeoutMs: 10_000,
        traceId: adminCtx.traceId,
      },
      async (lease) => {
        // 1. 短事务内完成幂等、渠道规则、可退余额校验与 PENDING 退款单落库
        await lease.checkpoint('remote');
        const prepared = await deps.orderStore.runInTenantTx(tenantId, async (tx) => {
          const order = await deps.orderStore.findOrderForUpdate(tx, tenantId, input.orderId);
          if (!order) {
            throw AppError.of({ code: 'ORDER_NOT_FOUND', httpStatus: 404, message: '订单不存在' });
          }

          const existing = await deps.orderStore.findRefundByIdempotencyKey(
            tx,
            tenantId,
            input.idempotencyKey,
          );
          if (existing) {
            assertRefundCreateIdempotencyMatch(existing, {
              orderId: order.id,
              paymentTransactionId: input.paymentTransactionId ?? existing.paymentTransactionId,
              amountMicros: input.amountMicros,
            });
            if (existing.status === 'PENDING' && existing.dispatchState === 'READY') {
              const targetTx = await deps.orderStore.findTransactionById(tx, tenantId, existing.paymentTransactionId);
              if (!targetTx) throw AppError.notFound('退款交易不存在');
              return { idempotentHit: false as const, order, refund: existing, targetTx };
            }
            return { idempotentHit: true as const, order, refund: existing };
          }

          const targetTxId = input.paymentTransactionId ?? order.paidTxId;
          if (!targetTxId) {
            throw AppError.of({
              code: 'REFUND_NOT_ALLOWED',
              httpStatus: 400,
              message: '订单尚无已支付交易，无法发起退款',
            });
          }
          const targetTx = await deps.orderStore.findTransactionById(tx, tenantId, targetTxId);
          if (!targetTx || targetTx.orderId !== order.id) {
            throw AppError.notFound('目标支付交易不存在');
          }

          const channel = deps.channelRegistry.getByCode(targetTx.channelCode);
          if (!channel.supportsRefund) {
            throw AppError.of({
              code: 'REFUND_NOT_ALLOWED',
              httpStatus: 400,
              message: `渠道 ${targetTx.channelCode} 不支持发起原路退款`,
            });
          }
          validateChannelAmount(input.amountMicros, channel.minUnitMicros);

          const refundId = IdFactory.refundOrder();
          const isDuplicatePaymentRefund = targetTx.status === 'DUPLICATE_PAID';
          if (isDuplicatePaymentRefund) {
            const used = await deps.orderStore.sumActiveRefundsByTx(tx, tenantId, targetTx.id);
            if (input.amountMicros > targetTx.amountMicros - used) {
              throw AppError.of({
                code: 'REFUND_AMOUNT_EXCEEDED',
                httpStatus: 400,
                message: '退款金额超过该重复支付交易的可退余额',
              });
            }
          } else {
            // P1-2：常规退款必须指向有效主支付成功交易，严禁对历史 CLOSED / FAILED 尝试发起退款
            if (targetTx.status !== 'SUCCEEDED' || targetTx.id !== order.paidTxId) {
              throw AppError.of({
                code: 'REFUND_NOT_ALLOWED',
                httpStatus: 400,
                message: '目标交易并非有效主支付交易或重复支付交易，不允许发起退款',
              });
            }
            if (order.paymentStatus !== 'PAID' && order.paymentStatus !== 'PARTIAL_REFUNDED') {
              throw AppError.of({
                code: 'REFUND_NOT_ALLOWED',
                httpStatus: 400,
                message: '当前订单支付状态不允许发起常规退款',
              });
            }
            const used = await deps.orderStore.sumActiveRegularRefundsByOrder(tx, tenantId, order.id);
            if (businessQuoteId && used > order.refundedAmountMicros) {
              throw AppError.conflict('已有在途退款，请先查原单');
            }
            if (input.amountMicros > Math.min(order.payableAmountMicros, targetTx.amountMicros) - used) {
              throw AppError.of({
                code: 'REFUND_AMOUNT_EXCEEDED',
                httpStatus: 400,
                message: '累计退款金额超过订单实付可退余额',
              });
            }

            // P1-1：常规退款创建前调用业务域可选校验钩子（防绕过商业策略门禁）
            const handler = deps.fulfillmentRegistry.getOptional(order.bizDomain, order.bizType);
            if (order.bizDomain === SUBSCRIPTION_BIZ_DOMAIN && !handler?.beforeRefundCreate) {
              throw AppError.conflict('订阅退款校验服务不可用');
            }
            if (handler?.beforeRefundCreate) {
              await handler.beforeRefundCreate({
                refundId,
                businessQuoteId,
                refundPlanId: input.refundPlanId,
                operatorUserId: adminCtx.userId,
                reason: input.reason,
                tx,
                order,
                amountMicros: input.amountMicros,
                idempotencyKey: input.idempotencyKey,
                traceId: adminCtx.traceId,
              });
            }
          }

          await lease.checkpoint('remote');
          const created = await deps.orderStore.insertRefund(tx, {
            id: refundId,
            tenantId,
            orderId: order.id,
            paymentTransactionId: targetTx.id,
            isDuplicatePaymentRefund,
            idempotencyKey: input.idempotencyKey,
            channelCode: targetTx.channelCode,
            outRefundNo: refundId,
            amountMicros: input.amountMicros,
            refundPlanId: input.refundPlanId ?? null,
            dispatchState: 'READY',
            reason: input.reason,
            operatorUserId: adminCtx.userId,
          });
          await deps.orderStore.appendAudit(tx, {
            tenantId,
            actorUserId: adminCtx.userId,
            action: 'order.refund.created',
            targetType: 'refund_order',
            targetId: created.id,
            traceId: adminCtx.traceId,
            clientIp: adminCtx.clientIp ?? null,
            afterSnapshot: {
              orderId: order.id,
              paymentTransactionId: targetTx.id,
              amountMicros: created.amountMicros,
              isDuplicatePaymentRefund,
              reason: created.reason,
            },
          });
          return {
            idempotentHit: false as const,
            order,
            refund: created,
            targetTx,
          };
        });

        if (prepared.idempotentHit) {
          return { refund: prepared.refund, order: prepared.order };
        }

        // 2. 铁律：在 PG 事务外调用外部渠道发起退款
        const channel = deps.channelRegistry.getByCode(prepared.targetTx.channelCode);
        // 派发后仅以渠道明确终态释放占额。网络异常、解析失败和本地校验异常均保留原单待查。
        await lease.checkpoint('remote');
        // 与创建路径共用订单行锁。重新读取后仅 READY 可认领，已派发的原单只能查证。
        const claim = await deps.orderStore.runInTenantTx(tenantId, async tx => {
          await deps.orderStore.findOrderForUpdate(tx, tenantId, prepared.order.id);
          const current = await deps.orderStore.findRefundById(tx, tenantId, prepared.refund.id);
          if (current?.status !== 'PENDING' || current.dispatchState !== 'READY') {
            throw AppError.conflict('退款已认领');
          }
          const sent = await deps.orderStore.updateRefund(tx, tenantId, current.id, { dispatchState: 'SENT' });
          if (!sent) throw AppError.conflict('退款认领失败');
          await lease.checkpoint('remote');
          return sent;
        });
        try {
          await lease.checkpoint('remote');
        } catch (error) {
          // 提交期间失权且渠道调用尚未开始，只退回本次认领；一旦进入渠道调用绝不回退。
          await deps.orderStore.runInTenantTx(tenantId, async tx => {
            await deps.orderStore.findOrderForUpdate(tx, tenantId, prepared.order.id);
            const row = await deps.orderStore.findRefundById(tx, tenantId, claim.id);
            if (row?.status === 'PENDING' && row.dispatchState === 'SENT' &&
                row.updatedAt.getTime() === claim.updatedAt.getTime()) {
              await deps.orderStore.updateRefund(tx, tenantId, claim.id, { dispatchState: 'READY' });
            }
          });
          throw error;
        }
        const channelRes = await channel.createRefund({
          outTradeNo: prepared.targetTx.outTradeNo,
          outRefundNo: prepared.refund.outRefundNo,
          totalAmountMicros: prepared.targetTx.amountMicros,
          refundAmountMicros: prepared.refund.amountMicros,
          reason: prepared.refund.reason,
        });
        // P1-4：若渠道同步返回终态，在已持锁下直接调用无锁内层收敛，杜绝自死锁
        if (channelRes.status !== 'PENDING') {
          await lease.checkpoint('remote');
          return settleRefundResultLocked({
            tenantId,
            orderId: prepared.order.id,
            refundId: prepared.refund.id,
            result: channelRes,
            traceId: adminCtx.traceId,
            actorUserId: adminCtx.userId,
          });
        }
        await lease.checkpoint('remote');
        const updated = (await deps.orderStore.runInTenantTx(tenantId, (tx) =>
          deps.orderStore.updateRefund(tx, tenantId, prepared.refund.id, {
            providerRefundId: channelRes.providerRefundId || null,
          }),
        ))!;
        return { refund: updated, order: prepared.order };
      },
    );
  }

  async function handleRefundCallback(
    channelParam: string,
    rawBody: string,
    headers: Record<string, string | string[] | undefined>,
    traceId: TraceId,
  ): Promise<{ refund: RefundOrderEntity; order: OrderEntity }> {
    const adapter = deps.channelRegistry.resolveForCallback(channelParam);
    const result = await adapter.verifyAndParseRefundCallback({ rawBody, headers });
    const route = await deps.orderStore.lookupRefundRouteByOutRefundNo(result.outRefundNo);
    if (!route) {
      throw AppError.notFound('未找到匹配的退款单记录');
    }
    return settleRefundResult({
      tenantId: route.tenantId,
      orderId: route.orderId,
      refundId: route.refundId,
      result,
      traceId,
      actorUserId: SYSTEM_PAYMENT_ACTOR_ID,
      expectedChannelFamily: adapter.channelFamily,
    });
  }

  async function handleMockRefundCallback(
    channelParam: string,
    rawBody: string,
    traceId: TraceId,
  ): Promise<{ refund: RefundOrderEntity; order: OrderEntity }> {
    const adapter = deps.channelRegistry.resolveForCallback(channelParam);
    if (adapter.mode !== 'mock') {
      throw AppError.of({
        code: 'PAYMENT_CHANNEL_UNAVAILABLE',
        httpStatus: 404,
        message: '目标渠道未运行在 mock 模式',
      });
    }
    return handleRefundCallback(
      channelParam,
      rawBody,
      { [MOCK_WECHAT_SIGNATURE_HEADER]: MOCK_WECHAT_VALID_SIGNATURE },
      traceId,
    );
  }

  async function syncRefundStatus(
    adminCtx: TenantContext,
    orderId: OrderId,
    refundId: RefundOrderId,
  ): Promise<{ refund: RefundOrderEntity; order: OrderEntity; synced: boolean }> {
    const tenantId = await deps.orderStore.lookupOrderTenantById(orderId);
    if (!tenantId) {
      throw AppError.of({ code: 'ORDER_NOT_FOUND', httpStatus: 404, message: '订单不存在' });
    }
    const snapshot = await deps.orderStore.runInTenantTx(tenantId, async (tx) => {
      const order = await deps.orderStore.findOrderById(tx, tenantId, orderId);
      const refund = await deps.orderStore.findRefundById(tx, tenantId, refundId);
      if (!order) {
        throw AppError.of({ code: 'ORDER_NOT_FOUND', httpStatus: 404, message: '订单不存在' });
      }
      if (!refund || refund.orderId !== order.id) {
        throw AppError.notFound('退款单不存在');
      }
      return { order, refund };
    });

    if (snapshot.refund.status !== 'PENDING' || snapshot.refund.dispatchState === 'READY') {
      return { refund: snapshot.refund, order: snapshot.order, synced: false };
    }

    // 铁律：外部渠道查退 HTTP I/O 严格在 PG 事务外执行
    const channel = deps.channelRegistry.getByCode(snapshot.refund.channelCode);
    const queryRes = await channel.queryRefund({ outRefundNo: snapshot.refund.outRefundNo });
    if (queryRes.status === 'PENDING') {
      return { refund: snapshot.refund, order: snapshot.order, synced: false };
    }
    // D1 保护窗口：仅当尚未记录 providerRefundId 且超过保护期（默认 60s）的渠道 404 无单才收敛为 FAILED
    let effectiveResult = queryRes;
    if (queryRes.status === 'NOT_FOUND') {
      const graceMs = deps.refundNotFoundGraceMs ?? 60_000;
      const ageMs = Date.now() - snapshot.refund.updatedAt.getTime();
      if (snapshot.refund.providerRefundId !== null || ageMs < graceMs) {
        return { refund: snapshot.refund, order: snapshot.order, synced: false };
      }
      effectiveResult = {
        ...queryRes,
        status: 'FAILED',
        failReason: 'CHANNEL_REFUND_NOT_FOUND',
      };
    }

    const settled = await settleRefundResult({
      tenantId,
      orderId,
      refundId,
      result: effectiveResult,
      traceId: adminCtx.traceId,
      actorUserId: adminCtx.userId,
    });
    return { refund: settled.refund, order: settled.order, synced: settled.refund.status !== 'PENDING' };
  }

  return {
    createRefund,
    handleRefundCallback,
    handleMockRefundCallback,
    syncRefundStatus,
  };
}
