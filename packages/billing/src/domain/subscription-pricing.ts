import {
  AppError,
  PLAN_CODE_RANKS,
  type BillingCycle,
  type SubscriptionStatus,
} from '@lingshu/shared';
import { calculateSkuCycleQuote, type PricingCatalogSkuView } from './catalog-pricing.js';

/**
 * 984 订阅生命周期纯函数算价与周期计算引擎（零 I/O，全 BigInt 整数运算）
 * 覆盖：自然月周期递推、同周期/短升长升级补差（按当期实付金额折算残值防套利）、续费周期锚定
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

const BEIJING_OFFSET_MS = 8 * 3_600_000;

/**
 * 按北京时间（UTC+8）自然月递推：防止 1 月 31 日 + 1 月溢出到 3 月，钳位至目标月最后一天；
 * 与 refund-value.ts 的 serviceMonthBoundary 保持单一真源，杜绝 24 小时跨日边界错位（899 B-14 / D4）。
 */
export function addCalendarMonths(baseDate: Date, months: number): Date {
  const bj = new Date(baseDate.getTime() + BEIJING_OFFSET_MS);
  const year = bj.getUTCFullYear();
  const month = bj.getUTCMonth() + months;
  const day = bj.getUTCDate();
  const targetYear = year + Math.floor(month / 12);
  const targetMonth = ((month % 12) + 12) % 12;
  const maxDayInTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, maxDayInTargetMonth);
  const targetBjMs = Date.UTC(
    targetYear,
    targetMonth,
    clampedDay,
    bj.getUTCHours(),
    bj.getUTCMinutes(),
    bj.getUTCSeconds(),
    bj.getUTCMilliseconds(),
  );
  return new Date(targetBjMs - BEIJING_OFFSET_MS);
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

export interface SubscriptionUpgradeQuoteResult {
  readonly upgradeMode: 'SAME_CYCLE' | 'SHORT_TO_LONG';
  readonly targetCycle: BillingCycle;
  readonly oldResidualMicros: number;
  readonly newPlanCyclePriceMicros: number;
  readonly planPayDeltaMicros: number;
  readonly totalPayDeltaMicros: number;
  readonly immediateMonthlyGrantPoints: number;
  readonly immediateYearlyBonusPoints: number;
}

/**
 * 途中升级算价纯函数（FR-02 / BR-04 / BR-05）：
 * - 同周期升更高档位：按剩余周期天数补差实付；按当前账单月剩余天数补发月赠差额；
 *   若为 YEARLY，同步按剩余周期天数比例补发年付额外赠分差额。
 * - 短周期直升长周期（如 MONTHLY -> YEARLY）：旧主套餐残值直接抵扣新长周期实付价。
 * - 防套利铁律：若传入 actualCurrentPeriodPaidMicros（如首月特惠 ¥99 或大客户合同价），
 *   旧档位未用残值严格按该实付金额折算，禁止按目录标价折算。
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
  /** 当期实际实付金额（微元，如首月特惠 ¥99 或大客户合同价）；缺省回退目录周期价 */
  readonly actualCurrentPeriodPaidMicros?: number | null;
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

  // BR-04 / BR-05：旧周期残值统一优先按当期实际实付金额折算
  const effectiveOldPaid =
    typeof params.actualCurrentPeriodPaidMicros === 'number' && params.actualCurrentPeriodPaidMicros >= 0
      ? BigInt(Math.trunc(params.actualCurrentPeriodPaidMicros))
      : BigInt(oldQuote.payAmountMicros);
  const oldResidual = (effectiveOldPaid * safeRemain) / safeTotal;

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
      totalPayDeltaMicros: toSafeNonNegInt(planDelta, '总补差价'),
      immediateMonthlyGrantPoints,
      immediateYearlyBonusPoints,
    };
  }

  const planDelta =
    BigInt(newQuote.payAmountMicros) > oldResidual
      ? BigInt(newQuote.payAmountMicros) - oldResidual
      : 0n;

  return {
    upgradeMode: 'SHORT_TO_LONG',
    targetCycle: params.targetCycle,
    oldResidualMicros: toSafeNonNegInt(oldResidual, '旧周期残值'),
    newPlanCyclePriceMicros: newQuote.payAmountMicros,
    planPayDeltaMicros: toSafeNonNegInt(planDelta, '主套餐补差价'),
    totalPayDeltaMicros: toSafeNonNegInt(planDelta, '总补差价'),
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
