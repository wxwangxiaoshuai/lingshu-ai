import { useId, type ReactNode } from 'react';
import * as SwitchPrimitive from '@radix-ui/react-switch';
import { cn } from './utils/cn.js';

export interface SwitchProps {
  readonly id?: string;
  readonly checked?: boolean;
  readonly defaultChecked?: boolean;
  readonly onCheckedChange?: (checked: boolean) => void;
  readonly disabled?: boolean;
  readonly label?: ReactNode;
  readonly name?: string;
  readonly className?: string;
  readonly 'aria-label'?: string;
}

/** 开关：36×20 轨道，选中为品牌蓝；用于即时生效的设置项 */
export function Switch({ id, label, className, ...rest }: SwitchProps) {
  const generated = useId();
  const switchId = id ?? generated;
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      <SwitchPrimitive.Root
        id={switchId}
        {...rest}
        className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full bg-control-outline transition-colors duration-fast data-[state=checked]:bg-brand disabled:cursor-not-allowed disabled:bg-surface-hover"
      >
        <SwitchPrimitive.Thumb className="block size-4 translate-x-0.5 rounded-full bg-surface shadow-xs transition-transform duration-fast data-[state=checked]:translate-x-[18px]" />
      </SwitchPrimitive.Root>
      {label ? (
        <label htmlFor={switchId} className={cn('text-body text-content', rest.disabled && 'text-content-disabled')}>
          {label}
        </label>
      ) : null}
    </span>
  );
}
