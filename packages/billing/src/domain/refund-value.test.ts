import { describe, expect, it } from 'vitest';
import {
  allocateRefundPayments, serviceMonthBoundary, subscriptionRefundValue,
  unusedPackValue, unusedServiceValue, type RefundFraction,
} from './refund-value.js';

const anchor = new Date('2028-04-01T00:00:00+08:00');
const day = (days: number) => new Date(anchor.getTime() + days * 86400000);
const empty = { base: 15000n, netUsed: 0n };
const year = {
  anchor, monthlyMicros: 199000000n, quarterlyMicros: 537300000n, paidMicros: 1910400000n,
  months: Array.from({ length: 12 }, () => empty),
};
const cents = (v: RefundFraction) => v.numerator / (v.denominator * 10000n);
const payment = (paymentId: string, raw: RefundFraction, cap = 500000000n) => ({
  paymentId, paidAt: anchor, paymentRemainingMicros: cap,
  ranges: [{ raw, inheritedCapMicros: cap, returnedMicros: 0n, pendingMicros: 0n }],
});

describe('按购买时条款核算退款', () => {
  it('逐季度封顶，最后一季不超过实付', () => {
    expect([1, 3, 6, 9, 10, 11].map(index => cents(subscriptionRefundValue({
      ...year, at: serviceMonthBoundary(anchor, index),
    })))).toEqual([171140n, 137310n, 83580n, 29850n, 9950n, 0n]);
  });

  it('按时间和基础净消耗取高，赠分只折价一次', () => {
    const values = [3000n, 12000n, 15000n].map(netUsed => cents(subscriptionRefundValue({
      ...year, at: day(10), months: [{ ...empty, netUsed }, ...year.months.slice(1)],
    })));
    expect(values).toEqual([184406n, 175120n, 171140n]);
    expect(cents(subscriptionRefundValue({
      ...year, at: day(30), gift: { used: 7500n, agreedMonthlyBase: 15000n },
    }))).toBe(161190n);
  });

  it('首月特惠按实付，半天不进整天，短期升级按增量', () => {
    const month = { ...year, months: [empty], at: day(15), paidMicros: 99000000n };
    expect(cents(subscriptionRefundValue(month))).toBe(4950n);
    expect(cents(subscriptionRefundValue({ ...month, paidMicros: 199000000n, at: day(0.5) }))).toBe(19568n);
    expect(cents(unusedServiceValue(200000000n, anchor, day(20), day(5), empty))).toBe(15000n);
    expect(cents(unusedPackValue(9900000n, 1000n, 700n))).toBe(693n);
    expect(() => unusedPackValue(1n, 0n, 0n)).toThrow();
  });

  it('北京时间月末钳位后保留原锚点', () => {
    const jan = new Date('2028-01-31T00:00:00+08:00');
    expect(serviceMonthBoundary(jan, 1).toISOString()).toBe('2028-02-28T16:00:00.000Z');
    expect(serviceMonthBoundary(jan, 2).toISOString()).toBe('2028-03-30T16:00:00.000Z');
  });

  it('范围扣减和支付上限独立核算', () => {
    const raw = unusedPackValue(500000000n, 100n, 60n);
    const row = payment('A', raw);
    const ranges = [{ raw, inheritedCapMicros: 500000000n, returnedMicros: 100000000n, pendingMicros: 50000000n }];
    expect([150n, 500n, 120n].map(amount => allocateRefundPayments([
      { ...row, ranges, paymentRemainingMicros: amount * 1000000n },
    ]).payments[0]?.amountMicros)).toEqual([150000000n, 150000000n, 120000000n]);
  });

  it('联合尾差按原支付顺序分配，不穿透现金上限', () => {
    const third = { numerator: 100000000n, denominator: 3n };
    const rows = ['C', 'A', 'B'].map(id => payment(id, third));
    expect(allocateRefundPayments(rows).payments[0]).toEqual({ paymentId: 'A', amountMicros: 33340000n });
    expect(allocateRefundPayments(rows.map(row => ({ ...row, paymentRemainingMicros: 33335000n })))
      .manualReviewMicros).toBe(10000n);
    expect(() => allocateRefundPayments([...rows, ...rows])).toThrow();
  });
});
