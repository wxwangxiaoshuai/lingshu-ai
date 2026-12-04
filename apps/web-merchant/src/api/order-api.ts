import type {
  InitiatePaymentResponseDto,
  OrderDetailDto,
  OrderFulfillmentStatus,
  OrderId,
  OrderPaymentStatus,
  OrderSummaryDto,
  PagedResult,
  PaymentChannelCode,
  SyncOrderStatusResponseDto,
} from '@lingshu/shared';
import { MerchantApiError, merchantFetch } from '../api-client';

export interface ListMerchantOrdersParams {
  readonly page: number;
  readonly pageSize: number;
  readonly paymentStatus?: OrderPaymentStatus;
  readonly fulfillmentStatus?: OrderFulfillmentStatus;
  readonly createdFrom?: string;
  readonly createdTo?: string;
}

/** 发起支付结果判别联合：将后端并发状态跃迁（409）收敛为强类型分支（DR-03, D-07） */
export type PayActionResult =
  | { readonly kind: 'ok'; readonly data: InitiatePaymentResponseDto }
  | { readonly kind: 'already_paid'; readonly message: string }
  | {
      readonly kind: 'state_changed';
      readonly code: 'ORDER_CLOSED' | 'ORDER_EXPIRED';
      readonly message: string;
    };

/** 主动关单结果判别联合（DR-03, D-07） */
export type CloseOrderActionResult =
  | { readonly kind: 'ok'; readonly order: OrderSummaryDto }
  | { readonly kind: 'already_paid'; readonly message: string }
  | { readonly kind: 'already_closed'; readonly message: string };

function buildQuery(params: ListMerchantOrdersParams): string {
  const sp = new URLSearchParams();
  sp.set('page', String(params.page));
  sp.set('pageSize', String(params.pageSize));
  if (params.paymentStatus) sp.set('paymentStatus', params.paymentStatus);
  if (params.fulfillmentStatus) sp.set('fulfillmentStatus', params.fulfillmentStatus);
  if (params.createdFrom) sp.set('createdFrom', params.createdFrom);
  if (params.createdTo) sp.set('createdTo', params.createdTo);
  return sp.toString();
}

export const merchantOrderApi = {
  listOrders(params: ListMerchantOrdersParams): Promise<PagedResult<OrderSummaryDto>> {
    return merchantFetch<PagedResult<OrderSummaryDto>>(`/api/v1/merchant/orders?${buildQuery(params)}`);
  },

  getOrderDetail(orderId: OrderId): Promise<OrderDetailDto> {
    return merchantFetch<OrderDetailDto>(`/api/v1/merchant/orders/${encodeURIComponent(orderId)}`);
  },

  async initiatePayment(
    orderId: OrderId,
    body: {
      readonly channelCode: PaymentChannelCode;
      readonly idempotencyKey: string;
      readonly channelParams?: Record<string, unknown>;
    },
  ): Promise<PayActionResult> {
    try {
      const data = await merchantFetch<InitiatePaymentResponseDto>(
        `/api/v1/merchant/orders/${encodeURIComponent(orderId)}/pay`,
        { method: 'POST', body: JSON.stringify(body) },
      );
      return { kind: 'ok', data };
    } catch (err) {
      if (err instanceof MerchantApiError && err.code === 'ORDER_ALREADY_PAID') {
        return { kind: 'already_paid', message: err.message };
      }
      if (
        err instanceof MerchantApiError &&
        (err.code === 'ORDER_CLOSED' || err.code === 'ORDER_EXPIRED')
      ) {
        return { kind: 'state_changed', code: err.code, message: err.message };
      }
      throw err;
    }
  },

  syncOrderStatus(orderId: OrderId): Promise<SyncOrderStatusResponseDto> {
    return merchantFetch<SyncOrderStatusResponseDto>(
      `/api/v1/merchant/orders/${encodeURIComponent(orderId)}/sync-status`,
      { method: 'POST' },
    );
  },

  async closeOrder(orderId: OrderId, reason?: string): Promise<CloseOrderActionResult> {
    try {
      const res = await merchantFetch<{ order: OrderSummaryDto }>(
        `/api/v1/merchant/orders/${encodeURIComponent(orderId)}/close`,
        {
          method: 'POST',
          body: JSON.stringify(reason ? { reason } : {}),
        },
      );
      return { kind: 'ok', order: res.order };
    } catch (err) {
      if (err instanceof MerchantApiError && err.code === 'ORDER_ALREADY_PAID') {
        return { kind: 'already_paid', message: err.message };
      }
      if (err instanceof MerchantApiError && err.code === 'ORDER_CLOSED') {
        return { kind: 'already_closed', message: err.message };
      }
      throw err;
    }
  },
};
