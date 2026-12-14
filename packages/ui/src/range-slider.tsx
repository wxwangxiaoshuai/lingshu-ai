import { cn } from './utils/cn.js';

export interface RangeSliderProps {
  readonly id?: string;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly disabled?: boolean;
  readonly ariaLabel?: string;
  readonly formatValue?: (value: number) => string;
  readonly onValueChange: (value: number) => void;
  readonly className?: string;
}

/** 语义化范围滑块组件（封装原生 range input，带实时等宽数值输出与完整 ARIA 属性） */
export function RangeSlider({
  id,
  value,
  min = 0,
  max = 1,
  step = 0.05,
  disabled = false,
  ariaLabel,
  formatValue = (v) => v.toFixed(2),
  onValueChange,
  className,
}: RangeSliderProps) {
  const clamped = Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
  const formatted = formatValue(clamped);

  return (
    <div className={cn('flex items-center gap-3', className)}>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={clamped}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={clamped}
        aria-valuetext={formatted}
        onChange={(e) => onValueChange(Number(e.target.value))}
        className="kb-range-input flex-1"
      />
      <output
        htmlFor={id}
        className="w-11 shrink-0 text-right font-mono text-label font-medium tabular-nums text-content"
      >
        {formatted}
      </output>
    </div>
  );
}
