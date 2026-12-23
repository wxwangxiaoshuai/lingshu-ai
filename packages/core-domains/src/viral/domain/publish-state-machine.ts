import type { ViralPublishItemStatus, ViralTaskStatus } from '@lingshu/shared';

/** 允许的状态机合法跃迁（含 R2-P1-3 补齐的 DISPATCHING → NEEDS_RECONCILE 保守防重发路径） */
const ALLOWED_TRANSITIONS: Readonly<Record<ViralPublishItemStatus, readonly ViralPublishItemStatus[]>> = {
  SCHEDULED: ['DISPATCHING', 'CANCELLED'],
  DISPATCHING: ['PUBLISHING', 'FAILED', 'NEEDS_RECONCILE'],
  PUBLISHING: ['NEED_HUMAN', 'PUBLISHED', 'FAILED', 'NEEDS_RECONCILE'],
  NEED_HUMAN: ['PUBLISHING', 'FAILED', 'NEEDS_RECONCILE'],
  NEEDS_RECONCILE: ['PUBLISHED', 'FAILED'],
  PUBLISHED: [],
  FAILED: ['DISPATCHING'],
  CANCELLED: [],
};

export function canTransitionPublishItem(
  from: ViralPublishItemStatus,
  to: ViralPublishItemStatus,
  options?: { readonly failureConfirmedUnsubmitted?: boolean },
): boolean {
  if (!ALLOWED_TRANSITIONS[from].includes(to)) return false;
  if (from === 'FAILED' && to === 'DISPATCHING') {
    return options?.failureConfirmedUnsubmitted === true;
  }
  return true;
}

/**
 * BR-09 / AC-19：父级追爆任务汇总态推导
 * 优先级：NEEDS_RECONCILE > NEED_HUMAN > 进行中(PUBLISHING/DISPATCHING/SCHEDULED) > 终态聚合
 */
export function deriveParentTaskStatus(
  itemStatuses: readonly ViralPublishItemStatus[],
  fallbackWhenEmpty: ViralTaskStatus = 'READY',
): ViralTaskStatus {
  if (itemStatuses.length === 0) return fallbackWhenEmpty;
  if (itemStatuses.some((s) => s === 'NEEDS_RECONCILE')) return 'NEEDS_RECONCILE';
  if (itemStatuses.some((s) => s === 'NEED_HUMAN')) return 'NEED_HUMAN';
  if (itemStatuses.some((s) => s === 'SCHEDULED' || s === 'DISPATCHING' || s === 'PUBLISHING')) {
    return 'PUBLISHING';
  }
  const hasPublished = itemStatuses.some((s) => s === 'PUBLISHED');
  const allPublished = itemStatuses.every((s) => s === 'PUBLISHED');
  const allCancelled = itemStatuses.every((s) => s === 'CANCELLED');
  if (allPublished) return 'PUBLISHED';
  if (hasPublished) return 'PARTIAL_SUCCESS';
  if (allCancelled) return 'CANCELLED';
  return 'FAILED';
}

/**
 * BR-12 / AC-23：效果与 ROI 综合互动率口径
 * - 视频优先取 plays，图文取 impressions，分母 ≤ 0 或缺失的样本自动排除；
 * - 全部样本无有效分母时返回 null（前端展示「—」）。
 */
export function calculateAggregateEngagementRate(
  works: readonly {
    readonly isVideo: boolean;
    readonly plays: number | null;
    readonly impressions: number | null;
    readonly likes: number | null;
    readonly collects: number | null;
    readonly comments: number | null;
    readonly shares: number | null;
  }[],
): number | null {
  let numerator = 0;
  let denominator = 0;
  for (const w of works) {
    const denom = w.isVideo ? (w.plays ?? w.impressions ?? 0) : (w.impressions ?? w.plays ?? 0);
    if (denom <= 0) continue;
    const eng = (w.likes ?? 0) + (w.collects ?? 0) + (w.comments ?? 0) + (w.shares ?? 0);
    numerator += eng;
    denominator += denom;
  }
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 10_000) / 10_000;
}

/** 按中文语速（约 4.5 字/秒）前置估算口播视频时长（秒），用于提交渲染前拦截 >60s 文案 */
export function estimateSpokenDurationSec(segments: readonly { readonly spokenText: string }[]): number {
  const totalChars = segments.reduce((sum, seg) => sum + seg.spokenText.replace(/\s+/g, '').length, 0);
  if (totalChars === 0) return 0;
  return Math.ceil(totalChars / 4.5);
}
