import type { ComponentPropsWithRef } from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './utils/cn.js';

/**
 * 按钮变体（V4 轻盈定稿）。所有 hover / active 都以 `enabled:` 限定，杜绝禁用态悬停变色。
 * 禁用态保留各变体低饱和通透色相（雾蓝 / 透白细边 / 雾粉细边），不再压成统一死灰块。
 */
export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 rounded-sm border border-transparent font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow,filter] duration-fast focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:shadow-none [&_svg]:size-3.5 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary:
          'bg-brand text-on-action shadow-brand enabled:hover:brightness-105 enabled:active:bg-brand-action disabled:bg-brand-disabled-bg disabled:text-brand-disabled-fg',
        secondary:
          'border-outline bg-surface font-normal text-content shadow-xs enabled:hover:border-brand/45 enabled:hover:bg-workspace enabled:hover:text-brand-action enabled:active:border-brand/65 enabled:active:bg-surface-selected disabled:border-neutral-disabled-border disabled:bg-neutral-disabled-bg disabled:text-content-disabled',
        /** 列表行内常规操作：白底、品牌蓝描边与文字 */
        'brand-outline':
          'border-brand/70 bg-surface font-normal text-brand enabled:hover:border-brand enabled:hover:bg-surface-selected enabled:active:bg-surface-selected-hover disabled:border-neutral-disabled-border disabled:bg-neutral-disabled-bg disabled:text-content-disabled',
        subtle:
          'border-outline/80 bg-surface/80 font-normal text-content enabled:hover:border-brand/40 enabled:hover:bg-surface enabled:hover:text-brand-action enabled:active:bg-surface-selected disabled:border-neutral-disabled-border disabled:bg-neutral-disabled-bg disabled:text-content-disabled',
        ghost:
          'border-transparent bg-transparent font-normal text-content-muted enabled:hover:bg-surface-selected/70 enabled:hover:text-content enabled:active:bg-surface-selected disabled:text-content-disabled',
        text: 'text-brand enabled:hover:bg-surface-selected/80 enabled:active:bg-surface-selected-hover disabled:text-content-disabled',
        'danger-outline':
          'border-danger-border bg-danger-surface font-normal text-danger enabled:hover:border-danger/45 enabled:hover:bg-danger-subtle/60 enabled:active:border-danger-solid enabled:active:bg-danger-solid enabled:active:text-on-action disabled:border-danger-disabled-border disabled:bg-danger-disabled-bg disabled:text-danger-disabled-fg',
        /** 列表行内危险操作：红字红图标，悬停才铺一层浅底，避免整行被实心红按钮压住 */
        'danger-ghost':
          'border-transparent bg-transparent font-normal text-danger enabled:hover:bg-danger-subtle/60 enabled:active:bg-danger-subtle disabled:text-danger-disabled-fg',
        danger:
          'bg-danger-solid text-on-action enabled:hover:bg-danger-solid-hover disabled:border-danger-disabled-border disabled:bg-danger-disabled-bg disabled:text-danger-disabled-fg',
        /** 正向次操作：白底、成功色描边与文字 */
        'success-outline':
          'border-success/60 bg-surface font-normal text-success enabled:hover:border-success enabled:hover:bg-success-subtle/70 enabled:active:bg-success-subtle disabled:border-neutral-disabled-border disabled:bg-neutral-disabled-bg disabled:text-content-disabled',
        /** AI 入口按钮：全站统一纯明亮科技蓝主按钮风格（与 primary 一致，彻底禁用蓝青渐变） */
        ai: 'bg-brand text-on-action shadow-brand enabled:hover:brightness-105 enabled:active:bg-brand-action disabled:bg-brand-disabled-bg disabled:text-brand-disabled-fg',
        link: 'rounded-sm px-2 py-0 text-brand enabled:hover:bg-surface-selected/80 enabled:active:bg-surface-selected-hover disabled:text-content-disabled',
        /** 会话轨道「新对话」：白底蓝字，左对齐 */
        rail: 'workbench-rail-new',
      },
      size: {
        sm: 'h-control-sm px-3 text-label',
        md: 'h-control-md px-3.5 text-body',
        lg: 'h-control-lg px-4.5 text-body',
        icon: 'size-control-md p-0 text-body',
      },
    },
    compoundVariants: [{ variant: 'link', className: 'h-auto px-1.5 py-0.5' }],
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
