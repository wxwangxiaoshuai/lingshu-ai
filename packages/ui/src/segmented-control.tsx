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
  /** 选项较多时开启自动换行，避免在窄屏下挤压折行或溢出 */
  readonly wrap?: boolean;
  readonly className?: string;
}

/** 分段控制器：互斥单选，选中项白底浮起；不允许取消选中（始终有值） */
export function SegmentedControl<T extends string>({
  options,
  value,
  onValueChange,
  size = 'md',
  wrap = false,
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
      className={cn(
        wrap
          ? 'flex flex-wrap rounded-md border border-hairline bg-surface-subtle p-1'
          : 'inline-flex max-w-full overflow-x-auto rounded-md border border-hairline bg-surface-subtle p-1',
        size === 'sm' ? 'gap-0.5' : 'gap-1',
        className,
      )}
    >
      {options.map((opt) => (
        <ToggleGroupPrimitive.Item
          key={opt.value}
          value={opt.value}
          disabled={opt.disabled}
          className={cn(
            'inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-sm font-medium text-content-muted transition-all duration-fast enabled:hover:text-content data-[state=on]:bg-surface data-[state=on]:font-semibold data-[state=on]:text-brand data-[state=on]:ring-1 data-[state=on]:ring-brand/20 data-[state=on]:shadow-xs disabled:cursor-not-allowed disabled:text-content-disabled',
            size === 'sm' ? 'h-6.5 px-2 text-label' : 'h-7.5 px-3 text-body',
          )}
        >
          {opt.label}
        </ToggleGroupPrimitive.Item>
      ))}
    </ToggleGroupPrimitive.Root>
  );
}
