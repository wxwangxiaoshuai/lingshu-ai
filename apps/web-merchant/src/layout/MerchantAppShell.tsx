import { useEffect, useMemo, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { Bell, HelpCircle } from 'lucide-react';
import {
  AppShell,
  AuthRedirectingView,
  BrandMark,
  DismissibleNoticeBar,
  Button,
  Text,
  TopBanner,
  toast,
  type AppShellNavGroup,
} from '@lingshu/ui';
import { KybGateModal } from '../components/KybGateModal';
import { MERCHANT_PRIMARY_ROUTES } from '../router/routes';
import { useMerchantSession } from '../session/merchant-session';
import { buildMerchantNav } from './merchant-nav';
import { StoreSwitcher } from './StoreSwitcher';
import { UserMenu } from './UserMenu';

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
  const { status, user, tenant, pendingApprovalCount } = useMerchantSession();
  const location = useLocation();
  const navigate = useNavigate();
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

  const nav = useMemo(
    () =>
      user
        ? buildMerchantNav({ role: user.role, tenant, pendingApprovalCount })
        : { groups: [] as readonly AppShellNavGroup[], footerGroup: undefined },
    [user, tenant, pendingApprovalCount],
  );

  const currentPrimary = MERCHANT_PRIMARY_ROUTES.find(
    (route) => location.pathname === route.path || location.pathname.startsWith(`${route.path}/`),
  );
  const canvasMode = currentPrimary?.canvasMode ?? 'standard';

  const brand = (
    <Link to="/workbench" aria-label="灵枢 AI 首页" className="flex items-center gap-2">
      <BrandMark size={28} title="" />
      <Text weight="semibold">灵枢 AI</Text>
    </Link>
  );

  const topbarTrailing = (
    <div className="flex items-center gap-1.5">
      <StoreSwitcher />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="消息通知"
        onClick={() => toast.info('消息通知中心即将上线')}
      >
        <Bell className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="帮助中心"
        onClick={() => toast.info('帮助文档与新手引导即将上线')}
      >
        <HelpCircle className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
      </Button>
      <UserMenu />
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
        topbarTrailing={topbarTrailing}
        navGroups={nav.groups}
        footerGroup={nav.footerGroup}
        activePath={location.pathname}
        canvasMode={canvasMode}
        topBanner={
          isTenantFrozen ? <TopBanner tone="error" message={frozenBannerMessage} /> : undefined
        }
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
        {showUnverifiedWelfareBanner ? (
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
