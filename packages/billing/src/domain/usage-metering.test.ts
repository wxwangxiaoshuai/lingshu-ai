import { describe, expect, it } from 'vitest';
import type { PricingMeterRuleSnapshot } from '@lingshu/shared';
import { DEFAULT_PRICING_METERS } from './catalog-seed-data.js';
import {
  calculateUsageMetering,
  isOffPeakTimestamp,
  simulatePricingMargin,
} from './usage-metering.js';

function getRule(meterKey: string): PricingMeterRuleSnapshot {
  const seed = DEFAULT_PRICING_METERS.find((m) => m.meterKey === meterKey)!;
  return {
    meterKey: seed.meterKey,
    version: 1,
    mode: seed.mode,
    costConfig: seed.costConfig,
    chargeConfig: seed.chargeConfig,
    freeOnFailure: seed.freeOnFailure,
    planDiscountBps: seed.planDiscountBps,
  };
}

describe('packages/billing dual-track usage metering & margin simulation (AC-04, AC-05, AC-06, F-01)', () => {
  const peakAt = new Date('2026-01-07T10:00:00+08:00'); // 周三 10:00 CST（高峰）
  const offPeakAt = new Date('2026-01-07T23:00:00+08:00'); // 周三 23:00 CST（低谷）

  it('AC-04: LLM 四维 Token + 峰谷时段 + 双轨红利归属精准算价', () => {
    const deepseek = getRule('llm.deepseek.deepseek-chat');
    const usage = {
      mode: 'LLM_TOKEN' as const,
      inputUncachedTokens: 10_000,
      inputCachedTokens: 50_000,
      outputTokens: 2_000,
    };

    // 高峰进价：10k*2 + 50k*0.04 + 2k*8 = 20_000 + 2_000 + 16_000 = 38_000 微元
    // 2.5x 加成 / 10_000 = ceil(9.5) = 10 点
    const peakRes = calculateUsageMetering({ rule: deepseek, usage, occurredAt: peakAt });
    expect(peakRes.isOffPeak).toBe(false);
    expect(peakRes.costCnyMicros).toBe(38_000);
    expect(peakRes.points).toBe(10);

    // 默认 offPeakBenefitMode=PLATFORM_ARBITRAGE：低谷进价减半为 19_000，扣分仍为 10 点
    const offPeakArbitrage = calculateUsageMetering({ rule: deepseek, usage, occurredAt: offPeakAt });
    expect(offPeakArbitrage.isOffPeak).toBe(true);
    expect(offPeakArbitrage.costCnyMicros).toBe(19_000);
    expect(offPeakArbitrage.points).toBe(10);

    // 切换 offPeakBenefitMode=PASS_THROUGH：低谷扣分减半 ceil(4.75) = 5 点
    const passThroughRule: PricingMeterRuleSnapshot = {
      ...deepseek,
      chargeConfig:
        deepseek.chargeConfig.strategy === 'COST_MARKUP'
          ? { ...deepseek.chargeConfig, offPeakBenefitMode: 'PASS_THROUGH' }
          : deepseek.chargeConfig,
    };
    const offPeakPassThrough = calculateUsageMetering({
      rule: passThroughRule,
      usage,
      occurredAt: offPeakAt,
    });
    expect(offPeakPassThrough.costCnyMicros).toBe(19_000);
    expect(offPeakPassThrough.points).toBe(5);

    // 切换 cacheBenefitMode=PLATFORM_ARBITRAGE：缓存命中按未命中单价 2_000_000 算对外积分
    // 对外基准 = (10k + 50k)*2 + 2k*8 = 136_000 -> * 2.5 / 10_000 = 34 点
    const cacheArbitrageRule: PricingMeterRuleSnapshot = {
      ...deepseek,
      chargeConfig:
        deepseek.chargeConfig.strategy === 'COST_MARKUP'
          ? { ...deepseek.chargeConfig, cacheBenefitMode: 'PLATFORM_ARBITRAGE' }
          : deepseek.chargeConfig,
    };
    const cacheArbRes = calculateUsageMetering({ rule: cacheArbitrageRule, usage, occurredAt: peakAt });
    expect(cacheArbRes.costCnyMicros).toBe(38_000);
    expect(cacheArbRes.points).toBe(34);
  });

  it('AC-04 & F-01: 极小用量防白嫖最低 1 点、全零用量扣 0、单次 ceilDivBigInt 无叠加失真、1 亿 Token 防溢出', () => {
    const deepseek = getRule('llm.deepseek.deepseek-chat');

    // 极小正向用量 -> 最低 1 点
    const tiny = calculateUsageMetering({
      rule: deepseek,
      usage: { mode: 'LLM_TOKEN', inputUncachedTokens: 10, outputTokens: 0 },
      occurredAt: peakAt,
    });
    expect(tiny.points).toBe(1);
    expect(tiny.costCnyMicros).toBe(20);

    // F-01 反例：非整除小用量在四维同时出现时，单次向上取整保持精确 50% 低谷折算
    // 理论高峰 = (10*40_000 + 1*2_000_000)/1e6 = 2.4 微元 -> 高峰 ceil=3；低谷理论 1.2 微元 -> ceil=2（而非分维两次取整后的 3）
    const smallFractionalUsage = {
      mode: 'LLM_TOKEN' as const,
      inputUncachedTokens: 1,
      inputCachedTokens: 10,
      outputTokens: 0,
    };
    const fPeak = calculateUsageMetering({ rule: deepseek, usage: smallFractionalUsage, occurredAt: peakAt });
    const fOff = calculateUsageMetering({ rule: deepseek, usage: smallFractionalUsage, occurredAt: offPeakAt });
    expect(fPeak.costCnyMicros).toBe(3);
    expect(fOff.costCnyMicros).toBe(2);

    // 全零用量 -> 0 分 0 成本
    const zero = calculateUsageMetering({
      rule: deepseek,
      usage: { mode: 'LLM_TOKEN', inputUncachedTokens: 0, inputCachedTokens: 0, outputTokens: 0 },
      occurredAt: peakAt,
    });
    expect(zero.points).toBe(0);
    expect(zero.costCnyMicros).toBe(0);

    // 超大 1 亿 Token BigInt 防溢出验证：1e8 * 8e6 / 1e6 = 800_000_000 微元；* 2.5 / 10_000 = 200_000 点
    const huge = calculateUsageMetering({
      rule: deepseek,
      usage: { mode: 'LLM_TOKEN', inputUncachedTokens: 0, outputTokens: 100_000_000 },
      occurredAt: peakAt,
    });
    expect(huge.costCnyMicros).toBe(800_000_000);
    expect(huge.points).toBe(200_000);

    // 显式 planDiscountBps 生效验证
    const discountedRule: PricingMeterRuleSnapshot = {
      ...deepseek,
      planDiscountBps: { ENTERPRISE: 8_000 },
    };
    const discRes = calculateUsageMetering({
      rule: discountedRule,
      usage: { mode: 'LLM_TOKEN', inputUncachedTokens: 0, outputTokens: 1_000_000 },
      occurredAt: peakAt,
      planCode: 'ENTERPRISE',
    });
    // 原价 2_000 点 * 0.8 = 1_600 点
    expect(discRes.points).toBe(1_600);
  });

  it('AC-05: 通用按量工具计费与按分钟向上取整', () => {
    const geo = getRule('geo.probe');
    const geoRes = calculateUsageMetering({
      rule: geo,
      usage: { mode: 'FLAT_UNIT', quantity: 3 },
      occurredAt: peakAt,
    });
    expect(geoRes.points).toBe(15);
    expect(geoRes.costCnyMicros).toBe(45_000);

    const video: PricingMeterRuleSnapshot = {
      meterKey: 'test.video-remix',
      version: 1,
      mode: 'FLAT_UNIT',
      costConfig: {
        mode: 'FLAT_UNIT',
        unitName: '分钟',
        unitStep: 60,
        roundingMode: 'CEIL',
        unitCostMicros: 60_000,
      },
      chargeConfig: { strategy: 'FIXED_POINTS', pointsPerUnit: 20 },
      freeOnFailure: true,
      planDiscountBps: {},
    };
    const videoRes = calculateUsageMetering({
      rule: video,
      usage: { mode: 'FLAT_UNIT', quantity: 61 }, // 61 秒 -> 向上取整 2 分钟
      occurredAt: peakAt,
    });
    expect(videoRes.points).toBe(40);
    expect(videoRes.costCnyMicros).toBe(120_000);

    // AC-07: 新增 3 条业务扩展点位计量规则（978 升级 kb.ingest 基准预冻结为 3 点/页）
    const kbRes = calculateUsageMetering({
      rule: getRule('kb.ingest'),
      usage: { mode: 'FLAT_UNIT', quantity: 10 },
      occurredAt: peakAt,
    });
    expect(kbRes.points).toBe(30);
    expect(kbRes.costCnyMicros).toBe(50_000);

    const storageRes = calculateUsageMetering({
      rule: getRule('storage.overage'),
      usage: { mode: 'FLAT_UNIT', quantity: 5 },
      occurredAt: peakAt,
    });
    expect(storageRes.points).toBe(50);
    expect(storageRes.costCnyMicros).toBe(20_000);

    const tempHireRes = calculateUsageMetering({
      rule: getRule('agent.temp_hire'),
      usage: { mode: 'FLAT_UNIT', quantity: 2 },
      occurredAt: peakAt,
    });
    expect(tempHireRes.points).toBe(40);
    expect(tempHireRes.costCnyMicros).toBe(60_000);
  });

  it('AC-06: 毛利试算与红线预警', () => {
    const deepseek = getRule('llm.deepseek.deepseek-chat');
    const lowMarkupRule: PricingMeterRuleSnapshot = {
      ...deepseek,
      chargeConfig:
        deepseek.chargeConfig.strategy === 'COST_MARKUP'
          ? { ...deepseek.chargeConfig, markupBps: 11_000 }
          : deepseek.chargeConfig,
    };
    const sampleUsage = {
      mode: 'LLM_TOKEN' as const,
      inputUncachedTokens: 1_000_000,
      inputCachedTokens: 0,
      outputTokens: 1_000_000,
    };

    const badReport = simulatePricingMargin({ rule: lowMarkupRule, sampleUsage });
    expect(badReport.belowThreshold).toBe(true);
    expect(badReport.peak.belowThreshold).toBe(true);
    expect(badReport.warnings.length).toBeGreaterThan(0);

    const healthyReport = simulatePricingMargin({ rule: deepseek, sampleUsage });
    expect(healthyReport.belowThreshold).toBe(false);
    expect(healthyReport.peak.grossMarginBps).toBe(6_000); // 2.5x -> 60% 毛利
  });

  it('峰谷判定支持周末、节假日扩展位与非上海 IANA 时区', () => {
    const deepseek = getRule('llm.deepseek.deepseek-chat');
    const schedule =
      deepseek.costConfig.mode === 'LLM_TOKEN' ? deepseek.costConfig.offPeakSchedule! : undefined;
    // 周六 10:00 CST 为低谷
    expect(isOffPeakTimestamp(new Date('2026-01-10T10:00:00+08:00'), schedule)).toBe(true);
    // 命中节假日扩展位为低谷
    expect(
      isOffPeakTimestamp(new Date('2026-01-07T10:00:00+08:00'), {
        ...schedule!,
        holidayDates: ['2026-01-07'],
      }),
    ).toBe(true);
    // 其他 IANA 时区回退 Intl.DateTimeFormat
    expect(
      isOffPeakTimestamp(new Date('2026-01-07T02:00:00Z'), {
        ...schedule!,
        timezone: 'Asia/Tokyo', // 11:00 JST 落在 09:00-12:00 高峰窗
      }),
    ).toBe(false);
  });

  it('AC-01: FLAT_UNIT 支持大基数分母 priceBasisUnits（10 元 / 15 万次）精确 BigInt 计算与向后兼容', () => {
    const rule: PricingMeterRuleSnapshot = {
      meterKey: 'moderation.aliyun.text',
      version: 1,
      mode: 'FLAT_UNIT',
      costConfig: {
        mode: 'FLAT_UNIT',
        unitName: '次',
        unitStep: 1,
        roundingMode: 'CEIL',
        priceBasisUnits: 150_000,
        unitCostMicros: 10_000_000,
      },
      chargeConfig: {
        strategy: 'COST_MARKUP',
        markupBps: 30_000,
        pointFaceValueMicros: 10_000,
        offPeakBenefitMode: 'PLATFORM_ARBITRAGE',
        cacheBenefitMode: 'PLATFORM_ARBITRAGE',
      },
      freeOnFailure: true,
      planDiscountBps: {},
    };

    const one = calculateUsageMetering({
      rule,
      usage: { mode: 'FLAT_UNIT', quantity: 1 },
      occurredAt: new Date('2026-01-07T10:00:00+08:00'),
    });
    expect(one.costCnyMicros).toBe(67);
    expect(one.points).toBe(1);
    expect(one.breakdown.priceBasisUnits).toBe(150_000);

    const exactPack = calculateUsageMetering({
      rule,
      usage: { mode: 'FLAT_UNIT', quantity: 150_000 },
      occurredAt: new Date('2026-01-07T10:00:00+08:00'),
    });
    expect(exactPack.costCnyMicros).toBe(10_000_000);
    // 10 元 * 3 倍 = 30 元 = 3000 积分（未除 basis 单次 BigInt 精确无误差）
    expect(exactPack.points).toBe(3_000);

    const zero = calculateUsageMetering({
      rule,
      usage: { mode: 'FLAT_UNIT', quantity: 0 },
      occurredAt: new Date('2026-01-07T10:00:00+08:00'),
    });
    expect(zero.costCnyMicros).toBe(0);
    expect(zero.points).toBe(0);
  });

  it('AC-02 / AC-04: PLATFORM_ABSORBED 策略对 FLAT_UNIT 与 LLM_TOKEN 均返回 0 扣分且精确记 COGS，试算不误报红线', () => {
    const flatAbsorbed: PricingMeterRuleSnapshot = {
      meterKey: 'moderation.aliyun.text',
      version: 1,
      mode: 'FLAT_UNIT',
      costConfig: {
        mode: 'FLAT_UNIT',
        unitName: '次',
        unitStep: 1,
        roundingMode: 'CEIL',
        priceBasisUnits: 150_000,
        unitCostMicros: 10_000_000,
      },
      chargeConfig: { strategy: 'PLATFORM_ABSORBED' },
      freeOnFailure: true,
      planDiscountBps: {},
    };
    const flatRes = calculateUsageMetering({
      rule: flatAbsorbed,
      usage: { mode: 'FLAT_UNIT', quantity: 1 },
      occurredAt: new Date('2026-01-07T10:00:00+08:00'),
    });
    expect(flatRes.points).toBe(0);
    expect(flatRes.costCnyMicros).toBe(67);
    expect(flatRes.breakdown.platformAbsorbed).toBe(true);

    const sim = simulatePricingMargin({
      rule: flatAbsorbed,
      sampleUsage: { mode: 'FLAT_UNIT', quantity: 150_000 },
      minGrossMarginBps: 5_000,
    });
    expect(sim.isPlatformAbsorbed).toBe(true);
    expect(sim.belowThreshold).toBe(false);
    expect(sim.warnings).toEqual([]);
    expect(sim.peak.points).toBe(0);
    expect(sim.peak.costCnyMicros).toBe(10_000_000);

    const llmAbsorbed: PricingMeterRuleSnapshot = {
      meterKey: 'llm.internal.guard',
      version: 1,
      mode: 'LLM_TOKEN',
      costConfig: {
        mode: 'LLM_TOKEN',
        inputUncachedPricePerMillionMicros: 1_000_000,
        inputCachedPricePerMillionMicros: 0,
        outputPricePerMillionMicros: 2_000_000,
      },
      chargeConfig: { strategy: 'PLATFORM_ABSORBED' },
      freeOnFailure: true,
      planDiscountBps: {},
    };
    const llmRes = calculateUsageMetering({
      rule: llmAbsorbed,
      usage: { mode: 'LLM_TOKEN', inputUncachedTokens: 1_000, outputTokens: 500 },
      occurredAt: new Date('2026-01-07T10:00:00+08:00'),
    });
    expect(llmRes.points).toBe(0);
    expect(llmRes.costCnyMicros).toBe(2_000);
    expect(llmRes.breakdown.platformAbsorbed).toBe(true);
  });

  it('Feature 900: 隐式前缀缓存三维计量、独立红利归属与追爆规则 Seed 校验', () => {
    const deepseek = getRule('llm.deepseek.deepseek-chat');
    // 1. 历史快照兼容：含旧 cacheWritePricePerMillionMicros 仍可安全计算
    const legacySnapshot = {
      ...deepseek,
      costConfig: {
        ...deepseek.costConfig,
        cacheWritePricePerMillionMicros: 9_999_999,
      },
    } as unknown as PricingMeterRuleSnapshot;
    const res = calculateUsageMetering({
      rule: legacySnapshot,
      usage: { mode: 'LLM_TOKEN', inputUncachedTokens: 100_000, inputCachedTokens: 500_000, outputTokens: 100_000 },
      occurredAt: peakAt,
    });
    // 成本: 0.1*2M + 0.5*40k + 0.1*8M = 1_020_000 微元
    expect(res.costCnyMicros).toBe(1_020_000);
    // cacheBenefitMode='PASS_THROUGH', 2.5x, 1点=10k微元 -> 255 点
    expect(res.points).toBe(255);
    expect(res.breakdown).not.toHaveProperty('cacheWriteTokens');

    // 2. LLM_TOKEN + FIXED_POINTS 三维独立扣分（无 ×4 硬编码）
    const fixedLlm: PricingMeterRuleSnapshot = {
      meterKey: 'llm.fixed.test',
      version: 1,
      mode: 'LLM_TOKEN',
      costConfig: {
        mode: 'LLM_TOKEN',
        inputUncachedPricePerMillionMicros: 1_000_000,
        inputCachedPricePerMillionMicros: 100_000,
        outputPricePerMillionMicros: 3_000_000,
      },
      chargeConfig: {
        strategy: 'FIXED_POINTS',
        inputUncachedPointsPerMillion: 200,
        inputCachedPointsPerMillion: 20,
        outputPointsPerMillion: 500,
        cacheBenefitMode: 'PASS_THROUGH',
        offPeakBenefitMode: 'PLATFORM_ARBITRAGE',
      },
      freeOnFailure: true,
      planDiscountBps: {},
    };
    const fixedRes = calculateUsageMetering({
      rule: fixedLlm,
      usage: { mode: 'LLM_TOKEN', inputUncachedTokens: 1_000_000, inputCachedTokens: 1_000_000, outputTokens: 1_000_000 },
      occurredAt: peakAt,
    });
    expect(fixedRes.points).toBe(720);

    // 3. 追爆 3 条新计价项已入 Seed，废弃规则已移除
    expect(getRule('viral.deconstruct').chargeConfig.strategy).toBe('FIXED_POINTS');
    expect(getRule('viral.draft_generate').chargeConfig.strategy).toBe('FIXED_POINTS');
    expect(getRule('viral.video_render').chargeConfig.strategy).toBe('FIXED_POINTS');
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).not.toContain('llm.vision-rpa');
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).not.toContain('media.video-remix');
  });
});
