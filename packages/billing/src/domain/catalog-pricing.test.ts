import { describe, expect, it } from 'vitest';
import {
  calculateDynamicAddonQuote,
  calculateDynamicUpgradeProration,
  calculateSkuCycleQuote,
  evaluateSkuEligibility,
  type PricingCatalogSkuView,
} from './catalog-pricing.js';
import { DEFAULT_CATALOG_SKUS } from './catalog-seed-data.js';

function toView(skuCode: string, overrides: Partial<PricingCatalogSkuView> = {}): PricingCatalogSkuView {
  const seed = DEFAULT_CATALOG_SKUS.find((s) => s.skuCode === skuCode)!;
  return {
    skuCode: seed.skuCode,
    skuType: seed.skuType,
    planCode: seed.planCode ?? null,
    version: 1,
    basePriceMicros: seed.basePriceMicros,
    cycleDiscounts: seed.cycleDiscounts,
    payload: seed.payload,
    ...overrides,
  };
}

describe('packages/billing dynamic catalog pricing & eligibility (AC-03, AC-12, AC-13)', () => {
  it('AC-03: 周期实付价、年付赠分与改价后动态算价精确无浮点误差', () => {
    const growthV2 = toView('PLAN_GROWTH', {
      version: 2,
      basePriceMicros: 799_000_000,
      cycleDiscounts: { quarterlyDiscountBps: 8_500, yearlyDiscountBps: 8_000, yearlyBonusMonths: 1 },
    });

    const quarterly = calculateSkuCycleQuote(growthV2, 'QUARTERLY');
    expect(quarterly.payAmountMicros).toBe(2_037_450_000); // 799 * 3 * 0.85
    expect(quarterly.bonusGrantPoints).toBe(0);
    expect(quarterly.totalPoints).toBe(135_000);

    const yearly = calculateSkuCycleQuote(growthV2, 'YEARLY');
    expect(yearly.payAmountMicros).toBe(7_670_400_000); // 799 * 12 * 0.80
    expect(yearly.grantPoints).toBe(540_000);
    expect(yearly.bonusGrantPoints).toBe(45_000);
    expect(yearly.totalPoints).toBe(585_000);
  });

  it('AC-03: 途中升级 Proration 补差与非法降级拦截', () => {
    const starter = toView('PLAN_STARTER');
    const growth = toView('PLAN_GROWTH');

    const res = calculateDynamicUpgradeProration({
      fromSku: starter,
      toSku: growth,
      cycle: 'MONTHLY',
      remainingDays: 15,
      totalDays: 30,
    });
    expect(res.payDeltaMicros).toBe(200_000_000); // (699 - 299) * 15 / 30
    expect(res.bonusGrantPoints).toBe(15_000); // (45000 - 15000) * 15 / 30

    expect(() =>
      calculateDynamicUpgradeProration({
        fromSku: growth,
        toSku: starter,
        cycle: 'MONTHLY',
        remainingDays: 15,
        totalDays: 30,
      }),
    ).toThrow(/等级必须高于/);
  });

  it('AC-03: Add-on 同日到期对齐 Co-termination 折算', () => {
    const addon = toView('ADDON_EXTRA_STORE');
    const res = calculateDynamicAddonQuote({
      addonSku: addon,
      quantity: 2,
      remainingDays: 12,
      cycleDays: 30,
    });
    expect(res.payAmountMicros).toBe(79_200_000); // 99 * 2 * 12 / 30
  });

  it('AC-12: 加油包单点折算价值 effectiveUnitValueMicros 向下取整', () => {
    const pack100 = calculateSkuCycleQuote(toView('CREDIT_PACK_100'), 'MONTHLY');
    const pack500 = calculateSkuCycleQuote(toView('CREDIT_PACK_500'), 'YEARLY');
    const pack2000 = calculateSkuCycleQuote(toView('CREDIT_PACK_2000'), 'QUARTERLY');

    expect(pack100.effectiveUnitValueMicros).toBe(10_000);
    expect(pack500.effectiveUnitValueMicros).toBe(9_090);
    expect(pack2000.effectiveUnitValueMicros).toBe(8_333);
  });

  it('AC-13: 0 元体验包与声明式购买资格纯函数求值', () => {
    const zeroTrial = toView('TRIAL_PACK_990', { basePriceMicros: 0 });
    const quote = calculateSkuCycleQuote(zeroTrial, 'YEARLY');
    expect(quote.payAmountMicros).toBe(0);
    expect(quote.totalPoints).toBe(5_000);

    const rule = {
      maxDaysSinceRegistration: 30,
      maxPurchasesPerTenant: 1,
      requireNeverPaid: true,
      requireKybApproved: true,
    };
    const reg = new Date('2026-01-01T00:00:00Z');
    const day10 = new Date('2026-01-11T00:00:00Z');
    const day31 = new Date('2026-02-01T00:00:01Z');

    expect(
      evaluateSkuEligibility(
        rule,
        { registeredAt: reg, purchasedCount: 0, hasEverPaid: false, kybApproved: true },
        day10,
      ),
    ).toEqual({ eligible: true });

    expect(
      evaluateSkuEligibility(
        rule,
        { registeredAt: reg, purchasedCount: 0, hasEverPaid: false, kybApproved: true },
        day31,
      ),
    ).toEqual({ eligible: false, reasonCode: 'REGISTRATION_WINDOW_EXPIRED' });

    expect(
      evaluateSkuEligibility(
        rule,
        { registeredAt: reg, purchasedCount: 1, hasEverPaid: false, kybApproved: true },
        day10,
      ),
    ).toEqual({ eligible: false, reasonCode: 'PURCHASE_LIMIT_REACHED' });

    expect(
      evaluateSkuEligibility(
        rule,
        { registeredAt: reg, purchasedCount: 0, hasEverPaid: true, kybApproved: true },
        day10,
      ),
    ).toEqual({ eligible: false, reasonCode: 'PAID_TENANT_EXCLUDED' });

    expect(
      evaluateSkuEligibility(
        rule,
        { registeredAt: reg, purchasedCount: 0, hasEverPaid: false, kybApproved: false },
        day10,
      ),
    ).toEqual({ eligible: false, reasonCode: 'KYB_REQUIRED' });
  });
});
