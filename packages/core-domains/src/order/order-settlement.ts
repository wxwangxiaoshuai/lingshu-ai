import type { DistributedLockPort } from '@lingshu/redis';
import {
  AppError,
  type Logger,
  type OrderFulfillmentStatus,
  type OrderId,
  type PaymentTransactionId,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { ChannelPaymentResult } from '../infra/payment/payment-channel.port.js';
import { OrderSnapshotConflictError } from './domain/order.errors.js';
import type { OrderEntity } from './domain/order.types.js';
import type { OrderFulfillmentRegistry } from './order-fulfillment.registry.js';
import type { OrderStorePort } from './order.store.js';

export interface SettlePaidParams {
  readonly tenantId: TenantId;
  readonly orderId: OrderId;
  readonly txId: PaymentTransactionId;
  readonly result: ChannelPaymentResult;
  readonly traceId: TraceId;
  readonly actorUserId: UserId;
  /** 公开回调传入，校验交易渠道归属与回调入口一致 */
  readonly verifyChannelCode?: (channelCode: import('@lingshu/shared').PaymentChannelCode) => boolean;
}

export interface OrderSettlementDeps {
  readonly orderStore: OrderStorePort;
  readonly fulfillmentRegistry: OrderFulfillmentRegistry;
  readonly lock: DistributedLockPort;
  readonly logger: Logger;
}

/**
 * 支付成功统一结算核心（外层加锁入口 + 内层无锁核心分离，杜绝非可重入分布式锁自死锁）：
 * 涵盖幂等短路、金额强校验、极端双付隔离（DUPLICATE_PAID）、超时/已关单冲突保护（CONFLICT）、
 * Drizzle SAVEPOINT 履约异常隔离与事务提交后 afterCommit 非阻塞执行。
 */
export function createOrderSettlement(deps: OrderSettlementDeps) {
  async function settlePaidTransactionLocked(
    params: SettlePaidParams & { lease: import('@lingshu/redis').LeaseGuard },
  ): Promise<{ order: OrderEntity; alreadySettled: boolean }> {
    // P0-1 防线：硬断言仅支付成功状态允许入账履约，杜绝非 PAID 回调导致资损
    if (params.result.tradeState !== 'PAID') {
      throw AppError.of({
        code: 'ORDER_INVALID_STATE',
        httpStatus: 400,
        message: '非支付成功状态不允许执行订单结算',
      });
    }

    let afterCommitHook: (() => Promise<void>) | undefined;

    const outcome = await deps.orderStore.runInTenantTx(params.tenantId, async (tx) => {
      const order = await deps.orderStore.findOrderForUpdate(tx, params.tenantId, params.orderId);
      if (!order) {
        throw AppError.of({ code: 'ORDER_NOT_FOUND', httpStatus: 404, message: '订单不存在' });
      }
      await params.lease.checkpoint('remote');
      const payTx = await deps.orderStore.findTransactionById(tx, params.tenantId, params.txId);
      if (!payTx || payTx.orderId !== order.id) {
        throw AppError.notFound('支付交易记录不存在');
      }
      if (params.verifyChannelCode && !params.verifyChannelCode(payTx.channelCode)) {
        throw AppError.of({
          code: 'PAYMENT_SIGNATURE_INVALID',
          httpStatus: 400,
          message: '支付回调渠道与交易归属渠道不匹配',
        });
      }

      // 1. 幂等短路：仅对 SUCCEEDED / DUPLICATE_PAID 短路（滞后回调落到 FAILED 交易仍安全入账）
      if (payTx.status === 'SUCCEEDED' || payTx.status === 'DUPLICATE_PAID') {
        return { order, alreadySettled: true };
      }

      // 2. 金额强校验：不等直接拒绝履约并记录 error 告警
      if (params.result.paidAmountMicros !== payTx.amountMicros) {
        deps.logger.error(
          {
            traceId: params.traceId,
            tenantId: params.tenantId,
            orderId: order.id,
            txId: payTx.id,
            expectedMicros: payTx.amountMicros,
            actualMicros: params.result.paidAmountMicros,
          },
          '支付回调实付金额与交易单金额不匹配，已拒绝履约',
        );
        throw AppError.of({
          code: 'PAYMENT_AMOUNT_MISMATCH',
          httpStatus: 400,
          message: '支付回调金额校验失败',
        });
      }

      // 3. 极端双付检测：订单已由另一笔交易确认收款，绝不重复调用履约处理器
      const normalizedProviderTxId = params.result.providerTransactionId || null;
      if (order.paymentStatus !== 'UNPAID' && order.paymentStatus !== 'CLOSED') {
        await deps.orderStore.updateTransaction(tx, params.tenantId, payTx.id, {
          status: 'DUPLICATE_PAID',
          providerTransactionId: normalizedProviderTxId,
          paidAt: params.result.paidAt,
        });
        await deps.orderStore.appendAudit(tx, {
          tenantId: params.tenantId,
          actorUserId: params.actorUserId,
          action: 'order.payment.duplicate_paid',
          targetType: 'payment_transaction',
          targetId: payTx.id,
          traceId: params.traceId,
          afterSnapshot: {
            severity: 'HIGH',
            orderId: order.id,
            paidTxId: order.paidTxId,
            duplicateTxId: payTx.id,
            amountMicros: payTx.amountMicros,
          },
        });
        deps.logger.warn(
          { traceId: params.traceId, tenantId: params.tenantId, orderId: order.id, duplicateTxId: payTx.id },
          '检测到同一订单极端双付交易，已隔离标记为 DUPLICATE_PAID',
        );
        return { order, alreadySettled: false };
      }

      // 4. 先置本交易 SUCCEEDED 保全已收款事实
      await deps.orderStore.updateTransaction(tx, params.tenantId, payTx.id, {
        status: 'SUCCEEDED',
        providerTransactionId: normalizedProviderTxId,
        paidAt: params.result.paidAt,
      });

      // 5. P0-2 + 899 B-07 统一判定口径：已关单、超时后付款或交易实付金额与当前订单应付不一致（如改价前滞后支付）转入 CONFLICT
      const isAmountDrifted = payTx.amountMicros !== order.payableAmountMicros;
      const isExpiredOrClosed =
        order.paymentStatus === 'CLOSED' || params.result.paidAt.getTime() > order.expiresAt.getTime();
      if (isExpiredOrClosed || isAmountDrifted) {
        const reason = isAmountDrifted
          ? '交易实付金额与订单当前应付金额不一致（改价前滞后支付），需人工核对'
          : order.paymentStatus === 'CLOSED'
            ? '订单已关闭后收到延迟支付'
            : '订单超时后收到延迟支付';
        const conflictOrder = (await deps.orderStore.updateOrder(tx, params.tenantId, order.id, {
          paymentStatus: 'PAID',
          paidTxId: payTx.id,
          paidAt: params.result.paidAt,
          fulfillmentStatus: 'CONFLICT',
          fulfillmentError: reason,
        }))!;
        await deps.orderStore.appendAudit(tx, {
          tenantId: params.tenantId,
          actorUserId: params.actorUserId,
          action: 'order.fulfillment.conflict',
          targetType: 'order',
          targetId: order.id,
          traceId: params.traceId,
          afterSnapshot: { severity: 'HIGH', reason, txId: payTx.id },
        });
        return { order: conflictOrder, alreadySettled: false };
      }

      // 6. 正常支付：外层更新 PAID，内层 SAVEPOINT 执行业务履约，异常仅回滚业务写并保全 PAID 事实
      const paidOrder = (await deps.orderStore.updateOrder(tx, params.tenantId, order.id, {
        paymentStatus: 'PAID',
        paidTxId: payTx.id,
        paidAt: params.result.paidAt,
        fulfillmentStatus: 'PENDING',
      }))!;

      const handler = deps.fulfillmentRegistry.getRequired(order.bizDomain, order.bizType);
      try {
        const fulfillRes = await deps.orderStore.runInSavepoint(tx, async (spTx) =>
          handler.onOrderPaid({ tx: spTx, order: paidOrder, traceId: params.traceId }),
        );
        afterCommitHook = fulfillRes?.afterCommit;

        const succeeded = (await deps.orderStore.updateOrder(tx, params.tenantId, order.id, {
          fulfillmentStatus: 'SUCCEEDED',
          fulfillmentError: null,
        }))!;
        await deps.orderStore.appendAudit(tx, {
          tenantId: params.tenantId,
          actorUserId: params.actorUserId,
          action: 'order.payment.succeeded',
          targetType: 'order',
          targetId: order.id,
          traceId: params.traceId,
          afterSnapshot: { paymentStatus: 'PAID', fulfillmentStatus: 'SUCCEEDED', txId: payTx.id },
        });
        deps.logger.info(
          { traceId: params.traceId, tenantId: params.tenantId, orderId: order.id, txId: payTx.id },
          '订单支付入账并履约成功',
        );
        return { order: succeeded, alreadySettled: false };
      } catch (err) {
        const isConflict = err instanceof OrderSnapshotConflictError;
        const nextStatus: OrderFulfillmentStatus = isConflict ? 'CONFLICT' : 'FAILED';
        const errMsg = err instanceof Error ? err.message : '履约处理发生未知异常';
        const failedOrder = (await deps.orderStore.updateOrder(tx, params.tenantId, order.id, {
          fulfillmentStatus: nextStatus,
          fulfillmentError: errMsg,
        }))!;
        await deps.orderStore.appendAudit(tx, {
          tenantId: params.tenantId,
          actorUserId: params.actorUserId,
          action: isConflict ? 'order.fulfillment.conflict' : 'order.fulfillment.failed',
          targetType: 'order',
          targetId: order.id,
          traceId: params.traceId,
          afterSnapshot: { severity: 'HIGH', fulfillmentStatus: nextStatus, error: errMsg },
        });
        deps.logger.warn(
          { err, traceId: params.traceId, tenantId: params.tenantId, orderId: order.id, nextStatus },
          '订单履约异常已在 SAVEPOINT 内隔离，已保全 PAID 状态',
        );
        return { order: failedOrder, alreadySettled: false };
      }
    });

    // 7. 事务提交后执行 afterCommit 钩子（失败仅打 warn，绝不回滚已成功订单）
    if (afterCommitHook) {
      try {
        await afterCommitHook();
      } catch (err) {
        deps.logger.warn(
          { err, traceId: params.traceId, tenantId: params.tenantId, orderId: params.orderId },
          '订单履约 afterCommit 钩子执行失败',
        );
      }
    }

    return outcome;
  }

  /** 外层带锁入口：供公开回调与主动查单使用 */
  async function settlePaidTransaction(
    params: SettlePaidParams,
  ): Promise<{ order: OrderEntity; alreadySettled: boolean }> {
    return deps.lock.withLock(
      {
        target: { scope: 'tenant', tenantId: params.tenantId, resource: `order:${params.orderId}` },
        ttlMs: 30_000,
        waitTimeoutMs: 10_000,
        autoRenew: true,
        traceId: params.traceId,
      },
      async (lease) => {
        await lease.checkpoint('remote');
        return settlePaidTransactionLocked({ ...params, lease });
      },
    );
  }

  return { settlePaidTransaction, settlePaidTransactionLocked };
}
