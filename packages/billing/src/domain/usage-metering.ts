import {
  AppError,
  BPS_BASE,
  type MeteringUsageInput,
  type OffPeakScheduleRule,
  type PlanCode,
  type PricingCostConfig,
  type PricingMeterRuleSnapshot,
} from '@lingshu/shared';

/**
 * 985 双轨用量计量、峰谷判定与毛利试算纯函数引擎（零 I/O，全 BigInt 单次向上取整）
 *
 * 关键不变量：
 * 1. COGS 进价轨道与对外扣分轨道解耦，均在未除缩放分子上执行全局单次 ceilDivBigInt（F-01），消除小用量叠加放大误差；
 * 2. 有任一正向物理用量时最低扣 1 积分（防白嫖），全零用量时扣 0 积分且成本 0（BR-07）；
 * 3. 时间通过 occurredAt 显式注入，无系统时钟隐式依赖（NFR-01）。
 */

const ONE_MILLION = 1_000_000n;
const BPS_BIGINT = BigInt(BPS_BASE);
const SHANGHAI_OFFSET_MS = 8 * 3_600_000;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);

/** 安全将 BigInt 转为 JS 安全整数，防止极端大用量静默丢精度（P2-3） */
function toSafeInteger(value: bigint, label = '计量结果'): number {
  if (value > MAX_SAFE_BIGINT || value < MIN_SAFE_BIGINT) {
    throw AppError.validation({ usage: [`${label}超出安全整数范围`] }, `${label}超出安全整数范围`);
  }
  return Number(value);
}

/** 固定工作日高峰/低谷参考时间点（2026-01-07 为周三，仅用于毛利试算） */
const SIMULATE_PEAK_AT = new Date('2026-01-07T10:00:00+08:00');
const SIMULATE_OFF_PEAK_AT = new Date('2026-01-07T23:00:00+08:00');

const WEEKDAY_MAP: Readonly<Record<string, number>> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

export interface UsageMeteringResult {
  readonly points: number;
  readonly costCnyMicros: number;
  readonly isOffPeak: boolean;
  readonly breakdown: Record<string, unknown>;
}

export interface MarginScenarioReport {
  readonly scenario: 'PEAK' | 'OFF_PEAK';
  readonly occurredAt: string;
  readonly isOffPeak: boolean;
  readonly points: number;
  readonly costCnyMicros: number;
  readonly estimatedRevenueMicros: number;
  readonly grossProfitMicros: number;
  /** 毛利率基点（10000 = 100%，可为负数表示亏损） */
  readonly grossMarginBps: number;
  readonly belowThreshold: boolean;
}

export interface MarginSimulationReport {
  readonly meterKey: string;
  readonly isPlatformAbsorbed: boolean;
  readonly revenuePerPointMicros: number;
  readonly minGrossMarginBps: number;
  readonly peak: MarginScenarioReport;
  readonly offPeak: MarginScenarioReport;
  readonly belowThreshold: boolean;
  readonly warnings: readonly string[];
}

/** 非负整数精确向上取整除法（全 BigInt 杜绝溢出与浮点漂移） */
export function ceilDivBigInt(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) {
    throw new RangeError('denominator must be positive');
  }
  if (numerator <= 0n) return 0n;
  return (numerator + denominator - 1n) / denominator;
}

function parseHhMmToMinutes(value: string): number {
  const [h, m] = value.split(':').map(Number);
  return h! * 60 + m!;
}

/** 提取指定 IANA 时区下的 ISO 星期（1..7）、当日分钟数（0..1439）与 YYYY-MM-DD */
function extractLocalClock(
  occurredAt: Date,
  timezone: string,
): { readonly weekday: number; readonly minuteOfDay: number; readonly dateYmd: string } {
  if (timezone === 'Asia/Shanghai') {
    const shifted = new Date(occurredAt.getTime() + SHANGHAI_OFFSET_MS);
    const utcDay = shifted.getUTCDay();
    const weekday = utcDay === 0 ? 7 : utcDay;
    const minuteOfDay = shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
    const yyyy = shifted.getUTCFullYear();
    const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(shifted.getUTCDate()).padStart(2, '0');
    return { weekday, minuteOfDay, dateYmd: `${yyyy}-${mm}-${dd}` };
  }

  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = fmt.formatToParts(occurredAt);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const weekday = WEEKDAY_MAP[map.weekday ?? 'Mon'] ?? 1;
  const minuteOfDay = Number(map.hour ?? 0) * 60 + Number(map.minute ?? 0);
  const dateYmd = `${map.year}-${map.month}-${map.day}`;
  return { weekday, minuteOfDay, dateYmd };
}

