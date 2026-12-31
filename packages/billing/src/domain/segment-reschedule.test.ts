import { describe, expect, it } from 'vitest';
import {
  evaluateScheduledRefundReplay,
  rescheduleSubscriptionSegments,
  validateSourceBranchCaps,
} from './segment-reschedule.js';

describe('952 服务段跨单重排与预约到期回放纯函数', () => {
  it('TC-04: 移除中间段 B 后 C 紧接 A，跨 1/31 -> 2/28 -> 3/31 自动恢复月末锚点', () => {
    // 北京时间 2026-01-31 00:00:00 = UTC 2026-01-30T16:00:00.000Z
    const jan31 = new Date('2026-01-30T16:00:00.000Z');
    const feb28 = new Date('2026-02-27T16:00:00.000Z');
    const mar31 = new Date('2026-03-30T16:00:00.000Z');
    const apr30 = new Date('2026-04-29T16:00:00.000Z');

    const res = rescheduleSubscriptionSegments(
      [
        { segmentId: 'seg_A', orderId: 'ord_A', anchorAt: jan31, startAt: jan31, endAt: feb28, monthCount: 1, state: 'ACTIVE' },
        { segmentId: 'seg_B', orderId: 'ord_B', anchorAt: jan31, startAt: feb28, endAt: mar31, monthCount: 1, state: 'SCHEDULED' },
        { segmentId: 'seg_C', orderId: 'ord_C', anchorAt: jan31, startAt: mar31, endAt: apr30, monthCount: 1, state: 'SCHEDULED' },
      ],
      new Set(['seg_B']),
    );

    expect(res).toHaveLength(3);
    expect(res[0]).toMatchObject({ segmentId: 'seg_A', startAt: jan31, endAt: feb28, shifted: false, state: 'ACTIVE' });
    expect(res[1]).toMatchObject({ segmentId: 'seg_B', state: 'REVOKED' });
    // C 前移接 A（2/28 -> 3/31），跨短月后锚点自动恢复到 3/31
    expect(res[2]).toMatchObject({ segmentId: 'seg_C', startAt: feb28, endAt: mar31, shifted: true, state: 'SCHEDULED' });
  });

  it('P1-1: 父来源分叉 60+40 合法，60+41 超限转人工', () => {
    expect(
      validateSourceBranchCaps({
        parentSourceId: 'segs_root',
        parentRemainingCapMicros: 100_000_000n,
        childCapsMicros: [60_000_000n, 40_000_000n],
      }),
    ).toEqual({ valid: true, totalChildCapMicros: 100_000_000n, overflowMicros: 0n });

    expect(
      validateSourceBranchCaps({
        parentSourceId: 'segs_root',
        parentRemainingCapMicros: 100_000_000n,
        childCapsMicros: [60_000_000n, 41_000_000n],
      }),
    ).toEqual({ valid: false, totalChildCapMicros: 101_000_000n, overflowMicros: 1_000_000n });
  });

  it('P1-3: 停调度五天后回放，达标按原时点补办且平台承担延迟差额，低于底线/有使用/缺版本分别拦截', () => {
    const cutoff = new Date('2026-06-30T16:00:00.000Z');
    const fiveDaysLater = new Date('2026-07-05T16:00:00.000Z');
    const baseEvents = [
      { segmentId: 'seg_1', eventSeq: 1, eventType: 'CREATED', prevRevision: 0, nextRevision: 1, effectiveAt: new Date('2026-05-31T16:00:00.000Z') },
      { segmentId: 'seg_1', eventSeq: 2, eventType: 'REFUND_SCHEDULED', prevRevision: 1, nextRevision: 2, effectiveAt: new Date('2026-06-15T00:00:00.000Z') },
    ];

    // 1. 达标 1300 且无新增使用，当前剩余降为 1200 -> 平台承担 100
    const ok = evaluateScheduledRefundReplay({
      cutoffAt: cutoff,
      now: fiveDaysLater,
      floorMicros: 1_300_000_000n,
      recomputedAtCutoffMicros: 1_300_000_000n,
      currentRemainingMicros: 1_200_000_000n,
      snapshotEventSeq: 2,
      events: baseEvents,
    });
    expect(ok.decision).toBe('ACCEPTED');
    expect(ok.payableMicros).toBe(1_300_000_000n);
    expect(ok.platformSubsidyMicros).toBe(100_000_000n);

    // 2. 低一分（1299.99） -> REJECTED_BELOW_FLOOR
    const low = evaluateScheduledRefundReplay({
      cutoffAt: cutoff,
      now: fiveDaysLater,
      floorMicros: 1_300_000_000n,
      recomputedAtCutoffMicros: 1_299_990_000n,
      currentRemainingMicros: 1_299_990_000n,
      snapshotEventSeq: 2,
      events: baseEvents,
    });
    expect(low.decision).toBe('REJECTED_BELOW_FLOOR');

    // 3. 截止后先用后冲正 -> MANUAL_REVIEW（冲正不抹除使用事实）
    const usedAfter = evaluateScheduledRefundReplay({
      cutoffAt: cutoff,
      now: fiveDaysLater,
      floorMicros: 1_300_000_000n,
      recomputedAtCutoffMicros: 1_300_000_000n,
      currentRemainingMicros: 1_300_000_000n,
      snapshotEventSeq: 2,
      events: [
        ...baseEvents,
        { segmentId: 'seg_1', eventSeq: 3, eventType: 'USAGE_RECORDED', prevRevision: 2, nextRevision: 2, effectiveAt: new Date('2026-07-02T00:00:00.000Z') },
        { segmentId: 'seg_1', eventSeq: 4, eventType: 'USAGE_REVERSED', prevRevision: 2, nextRevision: 2, effectiveAt: new Date('2026-07-02T01:00:00.000Z') },
      ],
    });
    expect(usedAfter.decision).toBe('MANUAL_REVIEW');

    // 4. 缺段版本断档 -> MANUAL_REVIEW
    const gap = evaluateScheduledRefundReplay({
      cutoffAt: cutoff,
      now: fiveDaysLater,
      floorMicros: 1_300_000_000n,
      recomputedAtCutoffMicros: 1_300_000_000n,
      currentRemainingMicros: 1_300_000_000n,
      snapshotEventSeq: 2,
      events: [
        baseEvents[0]!,
        { segmentId: 'seg_1', eventSeq: 2, eventType: 'REFUND_SCHEDULED', prevRevision: 3, nextRevision: 4, effectiveAt: new Date('2026-06-15T00:00:00.000Z') },
      ],
    });
    expect(gap.decision).toBe('MANUAL_REVIEW');
  });

  it('P1-6 / AC-08: 撤销当前生效段后，后续段前移到退款生效时刻并重排锚点', () => {
    const jan31 = new Date('2026-01-30T16:00:00.000Z');
    const feb28 = new Date('2026-02-27T16:00:00.000Z');
    const mar31 = new Date('2026-03-30T16:00:00.000Z');
    const effectiveAt = new Date('2026-02-10T00:00:00.000Z');
    const res = rescheduleSubscriptionSegments(
      [
        { segmentId: 'A', orderId: 'oA', anchorAt: jan31, startAt: jan31, endAt: feb28, monthCount: 1, state: 'ACTIVE' },
        { segmentId: 'B', orderId: 'oB', anchorAt: jan31, startAt: feb28, endAt: mar31, monthCount: 1, state: 'SCHEDULED' },
      ],
      new Set(['A']),
      effectiveAt,
    );
    expect(res[0]).toMatchObject({ segmentId: 'A', state: 'REVOKED' });
    expect(res[1]!.startAt.toISOString()).toBe(effectiveAt.toISOString());
    expect(res[1]!.endAt.toISOString()).toBe('2026-03-10T00:00:00.000Z');
    expect(res[1]!.shifted).toBe(true);
  });

  it('P1-5 / AC-15: 预约后、截止前发生的 RESCHEDULED/REVOKED 同样转人工，保留服务', () => {
    const cutoffAt = new Date('2026-03-01T00:00:00.000Z');
    const decision = evaluateScheduledRefundReplay({
      cutoffAt,
      now: new Date('2026-03-02T00:00:00.000Z'),
      floorMicros: 0n,
      recomputedAtCutoffMicros: 100_000_000n,
      currentRemainingMicros: 100_000_000n,
      snapshotEventSeq: 1,
      events: [
        { segmentId: 's1', eventSeq: 1, eventType: 'CREATED', prevRevision: 0, nextRevision: 1, effectiveAt: new Date('2026-01-01T00:00:00.000Z') },
        { segmentId: 's1', eventSeq: 2, eventType: 'RESCHEDULED', prevRevision: 1, nextRevision: 2, effectiveAt: new Date('2026-02-15T00:00:00.000Z') },
      ],
    });
    expect(decision.decision).toBe('MANUAL_REVIEW');
  });

  it('899 B-06: 存在历史 COMPLETED 或历史 REVOKED 段时，撤销当前段不得将未来段倒退或拉动无关活跃段', () => {
    const resGap = rescheduleSubscriptionSegments(
      [
        {
          segmentId: 'old_done',
          orderId: 'o1',
          anchorAt: new Date('2025-01-01T00:00:00.000Z'),
          startAt: new Date('2025-01-01T00:00:00.000Z'),
          endAt: new Date('2025-02-01T00:00:00.000Z'),
          monthCount: 1,
          state: 'COMPLETED',
        },
        {
          segmentId: 'cur_active',
          orderId: 'o2',
          anchorAt: new Date('2025-08-01T00:00:00.000Z'),
          startAt: new Date('2025-08-01T00:00:00.000Z'),
          endAt: new Date('2025-09-01T00:00:00.000Z'),
          monthCount: 1,
          state: 'ACTIVE',
        },
        {
          segmentId: 'next_sched',
          orderId: 'o3',
          anchorAt: new Date('2025-08-01T00:00:00.000Z'),
          startAt: new Date('2025-09-01T00:00:00.000Z'),
          endAt: new Date('2025-10-01T00:00:00.000Z'),
          monthCount: 1,
          state: 'SCHEDULED',
        },
      ],
      new Set(['cur_active']),
      new Date('2025-08-15T00:00:00.000Z'),
    );
    expect(resGap[0]).toMatchObject({ segmentId: 'old_done', state: 'COMPLETED', shifted: false });
    expect(resGap[1]).toMatchObject({ segmentId: 'cur_active', state: 'REVOKED' });
    // 未来段前移到 2025-08-15，绝不倒退到 2025-02-01
    expect(resGap[2]!.startAt.toISOString()).toBe('2025-08-15T00:00:00.000Z');
    expect(resGap[2]!.endAt.toISOString()).toBe('2025-09-15T00:00:00.000Z');

    const resHistRevoked = rescheduleSubscriptionSegments(
      [
        {
          segmentId: 'hist_revoked',
          orderId: 'o0',
          anchorAt: new Date('2025-01-01T00:00:00.000Z'),
          startAt: new Date('2025-01-01T00:00:00.000Z'),
          endAt: new Date('2025-02-01T00:00:00.000Z'),
          monthCount: 1,
          state: 'REVOKED',
        },
        {
          segmentId: 'cur_active',
          orderId: 'o2',
          anchorAt: new Date('2025-08-01T00:00:00.000Z'),
          startAt: new Date('2025-08-01T00:00:00.000Z'),
          endAt: new Date('2025-09-01T00:00:00.000Z'),
          monthCount: 1,
          state: 'ACTIVE',
        },
        {
          segmentId: 'next_sched',
          orderId: 'o3',
          anchorAt: new Date('2025-08-01T00:00:00.000Z'),
          startAt: new Date('2025-09-01T00:00:00.000Z'),
          endAt: new Date('2025-10-01T00:00:00.000Z'),
          monthCount: 1,
          state: 'SCHEDULED',
        },
      ],
      new Set(['next_sched']),
      new Date('2025-08-15T00:00:00.000Z'),
    );
    // 仅撤销未来段时，当前活跃段不受历史 REVOKED 段影响
    expect(resHistRevoked[1]).toMatchObject({ segmentId: 'cur_active', shifted: false });
    expect(resHistRevoked[1]!.startAt.toISOString()).toBe('2025-08-01T00:00:00.000Z');
  });
});
