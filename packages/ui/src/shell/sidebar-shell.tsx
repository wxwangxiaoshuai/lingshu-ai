import type { ReactNode } from 'react';
import { NavList, type NavListProps } from './nav-list.js';

export interface SidebarBodyProps extends NavListProps {
  header?: ReactNode;
  footer?: ReactNode;
}

/** 侧栏主体：顶部插槽 + 导航 + 底部固定分组与插槽；桌面侧栏与窄屏抽屉复用 */
export function SidebarBody(props: SidebarBodyProps) {
  const { header, footer, ...listProps } = props;
  const pad = props.collapsed ? 'p-2' : 'p-3';
  return (
    <div className="flex h-full min-h-0 flex-col">
      {header ? <div className={`shrink-0 ${pad} pb-2 pt-1`}>{header}</div> : null}
      <NavList {...listProps} />
      {footer ? <div className={`shrink-0 border-t border-outline/60 ${pad}`}>{footer}</div> : null}
    </div>
  );
}

export interface SidebarShellProps {
  collapsed: boolean;
  variant: 'merchant' | 'admin';
  children: ReactNode;
}

/**
 * 文字侧栏容器：
 * - 商家端 194/78px，透明融入渐变底板，≤600px 收进抽屉（对齐 merchant-shell.css）
 * - 管理端 190/56px，纯白右边线，≤1024px 收进抽屉
 */
export function SidebarShell(props: SidebarShellProps) {
  const isMerchant = props.variant === 'merchant';
  const widthCls = isMerchant
    ? props.collapsed
      ? 'w-[78px]'
      : 'w-[194px]'
    : props.collapsed
      ? 'w-[56px]'
      : 'w-[190px]';
  const surfaceCls = isMerchant ? 'bg-transparent' : 'bg-surface border-r border-outline/70';
  const visibilityCls = isMerchant ? 'hidden min-[601px]:flex' : 'hidden lg:flex';
  return (
    <aside className={`${visibilityCls} shrink-0 flex-col transition-[width] duration-150 ${surfaceCls} ${widthCls}`}>
      {props.children}
    </aside>
  );
}
