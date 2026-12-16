import { useId } from 'react';
import * as RadioPrimitive from '@radix-ui/react-radio-group';
import { cn } from './utils/cn.js';

export interface RadioOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
}

export interface RadioGroupProps {
  readonly options: readonly RadioOption[];
  readonly value?: string;
  readonly defaultValue?: string;
  readonly onValueChange?: (value: string) => void;
  readonly orientation?: 'horizontal' | 'vertical';
  readonly disabled?: boolean;
  readonly name?: string;
  readonly 'aria-label'?: string;
  readonly className?: string;
}

/** 单选组：16px 圆形 + 品牌蓝实心圆点，方向键漫游由 Radix 提供 */
export function RadioGroup({ options, orientation = 'vertical', className, ...rest }: RadioGroupProps) {
  const uid = useId();
  return (
    <RadioPrimitive.Root
      {...rest}
      orientation={orientation}
      className={cn('flex gap-3', orientation === 'vertical' ? 'flex-col' : 'flex-row flex-wrap', className)}
    >
      {options.map((opt) => {
        const id = `${uid}-${opt.value}`;
        return (
          <span key={opt.value} className="inline-flex items-center gap-2">
            <RadioPrimitive.Item
              id={id}
              value={opt.value}
              disabled={opt.disabled}
              className="inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-control-outline bg-surface transition-[border-color,box-shadow,background-color] duration-fast focus-visible:outline-none focus-visible:border-brand focus-visible:ring-3 focus-visible:ring-brand/15 enabled:hover:border-brand data-[state=checked]:border-brand disabled:cursor-not-allowed disabled:border-neutral-disabled-border disabled:bg-neutral-disabled-bg disabled:data-[state=checked]:border-brand-disabled-fg"
            >
              <RadioPrimitive.Indicator className="size-2 rounded-full bg-brand data-[disabled]:bg-brand-disabled-fg" />
            </RadioPrimitive.Item>
            <label htmlFor={id} className={cn('text-body text-content', (opt.disabled || rest.disabled) && 'text-content-disabled')}>
              {opt.label}
            </label>
          </span>
        );
      })}
    </RadioPrimitive.Root>
  );
}
