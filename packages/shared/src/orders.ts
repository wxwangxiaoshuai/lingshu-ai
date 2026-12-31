import type {
  OrderFulfillmentStatus,
  OrderPaymentStatus,
  PaymentChannelCode,
  PaymentTxStatus,
  RefundOrderStatus,
} from './enums.js';
import type { OrderId, PaymentTransactionId, RefundOrderId, TenantId, UserId } from './ids.js';

import { MICROS_PER_FEN, MICROS_PER_YUAN } from './money.js';
export { MICROS_PER_FEN, MICROS_PER_YUAN };

/** 与 @lingshu/ui TagTone 对齐的状态徽章语义色相 */
export type OrderStatusTone =
  | 'blue'
  | 'wathet'
  | 'turquoise'
  | 'green'
  | 'yellow'
  | 'orange'
  | 'red'
  | 'gray';

/** 状态显示元数据（中文标签 + 语义色相） */
export interface OrderStatusMeta {
  readonly label: string;
  readonly tone: OrderStatusTone;
}

/** 订单明细行快照 DTO（与 orders.items_snapshot 对齐） */
export interface OrderItemSnapshotDto {
  readonly skuCode: string;
  readonly name: string;
  readonly quantity: number;
  readonly unitPriceMicros: number;
  readonly subtotalMicros: number;
  readonly meta?: Record<string, unknown>;
}

/** 订单摘要 DTO（HTTP JSON 序列化视图，时间字段为 ISO 8601 字符串） */
export interface OrderSummaryDto {
  readonly id: OrderId;
  readonly tenantId: TenantId;
  readonly idempotencyKey: string;
  readonly bizDomain: string;
  readonly bizType: string;
  readonly bizRefId: string | null;
  readonly exclusiveGroup: string | null;
  readonly subject: string;
  readonly currency: string;
  readonly originalAmountMicros: number;
  readonly discountAmountMicros: number;
  readonly payableAmountMicros: number;
  readonly refundedAmountMicros: number;
  readonly paymentStatus: OrderPaymentStatus;
  readonly fulfillmentStatus: OrderFulfillmentStatus;
  readonly paidTxId: PaymentTransactionId | null;
  readonly itemsSnapshot: readonly OrderItemSnapshotDto[];
  readonly bizPayload: Record<string, unknown>;
  readonly bizSnapshot: Record<string, unknown> | null;
  readonly fulfillmentError: string | null;
  readonly resolutionNote: string | null;
  readonly resolvedBy: UserId | null;
  readonly resolvedAt: string | null;
  readonly expiresAt: string;
  readonly paidAt: string | null;
  readonly closedAt: string | null;
  readonly closeReason: string | null;
  readonly createdBy: UserId;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** 管理端列表单条 SQL EXISTS 派生的极端双付预警标记 */
  readonly hasDuplicatePaid?: boolean;
}

