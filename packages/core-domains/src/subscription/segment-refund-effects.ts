import { subscriptionSegmentRepository as segRepo, type SubscriptionSegmentRow, type TenantTx } from '@lingshu/db';
import { AppError, type TenantId } from '@lingshu/shared';

async function writeState(
  tx: TenantTx,
  tenantId: TenantId,
  seg: SubscriptionSegmentRow,
  patch: { readonly state?: SubscriptionSegmentRow['state']; readonly endAt?: Date; readonly pausedAt?: Date | null; readonly activeRefundPlanId?: string | null },
  eventType: 'PAUSED' | 'RESUMED' | 'REFUND_CANCELLED',
  sourceKey: string,
  now: Date,
) {
  const updated = await segRepo.updateSegmentSchedule(tx, tenantId, seg.id, seg.revision, patch);
  if (!updated) throw AppError.conflict('服务段版本并发冲突，请重试');
  await segRepo.appendSegmentEvent(tx, tenantId, {
    segmentId: seg.id,
    eventType,
    prevRevision: seg.revision,
    nextRevision: updated.revision,
    sourceKey,
    effectiveAt: now,
  });
}

/** 受理退款时暂停服务段，权益撤销留到渠道成功之后 */
export async function pauseSegments(
  tx: TenantTx,
  tenantId: TenantId,
  segments: readonly SubscriptionSegmentRow[],
  sourceKey: string,
  now: Date,
) {
  for (const seg of segments) {
    if (seg.state === 'REVOKED' || seg.state === 'PAUSED' || seg.state === 'COMPLETED') continue;
    await writeState(tx, tenantId, seg, { state: 'PAUSED', pausedAt: now }, 'PAUSED', sourceKey, now);
  }
}

export interface ResumedSegment {
  readonly orderId: string;
  readonly previousEndAt: Date;
  /** 暂停起点，用于判定哪些积分有效期被暂停波及 */
  readonly pausedAt: Date;
  readonly extraMs: number;
}

/** 渠道失败后解除暂停，并把暂停时长补回服务终点。返回值供订阅终点只延长同一时长 */
export async function resumePausedSegments(
  tx: TenantTx,
  tenantId: TenantId,
  segments: readonly SubscriptionSegmentRow[],
  sourceKey: string,
  now: Date,
): Promise<ResumedSegment[]> {
  const resumed: ResumedSegment[] = [];
  for (const seg of segments) {
    if (seg.state !== 'PAUSED' || !seg.pausedAt) continue;
    const extraMs = Math.max(0, now.getTime() - seg.pausedAt.getTime());
    const state = seg.startAt.getTime() <= now.getTime() ? 'ACTIVE' : 'SCHEDULED';
    await writeState(tx, tenantId, seg, {
      state, pausedAt: null, endAt: new Date(seg.endAt.getTime() + extraMs), activeRefundPlanId: null,
    }, 'RESUMED', sourceKey, now);
    resumed.push({ orderId: seg.orderId, previousEndAt: seg.endAt, pausedAt: seg.pausedAt, extraMs });
  }
  return resumed;
}

/** 立即退款受理时，取消与本单相交的未到期预约 */
export async function cancelIntersectingScheduledPlans(
  tx: TenantTx,
  tenantId: TenantId,
  segments: readonly SubscriptionSegmentRow[],
  sourceKey: string,
  now: Date,
) {
  const planIds = new Set(segments.map((s) => s.activeRefundPlanId).filter((id): id is string => Boolean(id)));
  for (const planId of planIds) {
    const plan = await segRepo.findRefundPlanById(tx, tenantId, planId);
    if (!plan || plan.status !== 'SCHEDULED') continue;
    const updated = await segRepo.updateRefundPlanStatus(tx, tenantId, plan.id, plan.revision, { status: 'CANCELLED' });
    if (!updated) throw AppError.conflict('预约计划并发变更，请重试');
    // 899 B-04：按完整 scopeSegmentIds 清理全部段（含非重叠段）的 activeRefundPlanId，防止悬挂指针
    const scopeSegments = await segRepo.listSegmentsByIds(tx, tenantId, plan.scopeSegmentIds);
    for (const seg of scopeSegments) {
      if (seg.activeRefundPlanId !== plan.id) continue;
      await writeState(tx, tenantId, seg, { activeRefundPlanId: null }, 'REFUND_CANCELLED', `${sourceKey}:${plan.id}`, now);
    }
  }
}
