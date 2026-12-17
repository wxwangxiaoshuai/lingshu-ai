import {
  PROACTIVE_ROUTINE_LIMITS,
  type ProactiveRoutineId,
  type RoutineCadence,
} from '@lingshu/shared';

const CN_OFFSET_MS = 8 * 60 * 60 * 1000;

export interface ReachWindowMinutes {
  readonly startMinute: number;
  readonly endMinute: number;
}

export interface ReachWindowCheckResult {
  readonly inWindow: boolean;
  readonly originTimeHm: string;
  readonly adjustedTimeHm: string;
  readonly windowStartHm: string;
  readonly windowEndHm: string;
}

export const DEFAULT_REACH_WINDOW: ReachWindowMinutes = {
  startMinute: PROACTIVE_ROUTINE_LIMITS.DEFAULT_REACH_START_MINUTE,
  endMinute: PROACTIVE_ROUTINE_LIMITS.DEFAULT_REACH_END_MINUTE,
};

/** 格式化东八区分钟数为 HH:mm */
export function formatMinuteHm(min: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.floor(min)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** 将 UTC Date 转为东八区日历分量（消除容器宿主机 TZ 差异） */
export function toChinaCalendar(utcDate: Date): {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly weekday: number; // 1=周一 .. 7=周日
  readonly hour: number;
  readonly minute: number;
} {
  const shifted = new Date(utcDate.getTime() + CN_OFFSET_MS);
  const rawDay = shifted.getUTCDay();
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    weekday: rawDay === 0 ? 7 : rawDay,
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
  };
}

/** 东八区日历分量转回 UTC Date */
export function fromChinaCalendar(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): Date {
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0) - CN_OFFSET_MS;
  return new Date(utcMs);
}

/** 计算某公历年月天数（正确处理闰年 2 月） */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** 校验东八区时刻是否在租户触达时段内；越界时建议调整至窗口起始时刻 */
export function evaluateReachWindow(
  timeHm: string,
  window: ReachWindowMinutes,
): ReachWindowCheckResult {
  const [h, m] = timeHm.split(':').map(Number);
  const totalMinutes = (h ?? 0) * 60 + (m ?? 0);
  const inWindow = totalMinutes >= window.startMinute && totalMinutes <= window.endMinute;
  return {
    inWindow,
    originTimeHm: timeHm,
    adjustedTimeHm: inWindow ? timeHm : formatMinuteHm(window.startMinute),
    windowStartHm: formatMinuteHm(window.startMinute),
    windowEndHm: formatMinuteHm(window.endMinute),
  };
}

/** 判断给定 UTC 时刻是否处于东八区触达窗口内 */
export function isNowInReachWindow(nowUtc: Date, window: ReachWindowMinutes): boolean {
  const cal = toChinaCalendar(nowUtc);
  const curMin = cal.hour * 60 + cal.minute;
  return curMin >= window.startMinute && curMin <= window.endMinute;
}

/**
 * 计算下一次东八区计划执行 UTC 时间：
 * - MONTHLY 设 29/30/31 号在小月自动顺齐至当月最后一天
 * - 若计算结果落入静默期，顺延至窗口起始时刻
 */
export function computeNextScheduledRunAt(
  schedule: {
    readonly cadence: RoutineCadence;
    readonly dayOfWeek?: number;
    readonly dayOfMonth?: number;
    readonly timeHm: string;
  },
  afterUtc: Date,
  reachWindow: ReachWindowMinutes,
): Date {
  const [h, m] = schedule.timeHm.split(':').map(Number);
  const targetMinute = (h ?? 9) * 60 + (m ?? 0);
  const effectiveMinute =
    targetMinute >= reachWindow.startMinute && targetMinute <= reachWindow.endMinute
      ? targetMinute
      : reachWindow.startMinute;
  const effH = Math.floor(effectiveMinute / 60);
  const effM = effectiveMinute % 60;

  const cal = toChinaCalendar(afterUtc);

  if (schedule.cadence === 'DAILY') {
    let candidate = fromChinaCalendar(cal.year, cal.month, cal.day, effH, effM);
    if (candidate.getTime() <= afterUtc.getTime()) {
      candidate = fromChinaCalendar(cal.year, cal.month, cal.day + 1, effH, effM);
    }
    return candidate;
  }

  if (schedule.cadence === 'WEEKLY') {
    const targetDow = schedule.dayOfWeek ?? 1;
    const deltaDays = (targetDow - cal.weekday + 7) % 7;
    let candidate = fromChinaCalendar(cal.year, cal.month, cal.day + deltaDays, effH, effM);
    if (candidate.getTime() <= afterUtc.getTime()) {
      candidate = fromChinaCalendar(cal.year, cal.month, cal.day + deltaDays + 7, effH, effM);
    }
    return candidate;
  }

  const desiredDay = schedule.dayOfMonth ?? 1;
  let year = cal.year;
  let month = cal.month;
  let clampedDay = Math.min(desiredDay, daysInMonth(year, month));
  let candidate = fromChinaCalendar(year, month, clampedDay, effH, effM);
  if (candidate.getTime() <= afterUtc.getTime()) {
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
    clampedDay = Math.min(desiredDay, daysInMonth(year, month));
    candidate = fromChinaCalendar(year, month, clampedDay, effH, effM);
  }
  return candidate;
}

