import type { ComponentPropsWithRef } from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './utils/cn.js';

export const buttonVariants = cva(
  'inline-flex items-center justify-center rounded-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/25 disabled:cursor-not-allowed disabled:opacity-50',
  {
    variants: {
      variant: {
        primary: 'bg-brand text-on-action hover:bg-brand-hover active:bg-brand-action',
        secondary: 'border border-control-outline bg-surface text-content hover:bg-surface-subtle hover:border-outline',
        danger: 'bg-danger text-on-action hover:opacity-90',
        ghost: 'text-content-muted hover:bg-surface-hover hover:text-content',
        link: 'rounded-none px-0 py-0 text-brand hover:underline',
      },
      size: {
        sm: 'h-control-sm px-2.5 text-label',
        md: 'h-control-md px-3.5 text-body',
        lg: 'h-control-lg px-4 text-body',
        icon: 'h-8 w-8 p-0',
      },
    },
    compoundVariants: [
      { variant: 'link', className: 'h-auto px-0 py-0' },
    ],
    defaultVariants: {
      variant: 'secondary',
      size: 'md',
    },
  },
);

export interface ButtonProps
  extends ComponentPropsWithRef<'button'>,
    VariantProps<typeof buttonVariants> {
  readonly loading?: boolean;
  readonly asChild?: boolean;
}

/**
 * 灵枢极简零紫色按钮（基于 Radix Slot + shadcn cva 范式）：
 * - 单视觉区块内最多 1 个 primary 按钮
 * - 透传 ref 以支持 Radix Popover/DropdownMenu/Tooltip Trigger asChild 定位
 * - 普通态直接渲染 children 避免破坏多子元素 flex 间距，仅 loading 时叠加旋转指示器
 */
export function Button({
  className,
  variant = 'secondary',
  size = 'md',
  loading = false,
  asChild = false,
  disabled,
  children,
  ref,
  ...rest
}: ButtonProps) {
  const mergedClassName = cn(buttonVariants({ variant, size }), className);

  if (asChild) {
    return (
      <Slot
        ref={ref}
        aria-disabled={disabled || loading || rest['aria-disabled']}
        className={mergedClassName}
        {...rest}
      >
        {children}
      </Slot>
    );
  }

  return (
    <button
      {...rest}
      ref={ref}
      disabled={disabled || loading}
      aria-busy={loading || rest['aria-busy']}
      className={mergedClassName}
    >
      {loading ? (
        <span className="grid place-items-center">
          <span className="opacity-0 [grid-area:1/1]">{children}</span>
          <span
            aria-hidden="true"
            className="size-3.5 rounded-full border-2 border-current border-r-transparent motion-safe:animate-spin [grid-area:1/1]"
          />
        </span>
      ) : (
        children
      )}
    </button>
  );
}
