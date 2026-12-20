import { describe, expect, it } from 'vitest';
import {
  BillingQuoteSnapshotSchema,
  type PricingMeterRuleSnapshot,
} from '@lingshu/shared';
import {
  buildFixedPriceQuoteSnapshot,
  buildUsageEstimateQuoteSnapshot,
  computeQuoteSnapshotDigest,
  verifyFixedPriceQuoteForSettlement,
} from './billing-quote.js';

function makeFlatUnitRule(overrides?: Partial<PricingMeterRuleSnapshot>): PricingMeterRuleSnapshot {
  return {
    meterKey: 'agent.temp_hire',
    version: 1,
    mode: 'FLAT_UNIT',
    costConfig: {
      mode: 'FLAT_UNIT',
      unitName: '次',
      unitStep: 1,
      roundingMode: 'CEIL',
      priceBasisUnits: 1,
      unitCostMicros: 2000,
    },
    chargeConfig: {
      strategy: 'FIXED_POINTS',
      pointsPerUnit: 20,
    },
    freeOnFailure: true,
    planDiscountBps: {},
    ...overrides,
  };
}

const BASE_NOW = new Date('2026-12-20T03:00:00.000Z');
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

describe('BillingQuoteSnapshotSchema 三模式不变量校验', () => {
  it('拒绝 FIXED_PRICE quotedPoints 为 0 或 null', () => {
    const digest = computeQuoteSnapshotDigest({
      quoteVersion: 1,
      meterKey: 'agent.temp_hire',
      rateCardVersion: 1,
      pricingMode: 'FIXED_PRICE',
      quotedPoints: 0,
      costCnyMicros: 0,
      planCode: 'LITE',
    });
    const res = BillingQuoteSnapshotSchema.safeParse({
      quoteVersion: 1,
      quoteId: 'bqt_0123456789abcdef',
      meterKey: 'agent.temp_hire',
      rateCardVersion: 1,
      pricingMode: 'FIXED_PRICE',
      quotedPoints: 0,
      costCnyMicros: 0,
      planCode: 'LITE',
      quotedAt: BASE_NOW.toISOString(),
      expiresAt: new Date(BASE_NOW.getTime() + ONE_DAY_MS).toISOString(),
      snapshotDigest: digest,
    });
    expect(res.success).toBe(false);
  });

  it('允许 DYNAMIC_USAGE 的 quotedPoints 与 costCnyMicros 为 null', () => {
    const digest = computeQuoteSnapshotDigest({
      quoteVersion: 1,
      meterKey: 'llm.chat',
      rateCardVersion: 2,
      pricingMode: 'DYNAMIC_USAGE',
      quotedPoints: null,
      costCnyMicros: null,
      planCode: 'PRO',
    });
    const res = BillingQuoteSnapshotSchema.safeParse({
      quoteVersion: 1,
      quoteId: 'bqt_0123456789abcdef',
      meterKey: 'llm.chat',
      rateCardVersion: 2,
      pricingMode: 'DYNAMIC_USAGE',
      quotedPoints: null,
      costCnyMicros: null,
      planCode: 'PRO',
      quotedAt: BASE_NOW.toISOString(),
      expiresAt: new Date(BASE_NOW.getTime() + ONE_DAY_MS).toISOString(),
      snapshotDigest: digest,
    });
    expect(res.success).toBe(true);
  });

  it('允许 USAGE_ESTIMATE 的 quotedPoints 为 0，拒绝为 null', () => {
    const okDigest = computeQuoteSnapshotDigest({
      quoteVersion: 1,
      meterKey: 'media.video',
      rateCardVersion: 1,
      pricingMode: 'USAGE_ESTIMATE',
      quotedPoints: 0,
      costCnyMicros: 0,
      planCode: null,
    });
    expect(
      BillingQuoteSnapshotSchema.safeParse({
        quoteVersion: 1,
        quoteId: 'bqt_0123456789abcdef',
        meterKey: 'media.video',
        rateCardVersion: 1,
        pricingMode: 'USAGE_ESTIMATE',
        quotedPoints: 0,
        costCnyMicros: 0,
        planCode: null,
        quotedAt: BASE_NOW.toISOString(),
        expiresAt: new Date(BASE_NOW.getTime() + ONE_DAY_MS).toISOString(),
        snapshotDigest: okDigest,
      }).success,
    ).toBe(true);

    expect(
      BillingQuoteSnapshotSchema.safeParse({
        quoteVersion: 1,
        quoteId: 'bqt_0123456789abcdef',
        meterKey: 'media.video',
        rateCardVersion: 1,
        pricingMode: 'USAGE_ESTIMATE',
        quotedPoints: null,
        costCnyMicros: 0,
        planCode: null,
        quotedAt: BASE_NOW.toISOString(),
        expiresAt: new Date(BASE_NOW.getTime() + ONE_DAY_MS).toISOString(),
        snapshotDigest: okDigest,
      }).success,
    ).toBe(false);
  });

  it('拒绝 expiresAt 早于或等于 quotedAt', () => {
    const digest = computeQuoteSnapshotDigest({
      quoteVersion: 1,
      meterKey: 'agent.temp_hire',
      rateCardVersion: 1,
      pricingMode: 'FIXED_PRICE',
      quotedPoints: 20,
      costCnyMicros: 2000,
      planCode: 'LITE',
    });
    expect(
      BillingQuoteSnapshotSchema.safeParse({
        quoteVersion: 1,
        quoteId: 'bqt_0123456789abcdef',
        meterKey: 'agent.temp_hire',
        rateCardVersion: 1,
        pricingMode: 'FIXED_PRICE',
        quotedPoints: 20,
        costCnyMicros: 2000,
        planCode: 'LITE',
        quotedAt: BASE_NOW.toISOString(),
        expiresAt: BASE_NOW.toISOString(),
        snapshotDigest: digest,
      }).success,
    ).toBe(false);
  });
});

