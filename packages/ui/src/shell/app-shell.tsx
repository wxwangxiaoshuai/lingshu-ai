import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useState } from 'react';
import { Tooltip } from '../overlays.js';
import { MobileDrawer } from './mobile-drawer.js';
import { ShellFrame } from './shell-frame.js';
import { SidebarBody, SidebarShell } from './sidebar-shell.js';
import { ThemeSwitcherButton } from './theme-preview-dock.js';
import { Topbar } from './topbar.js';
import type { AppShellProps } from './types.js';
import { readStoredCollapsed, useSearchShortcut, writeStoredCollapsed } from './utils.js';

/** 壳层门面：侧栏布局，保留 Skip Link、⌘K、窄屏抽屉能力 */
export function AppShell(props: AppShellProps) {
  const [collapsed, setCollapsed] = useState<boolean>(() => readStoredCollapsed(props.storageKey));
  useSearchShortcut(props.onSearchTrigger);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      writeStoredCollapsed(props.storageKey, !prev);
      return !prev;
    });
  };

  const trailing = props.topbarTrailing;
  const searchProps = { searchPlaceholder: props.searchPlaceholder, onSearchTrigger: props.onSearchTrigger };

  const bodyProps = {
    navAriaLabel: props.navAriaLabel,
    groups: props.navGroups,
    comingSoonMenu: props.comingSoonMenu,
    footerGroup: props.footerGroup,
    activePath: props.activePath,
    renderNavLink: props.renderNavLink,
  };
  return (
    <ShellFrame
      canvasMode={props.canvasMode}
      topBanner={props.topBanner}
      aside={
        <SidebarShell collapsed={collapsed} variant={props.sidebarVariant ?? 'admin'}>
          <SidebarBody
            {...bodyProps}
            collapsed={collapsed}
            onSelectItem={() => undefined}
            header={props.sidebarHeader?.({ collapsed })}
            footer={props.sidebarFooter?.({ collapsed })}
          />
        </SidebarShell>
      }
      topbar={
        <Topbar
          {...searchProps}
          trailing={
            <>
              <ThemeSwitcherButton />
              {trailing}
            </>
          }
          leading={
            <>
              <MobileDrawer navAriaLabel={props.navAriaLabel}>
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
              <div className="flex min-w-0 items-center gap-2">{props.brand}</div>
              <Tooltip content={collapsed ? '展开导航栏' : '收起导航栏'} side="bottom">
                <button
                  type="button"
                  aria-label={collapsed ? '展开导航栏' : '收起导航栏'}
                  aria-pressed={collapsed}
                  onClick={toggleCollapsed}
                  className="hidden h-8 w-8 items-center justify-center rounded-sm text-content-muted transition-colors hover:bg-surface-hover hover:text-content lg:inline-flex"
                >
                  {collapsed ? (
                    <PanelLeftOpen className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                  ) : (
                    <PanelLeftClose className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                  )}
                </button>
              </Tooltip>
              {props.topbarLeading}
            </>
          }
        />
      }
    >
      {props.children}
    </ShellFrame>
  );
}
