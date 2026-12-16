import * as SelectPrimitive from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';
import { controlShellVariants, type ControlSize } from './control-styles.js';
import { cn } from './utils/cn.js';

/** Radix Select 禁止 Item value=""，当业务 options 显式包含 ""（如「全部状态」）时用哨兵透明双向映射 */
const EMPTY_VALUE_SENTINEL = '__LINGSHU_SELECT_EMPTY__';

export interface SelectOption {
  readonly value: string;
  readonly label: string;
  /** 可选次行描述（如等宽业务 ID），在 Combobox 双行模式下弱化展示 */
  readonly description?: string;
  readonly disabled?: boolean;
}

export interface SelectInputProps {
  readonly id?: string;
  readonly name?: string;
  readonly value?: string;
  readonly defaultValue?: string;
  readonly onValueChange?: (value: string) => void;
  readonly options: readonly SelectOption[];
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly controlSize?: ControlSize;
  readonly 'aria-label'?: string;
  readonly 'aria-describedby'?: string;
  readonly 'aria-invalid'?: boolean;
}

/**
 * 灵枢风公共下拉选择框（基于 Radix UI Select + shadcn 范式）：
 * - 当 options 显式包含空值项（如「全部行业」）时自动启用哨兵映射；
 * - 当 options 不含空值项且 value === '' 时透传 undefined，保证 placeholder 正常渲染。
 */
export function SelectInput({
  id,
  name,
  value,
  defaultValue,
  onValueChange,
  options,
  placeholder = '请选择',
  disabled,
  className,
  controlSize,
  'aria-label': ariaLabel,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
}: SelectInputProps) {
  const hasEmptyOption = options.some((opt) => opt.value === '');
  // Radix Select 仅禁止 Item value=""，Root value="" 为合法受控空值（可正常展示 placeholder 且支持重置清空）
  const radixValue =
    value === undefined ? undefined : value === '' ? (hasEmptyOption ? EMPTY_VALUE_SENTINEL : '') : value;
  const radixDefaultValue =
    defaultValue === undefined
      ? undefined
      : defaultValue === ''
        ? hasEmptyOption
          ? EMPTY_VALUE_SENTINEL
          : undefined
        : defaultValue;

  const isInvalid = Boolean(ariaInvalid);

  return (
    <SelectPrimitive.Root
      name={name}
      disabled={disabled}
      value={radixValue}
      defaultValue={radixDefaultValue}
      onValueChange={(next) => {
        onValueChange?.(next === EMPTY_VALUE_SENTINEL ? '' : next);
      }}
    >
      <SelectPrimitive.Trigger
        id={id}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        className={cn(
          'flex items-center justify-between gap-2 px-3 text-left text-body focus:outline-none focus-visible:outline-none data-[placeholder]:text-content-subtle',
          controlShellVariants({ size: controlSize, invalid: isInvalid, disabled: Boolean(disabled) }),
          'focus:border-brand focus:ring-3 focus:ring-brand/12',
          isInvalid && 'focus:border-danger-solid focus:ring-danger-solid/12',
          className,
        )}
      >
        <SelectPrimitive.Value placeholder={placeholder} />
        <SelectPrimitive.Icon asChild>
          <ChevronDown className="h-4 w-4 shrink-0 text-content-muted" strokeWidth={1.75} aria-hidden="true" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={6}
          className="z-50 max-h-64 min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-md border border-hairline bg-surface p-1 text-body text-content shadow-overlay"
        >
          <SelectPrimitive.Viewport className="p-0.5">
            {options.map((opt) => {
              const itemValue = opt.value === '' ? EMPTY_VALUE_SENTINEL : opt.value;
              return (
                <SelectPrimitive.Item
                  key={itemValue}
                  value={itemValue}
                  disabled={opt.disabled}
                  className="relative flex h-8 cursor-pointer select-none items-center rounded-sm pl-2.5 pr-8 text-body text-content outline-none transition-colors focus:bg-surface-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[state=checked]:bg-surface-selected data-[state=checked]:font-medium data-[state=checked]:text-brand-action"
                >
                  <SelectPrimitive.ItemText>{opt.label}</SelectPrimitive.ItemText>
                  <SelectPrimitive.ItemIndicator className="absolute right-2.5 flex items-center text-brand-action">
                    <Check className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                  </SelectPrimitive.ItemIndicator>
                </SelectPrimitive.Item>
              );
            })}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