describe('buildFixedPriceQuoteSnapshot & buildUsageEstimateQuoteSnapshot', () => {
  it('复用 calculateUsageMetering 对齐 planDiscountBps 与 priceBasisUnits', () => {
    const rule = makeFlatUnitRule({
      planDiscountBps: { PRO: 8000 },
      costConfig: {
        mode: 'FLAT_UNIT',
        unitName: '次',
        unitStep: 1,
        roundingMode: 'CEIL',
        priceBasisUnits: 10,
        unitCostMicros: 10005,
      },
    });
    const built = buildFixedPriceQuoteSnapshot({
      rule,
      planCode: 'PRO',
      now: BASE_NOW,
      ttlMs: ONE_DAY_MS,
      quoteId: 'bqt_test_fixed_01',
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    // 20 * 8000 / 10000 = 16; ceil(10005 / 10) = 1001
    expect(built.quote.quotedPoints).toBe(16);
    expect(built.quote.costCnyMicros).toBe(1001);
    expect(built.quote.planCode).toBe('PRO');
    expect(BillingQuoteSnapshotSchema.safeParse(built.quote).success).toBe(true);
  });

  it('非 FIXED_POINTS 或零单价或非法 ttlMs 返回 ok: false 且不回退默认值', () => {
    expect(
      buildFixedPriceQuoteSnapshot({
        rule: makeFlatUnitRule({ chargeConfig: { strategy: 'FIXED_POINTS', pointsPerUnit: 0 } }),
        planCode: 'LITE',
        now: BASE_NOW,
        ttlMs: ONE_DAY_MS,
      }).ok,
    ).toBe(false);

    expect(
      buildFixedPriceQuoteSnapshot({
        rule: makeFlatUnitRule({
          chargeConfig: {
            strategy: 'PLATFORM_ABSORBED',
          },
        }),
        planCode: 'LITE',
        now: BASE_NOW,
        ttlMs: ONE_DAY_MS,
      }).ok,
    ).toBe(false);

    expect(
      buildFixedPriceQuoteSnapshot({
        rule: makeFlatUnitRule(),
        planCode: 'LITE',
        now: BASE_NOW,
        ttlMs: 0,
      }).ok,
    ).toBe(false);
  });

  it('buildUsageEstimateQuoteSnapshot 生成带 usageBasis 的预估快照', () => {
    const built = buildUsageEstimateQuoteSnapshot({
      rule: makeFlatUnitRule(),
      usage: { mode: 'FLAT_UNIT', quantity: 3 },
      planCode: 'LITE',
      now: BASE_NOW,
      ttlMs: ONE_DAY_MS,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.quote.pricingMode).toBe('USAGE_ESTIMATE');
    expect(built.quote.quotedPoints).toBe(60);
    expect(built.quote.costCnyMicros).toBe(6000);
    expect(BillingQuoteSnapshotSchema.safeParse(built.quote).success).toBe(true);
  });
});

describe('verifyFixedPriceQuoteForSettlement', () => {
  it('有效期内且历史版本 ACTIVE 且摘要一致返回 VALID', () => {
    const rule = makeFlatUnitRule();
    const built = buildFixedPriceQuoteSnapshot({
      rule,
      planCode: 'LITE',
      now: BASE_NOW,
      ttlMs: ONE_DAY_MS,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    const res = verifyFixedPriceQuoteForSettlement({
      quote: built.quote,
      expectedMeterKey: 'agent.temp_hire',
      versionRule: rule,
      versionStatus: 'ACTIVE',
      now: new Date(BASE_NOW.getTime() + 60_000),
      approvalExpiresAt: new Date(BASE_NOW.getTime() + ONE_DAY_MS),
    });
    expect(res.status).toBe('VALID');
  });

  it('到达 quote.expiresAt 或 approvalExpiresAt 任一临界值均返回 EXPIRED', () => {
    const rule = makeFlatUnitRule();
    const built = buildFixedPriceQuoteSnapshot({
      rule,
      planCode: 'LITE',
      now: BASE_NOW,
      ttlMs: ONE_DAY_MS,
    });
    if (!built.ok) throw new Error('expected ok');

    expect(
      verifyFixedPriceQuoteForSettlement({
        quote: built.quote,
        expectedMeterKey: 'agent.temp_hire',
        versionRule: rule,
        versionStatus: 'ACTIVE',
        now: new Date(built.quote.expiresAt),
      }).status,
    ).toBe('EXPIRED');

    expect(
      verifyFixedPriceQuoteForSettlement({
        quote: built.quote,
        expectedMeterKey: 'agent.temp_hire',
        versionRule: rule,
        versionStatus: 'ACTIVE',
        now: new Date(BASE_NOW.getTime() + 5000),
        approvalExpiresAt: new Date(BASE_NOW.getTime() + 5000),
      }).status,
    ).toBe('EXPIRED');
  });

  it('历史版本缺失、非 ACTIVE 或金额/摘要被篡改均返回 VERSION_MISMATCH', () => {
    const rule = makeFlatUnitRule();
    const built = buildFixedPriceQuoteSnapshot({
      rule,
      planCode: 'LITE',
      now: BASE_NOW,
      ttlMs: ONE_DAY_MS,
    });
    if (!built.ok) throw new Error('expected ok');

    expect(
      verifyFixedPriceQuoteForSettlement({
        quote: built.quote,
        expectedMeterKey: 'agent.temp_hire',
        versionRule: null,
        versionStatus: 'ACTIVE',
        now: new Date(BASE_NOW.getTime() + 1000),
      }).status,
    ).toBe('VERSION_MISMATCH');

    expect(
      verifyFixedPriceQuoteForSettlement({
        quote: built.quote,
        expectedMeterKey: 'agent.temp_hire',
        versionRule: rule,
        versionStatus: 'ARCHIVED',
        now: new Date(BASE_NOW.getTime() + 1000),
      }).status,
    ).toBe('VERSION_MISMATCH');

    expect(
      verifyFixedPriceQuoteForSettlement({
        quote: { ...built.quote, quotedPoints: 19 },
        expectedMeterKey: 'agent.temp_hire',
        versionRule: rule,
        versionStatus: 'ACTIVE',
        now: new Date(BASE_NOW.getTime() + 1000),
      }).status,
    ).toBe('VERSION_MISMATCH');
  });

  it('meterKey 或定价模式不匹配返回 INVALID_SNAPSHOT', () => {
    const rule = makeFlatUnitRule();
    const built = buildFixedPriceQuoteSnapshot({
      rule,
      planCode: 'LITE',
      now: BASE_NOW,
      ttlMs: ONE_DAY_MS,
    });
    if (!built.ok) throw new Error('expected ok');

    expect(
      verifyFixedPriceQuoteForSettlement({
        quote: built.quote,
        expectedMeterKey: 'other.meter',
        versionRule: rule,
        versionStatus: 'ACTIVE',
        now: new Date(BASE_NOW.getTime() + 1000),
      }).status,
    ).toBe('INVALID_SNAPSHOT');
  });
});
