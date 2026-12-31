import {
  AppError,
  BPS_BASE,
  PLAN_CODE_RANKS,
  type BillingCycle,
  type CatalogCycleDiscounts,
  type CatalogSkuPayload,
  type CatalogSkuType,
  type PlanCode,
  type SkuEligibilityRejectReason,
  type SkuEligibilityRule,
} from '@lingshu/shared';

/**
 * 动态 SKU 商业化纯函数算价与购买资格求值引擎（零 I/O，全 BigInt 整数运算）
 * 覆盖：周期实付价、途中升级 Proration、算力加油包档位折扣（BigInt 向上取整）与资格求值
 */

const BPS_BIGINT = BigInt(BPS_BASE);
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);

/** 安全地将 BigInt 转为 JS 安全整数，防止极端大额连乘静默丢精度（P2-3） */
function toSafeInteger(value: bigint, label = '算价结果'): number {
  if (value > MAX_SAFE_BIGINT || value < MIN_SAFE_BIGINT) {
    throw AppError.validation({ amount: [`${label}超出安全整数范围`] }, `${label}超出安全整数范围`);
  }
  return Number(value);
}

/** 算价引擎所需的最小 SKU 视图（兼容完整实体、版本快照与公开 DTO） */
export interface PricingCatalogSkuView {
  readonly skuCode: string;
  readonly skuType: CatalogSkuType;
  readonly planCode: PlanCode | null;
  readonly version: number;
  readonly basePriceMicros: number;
  readonly cycleDiscounts: CatalogCycleDiscounts;
  readonly payload: CatalogSkuPayload;
}

export interface SkuCycleQuoteResult {
  readonly skuCode: string;
  readonly skuVersion: number;
  readonly skuType: CatalogSkuType;
  readonly cycle: BillingCycle;
  readonly months: number;
  readonly discountBps: number;
  readonly listAmountMicros: number;
  readonly payAmountMicros: number;
  readonly grantPoints: number;
  readonly bonusGrantPoints: number;
  readonly totalPoints: number;
  /** 仅 CREDIT_PACK / 有发放积分时输出单点折算价值（微元，向下取整） */
  readonly effectiveUnitValueMicros: number | null;
}

export interface CreditPackQuoteResult {
  readonly skuCode: string;
  readonly skuVersion: number;
  readonly quantity: number;
  readonly discountBps: number;
  readonly listAmountMicros: number;
  readonly payAmountMicros: number;
  readonly grantPoints: number;
  readonly effectiveUnitValueMicros: number;
}

export interface DynamicUpgradeProrationResult {
  readonly fromSkuCode: string;
  readonly fromSkuVersion: number;
  readonly toSkuCode: string;
  readonly toSkuVersion: number;
  readonly cycle: BillingCycle;
  readonly remainingDays: number;
  readonly totalDays: number;
  readonly oldCyclePriceMicros: number;
  readonly newCyclePriceMicros: number;
  readonly oldResidualMicros: number;
  readonly newProratedMicros: number;
  readonly payDeltaMicros: number;
  readonly bonusGrantPoints: number;
}

export interface TenantEligibilityFacts {
  readonly registeredAt: Date;
  readonly purchasedCount: number;
  readonly hasEverPaid: boolean;
  readonly kybApproved: boolean;
}

export type SkuEligibilityResult =
  | { readonly eligible: true }
  | { readonly eligible: false; readonly reasonCode: SkuEligibilityRejectReason };

/**
 * 动态 SKU 周期实付价与赠分计算：
 * - TRIAL_PACK / CREDIT_PACK 为一次性标价，不参与季/年周期折扣；
 * - CREDIT_PACK 输出 effectiveUnitValueMicros = floor(payAmountMicros / totalPoints)；
 * - PLAN 按 cycleDiscounts 计算月/季/年实付微元及年付额外赠分。
 */
