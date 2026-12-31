import type {
  OffPeakScheduleRule,
  PlanCode,
  PlanDiscountBpsMap,
  PricingChargeConfig,
  PricingCostConfig,
  PricingMeterEntity,
} from '@lingshu/shared';
import { yuanStringToMicros } from '@lingshu/shared/money';
import {
  parseFoldToDiscountBps,
  parseMultiplierToMarkupBps,
  parsePriceBasisUnits,
} from './pricing-units';
import {
  PLAN_DISCOUNT_FIELDS,
  type PricingMeterFormState,
} from './pricing-meter-form.model';

/** 严格解析套餐折数（保存前使用，非法值抛错） */
export function parsePlanDiscountBpsStrict(
  planDiscountTexts: Record<PlanCode, string>,
  originalPlanDiscountBps?: PlanDiscountBpsMap,
): PlanDiscountBpsMap {
  const map: Partial<Record<PlanCode, number>> = {};
  for (const { code } of PLAN_DISCOUNT_FIELDS) {
    const parsed = parseFoldToDiscountBps(planDiscountTexts[code], originalPlanDiscountBps?.[code]);
    if (!parsed.ok) throw new Error(parsed.error);
    if (parsed.bps !== undefined) map[code] = parsed.bps;
  }
  return map;
}

/** 宽松解析套餐折数（毛利试算预览使用，忽略未输入完的非法值） */
export function buildPlanDiscountBpsForPreview(
  planDiscountTexts: Record<PlanCode, string>,
  originalPlanDiscountBps?: PlanDiscountBpsMap,
): PlanDiscountBpsMap {
  const map: Partial<Record<PlanCode, number>> = {};
  for (const { code } of PLAN_DISCOUNT_FIELDS) {
    const parsed = parseFoldToDiscountBps(planDiscountTexts[code], originalPlanDiscountBps?.[code]);
    if (parsed.ok && parsed.bps !== undefined) map[code] = parsed.bps;
  }
  return map;
}

/** 由表单状态构建峰谷时段规则（启用时校验窗口/折扣/节假日） */
export function buildOffPeakSchedule(
  state: Pick<
    PricingMeterFormState,
    'offPeakEnabled' | 'peakWindows' | 'offPeakDiscountText' | 'holidayDatesText'
  >,
): OffPeakScheduleRule | undefined {
  if (!state.offPeakEnabled) return undefined;
  if (state.peakWindows.length === 0) {
    throw new Error('已启用峰谷计价，请至少添加一个高峰时段');
  }
  const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;
  for (const w of state.peakWindows) {
    if (w.weekdays.length === 0) throw new Error('高峰时段需至少选择一个工作日');
    if (!timeRe.test(w.startTime) || !timeRe.test(w.endTime)) {
      throw new Error('高峰时段起止时间须为合法的 24 小时制 HH:mm（如 09:00）');
    }
    if (w.endTime <= w.startTime) {
      throw new Error('高峰时段结束时间必须晚于开始时间');
    }
  }
  const discount = Number(state.offPeakDiscountText.trim());
  if (!Number.isFinite(discount) || discount < 0.001 || discount > 10) {
    throw new Error('谷时段折扣须为 0.001 ~ 10 折之间的数值（如 8.5 表示 8.5 折）');
  }
  const offPeakDiscountBps = Math.max(1, Math.round(discount * 1000));
  const holidayDates = state.holidayDatesText
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const d of holidayDates) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
      throw new Error(`节假日日期「${d}」格式须为 YYYY-MM-DD`);
    }
  }
  return {
    enabled: true,
    timezone: 'Asia/Shanghai',
    peakWindows: state.peakWindows.map((w) => ({
      weekdays: [...w.weekdays],
      startTime: w.startTime,
      endTime: w.endTime,
    })),
    offPeakDiscountBps,
    ...(holidayDates.length > 0 ? { holidayDates } : {}),
  };
}

/** 严格解析非负整数（允许 0，禁止用 || 吞掉 0 值） */
export function parseNonNegativeIntStrict(raw: string, label: string): number {
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    throw new Error(`${label}必须为非负整数（如 0 或正整数）`);
  }
  const val = Number(trimmed);
  if (!Number.isSafeInteger(val) || val < 0) {
    throw new Error(`${label}超出合法安全整数范围`);
  }
  return val;
}

