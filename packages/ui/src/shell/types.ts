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
  /** 可选副标题说明（用于「即将上线」弹出菜单等次级列表） */
  readonly description?: string;
  /** AI 核心中枢入口标记（保留向后兼容） */
  readonly featured?: boolean;
}

/** 单层分组：title 为空表示无标题扁平列表 */
export interface AppShellNavGroup {
  readonly id: string;
  readonly title?: string;
  readonly items: readonly AppShellNavItem[];
}

/** 侧栏「即将上线」收敛菜单：扁平列表，避免在常驻主导航堆叠未上线占位项 */
export interface AppShellComingSoonMenu {
  readonly label: string;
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
  /** 侧栏展开宽度：merchant=194px（折叠 78px），admin=190px（折叠 56px） */
  sidebarVariant?: 'merchant' | 'admin';
  /** 持久化折叠态的 localStorage 键名 */
  storageKey?: string;
  /** 桌面素材画廊将身份和门店菜单收至侧栏，窄屏保留顶栏。 */
  sidebarIdentity?: boolean;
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
  /** 可选：收敛未上线模块至侧栏弹出菜单（由桌面与窄屏 MobileDrawer 共用的 NavList 渲染） */
  comingSoonMenu?: AppShellComingSoonMenu;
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
