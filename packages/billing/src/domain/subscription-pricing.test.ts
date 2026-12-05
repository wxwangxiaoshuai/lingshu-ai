import { describe, expect, it } from 'vitest';
import { DEFAULT_CATALOG_SKUS } from './catalog-seed-data.js';
import type { PricingCatalogSkuView } from './catalog-pricing.js';
import {
  addCalendarMonths,
  calculateRenewalPeriod,
  calculateSubscriptionUpgradeQuote,
} from './subscription-pricing.js';

function toSku(skuCode: string): PricingCatalogSkuView {
  const seed = DEFAULT_CATALOG_SKUS.find((s) => s.skuCode === skuCode)!;
  return {
    skuCode: seed.skuCode,
    skuType: seed.skuType,
    planCode: seed.planCode ?? null,
    version: 1,
    basePriceMicros: seed.basePriceMicros,
    cycleDiscounts: seed.cycleDiscounts,
    payload: seed.payload,
  };
}

describe('packages/billing subscription-pricing (AC-03 & BR-06/BR-07)', () => {
  it('addCalendarMonths 应正确钳位月末日期防止 1/31 + 1 月跳 3 月', () => {
    const jan31 = new Date('2026-01-31T08:00:00Z');
    expect(addCalendarMonths(jan31, 1).toISOString()).toBe('2026-02-28T08:00:00.000Z');
    expect(addCalendarMonths(jan31, 3).toISOString()).toBe('2026-04-30T08:00:00.000Z');
    expect(addCalendarMonths(jan31, 12).toISOString()).toBe('2027-01-31T08:00:00.000Z');
  });

  it('同周期年付升级（STARTER -> GROWTH）应按剩余比例补差并同步补发年付额外赠分差额', () => {
    const res = calculateSubscriptionUpgradeQuote({
      fromSku: toSku('PLAN_STARTER'),
      toSku: toSku('PLAN_GROWTH'),
      currentCycle: 'YEARLY',
      targetCycle: 'YEARLY',
      remainingPeriodDays: 180,
      totalPeriodDays: 365,
      remainingBillMonthDays: 15,
      totalBillMonthDays: 30,
      activeAddons: [],
    });
    expect(res.upgradeMode).toBe('SAME_CYCLE');
    // STARTER 年付 299*12*0.8 = 2870.4 元；GROWTH 年付 699*12*0.8 = 6710.4 元
    // oldResidual = floor(2_870_400_000 * 180 / 365) = 1_415_539_726
    // newProrated = floor(6_710_400_000 * 180 / 365) = 3_309_238_356
    expect(res.oldResidualMicros).toBe(1_415_539_726);
    expect(res.planPayDeltaMicros).toBe(3_309_238_356 - 1_415_539_726);
    // 当月差额 (45000 - 15000) * 15 / 30 = 15000
    expect(res.immediateMonthlyGrantPoints).toBe(15_000);
    // 年付额外赠分差额 floor((45000 - 15000) * 180 / 365) = 14794
    expect(res.immediateYearlyBonusPoints).toBe(14_794);
  });

  it('短周期直升长周期（STARTER 月付 -> GROWTH 年付）应抵扣残值并纳入 Add-on 对齐补差', () => {
    const res = calculateSubscriptionUpgradeQuote({
      fromSku: toSku('PLAN_STARTER'),
      toSku: toSku('PLAN_GROWTH'),
      currentCycle: 'MONTHLY',
      targetCycle: 'YEARLY',
      remainingPeriodDays: 15,
      totalPeriodDays: 30,
      remainingBillMonthDays: 15,
      totalBillMonthDays: 30,
      activeAddons: [
        {
          addonId: 'add_1',
          skuCode: 'ADDON_EXTRA_STORE',
          skuVersion: 1,
          quantity: 1,
          monthlyUnitPriceMicros: 99_000_000,
        },
      ],
    });
    expect(res.upgradeMode).toBe('SHORT_TO_LONG');
    expect(res.oldResidualMicros).toBe(149_500_000);
    expect(res.planPayDeltaMicros).toBe(6_710_400_000 - 149_500_000);
    expect(res.addonAlignLines).toHaveLength(1);
    // Add-on 新 12 月 = 99*12 = 1188 元，旧残值 = 99*15/30 = 49.5 元 -> 补差 1138.5 元
    expect(res.addonAlignLines[0]!.alignDeltaMicros).toBe(1_138_500_000);
    expect(res.totalPayDeltaMicros).toBe(res.planPayDeltaMicros + 1_138_500_000);
    expect(res.immediateMonthlyGrantPoints).toBe(45_000);
    expect(res.immediateYearlyBonusPoints).toBe(45_000);
  });

  it('长周期变短周期或反向降档升级应被 409 拒绝', () => {
    expect(() =>
      calculateSubscriptionUpgradeQuote({
        fromSku: toSku('PLAN_GROWTH'),
        toSku: toSku('PLAN_GROWTH'),
        currentCycle: 'YEARLY',
        targetCycle: 'MONTHLY',
        remainingPeriodDays: 100,
        totalPeriodDays: 365,
        remainingBillMonthDays: 10,
        totalBillMonthDays: 30,
        activeAddons: [],
      }),
    ).toThrow(/禁止从长计费周期反向切换为短计费周期/);

    expect(() =>
      calculateSubscriptionUpgradeQuote({
        fromSku: toSku('PLAN_GROWTH'),
        toSku: toSku('PLAN_STARTER'),
        currentCycle: 'MONTHLY',
        targetCycle: 'YEARLY',
        remainingPeriodDays: 15,
        totalPeriodDays: 30,
        remainingBillMonthDays: 15,
        totalBillMonthDays: 30,
        activeAddons: [],
      }),
    ).toThrow(/不允许降低套餐档位/);
  });

  it('calculateRenewalPeriod 应区分提前续费顺延与宽限/冻结恢复重算', () => {
    const now = new Date('2026-12-05T00:00:00Z');
    const futureEnd = new Date('2026-12-20T00:00:00Z');
    const advance = calculateRenewalPeriod({
      status: 'ACTIVE',
      currentPeriodEnd: futureEnd,
      targetCycle: 'MONTHLY',
      now,
    });
    expect(advance.isAdvanceRenewal).toBe(true);
    expect(advance.newPeriodStart.toISOString()).toBe('2026-12-20T00:00:00.000Z');
    expect(advance.newPeriodEnd.toISOString()).toBe('2027-01-20T00:00:00.000Z');

    const recover = calculateRenewalPeriod({
      status: 'GRACE_PERIOD',
      currentPeriodEnd: new Date('2026-12-01T00:00:00Z'),
      targetCycle: 'QUARTERLY',
      now,
    });
    expect(recover.isAdvanceRenewal).toBe(false);
    expect(recover.newPeriodStart.toISOString()).toBe('2026-12-05T00:00:00.000Z');
    expect(recover.newPeriodEnd.toISOString()).toBe('2027-03-05T00:00:00.000Z');
  });
});
