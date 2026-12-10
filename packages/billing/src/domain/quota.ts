import { PlanCodeSchema, type PlanCode, type SubscriptionStatus } from '@lingshu/shared';
import { PLAN_CATALOG } from './plans.js';
import { canExecuteActiveAiTasks } from './state-machine.js';

/** 平台允许跨档按次临时雇佣的高阶 AI 员工集合（FR-05 / BR-10） */
export const TEMP_HIREABLE_AGENT_CODES = [
  'radar',
  'voice_outbound',
  'legal',
  'live_host',
  'multi_store_brain',
  'private_skill',
] as const;

export const AGENT_TEMP_HIRE_METER_KEY = 'agent.temp_hire' as const;

export interface ResolvedTenantQuota {
  readonly planCode: PlanCode;
  readonly planName: string;
  /** 以下四项为防滥用软上限，降级不冻结 */
  readonly maxStores: number;
  readonly maxSubAccounts: number;
  readonly maxDesktopNodes: number;
  readonly maxSocialAccounts: number;
  /** 免费素材空间额度（GB） */
  readonly freeStorageGb: number;
  readonly cloudConcurrencyLimit: number;
  readonly creditPackDiscountBps: number;
  readonly carryoverRateBps: number;
  readonly allowTempHire: boolean;
}

export interface TenantEntitlementsSnapshot {
  readonly planCode: PlanCode;
  readonly subscriptionStatus: SubscriptionStatus;
  /** 以下四项为防滥用软上限，降级不冻结 */
  readonly maxStores: number;
  readonly maxSubAccounts: number;
  readonly maxDesktopNodes: number;
  readonly maxSocialAccounts: number;
  /** 免费素材空间额度（GB，超额按 storage.overage 日扣而非硬拦截） */
  readonly freeStorageGb: number;
  readonly cloudConcurrencyLimit: number;
  readonly creditPackDiscountBps: number;
  readonly carryoverRateBps: number;
  readonly allowTempHire: boolean;
  readonly enabledAgents: readonly string[];
  /** 企业版单租户显式定制过员工清单时为 true，定制覆写优先于 985 套餐正向配置 */
  readonly customEnabledAgentsOverride?: boolean;
  readonly canExecuteActiveAiTasks: boolean;
  readonly updatedAt: string;
}

/** 商业化套餐正向声明的数字员工准入策略（985 catalog_skus.payload） */
export interface PlanAgentAccessPolicy {
  /** 当前套餐正向声明的内置数字员工编码列表 */
  readonly enabledAgents: readonly string[];
  /** 当前套餐正向声明的允许按次临时雇佣员工编码列表（缺省回落 TEMP_HIREABLE_AGENT_CODES） */
  readonly tempHireableAgents?: readonly string[];
}

export type AgentAccessDecision =
  | { readonly decision: 'INCLUDED' }
  | { readonly decision: 'TEMP_HIRE_ALLOWED'; readonly meterKey: typeof AGENT_TEMP_HIRE_METER_KEY }
  | {
      readonly decision: 'DENIED';
      readonly reasonCode:
        | 'SUBSCRIPTION_INACTIVE'
        | 'TEMP_HIRE_NOT_ALLOWED'
        | 'AGENT_NOT_HIREABLE';
    };

/**
 * 商家自助注册默认的面试体验版（TRIAL / INACTIVE）配额快照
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
    freeStorageGb: trial.freeStorageGb,
    cloudConcurrencyLimit: trial.cloudConcurrencyLimit,
    creditPackDiscountBps: trial.creditPackDiscountBps,
    carryoverRateBps: trial.carryoverRateBps,
    allowTempHire: trial.allowTempHire,
    enabledAgents: [...trial.enabledAgents],
    canExecuteActiveAiTasks: false,
  };
}

/**
 * 基于主套餐基准配额（支持大客户人工定制覆写与版本快照覆写）构建租户权威权益快照（零 Add-on）
 */
