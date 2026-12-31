import { serviceMonthBoundary } from './refund-value.js';

/** 预约退款成功后需要按服务月筛选的积分桶 */
export interface RefundScopeBucket {
  readonly id: string;
  readonly sourceType: string;
  readonly meta: Record<string, unknown>;
}

const BONUS_SOURCE_TYPES = new Set(['PLAN_YEARLY_BONUS', 'PLAN_UPGRADE_YEARLY_BONUS', 'PLAN_UPGRADE_DELTA']);

/** 该期月赠的服务月起点不早于计价截止，才属于应取消或回收的发放 */
export function isServiceMonthAfterCutoff(anchorAt: Date, periodIndex: number, cutoffAt: Date): boolean {
  if (!Number.isInteger(periodIndex) || periodIndex < 1) return false;
  return serviceMonthBoundary(anchorAt, periodIndex - 1).getTime() >= cutoffAt.getTime();
}

/** 未发放计划：截止后的月赠全部取消，尚未发出的额外赠分也取消 */
export function shouldCancelPendingGrant(
  grantType: string,
  periodIndex: number,
  anchorAt: Date,
  cutoffAt: Date,
): boolean {
  if (grantType === 'YEARLY_BONUS') return true;
  return isServiceMonthAfterCutoff(anchorAt, periodIndex, cutoffAt);
}

function periodIndexOf(meta: Record<string, unknown>): number | null {
  const value = meta.periodIndex;
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

function isPostCutoffMonthly(bucket: RefundScopeBucket, anchorAt: Date, cutoffAt: Date): boolean {
  if (bucket.sourceType !== 'PLAN_MONTHLY_GRANT') return false;
  const periodIndex = periodIndexOf(bucket.meta);
  // 缺少服务月序号时保留，避免把已按全月计价的余额误收回
  if (periodIndex === null) return false;
  return isServiceMonthAfterCutoff(anchorAt, periodIndex, cutoffAt);
}

/**
 * 渠道成功只回收两类：截止后服务月的月赠及其衍生结转、未用额外赠分及其结转。
 * 保留期内月赠以及由这些桶结转出来的余额不进入回收名单。
 */
export function selectRefundRevokeBucketIds(
  buckets: readonly RefundScopeBucket[],
  anchorAt: Date,
  cutoffAt: Date,
): string[] {
  const revokeIds = new Set<string>();
  for (const bucket of buckets) {
    if (BONUS_SOURCE_TYPES.has(bucket.sourceType) || isPostCutoffMonthly(bucket, anchorAt, cutoffAt)) {
      revokeIds.add(bucket.id);
    }
  }
  // 不动点闭包收敛：支持任意多跳与乱序返回桶列表的结转链（899 B-05/高危-3）
  let changed = true;
  while (changed) {
    changed = false;
    for (const bucket of buckets) {
      if (revokeIds.has(bucket.id)) continue;
      if (bucket.sourceType !== 'PLAN_MONTHLY_CARRYOVER' && bucket.meta.isCarryover !== true) continue;
      const sourceId = bucket.meta.sourceBucketId;
      if (typeof sourceId === 'string' && revokeIds.has(sourceId)) {
        revokeIds.add(bucket.id);
        changed = true;
      }
    }
  }
  return [...revokeIds];
}
