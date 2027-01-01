import { AppError, type TenantId } from '@lingshu/shared';
import type { InMemoryDatabaseState } from '../in-memory-db.js';
import type {
  OrderEntity,
  OrderStorePort,
  OrderTxHandle,
  PaymentTransactionEntity,
  RefundOrderEntity,
} from '@lingshu/core-domains/order';

interface InMemoryScopedTx {
  readonly __inMemoryTx: true;
  readonly tenantId: TenantId | null;
}

function getScopedTenant(tx: unknown): TenantId | null {
  return (tx as InMemoryScopedTx).tenantId ?? null;
}

function visibleToTx(tx: unknown, recordTenantId: TenantId): boolean {
  const scope = getScopedTenant(tx);
  return scope === null || scope === recordTenantId;
}

/** 内存态订单存储适配器（供无 PG 单测使用，内置部分唯一索引约束与 SAVEPOINT 快照回滚） */
export function createInMemoryOrderStore(state: InMemoryDatabaseState): OrderStorePort {
  return {
    async runInTenantTx(tenantId, fn) {
      const scoped: InMemoryScopedTx = { __inMemoryTx: true, tenantId };
      return fn(scoped as never);
    },

    async runInPlatformAdminTx(fn) {
      const scoped: InMemoryScopedTx = { __inMemoryTx: true, tenantId: null };
      return fn(scoped as never);
    },

    async runInSavepoint(tx, fn) {
      const ordersSnap = new Map(state.orders);
      const txsSnap = new Map(state.paymentTransactions);
      const refundsSnap = new Map(state.refundOrders);
      const auditsLen = state.auditLogs.length;
      try {
        return await fn(tx);
      } catch (err) {
        state.orders.clear();
        for (const [k, v] of ordersSnap) state.orders.set(k, v);
        state.paymentTransactions.clear();
        for (const [k, v] of txsSnap) state.paymentTransactions.set(k, v);
        state.refundOrders.clear();
        for (const [k, v] of refundsSnap) state.refundOrders.set(k, v);
        state.auditLogs.length = auditsLen;
        throw err;
      }
    },

    async lookupTxRouteByOutTradeNo(outTradeNo) {
      for (const tx of state.paymentTransactions.values()) {
        if (tx.outTradeNo === outTradeNo) {
          return { tenantId: tx.tenantId, orderId: tx.orderId, txId: tx.id };
        }
      }
      return null;
    },

    async lookupRefundRouteByOutRefundNo(outRefundNo) {
      for (const rfd of state.refundOrders.values()) {
        if (rfd.outRefundNo === outRefundNo) {
          return { tenantId: rfd.tenantId, orderId: rfd.orderId, refundId: rfd.id };
        }
      }
      return null;
    },

    async lookupOrderTenantById(orderId) {
      return state.orders.get(orderId)?.tenantId ?? null;
    },

    async findExpiredUnpaidOrderKeys(now, batchSize) {
      return [...state.orders.values()]
        .filter((o) => o.paymentStatus === 'UNPAID' && o.expiresAt.getTime() < now.getTime())
        .sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime())
        .slice(0, batchSize)
        .map((o) => ({ tenantId: o.tenantId, orderId: o.id }));
    },

    async insertOrder(_tx, input) {
      for (const existing of state.orders.values()) {
        if (existing.tenantId === input.tenantId && existing.idempotencyKey === input.idempotencyKey) {
          throw AppError.conflict('重复的订单幂等键', 'BILLING_IDEMPOTENCY_CONFLICT');
        }
        if (
          input.exclusiveGroup &&
          existing.tenantId === input.tenantId &&
          existing.exclusiveGroup === input.exclusiveGroup &&
          existing.paymentStatus === 'UNPAID'
        ) {
          throw AppError.conflict('同互斥分组存在未支付订单', 'RESOURCE_CONFLICT');
        }
      }
      const now = new Date();
      const entity: OrderEntity = {
        ...input,
        refundedAmountMicros: 0,
        paymentStatus: 'UNPAID',
        fulfillmentStatus: 'PENDING',
        paidTxId: null,
        fulfillmentError: null,
        resolutionNote: null,
        resolvedBy: null,
        resolvedAt: null,
        paidAt: null,
        closedAt: null,
        closeReason: null,
        createdAt: now,
        updatedAt: now,
      };
      state.orders.set(entity.id, entity);
      return entity;
    },

    async findOrderById(tx, tenantId, orderId) {
      const found = state.orders.get(orderId);
      if (!found || found.tenantId !== tenantId || !visibleToTx(tx, found.tenantId)) return null;
      return found;
    },

    async findOrderByIdPlatform(_tx, orderId) {
      return state.orders.get(orderId) ?? null;
    },

    async findOrderForUpdate(tx, tenantId, orderId) {
      const found = state.orders.get(orderId);
      if (!found || found.tenantId !== tenantId || !visibleToTx(tx, found.tenantId)) return null;
      return found;
    },

    async findOrderByIdempotencyKey(tx, tenantId, key) {
      for (const o of state.orders.values()) {
        if (visibleToTx(tx, o.tenantId) && o.tenantId === tenantId && o.idempotencyKey === key) {
          return o;
        }
      }
      return null;
    },

    async findUnpaidOrdersByExclusiveGroup(tx, tenantId, exclusiveGroup) {
      return [...state.orders.values()].filter(
        (o) =>
          visibleToTx(tx, o.tenantId) &&
          o.tenantId === tenantId &&
          o.exclusiveGroup === exclusiveGroup &&
          o.paymentStatus === 'UNPAID',
      );
    },

    async updateOrder(tx, tenantId, orderId, patch) {
      const found = state.orders.get(orderId);
      if (!found || found.tenantId !== tenantId || !visibleToTx(tx, found.tenantId)) return null;
      const updated: OrderEntity = { ...found, ...patch, updatedAt: new Date() };
      state.orders.set(orderId, updated);
      return updated;
    },

    async listOrders(tx, filter) {
      let rows = [...state.orders.values()].filter((o) => visibleToTx(tx, o.tenantId));
      if (filter.tenantId) rows = rows.filter((o) => o.tenantId === filter.tenantId);
      if (filter.orderId) rows = rows.filter((o) => o.id === filter.orderId);
      if (filter.bizDomain) rows = rows.filter((o) => o.bizDomain === filter.bizDomain);
      if (filter.bizType) rows = rows.filter((o) => o.bizType === filter.bizType);
      if (filter.paymentStatus) rows = rows.filter((o) => o.paymentStatus === filter.paymentStatus);
      if (filter.fulfillmentStatus) rows = rows.filter((o) => o.fulfillmentStatus === filter.fulfillmentStatus);
      if (filter.outTradeNo) {
        const matchedOrderIds = new Set(
          [...state.paymentTransactions.values()]
            .filter((pt) => pt.outTradeNo === filter.outTradeNo)
            .map((pt) => pt.orderId),
        );
        rows = rows.filter((o) => matchedOrderIds.has(o.id));
      }
      if (filter.hasDuplicatePaid !== undefined) {
        const dupOrderIds = new Set(
          [...state.paymentTransactions.values()]
            .filter((pt) => pt.status === 'DUPLICATE_PAID')
            .map((pt) => pt.orderId),
        );
        rows = rows.filter((o) =>
          filter.hasDuplicatePaid ? dupOrderIds.has(o.id) : !dupOrderIds.has(o.id),
        );
      }
      rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      const offset = (filter.page - 1) * filter.pageSize;
      return { items: rows.slice(offset, offset + filter.pageSize), total: rows.length };
    },

    async hasPaidOrder(tx, tenantId, filter = {}) {
      const paymentStatuses = filter.paymentStatuses ?? ['PAID'];
      const fulfillmentStatuses = filter.fulfillmentStatuses ?? ['SUCCEEDED'];
      return [...state.orders.values()].some((o) => {
        if (!visibleToTx(tx, o.tenantId) || o.tenantId !== tenantId) return false;
        if (paymentStatuses.length > 0 && !paymentStatuses.includes(o.paymentStatus)) return false;
        if (fulfillmentStatuses.length > 0 && !fulfillmentStatuses.includes(o.fulfillmentStatus)) return false;
        if (filter.bizDomain && o.bizDomain !== filter.bizDomain) return false;
        if (filter.bizTypes && filter.bizTypes.length > 0 && !filter.bizTypes.includes(o.bizType)) return false;
        if (filter.bizRefId && o.bizRefId !== filter.bizRefId) return false;
        if (filter.minPayableAmountMicros !== undefined && o.payableAmountMicros < filter.minPayableAmountMicros) {
          return false;
        }
        if (filter.minOriginalAmountMicros !== undefined && o.originalAmountMicros < filter.minOriginalAmountMicros) {
          return false;
        }
        return true;
      });
    },

    async listOrdersByBizRef(tx, tenantId, bizDomain, bizRefId, filter) {
      return [...state.orders.values()]
        .filter((o) => {
          if (!visibleToTx(tx, o.tenantId) || o.tenantId !== tenantId) return false;
          if (o.bizDomain !== bizDomain || o.bizRefId !== bizRefId) return false;
          if (filter?.bizTypes && filter.bizTypes.length > 0 && !filter.bizTypes.includes(o.bizType)) return false;
          if (filter?.paymentStatuses && filter.paymentStatuses.length > 0 && !filter.paymentStatuses.includes(o.paymentStatus)) return false;
          if (filter?.fulfillmentStatuses && filter.fulfillmentStatuses.length > 0 && !filter.fulfillmentStatuses.includes(o.fulfillmentStatus)) return false;
          return true;
        })
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    },

    async insertTransaction(_tx, input) {
      for (const pt of state.paymentTransactions.values()) {
        if (pt.orderId === input.orderId && pt.status === 'PENDING') {
          throw AppError.conflict('同一订单仅允许存在 1 笔待支付尝试', 'RESOURCE_CONFLICT');
        }
        if (pt.tenantId === input.tenantId && pt.idempotencyKey === input.idempotencyKey) {
          throw AppError.conflict('重复的支付尝试幂等键', 'BILLING_IDEMPOTENCY_CONFLICT');
        }
      }
      const now = new Date();
      const entity: PaymentTransactionEntity = {
        ...input,
        providerTransactionId: null,
        status: 'PENDING',
        payParamsSnapshot: null,
        channelMeta: input.channelMeta ?? {},
        failReason: null,
        paidAt: null,
        closedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      state.paymentTransactions.set(entity.id, entity);
      return entity;
    },

    async findTransactionById(tx, tenantId, txId) {
      const found = state.paymentTransactions.get(txId);
      if (!found || found.tenantId !== tenantId || !visibleToTx(tx, found.tenantId)) return null;
      return found;
    },

    async findTransactionByIdempotencyKey(tx, tenantId, key) {
      for (const pt of state.paymentTransactions.values()) {
        if (visibleToTx(tx, pt.tenantId) && pt.tenantId === tenantId && pt.idempotencyKey === key) {
          return pt;
        }
      }
      return null;
    },

    async findPendingTransactionByOrderId(tx, tenantId, orderId) {
      for (const pt of state.paymentTransactions.values()) {
        if (visibleToTx(tx, pt.tenantId) && pt.tenantId === tenantId && pt.orderId === orderId && pt.status === 'PENDING') {
          return pt;
        }
      }
      return null;
    },

    async countTransactionsByOrderId(tx, tenantId, orderId) {
      return [...state.paymentTransactions.values()].filter(
        (pt) => visibleToTx(tx, pt.tenantId) && pt.tenantId === tenantId && pt.orderId === orderId,
      ).length;
    },

    async listTransactionsByOrderId(tx, tenantId, orderId) {
      return [...state.paymentTransactions.values()]
        .filter((pt) => visibleToTx(tx, pt.tenantId) && pt.tenantId === tenantId && pt.orderId === orderId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    },

    async listTransactionsByOrderIdPlatform(_tx, orderId) {
      return [...state.paymentTransactions.values()]
        .filter((pt) => pt.orderId === orderId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    },

    async updateTransaction(tx, tenantId, txId, patch) {
      const found = state.paymentTransactions.get(txId);
      if (!found || found.tenantId !== tenantId || !visibleToTx(tx, found.tenantId)) return null;
      const updated: PaymentTransactionEntity = { ...found, ...patch, updatedAt: new Date() };
      state.paymentTransactions.set(txId, updated);
      return updated;
    },

    async insertRefund(_tx, input) {
      for (const rfd of state.refundOrders.values()) {
        if (rfd.tenantId === input.tenantId && rfd.idempotencyKey === input.idempotencyKey) {
          throw AppError.conflict('重复的退款幂等键', 'BILLING_IDEMPOTENCY_CONFLICT');
        }
      }
      const now = new Date();
      const entity: RefundOrderEntity = {
        ...input,
        providerRefundId: null,
        status: 'PENDING',
        failReason: null,
        refundedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      state.refundOrders.set(entity.id, entity);
      return entity;
    },

    async findRefundById(tx, tenantId, refundId) {
      const found = state.refundOrders.get(refundId);
      if (!found || found.tenantId !== tenantId || !visibleToTx(tx, found.tenantId)) return null;
      return found;
    },

    async findRefundByIdempotencyKey(tx, tenantId, key) {
      for (const rfd of state.refundOrders.values()) {
        if (visibleToTx(tx, rfd.tenantId) && rfd.tenantId === tenantId && rfd.idempotencyKey === key) {
          return rfd;
        }
      }
      return null;
    },

    async listRefundsByOrderId(tx, tenantId, orderId) {
      return [...state.refundOrders.values()]
        .filter((rfd) => visibleToTx(tx, rfd.tenantId) && rfd.tenantId === tenantId && rfd.orderId === orderId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    },

    async listRefundsByOrderIdPlatform(_tx, orderId) {
      return [...state.refundOrders.values()]
        .filter((rfd) => rfd.orderId === orderId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    },

    async sumActiveRegularRefundsByOrder(tx, tenantId, orderId) {
      return [...state.refundOrders.values()]
        .filter(
          (rfd) =>
            visibleToTx(tx, rfd.tenantId) &&
            rfd.tenantId === tenantId &&
            rfd.orderId === orderId &&
            !rfd.isDuplicatePaymentRefund &&
            (rfd.status === 'PENDING' || rfd.status === 'SUCCEEDED'),
        )
        .reduce((acc, rfd) => acc + rfd.amountMicros, 0);
    },

    async sumActiveRefundsByTx(tx, tenantId, txId) {
      return [...state.refundOrders.values()]
        .filter(
          (rfd) =>
            visibleToTx(tx, rfd.tenantId) &&
            rfd.tenantId === tenantId &&
            rfd.paymentTransactionId === txId &&
            (rfd.status === 'PENDING' || rfd.status === 'SUCCEEDED'),
        )
        .reduce((acc, rfd) => acc + rfd.amountMicros, 0);
    },

    async sumSucceededRegularRefunds(tx, tenantId, orderId) {
      return [...state.refundOrders.values()]
        .filter(
          (rfd) =>
            visibleToTx(tx, rfd.tenantId) &&
            rfd.tenantId === tenantId &&
            rfd.orderId === orderId &&
            !rfd.isDuplicatePaymentRefund &&
            rfd.status === 'SUCCEEDED',
        )
        .reduce((acc, rfd) => acc + rfd.amountMicros, 0);
    },

    async updateRefund(tx, tenantId, refundId, patch) {
      const found = state.refundOrders.get(refundId);
      if (!found || found.tenantId !== tenantId || !visibleToTx(tx, found.tenantId)) return null;
      const updated: RefundOrderEntity = { ...found, ...patch, updatedAt: new Date() };
      state.refundOrders.set(refundId, updated);
      return updated;
    },

    async appendAudit(_tx, input) {
      state.auditLogs.push({ ...input, createdAt: new Date() });
    },
  };
}
