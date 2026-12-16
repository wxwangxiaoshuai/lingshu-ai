import { expect, it } from 'vitest';
import { extractSnapshotFields, formatDiscountBps } from './version-snapshot-helpers';

it('商品版本与峰谷规则使用相同的折扣单位', () => {
  const sku = extractSnapshotFields('sku', { payload: { creditPackDiscountBps: 8500 } });
  expect(sku.fields.find((field) => field.key === 'packDiscount')?.value).toBe('8.5 折');
  expect(formatDiscountBps(8000)).toBe('8 折');
  expect(formatDiscountBps(10000)).toBe('无折扣（原价）');
});
