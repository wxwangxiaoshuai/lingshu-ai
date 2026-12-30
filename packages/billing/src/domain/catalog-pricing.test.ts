import { describe, expect, it } from 'vitest';
import {
  calculateCreditPackQuote,
  calculateDynamicUpgradeProration,
  calculateSkuCycleQuote,
  evaluateSkuEligibility,
  type PricingCatalogSkuView,
} from './catalog-pricing.js';
import { DEFAULT_CATALOG_SKUS, DEFAULT_PRICING_METERS } from './catalog-seed-data.js';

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

describe('packages/billing dynamic catalog pricing & eligibility (v2)', () => {
  it('预置目录基线应恰好包含 7 个 SKU（零 ADDON）与 9 条计量规则', () => {
    expect(DEFAULT_CATALOG_SKUS).toHaveLength(7);
    expect(DEFAULT_CATALOG_SKUS.map((s) => s.skuCode)).toEqual([
      'TRIAL_PACK_990',
      'PLAN_LITE',
      'PLAN_PRO',
      'PLAN_ENTERPRISE',
      'CREDIT_PACK_100',
      'CREDIT_PACK_500',
      'CREDIT_PACK_2000',
    ]);
    const enterprise = DEFAULT_CATALOG_SKUS.find((s) => s.skuCode === 'PLAN_ENTERPRISE')!;
    expect(enterprise.purchaseChannel).toBe('CONTACT_SALES');
    expect(enterprise.basePriceMicros).toBe(1_999_000_000);
    const lite = DEFAULT_CATALOG_SKUS.find((s) => s.skuCode === 'PLAN_LITE')!;
    expect(lite.cycleDiscounts.firstMonthPromoPriceMicros).toBe(99_000_000);
    expect(DEFAULT_PRICING_METERS).toHaveLength(26);
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).toContain('mcp.pkulaw.search_laws');
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).toContain('mcp.pkulaw.search_cases');
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).toContain('mcp.pkulaw.search_admin_penalties');
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).toContain('mcp.qcc.search_company');
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).toContain('mcp.qcc.get_company_risk');
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).toContain('mcp.qcc.qcc_ipr');
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).not.toContain('legal.contract_review');
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).not.toContain('legal.contract_diff');
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).not.toContain('legal.company_risk_check');
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).not.toContain('legal.marketing_audit');
    expect(DEFAULT_PRICING_METERS.find(m=>m.meterKey==='asset.understand')).toMatchObject({
      mode:'FLAT_UNIT',chargeConfig:{pointsPerUnit:1},freeOnFailure:true,
    });
    expect(DEFAULT_PRICING_METERS.find(m=>m.meterKey==='wecom.wakeup_draft')).toMatchObject({
      mode:'FLAT_UNIT',chargeConfig:{pointsPerUnit:1},freeOnFailure:true,
    });
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).toContain('wecom.moments_draft');
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).toContain('wecom.feedback_cluster');
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).toContain('wecom.welcome_memory_draft');
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).toContain('geo.desktop_probe');
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).toContain('llm.deepseek.deepseek-chat');
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).toContain('llm.qianwen.qwen-max');
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).toContain('kb.ingest');
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).toContain('storage.overage');
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).toContain('agent.temp_hire');
    expect(DEFAULT_PRICING_METERS.map((m) => m.meterKey)).toContain('tool.web_search.bocha');
  });

  it('周期实付价、年付赠分与改价后动态算价精确无浮点误差', () => {
    const proV2 = toView('PLAN_PRO', {
      version: 2,
      basePriceMicros: 799_000_000,
      cycleDiscounts: { quarterlyDiscountBps: 8_500, yearlyDiscountBps: 8_000, yearlyBonusMonths: 1 },
    });

    const quarterly = calculateSkuCycleQuote(proV2, 'QUARTERLY');
    expect(quarterly.payAmountMicros).toBe(2_037_450_000); // 799 * 3 * 0.85
    expect(quarterly.bonusGrantPoints).toBe(0);
    expect(quarterly.totalPoints).toBe(165_000);

    const yearly = calculateSkuCycleQuote(proV2, 'YEARLY');
    expect(yearly.payAmountMicros).toBe(7_670_400_000); // 799 * 12 * 0.80
    expect(yearly.grantPoints).toBe(660_000);
    expect(yearly.bonusGrantPoints).toBe(55_000);
    expect(yearly.totalPoints).toBe(715_000);
  });

  it('途中升级 Proration 补差与非法降级拦截', () => {
    const lite = toView('PLAN_LITE');
    const pro = toView('PLAN_PRO');

    const res = calculateDynamicUpgradeProration({
      fromSku: lite,
      toSku: pro,
      cycle: 'MONTHLY',
      remainingDays: 15,
      totalDays: 30,
    });
    expect(res.payDeltaMicros).toBe(200_000_000); // (599 - 199) * 15 / 30
    expect(res.bonusGrantPoints).toBe(20_000); // (55000 - 15000) * 15 / 30

    expect(() =>
      calculateDynamicUpgradeProration({
        fromSku: pro,
        toSku: lite,
        cycle: 'MONTHLY',
        remainingDays: 15,
        totalDays: 30,
      }),
    ).toThrow(/等级必须高于/);
  });

  it('FR-03 / NFR-01: calculateCreditPackQuote 应按 BigInt 单次向上取整计算 85 折与定制折扣', () => {
    const pack100 = toView('CREDIT_PACK_100');
    const fullPrice = calculateCreditPackQuote({ sku: pack100, quantity: 1, creditPackDiscountBps: 10_000 });
    expect(fullPrice.payAmountMicros).toBe(100_000_000);
    expect(fullPrice.effectiveUnitValueMicros).toBe(10_000);

    const proDiscount = calculateCreditPackQuote({ sku: pack100, quantity: 1, creditPackDiscountBps: 8_500 });
    expect(proDiscount.payAmountMicros).toBe(85_000_000);
    expect(proDiscount.discountBps).toBe(8_500);
    expect(proDiscount.grantPoints).toBe(10_000);
    expect(proDiscount.effectiveUnitValueMicros).toBe(8_500);

    // 非整除奇数边界验证 BigInt 向上取整：100_000_001 * 8500 / 10000 = 85_000_000.85 -> 85_000_001
    const oddPack = toView('CREDIT_PACK_100', { basePriceMicros: 100_000_001 });
    const oddRes = calculateCreditPackQuote({ sku: oddPack, quantity: 1, creditPackDiscountBps: 8_500 });
    expect(oddRes.payAmountMicros).toBe(85_000_001);
  });

  it('加油包单点折算价值 effectiveUnitValueMicros 向下取整', () => {
    const pack100 = calculateSkuCycleQuote(toView('CREDIT_PACK_100'), 'MONTHLY');
    const pack500 = calculateSkuCycleQuote(toView('CREDIT_PACK_500'), 'YEARLY');
    const pack2000 = calculateSkuCycleQuote(toView('CREDIT_PACK_2000'), 'QUARTERLY');

    expect(pack100.effectiveUnitValueMicros).toBe(10_000);
    expect(pack500.effectiveUnitValueMicros).toBe(9_090);
    expect(pack2000.effectiveUnitValueMicros).toBe(8_333);
  });

  it('0 元体验包与声明式购买资格纯函数求值', () => {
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
