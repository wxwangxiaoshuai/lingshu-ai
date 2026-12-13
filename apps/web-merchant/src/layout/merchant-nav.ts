import { hasAnyPermission } from '@lingshu/shared/permissions';
import type { AppShellNavGroup, AppShellNavItem } from '@lingshu/ui';
import {
  MERCHANT_NAV_GROUPS,
  MERCHANT_PRIMARY_ROUTES,
  type MerchantNavRouteMeta,
} from '../router/routes';
import type { MerchantRole, MerchantTenantInfo } from '../session/merchant-session';

export interface MerchantNavInput {
  readonly role: MerchantRole;
  readonly tenant: Pick<MerchantTenantInfo, 'entitlementKeys'> | null;
  readonly pendingApprovalCount: number;
}

export interface MerchantNavResult {
  readonly groups: readonly AppShellNavGroup[];
  /** 固定在图标轨底部的设置分组（无任何可见入口时为 undefined） */
  readonly footerGroup?: AppShellNavGroup;
  /** 收敛至侧栏「即将上线」弹出菜单的未上线入口（仍受权限过滤） */
  readonly comingSoonItems: readonly AppShellNavItem[];
}

function toNavItem(route: MerchantNavRouteMeta, input: MerchantNavInput): AppShellNavItem {
  const locked = Boolean(
    route.entitlementKey && input.tenant && !input.tenant.entitlementKeys.includes(route.entitlementKey),
  );
  const badge =
    route.showApprovalBadge && input.pendingApprovalCount > 0
      ? input.pendingApprovalCount > 99
        ? '99+'
        : input.pendingApprovalCount
      : undefined;
  return {
    id: route.id,
    label: route.label,
    path: route.path,
    icon: route.icon,
    badge,
    badgeTone: 'orange',
    locked,
    lockHint: locked ? '需升级套餐开通' : undefined,
    description: route.comingSoon ? route.description : undefined,
    featured: route.id === 'workbench',
  };
}

/**
 * 按权限 / 权益把路由注册表映射为侧栏分组与「即将上线」收敛菜单（BR-06 / FR-02）：
 * - 无权限入口隐藏；无权益入口显示锁标；
 * - 未上线 4 项（comingSoon: true）不占主侧栏常驻位，收敛至「即将上线」弹出菜单；
 * - 分组内子入口全部不可见时整组隐藏。
 */
export function buildMerchantNav(input: MerchantNavInput): MerchantNavResult {
  const visibleRoutes = MERCHANT_PRIMARY_ROUTES.filter((route) =>
    hasAnyPermission(input.role, route.requiredPermissions),
  );
  const comingSoonItems = visibleRoutes
    .filter((route) => route.comingSoon)
    .map((route) => toNavItem(route, input));

  const activeRoutes = visibleRoutes.filter((route) => !route.comingSoon);
  const built = MERCHANT_NAV_GROUPS.map((group) => ({
    id: group.id,
    title: group.title,
    items: activeRoutes
      .filter((route) => route.group === group.id)
      .map((route) => toNavItem(route, input)),
  } satisfies AppShellNavGroup));

  const settings = built.find((group) => group.id === 'settings');
  const groups = built.filter((group) => group.id !== 'settings' && group.items.length > 0);
  return {
    groups,
    footerGroup: settings && settings.items.length > 0 ? settings : undefined,
    comingSoonItems,
  };
}
