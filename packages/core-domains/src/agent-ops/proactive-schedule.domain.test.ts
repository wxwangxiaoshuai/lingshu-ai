import { describe, expect, it } from 'vitest';
import type { ProactiveRoutineId, StoreId, TenantId, TraceId, UserId } from '@lingshu/shared';
import {
  buildBullmqRoutineJobId,
  computeBriefNaturalPeriodRange,
  computeNextReachWindowStartUtc,
  computeNextScheduledRunAt,
  daysInMonth,
  evaluateReachWindow,
  fromChinaCalendar,
  toChinaCalendar,
} from './proactive-schedule.domain.js';
import {
  isRoutineRevokedByMemberChange,
  validateAndNormalizeRoutineAccess,
} from './proactive-routine.policy.js';
import type { ProactiveRoutineRow } from '@lingshu/db';

const DEFAULT_WIN = { startMinute: 510, endMinute: 1200 }; // 08:30 - 20:00

describe('proactive-schedule.domain（东八区调度与月末顺齐）', () => {
  it('正确计算平年与闰年 2 月天数', () => {
    expect(daysInMonth(2026, 2)).toBe(28);
    expect(daysInMonth(2024, 2)).toBe(29);
    expect(daysInMonth(2026, 4)).toBe(30);
  });

  it('AC-02：配置凌晨 02:00 触发静默时段提示并建议调整至 08:30', () => {
    const res = evaluateReachWindow('02:00', DEFAULT_WIN);
    expect(res.inWindow).toBe(false);
    expect(res.adjustedTimeHm).toBe('08:30');
    expect(res.windowStartHm).toBe('08:30');
    expect(res.windowEndHm).toBe('20:00');
  });

  it('AC-02：每月 31 号在 2 月自动顺齐至 2 月 28 日（平年）与 2 月 29 日（闰年）', () => {
    const afterJan31 = fromChinaCalendar(2026, 1, 31, 10, 0);
    const nextNonLeap = computeNextScheduledRunAt(
      { cadence: 'MONTHLY', dayOfMonth: 31, timeHm: '09:00' },
      afterJan31,
      DEFAULT_WIN,
    );
    const cal1 = toChinaCalendar(nextNonLeap);
    expect(cal1.year).toBe(2026);
    expect(cal1.month).toBe(2);
    expect(cal1.day).toBe(28);
    expect(cal1.hour).toBe(9);

    const afterJan31Leap = fromChinaCalendar(2024, 1, 31, 10, 0);
    const nextLeap = computeNextScheduledRunAt(
      { cadence: 'MONTHLY', dayOfMonth: 31, timeHm: '09:00' },
      afterJan31Leap,
      DEFAULT_WIN,
    );
    const cal2 = toChinaCalendar(nextLeap);
    expect(cal2.year).toBe(2024);
    expect(cal2.month).toBe(2);
    expect(cal2.day).toBe(29);
  });

  it('夜间 23:10 计算下一触达窗口起始时刻为次日 08:30（东八区）', () => {
    const night = fromChinaCalendar(2026, 12, 20, 23, 10);
    const nextStart = computeNextReachWindowStartUtc(night, DEFAULT_WIN);
    const cal = toChinaCalendar(nextStart);
    expect(cal.year).toBe(2026);
    expect(cal.month).toBe(12);
    expect(cal.day).toBe(21);
    expect(cal.hour).toBe(8);
    expect(cal.minute).toBe(30);
  });

  it('自然周报统计区间准确覆盖上自然周周一 00:00 至本周周一 00:00', () => {
    // 2026-12-21 是周一
    const mondayMorning = fromChinaCalendar(2026, 12, 21, 9, 0);
    const range = computeBriefNaturalPeriodRange('WEEKLY', mondayMorning);
    const startCal = toChinaCalendar(range.startUtc);
    const endCal = toChinaCalendar(range.endUtc);
    expect(startCal.day).toBe(14);
    expect(startCal.weekday).toBe(1);
    expect(endCal.day).toBe(21);
    expect(endCal.weekday).toBe(1);
  });

  it('BullMQ jobId 严禁包含冒号', () => {
    const jobId = buildBullmqRoutineJobId('prtn_abc123' as ProactiveRoutineId, '2026-12-21T09:00+08:00');
    expect(jobId.includes(':')).toBe(false);
    expect(jobId).toBe('prtn_exec_prtn_abc123_2026-12-21T09_00_08_00');
  });
});

describe('proactive-routine.policy（角色权限与人事变动失权）', () => {
  const operatorCtx = {
    traceId: 'trc_test' as TraceId,
    tenantId: 'tn_test' as TenantId,
    storeId: 'st_1' as StoreId,
    userId: 'usr_op' as UserId,
    role: 'store_operator' as const,
  };

  it('AC-08：执行专员禁止配置 CREDIT_LOW_ALERT 与 TENANT/STORE 级任务', () => {
    expect(() =>
      validateAndNormalizeRoutineAccess(operatorCtx, {
        routineType: 'CREDIT_LOW_ALERT',
        scope: 'USER',
        recipientPolicy: 'CREATOR_ONLY',
      }),
    ).toThrow(/财务查看权限/);

    expect(() =>
      validateAndNormalizeRoutineAccess(operatorCtx, {
        routineType: 'CUSTOM_ROUTINE',
        scope: 'STORE',
        storeId: 'st_1' as StoreId,
        recipientPolicy: 'CREATOR_ONLY',
      }),
    ).toThrow(/个人视角/);

    const ok = validateAndNormalizeRoutineAccess(operatorCtx, {
      routineType: 'CUSTOM_ROUTINE',
      scope: 'USER',
      recipientPolicy: 'SCOPE_MANAGERS',
    });
    expect(ok.scope).toBe('USER');
    expect(ok.recipientPolicy).toBe('CREATOR_ONLY');
  });

  it('成员降级为专员或停用时准确识别失权任务', () => {
    const mockRow = {
      id: 'prtn_1' as ProactiveRoutineId,
      tenantId: 'tn_1' as TenantId,
      scope: 'STORE',
      storeId: 'st_1' as StoreId,
      ownerUserId: 'usr_1' as UserId,
      recipientPolicy: 'CREATOR_ONLY',
      kind: 'THRESHOLD',
      routineType: 'CREDIT_LOW_ALERT',
      name: '积分预警',
      scheduleConfigJson: null,
      thresholdConfigJson: null,
      instructionText: null,
      status: 'ACTIVE',
      statusReason: null,
      consecutiveCreditSkips: 0,
      consecutiveErrors: 0,
      nextRunAt: null,
      lastRunAt: null,
      lastRunStatus: null,
      lastTriggeredAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    } satisfies ProactiveRoutineRow;

    expect(
      isRoutineRevokedByMemberChange(mockRow, {
        changeKind: 'ROLE_CHANGED',
        newRole: 'store_operator',
      }),
    ).toBe(true);
    expect(
      isRoutineRevokedByMemberChange(mockRow, {
        changeKind: 'STORE_CHANGED',
        newStoreId: 'st_2' as StoreId,
      }),
    ).toBe(true);
  });
});
