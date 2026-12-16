import { cva, type VariantProps } from 'class-variance-authority';

/**
 * 输入类控件（TextInput / PhoneInput / Textarea / SelectInput / Combobox）的统一外壳（V4 单层聚焦环定稿）。
 * 五态：默认 / 悬停 / 单层聚焦（严禁外层 outline 双层套圈）/ 错误 / 透白禁用。
 */
export const controlShellVariants = cva(
  'w-full rounded-sm border bg-surface text-content transition-[border-color,box-shadow,background-color] duration-fast focus:outline-none focus-visible:outline-none',
  {
    variants: {
      size: {
        md: 'h-control-md',
        lg: 'h-control-lg',
      },
      invalid: {
        false:
          'border-control-outline hover:border-brand/60 focus-within:border-brand focus-within:ring-3 focus-within:ring-brand/12',
        true: 'border-danger-solid hover:border-danger-solid focus-within:border-danger-solid focus-within:ring-3 focus-within:ring-danger-solid/12',
      },
      disabled: {
        false: '',
        true: 'cursor-not-allowed border-neutral-disabled-border bg-neutral-disabled-bg text-content-disabled hover:border-neutral-disabled-border',
      },
    },
    defaultVariants: { size: 'lg', invalid: false, disabled: false },
  },
);

export type ControlSize = NonNullable<VariantProps<typeof controlShellVariants>['size']>;

/** 内部 <input> / 触发器共用的文字与占位样式 */
export const CONTROL_INNER_CLS =
  'min-w-0 bg-transparent text-body text-content placeholder:text-content-subtle focus:outline-none disabled:cursor-not-allowed disabled:text-content-disabled';