/** 计算下一个东八区触达窗口开启 UTC 时间（用于夜间静默异常暂存的 flush_after_at） */
export function computeNextReachWindowStartUtc(
  nowUtc: Date,
  reachWindow: ReachWindowMinutes,
): Date {
  const cal = toChinaCalendar(nowUtc);
  const startH = Math.floor(reachWindow.startMinute / 60);
  const startM = reachWindow.startMinute % 60;
  const todayStart = fromChinaCalendar(cal.year, cal.month, cal.day, startH, startM);
  if (nowUtc.getTime() < todayStart.getTime()) {
    return todayStart;
  }
  return fromChinaCalendar(cal.year, cal.month, cal.day + 1, startH, startM);
}

/** 计算经营简报的自然周期统计区间（东八区口径，返回 UTC [start, end) 与中文区间标签） */
export function computeBriefNaturalPeriodRange(
  briefPeriod: RoutineCadence,
  nowUtc: Date,
): { readonly startUtc: Date; readonly endUtc: Date; readonly periodLabel: string } {
  const cal = toChinaCalendar(nowUtc);
  if (briefPeriod === 'DAILY') {
    const startUtc = fromChinaCalendar(cal.year, cal.month, cal.day - 1, 0, 0);
    const endUtc = fromChinaCalendar(cal.year, cal.month, cal.day, 0, 0);
    const prev = toChinaCalendar(startUtc);
    const periodLabel = `昨日（${prev.month}月${prev.day}日）`;
    return { startUtc, endUtc, periodLabel };
  }
  if (briefPeriod === 'WEEKLY') {
    // 上自然周周一 00:00 至本周周一 00:00
    const daysSinceMonday = cal.weekday - 1;
    const thisMonday = fromChinaCalendar(cal.year, cal.month, cal.day - daysSinceMonday, 0, 0);
    const lastMonday = fromChinaCalendar(cal.year, cal.month, cal.day - daysSinceMonday - 7, 0, 0);
    const lastSunday = new Date(thisMonday.getTime() - 1000);
    const s = toChinaCalendar(lastMonday);
    const e = toChinaCalendar(lastSunday);
    return {
      startUtc: lastMonday,
      endUtc: thisMonday,
      periodLabel: `上周（${s.month}/${s.day}–${e.month}/${e.day}）`,
    };
  }
  // MONTHLY：上自然月 1 号 00:00 至本月 1 号 00:00
  let prevYear = cal.year;
  let prevMonth = cal.month - 1;
  if (prevMonth < 1) {
    prevMonth = 12;
    prevYear -= 1;
  }
  const startUtc = fromChinaCalendar(prevYear, prevMonth, 1, 0, 0);
  const endUtc = fromChinaCalendar(cal.year, cal.month, 1, 0, 0);
  return {
    startUtc,
    endUtc,
    periodLabel: `上月（${prevYear}年${prevMonth}月）`,
  };
}

/** 构造东八区调度幂等窗口键（如 2026-12-21T09_00_0800） */
export function buildScheduledWindowKey(scheduledAtUtc: Date): string {
  const cal = toChinaCalendar(scheduledAtUtc);
  const yyyy = cal.year;
  const mm = String(cal.month).padStart(2, '0');
  const dd = String(cal.day).padStart(2, '0');
  const hh = String(cal.hour).padStart(2, '0');
  const mi = String(cal.minute).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}_${mi}_0800`;
}

/** BullMQ jobId 严禁包含冒号，统一归一化窗口键 */
export function buildBullmqRoutineJobId(
  routineId: ProactiveRoutineId,
  windowKey: string,
): string {
  const safeWindow = windowKey.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `prtn_exec_${routineId}_${safeWindow}`;
}
