import {
  AppError,
  PLAN_CODE_RANKS,
  type BillingCycle,
  type SubscriptionStatus,
} from '@lingshu/shared';
import { calculateSkuCycleQuote, type PricingCatalogSkuView } from './catalog-pricing.js';

/**
 * 984 订阅生命周期纯函数算价与周期计算引擎（零 I/O，全 BigInt 整数运算）
 * 覆盖：自然月周期递推、同周期/短升长升级补差（含年付赠分差额与 Add-on 对齐）、续费周期锚定
 */

const DAY_MS = 86_400_000;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

const CYCLE_RANKS: Readonly<Record<BillingCycle, number>> = {
  MONTHLY: 1,
  QUARTERLY: 2,
  YEARLY: 3,
};

export function billingCycleToMonths(cycle: BillingCycle): number {
  return cycle === 'MONTHLY' ? 1 : cycle === 'QUARTERLY' ? 3 : 12;
}

/**
 * 按 UTC 自然月递推：防止 1 月 31 日 + 1 月溢出到 3 月，钳位至目标月最后一天
 */
export function addCalendarMonths(baseDate: Date, months: number): Date {
  const year = baseDate.getUTCFullYear();
  const month = baseDate.getUTCMonth() + months;
  const day = baseDate.getUTCDate();
  const targetYear = year + Math.floor(month / 12);
  const targetMonth = ((month % 12) + 12) % 12;
  const maxDayInTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, maxDayInTargetMonth);
  return new Date(
    Date.UTC(
      targetYear,
      targetMonth,
      clampedDay,
      baseDate.getUTCHours(),
      baseDate.getUTCMinutes(),
      baseDate.getUTCSeconds(),
      baseDate.getUTCMilliseconds(),
    ),
  );
}

/** 计算两个时间点之间的天数（向上取整，最低 0 天） */
export function diffDaysCeil(from: Date, to: Date): number {
  const diffMs = to.getTime() - from.getTime();
  if (diffMs <= 0) return 0;
  return Math.ceil(diffMs / DAY_MS);
}

/** 计算两个时间点之间的总天数（至少 1 天） */
export function diffTotalDays(start: Date, end: Date): number {
  return Math.max(1, Math.round((end.getTime() - start.getTime()) / DAY_MS));
}

function toSafeNonNegInt(value: bigint, label: string): number {
  if (value < 0n) return 0;
  if (value > MAX_SAFE_BIGINT) {
    throw AppError.validation({ amount: [`${label}超出安全整数范围`] }, `${label}超出安全整数范围`);
  }
  return Number(value);
}

export interface ActiveAddonForUpgrade {
  readonly addonId: string;
  readonly skuCode: string;
  readonly skuVersion: number;
  readonly quantity: number;
  readonly monthlyUnitPriceMicros: number;
}

export interface SubscriptionUpgradeQuoteResult {
  readonly upgradeMode: 'SAME_CYCLE' | 'SHORT_TO_LONG';
  readonly targetCycle: BillingCycle;
  readonly oldResidualMicros: number;
  readonly newPlanCyclePriceMicros: number;
  readonly planPayDeltaMicros: number;
  readonly addonAlignLines: readonly {
    readonly addonId: string;
    readonly skuCode: string;
    readonly quantity: number;
    readonly alignDeltaMicros: number;
  }[];
  readonly totalPayDeltaMicros: number;
  readonly immediateMonthlyGrantPoints: number;
  readonly immediateYearlyBonusPoints: number;
}

/**
 * 途中升级算价纯函数（FR-03 / BR-06）：
 * - 同周期升更高档位：按剩余周期天数补差实付；按当前账单月剩余天数补发月赠差额；
 *   若为 YEARLY，同步按剩余周期天数比例补发年付额外赠分差额。
 * - 短周期直升长周期（如 MONTHLY -> YEARLY）：旧主套餐残值直接抵扣新长周期实付价；
 *   生效中 Add-on 按新长周期结束日计算对齐补差纳入订单，守住 Co-termination。
 * - 严禁反向降档或长周期变短周期。
 */
