import type { CatalogSkuType, SubscriptionRefundMode } from '@lingshu/shared';
import { diffDaysCeil, diffTotalDays } from './subscription-pricing.js';

/**
 * 984 商业退款策略注册表纯函数（RefundPolicyRegistry，零 I/O，全 BigInt 整数微元运算）
 * - 策略 1（TRIAL_PACK / CREDIT_PACK）：按积分剩余比例折算
 * - 策略 2（PLAN）：按时间剩余比例与月赠积分剩余比例取低
 * - 策略 3（ADDON）：前置配额空闲硬门禁阻断 + 按时间剩余比例折算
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

export interface RefundBlockReason {
  readonly resource: 'stores' | 'sub_accounts';
  readonly currentActive: number;
  readonly limitAfterRevoke: number;
  readonly excessCount: number;
}

export interface SubscriptionRefundPreviewResult {
  readonly allowed: boolean;
  readonly blocked: boolean;
  readonly blockReasons: readonly RefundBlockReason[];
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
  readonly currentQuota: { readonly maxStores: number; readonly maxSubAccounts: number };
  /** activeSubAccounts 严格对齐 996 口径（仅 store_manager/store_operator，不含 tenant_owner） */
  readonly activeUsage: { readonly activeStores: number; readonly activeSubAccounts: number };
  readonly now: Date;
}): SubscriptionRefundPreviewResult {
  const remainingOrderRefundable = Math.max(0, input.orderPayableMicros - input.orderRefundedMicros);

  if (input.refundMode === 'GOODWILL_ALLOWANCE') {
    return {
      allowed: remainingOrderRefundable > 0,
      blocked: false,
      blockReasons: [],
      maxRefundableMicros: remainingOrderRefundable,
      willRevokeEntitlements: false,
      willRevokeCredits: false,
      effectiveLineItemIds: [],
    };
  }

  // 1. 剔除历史已 ROLLED_BACK 的明细行；若目标包含主套餐行则强制连带同单剩余 Add-on 行（守住 Co-termination）
  const excluded = new Set(input.alreadyRefundedLineItemIds);
  const availableLines = input.lineItems.filter((l) => !excluded.has(l.lineItemId));
  let targetLines = input.targetLineItemIds?.length
    ? availableLines.filter((l) => input.targetLineItemIds!.includes(l.lineItemId))
    : availableLines;
  if (targetLines.some((l) => l.skuType === 'PLAN')) {
    targetLines = availableLines;
  }

  const blockReasons: RefundBlockReason[] = [];
  let sumCapMicros = 0n;
  let deltaStoresToRemove = 0;
  let deltaSubAccountsToRemove = 0;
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
    } else if (line.skuType === 'ADDON') {
      const q = Math.max(1, Math.trunc(line.quantity));
      deltaStoresToRemove += Number(line.quotaSnapshot.deltaStores ?? 0) * q;
      deltaSubAccountsToRemove += Number(line.quotaSnapshot.deltaSubAccounts ?? 0) * q;
      const { remainDays, totalDays } = computeRemainingAndTotalDays(input.orderServicePeriod, input.now);
      sumCapMicros += (BigInt(line.payAmountMicros) * BigInt(remainDays)) / BigInt(totalDays);
    }
  }

  if (deltaStoresToRemove > 0) {
    const nextMaxStores = Math.max(1, input.currentQuota.maxStores - deltaStoresToRemove);
    if (input.activeUsage.activeStores > nextMaxStores) {
      blockReasons.push({
        resource: 'stores',
        currentActive: input.activeUsage.activeStores,
        limitAfterRevoke: nextMaxStores,
        excessCount: input.activeUsage.activeStores - nextMaxStores,
      });
    }
  }

  if (deltaSubAccountsToRemove > 0) {
    const nextMaxSub = Math.max(0, input.currentQuota.maxSubAccounts - deltaSubAccountsToRemove);
    if (input.activeUsage.activeSubAccounts > nextMaxSub) {
      blockReasons.push({
        resource: 'sub_accounts',
        currentActive: input.activeUsage.activeSubAccounts,
        limitAfterRevoke: nextMaxSub,
        excessCount: input.activeUsage.activeSubAccounts - nextMaxSub,
      });
    }
  }

  const maxRefundableMicros = Math.min(remainingOrderRefundable, Number(sumCapMicros));
  const blocked = blockReasons.length > 0;
  return {
    allowed: !blocked && maxRefundableMicros > 0,
    blocked,
    blockReasons,
    maxRefundableMicros: blocked ? 0 : maxRefundableMicros,
    willRevokeEntitlements: targetLines.length > 0,
    willRevokeCredits,
    effectiveLineItemIds: targetLines.map((l) => l.lineItemId),
  };
}
