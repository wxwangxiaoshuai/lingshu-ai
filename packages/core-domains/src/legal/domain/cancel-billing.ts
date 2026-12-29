import type { LegalBillingStage } from '@lingshu/shared';

/**
 * 905 运行中取消任务折后阶段实耗结算纯函数（严格对齐 PRD BR-05 与评审 P0-1）：
 * - isTrialFree 或排队中（NONE）：0 扣分；
 * - QCC_DONE：按预冻结时同折扣率锁定的企查查阶段实耗上限结算（绝不超过 heldPoints）；
 * - REVIEW_STARTED：封顶为真实折后预冻结积分 heldPoints，绝不击穿 PRO/ENTERPRISE 折扣上限。
 */
export function computeCancelledPoints(row: {
  readonly isTrialFree: boolean;
  readonly billingStage: LegalBillingStage;
  readonly heldPoints: number;
  readonly qccStagePoints: number;
}): number {
  if (row.isTrialFree || row.billingStage === 'NONE') return 0;
  if (row.billingStage === 'QCC_DONE') {
    return Math.max(0, Math.min(row.heldPoints, row.qccStagePoints));
  }
  return Math.max(0, row.heldPoints);
}

/** 按预冻结折后积分等比锁定企查查阶段实耗上限（默认 10/30 = 1/3，向下取整且不超过 heldPoints） */
export function computeQccStageCapPoints(heldPoints: number): number {
  if (heldPoints <= 0) return 0;
  return Math.min(heldPoints, Math.max(1, Math.floor((heldPoints * 10) / 30)));
}
