import * as ToggleGroupPrimitive from '@radix-ui/react-toggle-group';
import type { ReactNode } from 'react';
import { cn } from './utils/cn.js';

export interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: ReactNode;
  readonly disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  readonly options: readonly SegmentedOption<T>[];
  readonly value: T;
  readonly onValueChange: (value: T) => void;
  readonly 'aria-label': string;
  readonly id?: string;
  readonly size?: 'sm' | 'md';
  readonly className?: string;
}

/** 分段控制器：互斥单选，选中项白底浮起；不允许取消选中（始终有值） */
export function SegmentedControl<T extends string>({
  options,
  value,
  onValueChange,
  size = 'md',
  className,
  ...rest
}: SegmentedControlProps<T>) {
  return (
    <ToggleGroupPrimitive.Root
      id={rest.id}
      type="single"
      value={value}
      aria-label={rest['aria-label']}
      onValueChange={(next) => {
        if (next) onValueChange(next as T);
      }}
      className={cn('inline-flex gap-0.5 rounded-sm bg-surface-subtle p-0.5', className)}
    >
      {options.map((opt) => (
        <ToggleGroupPrimitive.Item
          key={opt.value}
          value={opt.value}
          disabled={opt.disabled}
          className={cn(
            'inline-flex items-center justify-center rounded-xs px-3 font-medium text-content-muted transition-colors duration-fast enabled:hover:text-content data-[state=on]:bg-surface data-[state=on]:text-content data-[state=on]:shadow-xs disabled:cursor-not-allowed disabled:text-content-disabled',
            size === 'sm' ? 'h-6 text-label' : 'h-7 text-body',
          )}
        >
          {opt.label}
        </ToggleGroupPrimitive.Item>
      ))}
    </ToggleGroupPrimitive.Root>
  );
}
