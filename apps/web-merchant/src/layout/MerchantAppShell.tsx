import { useEffect, useMemo, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { Bell, HelpCircle, LogOut } from 'lucide-react';
import { hasAnyPermission } from '@lingshu/shared/permissions';
import {
  AppShell,
  AuthRedirectingView,
  BrandLogo,
  DismissibleNoticeBar,
  Popover,
  StatusBadge,
  TopBanner,
  toast,
  type AppShellNavGroup,
} from '@lingshu/ui';
import { KybGateModal } from '../components/KybGateModal';
import { MERCHANT_PRIMARY_ROUTES } from '../router/routes';
import { MERCHANT_ROLE_LABELS, useMerchantSession } from '../session/merchant-session';
import { PlanLedgerSummaryCard } from './PlanLedgerSummaryCard';
import { StoreSwitcher } from './StoreSwitcher';

function getBannerDismissKey(tenantId: string): string {
  return `ls.merchant.kybBannerDismissed.${tenantId}`;
}

function readBannerDismissed(tenantId: string | undefined): boolean {
  if (!tenantId) return false;
  try {
    return globalThis.localStorage?.getItem(getBannerDismissKey(tenantId)) === '1';
  } catch {
    return false;
  }
}

export function MerchantAppShell() {
  const { status, user, tenant, pendingApprovalCount, logout } = useMerchantSession();
  const location = useLocation();
  const navigate = useNavigate();
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [dismissedTenantId, setDismissedTenantId] = useState<string | null>(null);

  const isTenantFrozen =
    status === 'authenticated' &&
    Boolean(tenant?.isFrozen || tenant?.status === 'FROZEN_READONLY');

  const frozenBannerMessage = tenant?.frozenReason
    ? `当前企业账号已被平台风控冻结（原因：${tenant.frozenReason}），仅支持只读查看，请联系平台客服处理。`
    : '当前企业账号已被平台风控冻结，仅支持只读查看，请联系平台客服处理。';

  const showUnverifiedWelfareBanner =
    !isTenantFrozen &&
    status === 'authenticated' &&
    user?.role === 'tenant_owner' &&
    tenant?.status === 'UNVERIFIED' &&
    dismissedTenantId !== tenant.id &&
    !readBannerDismissed(tenant.id);

  const handleDismissBanner = () => {
    if (!tenant) return;
    try {
      globalThis.localStorage?.setItem(getBannerDismissKey(tenant.id), '1');
    } catch {
      // 隐私模式降级
    }
    setDismissedTenantId(tenant.id);
  };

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
                void logout().then(() => navigate('/login', { replace: true }));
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

  const shouldAutoRedirect = status === 'unauthenticated';
  const loginTargetUrl = useMemo(() => {
    const redirect = encodeURIComponent(`${location.pathname}${location.search}`);
    return `/login?redirect=${redirect}`;
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (!shouldAutoRedirect) return;
    void navigate(loginTargetUrl, { replace: true });
  }, [shouldAutoRedirect, loginTargetUrl, navigate]);

  if (shouldAutoRedirect) {
    return <AuthRedirectingView message="当前尚未登录或会话已失效，正在前往登录页…" />;
  }

  return (
    <>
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
        {isTenantFrozen ? (
          <TopBanner tone="error" message={frozenBannerMessage} />
        ) : showUnverifiedWelfareBanner ? (
          <DismissibleNoticeBar
            badge="新用户专享"
            message="9.9 元完成企业认证立返 50 元算力积分，并可随时开通 AI 外呼与直播能力。"
            actionLabel="了解认证福利"
            onAction={() => void navigate('/settings/kyb')}
            dismissAriaLabel="关闭认证福利提示"
            onDismiss={handleDismissBanner}
          />
        ) : null}
        <Outlet />
      </AppShell>
      <KybGateModal />
    </>
  );
}
