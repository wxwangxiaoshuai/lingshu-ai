import { serviceMonthBoundary } from './refund-value.js';

export interface SegmentTimelineItem {
  readonly segmentId: string;
  readonly orderId: string;
  readonly anchorAt: Date;
  readonly startAt: Date;
  readonly endAt: Date;
  readonly monthCount: number;
  readonly state: 'ACTIVE' | 'SCHEDULED' | 'PAUSED' | 'REVOKED' | 'COMPLETED';
}

export interface RescheduledSegmentItem {
  readonly segmentId: string;
  readonly orderId: string;
  readonly startAt: Date;
  readonly endAt: Date;
  readonly shifted: boolean;
  readonly state: SegmentTimelineItem['state'];
}

/**
 * 952 AC-07 / AC-08：跨多笔订单服务段重排纯函数
 * - 剔除待撤销的中间段或当前段后，后续有效段紧接前序有效段终点连续前移；
 * - 统一基于链起点锚点（北京时间）按累计服务月数推算，确保跨短月（1/31 -> 2/28 -> 3/31）自动恢复月末锚点。
 */
export function rescheduleSubscriptionSegments(
  segments: readonly SegmentTimelineItem[],
  revokedSegmentIds: ReadonlySet<string>,
  effectiveAt?: Date,
): readonly RescheduledSegmentItem[] {
  const ordered = [...segments].sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  const results: RescheduledSegmentItem[] = [];

  let chainAnchor: Date | null = null;
  let cumulativeMonths = 0;
  let hasRevokedBefore = false;
  let lastEffectiveEnd: Date | null = null;

  for (const seg of ordered) {
    // 899 B-06：仅本批被撤销的段才触发后续同链段前移；历史 COMPLETED / 历史 REVOKED 段原样保留，严禁污染当前活跃链
    if (revokedSegmentIds.has(seg.segmentId)) {
      hasRevokedBefore = true;
      results.push({
        segmentId: seg.segmentId,
        orderId: seg.orderId,
        startAt: seg.startAt,
        endAt: seg.endAt,
        shifted: false,
        state: 'REVOKED',
      });
      continue;
    }

    if (seg.state === 'REVOKED' || seg.state === 'COMPLETED') {
      results.push({
        segmentId: seg.segmentId,
        orderId: seg.orderId,
        startAt: seg.startAt,
        endAt: seg.endAt,
        shifted: false,
        state: seg.state,
      });
      continue;
    }

    // 跨断档链条重置：若前序活跃段与当前段不连续且尚未发生本批撤销，重新建立链起点锚点
    if (!hasRevokedBefore && lastEffectiveEnd && seg.startAt.getTime() > lastEffectiveEnd.getTime()) {
      chainAnchor = seg.anchorAt;
      cumulativeMonths = 0;
      lastEffectiveEnd = null;
    }

    if (!chainAnchor) {
      chainAnchor = seg.anchorAt;
    }

    if (!hasRevokedBefore) {
      cumulativeMonths += seg.monthCount;
      lastEffectiveEnd = seg.endAt;
      results.push({
        segmentId: seg.segmentId,
        orderId: seg.orderId,
        startAt: seg.startAt,
        endAt: seg.endAt,
        shifted: false,
        state: seg.state,
      });
      continue;
    }

    // 发生前段撤销：若前面已无任何保留段且提供了退款生效时刻 effectiveAt，则将后续段前移至 effectiveAt 立即衔接
    const pulledStart = !lastEffectiveEnd && effectiveAt ? effectiveAt : seg.startAt;
    const startAt = lastEffectiveEnd
      ? serviceMonthBoundary(chainAnchor, cumulativeMonths)
      : pulledStart;
    const baseAnchor: Date = lastEffectiveEnd ? chainAnchor : effectiveAt ? pulledStart : seg.anchorAt;
    const startIndex = lastEffectiveEnd ? cumulativeMonths : 0;
    const endAt = serviceMonthBoundary(baseAnchor, startIndex + seg.monthCount);

    cumulativeMonths = startIndex + seg.monthCount;
    chainAnchor = baseAnchor;
    lastEffectiveEnd = endAt;

    const shifted =
      startAt.getTime() !== seg.startAt.getTime() || endAt.getTime() !== seg.endAt.getTime();
    results.push({
      segmentId: seg.segmentId,
      orderId: seg.orderId,
      startAt,
      endAt,
      shifted,
      state: seg.state,
    });
  }

  return results;
}

export interface SourceBranchCheckInput {
  readonly parentSourceId: string;
  readonly parentRemainingCapMicros: bigint;
  readonly childCapsMicros: readonly bigint[];
}

export interface SourceBranchCheckResult {
  readonly valid: boolean;
  readonly totalChildCapMicros: bigint;
  readonly overflowMicros: bigint;
}

/** 952 P1-1：校验父来源分叉时子现金上限之和不得超过父剩余上限，超限转人工核算 */
export function validateSourceBranchCaps(input: SourceBranchCheckInput): SourceBranchCheckResult {
  let total = 0n;
  for (const cap of input.childCapsMicros) {
    if (cap < 0n) throw new RangeError('子来源现金上限不能为负');
    total += cap;
  }
  const overflow = total > input.parentRemainingCapMicros ? total - input.parentRemainingCapMicros : 0n;
  return {
    valid: overflow === 0n,
    totalChildCapMicros: total,
    overflowMicros: overflow,
  };
}