export function calculateSkuCycleQuote(
  sku: PricingCatalogSkuView,
  cycle: BillingCycle,
): SkuCycleQuoteResult {
  const baseMicros = BigInt(Math.max(0, Math.trunc(sku.basePriceMicros)));

  if (sku.skuType === 'TRIAL_PACK' || sku.skuType === 'CREDIT_PACK') {
    const grantPoints = Math.max(0, Math.trunc(sku.payload.grantPoints ?? sku.payload.monthlyGrantPoints ?? 0));
    const effectiveUnitValueMicros =
      sku.skuType === 'CREDIT_PACK' && grantPoints > 0
        ? toSafeInteger(baseMicros / BigInt(grantPoints), '单点折算价值')
        : null;
    return {
      skuCode: sku.skuCode,
      skuVersion: sku.version,
      skuType: sku.skuType,
      cycle,
      months: 1,
      discountBps: BPS_BASE,
      listAmountMicros: toSafeInteger(baseMicros, '基础标价'),
      payAmountMicros: toSafeInteger(baseMicros, '实付金额'),
      grantPoints,
      bonusGrantPoints: 0,
      totalPoints: grantPoints,
      effectiveUnitValueMicros,
    };
  }

  const months = cycle === 'MONTHLY' ? 1 : cycle === 'QUARTERLY' ? 3 : 12;
  const discountBps =
    cycle === 'MONTHLY'
      ? BPS_BASE
      : cycle === 'QUARTERLY'
        ? (sku.cycleDiscounts.quarterlyDiscountBps ?? BPS_BASE)
        : (sku.cycleDiscounts.yearlyDiscountBps ?? BPS_BASE);

  const listAmount = baseMicros * BigInt(months);
  const payAmount = (listAmount * BigInt(discountBps)) / BPS_BIGINT;
  const monthlyGrant = Math.max(0, Math.trunc(sku.payload.monthlyGrantPoints ?? 0));
  const bonusMonths = cycle === 'YEARLY' ? Math.max(0, Math.trunc(sku.cycleDiscounts.yearlyBonusMonths ?? 0)) : 0;
  const grantPoints = monthlyGrant * months;
  const bonusGrantPoints = monthlyGrant * bonusMonths;

  return {
    skuCode: sku.skuCode,
    skuVersion: sku.version,
    skuType: sku.skuType,
    cycle,
    months,
    discountBps,
    listAmountMicros: toSafeInteger(listAmount, '周期原价'),
    payAmountMicros: toSafeInteger(payAmount, '周期实付价'),
    grantPoints,
    bonusGrantPoints,
    totalPoints: grantPoints + bonusGrantPoints,
    effectiveUnitValueMicros: null,
  };
}

/**
 * 算力加油包档位折扣算价纯函数（FR-03 / BR-06 / NFR-01）：
 * 强制使用 BigInt 单次向上取整：ceil(basePriceMicros * quantity * discountBps / 10000)，
 * 并按折后实付计算 effectiveUnitValueMicros = floor(payAmount / totalPoints)。
 */
export function calculateCreditPackQuote(params: {
  readonly sku: PricingCatalogSkuView;
  readonly quantity: number;
  readonly creditPackDiscountBps?: number;
}): CreditPackQuoteResult {
  if (params.sku.skuType !== 'CREDIT_PACK') {
    throw AppError.validation({ skuCode: ['目标商品不是算力加油包（CREDIT_PACK）'] });
  }
  const qty = Math.max(1, Math.trunc(params.quantity));
  const discountBps = Math.max(
    1_000,
    Math.min(BPS_BASE, Math.trunc(params.creditPackDiscountBps ?? BPS_BASE)),
  );
  const listAmount = BigInt(Math.max(0, Math.trunc(params.sku.basePriceMicros))) * BigInt(qty);
  // BigInt 单次向上取整，杜绝浮点精度漂移
  const payAmount = (listAmount * BigInt(discountBps) + (BPS_BIGINT - 1n)) / BPS_BIGINT;
  const grantPoints = Math.max(0, Math.trunc(params.sku.payload.grantPoints ?? 0)) * qty;
  const effectiveUnitValueMicros =
    grantPoints > 0 ? toSafeInteger(payAmount / BigInt(grantPoints), '单点折算价值') : 0;

  return {
    skuCode: params.sku.skuCode,
    skuVersion: params.sku.version,
    quantity: qty,
    discountBps,
    listAmountMicros: toSafeInteger(listAmount, '加油包原价'),
    payAmountMicros: toSafeInteger(payAmount, '加油包折后实付价'),
    grantPoints,
    effectiveUnitValueMicros,
  };
}

/**
 * 途中升级补差计算（Proration）：
 * 强制校验 PlanCode 权威等级序（TRIAL < LITE < PRO < ENTERPRISE），防倒挂算价
 */
