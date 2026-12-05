import { describe, expect, it } from 'vitest';
import {
  bpsToMultiplierString,
  bpsToPercentString,
  microsToYuanString,
  multiplierStringToBps,
  parseYuanStringToMicros,
  percentStringToBps,
  yuanStringToMicros,
} from './money.js';

describe('packages/shared money & bps pure utilities', () => {
  it('yuanStringToMicros 精确解析常见元字符串与负货币往返（无浮点误差）', () => {
    expect(yuanStringToMicros('0')).toBe(0);
    expect(yuanStringToMicros('0.00')).toBe(0);
    expect(yuanStringToMicros('+1.5')).toBe(1_500_000);
    expect(yuanStringToMicros('0012.34')).toBe(12_340_000);
    expect(yuanStringToMicros('1.')).toBe(1_000_000);
    expect(yuanStringToMicros('9.9')).toBe(9_900_000);
    expect(yuanStringToMicros('9.90')).toBe(9_900_000);
    expect(yuanStringToMicros('0.015')).toBe(15_000);
    expect(yuanStringToMicros('0.000001')).toBe(1);
    expect(yuanStringToMicros('19.99')).toBe(19_990_000);
    expect(yuanStringToMicros('¥1,699.00')).toBe(1_699_000_000);
    expect(yuanStringToMicros(' ￥299.5 ')).toBe(299_500_000);
    expect(yuanStringToMicros('-12.34', { allowNegative: true })).toBe(-12_340_000);
    expect(yuanStringToMicros('-¥9.90', { allowNegative: true })).toBe(-9_900_000);
    expect(yuanStringToMicros('¥-9.90', { allowNegative: true })).toBe(-9_900_000);
    expect(yuanStringToMicros('-0.00', { allowNegative: true })).toBe(0);
    // 往返一致性
    const formattedNeg = microsToYuanString(-9_900_000, { currencySymbol: '¥' });
    expect(parseYuanStringToMicros(formattedNeg, { allowNegative: true })).toBe(-9_900_000);
  });

  it('yuanStringToMicros / parseYuanStringToMicros 拒绝非法千分位、科学计数法、超精度与溢出', () => {
    expect(parseYuanStringToMicros('0.0000001')).toBeNull();
    expect(parseYuanStringToMicros('-1')).toBeNull();
    expect(parseYuanStringToMicros('')).toBeNull();
    expect(parseYuanStringToMicros('.5')).toBeNull();
    expect(parseYuanStringToMicros('1e5')).toBeNull();
    expect(parseYuanStringToMicros('1,2,3')).toBeNull();
    expect(parseYuanStringToMicros(',100')).toBeNull();
    expect(parseYuanStringToMicros('100,')).toBeNull();
    expect(parseYuanStringToMicros('1.2,3')).toBeNull();
    expect(parseYuanStringToMicros('abc')).toBeNull();
    expect(parseYuanStringToMicros('12.34.56')).toBeNull();
    expect(parseYuanStringToMicros('999999999999')).toBeNull();
    expect(() => yuanStringToMicros('1.2345678')).toThrow(RangeError);
  });

  it('microsToYuanString 精确格式化微元整数且避免 -0.00 与非法非安全整数', () => {
    expect(microsToYuanString(0)).toBe('0.00');
    expect(microsToYuanString(9_900_000)).toBe('9.90');
    expect(microsToYuanString(299_000_000)).toBe('299.00');
    expect(microsToYuanString(15_000)).toBe('0.015');
    expect(microsToYuanString(1)).toBe('0.000001');
    expect(microsToYuanString(1_699_000_000, { currencySymbol: '¥', useGrouping: true })).toBe('¥1,699.00');
    expect(microsToYuanString(-9_900_000, { currencySymbol: '¥' })).toBe('-¥9.90');
    expect(microsToYuanString(-5, { maxDecimals: 2 })).toBe('0.00');
    expect(microsToYuanString(299_000_000, { minDecimals: 0 })).toBe('299');
    expect(microsToYuanString(15_000, { minDecimals: 2, trimTrailingZeros: false })).toBe('0.015000');
    expect(() => microsToYuanString(Number.NaN)).toThrow(RangeError);
    expect(() => microsToYuanString(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it('bps 与百分比 / 倍率双向纯整数转换无漂移且拒绝货币前缀', () => {
    expect(bpsToPercentString(5_000)).toBe('50%');
    expect(bpsToPercentString(8_550)).toBe('85.5%');
    expect(bpsToPercentString(9_091)).toBe('90.91%');
    expect(percentStringToBps('50%')).toBe(5_000);
    expect(percentStringToBps('85.5')).toBe(8_550);
    expect(percentStringToBps('90.91%')).toBe(9_091);
    expect(() => percentStringToBps('¥50%')).toThrow(RangeError);
    expect(() => percentStringToBps('50.123%')).toThrow(RangeError);

    expect(bpsToMultiplierString(10_000)).toBe('1x');
    expect(bpsToMultiplierString(25_000)).toBe('2.5x');
    expect(bpsToMultiplierString(11_250)).toBe('1.125x');
    expect(multiplierStringToBps('2.5x')).toBe(25_000);
    expect(multiplierStringToBps('1.125')).toBe(11_250);
    expect(() => multiplierStringToBps('￥2.5x')).toThrow(RangeError);
    expect(() => multiplierStringToBps('1.12345x')).toThrow(RangeError);
  });
});
