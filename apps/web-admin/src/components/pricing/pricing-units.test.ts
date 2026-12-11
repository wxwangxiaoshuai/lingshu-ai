import { describe, expect, it } from 'vitest';
import {
  computeGrossMarginPercent,
  discountBpsToFoldText,
  formatUnitBasisCostPreview,
  markupBpsToMultiplierText,
  msToSecondsText,
  parseFoldToDiscountBps,
  parseMultiplierToMarkupBps,
  parsePriceBasisUnits,
  parseSecondsToMs,
} from './pricing-units';

describe('pricing-units 无损换算纯函数', () => {
  it('加价倍率与 markupBps 精确互转并支持 1.00~100.00 及原值无损透传', () => {
    expect(markupBpsToMultiplierText(25_000)).toBe('2.5');
    expect(markupBpsToMultiplierText(17_500)).toBe('1.75');
    expect(markupBpsToMultiplierText(10_000)).toBe('1');
    expect(markupBpsToMultiplierText(1_000_000)).toBe('100');

    expect(parseMultiplierToMarkupBps('2.5')).toEqual({ ok: true, bps: 25_000 });
    expect(parseMultiplierToMarkupBps('100')).toEqual({ ok: true, bps: 1_000_000 });
    expect(parseMultiplierToMarkupBps('0.5').ok).toBe(false);
    expect(parseMultiplierToMarkupBps('101').ok).toBe(false);

    // 存量极值未修改时无损透传（P1-4）
    expect(parseMultiplierToMarkupBps('65.1234', 651_234)).toEqual({ ok: true, bps: 651_234 });
  });

  it('实时毛利率计算准确', () => {
    expect(computeGrossMarginPercent('2.5')).toBe('60.0');
    expect(computeGrossMarginPercent('2')).toBe('50.0');
    expect(computeGrossMarginPercent('1')).toBe('0.0');
    expect(computeGrossMarginPercent('0.9')).toBeNull();
  });

  it('套餐折数与 planDiscountBps 精确互转并保护历史非整百 bps', () => {
    expect(discountBpsToFoldText(undefined)).toBe('');
    expect(discountBpsToFoldText(10_000)).toBe('');
    expect(discountBpsToFoldText(8_500)).toBe('8.5');
    expect(discountBpsToFoldText(8_750)).toBe('8.75');
    expect(discountBpsToFoldText(8_555)).toBe('8.555');
    expect(discountBpsToFoldText(50)).toBe('0.05');

    expect(parseFoldToDiscountBps('')).toEqual({ ok: true, bps: undefined });
    expect(parseFoldToDiscountBps('10')).toEqual({ ok: true, bps: undefined });
    expect(parseFoldToDiscountBps('8.5')).toEqual({ ok: true, bps: 8_500 });
    expect(parseFoldToDiscountBps('8.75')).toEqual({ ok: true, bps: 8_750 });
    expect(parseFoldToDiscountBps('8.555').ok).toBe(false);
    // 历史规则未修改回显文本时原样保留原 bps（含 3 位小数或 < 100 的存量极值）
    expect(parseFoldToDiscountBps('8.555', 8_555)).toEqual({ ok: true, bps: 8_555 });
    expect(parseFoldToDiscountBps('0.05', 50)).toEqual({ ok: true, bps: 50 });
  });

  it('超时秒数与毫秒精确互转', () => {
    expect(msToSecondsText(45_000)).toBe('45');
    expect(msToSecondsText(90_000)).toBe('90');
    expect(parseSecondsToMs('45', 3, 120, '单次超时')).toBe(45_000);
    expect(() => parseSecondsToMs('2', 3, 120, '单次超时')).toThrow();
    expect(() => parseSecondsToMs('45.5', 3, 120, '单次超时')).toThrow();
  });

  it('大基数分母 priceBasisUnits 校验与预览文案准确', () => {
    expect(parsePriceBasisUnits('')).toEqual({ ok: true, basis: 1 });
    expect(parsePriceBasisUnits('150000')).toEqual({ ok: true, basis: 150_000 });
    expect(parsePriceBasisUnits('0').ok).toBe(false);
    expect(parsePriceBasisUnits('1.5').ok).toBe(false);
    expect(parsePriceBasisUnits('10000001').ok).toBe(false);

    expect(formatUnitBasisCostPreview('10.00', '1', '次')).toBeNull();
    expect(formatUnitBasisCostPreview('10.00', '150000', '次')).toBe(
      '按每 150,000 次 ¥10.00 计价，折合每次约 ¥0.000067',
    );
  });
});
