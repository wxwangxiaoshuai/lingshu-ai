import {
  AppError,
  type BucketId,
  type CreditBucketCategory,
  type CreditBucketStatus,
  type CreditRevokeMode,
} from '@lingshu/shared';

/** 默认应急透支缓冲上限（50 点） */
export const DEFAULT_OVERDRAFT_LIMIT_POINTS = 50;

/** 消费回冲原桶已过期/已回收时，新建补偿桶默认有效天数（7 天） */
export const DEFAULT_COMPENSATION_TTL_DAYS = 7;

export interface CreditBucketForPlan {
  readonly id: BucketId;
  readonly bucketCategory: CreditBucketCategory;
  readonly priority: number;
  readonly totalPoints: number;
  readonly remainingPoints: number;
  readonly status: CreditBucketStatus;
  readonly expiresAt: Date | null;
  readonly refundable: boolean;
  readonly unitValueMicros: number;
  readonly createdAt: Date;
}

export interface PlannedAllocation {
  readonly bucketId: BucketId;
  readonly deltaPoints: number;
  readonly unitValueMicros: number;
  readonly revenueCnyMicros: number;
  readonly nextRemainingPoints: number;
  readonly nextStatus: CreditBucketStatus;
}

export interface PlannedBucketRevoke {
  readonly bucketId: BucketId;
  readonly revokePoints: number;
  readonly unitValueMicros: number;
  readonly nextRemainingPoints: number;
  readonly nextStatus: 'ACTIVE' | 'REVOKED';
}

/** 纯整数微元乘积校验：防止极端大额乘积超出 JS 安全整数范围 */
export function safeMultiplyMicros(pointsAbs: number, unitValueMicros: number): number {
  const product = Math.abs(pointsAbs) * unitValueMicros;
  if (!Number.isSafeInteger(product)) {
    throw AppError.of({
      code: 'VALIDATION_FAILED',
      httpStatus: 422,
      message: '积分折算微元超出安全整数范围',
    });
  }
  return product;
}

/**
 * 带符号真实净可用额（允许为负，严禁 MAX(0) 截断）：
 * 仅累加 status=ACTIVE 且未过期的桶剩余额，再减去在途冻结与透支负债。
 */
export function computeSignedNetAvailable(params: {
  readonly activeBuckets: readonly Pick<CreditBucketForPlan, 'status' | 'remainingPoints' | 'expiresAt'>[];
  readonly heldPoints: number;
  readonly overdraftPoints: number;
  readonly now: Date;
}): number {
  const nowMs = params.now.getTime();
  const usableBucketSum = params.activeBuckets
    .filter((b) => b.status === 'ACTIVE' && b.remainingPoints > 0)
    .filter((b) => b.expiresAt === null || b.expiresAt.getTime() > nowMs)
    .reduce((acc, b) => acc + b.remainingPoints, 0);
  return usableBucketSum - params.heldPoints - params.overdraftPoints;
}

/**
 * 跨桶扣减纯函数（PRIORITY_THEN_FEFO）：
 * 1. 过滤 status=ACTIVE、remainingPoints > 0 且未过期桶；
 * 2. 按 priority ASC -> expiresAt ASC (NULL 排最后) -> createdAt ASC 排序扣减；
 * 3. 按纯整数公式 abs(deltaPoints) * unitValueMicros 汇总单笔递延收入；
 * 4. 支持 STRICT / OVERDRAFT_CAPPED / FORCE_COMMIT 三种余额不足策略。
 */
export function planBucketDeductions(params: {
  readonly buckets: readonly CreditBucketForPlan[];
  readonly requiredPoints: number;
  readonly now: Date;
  readonly mode: 'STRICT' | 'OVERDRAFT_CAPPED' | 'FORCE_COMMIT';
  readonly currentOverdraftPoints: number;
  readonly overdraftLimitPoints?: number;
}): {
  readonly allocations: PlannedAllocation[];
  readonly overdraftDelta: number;
  readonly totalRevenueCnyMicros: number;
} {
  if (params.requiredPoints === 0) {
    return { allocations: [], overdraftDelta: 0, totalRevenueCnyMicros: 0 };
  }

  const nowMs = params.now.getTime();
  const eligible = params.buckets
    .filter((b) => b.status === 'ACTIVE' && b.remainingPoints > 0)
    .filter((b) => b.expiresAt === null || b.expiresAt.getTime() > nowMs)
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      const aExp = a.expiresAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
      const bExp = b.expiresAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
      if (aExp !== bExp) return aExp - bExp;
      return a.createdAt.getTime() - b.createdAt.getTime();
    });

  let remaining = params.requiredPoints;
  let totalRevenueCnyMicros = 0;
  const allocations: PlannedAllocation[] = [];

  for (const bucket of eligible) {
    if (remaining <= 0) break;
    const take = Math.min(bucket.remainingPoints, remaining);
    const rev = safeMultiplyMicros(take, bucket.unitValueMicros);
    const nextRemaining = bucket.remainingPoints - take;
    allocations.push({
      bucketId: bucket.id,
      deltaPoints: -take,
      unitValueMicros: bucket.unitValueMicros,
      revenueCnyMicros: rev,
      nextRemainingPoints: nextRemaining,
      nextStatus: nextRemaining === 0 ? 'DEPLETED' : 'ACTIVE',
    });
    totalRevenueCnyMicros += rev;
    remaining -= take;
  }

  if (remaining > 0) {
    if (params.mode === 'FORCE_COMMIT') {
      return { allocations, overdraftDelta: remaining, totalRevenueCnyMicros };
    }
    const limit = params.overdraftLimitPoints ?? DEFAULT_OVERDRAFT_LIMIT_POINTS;
    if (params.mode === 'OVERDRAFT_CAPPED' && params.currentOverdraftPoints + remaining <= limit) {
      return { allocations, overdraftDelta: remaining, totalRevenueCnyMicros };
    }
    throw AppError.insufficientCredits('算力积分余额不足，请购买加油包或升级套餐', {
      requiredPoints: params.requiredPoints,
      shortfallPoints: remaining,
    });
  }

  return { allocations, overdraftDelta: 0, totalRevenueCnyMicros };
}

