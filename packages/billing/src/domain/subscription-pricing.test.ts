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

describe('packages/billing subscription-pricing (v2)', () => {
  it('addCalendarMonths 应正确钳位月末日期防止 1/31 + 1 月跳 3 月', () => {
    const jan31 = new Date('2026-01-31T08:00:00Z');
    expect(addCalendarMonths(jan31, 1).toISOString()).toBe('2026-02-28T08:00:00.000Z');
    expect(addCalendarMonths(jan31, 3).toISOString()).toBe('2026-04-30T08:00:00.000Z');
    expect(addCalendarMonths(jan31, 12).toISOString()).toBe('2027-01-31T08:00:00.000Z');
  });

  it('同周期年付升级（LITE -> PRO）应按剩余比例补差并同步补发年付额外赠分差额', () => {
    const res = calculateSubscriptionUpgradeQuote({
      fromSku: toSku('PLAN_LITE'),
      toSku: toSku('PLAN_PRO'),
      currentCycle: 'YEARLY',
      targetCycle: 'YEARLY',
      remainingPeriodDays: 180,
      totalPeriodDays: 365,
      remainingBillMonthDays: 15,
      totalBillMonthDays: 30,
    });
    expect(res.upgradeMode).toBe('SAME_CYCLE');
    // LITE 年付 199*12*0.8 = 1910.4 元；PRO 年付 599*12*0.8 = 5750.4 元
    // oldResidual = floor(1_910_400_000 * 180 / 365) = 942_115_068
    // newProrated = floor(5_750_400_000 * 180 / 365) = 2_835_813_698
    expect(res.oldResidualMicros).toBe(942_115_068);
    expect(res.planPayDeltaMicros).toBe(2_835_813_698 - 942_115_068);
    // 当月差额 (55000 - 15000) * 15 / 30 = 20000
    expect(res.immediateMonthlyGrantPoints).toBe(20_000);
    // 年付额外赠分差额 floor((55000 - 15000) * 180 / 365) = 19726
    expect(res.immediateYearlyBonusPoints).toBe(19_726);
  });

  it('AC-03 / BR-04: 首月特惠 ¥99 途中升档 PRO 及同档短升长转 LITE 年付必须严格按实付 ¥99 折算残值', () => {
    const promoToPro = calculateSubscriptionUpgradeQuote({
      fromSku: toSku('PLAN_LITE'),
      toSku: toSku('PLAN_PRO'),
      currentCycle: 'MONTHLY',
      targetCycle: 'MONTHLY',
      remainingPeriodDays: 15,
      totalPeriodDays: 30,
      remainingBillMonthDays: 15,
      totalBillMonthDays: 30,
      actualCurrentPeriodPaidMicros: 99_000_000,
    });
    expect(promoToPro.upgradeMode).toBe('SAME_CYCLE');
    // 旧残值按 99 元折算 = 49.5 元（绝非 199/2 = 99.5 元）
    expect(promoToPro.oldResidualMicros).toBe(49_500_000);
    // PRO 半月折算 = 299.5 元 -> 补差 250 元
    expect(promoToPro.planPayDeltaMicros).toBe(299_500_000 - 49_500_000);

    const promoToLiteYearly = calculateSubscriptionUpgradeQuote({
      fromSku: toSku('PLAN_LITE'),
      toSku: toSku('PLAN_LITE'),
      currentCycle: 'MONTHLY',
      targetCycle: 'YEARLY',
      remainingPeriodDays: 15,
      totalPeriodDays: 30,
      remainingBillMonthDays: 15,
      totalBillMonthDays: 30,
      actualCurrentPeriodPaidMicros: 99_000_000,
    });
    expect(promoToLiteYearly.upgradeMode).toBe('SHORT_TO_LONG');
    expect(promoToLiteYearly.oldResidualMicros).toBe(49_500_000);
    expect(promoToLiteYearly.planPayDeltaMicros).toBe(1_910_400_000 - 49_500_000);
    expect(promoToLiteYearly.totalPayDeltaMicros).toBe(1_910_400_000 - 49_500_000);
  });

  it('长周期变短周期或反向降档升级应被 409 拒绝', () => {
    expect(() =>
      calculateSubscriptionUpgradeQuote({
        fromSku: toSku('PLAN_PRO'),
        toSku: toSku('PLAN_PRO'),
        currentCycle: 'YEARLY',
        targetCycle: 'MONTHLY',
        remainingPeriodDays: 100,
        totalPeriodDays: 365,
        remainingBillMonthDays: 10,
        totalBillMonthDays: 30,
      }),
    ).toThrow(/禁止从长计费周期反向切换为短计费周期/);

    expect(() =>
      calculateSubscriptionUpgradeQuote({
        fromSku: toSku('PLAN_PRO'),
        toSku: toSku('PLAN_LITE'),
        currentCycle: 'MONTHLY',
        targetCycle: 'YEARLY',
        remainingPeriodDays: 15,
        totalPeriodDays: 30,
        remainingBillMonthDays: 15,
        totalBillMonthDays: 30,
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

  it('899 B-14 / D4: addCalendarMonths 统一按北京时间（UTC+8）递推，月末夜间下单与 serviceMonthBoundary 零偏差', async () => {
    const { serviceMonthBoundary } = await import('./refund-value.js');
    // 2026-03-30T17:00:00Z = 北京时间 2026-03-31 01:00:00；+1 月应为北京时间 2026-04-30 01:00:00 = 2026-04-29T17:00:00Z
    const mar31Bj = new Date('2026-03-30T17:00:00.000Z');
    const next1 = addCalendarMonths(mar31Bj, 1);
    expect(next1.toISOString()).toBe('2026-04-29T17:00:00.000Z');
    expect(next1.getTime()).toBe(serviceMonthBoundary(mar31Bj, 1).getTime());

    // 2026-01-30T20:00:00Z = 北京时间 2026-01-31 04:00:00；+1 月应为北京时间 2026-02-28 04:00:00 = 2026-02-27T20:00:00Z
    const jan31Bj = new Date('2026-01-30T20:00:00.000Z');
    expect(addCalendarMonths(jan31Bj, 1).toISOString()).toBe('2026-02-27T20:00:00.000Z');
    expect(addCalendarMonths(jan31Bj, 1).getTime()).toBe(serviceMonthBoundary(jan31Bj, 1).getTime());
  });
});
