import * as Dialog from '@radix-ui/react-dialog';
import { Lock, Menu, PanelLeftClose, PanelLeftOpen, Search, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Tooltip, TooltipProvider } from './overlays.js';

/** 扁平导航项：刻意不提供 children，类型层面杜绝多级树形折叠菜单 */
export interface AppShellNavItem {
  readonly id: string;
  readonly label: string;
  readonly path: string;
  readonly icon: ReactNode;
  readonly badge?: number | string;
  readonly badgeTone?: 'orange' | 'blue' | 'gray';
  readonly locked?: boolean;
  readonly lockHint?: string;
}

/** 单层分组（title 为空表示顶部独立入口或无标题扁平列表） */
export interface AppShellNavGroup {
  readonly id: string;
  readonly title?: string;
  readonly items: readonly AppShellNavItem[];
}

export interface AppShellProps {
  /** 决定桌面展开宽度：merchant=220px，admin=228px */
  sidebarVariant: 'merchant' | 'admin';
  /** 持久化折叠态的 localStorage 键名 */
  storageKey: string;
  navAriaLabel: string;
  /** 顶栏左侧品牌区（Logo + 名称 + 可选端标签） */
  brand: ReactNode;
  /** 全局搜索框占位符，传入 onSearchTrigger 时渲染 */
  searchPlaceholder?: string;
  /** 全局搜索框点击或 ⌘K / Ctrl+K 触发回调 */
  onSearchTrigger?: () => void;
  /** 顶栏右侧操作区（通知、帮助、用户菜单等） */
  headerActions: ReactNode;
  /** 经过权限过滤后的导航分组 */
  navGroups: readonly AppShellNavGroup[];
  /** 当前路由 pathname，用于判定激活态与 aria-current="page" */
  activePath: string;
  /** 路由无关链接渲染器：由各端注入 react-router <Link> */
  renderNavLink: (params: {
    item: AppShellNavItem;
    active: boolean;
    collapsed: boolean;
    onSelect: () => void;
    className: string;
    children: ReactNode;
  }) => ReactNode;
  /** 侧边栏顶部插槽（如商家端门店切换器） */
  sidebarHeader?: (ctx: { collapsed: boolean }) => ReactNode;
  /** 侧边栏底部插槽（如商家端套餐与双账本摘要卡） */
  sidebarFooter?: (ctx: { collapsed: boolean }) => ReactNode;
  /** 主工作区顶部单行全局告警槽位（挂载 @lingshu/ui TopBanner） */
  topBanner?: ReactNode;
  /** 主内容画布模式：immersive 用于 AI 总管家满高流，standard 用于常规页 */
  canvasMode?: 'standard' | 'immersive';
  children: ReactNode;
}

function readStoredCollapsed(storageKey: string): boolean {
  try {
    return globalThis.localStorage?.getItem(storageKey) === '1';
  } catch {
    return false;
  }
}

function writeStoredCollapsed(storageKey: string, collapsed: boolean): void {
  try {
    globalThis.localStorage?.setItem(storageKey, collapsed ? '1' : '0');
  } catch {
    // 隐私模式或存储受限时优雅降级
  }
}

function isNavItemActive(activePath: string, itemPath: string): boolean {
  return activePath === itemPath || activePath.startsWith(`${itemPath}/`);
}

function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

function isEditableOrDialogTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"], [contenteditable=""]'));
}

const BADGE_TONE_CLS = {
  orange: 'bg-warning-subtle text-warning',
  blue: 'bg-surface-selected text-brand-action',
  gray: 'bg-surface-subtle text-content-muted',
} as const;

