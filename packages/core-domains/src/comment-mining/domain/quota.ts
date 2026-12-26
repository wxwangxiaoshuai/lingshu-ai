import type { CommentScanMode, PlanCode } from '@lingshu/shared';

export interface CommentPlanQuotaPolicy {
  readonly period: 'LIFETIME' | 'DAILY_CST';
  readonly ownWorksLimit: number;
  readonly ownWorksMaxComments: number;
  readonly targetWorkLimit: number;
  readonly targetWorkMaxComments: number;
  /** 同行爆款明文展示 A 级上限（null 表示全量明文） */
  readonly targetWorkVisibleHighCap: number | null;
  readonly allowDesktopPrefill: boolean;
  readonly allowProactivePatrol: boolean;
  readonly maxPatrolAccounts: number;
}

/** 四档套餐权益与巡检配额矩阵（严格对齐 BR-10） */
export const COMMENT_MINING_PLAN_QUOTAS: Readonly<Record<PlanCode, CommentPlanQuotaPolicy>> = {
  TRIAL: {
    period: 'LIFETIME',
    ownWorksLimit: 3,
    ownWorksMaxComments: 50,
    targetWorkLimit: 1,
    targetWorkMaxComments: 50,
    targetWorkVisibleHighCap: 3,
    allowDesktopPrefill: false,
    allowProactivePatrol: false,
    maxPatrolAccounts: 0,
  },
  LITE: {
    period: 'DAILY_CST',
    ownWorksLimit: 5,
    ownWorksMaxComments: 100,
    targetWorkLimit: 2,
    targetWorkMaxComments: 50,
    targetWorkVisibleHighCap: null,
    allowDesktopPrefill: true,
    allowProactivePatrol: false,
    maxPatrolAccounts: 0,
  },
  PRO: {
    period: 'DAILY_CST',
    ownWorksLimit: 20,
    ownWorksMaxComments: 200,
    targetWorkLimit: 10,
    targetWorkMaxComments: 200,
    targetWorkVisibleHighCap: null,
    allowDesktopPrefill: true,
    allowProactivePatrol: true,
    maxPatrolAccounts: 2,
  },
  ENTERPRISE: {
    period: 'DAILY_CST',
    ownWorksLimit: 50,
    ownWorksMaxComments: 300,
    targetWorkLimit: 30,
    targetWorkMaxComments: 300,
    targetWorkVisibleHighCap: null,
    allowDesktopPrefill: true,
    allowProactivePatrol: true,
    maxPatrolAccounts: 10,
  },
};

/** 计算东八区（UTC+8）当日 00:00:00 对应的 UTC Date */
export function startOfChinaTodayUtc(now: Date = new Date()): Date {
  const cstOffsetMs = 8 * 60 * 60 * 1000;
  const cstMs = now.getTime() + cstOffsetMs;
  const cstDayStartMs = Math.floor(cstMs / 86_400_000) * 86_400_000;
  return new Date(cstDayStartMs - cstOffsetMs);
}

/** 判定单次评论巡检是否命中套餐频次配额上限 */
export function evaluateScanQuota(input: {
  readonly planCode: PlanCode;
  readonly mode: CommentScanMode;
  readonly usedCount: number;
}):
  | { readonly allowed: true; readonly maxComments: number; readonly visibleHighCap: number | null; readonly remaining: number }
  | { readonly allowed: false; readonly reasonZh: string; readonly suggestUpgrade: boolean } {
  const policy = COMMENT_MINING_PLAN_QUOTAS[input.planCode];
  const limit = input.mode === 'OWN_WORKS' ? policy.ownWorksLimit : policy.targetWorkLimit;
  if (input.usedCount >= limit) {
    const scopeText = policy.period === 'LIFETIME' ? '体验期' : '今日';
    const modeText = input.mode === 'OWN_WORKS' ? '自家作品' : '同行爆款';
    return {
      allowed: false,
      suggestUpgrade: input.planCode !== 'ENTERPRISE',
      reasonZh: `${scopeText}${modeText}评论巡检次数已达上限（${limit} 次），${
        input.planCode === 'ENTERPRISE' ? '明日 00:00 自动重置' : '升级套餐可立即解锁更高额度'
      }。`,
    };
  }
  return {
    allowed: true,
    maxComments: input.mode === 'OWN_WORKS' ? policy.ownWorksMaxComments : policy.targetWorkMaxComments,
    visibleHighCap: input.mode === 'TARGET_WORK' ? policy.targetWorkVisibleHighCap : null,
    remaining: Math.max(0, limit - input.usedCount),
  };
}

/** 实时套餐动态解锁判定（修复 F-07：TRIAL 升级为付费套餐后历史锁定条目自动解锁） */
export function isItemEffectivelyLocked(currentPlanCode: PlanCode, itemIsLockedByPlan: boolean): boolean {
  return currentPlanCode === 'TRIAL' && itemIsLockedByPlan;
}

/** 获取当前套餐允许配置的 946 自动巡检账号槽位上限 */
export function getMaxPatrolAccounts(planCode: PlanCode): number {
  return COMMENT_MINING_PLAN_QUOTAS[planCode].maxPatrolAccounts;
}
