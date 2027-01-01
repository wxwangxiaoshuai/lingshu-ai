import type { TenantTx } from '@lingshu/db';
import { AppError, type TraceId } from '@lingshu/shared';
import type { OrderEntity, RefundOrderEntity } from './domain/order.types.js';

export interface OrderFulfillmentContext {
  readonly tx: TenantTx;
  readonly order: OrderEntity;
  readonly traceId: TraceId;
}

export interface OrderPaidFulfillmentResult {
  /** PG 事务提交后执行的非事务副作用钩子（如刷新 Redis 缓存、发送通知），失败仅记 warn 不回滚订单 */
  readonly afterCommit?: () => Promise<void>;
}

export interface OrderBeforeRefundCreateContext {
  readonly refundId: RefundOrderEntity['id'];
  readonly businessQuoteId: string | undefined;
  readonly refundPlanId?: string | undefined;
  readonly operatorUserId: RefundOrderEntity['operatorUserId'];
  readonly reason: string;
  readonly tx: TenantTx;
  readonly order: OrderEntity;
  readonly amountMicros: number;
  readonly idempotencyKey: string;
  readonly traceId: TraceId;
}

/** 上层业务域注册至订单中心的履约处理器契约 */
export interface OrderFulfillmentHandler {
  onOrderPaid(ctx: OrderFulfillmentContext): Promise<OrderPaidFulfillmentResult | void>;
  /** 常规退款创建前可选业务校验钩子（防绕过策略门禁；双付独立退款不触发） */
  beforeRefundCreate?(ctx: OrderBeforeRefundCreateContext): Promise<void>;
  /** 对齐 onOrderPaid 支持可选返回 { afterCommit }，在 PG 事务提交后执行 Redis 刷新与会话强踢 */
  onOrderRefunded?(
    ctx: OrderFulfillmentContext & { readonly refund: RefundOrderEntity },
  ): Promise<OrderPaidFulfillmentResult | void>;
  /** 952 P1-4：常规退款渠道明确 FAILED 时触发，用于解除服务段暂停、等时顺延与补发被跳过权益 */
  onOrderRefundFailed?(
    ctx: OrderFulfillmentContext & { readonly refund: RefundOrderEntity },
  ): Promise<OrderPaidFulfillmentResult | void>;
}

export interface OrderFulfillmentRegistry {
  register(bizDomain: string, bizType: string, handler: OrderFulfillmentHandler): void;
  has(bizDomain: string, bizType: string): boolean;
  getRequired(bizDomain: string, bizType: string): OrderFulfillmentHandler;
  getOptional(bizDomain: string, bizType: string): OrderFulfillmentHandler | undefined;
}

function makeKey(bizDomain: string, bizType: string): string {
  return `${bizDomain.trim()}:${bizType.trim()}`;
}

/**
 * 动态业务履约注册表：
 * 订单中心完全不硬编码上层业务枚举，由各业务域在启动期按 (bizDomain, bizType) 动态注册。
 */
export function createOrderFulfillmentRegistry(): OrderFulfillmentRegistry {
  const handlers = new Map<string, OrderFulfillmentHandler>();

  return {
    register(bizDomain: string, bizType: string, handler: OrderFulfillmentHandler): void {
      const key = makeKey(bizDomain, bizType);
      if (handlers.has(key)) {
        throw AppError.of({
          code: 'RESOURCE_CONFLICT',
          httpStatus: 500,
          message: `订单履约处理器 ${key} 重复注册`,
        });
      }
      handlers.set(key, handler);
    },

    has(bizDomain: string, bizType: string): boolean {
      return handlers.has(makeKey(bizDomain, bizType));
    },

    getRequired(bizDomain: string, bizType: string): OrderFulfillmentHandler {
      const key = makeKey(bizDomain, bizType);
      const handler = handlers.get(key);
      if (!handler) {
        throw AppError.of({
          code: 'ORDER_FULFILLMENT_NOT_REGISTERED',
          httpStatus: 400,
          message: `未注册的订单业务类型: ${key}`,
        });
      }
      return handler;
    },

    getOptional(bizDomain: string, bizType: string): OrderFulfillmentHandler | undefined {
      return handlers.get(makeKey(bizDomain, bizType));
    },
  };
}
