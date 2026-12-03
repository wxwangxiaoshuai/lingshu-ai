import type { ReactNode } from 'react';

/** 扁平导航项：刻意不提供 children，类型层面杜绝多级树形折叠菜单 */
export interface AppShellNavItem {
  readonly id: string;
  readonly label: string;
  readonly path: string;
  readonly icon: ReactNode;
  readonly badge?: number | string;
  readonly badgeTone?: 'orange' | 'blue' | 'gray' | 'red';
  readonly locked?: boolean;
  readonly lockHint?: string;
  /** AI 核心中枢入口：采用渐变描边 / 渐变实心激活态与在线微点 */
  readonly featured?: boolean;
}

/** 单层分组：title 为空表示无标题扁平列表 */
export interface AppShellNavGroup {
  readonly id: string;
  readonly title?: string;
  readonly items: readonly AppShellNavItem[];
}

export interface RenderNavLinkParams {
  item: AppShellNavItem;
  active: boolean;
  collapsed: boolean;
  onSelect: () => void;
  className: string;
  children: ReactNode;
}

export type RenderNavLink = (params: RenderNavLinkParams) => ReactNode;

export interface AppShellProps {
  /** 侧栏展开宽度：merchant=220px，admin=232px */
  sidebarVariant?: 'merchant' | 'admin';
  /** 持久化折叠态的 localStorage 键名 */
  storageKey?: string;
  navAriaLabel: string;
  /** 品牌区：置于顶栏左侧 */
  brand: ReactNode;
  searchPlaceholder?: string;
  /** 全局搜索框点击或 ⌘K / Ctrl+K 触发回调 */
  onSearchTrigger?: () => void;
  /** 顶栏左侧补充区：页面标题 */
  topbarLeading?: ReactNode;
  /** 顶栏右侧：门店切换、通知、头像 */
  topbarTrailing?: ReactNode;
  navGroups: readonly AppShellNavGroup[];
  /** 固定在侧栏底部的分组（如设置） */
  footerGroup?: AppShellNavGroup;
  activePath: string;
  renderNavLink: RenderNavLink;
  /** 侧栏顶部 / 底部插槽 */
  sidebarHeader?: (ctx: { collapsed: boolean }) => ReactNode;
  sidebarFooter?: (ctx: { collapsed: boolean }) => ReactNode;
  topBanner?: ReactNode;
  canvasMode?: 'standard' | 'immersive';
  children: ReactNode;
}
