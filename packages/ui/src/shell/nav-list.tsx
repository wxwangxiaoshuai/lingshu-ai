import { Lock } from 'lucide-react';
import { Tooltip } from '../overlays.js';
import type { AppShellNavGroup, AppShellNavItem, RenderNavLink } from './types.js';
import { BADGE_TONE_CLS, isNavItemActive } from './utils.js';

export interface NavListProps {
  navAriaLabel: string;
  groups: readonly AppShellNavGroup[];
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
  const { collapsed, footerGroup } = props;
  const visibleGroups = props.groups.filter((group) => group.items.length > 0);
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
