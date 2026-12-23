import type { CustomEntitlementsOverride } from '@lingshu/shared';

const SCALAR_KEYS = [
  'monthlyGrantPoints',
  'freeStorageGb',
  'cloudConcurrencyLimit',
  'creditPackDiscountBps',
  'carryoverRateBps',
  'maxDesktopNodes',
  'maxSocialAccounts',
] as const;

/**
 * 仅提取相对 SKU 基线有改动的定制覆写字段（D-04 / FR-13）：
 * 未修改的字段不落入覆写对象，避免锁死租户后续随目录基线演进的能力。
 */
export function buildCustomEntitlementsOverrideDiff(
  baseline: CustomEntitlementsOverride,
  form: CustomEntitlementsOverride,
): CustomEntitlementsOverride | undefined {
  const diff: Record<string, unknown> = {};

  for (const key of SCALAR_KEYS) {
    if (form[key] !== undefined && form[key] !== baseline[key]) {
      diff[key] = form[key];
    }
  }

  if (form.enabledAgents && baseline.enabledAgents) {
    const a = [...form.enabledAgents].sort().join(',');
    const b = [...baseline.enabledAgents].sort().join(',');
    if (a !== b) {
      diff.enabledAgents = [...form.enabledAgents];
    }
  }

  if (form.viral) {
    const viralDiff: Record<string, unknown> = {};
    const baseViral = baseline.viral ?? {};
    for (const k of [
      'maxKeywords',
      'maxBenchmarkAccounts',
      'sweepCadence',
      'allowAutoMatrixSchedule',
      'trialManualPublishLimit',
    ] as const) {
      if (form.viral[k] !== undefined && form.viral[k] !== baseViral[k]) {
        viralDiff[k] = form.viral[k];
      }
    }
    if (Object.keys(viralDiff).length > 0) {
      diff.viral = viralDiff;
    }
  }

  return Object.keys(diff).length > 0 ? (diff as CustomEntitlementsOverride) : undefined;
}