export function calculateDynamicUpgradeProration(params: {
  readonly fromSku: PricingCatalogSkuView;
  readonly toSku: PricingCatalogSkuView;
  readonly cycle: BillingCycle;
  readonly remainingDays: number;
  readonly totalDays: number;
}): DynamicUpgradeProrationResult {
  const { fromSku, toSku, cycle } = params;
  const isPlanLike = (sku: PricingCatalogSkuView): boolean =>
    sku.skuType === 'PLAN' || sku.skuType === 'TRIAL_PACK';
  if (!isPlanLike(fromSku) || !isPlanLike(toSku) || !fromSku.planCode || !toSku.planCode) {
    const msg = '仅绑定了套餐编码的 PLAN / TRIAL_PACK 支持升级补差试算';
    throw AppError.validation({ skuCode: [msg] }, msg);
  }
  if (PLAN_CODE_RANKS[toSku.planCode] <= PLAN_CODE_RANKS[fromSku.planCode]) {
    const msg = `目标套餐 ${toSku.planCode} 等级必须高于当前套餐 ${fromSku.planCode}`;
    throw AppError.validation({ toSkuCode: [msg] }, msg);
  }

  const safeTotal = BigInt(Math.max(1, Math.trunc(params.totalDays)));
  const safeRemain = BigInt(Math.max(0, Math.min(Math.trunc(params.remainingDays), Number(safeTotal))));

  const oldCyclePrice = BigInt(calculateSkuCycleQuote(fromSku, cycle).payAmountMicros);
  const newCyclePrice = BigInt(calculateSkuCycleQuote(toSku, cycle).payAmountMicros);
  const oldResidual = (oldCyclePrice * safeRemain) / safeTotal;
  const newProrated = (newCyclePrice * safeRemain) / safeTotal;
  const payDelta = newProrated > oldResidual ? newProrated - oldResidual : 0n;

  const fromMonthly = Math.max(0, Math.trunc(fromSku.payload.monthlyGrantPoints ?? fromSku.payload.grantPoints ?? 0));
  const toMonthly = Math.max(0, Math.trunc(toSku.payload.monthlyGrantPoints ?? toSku.payload.grantPoints ?? 0));
  const pointsDiff = BigInt(Math.max(0, toMonthly - fromMonthly));
  const bonusGrantPoints = toSafeInteger((pointsDiff * safeRemain) / safeTotal, '升级补发积分');

  return {
    fromSkuCode: fromSku.skuCode,
    fromSkuVersion: fromSku.version,
    toSkuCode: toSku.skuCode,
    toSkuVersion: toSku.version,
    cycle,
    remainingDays: Number(safeRemain),
    totalDays: Number(safeTotal),
    oldCyclePriceMicros: toSafeInteger(oldCyclePrice, '旧周期价'),
    newCyclePriceMicros: toSafeInteger(newCyclePrice, '新周期价'),
    oldResidualMicros: toSafeInteger(oldResidual, '旧周期残值'),
    newProratedMicros: toSafeInteger(newProrated, '新周期折算价'),
    payDeltaMicros: toSafeInteger(payDelta, '升级补差价'),
    bonusGrantPoints,
  };
}

/**
 * BR-15 声明式购买资格纯函数求值器：
 * 985 严禁反查 tenants / orders / subscriptions 表，由下游订阅/商业化编排层注入租户事实调用
 */
export function evaluateSkuEligibility(
  rule: SkuEligibilityRule | null | undefined,
  facts: TenantEligibilityFacts,
  now: Date,
): SkuEligibilityResult {
  if (!rule) return { eligible: true };
  if (rule.maxDaysSinceRegistration !== undefined) {
    const deadlineMs = facts.registeredAt.getTime() + rule.maxDaysSinceRegistration * 86_400_000;
    if (now.getTime() > deadlineMs) {
      return { eligible: false, reasonCode: 'REGISTRATION_WINDOW_EXPIRED' };
    }
  }
  if (rule.maxPurchasesPerTenant !== undefined && facts.purchasedCount >= rule.maxPurchasesPerTenant) {
    return { eligible: false, reasonCode: 'PURCHASE_LIMIT_REACHED' };
  }
  if (rule.requireNeverPaid && facts.hasEverPaid) {
    return { eligible: false, reasonCode: 'PAID_TENANT_EXCLUDED' };
  }
  if (rule.requireKybApproved && !facts.kybApproved) {
    return { eligible: false, reasonCode: 'KYB_REQUIRED' };
  }
  return { eligible: true };
}
