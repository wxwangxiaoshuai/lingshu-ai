import { createHash, randomBytes } from 'node:crypto';
import type {
  BillingQuoteMode,
  BillingQuoteSnapshot,
  FixedPriceQuoteSnapshot,
  MeteringUsageInput,
  PlanCode,
  PricingMeterRuleSnapshot,
  PricingMeterStatus,
} from '@lingshu/shared';
import { calculateUsageMetering } from './usage-metering.js';

export interface QuoteDigestInput {
  readonly quoteVersion: 1;
  readonly meterKey: string;
  readonly rateCardVersion: number;
  readonly pricingMode: BillingQuoteMode;
  readonly quotedPoints: number | null;
  readonly costCnyMicros: number | null;
  readonly planCode: PlanCode | null;
  readonly usageBasis?: Record<string, unknown>;
}

export type QuoteBuildResult<T extends BillingQuoteSnapshot = BillingQuoteSnapshot> =
  | { readonly ok: true; readonly quote: T }
  | { readonly ok: false; readonly reason: string };

export type QuoteVerificationResult =
  | { readonly status: 'VALID'; readonly quote: FixedPriceQuoteSnapshot }
  | { readonly status: 'EXPIRED'; readonly reason: string }
  | { readonly status: 'VERSION_MISMATCH'; readonly reason: string }
  | { readonly status: 'INVALID_SNAPSHOT'; readonly reason: string };

/** 对对象键做字典序规范化序列化，确保摘要计算跨进程确定一致 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`).join(',')}}`;
}

/** 计算报价快照规范化 SHA-256 摘要（不含时间/quoteId，便于对历史版本快照重算校验） */
export function computeQuoteSnapshotDigest(input: QuoteDigestInput): string {
  const payload = {
    quoteVersion: input.quoteVersion,
    meterKey: input.meterKey,
    rateCardVersion: input.rateCardVersion,
    pricingMode: input.pricingMode,
    quotedPoints: input.quotedPoints,
    costCnyMicros: input.costCnyMicros,
    planCode: input.planCode,
    ...(input.usageBasis !== undefined ? { usageBasis: input.usageBasis } : {}),
  };
  return createHash('sha256').update(stableStringify(payload)).digest('hex');
}

function defaultQuoteId(): string {
  return `bqt_${randomBytes(12).toString('hex')}`;
}

function computeFixedPriceAmounts(
  rule: PricingMeterRuleSnapshot,
  now: Date,
  planCode: PlanCode | null,
): { readonly ok: true; readonly quotedPoints: number; readonly costCnyMicros: number } | { readonly ok: false; readonly reason: string } {
  if (rule.mode !== 'FLAT_UNIT' || rule.chargeConfig.strategy !== 'FIXED_POINTS') {
    return { ok: false, reason: `计价规则 ${rule.meterKey} 未配置 FLAT_UNIT + FIXED_POINTS` };
  }
  const pointsPerUnit = rule.chargeConfig.pointsPerUnit;
  if (pointsPerUnit === undefined || !Number.isInteger(pointsPerUnit) || pointsPerUnit <= 0) {
    return { ok: false, reason: `计价规则 ${rule.meterKey} 固定积分单价无效` };
  }
  if (
    rule.costConfig.mode !== 'FLAT_UNIT' ||
    !Number.isInteger(rule.costConfig.unitCostMicros) ||
    rule.costConfig.unitCostMicros < 0
  ) {
    return { ok: false, reason: `计价规则 ${rule.meterKey} 单位成本配置无效` };
  }

  // 直接复用 985 权威计量纯函数，自动对齐 planDiscountBps 与 priceBasisUnits
  const metered = calculateUsageMetering({
    rule,
    usage: { mode: 'FLAT_UNIT', quantity: 1 },
    occurredAt: now,
    planCode: planCode ?? undefined,
  });
  if (!Number.isSafeInteger(metered.points) || metered.points <= 0) {
    return { ok: false, reason: `计价规则 ${rule.meterKey} 计算得到的固定积分无效` };
  }
  if (!Number.isSafeInteger(metered.costCnyMicros) || metered.costCnyMicros < 0) {
    return { ok: false, reason: `计价规则 ${rule.meterKey} 计算得到的单位成本无效` };
  }
  return { ok: true, quotedPoints: metered.points, costCnyMicros: metered.costCnyMicros };
}

/** 生成固定价限时锁价快照（零 I/O，绝不回退默认价） */
export function buildFixedPriceQuoteSnapshot(input: {
  readonly rule: PricingMeterRuleSnapshot;
  readonly planCode: PlanCode | null;
  readonly now: Date;
  readonly ttlMs: number;
  readonly quoteId?: string;
}): QuoteBuildResult<FixedPriceQuoteSnapshot> {
  if (!Number.isFinite(input.ttlMs) || input.ttlMs <= 0) {
    return { ok: false, reason: '报价有效期 ttlMs 必须为正数' };
  }
  const calc = computeFixedPriceAmounts(input.rule, input.now, input.planCode);
  if (!calc.ok) return calc;

  const quotedAt = input.now.toISOString();
  const expiresAt = new Date(input.now.getTime() + input.ttlMs).toISOString();
  const snapshotDigest = computeQuoteSnapshotDigest({
    quoteVersion: 1,
    meterKey: input.rule.meterKey,
    rateCardVersion: input.rule.version,
    pricingMode: 'FIXED_PRICE',
    quotedPoints: calc.quotedPoints,
    costCnyMicros: calc.costCnyMicros,
    planCode: input.planCode,
  });

  return {
    ok: true,
    quote: {
      quoteVersion: 1,
      quoteId: input.quoteId ?? defaultQuoteId(),
      meterKey: input.rule.meterKey,
      rateCardVersion: input.rule.version,
      pricingMode: 'FIXED_PRICE',
      quotedPoints: calc.quotedPoints,
      costCnyMicros: calc.costCnyMicros,
      planCode: input.planCode,
      quotedAt,
      expiresAt,
      snapshotDigest,
    },
  };
}

