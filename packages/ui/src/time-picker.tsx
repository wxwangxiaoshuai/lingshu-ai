import { X } from 'lucide-react';
import { Button } from './button.js';
import { SelectInput } from './select.js';
import type { ControlSize } from './control-styles.js';

export interface TimePickerProps {
  /** 东八区时刻，格式 HH:mm；空表示未选择 */
  readonly value: string | null;
  readonly onChange: (value: string | null) => void;
  /** 最早可选分钟，含本分钟。默认 0（00:00） */
  readonly minMinute?: number;
  /** 最晚边界，不含本分钟。默认 1440（24:00） */
  readonly maxMinute?: number;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly clearable?: boolean;
  readonly size?: ControlSize;
  readonly ariaLabel?: string;
  readonly className?: string;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function parseTime(value: string | null): { hour: string; minute: string } | null {
  if (!value) return null;
  const matched = /^(\d{2}):(\d{2})$/.exec(value);
  if (!matched) return null;
  const hour = Number(matched[1]);
  const minute = Number(matched[2]);
  if (hour > 23 || minute > 59) return null;
  return { hour: pad2(hour), minute: pad2(minute) };
}

function minuteBounds(hour: number, minMinute: number, lastMinute: number): { start: number; end: number } {
  const minHour = Math.floor(minMinute / 60);
  const maxHour = Math.floor(lastMinute / 60);
  return {
    start: hour === minHour ? minMinute % 60 : 0,
    end: hour === maxHour ? lastMinute % 60 : 59,
  };
}

/** 时分选择器。范围用分钟表达，结束边界不含在内，避免选出触达窗口之外的时刻。 */
export function TimePicker({
  value,
  onChange,
  minMinute = 0,
  maxMinute = 24 * 60,
  disabled = false,
  invalid = false,
  clearable = true,
  size = 'md',
  ariaLabel = '选择时间',
  className,
}: TimePickerProps) {
  const lower = Math.max(0, Math.min(minMinute, 24 * 60 - 1));
  const upper = Math.max(lower + 1, Math.min(maxMinute, 24 * 60));
  const lastMinute = upper - 1;
  const parsed = parseTime(value);
  const minHour = Math.floor(lower / 60);
  const maxHour = Math.floor(lastMinute / 60);
  const hours = Array.from({ length: maxHour - minHour + 1 }, (_, index) => {
    const hour = pad2(minHour + index);
    return { value: hour, label: `${hour} 时` };
  });

  const activeHour = parsed?.hour && Number(parsed.hour) >= minHour && Number(parsed.hour) <= maxHour ? parsed.hour : '';
  const bounds = minuteBounds(activeHour ? Number(activeHour) : minHour, lower, lastMinute);
  const minutes = Array.from({ length: bounds.end - bounds.start + 1 }, (_, index) => {
    const minute = pad2(bounds.start + index);
    return { value: minute, label: `${minute} 分` };
  });
  const activeMinute = parsed && minutes.some((item) => item.value === parsed.minute) ? parsed.minute : '';

  function emit(hour: string, minute: string) {
    onChange(`${hour}:${minute}`);
  }

  return (
    <div className={className ? `flex items-center gap-2 ${className}` : 'flex items-center gap-2'}>
      <SelectInput
        aria-label={`${ariaLabel}的小时`}
        aria-invalid={invalid || undefined}
        controlSize={size}
        disabled={disabled}
        placeholder="时"
        value={activeHour}
        options={hours}
        onValueChange={(hour) => {
          const nextBounds = minuteBounds(Number(hour), lower, lastMinute);
          const keep = activeMinute && Number(activeMinute) >= nextBounds.start && Number(activeMinute) <= nextBounds.end
            ? activeMinute
            : pad2(nextBounds.start);
          emit(hour, keep);
        }}
      />
      <SelectInput
        aria-label={`${ariaLabel}的分钟`}
        aria-invalid={invalid || undefined}
        controlSize={size}
        disabled={disabled || !activeHour}
        placeholder="分"
        value={activeMinute}
        options={minutes}
        onValueChange={(minute) => {
          if (activeHour) emit(activeHour, minute);
        }}
      />
      {clearable && value ? (
        <Button
          type="button"
          variant="text"
          size="sm"
          disabled={disabled}
          aria-label="清空时间"
          onClick={() => onChange(null)}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}
