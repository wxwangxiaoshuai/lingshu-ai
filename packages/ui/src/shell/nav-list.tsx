import { ChevronRight, Clock, Lock } from 'lucide-react';
import { useState } from 'react';
import { Popover, Tooltip } from '../overlays.js';
import type { AppShellComingSoonMenu, AppShellNavGroup, AppShellNavItem, RenderNavLink } from './types.js';
import { BADGE_TONE_CLS, isNavItemActive } from './utils.js';

export interface NavListProps {
  navAriaLabel: string;
  groups: readonly AppShellNavGroup[];
  /** 可选：收敛未上线模块的弹出菜单，位于滚动区下方、footerGroup 上方 */
  comingSoonMenu?: AppShellComingSoonMenu;
  /** 沉底固定分组（如设置），不显示多余分组标题 */
  footerGroup?: AppShellNavGroup;
  activePath: string;
  renderNavLink: RenderNavLink;
  collapsed: boolean;
  onSelectItem: () => void;
}

function hasBadge(item: AppShellNavItem): boolean {
  return (
    item.badge !== undefined &&
    item.badge !== '' &&
    (typeof item.badge !== 'number' || item.badge > 0)
  );
}

/** 文字导航列表：sidebar 布局与窄屏抽屉共用 */
export function NavList(props: NavListProps) {
  const { collapsed, footerGroup, comingSoonMenu } = props;
  const visibleGroups = props.groups.filter((group) => group.items.length > 0);
  const hasComingSoon = Boolean(comingSoonMenu && comingSoonMenu.items.length > 0);
  const hasFooterItems = Boolean(footerGroup && footerGroup.items.length > 0);

  return (
    <nav
      aria-label={props.navAriaLabel}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className={`min-h-0 flex-1 overflow-y-auto py-2 ${collapsed ? 'px-2' : 'px-3'}`}>
        <div className="space-y-5">
          {visibleGroups.map((group, groupIndex) => (
            <div key={group.id} className="space-y-1">
              {group.title ? (
                collapsed ? (
                  groupIndex > 0 ? <div className="mx-2 my-2 border-t border-outline/70" aria-hidden="true" /> : null
                ) : (
                  <div className="px-3 pb-1 text-label font-medium tracking-wide text-content-subtle">{group.title}</div>
                )
              ) : null}
              <ul className="space-y-1">
                {group.items.map((item) => (
                  <NavListItem key={item.id} item={item} {...props} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
      {hasComingSoon && comingSoonMenu ? (
        <ComingSoonNavTrigger
          menu={comingSoonMenu}
          activePath={props.activePath}
          collapsed={collapsed}
          renderNavLink={props.renderNavLink}
          onSelectItem={props.onSelectItem}
        />
      ) : null}
      {hasFooterItems && footerGroup ? (
        <div className={`shrink-0 border-t border-outline/60 py-2.5 ${collapsed ? 'px-2' : 'px-3'}`}>
          <ul className="space-y-1">
            {footerGroup.items.map((item) => (
              <NavListItem key={item.id} item={item} {...props} />
            ))}
          </ul>
        </div>
      ) : null}
    </nav>
  );
}

/** 侧栏「即将上线」收敛菜单触发器：桌面折叠态直接复用 Popover 内置 tooltip，窄屏点击子项后自动收起抽屉 */
function ComingSoonNavTrigger(props: {
  readonly menu: AppShellComingSoonMenu;
  readonly activePath: string;
  readonly collapsed: boolean;
  readonly renderNavLink: RenderNavLink;
  readonly onSelectItem: () => void;
}) {
  const { menu, activePath, collapsed, renderNavLink, onSelectItem } = props;
  const [open, setOpen] = useState(false);
  const anyActive = menu.items.some((item) => isNavItemActive(activePath, item.path));

  const triggerBtn = (
    <button
      type="button"
      aria-label={collapsed ? `${menu.label}（${menu.items.length} 项）` : undefined}
      className={[
        'group flex items-center rounded-md text-body transition-[background-color,color,box-shadow] duration-fast focus-visible:outline-2 focus-visible:outline-focus',
        collapsed ? 'mx-auto h-9 w-9 justify-center px-0' : 'h-9 w-full gap-2.5 px-3 text-left',
        anyActive
          ? 'bg-surface font-semibold text-brand-action shadow-xs ring-1 ring-outline/60'
          : 'text-content-muted hover:bg-surface/75 hover:text-content',
      ].join(' ')}
    >
      <Clock
        className={`h-4 w-4 shrink-0 transition-colors ${anyActive ? 'text-brand' : 'text-content-subtle group-hover:text-brand'}`}
        strokeWidth={1.75}
        aria-hidden="true"
      />
      {collapsed ? null : (
        <>
          <span className="min-w-0 flex-1 truncate">{menu.label}</span>
          <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-surface-subtle px-1.5 py-0.5 font-mono text-label font-medium leading-none text-content-subtle tabular-nums">
            {menu.items.length}
          </span>
          <ChevronRight
            className="h-3.5 w-3.5 shrink-0 text-content-subtle transition-transform group-hover:text-content"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </>
      )}
    </button>
  );

  return (
    <div className={`shrink-0 border-t border-outline/60 py-2 ${collapsed ? 'px-2' : 'px-3'}`}>
      <Popover
        open={open}
        onOpenChange={setOpen}
        side="right"
        align="end"
        contentClassName="w-56 p-1.5"
        tooltip={collapsed ? menu.label : undefined}
        tooltipSide="right"
        trigger={triggerBtn}
      >
        <div className="px-2.5 py-1.5 text-label font-medium text-content-subtle">{menu.label}</div>
        <ul className="space-y-0.5" role="list">
          {menu.items.map((item) => {
            const active = isNavItemActive(activePath, item.path);
            const itemClass = [
              'flex h-9 items-center gap-2.5 rounded-md px-2.5 text-body transition-colors duration-fast',
              active
                ? 'bg-surface-selected font-semibold text-brand-action'
                : 'text-content-muted hover:bg-surface-hover hover:text-content',
            ].join(' ');
            return (
              <li key={item.id}>
                {renderNavLink({
                  item,
                  active,
                  collapsed: false,
                  onSelect: () => {
                    setOpen(false);
                    onSelectItem();
                  },
                  className: itemClass,
                  children: (
                    <>
                      <span
                        className={`flex shrink-0 items-center justify-center ${active ? 'text-brand' : 'text-content-subtle'}`}
                        aria-hidden="true"
                      >
                        {item.icon}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      <span className="shrink-0 text-label text-content-subtle">即将上线</span>
                    </>
                  ),
                })}
              </li>
            );
          })}
        </ul>
      </Popover>
    </div>
  );
}

function NavListItem(props: NavListProps & { item: AppShellNavItem }) {
  const { item, collapsed } = props;
  const active = isNavItemActive(props.activePath, item.path);
  const featured = Boolean(item.featured);

  const stateClass = featured
    ? active
      ? 'bg-ai-solid font-semibold text-on-action shadow-brand'
      : 'ai-border font-medium text-content shadow-xs hover:shadow-card'
    : active
      ? 'bg-surface font-semibold text-brand-action shadow-xs ring-1 ring-outline/60'
      : 'text-content-muted hover:bg-surface/75 hover:text-content';

  const linkClass = [
    'group relative flex items-center rounded-md text-body transition-[background-color,color,box-shadow] duration-fast',
    collapsed ? 'mx-auto h-9 w-9 justify-center px-0' : 'h-9 gap-2.5 px-3',
    stateClass,
  ].join(' ');

  const iconToneClass = featured
    ? active
      ? 'text-on-action'
      : 'text-brand'
    : active
      ? 'text-brand'
      : 'text-content-subtle group-hover:text-brand';

  const content = (
    <>
      <span className={`flex shrink-0 items-center justify-center transition-colors ${iconToneClass}`} aria-hidden="true">
        {item.icon}
      </span>
      {collapsed ? null : (
        <>
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
          {featured && !item.locked && !hasBadge(item) ? (
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${active ? 'bg-on-action/90' : 'bg-accent'}`}
              aria-hidden="true"
            />
          ) : null}
          {item.locked ? (
            <Lock
              className="h-3.5 w-3.5 shrink-0 text-content-subtle"
              strokeWidth={1.75}
              aria-label={item.lockHint ?? '需升级套餐开通'}
            />
          ) : hasBadge(item) ? (
            <span
              className={`inline-flex min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 font-mono text-label font-medium leading-none tabular-nums ${BADGE_TONE_CLS[item.badgeTone ?? 'orange']}`}
            >
              {item.badge}
            </span>
          ) : null}
        </>
      )}
    </>
  );

  const link = props.renderNavLink({
    item,
    active,
    collapsed,
    onSelect: props.onSelectItem,
    className: linkClass,
    children: content,
  });

  return (
    <li>
      {collapsed ? (
        <Tooltip content={item.lockHint ? `${item.label}（${item.lockHint}）` : item.label}>{link}</Tooltip>
      ) : (
        link
      )}
    </li>
  );
}
