import type { HasPaidOrderFilter } from '@lingshu/db';
import type {
  OrderFulfillmentStatus,
  OrderId,
  OrderPaymentStatus,
  TenantId,
} from '@lingshu/shared';
import type { OrderEntity } from './domain/order.types.js';
import type { OrderStorePort } from './order.store.js';

/**
 * 跨模块通用只读查询 Port（供 993 KYB 付费门槛、995 首购体验资格及未来业务域消费）：
 * 严禁跨模块直查 orders / payment_transactions / refund_orders 表。
 */
export interface OrderQueryPort {
  /**
   * 查询指定租户是否存在满足条件的有效已支付订单：
   * 默认仅认定 paymentStatus = 'PAID' AND fulfillmentStatus = 'SUCCEEDED'，
   * 避免 CONFLICT / FAILED 异常单误触发下游业务门槛；调用方也可显式覆写筛选口径。
   */
  hasPaidOrder(tenantId: TenantId, filter?: HasPaidOrderFilter): Promise<boolean>;
  getOrderById(tenantId: TenantId, orderId: OrderId): Promise<OrderEntity | null>;
  listOrdersByBizRef(
    tenantId: TenantId,
    bizDomain: string,
    bizRefId: string,
    filter?: {
      readonly bizTypes?: readonly string[];
      readonly paymentStatuses?: readonly OrderPaymentStatus[];
      readonly fulfillmentStatuses?: readonly OrderFulfillmentStatus[];
    },
  ): Promise<OrderEntity[]>;
}

export function createOrderQueryPort(orderStore: OrderStorePort): OrderQueryPort {
  return {
    async hasPaidOrder(tenantId, filter) {
      return orderStore.runInTenantTx(tenantId, (tx) => orderStore.hasPaidOrder(tx, tenantId, filter));
    },

    async getOrderById(tenantId, orderId) {
      return orderStore.runInTenantTx(tenantId, (tx) => orderStore.findOrderById(tx, tenantId, orderId));
    },

    async listOrdersByBizRef(tenantId, bizDomain, bizRefId, filter) {
      return orderStore.runInTenantTx(tenantId, (tx) =>
        orderStore.listOrdersByBizRef(tx, tenantId, bizDomain, bizRefId, filter),
      );
    },
  };
}
