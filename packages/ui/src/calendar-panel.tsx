import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useMemo } from 'react';
import {
  buildMonthGrid,
  formatLocalIsoDate,
  formatMonthHeading,
  isDateOutOfBounds,
  WEEKDAY_LABELS,
} from './utils/calendar.js';
import { cn } from './utils/cn.js';

export interface CalendarMonthPanelProps {
  readonly viewYear: number;
  readonly viewMonth: number;
  readonly onPrevMonth: () => void;
  readonly onNextMonth: () => void;
  readonly minDate?: string;
  readonly maxDate?: string;
  readonly selectedStart: string | null;
  readonly selectedEnd: string | null;
  readonly hoverIso?: string | null;
  readonly onHoverIso?: (iso: string | null) => void;
  readonly onSelectIso: (iso: string) => void;
}

/** 日期选择器内部月历面板（零外部日期库，全语义 Token + 等宽数字） */
export function CalendarMonthPanel({
  viewYear,
  viewMonth,
  onPrevMonth,
  onNextMonth,
  minDate,
  maxDate,
  selectedStart,
  selectedEnd,
  hoverIso,
  onHoverIso,
  onSelectIso,
}: CalendarMonthPanelProps) {
  const cells = useMemo(() => buildMonthGrid(viewYear, viewMonth), [viewYear, viewMonth]);
  const todayIso = formatLocalIsoDate(new Date());

  const rangeEnd = selectedEnd ?? hoverIso ?? null;
  const rangeLow =
    selectedStart && rangeEnd
      ? selectedStart <= rangeEnd
        ? selectedStart
        : rangeEnd
      : null;
  const rangeHigh =
    selectedStart && rangeEnd
      ? selectedStart <= rangeEnd
        ? rangeEnd
        : selectedStart
      : null;

  return (
    <div className="w-64 select-none">
      <div className="mb-2 flex items-center justify-between px-1">
        <button
          type="button"
          aria-label="上一月"
          onClick={onPrevMonth}
          className="inline-flex size-7 items-center justify-center rounded-sm text-content-muted transition-colors duration-fast hover:bg-surface-hover hover:text-content focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/20"
        >
          <ChevronLeft className="size-4" aria-hidden="true" />
        </button>
        <span className="text-body font-medium text-content tabular-nums">
          {formatMonthHeading(viewYear, viewMonth)}
        </span>
        <button
          type="button"
          aria-label="下一月"
          onClick={onNextMonth}
          className="inline-flex size-7 items-center justify-center rounded-sm text-content-muted transition-colors duration-fast hover:bg-surface-hover hover:text-content focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/20"
        >
          <ChevronRight className="size-4" aria-hidden="true" />
        </button>
      </div>
      <div className="mb-1 grid grid-cols-7 text-center text-caption text-content-subtle">
        {WEEKDAY_LABELS.map((wd) => (
          <span key={wd} className="py-1">
            {wd}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-y-0.5" role="grid" aria-label={formatMonthHeading(viewYear, viewMonth)}>
        {cells.map((cell) => {
          const disabled = isDateOutOfBounds(cell.iso, minDate, maxDate);
          const isEndpoint = cell.iso === selectedStart || cell.iso === selectedEnd;
          const isInRange =
            rangeLow !== null && rangeHigh !== null && cell.iso > rangeLow && cell.iso < rangeHigh;
          const isToday = cell.iso === todayIso;
          return (
            <button
              key={cell.iso}
              type="button"
              disabled={disabled}
              aria-label={cell.iso}
              aria-pressed={isEndpoint}
              onClick={() => onSelectIso(cell.iso)}
              onMouseEnter={() => onHoverIso?.(cell.iso)}
              onMouseLeave={() => onHoverIso?.(null)}
              className={cn(
                'flex h-8 w-full items-center justify-center rounded-sm text-label tabular-nums transition-colors duration-fast motion-reduce:transition-none',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/20',
                !cell.inCurrentMonth && 'text-content-disabled',
                cell.inCurrentMonth && !isEndpoint && 'text-content hover:bg-surface-hover',
                isInRange && 'rounded-none bg-surface-selected text-brand',
                isEndpoint && 'bg-brand font-medium text-on-action hover:bg-brand-hover',
                isToday && !isEndpoint && 'font-semibold text-brand',
                disabled && 'cursor-not-allowed text-content-disabled opacity-50 hover:bg-transparent',
              )}
            >
              {cell.day}
            </button>
          );
        })}
      </div>
    </div>
  );
}