/** 峰谷时段纯函数判定：显式接收 occurredAt，落在任一 peakWindow 为高峰（false），其余为低谷（true） */
export function isOffPeakTimestamp(occurredAt: Date, schedule?: OffPeakScheduleRule): boolean {
  if (!schedule?.enabled || schedule.peakWindows.length === 0) return false;

  const tz = schedule.timezone || 'Asia/Shanghai';
  const { weekday, minuteOfDay, dateYmd } = extractLocalClock(occurredAt, tz);
  if (schedule.holidayDates?.includes(dateYmd)) return true;

  const inPeakWindow = schedule.peakWindows.some((w) => {
    if (!w.weekdays.includes(weekday)) return false;
    const startMin = parseHhMmToMinutes(w.startTime);
    const endMin = parseHhMmToMinutes(w.endTime);
    return minuteOfDay >= startMin && minuteOfDay < endMin;
  });
  return !inPeakWindow;
}

function calculateLlmTokenMetering(
  rule: PricingMeterRuleSnapshot,
  costConfig: Extract<PricingCostConfig, { mode: 'LLM_TOKEN' }>,
  usage: Extract<MeteringUsageInput, { mode: 'LLM_TOKEN' }>,
  occurredAt: Date,
  planDiscountBps: bigint,
): UsageMeteringResult {
  const inUncached = BigInt(Math.max(0, Math.trunc(usage.inputUncachedTokens)));
  const inCached = BigInt(Math.max(0, Math.trunc(usage.inputCachedTokens ?? 0)));
  const cacheWrite = BigInt(Math.max(0, Math.trunc(usage.cacheWriteTokens ?? 0)));
  const outTokens = BigInt(Math.max(0, Math.trunc(usage.outputTokens)));

  if (inUncached + inCached + cacheWrite + outTokens === 0n) {
    return { points: 0, costCnyMicros: 0, isOffPeak: false, breakdown: { mode: 'LLM_TOKEN', zeroUsage: true } };
  }

  const isOffPeak = isOffPeakTimestamp(occurredAt, costConfig.offPeakSchedule);
  const offPeakBps = isOffPeak ? BigInt(costConfig.offPeakSchedule?.offPeakDiscountBps ?? BPS_BASE) : BPS_BIGINT;

  const pUncached = BigInt(costConfig.inputUncachedPricePerMillionMicros);
  const pCached = BigInt(costConfig.inputCachedPricePerMillionMicros);
  const pCacheWrite = BigInt(costConfig.cacheWritePricePerMillionMicros);
  const pOutput = BigInt(costConfig.outputPricePerMillionMicros);

  // COGS 轨道：在未除缩放分子（10^-6 微元）上执行全局单次 ceilDivBigInt（F-01）
  const rawPeakCostScaled =
    inUncached * pUncached + inCached * pCached + cacheWrite * pCacheWrite + outTokens * pOutput;
  const actualCostMicros = ceilDivBigInt(rawPeakCostScaled * offPeakBps, ONE_MILLION * BPS_BIGINT);

  // 平台承担策略：精确核算采购成本，对外扣分固定为 0（不受最低 1 积分约束）
  if (rule.chargeConfig.strategy === 'PLATFORM_ABSORBED') {
    return {
      points: 0,
      costCnyMicros: toSafeInteger(actualCostMicros, '采购成本'),
      isOffPeak,
      breakdown: {
        mode: 'LLM_TOKEN',
        inputUncachedTokens: Number(inUncached),
        inputCachedTokens: Number(inCached),
        cacheWriteTokens: Number(cacheWrite),
        outputTokens: Number(outTokens),
        offPeakBps: Number(offPeakBps),
        planDiscountBps: Number(planDiscountBps),
        platformAbsorbed: true,
      },
    };
  }

  // 扣分轨道：同样基于未除缩放分子单次 ceilDivBigInt，零中间取整叠加误差
  let computedPoints: bigint;
  if (rule.chargeConfig.strategy === 'COST_MARKUP') {
    const effectiveCachedPrice =
      rule.chargeConfig.cacheBenefitMode === 'PLATFORM_ARBITRAGE' ? pUncached : pCached;
    const rawBasisPeakScaled =
      inUncached * pUncached + inCached * effectiveCachedPrice + cacheWrite * pCacheWrite + outTokens * pOutput;
    const chargeOffPeakBps = rule.chargeConfig.offPeakBenefitMode === 'PASS_THROUGH' ? offPeakBps : BPS_BIGINT;
    const numerator =
      rawBasisPeakScaled * chargeOffPeakBps * BigInt(rule.chargeConfig.markupBps) * planDiscountBps;
    const denominator =
      ONE_MILLION * BigInt(rule.chargeConfig.pointFaceValueMicros) * BPS_BIGINT * BPS_BIGINT * BPS_BIGINT;
    computedPoints = ceilDivBigInt(numerator, denominator);
  } else {
    const cachedRate =
      rule.chargeConfig.cacheBenefitMode === 'PLATFORM_ARBITRAGE'
        ? BigInt(rule.chargeConfig.inputUncachedPointsPerMillion ?? 0)
        : BigInt(rule.chargeConfig.inputCachedPointsPerMillion ?? 0);
    const chargeOffPeakBps = rule.chargeConfig.offPeakBenefitMode === 'PASS_THROUGH' ? offPeakBps : BPS_BIGINT;
    const weightedTokens =
      inUncached * BigInt(rule.chargeConfig.inputUncachedPointsPerMillion ?? 0) +
      inCached * cachedRate +
      cacheWrite * BigInt(rule.chargeConfig.cacheWritePointsPerMillion ?? 0) +
      outTokens * BigInt(rule.chargeConfig.outputPointsPerMillion ?? 0);
    computedPoints = ceilDivBigInt(
      weightedTokens * chargeOffPeakBps * planDiscountBps,
      ONE_MILLION * BPS_BIGINT * BPS_BIGINT,
    );
  }

  return {
    points: computedPoints < 1n ? 1 : toSafeInteger(computedPoints, '应扣积分'),
    costCnyMicros: toSafeInteger(actualCostMicros, '采购成本'),
    isOffPeak,
    breakdown: {
      mode: 'LLM_TOKEN',
      inputUncachedTokens: Number(inUncached),
      inputCachedTokens: Number(inCached),
      cacheWriteTokens: Number(cacheWrite),
      outputTokens: Number(outTokens),
      offPeakBps: Number(offPeakBps),
      planDiscountBps: Number(planDiscountBps),
    },
  };
}