/** 严格解析 FLAT_UNIT 计费步长（1 ~ 1,000,000 正整数） */
export function parseUnitStepStrict(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    throw new Error('计费步长须为 1 ~ 1,000,000 之间的正整数');
  }
  const val = Number(trimmed);
  if (!Number.isSafeInteger(val) || val < 1 || val > 1_000_000) {
    throw new Error('计费步长须为 1 ~ 1,000,000 之间的正整数');
  }
  return val;
}

/** 构造提交到后端的 costConfig 与 chargeConfig */
export function buildPricingMeterConfigs(
  state: PricingMeterFormState,
  ctx: {
    readonly editingMeter: PricingMeterEntity | null;
    readonly supportsPromptCache: boolean;
    readonly hasOutputTokens: boolean;
    readonly originalMarkupBps?: number;
  },
): { costConfig: PricingCostConfig; chargeConfig: PricingChargeConfig } {
  const offPeakSchedule = buildOffPeakSchedule(state);
  const costConfig: PricingCostConfig =
    state.mode === 'LLM_TOKEN'
      ? {
          mode: 'LLM_TOKEN',
          inputUncachedPricePerMillionMicros: yuanStringToMicros(state.inputUncachedYuan.trim()),
          inputCachedPricePerMillionMicros: ctx.supportsPromptCache
            ? yuanStringToMicros(state.inputCachedYuan.trim() || '0')
            : 0,
          outputPricePerMillionMicros: ctx.hasOutputTokens ? yuanStringToMicros(state.outputYuan.trim()) : 0,
          ...(offPeakSchedule ? { offPeakSchedule } : {}),
        }
      : buildFlatUnitCostConfig(state);

  const chargeConfig = buildChargeConfig(state, ctx);
  return { costConfig, chargeConfig };
}

function buildFlatUnitCostConfig(state: PricingMeterFormState): PricingCostConfig {
  const parsedBasis = parsePriceBasisUnits(state.priceBasisText);
  if (!parsedBasis.ok) throw new Error(parsedBasis.error);
  const unitStep = parseUnitStepStrict(state.unitStepText);
  return {
    mode: 'FLAT_UNIT',
    unitName: state.unitName.trim() || '次',
    unitStep,
    roundingMode: state.roundingMode,
    ...(parsedBasis.basis > 1 ? { priceBasisUnits: parsedBasis.basis } : {}),
    unitCostMicros: yuanStringToMicros(state.unitCostYuan.trim()),
  };
}

function buildChargeConfig(
  state: PricingMeterFormState,
  ctx: {
    readonly supportsPromptCache: boolean;
    readonly hasOutputTokens: boolean;
    readonly originalMarkupBps?: number;
  },
): PricingChargeConfig {
  if (state.strategy === 'PLATFORM_ABSORBED') {
    return { strategy: 'PLATFORM_ABSORBED' };
  }
  if (state.strategy === 'COST_MARKUP') {
    const parsedMarkup = parseMultiplierToMarkupBps(state.multiplierText, ctx.originalMarkupBps);
    if (!parsedMarkup.ok) throw new Error(parsedMarkup.error);
    return {
      strategy: 'COST_MARKUP',
      markupBps: parsedMarkup.bps,
      pointFaceValueMicros: 10_000,
      offPeakBenefitMode: ctx.supportsPromptCache ? state.offPeakBenefitMode : 'PLATFORM_ARBITRAGE',
      cacheBenefitMode: ctx.supportsPromptCache ? state.cacheBenefitMode : 'PLATFORM_ARBITRAGE',
    };
  }
  if (state.mode === 'LLM_TOKEN') {
    const inputUncachedPointsPerMillion = parseNonNegativeIntStrict(
      state.inputUncachedPointsPerMillion,
      '百万未缓存输入固定扣分',
    );
    const outputPointsPerMillion = ctx.hasOutputTokens
      ? parseNonNegativeIntStrict(state.outputPointsPerMillion, '百万输出固定扣分')
      : 0;
    const inputCachedPointsPerMillion = ctx.supportsPromptCache
      ? parseNonNegativeIntStrict(state.inputCachedPointsPerMillion || '0', '百万缓存命中输入固定扣分')
      : 0;
    return {
      strategy: 'FIXED_POINTS',
      inputUncachedPointsPerMillion,
      inputCachedPointsPerMillion,
      outputPointsPerMillion,
      ...(ctx.supportsPromptCache
        ? {
            offPeakBenefitMode: state.offPeakBenefitMode,
            cacheBenefitMode: state.cacheBenefitMode,
          }
        : {}),
    };
  }
  return {
    strategy: 'FIXED_POINTS',
    pointsPerUnit: parseNonNegativeIntStrict(state.pointsPerUnit, '每单位固定扣分'),
  };
}
