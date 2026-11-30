import { AppError, type BucketId } from '@lingshu/shared';

export type CreditBucketType = 'TRIAL_GIFT' | 'MONTHLY_GRANT' | 'TOPUP_PACK' | 'OVERDRAFT_BUFFER';

export const BUCKET_PRIORITY: Record<CreditBucketType, number> = {
  TRIAL_GIFT: 1,
  MONTHLY_GRANT: 2,
  TOPUP_PACK: 3,
  OVERDRAFT_BUFFER: 4,
};

/** 私域基础客服应急透支缓冲上限（-50 点） */
export const PRIVATE_OVERDRAFT_LIMIT_POINTS = 50;

export interface CreditBucketSnapshot {
  readonly id: BucketId;
  readonly bucketType: CreditBucketType;
  readonly priority: number;
  readonly remainingPoints: number;
  readonly expiresAt: Date | null;
}

export interface BucketDeductionItem {
  readonly bucketId: BucketId;
  readonly deductedPoints: number;
}

/**
 * 多 Bucket 优先级扣减纯函数：
 * 1. 过滤已过期桶与空桶；
 * 2. 严格按 priority ASC、expiresAt ASC（先到期先扣）排序；
 * 3. 仅当 allowOverdraft=true（企微私域基础客服）时，允许动用最多 50 点应急透支缓冲。
 */
export function planBucketDeductions(params: {
  buckets: readonly CreditBucketSnapshot[];
  requiredPoints: number;
  now: Date;
  allowOverdraft?: boolean;
}): { deductions: BucketDeductionItem[]; overdraftUsed: number } {
  if (params.requiredPoints <= 0) {
    return { deductions: [], overdraftUsed: 0 };
  }

  const activeBuckets = params.buckets
    .filter((b) => b.bucketType !== 'OVERDRAFT_BUFFER' && b.remainingPoints > 0)
    .filter((b) => b.expiresAt === null || b.expiresAt.getTime() > params.now.getTime())
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      const aExp = a.expiresAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
      const bExp = b.expiresAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
      return aExp - bExp;
    });

  let remaining = params.requiredPoints;
  const deductions: BucketDeductionItem[] = [];

  for (const bucket of activeBuckets) {
    if (remaining <= 0) break;
    const take = Math.min(bucket.remainingPoints, remaining);
    deductions.push({ bucketId: bucket.id, deductedPoints: take });
    remaining -= take;
  }

  if (remaining > 0) {
    if (params.allowOverdraft && remaining <= PRIVATE_OVERDRAFT_LIMIT_POINTS) {
      return { deductions, overdraftUsed: remaining };
    }
    throw AppError.insufficientCredits('算力积分余额不足，请购买加油包或升级套餐', {
      requiredPoints: params.requiredPoints,
      shortfallPoints: remaining,
    });
  }

  return { deductions, overdraftUsed: 0 };
}
