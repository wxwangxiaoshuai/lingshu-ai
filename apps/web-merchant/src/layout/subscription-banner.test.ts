import { describe, expect, it } from 'vitest';
import type { MerchantSubscriptionViewDto } from '@lingshu/shared';
import { canBuyCreditPackStatus, resolveMerchantTopBanner } from './subscription-banner';

function makeView(
  overrides: Partial<MerchantSubscriptionViewDto['subscription']>,
): MerchantSubscriptionViewDto {
  return {
    subscription: {
      id: 'sub_01',
      status: 'ACTIVE',
      planCode: 'PRO',
      billingCycle: 'MONTHLY',
      skuCode: 'PLAN_PRO',
      skuVersion: 1,
      currentPeriodStart: '2026-12-01T00:00:00.000Z',
      currentPeriodEnd: '2027-01-01T00:00:00.000Z',
      gracePeriodEnd: null,
      frozenAt: null,
      pendingPlanCode: null,
      pendingEffectiveAt: null,
      pendingBillingCycle: null,
      hasEverSubscribedFormal: true,
      ...overrides,
    },
    quota: {
      maxStores: 50,
      maxSubAccounts: 100,
      maxDesktopNodes: 20,
      maxSocialAccounts: 100,
      freeStorageGb: 100,
      cloudConcurrencyLimit: 10,
      creditPackDiscountBps: 8500,
      carryoverRateBps: 5000,
      allowTempHire: false,
    },
    enabledAgents: ['orchestrator'],
    monthlyGrantPoints: 55000,
    usage: { activeStores: 1, activeSubAccounts: 1 },
    nextCreditGrantAt: null,
    pendingCreditScheduleCount: 0,
  };
}

describe('resolveMerchantTopBanner', () => {
  it('prioritizes platform risk freeze over subscription freeze', () => {
    const res = resolveMerchantTopBanner({
      tenantIsFrozen: true,
      tenantFrozenReason: '违规营销',
      view: makeView({ status: 'FROZEN_READONLY', planCode: 'PRO' }),
    });
    expect(res?.kind).toBe('risk_frozen');
    expect(res?.tone).toBe('error');
    expect(res?.dismissible).toBe(false);
    expect(res?.actionTarget).toBeUndefined();
    expect(res?.message).toContain('违规营销');
  });

  it('routes TRIAL frozen to pricing and formal frozen to renewal', () => {
    const trialFrozen = resolveMerchantTopBanner({
      tenantIsFrozen: false,
      view: makeView({ status: 'FROZEN_READONLY', planCode: 'TRIAL' }),
    });
    expect(trialFrozen?.actionTarget).toBe('pricing');
    expect(trialFrozen?.actionLabel).toBe('升级正式方案');

    const proFrozen = resolveMerchantTopBanner({
      tenantIsFrozen: false,
      view: makeView({ status: 'FROZEN_READONLY', planCode: 'PRO' }),
    });
    expect(proFrozen?.actionTarget).toBe('renewal');
    expect(proFrozen?.actionLabel).toBe('立即续费恢复');

    const entFrozen = resolveMerchantTopBanner({
      tenantIsFrozen: false,
      view: makeView({ status: 'FROZEN_READONLY', planCode: 'ENTERPRISE' }),
    });
    expect(entFrozen?.actionTarget).toBe('advisor');
    expect(entFrozen?.actionLabel).toBe('联系专属顾问');
  });

  it('shows warn banner for grace period and dismissible info banner for trial <= 7 days', () => {
    const nowMs = Date.parse('2026-12-06T00:00:00.000Z');
    const grace = resolveMerchantTopBanner({
      tenantIsFrozen: false,
      view: makeView({
        status: 'GRACE_PERIOD',
        planCode: 'LITE',
        gracePeriodEnd: '2026-12-09T00:00:00.000Z',
      }),
      nowMs,
    });
    expect(grace?.tone).toBe('warn');
    expect(grace?.dismissible).toBe(false);
    expect(grace?.message).toContain('3 天');

    const trialSoon = resolveMerchantTopBanner({
      tenantIsFrozen: false,
      view: makeView({
        status: 'TRIAL',
        planCode: 'TRIAL',
        currentPeriodEnd: '2026-12-10T00:00:00.000Z',
      }),
      nowMs,
    });
    expect(trialSoon?.tone).toBe('info');
    expect(trialSoon?.dismissible).toBe(true);
    expect(trialSoon?.actionTarget).toBe('pricing');

    const trialFar = resolveMerchantTopBanner({
      tenantIsFrozen: false,
      view: makeView({
        status: 'TRIAL',
        planCode: 'TRIAL',
        currentPeriodEnd: '2026-12-25T00:00:00.000Z',
      }),
      nowMs,
    });
    expect(trialFar).toBeNull();
  });

  it('enforces BR-01 credit pack status gate', () => {
    expect(canBuyCreditPackStatus('ACTIVE')).toBe(true);
    expect(canBuyCreditPackStatus('PENDING_DOWNGRADE')).toBe(true);
    expect(canBuyCreditPackStatus('GRACE_PERIOD')).toBe(true);
    expect(canBuyCreditPackStatus('INACTIVE')).toBe(false);
    expect(canBuyCreditPackStatus('TRIAL')).toBe(false);
    expect(canBuyCreditPackStatus('FROZEN_READONLY')).toBe(false);
  });
});