/** 生成用量预估报价快照（薄包装复用 calculateUsageMetering，供预检与预冻结） */
export function buildUsageEstimateQuoteSnapshot(input: {
  readonly rule: PricingMeterRuleSnapshot;
  readonly usage: MeteringUsageInput;
  readonly planCode: PlanCode | null;
  readonly now: Date;
  readonly ttlMs: number;
  readonly usageBasis?: Record<string, unknown>;
  readonly quoteId?: string;
}): QuoteBuildResult<BillingQuoteSnapshot> {
  if (!Number.isFinite(input.ttlMs) || input.ttlMs <= 0) {
    return { ok: false, reason: '报价有效期 ttlMs 必须为正数' };
  }
  try {
    const metered = calculateUsageMetering({
      rule: input.rule,
      usage: input.usage,
      occurredAt: input.now,
      planCode: input.planCode ?? undefined,
    });
    const usageBasis = input.usageBasis ?? { usage: input.usage };
    const snapshotDigest = computeQuoteSnapshotDigest({
      quoteVersion: 1,
      meterKey: input.rule.meterKey,
      rateCardVersion: input.rule.version,
      pricingMode: 'USAGE_ESTIMATE',
      quotedPoints: metered.points,
      costCnyMicros: metered.costCnyMicros,
      planCode: input.planCode,
      usageBasis,
    });
    return {
      ok: true,
      quote: {
        quoteVersion: 1,
        quoteId: input.quoteId ?? defaultQuoteId(),
        meterKey: input.rule.meterKey,
        rateCardVersion: input.rule.version,
        pricingMode: 'USAGE_ESTIMATE',
        quotedPoints: metered.points,
        costCnyMicros: metered.costCnyMicros,
        planCode: input.planCode,
        usageBasis,
        quotedAt: input.now.toISOString(),
        expiresAt: new Date(input.now.getTime() + input.ttlMs).toISOString(),
        snapshotDigest,
      },
    };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/** 核验固定价锁定报价（纯函数，绝不内部抛错，统一返回结构化校验结果） */
export function verifyFixedPriceQuoteForSettlement(input: {
  readonly quote: BillingQuoteSnapshot;
  readonly expectedMeterKey: string;
  readonly versionRule: PricingMeterRuleSnapshot | null;
  readonly versionStatus: PricingMeterStatus | null;
  readonly now: Date;
  readonly approvalExpiresAt?: Date | null;
}): QuoteVerificationResult {
  if (
    input.quote.pricingMode !== 'FIXED_PRICE' ||
    input.quote.meterKey !== input.expectedMeterKey ||
    input.quote.quotedPoints === null ||
    input.quote.quotedPoints <= 0 ||
    input.quote.costCnyMicros === null ||
    input.quote.costCnyMicros < 0
  ) {
    return { status: 'INVALID_SNAPSHOT', reason: '报价模式、计量项或金额与固定价结算不匹配' };
  }
  const quotedMs = Date.parse(input.quote.quotedAt);
  const quoteExpiresMs = Date.parse(input.quote.expiresAt);
  if (!Number.isFinite(quotedMs) || !Number.isFinite(quoteExpiresMs) || quoteExpiresMs <= quotedMs) {
    return { status: 'INVALID_SNAPSHOT', reason: '报价时间区间非法' };
  }
  const effectiveDeadlineMs = input.approvalExpiresAt
    ? Math.min(quoteExpiresMs, input.approvalExpiresAt.getTime())
    : quoteExpiresMs;
  if (input.now.getTime() >= effectiveDeadlineMs) {
    return { status: 'EXPIRED', reason: '报价已超过有效期，请重新发起' };
  }
  if (
    !input.versionRule ||
    input.versionRule.meterKey !== input.expectedMeterKey ||
    input.versionRule.version !== input.quote.rateCardVersion ||
    input.versionStatus !== 'ACTIVE'
  ) {
    return { status: 'VERSION_MISMATCH', reason: '对应版本的生效计价规则快照缺失或非 ACTIVE 状态' };
  }
  const calc = computeFixedPriceAmounts(input.versionRule, new Date(quotedMs), input.quote.planCode);
  if (!calc.ok) {
    return { status: 'VERSION_MISMATCH', reason: calc.reason };
  }
  const expectedDigest = computeQuoteSnapshotDigest({
    quoteVersion: 1,
    meterKey: input.versionRule.meterKey,
    rateCardVersion: input.versionRule.version,
    pricingMode: 'FIXED_PRICE',
    quotedPoints: calc.quotedPoints,
    costCnyMicros: calc.costCnyMicros,
    planCode: input.quote.planCode,
  });
  if (
    calc.quotedPoints !== input.quote.quotedPoints ||
    calc.costCnyMicros !== input.quote.costCnyMicros ||
    expectedDigest !== input.quote.snapshotDigest
  ) {
    return { status: 'VERSION_MISMATCH', reason: '锁定报价与历史版本快照不一致' };
  }
  return {
    status: 'VALID',
    quote: input.quote as FixedPriceQuoteSnapshot,
  };
}
