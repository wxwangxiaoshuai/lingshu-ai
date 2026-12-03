import { cva, type VariantProps } from 'class-variance-authority';

/**
 * 输入类控件（TextInput / PhoneInput / Textarea / SelectInput / Combobox）的统一外壳。
 * 五态：默认 / 悬停 / 聚焦 / 错误 / 禁用；禁用态用浅灰底 + 禁用字色，不再靠整体透明度。
 */
export const controlShellVariants = cva(
  'w-full rounded-sm border bg-surface text-content transition-colors duration-fast',
  {
    variants: {
      size: {
        md: 'h-control-md',
        lg: 'h-control-lg',
      },
      invalid: {
        false:
          'border-control-outline hover:border-brand focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/15',
        true: 'border-danger-solid hover:border-danger-solid focus-within:border-danger-solid focus-within:ring-2 focus-within:ring-danger-solid/15',
      },
      disabled: {
        false: '',
        true: 'cursor-not-allowed border-outline bg-surface-subtle text-content-disabled hover:border-outline',
      },
    },
    defaultVariants: { size: 'lg', invalid: false, disabled: false },
  },
);

export type ControlSize = NonNullable<VariantProps<typeof controlShellVariants>['size']>;

/** 内部 <input> / 触发器共用的文字与占位样式 */
export const CONTROL_INNER_CLS =
  'min-w-0 bg-transparent text-body text-content placeholder:text-content-subtle focus:outline-none disabled:cursor-not-allowed disabled:text-content-disabled';
