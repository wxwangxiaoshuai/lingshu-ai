import type {
  OrderDetailDto,
  OrderFulfillmentStatus,
  OrderId,
  OrderPaymentStatus,
  OrderSummaryDto,
  PagedResult,
  PaymentTransactionId,
  RefundOrderDto,
  RefundOrderId,
} from '@lingshu/shared';
import { adminFetch } from '../api-client';

export interface ListAdminOrdersParams {
  readonly page: number;
  readonly pageSize: number;
  readonly tenantId?: string;
  readonly orderId?: string;
  readonly outTradeNo?: string;
  readonly bizDomain?: string;
  readonly bizType?: string;
  readonly paymentStatus?: OrderPaymentStatus;
  readonly fulfillmentStatus?: OrderFulfillmentStatus;
  readonly hasDuplicatePaid?: boolean;
  readonly createdFrom?: string;
  readonly createdTo?: string;
}

function buildQuery(params: ListAdminOrdersParams): string {
  const sp = new URLSearchParams();
  sp.set('page', String(params.page));
  sp.set('pageSize', String(params.pageSize));
  if (params.tenantId?.trim()) sp.set('tenantId', params.tenantId.trim());
  if (params.orderId?.trim()) sp.set('orderId', params.orderId.trim());
  if (params.outTradeNo?.trim()) sp.set('outTradeNo', params.outTradeNo.trim());
  if (params.bizDomain?.trim()) sp.set('bizDomain', params.bizDomain.trim());
  if (params.bizType?.trim()) sp.set('bizType', params.bizType.trim());
  if (params.paymentStatus) sp.set('paymentStatus', params.paymentStatus);
  if (params.fulfillmentStatus) sp.set('fulfillmentStatus', params.fulfillmentStatus);
  if (params.hasDuplicatePaid === true) sp.set('hasDuplicatePaid', 'true');
  if (params.hasDuplicatePaid === false) sp.set('hasDuplicatePaid', 'false');
  if (params.createdFrom) sp.set('createdFrom', params.createdFrom);
  if (params.createdTo) sp.set('createdTo', params.createdTo);
  return sp.toString();
}

export const adminOrderApi = {
  listOrders(params: ListAdminOrdersParams): Promise<PagedResult<OrderSummaryDto>> {
    return adminFetch<PagedResult<OrderSummaryDto>>(`/api/v1/admin/orders?${buildQuery(params)}`);
  },

  getOrderDetail(orderId: OrderId): Promise<OrderDetailDto> {
    return adminFetch<OrderDetailDto>(`/api/v1/admin/orders/${encodeURIComponent(orderId)}`);
  },

  retryFulfillment(orderId: OrderId, reason?: string): Promise<{ order: OrderSummaryDto }> {
    return adminFetch<{ order: OrderSummaryDto }>(
      `/api/v1/admin/orders/${encodeURIComponent(orderId)}/retry-fulfillment`,
      {
        method: 'POST',
        body: JSON.stringify(reason ? { reason } : {}),
      },
    );
  },

  resolveConflict(orderId: OrderId, resolutionNote: string): Promise<{ order: OrderSummaryDto }> {
    return adminFetch<{ order: OrderSummaryDto }>(
      `/api/v1/admin/orders/${encodeURIComponent(orderId)}/resolve-conflict`,
      {
        method: 'POST',
        body: JSON.stringify({ resolutionNote }),
      },
    );
  },

  createRefund(
    orderId: OrderId,
    body: {
      readonly paymentTransactionId?: PaymentTransactionId;
      readonly amountMicros: number;
      readonly reason: string;
      readonly idempotencyKey: string;
    },
  ): Promise<{ refund: RefundOrderDto; order: OrderSummaryDto }> {
    return adminFetch<{ refund: RefundOrderDto; order: OrderSummaryDto }>(
      `/api/v1/admin/orders/${encodeURIComponent(orderId)}/refunds`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  },

  syncRefundStatus(
    orderId: OrderId,
    refundId: RefundOrderId,
  ): Promise<{ refund: RefundOrderDto; order: OrderSummaryDto }> {
    return adminFetch<{ refund: RefundOrderDto; order: OrderSummaryDto }>(
      `/api/v1/admin/orders/${encodeURIComponent(orderId)}/refunds/${encodeURIComponent(refundId)}/sync-status`,
      { method: 'POST' },
    );
  },

  adjustOrderPrice(
    orderId: OrderId,
    body: {
      readonly payableAmountMicros: number;
      readonly reason: string;
    },
  ): Promise<{ order: OrderSummaryDto; closedPendingTxId: string | null }> {
    return adminFetch<{ order: OrderSummaryDto; closedPendingTxId: string | null }>(
      `/api/v1/admin/orders/${encodeURIComponent(orderId)}/price`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      },
    );
  },
};
