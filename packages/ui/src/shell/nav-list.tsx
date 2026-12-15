import { ChevronRight, Lock, MoreHorizontal } from 'lucide-react';
import { useState } from 'react';
import { Popover, Tooltip } from '../overlays.js';
import type { AppShellComingSoonMenu, AppShellNavGroup, AppShellNavItem, RenderNavLink } from './types.js';
import { BADGE_TONE_CLS, isNavItemActive } from './utils.js';

export interface NavListProps {
  navAriaLabel: string;
  variant?: 'merchant' | 'admin';
  groups: readonly AppShellNavGroup[];
  /** 可选：收敛未上线模块的弹出菜单，紧跟在主导航分组之后 */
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
      <div className={`min-h-0 flex-1 overflow-y-auto py-1.5 ${collapsed ? 'px-2' : 'px-3'}`}>
        <div className={props.variant === 'merchant' ? 'space-y-4' : 'space-y-4'}>
          {visibleGroups.map((group, groupIndex) => (
            <div key={group.id} className="space-y-1">
              {group.title ? (
                collapsed ? (
                  groupIndex > 0 ? <div className="mx-2 my-2 border-t border-outline/70" aria-hidden="true" /> : null
                ) : (
                  <div className="px-3 pb-1 pt-1 text-label font-medium text-content-subtle">{group.title}</div>
                )
              ) : null}
              <ul className="space-y-1">
                {group.items.map((item) => (
                  <NavListItem key={item.id} item={item} {...props} />
                ))}
                {hasComingSoon && comingSoonMenu && groupIndex === visibleGroups.length - 1 ? (
                  <li>
                    <ComingSoonNavTrigger
                      menu={comingSoonMenu}
                      activePath={props.activePath}
                      collapsed={collapsed}
                      variant={props.variant}
                      renderNavLink={props.renderNavLink}
                      onSelectItem={props.onSelectItem}
                    />
                  </li>
                ) : null}
              </ul>
            </div>
          ))}
          {visibleGroups.length === 0 && hasComingSoon && comingSoonMenu ? (
            <ul className="space-y-1">
              <li>
                <ComingSoonNavTrigger
                  menu={comingSoonMenu}
                  activePath={props.activePath}
                  collapsed={collapsed}
                  variant={props.variant}
                  renderNavLink={props.renderNavLink}
                  onSelectItem={props.onSelectItem}
                />
              </li>
            </ul>
          ) : null}
        </div>
      </div>
      {hasFooterItems && footerGroup ? (
        <div className={`shrink-0 border-t border-outline/60 py-2 ${collapsed ? 'px-2' : 'px-3'}`}>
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
  readonly variant?: 'merchant' | 'admin';
  readonly renderNavLink: RenderNavLink;
  readonly onSelectItem: () => void;
}) {
  const { menu, activePath, collapsed, variant, renderNavLink, onSelectItem } = props;
  const [open, setOpen] = useState(false);
  const anyActive = menu.items.some((item) => isNavItemActive(activePath, item.path));
  const isMerchant = variant === 'merchant';

  const triggerBtn = (
    <button
      type="button"
      aria-label={collapsed ? `${menu.label}（${menu.items.length} 项）` : undefined}
      className={[
        'group flex items-center text-body font-medium transition-[background-color,color,box-shadow] duration-fast focus-visible:outline-2 focus-visible:outline-focus',
        isMerchant ? 'rounded-lg' : 'rounded-md',
        collapsed
          ? isMerchant
            ? 'mx-auto h-[42px] w-[42px] justify-center px-0'
            : 'mx-auto h-9 w-9 justify-center px-0'
          : isMerchant
            ? 'min-h-[42px] w-full gap-3 px-3 text-left'
            : 'h-9 w-full gap-2.5 px-3 text-left',
        anyActive
          ? isMerchant
            ? 'nav-merchant-active font-semibold'
            : 'bg-brand-subtle font-medium text-brand-action'
          : isMerchant ? 'merchant-nav' : 'text-content-muted hover:bg-surface/75 hover:text-brand-action',
      ].join(' ')}
    >
      <MoreHorizontal
        className={`h-[19px] w-[19px] shrink-0 transition-colors ${anyActive ? 'text-brand' : isMerchant ? 'text-brand-action/80 group-hover:text-brand' : 'text-content-subtle group-hover:text-brand'}`}
        strokeWidth={1.75}
        aria-hidden="true"
      />
      {collapsed ? null : (
        <>
          <span className="min-w-0 flex-1 truncate">{menu.label}</span>
          <ChevronRight
            className="h-3.5 w-3.5 shrink-0 text-content-subtle transition-transform group-hover:text-brand-action"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </>
      )}
    </button>
  );

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="right"
      align="end"
      contentClassName="w-[272px] p-2"
      tooltip={collapsed ? menu.label : undefined}
      tooltipSide="right"
      trigger={triggerBtn}
    >
      <div className="px-2.5 py-1.5 text-body font-semibold text-content">{menu.label}</div>
      <ul className="space-y-0.5" role="list">
        {menu.items.map((item) => {
          const active = isNavItemActive(activePath, item.path);
          const itemClass = [
            'flex items-center gap-2.5 rounded-md px-2.5 py-2 text-body transition-colors duration-fast',
            active
              ? 'bg-brand-subtle font-semibold text-brand-action'
              : 'text-content hover:bg-brand-subtle/70 hover:text-brand-action',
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
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{item.label}</span>
                      {item.description ? (
                        <span className="block truncate text-label text-content-muted">{item.description}</span>
                      ) : null}
                    </span>
                  </>
                ),
              })}
            </li>
          );
        })}
      </ul>
    </Popover>
  );
}

function NavListItem(props: NavListProps & { item: AppShellNavItem }) {
  const { item, collapsed, variant } = props;
  const active = isNavItemActive(props.activePath, item.path);
  const isMerchant = variant === 'merchant';

  const stateClass = active
    ? isMerchant
      ? 'nav-merchant-active font-semibold'
      : 'bg-brand-subtle font-medium text-brand-action'
    : isMerchant
      ? 'merchant-nav'
      : 'text-content-muted hover:bg-brand-subtle/70 hover:text-brand-action';

  const linkClass = [
    'group relative flex items-center text-body font-medium transition-[background-color,color,box-shadow] duration-fast',
    isMerchant ? 'rounded-lg' : 'rounded-md',
    collapsed
      ? isMerchant
        ? 'mx-auto h-[42px] w-[42px] justify-center px-0'
        : 'mx-auto h-9 w-9 justify-center px-0'
      : isMerchant
        ? 'min-h-[42px] gap-3 px-3'
        : 'h-9 gap-2.5 px-3',
    stateClass,
  ].join(' ');

  const iconToneClass = active ? 'text-brand' : isMerchant ? 'text-brand-action/80 group-hover:text-brand' : 'text-content-subtle group-hover:text-brand';

  const content = (
    <>
      <span className={`flex shrink-0 items-center justify-center transition-colors ${iconToneClass}`} aria-hidden="true">
        {item.icon}
      </span>
      {collapsed ? null : (
        <>
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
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
