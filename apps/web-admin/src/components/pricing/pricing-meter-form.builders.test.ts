import { describe, expect, it } from 'vitest';
import type { PricingMeterEntity, PricingMeterId } from '@lingshu/shared';
import { createInitialPricingMeterFormState } from './pricing-meter-form.model';
import { buildPricingMeterConfigs } from './pricing-meter-form.builders';

function makeLlmMeter(overrides: Partial<PricingMeterEntity> = {}): PricingMeterEntity {
  return {
    id: 'mtr_test' as PricingMeterId,
    meterKey: 'llm.deepseek.deepseek-chat',
    displayName: 'DeepSeek 主力对话模型',
    mode: 'LLM_TOKEN',
    status: 'ACTIVE',
    version: 1,
    costConfig: {
      mode: 'LLM_TOKEN',
      inputUncachedPricePerMillionMicros: 2_000_000,
      inputCachedPricePerMillionMicros: 200_000,
      outputPricePerMillionMicros: 8_000_000,
    },
    chargeConfig: {
      strategy: 'COST_MARKUP',
      markupBps: 25_000,
      pointFaceValueMicros: 10_000,
      offPeakBenefitMode: 'PLATFORM_ARBITRAGE',
      cacheBenefitMode: 'PASS_THROUGH',
    },
    freeOnFailure: true,
    planDiscountBps: {},
    updatedBy: 'usr_admin',
    changeNote: '',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('pricing-meter-form builders (Feature 900)', () => {
  it('编辑 COST_MARKUP 规则保存时不会将 cacheBenefitMode 静默覆盖为 offPeakBenefitMode', () => {
    const meter = makeLlmMeter();
    const state = createInitialPricingMeterFormState(meter);
    expect(state.offPeakBenefitMode).toBe('PLATFORM_ARBITRAGE');
    expect(state.cacheBenefitMode).toBe('PASS_THROUGH');

    const { costConfig, chargeConfig } = buildPricingMeterConfigs(state, {
      editingMeter: meter,
      supportsPromptCache: true,
      hasOutputTokens: true,
      originalMarkupBps: 25_000,
    });
    expect(costConfig).not.toHaveProperty('cacheWritePricePerMillionMicros');
    expect(chargeConfig).toEqual({
      strategy: 'COST_MARKUP',
      markupBps: 25_000,
      pointFaceValueMicros: 10_000,
      offPeakBenefitMode: 'PLATFORM_ARBITRAGE',
      cacheBenefitMode: 'PASS_THROUGH',
    });
  });

  it('LLM_TOKEN + FIXED_POINTS 支持三维独立固定扣分且允许填 0 不被 || 200 吞掉', () => {
    const meter = makeLlmMeter({
      chargeConfig: {
        strategy: 'FIXED_POINTS',
        inputUncachedPointsPerMillion: 0,
        inputCachedPointsPerMillion: 50,
        outputPointsPerMillion: 1200,
        offPeakBenefitMode: 'PLATFORM_ARBITRAGE',
        cacheBenefitMode: 'PASS_THROUGH',
      },
    });
    const state = createInitialPricingMeterFormState(meter);
    expect(state.inputUncachedPointsPerMillion).toBe('0');
    expect(state.inputCachedPointsPerMillion).toBe('50');
    expect(state.outputPointsPerMillion).toBe('1200');

    const { chargeConfig } = buildPricingMeterConfigs(state, {
      editingMeter: meter,
      supportsPromptCache: true,
      hasOutputTokens: true,
    });
    expect(chargeConfig).toEqual({
      strategy: 'FIXED_POINTS',
      inputUncachedPointsPerMillion: 0,
      inputCachedPointsPerMillion: 50,
      outputPointsPerMillion: 1200,
      offPeakBenefitMode: 'PLATFORM_ARBITRAGE',
      cacheBenefitMode: 'PASS_THROUGH',
    });
  });

  it('FLAT_UNIT 支持配置 unitStep 与 roundingMode 且允许 pointsPerUnit 为 0', () => {
    const state = {
      ...createInitialPricingMeterFormState(null),
      mode: 'FLAT_UNIT' as const,
      strategy: 'FIXED_POINTS' as const,
      unitName: '分钟',
      unitStepText: '60',
      roundingMode: 'EXACT' as const,
      unitCostYuan: '0.10',
      pointsPerUnit: '0',
    };
    const { costConfig, chargeConfig } = buildPricingMeterConfigs(state, {
      editingMeter: null,
      supportsPromptCache: false,
      hasOutputTokens: false,
    });
    expect(costConfig).toEqual({
      mode: 'FLAT_UNIT',
      unitName: '分钟',
      unitStep: 60,
      roundingMode: 'EXACT',
      unitCostMicros: 100_000,
    });
    expect(chargeConfig).toEqual({
      strategy: 'FIXED_POINTS',
      pointsPerUnit: 0,
    });
  });
});
