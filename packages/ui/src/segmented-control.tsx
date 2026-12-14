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
  /** filled：胶囊分段；text：会话轨道纯文字筛选；catalog：技能库/连接器浅底筛选 */
  readonly variant?: 'filled' | 'text' | 'catalog';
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
  variant = 'filled',
  wrap = false,
  className,
  ...rest
}: SegmentedControlProps<T>) {
  const text = variant === 'text';
  const catalog = variant === 'catalog';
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
        text
          ? 'flex w-full items-center justify-between'
          : catalog
            ? 'inline-flex max-w-full flex-wrap rounded-lg bg-surface-subtle p-0.5'
            : wrap
              ? 'flex flex-wrap rounded-md border border-hairline bg-surface-subtle p-1'
              : 'inline-flex max-w-full overflow-x-auto rounded-md border border-hairline bg-surface-subtle p-1',
        !text && (size === 'sm' ? 'gap-0.5' : 'gap-1'),
        className,
      )}
    >
      {options.map((opt) => (
        <ToggleGroupPrimitive.Item
          key={opt.value}
          value={opt.value}
          disabled={opt.disabled}
          className={cn(
            text
              ? 'rounded-md px-1.5 py-1 text-label text-content-muted transition-colors duration-fast enabled:hover:text-brand data-[state=on]:bg-brand-subtle data-[state=on]:font-medium data-[state=on]:text-brand-action'
              : catalog
                ? 'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border-0 bg-transparent px-3 text-body font-medium text-content-muted transition-[color,background-color,box-shadow] duration-fast enabled:hover:text-content data-[state=on]:bg-surface data-[state=on]:font-semibold data-[state=on]:text-brand data-[state=on]:shadow-xs'
                : 'inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-sm font-medium text-content-muted transition-[color,background-color,box-shadow] duration-fast enabled:hover:text-content data-[state=on]:bg-surface data-[state=on]:font-semibold data-[state=on]:text-brand data-[state=on]:ring-1 data-[state=on]:ring-brand/20 data-[state=on]:shadow-xs',
            'disabled:cursor-not-allowed disabled:text-content-disabled',
            !text && !catalog && (size === 'sm' ? 'h-6.5 px-2 text-label' : 'h-7.5 px-3 text-body'),
            catalog && 'h-8',
          )}
        >
          {opt.label}
        </ToggleGroupPrimitive.Item>
      ))}
    </ToggleGroupPrimitive.Root>
  );
}
