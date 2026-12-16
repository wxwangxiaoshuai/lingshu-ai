import { useState } from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { Command as Cmdk } from 'cmdk';
import { Check, ChevronDown } from 'lucide-react';
import { controlShellVariants, type ControlSize } from './control-styles.js';
import type { SelectOption } from './select.js';
import { cn } from './utils/cn.js';

export interface ComboboxProps {
  readonly id?: string;
  readonly options: readonly SelectOption[];
  readonly value?: string;
  readonly onValueChange: (value: string) => void;
  /** 可选：受控搜索词变更回调，用于远程检索（如白名单租户选择器） */
  readonly onSearchChange?: (query: string) => void;
  /** 可选：设为 false 时禁用 cmdk 本地过滤，由远端结果直接驱动选项列表（默认 true） */
  readonly shouldFilter?: boolean;
  readonly placeholder?: string;
  readonly searchPlaceholder?: string;
  readonly emptyText?: string;
  readonly disabled?: boolean;
  readonly controlSize?: ControlSize;
  readonly className?: string;
  readonly 'aria-label'?: string;
  readonly 'aria-invalid'?: boolean;
}

/** 可搜索下拉：选项较多（门店、行业、成员、租户白名单）时替代 SelectInput；支持本地与远程检索及双行描述 */
export function Combobox({
  id,
  options,
  value,
  onValueChange,
  onSearchChange,
  shouldFilter = true,
  placeholder = '请选择',
  searchPlaceholder = '搜索…',
  emptyText = '没有匹配项',
  disabled,
  controlSize,
  className,
  ...aria
}: ComboboxProps) {
  const [open, setOpen] = useState(false);
  const selected = options.find((o) => o.value === value);
  const invalid = Boolean(aria['aria-invalid']);
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-label={aria['aria-label']}
        aria-invalid={aria['aria-invalid']}
        disabled={disabled}
        className={cn(
          'flex items-center justify-between gap-2 px-3 text-left text-body focus:outline-none focus-visible:outline-none',
          controlShellVariants({ size: controlSize, invalid, disabled: Boolean(disabled) }),
          'focus:border-brand focus:ring-3 focus:ring-brand/12',
          invalid && 'focus:border-danger-solid focus:ring-danger-solid/12',
          !selected && 'text-content-subtle',
          className,
        )}
      >
        <span className="truncate">{selected?.label ?? placeholder}</span>
        <ChevronDown className="size-4 shrink-0 text-content-muted" strokeWidth={1.75} aria-hidden="true" />
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={6}
          className="z-50 w-[var(--radix-popover-trigger-width)] overflow-hidden rounded-md border border-hairline bg-surface text-body text-content shadow-overlay"
        >
          <Cmdk shouldFilter={shouldFilter}>
            <Cmdk.Input
              aria-label={searchPlaceholder}
              placeholder={searchPlaceholder}
              onValueChange={onSearchChange}
              className="h-9 w-full border-b border-hairline bg-transparent px-3 text-body placeholder:text-content-subtle focus:outline-none"
            />
            <Cmdk.List className="max-h-60 overflow-y-auto p-1">
              <Cmdk.Empty className="py-6 text-center text-label text-content-muted">{emptyText}</Cmdk.Empty>
              {options.map((opt) => (
                <Cmdk.Item
                  key={opt.value}
                  value={opt.description ? `${opt.label} ${opt.description}` : opt.label}
                  disabled={opt.disabled}
                  onSelect={() => {
                    onValueChange(opt.value);
                    setOpen(false);
                  }}
                  className={cn(
                    'flex cursor-pointer items-center justify-between gap-2 rounded-sm px-2.5 data-[disabled=true]:pointer-events-none data-[disabled=true]:text-content-disabled data-[selected=true]:bg-surface-hover',
                    opt.description ? 'min-h-11 py-1.5' : 'h-8',
                  )}
                >
                  {opt.description ? (
                    <div className="flex min-w-0 flex-col">
                      <span className={cn('truncate', opt.value === value && 'font-medium text-brand-action')}>
                        {opt.label}
                      </span>
                      <span className="truncate font-mono text-caption text-content-muted">
                        {opt.description}
                      </span>
                    </div>
                  ) : (
                    <span className={cn('truncate', opt.value === value && 'font-medium text-brand-action')}>
                      {opt.label}
                    </span>
                  )}
                  {opt.value === value ? (
                    <Check className="size-3.5 shrink-0 text-brand-action" strokeWidth={2} aria-hidden="true" />
                  ) : null}
                </Cmdk.Item>
              ))}
            </Cmdk.List>
          </Cmdk>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
