import type { ReactNode } from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { Button, type ButtonProps } from '../button.js';
import { SelectInput, type SelectInputProps } from '../select.js';
import { cn } from '../utils/cn.js';

export type ViralButtonSize = 'toolbar' | 'cta' | 'card' | 'footer';

export interface ViralButtonProps extends Omit<ButtonProps, 'size'> {
  readonly size?: ViralButtonSize;
}

const VIRAL_BUTTON_SIZE: Record<ViralButtonSize, string> = {
  toolbar: 'h-control-viral px-3.5',
  cta: 'h-control-viral-cta px-4',
  card: 'h-control-md px-3.5',
  footer: 'h-control-viral-footer px-4.5',
};

/** 追爆中心按钮：35px 工具条 / 36px 主 CTA / 32px 卡片 / 38px 弹窗页脚，13px 字与 7px 圆角 */
export function ViralButton({ size = 'toolbar', className, variant, ...rest }: ViralButtonProps) {
  return (
    <Button
      {...rest}
      variant={variant}
      size="md"
      className={cn(
        'gap-1.5 rounded-viral font-medium [&_svg]:size-4',
        size === 'footer' ? 'text-body' : 'text-auth-note',
        VIRAL_BUTTON_SIZE[size],
        variant === 'ghost' || variant === 'text' ? 'text-brand-hover' : null,
        className,
      )}
    />
  );
}

export interface ViralSelectProps extends Omit<SelectInputProps, 'controlSize'> {
  readonly compact?: boolean;
}

/** 追爆中心下拉：36px 高、13px 字；compact 时按内容收窄，避免铺满整行 */
export function ViralSelect({ className, compact = true, ...rest }: ViralSelectProps) {
  return (
    <SelectInput
      {...rest}
      controlSize="md"
      className={cn('h-control-viral-select text-auth-note', compact ? 'w-max min-w-40' : null, className)}
    />
  );
}

export interface ViralTabItem<T extends string> {
  readonly value: T;
  readonly label: ReactNode;
  readonly badge?: number;
}

export interface ViralTabsProps<T extends string> {
  readonly ariaLabel: string;
  readonly items: readonly ViralTabItem<T>[];
  readonly value: T;
  readonly onChange: (next: T) => void;
  readonly className?: string;
}

/** 追爆中心下划线 Tab：15px 字、28px 间距、3px 激活底条 */
export function ViralTabs<T extends string>(props: ViralTabsProps<T>) {
  return (
    <TabsPrimitive.Root value={props.value} onValueChange={(next) => props.onChange(next as T)} className={props.className}>
      <TabsPrimitive.List aria-label={props.ariaLabel} className="flex shrink-0 items-center gap-7 overflow-x-auto border-b border-outline">
        {props.items.map((item) => {
          const active = item.value === props.value;
          return (
            <TabsPrimitive.Trigger
              key={item.value}
              value={item.value}
              className={cn(
                'group relative -mb-px py-viral-tab text-viral-tab whitespace-nowrap transition-colors duration-fast outline-none',
                active ? 'font-semibold text-brand-hover' : 'font-normal text-content-muted hover:text-content',
              )}
            >
              <span className="inline-flex items-center gap-1.5">
                {item.label}
                {item.badge != null && item.badge > 0 ? (
                  <span className="num inline-flex min-w-5 items-center justify-center rounded-full bg-surface-selected px-1.5 py-0.5 font-mono text-caption font-semibold text-brand-action">
                    {item.badge}
                  </span>
                ) : null}
              </span>
              {/* 选中与键盘焦点都只显示底部指示条，不画外围方框 */}
              <span
                className={cn(
                  'absolute inset-x-0 bottom-0 h-viral-tab-bar',
                  active ? 'bg-brand' : 'bg-transparent group-focus-visible:bg-brand',
                )}
                aria-hidden="true"
              />
            </TabsPrimitive.Trigger>
          );
        })}
      </TabsPrimitive.List>
    </TabsPrimitive.Root>
  );
}