export interface ReplaySegmentEventFact {
  readonly segmentId: string;
  readonly eventSeq: number;
  readonly eventType: string;
  readonly prevRevision: number;
  readonly nextRevision: number;
  readonly effectiveAt: Date;
}

export interface ScheduledRefundReplayInput {
  readonly cutoffAt: Date;
  readonly now: Date;
  readonly floorMicros: bigint;
  readonly recomputedAtCutoffMicros: bigint;
  readonly currentRemainingMicros: bigint;
  readonly snapshotEventSeq: number;
  readonly events: readonly ReplaySegmentEventFact[];
}

export interface ScheduledRefundReplayDecision {
  readonly decision: 'ACCEPTED' | 'REJECTED_BELOW_FLOOR' | 'MANUAL_REVIEW';
  readonly payableMicros: bigint;
  readonly platformSubsidyMicros: bigint;
  readonly reason: string;
}

/**
 * 952 §3.3 / P1-3：预约退款到期离线回放判定纯函数
 * - 即使到期任务停摆数日，也能依据不可变事件序列精确判定：
 *   1) 版本断档 / 截止后新增使用（含先用后冲正） / 范围变更 -> MANUAL_REVIEW（保留应发与服务）
 *   2) 原截止时点重算金额低于底线或为零 -> REJECTED_BELOW_FLOOR（不退不停服）
 *   3) 达标且无冲突 -> ACCEPTED，按原时点金额受理，调度延迟导致的差额由平台承担
 */
export function evaluateScheduledRefundReplay(
  input: ScheduledRefundReplayInput,
): ScheduledRefundReplayDecision {
  if (input.now.getTime() < input.cutoffAt.getTime()) {
    throw new RangeError('预约退款尚未到达截止时刻，禁止提前回放');
  }

  // 1. 按段校验事件版本号连续性，防止缺段版本导致误判
  const bySegment = new Map<string, ReplaySegmentEventFact[]>();
  for (const ev of input.events) {
    const list = bySegment.get(ev.segmentId) ?? [];
    list.push(ev);
    bySegment.set(ev.segmentId, list);
  }
  for (const [segId, list] of bySegment) {
    const sorted = [...list].sort((a, b) => a.eventSeq - b.eventSeq);
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1]!;
      const curr = sorted[i]!;
      if (curr.prevRevision !== prev.nextRevision) {
        return {
          decision: 'MANUAL_REVIEW',
          payableMicros: 0n,
          platformSubsidyMicros: 0n,
          reason: `服务段 ${segId} 存在事件版本断档（${prev.nextRevision} -> ${curr.prevRevision}），转人工核查`,
        };
      }
    }
  }

  // 2. 排查预约快照之后发生的范围变更（含预约后至截止前的 RESCHEDULED/REVOKED），以及截止之后的新增消费/冲正
  const afterSnapshotEvents = input.events.filter((ev) => ev.eventSeq > input.snapshotEventSeq);
  for (const ev of afterSnapshotEvents) {
    if (ev.eventType === 'RESCHEDULED' || ev.eventType === 'REVOKED') {
      return {
        decision: 'MANUAL_REVIEW',
        payableMicros: 0n,
        platformSubsidyMicros: 0n,
        reason: `预约快照后发生权益范围变更 ${ev.eventType}（seq=${ev.eventSeq}），转人工核查并保留服务`,
      };
    }
    if (
      ev.effectiveAt.getTime() > input.cutoffAt.getTime() &&
      (ev.eventType === 'USAGE_RECORDED' || ev.eventType === 'USAGE_REVERSED')
    ) {
      return {
        decision: 'MANUAL_REVIEW',
        payableMicros: 0n,
        platformSubsidyMicros: 0n,
        reason: `预约截止后发生 ${ev.eventType}（seq=${ev.eventSeq}），转人工核查并保留服务`,
      };
    }
  }

  // 3. 比较原截止时点重算金额与预约底线
  if (input.recomputedAtCutoffMicros <= 0n || input.recomputedAtCutoffMicros < input.floorMicros) {
    return {
      decision: 'REJECTED_BELOW_FLOOR',
      payableMicros: 0n,
      platformSubsidyMicros: 0n,
      reason: '到期复算金额低于预约底线或为零，保持服务与应发并通知双方',
    };
  }

  // 4. 原时点达标且截止后无冲突，按原时点补办；若延迟导致当前剩余低于原时点额，差额由平台承担
  const subsidy =
    input.recomputedAtCutoffMicros > input.currentRemainingMicros
      ? input.recomputedAtCutoffMicros - input.currentRemainingMicros
      : 0n;

  return {
    decision: 'ACCEPTED',
    payableMicros: input.recomputedAtCutoffMicros,
    platformSubsidyMicros: subsidy,
    reason: subsidy > 0n ? '到期回放达标，按原时点补办，延迟差额由平台承担' : '到期回放达标，按原时点金额受理',
  };
}