/** 双轨用量计量纯函数：同时计算对外应扣积分 points 与真实采购成本 costCnyMicros */
export function calculateUsageMetering(params: {
  readonly rule: PricingMeterRuleSnapshot;
  readonly usage: MeteringUsageInput;
  readonly occurredAt: Date;
  readonly planCode?: PlanCode;
}): UsageMeteringResult {
  const { rule, usage, occurredAt, planCode } = params;
  if (rule.costConfig.mode !== usage.mode) {
    throw AppError.validation({
      usage: [`计量形态不匹配：规则为 ${rule.costConfig.mode}，入参为 ${usage.mode}`],
    });
  }

  const discountVal =
    planCode && rule.planDiscountBps?.[planCode] !== undefined ? rule.planDiscountBps[planCode]! : BPS_BASE;
  const planDiscountBps = BigInt(discountVal);

  if (rule.costConfig.mode === 'LLM_TOKEN' && usage.mode === 'LLM_TOKEN') {
    return calculateLlmTokenMetering(rule, rule.costConfig, usage, occurredAt, planDiscountBps);
  }

  const flatCost = rule.costConfig as Extract<PricingCostConfig, { mode: 'FLAT_UNIT' }>;
  const rawQty = BigInt(Math.max(0, Math.trunc((usage as Extract<MeteringUsageInput, { mode: 'FLAT_UNIT' }>).quantity)));
  if (rawQty === 0n) {
    return { points: 0, costCnyMicros: 0, isOffPeak: false, breakdown: { mode: 'FLAT_UNIT', billableUnits: 0 } };
  }

  const step = BigInt(Math.max(1, Math.trunc(flatCost.unitStep)));
  const basis = BigInt(Math.max(1, Math.trunc(flatCost.priceBasisUnits ?? 1)));
  const billableUnits = flatCost.roundingMode === 'CEIL' ? ceilDivBigInt(rawQty, step) : rawQty / step;
  const rawCostNumerator = billableUnits * BigInt(Math.trunc(flatCost.unitCostMicros));
  // COGS 轨道：每 priceBasisUnits 个计费步长块对应 unitCostMicros 微元，单次 BigInt 向上取整
  const costCnyMicros = ceilDivBigInt(rawCostNumerator, basis);

  // 平台承担策略：精确记录采购成本，对外固定 0 扣分
  if (rule.chargeConfig.strategy === 'PLATFORM_ABSORBED') {
    return {
      points: 0,
      costCnyMicros: toSafeInteger(costCnyMicros, '采购成本'),
      isOffPeak: false,
      breakdown: {
        mode: 'FLAT_UNIT',
        unitName: flatCost.unitName,
        rawQuantity: Number(rawQty),
        billableUnits: Number(billableUnits),
        priceBasisUnits: Number(basis),
        planDiscountBps: Number(planDiscountBps),
        platformAbsorbed: true,
      },
    };
  }

  const computedPoints =
    rule.chargeConfig.strategy === 'FIXED_POINTS'
      ? ceilDivBigInt(billableUnits * BigInt(rule.chargeConfig.pointsPerUnit ?? 0) * planDiscountBps, BPS_BIGINT)
      : ceilDivBigInt(
          rawCostNumerator * BigInt(rule.chargeConfig.markupBps) * planDiscountBps,
          basis * BigInt(rule.chargeConfig.pointFaceValueMicros) * BPS_BIGINT * BPS_BIGINT,
        );

  return {
    points: computedPoints < 1n ? 1 : toSafeInteger(computedPoints, '应扣积分'),
    costCnyMicros: toSafeInteger(costCnyMicros, '采购成本'),
    isOffPeak: false,
    breakdown: {
      mode: 'FLAT_UNIT',
      unitName: flatCost.unitName,
      rawQuantity: Number(rawQty),
      billableUnits: Number(billableUnits),
      priceBasisUnits: Number(basis),
      planDiscountBps: Number(planDiscountBps),
    },
  };
}

