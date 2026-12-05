import type { BillingCycle, PlanCode } from '@lingshu/shared';

export type { BillingCycle, PlanCode };

/**
 * 四档订阅套餐目录与纯函数算价引擎（零 I/O 依赖）
 * 所有金额一律采用整数微元（1 元 = 1,000,000 微元），严禁浮点数精度漂移
 */

export interface PlanSpec {
  readonly code: PlanCode;
  readonly name: string;
  readonly rank: number;
  /** 月付标价（微元） */
  readonly monthlyPriceMicros: number;
  readonly maxStores: number;
  readonly maxSubAccounts: number;
  readonly maxDesktopNodes: number;
  readonly maxSocialAccounts: number;
  readonly maxStorageGb: number;
  /** 月度赠送算力积分 */
  readonly monthlyGrantPoints: number;
  readonly enabledAgents: readonly string[];
}

export const PLAN_CATALOG: Record<PlanCode, PlanSpec> = {
  TRIAL: {
    code: 'TRIAL',
    name: '新手体验版',
    rank: 0,
    monthlyPriceMicros: 9_900_000,
    maxStores: 1,
    maxSubAccounts: 1,
    maxDesktopNodes: 1,
    maxSocialAccounts: 2,
    maxStorageGb: 5,
    monthlyGrantPoints: 5_000,
    enabledAgents: ['orchestrator', 'growth_trial'],
  },
  STARTER: {
    code: 'STARTER',
    name: '单店启航版',
    rank: 1,
    monthlyPriceMicros: 299_000_000,
    maxStores: 1,
    maxSubAccounts: 3,
    maxDesktopNodes: 1,
    maxSocialAccounts: 5,
    maxStorageGb: 20,
    monthlyGrantPoints: 15_000,
    enabledAgents: ['orchestrator', 'acquisition', 'geo', 'wecom_basic'],
  },
  GROWTH: {
    code: 'GROWTH',
    name: '全域增长版',
    rank: 2,
    monthlyPriceMicros: 699_000_000,
    maxStores: 3,
    maxSubAccounts: 10,
    maxDesktopNodes: 2,
    maxSocialAccounts: 15,
    maxStorageGb: 100,
    monthlyGrantPoints: 45_000,
    enabledAgents: ['orchestrator', 'acquisition', 'geo', 'wecom_basic', 'radar', 'voice_outbound', 'legal'],
  },
  FLAGSHIP: {
    code: 'FLAGSHIP',
    name: '连锁旗舰版',
    rank: 3,
    monthlyPriceMicros: 1_699_000_000,
    maxStores: 10,
    maxSubAccounts: 30,
    maxDesktopNodes: 5,
    maxSocialAccounts: 50,
    maxStorageGb: 500,
    monthlyGrantPoints: 150_000,
    enabledAgents: [
      'orchestrator',
      'acquisition',
      'geo',
      'wecom_basic',
      'radar',
      'voice_outbound',
      'legal',
      'live_host',
      'multi_store_brain',
    ],
  },
};

/** 按周期计算实付价格（月付 100%、季付 9 折、年付 8 折） */
export function calculateCyclePriceMicros(planCode: PlanCode, cycle: BillingCycle): number {
  const base = PLAN_CATALOG[planCode].monthlyPriceMicros;
  if (planCode === 'TRIAL') return base;
  if (cycle === 'MONTHLY') return base;
  if (cycle === 'QUARTERLY') return Math.trunc((base * 3 * 90) / 100);
  // 年付 8 折
  return Math.trunc((base * 12 * 80) / 100);
}

/**
 * 途中升级补差计算（Proration）：
 * 新套餐周期价 × (剩余天数 / 总天数) - 旧套餐未用残值，并按比例补发当月积分差额
 */
export function calculateUpgradeProration(params: {
  fromPlan: PlanCode;
  toPlan: PlanCode;
  cycle: BillingCycle;
  remainingDays: number;
  totalDays: number;
}): { payDeltaMicros: number; bonusGrantPoints: number } {
  const safeTotal = Math.max(1, params.totalDays);
  const safeRemain = Math.max(0, Math.min(params.remainingDays, safeTotal));
  const oldPrice = calculateCyclePriceMicros(params.fromPlan, params.cycle);
  const newPrice = calculateCyclePriceMicros(params.toPlan, params.cycle);

  const oldResidual = Math.trunc((oldPrice * safeRemain) / safeTotal);
  const newProrated = Math.trunc((newPrice * safeRemain) / safeTotal);
  const payDeltaMicros = Math.max(0, newProrated - oldResidual);

  const pointsDiff = Math.max(
    0,
    PLAN_CATALOG[params.toPlan].monthlyGrantPoints - PLAN_CATALOG[params.fromPlan].monthlyGrantPoints,
  );
  const bonusGrantPoints = Math.trunc((pointsDiff * safeRemain) / safeTotal);

  return { payDeltaMicros, bonusGrantPoints };
}

/**
 * 增购 Add-on 同日到期对齐折算（Co-termination）：
 * 按主订阅剩余天数折算首期费用，expiresAt 严格等于主订阅到期日
 */
export function calculateCoterminatedAddonPriceMicros(params: {
  monthlyUnitPriceMicros: number;
  quantity: number;
  remainingDays: number;
  cycleDays?: number;
}): number {
  const days = Math.max(1, params.cycleDays ?? 30);
  const remain = Math.max(1, params.remainingDays);
  return Math.trunc((params.monthlyUnitPriceMicros * params.quantity * remain) / days);
}
