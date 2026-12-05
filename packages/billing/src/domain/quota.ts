import { PlanCodeSchema, type PlanCode, type SubscriptionStatus } from '@lingshu/shared';
import { PLAN_CATALOG } from './plans.js';
import { canExecuteActiveAiTasks } from './state-machine.js';

export interface ResolvedTenantQuota {
  readonly planCode: PlanCode;
  readonly planName: string;
  readonly maxStores: number;
  readonly maxSubAccounts: number;
  readonly maxDesktopNodes: number;
  readonly maxSocialAccounts: number;
  readonly maxStorageGb: number;
}

export interface AddonQuotaDelta {
  readonly deltaStores?: number;
  readonly deltaSubAccounts?: number;
  readonly deltaDesktopNodes?: number;
  readonly deltaSocialAccounts?: number;
  readonly deltaStorageGb?: number;
}

export interface TenantEntitlementsSnapshot {
  readonly planCode: PlanCode;
  readonly subscriptionStatus: SubscriptionStatus;
  readonly maxStores: number;
  readonly maxSubAccounts: number;
  readonly maxDesktopNodes: number;
  readonly maxSocialAccounts: number;
  readonly maxStorageGb: number;
  readonly enabledAgents: readonly string[];
  readonly canExecuteActiveAiTasks: boolean;
  readonly updatedAt: string;
}

/**
 * 商家自助注册默认的新手体验版（TRIAL / INACTIVE）配额快照
 */
export function buildDefaultTrialEntitlementsSnapshot(): Record<string, unknown> {
  const trial = PLAN_CATALOG.TRIAL;
  return {
    planCode: trial.code,
    subscriptionStatus: 'INACTIVE',
    maxStores: trial.maxStores,
    maxSubAccounts: trial.maxSubAccounts,
    maxDesktopNodes: trial.maxDesktopNodes,
    maxSocialAccounts: trial.maxSocialAccounts,
    maxStorageGb: trial.maxStorageGb,
    enabledAgents: [...trial.enabledAgents],
    canExecuteActiveAiTasks: false,
  };
}

/**
 * 基于主套餐基准配额（支持版本快照覆写）与生效中 Add-on 叠加构建租户权威权益快照：
 * 仅 ACTIVE / PENDING_DOWNGRADE / GRACE_PERIOD 叠加 Add-on；其余状态不叠加 Add-on。
 */
export function buildTenantEntitlementsSnapshot(input: {
  readonly planCode: PlanCode;
  readonly subscriptionStatus: SubscriptionStatus;
  readonly planQuotaOverride?: Partial<{
    maxStores: number;
    maxSubAccounts: number;
    maxDesktopNodes: number;
    maxSocialAccounts: number;
    maxStorageGb: number;
    enabledAgents: readonly string[];
  }>;
  readonly activeAddons: readonly { readonly quantity: number; readonly quotaSnapshot: AddonQuotaDelta }[];
  readonly now: Date;
}): TenantEntitlementsSnapshot {
  const base = PLAN_CATALOG[input.planCode];
  const applyAddons =
    input.subscriptionStatus === 'ACTIVE' ||
    input.subscriptionStatus === 'PENDING_DOWNGRADE' ||
    input.subscriptionStatus === 'GRACE_PERIOD';

  let maxStores = input.planQuotaOverride?.maxStores ?? base.maxStores;
  let maxSubAccounts = input.planQuotaOverride?.maxSubAccounts ?? base.maxSubAccounts;
  let maxDesktopNodes = input.planQuotaOverride?.maxDesktopNodes ?? base.maxDesktopNodes;
  let maxSocialAccounts = input.planQuotaOverride?.maxSocialAccounts ?? base.maxSocialAccounts;
  let maxStorageGb = input.planQuotaOverride?.maxStorageGb ?? base.maxStorageGb;

  if (applyAddons) {
    for (const addon of input.activeAddons) {
      const q = Math.max(0, Math.trunc(addon.quantity));
      maxStores += (addon.quotaSnapshot.deltaStores ?? 0) * q;
      maxSubAccounts += (addon.quotaSnapshot.deltaSubAccounts ?? 0) * q;
      maxDesktopNodes += (addon.quotaSnapshot.deltaDesktopNodes ?? 0) * q;
      maxSocialAccounts += (addon.quotaSnapshot.deltaSocialAccounts ?? 0) * q;
      maxStorageGb += (addon.quotaSnapshot.deltaStorageGb ?? 0) * q;
    }
  }

  return {
    planCode: input.planCode,
    subscriptionStatus: input.subscriptionStatus,
    maxStores,
    maxSubAccounts,
    maxDesktopNodes,
    maxSocialAccounts,
    maxStorageGb,
    enabledAgents: [...(input.planQuotaOverride?.enabledAgents ?? base.enabledAgents)],
    canExecuteActiveAiTasks: canExecuteActiveAiTasks(input.subscriptionStatus),
    updatedAt: input.now.toISOString(),
  };
}

function readPositiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : fallback;
}

/**
 * 统一解析租户 entitlements_snapshot 配额快照：
 * 优先使用快照中的显式配额值（支持 Add-on 叠加后的上限）；
 * 历史空快照或字段缺失时统一兜底为 TRIAL 基准值。
 */
export function resolveTenantQuota(snapshot: Record<string, unknown> | null | undefined): ResolvedTenantQuota {
  const raw = snapshot ?? {};
  const parsedPlan = PlanCodeSchema.safeParse(raw.planCode);
  const planCode: PlanCode = parsedPlan.success ? parsedPlan.data : 'TRIAL';
  const spec = PLAN_CATALOG[planCode];

  return {
    planCode,
    planName: spec.name,
    maxStores: readPositiveInt(raw.maxStores, spec.maxStores),
    maxSubAccounts: readPositiveInt(raw.maxSubAccounts, spec.maxSubAccounts),
    maxDesktopNodes: readPositiveInt(raw.maxDesktopNodes, spec.maxDesktopNodes),
    maxSocialAccounts: readPositiveInt(raw.maxSocialAccounts, spec.maxSocialAccounts),
    maxStorageGb: readPositiveInt(raw.maxStorageGb, spec.maxStorageGb),
  };
}
