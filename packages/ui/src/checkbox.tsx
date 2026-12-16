import { useId, type ReactNode } from 'react';
import * as CheckboxPrimitive from '@radix-ui/react-checkbox';
import { Check, Minus } from 'lucide-react';
import { cn } from './utils/cn.js';

export interface CheckboxProps {
  readonly id?: string;
  readonly name?: string;
  /** true / false / 'indeterminate'（半选，用于全选框） */
  readonly checked?: boolean | 'indeterminate';
  readonly defaultChecked?: boolean;
  readonly onCheckedChange?: (checked: boolean) => void;
  readonly disabled?: boolean;
  readonly label?: ReactNode;
  readonly className?: string;
  readonly 'aria-label'?: string;
  readonly 'aria-invalid'?: boolean;
}

/** 复选框：16px 方框 + 可选右侧文字标签（点击标签同样切换） */
export function Checkbox({ id, label, className, onCheckedChange, ...rest }: CheckboxProps) {
  const generated = useId();
  const boxId = id ?? generated;
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      <CheckboxPrimitive.Root
        id={boxId}
        {...rest}
        onCheckedChange={(next) => onCheckedChange?.(next === true)}
        className="inline-flex size-4 shrink-0 items-center justify-center rounded-xs border border-control-outline bg-surface text-on-action transition-[color,background-color,border-color,box-shadow] duration-fast focus-visible:outline-none focus-visible:border-brand focus-visible:ring-3 focus-visible:ring-brand/15 enabled:hover:border-brand data-[state=checked]:border-brand data-[state=checked]:bg-brand data-[state=indeterminate]:border-brand data-[state=indeterminate]:bg-brand disabled:cursor-not-allowed disabled:border-neutral-disabled-border disabled:bg-neutral-disabled-bg disabled:data-[state=checked]:border-transparent disabled:data-[state=checked]:bg-brand-disabled-bg disabled:data-[state=checked]:text-brand-disabled-fg aria-[invalid=true]:border-danger-solid"
      >
        <CheckboxPrimitive.Indicator>
          {rest.checked === 'indeterminate' ? (
            <Minus className="size-3" strokeWidth={3} aria-hidden="true" />
          ) : (
            <Check className="size-3" strokeWidth={3} aria-hidden="true" />
          )}
        </CheckboxPrimitive.Indicator>
      </CheckboxPrimitive.Root>
      {label ? (
        <label htmlFor={boxId} className={cn('text-body text-content', rest.disabled && 'text-content-disabled')}>
          {label}
        </label>
      ) : null}
    </span>
  );
}
