import { PlanCodeSchema, type PlanCode } from '@lingshu/shared';
import { PLAN_CATALOG } from './plans.js';

export interface ResolvedTenantQuota {
  readonly planCode: PlanCode;
  readonly planName: string;
  readonly maxStores: number;
  readonly maxSubAccounts: number;
  readonly maxDesktopNodes: number;
  readonly maxSocialAccounts: number;
}

/**
 * 商家自助注册默认的认证体验版（KYB_TRIAL）配额快照
 */
export function buildDefaultTrialEntitlementsSnapshot(): Record<string, unknown> {
  const trial = PLAN_CATALOG.KYB_TRIAL;
  return {
    planCode: trial.code,
    maxStores: trial.maxStores,
    maxSubAccounts: trial.maxSubAccounts,
    maxDesktopNodes: trial.maxDesktopNodes,
    maxSocialAccounts: trial.maxSocialAccounts,
  };
}

function readPositiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : fallback;
}

/**
 * 统一解析租户 entitlements_snapshot 配额快照：
 * 优先使用快照中的显式配额值（支持 Add-on 叠加后的上限）；
 * 历史空快照或字段缺失时统一兜底为 KYB_TRIAL 基准值。
 */
export function resolveTenantQuota(snapshot: Record<string, unknown> | null | undefined): ResolvedTenantQuota {
  const raw = snapshot ?? {};
  const parsedPlan = PlanCodeSchema.safeParse(raw.planCode);
  const planCode: PlanCode = parsedPlan.success ? parsedPlan.data : 'KYB_TRIAL';
  const spec = PLAN_CATALOG[planCode];

  return {
    planCode,
    planName: spec.name,
    maxStores: readPositiveInt(raw.maxStores, spec.maxStores),
    maxSubAccounts: readPositiveInt(raw.maxSubAccounts, spec.maxSubAccounts),
    maxDesktopNodes: readPositiveInt(raw.maxDesktopNodes, spec.maxDesktopNodes),
    maxSocialAccounts: readPositiveInt(raw.maxSocialAccounts, spec.maxSocialAccounts),
  };
}
