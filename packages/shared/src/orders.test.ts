import { describe, expect, it } from 'vitest';
import { IdFactory, OrderIdSchema } from './ids.js';
import {
  formatMicrosCurrency,
  formatMicrosToYuan,
  getFulfillmentStatusMeta,
  isValidOrderId,
  localDateToIsoBoundary,
  ORDER_PAYMENT_STATUS_META,
  parsePositiveYuanToMicros,
  PAYMENT_CHANNEL_LABELS,
} from './orders.js';

describe('packages/shared orders helpers', () => {
  it('formats integer micros to yuan strings without float drift', () => {
    expect(formatMicrosToYuan(0)).toBe('0.00');
    expect(formatMicrosToYuan(10_000)).toBe('0.01');
    expect(formatMicrosToYuan(19_990_000)).toBe('19.99');
    expect(formatMicrosToYuan(99_000_000)).toBe('99.00');
    expect(formatMicrosToYuan(-500_000)).toBe('-0.50');
    expect(formatMicrosCurrency(299_000_000)).toBe('¥299.00');
    expect(formatMicrosToYuan(Number.NaN)).toBe('0.00');
  });

  it('strictly parses positive yuan strings into integer micros', () => {
    expect(parsePositiveYuanToMicros('0.01')).toBe(10_000);
    expect(parsePositiveYuanToMicros('19.9')).toBe(19_900_000);
    expect(parsePositiveYuanToMicros('19.99')).toBe(19_990_000);
    expect(parsePositiveYuanToMicros(' 100 ')).toBe(100_000_000);
    expect(parsePositiveYuanToMicros('0.10')).toBe(100_000);

    // 拒绝零值、负数、三位小数、科学计数法与非法字符
    expect(parsePositiveYuanToMicros('')).toBeNull();
    expect(parsePositiveYuanToMicros('0')).toBeNull();
    expect(parsePositiveYuanToMicros('0.00')).toBeNull();
    expect(parsePositiveYuanToMicros('-1')).toBeNull();
    expect(parsePositiveYuanToMicros('1.234')).toBeNull();
    expect(parsePositiveYuanToMicros('1e2')).toBeNull();
    expect(parsePositiveYuanToMicros('abc')).toBeNull();
    expect(parsePositiveYuanToMicros('12.')).toBeNull();
  });

  it('resolves fulfillment display meta with paid pending distinction', () => {
    expect(getFulfillmentStatusMeta('UNPAID', 'PENDING')).toEqual({
      label: '待履约',
      tone: 'gray',
    });
    expect(getFulfillmentStatusMeta('PAID', 'PENDING')).toEqual({
      label: '履约处理中',
      tone: 'blue',
    });
    expect(getFulfillmentStatusMeta('PAID', 'MANUAL_RESOLVED')).toEqual({
      label: '已人工处置',
      tone: 'turquoise',
    });
    expect(ORDER_PAYMENT_STATUS_META.UNPAID.tone).toBe('orange');
    expect(PAYMENT_CHANNEL_LABELS.ZERO_AMOUNT).toBe('零元抵扣');
  });

  it('converts local YYYY-MM-DD to start/end ISO boundaries', () => {
    const start = localDateToIsoBoundary('2026-12-04', 'start');
    const end = localDateToIsoBoundary('2026-12-04', 'end');
    expect(start).not.toBeNull();
    expect(end).not.toBeNull();
    expect(new Date(start!).getTime()).toBeLessThan(new Date(end!).getTime());
    expect(localDateToIsoBoundary('2026-02-30', 'start')).toBeNull();
    expect(localDateToIsoBoundary('invalid', 'start')).toBeNull();
  });

  it('generates readable LS+timestamp+nonce order numbers and stays backward compatible with ord_*', () => {
    const orderNo = IdFactory.order();
    expect(orderNo).toMatch(/^LS\d{14}[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/);
    expect(OrderIdSchema.safeParse(orderNo).success).toBe(true);
    expect(OrderIdSchema.safeParse('ord_legacy123456').success).toBe(true);
    expect(OrderIdSchema.safeParse('bad_id').success).toBe(false);
    expect(isValidOrderId(orderNo)).toBe(true);
    expect(isValidOrderId('ord_legacy123456')).toBe(true);
    expect(isValidOrderId('bad_id')).toBe(false);
  });
});
