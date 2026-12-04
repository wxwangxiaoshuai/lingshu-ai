/**
 * 日历纯函数工具（零外部日期库依赖，使用本地 YYYY-MM-DD 避免跨时区漂移）
 */

export interface CalendarCell {
  readonly iso: string;
  readonly day: number;
  readonly inCurrentMonth: boolean;
}

export interface DateRangeValue {
  readonly from: string | null;
  readonly to: string | null;
}

export interface DateRangePreset {
  readonly label: string;
  readonly getValue: () => DateRangeValue;
}

const MONTH_FORMATTER = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long' });
export const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'] as const;

/** 将本地 Date 格式化为 YYYY-MM-DD */
export function formatLocalIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** 解析 YYYY-MM-DD 为本地 Date（非法格式返回 null） */
export function parseLocalIsoDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return null;
  const dt = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return formatLocalIsoDate(dt) === iso ? dt : null;
}

/** 格式化年月标题（例如 "2026年12月"） */
export function formatMonthHeading(year: number, monthIndex: number): string {
  return MONTH_FORMATTER.format(new Date(year, monthIndex, 1));
}

/** 生成指定月份的 42 格（6 周）周一到周日网格 */
export function buildMonthGrid(year: number, monthIndex: number): CalendarCell[] {
  const firstDay = new Date(year, monthIndex, 1);
  // 将 JS 周日(0)..周六(6) 映射为 周一(0)..周日(6)
  const leadingOffset = (firstDay.getDay() + 6) % 7;
  const gridStart = new Date(year, monthIndex, 1 - leadingOffset);
  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i++) {
    const dt = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
    cells.push({
      iso: formatLocalIsoDate(dt),
      day: dt.getDate(),
      inCurrentMonth: dt.getMonth() === monthIndex && dt.getFullYear() === year,
    });
  }
  return cells;
}

/** 判断某日是否超出 [minDate, maxDate] 闭区间 */
export function isDateOutOfBounds(iso: string, minDate?: string, maxDate?: string): boolean {
  if (minDate && iso < minDate) return true;
  if (maxDate && iso > maxDate) return true;
  return false;
}

/** 默认内置快捷日期区间（近 7 天 / 近 30 天 / 本月） */
export function createDefaultDateRangePresets(): readonly DateRangePreset[] {
  const makeDaysAgo = (days: number): DateRangeValue => {
    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (days - 1));
    return { from: formatLocalIsoDate(start), to: formatLocalIsoDate(today) };
  };
  return [
    { label: '近 7 天', getValue: () => makeDaysAgo(7) },
    { label: '近 30 天', getValue: () => makeDaysAgo(30) },
    {
      label: '本月',
      getValue: () => {
        const today = new Date();
        const first = new Date(today.getFullYear(), today.getMonth(), 1);
        return { from: formatLocalIsoDate(first), to: formatLocalIsoDate(today) };
      },
    },
  ];
}