/** 1:N 支付尝试与交易流水 DTO */
export interface PaymentTransactionDto {
  readonly id: PaymentTransactionId;
  readonly tenantId: TenantId;
  readonly orderId: OrderId;
  readonly idempotencyKey: string;
  readonly channelCode: PaymentChannelCode;
  readonly outTradeNo: string;
  readonly providerTransactionId: string | null;
  readonly amountMicros: number;
  readonly status: PaymentTxStatus;
  readonly payParamsSnapshot: Record<string, unknown> | null;
  readonly channelMeta: Record<string, unknown>;
  readonly failReason: string | null;
  readonly paidAt: string | null;
  readonly closedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** 1:N 逆向退款单 DTO */
export interface RefundOrderDto {
  readonly id: RefundOrderId;
  readonly tenantId: TenantId;
  readonly orderId: OrderId;
  readonly paymentTransactionId: PaymentTransactionId;
  readonly isDuplicatePaymentRefund: boolean;
  readonly idempotencyKey: string;
  readonly channelCode: PaymentChannelCode;
  readonly outRefundNo: string;
  readonly providerRefundId: string | null;
  readonly amountMicros: number;
  readonly status: RefundOrderStatus;
  readonly reason: string;
  readonly failReason: string | null;
  readonly refundPlanId?: string | null;
  readonly dispatchState?: 'READY' | 'SENT';
  readonly operatorUserId: UserId;
  readonly refundedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** 订单详情聚合 DTO（订单主信息 + 1:N 支付流水 + 1:N 退款记录） */
export interface OrderDetailDto {
  readonly order: OrderSummaryDto;
  readonly transactions: readonly PaymentTransactionDto[];
  readonly refunds: readonly RefundOrderDto[];
}

/** 发起支付响应 DTO */
export interface InitiatePaymentResponseDto {
  readonly order: OrderSummaryDto;
  readonly transaction: PaymentTransactionDto;
  readonly payParams: Record<string, unknown>;
}

/** 主动同步订单支付状态响应 DTO */
export interface SyncOrderStatusResponseDto {
  readonly order: OrderSummaryDto;
  readonly synced: boolean;
  readonly throttled: boolean;
}

/** 订单支付状态中文与语义色相映射（与 PRD §8 严格对齐） */
export const ORDER_PAYMENT_STATUS_META: Record<OrderPaymentStatus, OrderStatusMeta> = {
  UNPAID: { label: '待支付', tone: 'orange' },
  PAID: { label: '已支付', tone: 'green' },
  CLOSED: { label: '已关闭', tone: 'gray' },
  PARTIAL_REFUNDED: { label: '部分退款', tone: 'blue' },
  REFUNDED: { label: '已全额退款', tone: 'gray' },
};

/** 订单履约状态中文与语义色相映射（与 PRD §8 严格对齐） */
export const ORDER_FULFILLMENT_STATUS_META: Record<OrderFulfillmentStatus, OrderStatusMeta> = {
  PENDING: { label: '待履约', tone: 'gray' },
  SUCCEEDED: { label: '已完成', tone: 'green' },
  FAILED: { label: '履约失败', tone: 'red' },
  CONFLICT: { label: '状态冲突', tone: 'orange' },
  MANUAL_RESOLVED: { label: '已人工处置', tone: 'turquoise' },
};

/** 结合支付状态获取履约状态展示（已支付但仍 PENDING 时提示「履约处理中」） */
export function getFulfillmentStatusMeta(
  paymentStatus: OrderPaymentStatus,
  fulfillmentStatus: OrderFulfillmentStatus,
): OrderStatusMeta {
  if (fulfillmentStatus === 'PENDING' && paymentStatus === 'PAID') {
    return { label: '履约处理中', tone: 'blue' };
  }
  return ORDER_FULFILLMENT_STATUS_META[fulfillmentStatus];
}

/** 支付尝试流水状态中文与语义色相映射 */
export const PAYMENT_TX_STATUS_META: Record<PaymentTxStatus, OrderStatusMeta> = {
  PENDING: { label: '支付中', tone: 'blue' },
  SUCCEEDED: { label: '支付成功', tone: 'green' },
  CLOSED: { label: '已关闭', tone: 'gray' },
  FAILED: { label: '支付失败', tone: 'red' },
  DUPLICATE_PAID: { label: '重复支付', tone: 'red' },
};

/** 退款单状态中文与语义色相映射 */
export const REFUND_ORDER_STATUS_META: Record<RefundOrderStatus, OrderStatusMeta> = {
  PENDING: { label: '退款处理中', tone: 'blue' },
  SUCCEEDED: { label: '退款成功', tone: 'green' },
  FAILED: { label: '退款失败', tone: 'red' },
  CLOSED: { label: '退款关闭', tone: 'gray' },
};

/** 支付渠道中文显示名映射 */
export const PAYMENT_CHANNEL_LABELS: Record<PaymentChannelCode, string> = {
  WECHAT_NATIVE: '微信扫码支付',
  WECHAT_JSAPI: '微信内支付',
  ZERO_AMOUNT: '零元抵扣',
};

/**
 * 整数微元转展示用元字符串（固定两位小数，纯整数运算无浮点误差）
 * 例：99_000_000 -> "99.00"，0 -> "0.00"，-10_000 -> "-0.01"
 */
export function formatMicrosToYuan(micros: number): string {
  const safe = Number.isSafeInteger(micros) ? micros : 0;
  const sign = safe < 0 ? '-' : '';
  const absFen = Math.trunc(Math.abs(safe) / MICROS_PER_FEN);
  const yuan = Math.trunc(absFen / 100);
  const fen = absFen % 100;
  return `${sign}${yuan}.${String(fen).padStart(2, '0')}`;
}

/** 整数微元转带人民币符号的展示字符串（如 "¥99.00"） */
export function formatMicrosCurrency(micros: number): string {
  return `¥${formatMicrosToYuan(micros)}`;
}

/**
 * 将用户输入的人民币元字符串严格解析为正整数微元（拒绝浮点运算与超两位小数）
 * 合法例："0.01" -> 10_000，"19.9" -> 19_900_000，"100" -> 100_000_000
 * 非法例：""，"-1"，"0"，"0.00"，"1.234"，"1e2" -> null
 */
export function parsePositiveYuanToMicros(raw: string): number | null {
  const micros = parseNonNegativeYuanToMicros(raw);
  return micros !== null && micros > 0 ? micros : null;
}

/**
 * 将用户输入的人民币元字符串严格解析为非负整数微元（允许 0 / 0.00 免单，精确到分，无浮点误差）
 * 合法例："0" -> 0，"0.01" -> 10_000，"19.9" -> 19_900_000
 * 非法例：""，"-1"，"1.234"，"1e2" -> null
 */
export function parseNonNegativeYuanToMicros(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const [yuanPart, decPart = ''] = trimmed.split('.');
  const yuan = Number(yuanPart);
  const fen = Number(decPart.padEnd(2, '0'));
  if (!Number.isSafeInteger(yuan) || !Number.isSafeInteger(fen)) return null;
  const totalFen = yuan * 100 + fen;
  if (totalFen < 0) return null;
  const micros = totalFen * MICROS_PER_FEN;
  return Number.isSafeInteger(micros) ? micros : null;
}

/** 管理端待支付订单改价入参 DTO（FR-16） */
export interface AdminAdjustOrderPriceBody {
  readonly payableAmountMicros: number;
  readonly reason: string;
}

/**
 * 将本地日历日期字符串（YYYY-MM-DD）转为当日起始/结束的 ISO 8601 字符串
 * 避免跨时区查询遗漏当日早晚订单（BR-08）
 */
export function localDateToIsoBoundary(dateStr: string, boundary: 'start' | 'end'): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt =
    boundary === 'start'
      ? new Date(year, month - 1, day, 0, 0, 0, 0)
      : new Date(year, month - 1, day, 23, 59, 59, 999);
  if (dt.getFullYear() !== year || dt.getMonth() !== month - 1 || dt.getDate() !== day) {
    return null;
  }
  return dt.toISOString();
}

/** 浏览器安全订单编号格式校验（支持新格式 LS+14位时间+防重码，兼容历史 ord_ 格式） */
export function isValidOrderId(raw: string | undefined): raw is OrderId {
  return typeof raw === 'string' && /^(?:LS\d{14}[A-Z0-9]{6,12}|ord_[a-zA-Z0-9_-]{2,64})$/.test(raw);
}

// 支付成功只说明已收款。人工处置、履约等待和撤销查询中均不能触发开通回执。
export function hasActivationReceipt(order: Pick<OrderSummaryDto, 'paymentStatus' | 'fulfillmentStatus'>,
  refunds: readonly Pick<RefundOrderDto, 'isDuplicatePaymentRefund' | 'status'>[] = []) {
  return order.paymentStatus === 'PAID' && order.fulfillmentStatus === 'SUCCEEDED' &&
    !refunds.some(refund => !refund.isDuplicatePaymentRefund && refund.status === 'PENDING');
}