export function buildTenantEntitlementsSnapshot(input: {
  readonly planCode: PlanCode;
  readonly subscriptionStatus: SubscriptionStatus;
  readonly planQuotaOverride?: Partial<{
    maxStores: number;
    maxSubAccounts: number;
    maxDesktopNodes: number;
    maxSocialAccounts: number;
    freeStorageGb: number;
    cloudConcurrencyLimit: number;
    creditPackDiscountBps: number;
    carryoverRateBps: number;
    allowTempHire: boolean;
    enabledAgents: readonly string[];
    customEnabledAgentsOverride: boolean;
  }>;
  readonly now: Date;
}): TenantEntitlementsSnapshot {
  const base = PLAN_CATALOG[input.planCode];
  const o = input.planQuotaOverride;

  return {
    planCode: input.planCode,
    subscriptionStatus: input.subscriptionStatus,
    maxStores: o?.maxStores ?? base.maxStores,
    maxSubAccounts: o?.maxSubAccounts ?? base.maxSubAccounts,
    maxDesktopNodes: o?.maxDesktopNodes ?? base.maxDesktopNodes,
    maxSocialAccounts: o?.maxSocialAccounts ?? base.maxSocialAccounts,
    freeStorageGb: o?.freeStorageGb ?? base.freeStorageGb,
    cloudConcurrencyLimit: o?.cloudConcurrencyLimit ?? base.cloudConcurrencyLimit,
    creditPackDiscountBps: o?.creditPackDiscountBps ?? base.creditPackDiscountBps,
    carryoverRateBps: o?.carryoverRateBps ?? base.carryoverRateBps,
    allowTempHire: o?.allowTempHire ?? base.allowTempHire,
    enabledAgents: [...(o?.enabledAgents ?? base.enabledAgents)],
    ...(o?.customEnabledAgentsOverride ? { customEnabledAgentsOverride: true } : {}),
    canExecuteActiveAiTasks: canExecuteActiveAiTasks(input.subscriptionStatus),
    updatedAt: input.now.toISOString(),
  };
}

function readPositiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : fallback;
}

function readNonNegInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback;
}

/**
 * 统一解析租户 entitlements_snapshot 配额快照：
 * 优先使用快照中的显式配额值（支持大客户定制覆写）；
 * 历史空快照或字段缺失时统一兜底为对应套餐（或 TRIAL）基准值。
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
    freeStorageGb: readNonNegInt(raw.freeStorageGb, spec.freeStorageGb),
    cloudConcurrencyLimit: readPositiveInt(raw.cloudConcurrencyLimit, spec.cloudConcurrencyLimit),
    creditPackDiscountBps: readPositiveInt(raw.creditPackDiscountBps, spec.creditPackDiscountBps),
    carryoverRateBps: readNonNegInt(raw.carryoverRateBps, spec.carryoverRateBps),
    allowTempHire: typeof raw.allowTempHire === 'boolean' ? raw.allowTempHire : spec.allowTempHire,
  };
}

/**
 * AI 员工运行时准入判定纯函数（FR-05 / BR-10 / D7）：
 * 1. 订阅不可执行 AI 任务（INACTIVE / FROZEN_READONLY / ARCHIVED）-> 一律 DENIED
 * 2. 若企业租户显式定制过员工清单（customEnabledAgentsOverride=true），单租户定制列表优先；
 *    否则优先读取 985 套餐正向配置（planAgentPolicy.enabledAgents），对在役老租户实时生效
 * 3. 允许跨档临时雇佣且属于可临时雇佣池 -> TEMP_HIRE_ALLOWED
 * 4. 其余 -> DENIED
 */
export function checkAgentAccess(
  entitlements: Pick<
    TenantEntitlementsSnapshot,
    'canExecuteActiveAiTasks' | 'enabledAgents' | 'allowTempHire'
  > & {
    readonly planCode?: PlanCode;
    readonly customEnabledAgentsOverride?: boolean;
  },
  agentCode: string,
  planAgentPolicy?: PlanAgentAccessPolicy,
): AgentAccessDecision {
  if (!entitlements.canExecuteActiveAiTasks) {
    return { decision: 'DENIED', reasonCode: 'SUBSCRIPTION_INACTIVE' };
  }
  const effectiveEnabledAgents = entitlements.customEnabledAgentsOverride
    ? entitlements.enabledAgents
    : (planAgentPolicy?.enabledAgents ?? entitlements.enabledAgents);
  if (effectiveEnabledAgents.includes(agentCode)) {
    return { decision: 'INCLUDED' };
  }
  if (!entitlements.allowTempHire) {
    return { decision: 'DENIED', reasonCode: 'TEMP_HIRE_NOT_ALLOWED' };
  }
  const hireablePool: readonly string[] = planAgentPolicy?.tempHireableAgents ?? TEMP_HIREABLE_AGENT_CODES;
  if (hireablePool.includes(agentCode)) {
    return { decision: 'TEMP_HIRE_ALLOWED', meterKey: AGENT_TEMP_HIRE_METER_KEY };
  }
  return { decision: 'DENIED', reasonCode: 'AGENT_NOT_HIREABLE' };
}
