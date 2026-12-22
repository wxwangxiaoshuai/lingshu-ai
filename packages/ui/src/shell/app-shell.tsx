import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useState } from 'react';
import { Tooltip } from '../overlays.js';
import { MobileDrawer } from './mobile-drawer.js';
import { ShellFrame } from './shell-frame.js';
import { SidebarBody, SidebarShell } from './sidebar-shell.js';
import { Topbar } from './topbar.js';
import type { AppShellProps } from './types.js';
import { readStoredCollapsed, useSearchShortcut, writeStoredCollapsed } from './utils.js';

/** 壳层门面：双端统一侧栏布局，保留 Skip Link、⌘K、窄屏抽屉能力 */
export function AppShell(props: AppShellProps) {
  const [collapsed, setCollapsed] = useState<boolean>(() => readStoredCollapsed(props.storageKey));
  const variant = props.sidebarVariant ?? 'admin';
  const sideIdentity=props.sidebarIdentity&&!collapsed;
  const isMerchant = variant === 'merchant';
  useSearchShortcut(props.onSearchTrigger);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      writeStoredCollapsed(props.storageKey, !prev);
      return !prev;
    });
  };

  const searchProps = { searchPlaceholder: props.searchPlaceholder, onSearchTrigger: props.onSearchTrigger };

  const bodyProps = {
    navAriaLabel: props.navAriaLabel,
    variant,
    groups: props.navGroups,
    comingSoonMenu: props.comingSoonMenu,
    footerGroup: props.footerGroup,
    activePath: props.activePath,
    renderNavLink: props.renderNavLink,
  };

  const collapseVisibleCls = isMerchant ? 'hidden min-[601px]:inline-flex' : 'hidden lg:inline-flex';

  const collapseBtn = (
    <Tooltip content={collapsed ? '展开导航栏' : '收起导航栏'} side="bottom">
      <button
        type="button"
        aria-label={collapsed ? '展开导航栏' : '收起导航栏'}
        aria-pressed={collapsed}
        onClick={toggleCollapsed}
        className={`${collapseVisibleCls} h-8 w-8 shrink-0 items-center justify-center rounded-md text-content-muted transition-colors hover:bg-surface hover:text-brand-action`}
      >
        {collapsed ? (
          <PanelLeftOpen className="h-[18px] w-[18px]" strokeWidth={1.75} aria-hidden="true" />
        ) : (
          <PanelLeftClose className="h-[18px] w-[18px]" strokeWidth={1.75} aria-hidden="true" />
        )}
      </button>
    </Tooltip>
  );

  const mobileTrigger = (
    <MobileDrawer navAriaLabel={props.navAriaLabel} variant={variant}>
      {(close) => (
        <SidebarBody
          {...bodyProps}
          collapsed={false}
          onSelectItem={close}
          header={props.sidebarHeader?.({ collapsed: false })}
          footer={props.sidebarFooter?.({ collapsed: false })}
        />
      )}
    </MobileDrawer>
  );

  // 桌面折叠后只展示展开按钮，手机仍保留入口和标志。
  const identity =
    isMerchant ? (
      <>
        <div className={collapsed ? 'flex items-center gap-2 min-[601px]:hidden' : 'flex min-w-0 items-center gap-2'}>
          {mobileTrigger}
          {props.brand}
        </div>
        {collapseBtn}
      </>
    ) : (
      <>
        {mobileTrigger}
        {collapseBtn}
        <div className="flex min-w-0 items-center gap-2">{props.brand}</div>
      </>
    );

  return (
    <ShellFrame
      sidebarIdentity={sideIdentity}
      variant={variant}
      canvasMode={props.canvasMode}
      topBanner={props.topBanner}
      aside={
        <SidebarShell collapsed={collapsed} variant={variant}>
          <SidebarBody
            {...bodyProps}
            collapsed={collapsed}
            onSelectItem={() => undefined}
            header={sideIdentity?<div className="flex items-center justify-between px-1 pt-4">
              {props.brand}{collapseBtn}
            </div>:props.sidebarHeader?.({ collapsed })}
            footer={sideIdentity?<div className="[&>div]:flex-wrap">{props.topbarTrailing}</div>:props.sidebarFooter?.({ collapsed })}
          />
        </SidebarShell>
      }
      topbar={
        <Topbar
          variant={variant}
          collapsed={collapsed}
          {...searchProps}
          identity={identity}
          leading={props.topbarLeading}
          trailing={props.topbarTrailing}
        />
      }
    >
      {props.children}
    </ShellFrame>
  );
}