function buildMarginScenario(params: {
  readonly scenario: 'PEAK' | 'OFF_PEAK';
  readonly occurredAt: Date;
  readonly rule: PricingMeterRuleSnapshot;
  readonly sampleUsage: MeteringUsageInput;
  readonly revenuePerPointMicros: number;
  readonly minGrossMarginBps: number;
  readonly planCode?: PlanCode;
}): MarginScenarioReport {
  const res = calculateUsageMetering({
    rule: params.rule,
    usage: params.sampleUsage,
    occurredAt: params.occurredAt,
    planCode: params.planCode,
  });
  const revenue = BigInt(res.points) * BigInt(params.revenuePerPointMicros);
  const cost = BigInt(res.costCnyMicros);
  const profit = revenue - cost;
  const grossMarginBps = revenue > 0n ? Number((profit * BPS_BIGINT) / revenue) : cost > 0n ? -BPS_BASE : 0;

  const isPlatformAbsorbed = params.rule.chargeConfig.strategy === 'PLATFORM_ABSORBED';
  return {
    scenario: params.scenario,
    occurredAt: params.occurredAt.toISOString(),
    isOffPeak: res.isOffPeak,
    points: res.points,
    costCnyMicros: res.costCnyMicros,
    estimatedRevenueMicros: toSafeInteger(revenue, '理论标价收入'),
    grossProfitMicros: toSafeInteger(profit, '理论毛利'),
    grossMarginBps,
    belowThreshold: isPlatformAbsorbed ? false : grossMarginBps < params.minGrossMarginBps,
  };
}

/** 管理端改价前高峰/低谷毛利试算与红线预警纯函数（FR-06, BR-09） */
export function simulatePricingMargin(params: {
  readonly rule: PricingMeterRuleSnapshot;
  readonly sampleUsage: MeteringUsageInput;
  readonly revenuePerPointMicros?: number;
  readonly minGrossMarginBps?: number;
  readonly planCode?: PlanCode;
}): MarginSimulationReport {
  const revenuePerPointMicros = params.revenuePerPointMicros ?? 10_000;
  const minGrossMarginBps = params.minGrossMarginBps ?? 5_000;

  const peak = buildMarginScenario({
    scenario: 'PEAK',
    occurredAt: SIMULATE_PEAK_AT,
    rule: params.rule,
    sampleUsage: params.sampleUsage,
    revenuePerPointMicros,
    minGrossMarginBps,
    planCode: params.planCode,
  });
  const offPeak = buildMarginScenario({
    scenario: 'OFF_PEAK',
    occurredAt: SIMULATE_OFF_PEAK_AT,
    rule: params.rule,
    sampleUsage: params.sampleUsage,
    revenuePerPointMicros,
    minGrossMarginBps,
    planCode: params.planCode,
  });

  const isPlatformAbsorbed = params.rule.chargeConfig.strategy === 'PLATFORM_ABSORBED';
  const warnings: string[] = [];
  if (!isPlatformAbsorbed) {
    if (peak.belowThreshold) {
      warnings.push(`高峰场景毛利率 ${peak.grossMarginBps} bps 低于预警红线 ${minGrossMarginBps} bps`);
    }
    if (offPeak.belowThreshold) {
      warnings.push(`低谷场景毛利率 ${offPeak.grossMarginBps} bps 低于预警红线 ${minGrossMarginBps} bps`);
    }
  }

  return {
    meterKey: params.rule.meterKey,
    isPlatformAbsorbed,
    revenuePerPointMicros,
    minGrossMarginBps,
    peak,
    offPeak,
    belowThreshold: isPlatformAbsorbed ? false : peak.belowThreshold || offPeak.belowThreshold,
    warnings,
  };
}
