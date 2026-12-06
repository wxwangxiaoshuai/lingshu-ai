import type { CatalogSkuType, SubscriptionRefundMode } from '@lingshu/shared';
import { diffDaysCeil, diffTotalDays } from './subscription-pricing.js';

/**
 * 984 商业退款策略注册表纯函数（RefundPolicyRegistry，零 I/O，全 BigInt 整数微元运算）
 * 商业模式 v2 零月付 Add-on、零门店/子账号超限退款阻断门禁：
 * - 策略 1（TRIAL_PACK / CREDIT_PACK）：按积分剩余比例折算
 * - 策略 2（PLAN）：按时间剩余比例与月赠积分剩余比例取低
 * - 旁路（GOODWILL_ALLOWANCE）：客诉折让只退钱不回滚任何权益或积分
 */

export interface SubscriptionRefundLineItemView {
  readonly lineItemId: string;
  readonly skuCode: string;
  readonly skuType: CatalogSkuType;
  readonly quantity: number;
  readonly payAmountMicros: number;
  readonly quotaSnapshot: Record<string, unknown>;
}

export interface SubscriptionRefundPreviewResult {
  readonly allowed: boolean;
  readonly maxRefundableMicros: number;
  readonly willRevokeEntitlements: boolean;
  readonly willRevokeCredits: boolean;
  readonly effectiveLineItemIds: readonly string[];
}

function computeRemainingAndTotalDays(
  period: { readonly start: Date; readonly end: Date } | null,
  now: Date,
): { readonly remainDays: number; readonly totalDays: number } {
  if (!period) return { remainDays: 0, totalDays: 1 };
  const totalDays = diffTotalDays(period.start, period.end);
  if (now.getTime() <= period.start.getTime()) {
    return { remainDays: totalDays, totalDays };
  }
  const remainDays = Math.min(totalDays, diffDaysCeil(now, period.end));
  return { remainDays, totalDays };
}

export function evaluateSubscriptionRefundPolicy(input: {
  readonly refundMode: SubscriptionRefundMode;
  readonly orderPayableMicros: number;
  readonly orderRefundedMicros: number;
  readonly lineItems: readonly SubscriptionRefundLineItemView[];
  readonly alreadyRefundedLineItemIds: readonly string[];
  readonly targetLineItemIds?: readonly string[];
  readonly creditBatchUsage: { readonly grantedPoints: number; readonly remainingPoints: number };
  /** 严格取自订单自身服务期（而非已被后续续费改写的 subscriptions 当前周期） */
  readonly orderServicePeriod: { readonly start: Date; readonly end: Date } | null;
  readonly now: Date;
}): SubscriptionRefundPreviewResult {
  const remainingOrderRefundable = Math.max(0, input.orderPayableMicros - input.orderRefundedMicros);

  if (input.refundMode === 'GOODWILL_ALLOWANCE') {
    return {
      allowed: remainingOrderRefundable > 0,
      maxRefundableMicros: remainingOrderRefundable,
      willRevokeEntitlements: false,
      willRevokeCredits: false,
      effectiveLineItemIds: [],
    };
  }

  const excluded = new Set(input.alreadyRefundedLineItemIds);
  const availableLines = input.lineItems.filter((l) => !excluded.has(l.lineItemId));
  let targetLines = input.targetLineItemIds?.length
    ? availableLines.filter((l) => input.targetLineItemIds!.includes(l.lineItemId))
    : availableLines;
  if (targetLines.some((l) => l.skuType === 'PLAN')) {
    targetLines = availableLines;
  }

  let sumCapMicros = 0n;
  let willRevokeCredits = false;

  for (const line of targetLines) {
    if (line.skuType === 'TRIAL_PACK' || line.skuType === 'CREDIT_PACK') {
      willRevokeCredits = true;
      const granted = BigInt(Math.max(0, Math.trunc(input.creditBatchUsage.grantedPoints)));
      const remain = BigInt(Math.max(0, Math.min(Math.trunc(input.creditBatchUsage.remainingPoints), Number(granted))));
      sumCapMicros += granted > 0n ? (BigInt(line.payAmountMicros) * remain) / granted : 0n;
    } else if (line.skuType === 'PLAN') {
      willRevokeCredits = true;
      const { remainDays, totalDays } = computeRemainingAndTotalDays(input.orderServicePeriod, input.now);
      const timeCap = (BigInt(line.payAmountMicros) * BigInt(remainDays)) / BigInt(totalDays);
      const issued = BigInt(Math.max(0, Math.trunc(input.creditBatchUsage.grantedPoints)));
      const remainPts = BigInt(Math.max(0, Math.min(Math.trunc(input.creditBatchUsage.remainingPoints), Number(issued))));
      const creditCap = issued > 0n ? (BigInt(line.payAmountMicros) * remainPts) / issued : timeCap;
      sumCapMicros += timeCap < creditCap ? timeCap : creditCap;
    }
  }

  const maxRefundableMicros = Math.min(remainingOrderRefundable, Number(sumCapMicros));
  return {
    allowed: maxRefundableMicros > 0,
    maxRefundableMicros,
    willRevokeEntitlements: targetLines.length > 0,
    willRevokeCredits,
    effectiveLineItemIds: targetLines.map((l) => l.lineItemId),
  };
}
