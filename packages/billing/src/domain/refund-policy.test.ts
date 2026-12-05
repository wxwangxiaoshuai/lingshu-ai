import { describe, expect, it } from 'vitest';
import { evaluateSubscriptionRefundPolicy } from './refund-policy.js';

describe('packages/billing refund-policy (AC-06, AC-07, P0-3, P0-5)', () => {
  const now = new Date('2026-12-11T00:00:00Z');
  const period = {
    start: new Date('2026-12-01T00:00:00Z'),
    end: new Date('2026-12-31T00:00:00Z'), // 30 天，剩余 20 天
  };

  it('策略 1：加油包按剩余积分比例折算', () => {
    const res = evaluateSubscriptionRefundPolicy({
      refundMode: 'STANDARD_REVOKE',
      orderPayableMicros: 100_000_000,
      orderRefundedMicros: 0,
      lineItems: [
        {
          lineItemId: 'li_1',
          skuCode: 'CREDIT_PACK_100',
          skuType: 'CREDIT_PACK',
          quantity: 1,
          payAmountMicros: 100_000_000,
          quotaSnapshot: {},
        },
      ],
      alreadyRefundedLineItemIds: [],
      creditBatchUsage: { grantedPoints: 10_000, remainingPoints: 6_000 },
      orderServicePeriod: null,
      currentQuota: { maxStores: 1, maxSubAccounts: 3 },
      activeUsage: { activeStores: 1, activeSubAccounts: 0 },
      now,
    });
    expect(res.allowed).toBe(true);
    expect(res.maxRefundableMicros).toBe(60_000_000);
    expect(res.willRevokeCredits).toBe(true);
  });

  it('策略 2：主套餐按时间剩余（66.6%）与积分剩余（20%）取低', () => {
    const res = evaluateSubscriptionRefundPolicy({
      refundMode: 'STANDARD_REVOKE',
      orderPayableMicros: 299_000_000,
      orderRefundedMicros: 0,
      lineItems: [
        {
          lineItemId: 'li_plan',
          skuCode: 'PLAN_STARTER',
          skuType: 'PLAN',
          quantity: 1,
          payAmountMicros: 299_000_000,
          quotaSnapshot: {},
        },
      ],
      alreadyRefundedLineItemIds: [],
      creditBatchUsage: { grantedPoints: 15_000, remainingPoints: 3_000 },
      orderServicePeriod: period,
      currentQuota: { maxStores: 1, maxSubAccounts: 3 },
      activeUsage: { activeStores: 1, activeSubAccounts: 1 },
      now,
    });
    expect(res.allowed).toBe(true);
    expect(res.maxRefundableMicros).toBe(59_800_000); // 20%
  });

  it('策略 3：Add-on 撤销导致活跃门店超限时硬阻断，且单退 Add-on 不回收主套餐积分（P0-5）', () => {
    const blocked = evaluateSubscriptionRefundPolicy({
      refundMode: 'STANDARD_REVOKE',
      orderPayableMicros: 398_000_000,
      orderRefundedMicros: 0,
      lineItems: [
        {
          lineItemId: 'li_plan',
          skuCode: 'PLAN_STARTER',
          skuType: 'PLAN',
          quantity: 1,
          payAmountMicros: 299_000_000,
          quotaSnapshot: {},
        },
        {
          lineItemId: 'li_addon',
          skuCode: 'ADDON_EXTRA_STORE',
          skuType: 'ADDON',
          quantity: 1,
          payAmountMicros: 99_000_000,
          quotaSnapshot: { deltaStores: 1, deltaSubAccounts: 2 },
        },
      ],
      alreadyRefundedLineItemIds: [],
      targetLineItemIds: ['li_addon'],
      creditBatchUsage: { grantedPoints: 15_000, remainingPoints: 15_000 },
      orderServicePeriod: period,
      currentQuota: { maxStores: 2, maxSubAccounts: 5 },
      activeUsage: { activeStores: 2, activeSubAccounts: 1 },
      now,
    });
    expect(blocked.blocked).toBe(true);
    expect(blocked.allowed).toBe(false);
    expect(blocked.maxRefundableMicros).toBe(0);
    expect(blocked.blockReasons).toEqual([
      { resource: 'stores', currentActive: 2, limitAfterRevoke: 1, excessCount: 1 },
    ]);

    // 释放门店后单退 Add-on：放行且 willRevokeCredits === false
    const okAddonOnly = evaluateSubscriptionRefundPolicy({
      refundMode: 'STANDARD_REVOKE',
      orderPayableMicros: 398_000_000,
      orderRefundedMicros: 0,
      lineItems: [
        {
          lineItemId: 'li_plan',
          skuCode: 'PLAN_STARTER',
          skuType: 'PLAN',
          quantity: 1,
          payAmountMicros: 299_000_000,
          quotaSnapshot: {},
        },
        {
          lineItemId: 'li_addon',
          skuCode: 'ADDON_EXTRA_STORE',
          skuType: 'ADDON',
          quantity: 1,
          payAmountMicros: 99_000_000,
          quotaSnapshot: { deltaStores: 1, deltaSubAccounts: 2 },
        },
      ],
      alreadyRefundedLineItemIds: [],
      targetLineItemIds: ['li_addon'],
      creditBatchUsage: { grantedPoints: 15_000, remainingPoints: 15_000 },
      orderServicePeriod: period,
      currentQuota: { maxStores: 2, maxSubAccounts: 5 },
      activeUsage: { activeStores: 1, activeSubAccounts: 1 },
      now,
    });
    expect(okAddonOnly.allowed).toBe(true);
    expect(okAddonOnly.willRevokeCredits).toBe(false);
    expect(okAddonOnly.effectiveLineItemIds).toEqual(['li_addon']);
    expect(okAddonOnly.maxRefundableMicros).toBe(66_000_000); // 99 * 20 / 30
  });

  it('GOODWILL_ALLOWANCE 客诉折让旁路不回滚任何权益且上限为订单剩余可退额', () => {
    const res = evaluateSubscriptionRefundPolicy({
      refundMode: 'GOODWILL_ALLOWANCE',
      orderPayableMicros: 299_000_000,
      orderRefundedMicros: 100_000_000,
      lineItems: [],
      alreadyRefundedLineItemIds: [],
      creditBatchUsage: { grantedPoints: 15_000, remainingPoints: 0 },
      orderServicePeriod: period,
      currentQuota: { maxStores: 1, maxSubAccounts: 3 },
      activeUsage: { activeStores: 1, activeSubAccounts: 3 },
      now,
    });
    expect(res.allowed).toBe(true);
    expect(res.blocked).toBe(false);
    expect(res.maxRefundableMicros).toBe(199_000_000);
    expect(res.willRevokeEntitlements).toBe(false);
    expect(res.willRevokeCredits).toBe(false);
  });
});