/**
 * 消费故障回冲规划纯函数（要求 originalAllocations 按 id ASC 确定性排序）：
 * 1. 未过期且非 REVOKED/EXPIRED 的原桶直接加回原桶；
 * 2. 原桶已过期或已回收的部分归集至 7 天补偿桶；
 * 3. 原消耗含透支额时，优先冲减账户当前 overdraftPoints，已还清余量一并退入补偿桶。
 */
export function planConsumptionRefund(params: {
  readonly originalAllocations: readonly {
    readonly bucketId: BucketId;
    readonly deductedPoints: number;
    readonly unitValueMicros: number;
  }[];
  readonly originalOverdraftDelta: number;
  readonly alreadyRefundedPoints: number;
  readonly refundPoints: number;
  readonly bucketsById: ReadonlyMap<BucketId, CreditBucketForPlan>;
  readonly currentOverdraftPoints: number;
  readonly now: Date;
}): {
  readonly originalBucketRestores: {
    readonly bucketId: BucketId;
    readonly restorePoints: number;
    readonly unitValueMicros: number;
  }[];
  readonly reduceOverdraftPoints: number;
  readonly compensationBucketPoints: number;
} {
  const totalConsumed =
    params.originalAllocations.reduce((sum, a) => sum + a.deductedPoints, 0) + params.originalOverdraftDelta;
  if (params.refundPoints <= 0 || params.alreadyRefundedPoints + params.refundPoints > totalConsumed) {
    throw AppError.of({
      code: 'CREDIT_REFUND_EXCEEDS_CONSUMED',
      httpStatus: 409,
      message: '回冲积分必须大于 0 且累计不得超过原消耗额度',
    });
  }

  let skip = params.alreadyRefundedPoints;
  let toRefund = params.refundPoints;
  const nowMs = params.now.getTime();
  const originalBucketRestores: { bucketId: BucketId; restorePoints: number; unitValueMicros: number }[] = [];
  let compensationBucketPoints = 0;
  let reduceOverdraftPoints = 0;

  for (const alloc of params.originalAllocations) {
    if (toRefund <= 0) break;
    if (skip >= alloc.deductedPoints) {
      skip -= alloc.deductedPoints;
      continue;
    }
    const take = Math.min(alloc.deductedPoints - skip, toRefund);
    skip = 0;
    toRefund -= take;

    const bucket = params.bucketsById.get(alloc.bucketId);
    const canRestoreOriginal =
      bucket !== undefined &&
      bucket.status !== 'REVOKED' &&
      bucket.status !== 'EXPIRED' &&
      (bucket.expiresAt === null || bucket.expiresAt.getTime() > nowMs);

    if (canRestoreOriginal) {
      originalBucketRestores.push({
        bucketId: alloc.bucketId,
        restorePoints: take,
        unitValueMicros: alloc.unitValueMicros,
      });
    } else {
      compensationBucketPoints += take;
    }
  }

  if (toRefund > 0 && params.originalOverdraftDelta > skip) {
    const overdraftSlice = Math.min(params.originalOverdraftDelta - skip, toRefund);
    reduceOverdraftPoints = Math.min(overdraftSlice, params.currentOverdraftPoints);
    compensationBucketPoints += overdraftSlice - reduceOverdraftPoints;
  }

  return { originalBucketRestores, reduceOverdraftPoints, compensationBucketPoints };
}

/**
 * 来源批次双模式回收校验纯函数：
 * - STRICT_FULL：要求未用于还债且全部入桶点数完整未消耗且不穿透在途冻结；
 * - REVOKE_REMAINING：仅回收未过期剩余且不超过当前净可用额，部分回收保持 ACTIVE 守恒恒等式，归零置 REVOKED。
 */
