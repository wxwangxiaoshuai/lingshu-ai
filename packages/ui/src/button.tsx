import type { ComponentPropsWithRef } from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './utils/cn.js';

/**
 * 按钮变体（v4）。所有 hover / active 都以 `enabled:` 限定，杜绝禁用态悬停变色。
 * 主色填充按钮（primary / ai / danger）禁用时保留主色并降不透明度，避免「发送」等 CTA 灰成次按钮；
 * 描边与幽灵类按钮禁用时退为浅灰底。
 */
export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 rounded-sm border border-transparent font-medium whitespace-nowrap transition-colors duration-fast focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:shadow-none',
  {
    variants: {
      variant: {
        primary:
          'bg-brand text-on-action shadow-brand enabled:hover:bg-brand-hover enabled:active:bg-brand-action disabled:opacity-50',
        secondary:
          'border-control-outline bg-surface text-content shadow-xs enabled:hover:border-brand enabled:hover:text-brand enabled:active:bg-surface-selected disabled:border-outline disabled:bg-surface-hover disabled:text-content-disabled',
        /** 列表行内常规操作：白底、品牌蓝描边与文字 */
        'brand-outline':
          'border-brand bg-surface text-brand shadow-xs enabled:hover:bg-surface-selected enabled:active:bg-surface-selected-hover disabled:border-outline disabled:bg-surface-hover disabled:text-content-disabled',
        subtle:
          'border-outline/80 bg-surface/70 text-content enabled:hover:border-control-outline enabled:hover:bg-surface enabled:hover:shadow-xs enabled:active:bg-surface-hover disabled:border-outline disabled:bg-surface-hover disabled:text-content-disabled',
        ghost:
          'border-transparent bg-transparent text-content-muted enabled:hover:bg-surface/90 enabled:hover:text-content enabled:hover:shadow-xs enabled:active:bg-surface-hover disabled:text-content-disabled',
        text: 'text-brand enabled:hover:bg-surface-selected enabled:active:bg-surface-selected-hover disabled:text-content-disabled',
        'danger-outline':
          'border-danger-border bg-danger-surface text-danger enabled:hover:bg-danger-subtle enabled:active:bg-danger-subtle disabled:border-outline disabled:bg-surface-hover disabled:text-content-disabled',
        /** 列表行内危险操作：红字红图标，悬停才铺一层浅底，避免整行被实心红按钮压住 */
        'danger-ghost':
          'border-transparent bg-transparent text-danger enabled:hover:bg-danger-subtle enabled:active:bg-danger-subtle disabled:text-content-disabled',
        danger: 'bg-danger-solid text-on-action enabled:hover:bg-danger-solid-hover disabled:opacity-50',
        /** 正向次操作：白底、成功色描边与文字 */
        'success-outline':
          'border-success bg-surface text-success shadow-xs enabled:hover:bg-success-subtle enabled:active:bg-success-subtle disabled:border-outline disabled:bg-surface-hover disabled:text-content-disabled',
        /** BR-03：仅 AI 入口使用；底色用可承载白字的 ai-solid 渐变 */
        ai: 'bg-ai-solid text-on-action shadow-brand enabled:hover:brightness-105 disabled:opacity-50',
        link: 'rounded-none px-0 py-0 text-brand hover:underline disabled:text-content-disabled disabled:no-underline',
        /** 会话轨道「新对话」：白底蓝字细边，居中 */
        rail: 'workbench-rail-new',
      },
      size: {
        sm: 'h-control-sm px-3 text-label',
        md: 'h-control-md px-4 text-body',
        lg: 'h-control-lg px-5 text-body',
        icon: 'size-control-md p-0 text-body',
      },
    },
    compoundVariants: [{ variant: 'link', className: 'h-auto px-0 py-0' }],
    defaultVariants: {
      variant: 'secondary',
      size: 'md',
    },
  },
);

/** 按钮组：相邻按钮共享圆角与描边，用于分段操作 */
export function ButtonGroup({ children, ...rest }: ComponentPropsWithRef<'div'>) {
  return (
    <div
      role="group"
      {...rest}
      className={cn(
        'inline-flex [&>*]:rounded-none [&>*:first-child]:rounded-l-sm [&>*:last-child]:rounded-r-sm [&>*:not(:first-child)]:-ml-px',
        rest.className,
      )}
    >
      {children}
    </div>
  );
}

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
