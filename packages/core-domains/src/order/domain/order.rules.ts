import {
  AppError,
  type OrderFulfillmentStatus,
  type OrderPaymentStatus,
} from '@lingshu/shared';
import type { OrderEntity, RefundOrderEntity } from './order.types.js';

/** 校验价格三元组（全部为非负安全整数且 payable === original - discount） */
export function validatePriceTriple(
  originalAmountMicros: number,
  discountAmountMicros: number,
  payableAmountMicros: number,
): void {
  const isNonNegSafeInt = (n: number) => Number.isSafeInteger(n) && n >= 0;
  if (
    !isNonNegSafeInt(originalAmountMicros) ||
    !isNonNegSafeInt(discountAmountMicros) ||
    !isNonNegSafeInt(payableAmountMicros)
  ) {
    throw AppError.of({
      code: 'VALIDATION_FAILED',
      httpStatus: 400,
      message: '订单金额必须为非负整数微元',
    });
  }
  if (originalAmountMicros - discountAmountMicros !== payableAmountMicros) {
    throw AppError.of({
      code: 'VALIDATION_FAILED',
      httpStatus: 400,
      message: '订单价格三元组不一致（应付金额必须等于原价减去优惠金额）',
    });
  }
}

/** 校验金额是否满足目标支付渠道最小单位要求（如微信须 > 0 且为 10,000 微元整倍） */
export function validateChannelAmount(amountMicros: number, minUnitMicros: number): void {
  if (!Number.isSafeInteger(amountMicros) || amountMicros < 0) {
    throw AppError.of({
      code: 'VALIDATION_FAILED',
      httpStatus: 400,
      message: '金额必须为非负整数微元',
    });
  }
  if (minUnitMicros === 0) {
    if (amountMicros !== 0) {
      throw AppError.of({
        code: 'VALIDATION_FAILED',
        httpStatus: 400,
        message: 'ZERO_AMOUNT 渠道仅支持 0 元订单',
      });
    }
    return;
  }
  if (amountMicros <= 0 || amountMicros % minUnitMicros !== 0) {
    throw AppError.of({
      code: 'VALIDATION_FAILED',
      httpStatus: 400,
      message: `支付/退款金额必须大于 0 且为 ${minUnitMicros} 微元的整数倍`,
    });
  }
}

/** 仅允许 PAID 且 FAILED 的订单重试履约（严禁对 PARTIAL_REFUNDED / REFUNDED 等已退款单补发权益） */
export function canRetryFulfillment(
  order: Pick<OrderEntity, 'paymentStatus' | 'fulfillmentStatus'>,
): boolean {
  return order.paymentStatus === 'PAID' && order.fulfillmentStatus === 'FAILED';
}

/** 根据常规累计已成功退款额推导订单支付状态 */
export function resolveOrderPaymentStatusAfterRefund(
  payableAmountMicros: number,
  totalRefundedMicros: number,
): OrderPaymentStatus {
  if (totalRefundedMicros <= 0) return 'PAID';
  if (totalRefundedMicros >= payableAmountMicros) return 'REFUNDED';
  return 'PARTIAL_REFUNDED';
}

/** 对 CONFLICT / FAILED 异常单全额退款成功后自动收敛履约状态为 MANUAL_RESOLVED */
export function shouldAutoResolveFulfillmentOnFullRefund(
  fulfillmentStatus: OrderFulfillmentStatus,
  nextPaymentStatus: OrderPaymentStatus,
): boolean {
  return (
    nextPaymentStatus === 'REFUNDED' &&
    (fulfillmentStatus === 'CONFLICT' || fulfillmentStatus === 'FAILED')
  );
}

/** 校验建单幂等命中时关键业务参数是否一致，防止同一幂等键被篡改复用 */
export function assertOrderCreateIdempotencyMatch(
  existing: Pick<OrderEntity, 'bizDomain' | 'bizType' | 'bizRefId' | 'payableAmountMicros' | 'exclusiveGroup'>,
  input: {
    readonly bizDomain: string;
    readonly bizType: string;
    readonly bizRefId?: string | null;
    readonly payableAmountMicros: number;
    readonly exclusiveGroup?: string | null;
  },
): void {
  const same =
    existing.bizDomain === input.bizDomain &&
    existing.bizType === input.bizType &&
    (existing.bizRefId ?? null) === (input.bizRefId ?? null) &&
    existing.payableAmountMicros === input.payableAmountMicros &&
    (existing.exclusiveGroup ?? null) === (input.exclusiveGroup ?? null);
  if (!same) {
    throw AppError.conflict('相同幂等键对应的订单核心参数不一致', 'BILLING_IDEMPOTENCY_CONFLICT');
  }
}

/** 校验发起退款幂等命中时关键参数是否一致 */
export function assertRefundCreateIdempotencyMatch(
  existing: Pick<RefundOrderEntity, 'orderId' | 'paymentTransactionId' | 'amountMicros'>,
  input: {
    readonly orderId: string;
    readonly paymentTransactionId: string;
    readonly amountMicros: number;
  },
): void {
  const same =
    existing.orderId === input.orderId &&
    existing.paymentTransactionId === input.paymentTransactionId &&
    existing.amountMicros === input.amountMicros;
  if (!same) {
    throw AppError.conflict('相同幂等键对应的退款参数不一致', 'BILLING_IDEMPOTENCY_CONFLICT');
  }
}