export function AppShell(props: AppShellProps) {
  const [desktopCollapsed, setDesktopCollapsed] = useState<boolean>(() =>
    readStoredCollapsed(props.storageKey),
  );
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const mobileTriggerRef = useRef<HTMLButtonElement>(null);

  const toggleDesktopCollapsed = () => {
    setDesktopCollapsed((prev) => {
      const next = !prev;
      writeStoredCollapsed(props.storageKey, next);
      return next;
    });
  };

  // 进入桌面宽度（>= 1024px）时自动收起窄屏抽屉，不覆盖用户桌面折叠记忆
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(min-width: 1024px)');
    const handleChange = (event: MediaQueryListEvent) => {
      if (event.matches) setMobileDrawerOpen(false);
    };
    if (mql.matches) setMobileDrawerOpen(false);
    mql.addEventListener('change', handleChange);
    return () => mql.removeEventListener('change', handleChange);
  }, []);

  // 全局搜索快捷键 ⌘K / Ctrl+K（输入态或弹层打开时跳过防冲突）
  const onSearchTriggerRef = useRef(props.onSearchTrigger);
  onSearchTriggerRef.current = props.onSearchTrigger;

  useEffect(() => {
    if (!props.onSearchTrigger) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return;
      if (isEditableOrDialogTarget(event.target)) return;
      if (document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      onSearchTriggerRef.current?.();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [Boolean(props.onSearchTrigger)]);

  const sidebarExpandedWidth = props.sidebarVariant === 'admin' ? 'w-[228px]' : 'w-[220px]';
  const shortcutLabel = isMacPlatform() ? '⌘K' : 'Ctrl K';

  const renderSidebarContent = (collapsed: boolean, onSelectItem: () => void) => (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      {props.sidebarHeader ? (
        <div className={`shrink-0 ${collapsed ? 'px-2 pb-2 pt-1' : 'px-3 pb-2 pt-1'}`}>
          {props.sidebarHeader({ collapsed })}
        </div>
      ) : null}

      <nav
        aria-label={props.navAriaLabel}
        className={`min-h-0 flex-1 overflow-y-auto py-2 ${collapsed ? 'px-2' : 'px-3'}`}
      >
        <div className="space-y-4">
          {props.navGroups
            .filter((group) => group.items.length > 0)
            .map((group, groupIndex) => (
              <div key={group.id} className="space-y-1">
                {group.title ? (
                  collapsed ? (
                    groupIndex > 0 ? (
                      <div className="mx-2 my-2 border-t border-outline/70" aria-hidden="true" />
                    ) : null
                  ) : (
                    <div className="px-2.5 pb-1 pt-1 text-label font-medium text-content-subtle">
                      {group.title}
                    </div>
                  )
                ) : null}

                <ul className="space-y-0.5">
                  {group.items.map((item) => {
                    const active = isNavItemActive(props.activePath, item.path);
                    const linkClass = [
                      'group flex items-center rounded-sm text-body font-medium transition-colors duration-150',
                      collapsed ? 'mx-auto h-9 w-9 justify-center px-0' : 'h-9 gap-2.5 px-2.5',
                      active
                        ? 'bg-surface text-brand shadow-xs'
                        : 'text-content hover:bg-surface-hover',
                    ].join(' ');

                    const badgeTone = BADGE_TONE_CLS[item.badgeTone ?? 'orange'];
                    const showBadge =
                      item.badge !== undefined &&
                      item.badge !== '' &&
                      (typeof item.badge !== 'number' || item.badge > 0);

                    const linkContent = (
                      <>
                        <span
                          className={`flex shrink-0 items-center justify-center ${
                            active ? 'text-brand' : 'text-content-muted group-hover:text-content'
                          }`}
                          aria-hidden="true"
                        >
                          {item.icon}
                        </span>
                        {!collapsed ? (
                          <>
                            <span className="min-w-0 flex-1 truncate">{item.label}</span>
                            {item.locked ? (
                              <Lock
                                className="h-3.5 w-3.5 shrink-0 text-content-subtle"
                                strokeWidth={1.75}
                                aria-label={item.lockHint ?? '需升级套餐开通'}
                              />
                            ) : showBadge ? (
                              <span
                                className={`inline-flex min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 font-mono text-label font-medium leading-none tabular-nums ${badgeTone}`}
                              >
                                {item.badge}
                              </span>
                            ) : null}
                          </>
                        ) : null}
                      </>
                    );

                    const renderedLink = props.renderNavLink({
                      item,
                      active,
                      collapsed,
                      onSelect: onSelectItem,
                      className: linkClass,
                      children: linkContent,
                    });

                    return (
                      <li key={item.id}>
                        {collapsed ? (
                          <Tooltip content={item.lockHint ? `${item.label}（${item.lockHint}）` : item.label}>
                            {renderedLink}
                          </Tooltip>
                        ) : (
                          renderedLink
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
        </div>
      </nav>

      {props.sidebarFooter ? (
        <div className={`shrink-0 ${collapsed ? 'p-2' : 'p-3'}`}>
          {props.sidebarFooter({ collapsed })}
        </div>
      ) : null}
    </div>
  );

  return (
    <TooltipProvider>
      <div className="flex h-screen min-h-0 flex-col overflow-hidden bg-canvas text-content">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-sm focus:bg-brand-action focus:px-3 focus:py-1.5 focus:text-label focus:font-medium focus:text-on-action"
        >
          跳到主内容
        </a>

        <header className="z-20 flex h-12 shrink-0 items-center justify-between gap-3 bg-canvas px-4">
          <div className="flex min-w-0 items-center gap-2">
            {/* 窄屏（< 1024px）左侧抽屉触发按钮 */}
            <Dialog.Root open={mobileDrawerOpen} onOpenChange={setMobileDrawerOpen}>
              <Dialog.Trigger asChild>
                <button
                  ref={mobileTriggerRef}
                  type="button"
                  aria-label="打开导航栏"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-sm text-content-muted transition-colors hover:bg-surface-hover hover:text-content lg:hidden"
                >
                  <Menu className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                </button>
              </Dialog.Trigger>
              <Dialog.Portal>
                <Dialog.Overlay className="fixed inset-0 z-30 bg-overlay/30 lg:hidden" />
                <Dialog.Content
                  aria-describedby={undefined}
                  onCloseAutoFocus={(event) => {
                    if (!mobileTriggerRef.current?.isConnected) return;
                    event.preventDefault();
                    mobileTriggerRef.current.focus({ preventScroll: true });
                  }}
                  className="fixed inset-y-0 left-0 z-40 flex w-[260px] flex-col border-r border-hairline bg-canvas shadow-overlay lg:hidden"
                >
                  <div className="flex h-12 shrink-0 items-center justify-between border-b border-hairline px-4">
                    <Dialog.Title className="text-body font-semibold text-content">
                      {props.navAriaLabel}
                    </Dialog.Title>
                    <Dialog.Close
                      type="button"
                      aria-label="关闭导航栏"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-content-muted transition-colors hover:bg-surface-hover hover:text-content"
                    >
                      <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                    </Dialog.Close>
                  </div>
                  <div className="min-h-0 flex-1">
                    {renderSidebarContent(false, () => setMobileDrawerOpen(false))}
                  </div>
                </Dialog.Content>
              </Dialog.Portal>
            </Dialog.Root>

            <div className="flex min-w-0 items-center gap-2">{props.brand}</div>

            {/* 桌面端（>= 1024px）折叠/展开按钮 */}
            <Tooltip content={desktopCollapsed ? '展开导航栏' : '收起导航栏'} side="bottom">
              <button
                type="button"
                aria-label={desktopCollapsed ? '展开导航栏' : '收起导航栏'}
                aria-pressed={desktopCollapsed}
                onClick={toggleDesktopCollapsed}
                className="hidden h-8 w-8 items-center justify-center rounded-sm text-content-muted transition-colors hover:bg-surface-hover hover:text-content lg:inline-flex"
              >
                {desktopCollapsed ? (
                  <PanelLeftOpen className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <PanelLeftClose className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                )}
              </button>
            </Tooltip>
          </div>

          <div className="flex items-center gap-2">
            {props.onSearchTrigger ? (
              <button
                type="button"
                onClick={props.onSearchTrigger}
                aria-label={props.searchPlaceholder ?? '全局搜索'}
                className="hidden h-8 w-60 items-center justify-between gap-2 rounded-sm border border-outline bg-surface px-2.5 text-label text-content-subtle transition-colors hover:border-control-outline hover:text-content-muted md:inline-flex"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <Search className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  <span className="truncate">{props.searchPlaceholder ?? '全局搜索…'}</span>
                </span>
                <kbd className="shrink-0 rounded-xs border border-hairline bg-surface-subtle px-1.5 py-0.5 font-mono text-[11px] leading-none text-content-muted">
                  {shortcutLabel}
                </kbd>
              </button>
            ) : null}
            {props.headerActions}
          </div>
        </header>

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <aside
            className={`hidden shrink-0 bg-canvas transition-[width] duration-150 lg:flex lg:flex-col ${
              desktopCollapsed ? 'w-[60px]' : sidebarExpandedWidth
            }`}
          >
            {renderSidebarContent(desktopCollapsed, () => undefined)}
          </aside>

          {/* 纯白圆角主画布（桌面端以 12px 左上圆角与极细顶左描边浮起，告别传统十字硬分割） */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface lg:rounded-tl-xl lg:border-l lg:border-t lg:border-hairline">
            {props.topBanner ? <div className="shrink-0">{props.topBanner}</div> : null}
            <main
              id="main-content"
              tabIndex={-1}
              className={`min-h-0 min-w-0 flex-1 overflow-y-auto focus:outline-none ${
                props.canvasMode === 'immersive' ? 'flex flex-col' : ''
              }`}
            >
              {props.children}
            </main>
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}

export interface PageContainerProps {
  mode?: 'standard' | 'immersive';
  title?: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
}

export function PageContainer(props: PageContainerProps) {
  if (props.mode === 'immersive') {
    return (
      <div className="flex min-h-full min-w-0 flex-1 flex-col bg-surface">
        {props.children}
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-[1200px] space-y-6 px-6 py-6 lg:px-8">
      {(props.title || props.description || props.actions) ? (
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            {props.title ? (
              <h1 className="text-heading font-semibold tracking-tight text-content">{props.title}</h1>
            ) : null}
            {props.description ? (
              <p className="text-body text-content-muted">{props.description}</p>
            ) : null}
          </div>
          {props.actions ? <div className="flex shrink-0 items-center gap-2">{props.actions}</div> : null}
        </div>
      ) : null}
      {props.children}
    </div>
  );
}
