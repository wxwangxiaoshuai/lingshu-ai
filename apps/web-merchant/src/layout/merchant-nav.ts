import { hasAnyPermission } from '@lingshu/shared/permissions';
import type { AppShellNavGroup, AppShellNavItem } from '@lingshu/ui';
import { MERCHANT_NAV_GROUPS, MERCHANT_PRIMARY_ROUTES } from '../router/routes';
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
}

/**
 * 按权限 / 权益把路由注册表映射为图标轨分组（BR-06）：
 * - 无权限入口隐藏；无权益入口显示锁标；
 * - 分组内子入口全部不可见时整组隐藏（由壳层按 items 为空判定）；
 * - 路径、名称、权限、权益一律来自注册表，这里不改动。
 */
export function buildMerchantNav(input: MerchantNavInput): MerchantNavResult {
  const built = MERCHANT_NAV_GROUPS.map((group) => {
    const items: AppShellNavItem[] = MERCHANT_PRIMARY_ROUTES.filter(
      (route) => route.group === group.id && hasAnyPermission(input.role, route.requiredPermissions),
    ).map((route) => {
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
        badgeTone: 'orange' as const,
        locked,
        lockHint: locked ? '需升级套餐开通' : undefined,
        featured: route.id === 'workbench',
      };
    });
    return { id: group.id, title: group.title, items } satisfies AppShellNavGroup;
  });

  const settings = built.find((group) => group.id === 'settings');
  const groups = built.filter((group) => group.id !== 'settings' && group.items.length > 0);
  return {
    groups,
    footerGroup: settings && settings.items.length > 0 ? settings : undefined,
  };
}
