import { describe, expect, it } from 'vitest';
import { evaluateSubscriptionRefundPolicy } from './refund-policy.js';

describe('packages/billing refund-policy (v2 零 Add-on 无阻断)', () => {
  const now = new Date('2026-12-11T00:00:00Z');
  const period = {
    start: new Date('2026-12-01T00:00:00Z'),
    end: new Date('2026-12-31T00:00:00Z'), // 30 天，剩余 20 天
  };

  it('策略 1：加油包按剩余积分比例折算', () => {
    const res = evaluateSubscriptionRefundPolicy({
      refundMode: 'STANDARD_REVOKE',
      orderPayableMicros: 85_000_000,
      orderRefundedMicros: 0,
      lineItems: [
        {
          lineItemId: 'li_1',
          skuCode: 'CREDIT_PACK_100',
          skuType: 'CREDIT_PACK',
          quantity: 1,
          payAmountMicros: 85_000_000,
          quotaSnapshot: {},
        },
      ],
      alreadyRefundedLineItemIds: [],
      creditBatchUsage: { grantedPoints: 10_000, remainingPoints: 6_000 },
      orderServicePeriod: null,
      now,
    });
    expect(res.allowed).toBe(true);
    expect(res.maxRefundableMicros).toBe(51_000_000);
    expect(res.willRevokeCredits).toBe(true);
  });

  it('策略 2：主套餐按时间剩余（66.6%）与积分剩余（20%）取低', () => {
    const res = evaluateSubscriptionRefundPolicy({
      refundMode: 'STANDARD_REVOKE',
      orderPayableMicros: 199_000_000,
      orderRefundedMicros: 0,
      lineItems: [
        {
          lineItemId: 'li_plan',
          skuCode: 'PLAN_LITE',
          skuType: 'PLAN',
          quantity: 1,
          payAmountMicros: 199_000_000,
          quotaSnapshot: {},
        },
      ],
      alreadyRefundedLineItemIds: [],
      creditBatchUsage: { grantedPoints: 15_000, remainingPoints: 3_000 },
      orderServicePeriod: period,
      now,
    });
    expect(res.allowed).toBe(true);
    expect(res.maxRefundableMicros).toBe(39_800_000); // 20%
  });

  it('GOODWILL_ALLOWANCE 客诉折让旁路不回滚任何权益且上限为订单剩余可退额', () => {
    const res = evaluateSubscriptionRefundPolicy({
      refundMode: 'GOODWILL_ALLOWANCE',
      orderPayableMicros: 199_000_000,
      orderRefundedMicros: 50_000_000,
      lineItems: [],
      alreadyRefundedLineItemIds: [],
      creditBatchUsage: { grantedPoints: 15_000, remainingPoints: 0 },
      orderServicePeriod: period,
      now,
    });
    expect(res.allowed).toBe(true);
    expect(res.maxRefundableMicros).toBe(149_000_000);
    expect(res.willRevokeEntitlements).toBe(false);
    expect(res.willRevokeCredits).toBe(false);
  });
});