export function planSourceRevoke(params: {
  readonly mode: CreditRevokeMode;
  readonly batchBuckets: readonly CreditBucketForPlan[];
  readonly repaidOverdraftPoints: number;
  readonly signedNetAvailable: number;
  readonly now: Date;
}): {
  readonly bucketsToRevoke: PlannedBucketRevoke[];
  readonly totalRevokePoints: number;
  readonly unrecoverablePoints: number;
} {
  const nowMs = params.now.getTime();
  const activeBatchBuckets = params.batchBuckets.filter(
    (b) => b.status === 'ACTIVE' && b.remainingPoints > 0 && (b.expiresAt === null || b.expiresAt.getTime() > nowMs),
  );
  const sumTotalInBuckets = params.batchBuckets.reduce((s, b) => s + b.totalPoints, 0);
  const sumRemainingActive = activeBatchBuckets.reduce((s, b) => s + b.remainingPoints, 0);
  const grantedTotal = sumTotalInBuckets + params.repaidOverdraftPoints;

  if (grantedTotal === 0) {
    return { bucketsToRevoke: [], totalRevokePoints: 0, unrecoverablePoints: 0 };
  }

  if (params.mode === 'STRICT_FULL') {
    const hasAnyConsumedOrRepaid =
      params.repaidOverdraftPoints > 0 ||
      params.batchBuckets.some((b) => !b.refundable || b.status !== 'ACTIVE' || b.remainingPoints !== b.totalPoints) ||
      sumRemainingActive !== grantedTotal;
    if (hasAnyConsumedOrRepaid) {
      throw AppError.of({
        code: 'CREDIT_BUCKET_ALREADY_CONSUMED',
        httpStatus: 409,
        message: '该来源积分批次已有消耗或已用于偿还透支负债，无法执行 STRICT_FULL 回收',
      });
    }
    if (sumRemainingActive > params.signedNetAvailable) {
      throw AppError.of({
        code: 'CREDIT_INSUFFICIENT_AVAILABLE_FOR_REVOKE',
        httpStatus: 409,
        message: '账户存在在途冻结导致净可用额不足，暂无法回收该批次积分',
      });
    }
    return {
      bucketsToRevoke: activeBatchBuckets.map((b) => ({
        bucketId: b.id,
        revokePoints: b.remainingPoints,
        unitValueMicros: b.unitValueMicros,
        nextRemainingPoints: 0,
        nextStatus: 'REVOKED',
      })),
      totalRevokePoints: sumRemainingActive,
      unrecoverablePoints: 0,
    };
  }

  let budget = Math.max(0, params.signedNetAvailable);
  const bucketsToRevoke: PlannedBucketRevoke[] = [];
  let totalRevokePoints = 0;

  for (const b of activeBatchBuckets) {
    if (!b.refundable || budget <= 0) continue;
    const take = Math.min(b.remainingPoints, budget);
    const nextRemaining = b.remainingPoints - take;
    bucketsToRevoke.push({
      bucketId: b.id,
      revokePoints: take,
      unitValueMicros: b.unitValueMicros,
      nextRemainingPoints: nextRemaining,
      nextStatus: nextRemaining === 0 ? 'REVOKED' : 'ACTIVE',
    });
    totalRevokePoints += take;
    budget -= take;
  }

  return {
    bucketsToRevoke,
    totalRevokePoints,
    unrecoverablePoints: Math.max(0, grantedTotal - totalRevokePoints),
  };
}

/** 会计恒等式三项验算（须在同事务懒核销到期桶后调用） */
export function verifyAccountInvariants(params: {
  readonly account: {
    readonly totalRemainingPoints: number;
    readonly heldPoints: number;
    readonly overdraftPoints: number;
  };
  readonly activeBucketsSum: number;
  readonly activeHoldsSum: number;
  readonly ledgerDeltaSum: number;
}): { readonly ok: boolean; readonly anomalies: string[] } {
  const anomalies: string[] = [];
  if (params.account.totalRemainingPoints !== params.activeBucketsSum) {
    anomalies.push(
      `totalRemainingPoints(${params.account.totalRemainingPoints}) !== ΣACTIVE_BUCKETS(${params.activeBucketsSum})`,
    );
  }
  if (params.account.heldPoints !== params.activeHoldsSum) {
    anomalies.push(`heldPoints(${params.account.heldPoints}) !== ΣHELD(${params.activeHoldsSum})`);
  }
  const lhs = params.account.totalRemainingPoints - params.account.overdraftPoints;
  if (lhs !== params.ledgerDeltaSum) {
    anomalies.push(`totalRemaining - overdraft (${lhs}) !== Σledger.deltaPoints(${params.ledgerDeltaSum})`);
  }
  return { ok: anomalies.length === 0, anomalies };
}
