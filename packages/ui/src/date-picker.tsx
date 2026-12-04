import * as PopoverPrimitive from '@radix-ui/react-popover';
import { Calendar, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { CalendarMonthPanel } from './calendar-panel.js';
import { controlShellVariants, type ControlSize } from './control-styles.js';
import {
  createDefaultDateRangePresets,
  parseLocalIsoDate,
  type DateRangePreset,
  type DateRangeValue,
} from './utils/calendar.js';
import { cn } from './utils/cn.js';

export type { DateRangePreset, DateRangeValue };

export interface DatePickerProps {
  readonly value: string | null;
  readonly onChange: (value: string | null) => void;
  readonly placeholder?: string;
  readonly minDate?: string;
  readonly maxDate?: string;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly size?: ControlSize;
  readonly clearable?: boolean;
  readonly ariaLabel?: string;
  readonly className?: string;
}

export interface DateRangeProps {
  readonly value: DateRangeValue;
  readonly onChange: (value: DateRangeValue) => void;
  readonly placeholder?: string;
  readonly minDate?: string;
  readonly maxDate?: string;
  readonly presets?: readonly DateRangePreset[];
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly size?: ControlSize;
  readonly ariaLabel?: string;
  readonly className?: string;
}

/** L2 单日选择器（外壳与 TextInput 统一，弹出面板复用 Radix Popover） */
export function DatePicker({
  value,
  onChange,
  placeholder = '选择日期',
  minDate,
  maxDate,
  disabled = false,
  invalid = false,
  size = 'md',
  clearable = true,
  ariaLabel = '选择日期',
  className,
}: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const initialDate = parseLocalIsoDate(value) ?? new Date();
  const [viewYear, setViewYear] = useState(initialDate.getFullYear());
  const [viewMonth, setViewMonth] = useState(initialDate.getMonth());

  function stepMonth(delta: number) {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  }

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={(next) => !disabled && setOpen(next)}>
      <div
        className={cn(
          controlShellVariants({ size, invalid, disabled }),
          'inline-flex items-center justify-between gap-2 px-2.5',
          className,
        )}
      >
        <PopoverPrimitive.Trigger asChild>
          <button
            type="button"
            disabled={disabled}
            aria-label={ariaLabel}
            className="flex min-w-0 flex-1 items-center gap-2 text-left text-body focus:outline-none disabled:cursor-not-allowed"
          >
            <Calendar className="size-4 shrink-0 text-content-subtle" aria-hidden="true" />
            <span className={cn('truncate tabular-nums', value ? 'text-content' : 'text-content-subtle')}>
              {value ?? placeholder}
            </span>
          </button>
        </PopoverPrimitive.Trigger>
        {clearable && value && !disabled ? (
          <button
            type="button"
            aria-label="清空日期"
            onClick={(e) => {
              e.stopPropagation();
              onChange(null);
            }}
            className="inline-flex size-5 shrink-0 items-center justify-center rounded-xs text-content-subtle hover:bg-surface-hover hover:text-content focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/20"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={6}
          className="z-50 rounded-lg border border-hairline bg-surface p-3 text-body text-content shadow-overlay"
        >
          <CalendarMonthPanel
            viewYear={viewYear}
            viewMonth={viewMonth}
            onPrevMonth={() => stepMonth(-1)}
            onNextMonth={() => stepMonth(1)}
            minDate={minDate}
            maxDate={maxDate}
            selectedStart={value}
            selectedEnd={value}
            onSelectIso={(iso) => {
              onChange(iso);
              setOpen(false);
            }}
          />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

/** L2 日期区间选择器（内置近 7 天 / 近 30 天 / 本月快捷预设、悬停预览高亮与一键清空） */
export function DateRange({
  value,
  onChange,
  placeholder = '选择日期范围',
  minDate,
  maxDate,
  presets,
  disabled = false,
  invalid = false,
  size = 'md',
  ariaLabel = '选择日期范围',
  className,
}: DateRangeProps) {
  const [open, setOpen] = useState(false);
  const [draftFrom, setDraftFrom] = useState<string | null>(null);
  const [hoverIso, setHoverIso] = useState<string | null>(null);
  const initialDate = parseLocalIsoDate(value.from) ?? new Date();
  const [viewYear, setViewYear] = useState(initialDate.getFullYear());
  const [viewMonth, setViewMonth] = useState(initialDate.getMonth());
  const activePresets = useMemo(() => presets ?? createDefaultDateRangePresets(), [presets]);

  function stepMonth(delta: number) {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  }

  function handleSelectIso(iso: string) {
    if (!draftFrom) {
      setDraftFrom(iso);
      return;
    }
    const ordered = draftFrom <= iso ? { from: draftFrom, to: iso } : { from: iso, to: draftFrom };
    onChange(ordered);
    setDraftFrom(null);
    setHoverIso(null);
    setOpen(false);
  }

  const hasValue = Boolean(value.from || value.to);
  const displayText =
    value.from && value.to
      ? `${value.from} 至 ${value.to}`
      : value.from
        ? `${value.from} 起`
        : value.to
          ? `至 ${value.to}`
          : placeholder;

  return (
    <PopoverPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (disabled) return;
        setOpen(next);
        if (!next) {
          setDraftFrom(null);
          setHoverIso(null);
        }
      }}
    >
      <div
        className={cn(
          controlShellVariants({ size, invalid, disabled }),
          'inline-flex items-center justify-between gap-2 px-2.5',
          className,
        )}
      >
        <PopoverPrimitive.Trigger asChild>
          <button
            type="button"
            disabled={disabled}
            aria-label={ariaLabel}
            className="flex min-w-0 flex-1 items-center gap-2 text-left text-body focus:outline-none disabled:cursor-not-allowed"
          >
            <Calendar className="size-4 shrink-0 text-content-subtle" aria-hidden="true" />
            <span className={cn('truncate tabular-nums', hasValue ? 'text-content' : 'text-content-subtle')}>
              {displayText}
            </span>
          </button>
        </PopoverPrimitive.Trigger>
        {hasValue && !disabled ? (
          <button
            type="button"
            aria-label="清空日期"
            onClick={(e) => {
              e.stopPropagation();
              onChange({ from: null, to: null });
              setDraftFrom(null);
            }}
            className="inline-flex size-5 shrink-0 items-center justify-center rounded-xs text-content-subtle hover:bg-surface-hover hover:text-content focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/20"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={6}
          className="z-50 flex flex-col gap-3 rounded-lg border border-hairline bg-surface p-3 text-body text-content shadow-overlay sm:flex-row"
        >
          {activePresets.length > 0 ? (
            <div className="flex flex-row gap-1 border-b border-hairline pb-2 sm:w-24 sm:flex-col sm:border-b-0 sm:border-r sm:pb-0 sm:pr-2">
              {activePresets.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    onChange(preset.getValue());
                    setDraftFrom(null);
                    setOpen(false);
                  }}
                  className="rounded-sm px-2 py-1.5 text-left text-label text-content-muted transition-colors duration-fast hover:bg-surface-hover hover:text-content focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/20"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          ) : null}
          <div className="flex flex-col gap-2">
            <CalendarMonthPanel
              viewYear={viewYear}
              viewMonth={viewMonth}
              onPrevMonth={() => stepMonth(-1)}
              onNextMonth={() => stepMonth(1)}
              minDate={minDate}
              maxDate={maxDate}
              selectedStart={draftFrom ?? value.from}
              selectedEnd={draftFrom ? null : value.to}
              hoverIso={draftFrom ? hoverIso : null}
              onHoverIso={setHoverIso}
              onSelectIso={handleSelectIso}
            />
            <p className="text-caption text-content-subtle">
              {draftFrom ? `已选开始日期 ${draftFrom}，请选择结束日期` : '点击选择开始与结束日期'}
            </p>
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