export function calculateSubscriptionUpgradeQuote(params: {
  readonly fromSku: PricingCatalogSkuView;
  readonly toSku: PricingCatalogSkuView;
  readonly currentCycle: BillingCycle;
  readonly targetCycle: BillingCycle;
  readonly remainingPeriodDays: number;
  readonly totalPeriodDays: number;
  readonly remainingBillMonthDays: number;
  readonly totalBillMonthDays: number;
  readonly activeAddons: readonly ActiveAddonForUpgrade[];
}): SubscriptionUpgradeQuoteResult {
  if (!params.fromSku.planCode || !params.toSku.planCode) {
    throw AppError.validation({ targetSkuCode: ['仅绑定套餐编码的 PLAN 支持升级'] });
  }
  const fromRank = PLAN_CODE_RANKS[params.fromSku.planCode];
  const toRank = PLAN_CODE_RANKS[params.toSku.planCode];
  const fromCycleRank = CYCLE_RANKS[params.currentCycle];
  const toCycleRank = CYCLE_RANKS[params.targetCycle];

  if (toCycleRank < fromCycleRank) {
    throw AppError.of({
      code: 'SUBSCRIPTION_UPGRADE_NOT_ALLOWED',
      httpStatus: 409,
      message: '禁止从长计费周期反向切换为短计费周期',
    });
  }
  if (toCycleRank === fromCycleRank && toRank <= fromRank) {
    throw AppError.of({
      code: 'SUBSCRIPTION_UPGRADE_NOT_ALLOWED',
      httpStatus: 409,
      message: '同周期升级时目标套餐档位必须高于当前套餐',
    });
  }
  if (toCycleRank > fromCycleRank && toRank < fromRank) {
    throw AppError.of({
      code: 'SUBSCRIPTION_UPGRADE_NOT_ALLOWED',
      httpStatus: 409,
      message: '跨周期升级不允许降低套餐档位',
    });
  }

  const safeTotal = BigInt(Math.max(1, Math.trunc(params.totalPeriodDays)));
  const safeRemain = BigInt(Math.max(0, Math.min(Math.trunc(params.remainingPeriodDays), Number(safeTotal))));
  const oldQuote = calculateSkuCycleQuote(params.fromSku, params.currentCycle);
  const newQuote = calculateSkuCycleQuote(params.toSku, params.targetCycle);
  const oldResidual = (BigInt(oldQuote.payAmountMicros) * safeRemain) / safeTotal;

  if (toCycleRank === fromCycleRank) {
    const newProrated = (BigInt(newQuote.payAmountMicros) * safeRemain) / safeTotal;
    const planDelta = newProrated > oldResidual ? newProrated - oldResidual : 0n;

    const fromMonthly = Math.max(0, Math.trunc(params.fromSku.payload.monthlyGrantPoints ?? 0));
    const toMonthly = Math.max(0, Math.trunc(params.toSku.payload.monthlyGrantPoints ?? 0));
    const mTotal = BigInt(Math.max(1, Math.trunc(params.totalBillMonthDays)));
    const mRemain = BigInt(Math.max(0, Math.min(Math.trunc(params.remainingBillMonthDays), Number(mTotal))));
    const immediateMonthlyGrantPoints = Number((BigInt(Math.max(0, toMonthly - fromMonthly)) * mRemain) / mTotal);

    const yearlyBonusDiff = Math.max(0, newQuote.bonusGrantPoints - oldQuote.bonusGrantPoints);
    const immediateYearlyBonusPoints =
      params.currentCycle === 'YEARLY' ? Number((BigInt(yearlyBonusDiff) * safeRemain) / safeTotal) : 0;

    return {
      upgradeMode: 'SAME_CYCLE',
      targetCycle: params.targetCycle,
      oldResidualMicros: toSafeNonNegInt(oldResidual, '旧周期残值'),
      newPlanCyclePriceMicros: newQuote.payAmountMicros,
      planPayDeltaMicros: toSafeNonNegInt(planDelta, '主套餐补差价'),
      addonAlignLines: [],
      totalPayDeltaMicros: toSafeNonNegInt(planDelta, '总补差价'),
      immediateMonthlyGrantPoints,
      immediateYearlyBonusPoints,
    };
  }

  const newCycleMonths = BigInt(billingCycleToMonths(params.targetCycle));
  const planDelta = BigInt(newQuote.payAmountMicros) > oldResidual
    ? BigInt(newQuote.payAmountMicros) - oldResidual
    : 0n;

  const addonAlignLines: { addonId: string; skuCode: string; quantity: number; alignDeltaMicros: number }[] = [];
  let addonDeltaSum = 0n;
  for (const addon of params.activeAddons) {
    const newAddonTotal = BigInt(addon.monthlyUnitPriceMicros) * BigInt(addon.quantity) * newCycleMonths;
    const oldAddonResidual = (BigInt(addon.monthlyUnitPriceMicros) * BigInt(addon.quantity) * safeRemain) / 30n;
    const alignDelta = newAddonTotal > oldAddonResidual ? newAddonTotal - oldAddonResidual : 0n;
    addonDeltaSum += alignDelta;
    addonAlignLines.push({
      addonId: addon.addonId,
      skuCode: addon.skuCode,
      quantity: addon.quantity,
      alignDeltaMicros: toSafeNonNegInt(alignDelta, 'Add-on 对齐补差价'),
    });
  }

  return {
    upgradeMode: 'SHORT_TO_LONG',
    targetCycle: params.targetCycle,
    oldResidualMicros: toSafeNonNegInt(oldResidual, '旧周期残值'),
    newPlanCyclePriceMicros: newQuote.payAmountMicros,
    planPayDeltaMicros: toSafeNonNegInt(planDelta, '主套餐补差价'),
    addonAlignLines,
    totalPayDeltaMicros: toSafeNonNegInt(planDelta + addonDeltaSum, '总补差价'),
    immediateMonthlyGrantPoints: Math.max(0, Math.trunc(params.toSku.payload.monthlyGrantPoints ?? 0)),
    immediateYearlyBonusPoints: newQuote.bonusGrantPoints,
  };
}

/**
 * 续费周期锚定纯函数（BR-07）：
 * - ACTIVE / PENDING_DOWNGRADE 且 currentPeriodEnd > now：从原 currentPeriodEnd 无缝顺延（提前续费）；
 * - GRACE_PERIOD / FROZEN_READONLY（或已过到期日）：从支付时刻 now 重新起算新周期。
 */
export function calculateRenewalPeriod(params: {
  readonly status: SubscriptionStatus;
  readonly currentPeriodEnd: Date;
  readonly targetCycle: BillingCycle;
  readonly now: Date;
}): { readonly newPeriodStart: Date; readonly newPeriodEnd: Date; readonly isAdvanceRenewal: boolean } {
  const isAdvanceRenewal =
    (params.status === 'ACTIVE' || params.status === 'PENDING_DOWNGRADE') &&
    params.currentPeriodEnd.getTime() > params.now.getTime();
  const newPeriodStart = isAdvanceRenewal ? new Date(params.currentPeriodEnd.getTime()) : new Date(params.now.getTime());
  const newPeriodEnd = addCalendarMonths(newPeriodStart, billingCycleToMonths(params.targetCycle));
  return { newPeriodStart, newPeriodEnd, isAdvanceRenewal };
}
