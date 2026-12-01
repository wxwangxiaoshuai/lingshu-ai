import { useMemo, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { Bell, HelpCircle, LogOut } from 'lucide-react';
import { hasAnyPermission } from '@lingshu/shared/permissions';
import {
  AppShell,
  BrandLogo,
  ErrorPage,
  Popover,
  StatusBadge,
  toast,
  type AppShellNavGroup,
} from '@lingshu/ui';
import { MERCHANT_PRIMARY_ROUTES } from '../router/routes';
import { MERCHANT_ROLE_LABELS, useMerchantSession } from '../session/merchant-session';
import { PlanLedgerSummaryCard } from './PlanLedgerSummaryCard';
import { StoreSwitcher } from './StoreSwitcher';

export function MerchantAppShell() {
  const { status, user, tenant, pendingApprovalCount, logout } = useMerchantSession();
  const location = useLocation();
  const navigate = useNavigate();
  const [userMenuOpen, setUserMenuOpen] = useState(false);

  const navGroups = useMemo<readonly AppShellNavGroup[]>(() => {
    if (!user) return [];
    const items = MERCHANT_PRIMARY_ROUTES.filter((route) =>
      hasAnyPermission(user.role, route.requiredPermissions),
    ).map((route) => {
      const locked = Boolean(
        route.entitlementKey &&
          tenant &&
          !tenant.entitlementKeys.includes(route.entitlementKey),
      );
      return {
        id: route.id,
        label: route.label,
        path: route.path,
        icon: route.icon,
        badge: route.showApprovalBadge && pendingApprovalCount > 0 ? pendingApprovalCount : undefined,
        badgeTone: 'orange' as const,
        locked,
        lockHint: locked ? '需升级套餐开通' : undefined,
      };
    });
    return [{ id: 'merchant-primary', items }];
  }, [user, tenant, pendingApprovalCount]);

  const currentPrimary = MERCHANT_PRIMARY_ROUTES.find(
    (route) => location.pathname === route.path || location.pathname.startsWith(`${route.path}/`),
  );
  const canvasMode = currentPrimary?.canvasMode ?? 'standard';

  const brand = (
    <Link to="/workbench" aria-label="灵枢 AI 首页" className="flex items-center">
      <BrandLogo size="sm" />
    </Link>
  );

  const avatarInitial = user?.name.slice(0, 1) ?? '商';

  const headerActions = (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        aria-label="消息通知"
        onClick={() => toast.info('消息通知中心即将上线')}
        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-content-muted transition-colors hover:bg-surface-hover hover:text-content"
      >
        <Bell className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="帮助中心"
        onClick={() => toast.info('帮助文档与新手引导即将上线')}
        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-content-muted transition-colors hover:bg-surface-hover hover:text-content"
      >
        <HelpCircle className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
      </button>
      {user ? (
        <Popover
          open={userMenuOpen}
          onOpenChange={setUserMenuOpen}
          align="end"
          contentClassName="w-52"
          trigger={
            <button
              type="button"
              aria-label={`账号菜单：${user.name}`}
              className="ml-1 inline-flex h-8 items-center gap-2 rounded-lg px-2 text-label font-medium text-content transition-colors hover:bg-surface-hover"
            >
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-surface-selected text-label font-semibold text-brand-action">
                {avatarInitial}
              </span>
              <span className="hidden max-w-24 truncate sm:inline">{user.name}</span>
            </button>
          }
        >
          <div className="space-y-2 p-1">
            <div className="space-y-1 border-b border-hairline px-2 pb-2">
              <div className="truncate text-body font-semibold text-content">{user.name}</div>
              <div className="flex items-center gap-1.5">
                <StatusBadge tone="blue">{MERCHANT_ROLE_LABELS[user.role]}</StatusBadge>
              </div>
              {tenant ? (
                <div className="truncate text-label text-content-muted">{tenant.name}</div>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => {
                setUserMenuOpen(false);
                void logout();
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-label font-medium text-danger transition-colors hover:bg-danger-subtle"
            >
              <LogOut className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              <span>退出登录</span>
            </button>
          </div>
        </Popover>
      ) : null}
    </div>
  );

  if (status === 'unauthenticated') {
    const redirect = encodeURIComponent(`${location.pathname}${location.search}`);
    return (
      <ErrorPage
        variant="401"
        fullPage
        onPrimaryAction={() => void navigate(`/login?redirect=${redirect}`, { replace: true })}
        onSecondaryAction={() => void navigate('/workbench', { replace: true })}
      />
    );
  }

  return (
    <AppShell
      sidebarVariant="merchant"
      storageKey="ls.merchant.sidebar.collapsed"
      navAriaLabel="商家端主导航"
      brand={brand}
      searchPlaceholder="搜索客户、任务、内容…"
      onSearchTrigger={() => toast.info('全局搜索功能即将上线')}
      headerActions={headerActions}
      navGroups={navGroups}
      activePath={location.pathname}
      canvasMode={canvasMode}
      sidebarHeader={({ collapsed }) => <StoreSwitcher collapsed={collapsed} />}
      sidebarFooter={({ collapsed }) => <PlanLedgerSummaryCard collapsed={collapsed} />}
      renderNavLink={({ item, active, onSelect, className, children }) => (
        <Link
          to={item.path}
          aria-current={active ? 'page' : undefined}
          aria-label={item.label}
          className={className}
          onClick={onSelect}
        >
          {children}
        </Link>
      )}
    >
      <Outlet />
    </AppShell>
  );
}
