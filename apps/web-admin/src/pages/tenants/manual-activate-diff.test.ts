import { describe, expect, it } from 'vitest';
import type { CustomEntitlementsOverride } from '@lingshu/shared';
import { buildCustomEntitlementsOverrideDiff } from './manual-activate-diff';

describe('buildCustomEntitlementsOverrideDiff', () => {
  const baseline: CustomEntitlementsOverride = {
    monthlyGrantPoints: 200000,
    freeStorageGb: 500,
    cloudConcurrencyLimit: 30,
    creditPackDiscountBps: 8000,
    carryoverRateBps: 5000,
    enabledAgents: ['orchestrator', 'acquisition', 'geo'],
    maxStores: 100,
    maxSubAccounts: 200,
    maxDesktopNodes: 50,
    maxSocialAccounts: 200,
  };

  it('returns undefined when form matches baseline', () => {
    expect(buildCustomEntitlementsOverrideDiff(baseline, { ...baseline })).toBeUndefined();
  });

  it('returns only modified scalar and agent fields', () => {
    const diff = buildCustomEntitlementsOverrideDiff(baseline, {
      ...baseline,
      monthlyGrantPoints: 300000,
      creditPackDiscountBps: 7500,
      enabledAgents: ['orchestrator', 'acquisition', 'geo', 'legal'],
    });
    expect(diff).toEqual({
      monthlyGrantPoints: 300000,
      creditPackDiscountBps: 7500,
      enabledAgents: ['orchestrator', 'acquisition', 'geo', 'legal'],
    });
  });

  it('ignores agent array order differences when sets are identical', () => {
    const diff = buildCustomEntitlementsOverrideDiff(baseline, {
      ...baseline,
      enabledAgents: ['geo', 'orchestrator', 'acquisition'],
    });
    expect(diff).toBeUndefined();
  });
});
