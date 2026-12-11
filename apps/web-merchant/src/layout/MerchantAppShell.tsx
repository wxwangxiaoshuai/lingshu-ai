import { useEffect, useMemo, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { Bell, HelpCircle } from 'lucide-react';
import {
  AppShell,
  AuthRedirectingView,
  BrandMark,
  Button,
  CommandPalette,
  Text,
  TopBanner,
  toast,
  type AppShellNavGroup,
  type CommandGroupData,
} from '@lingshu/ui';
import { registerMerchantForbiddenHandler } from '../api-client';
import { KybGateDrawer } from '../components/KybGateDrawer';
import { EnterpriseAdvisorModal } from '../pages/billing/EnterpriseAdvisorModal';
import { MERCHANT_PRIMARY_ROUTES } from '../router/routes';
import { useMerchantSession } from '../session/merchant-session';
import { buildMerchantNav } from './merchant-nav';
import { StoreSwitcher } from './StoreSwitcher';
import { resolveMerchantTopBanner } from './subscription-banner';
import { UserMenu } from './UserMenu';

export function MerchantAppShell() {
  const { status, user, tenant, subscriptionView, pendingApprovalCount } = useMerchantSession();
  const location = useLocation();
  const navigate = useNavigate();
  const [trialBannerDismissed, setTrialBannerDismissed] = useState(false);
  const [advisorOpen, setAdvisorOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const resolvedBanner = useMemo(() => {
    if (status !== 'authenticated') return null;
    const banner = resolveMerchantTopBanner({
      tenantIsFrozen: Boolean(tenant?.isFrozen),
      tenantFrozenReason: tenant?.frozenReason,
      view: subscriptionView,
    });
    if (banner?.kind === 'trial_expiring' && trialBannerDismissed) {
      return null;
    }
    return banner;
  }, [status, tenant?.isFrozen, tenant?.frozenReason, subscriptionView, trialBannerDismissed]);

  function handleBannerAction(target: 'pricing' | 'renewal' | 'advisor') {
    if (target === 'advisor') {
      setAdvisorOpen(true);
      return;
    }
    void navigate(`/settings/billing?action=${target}`);
  }

  const nav = useMemo(
    () =>
      user
        ? buildMerchantNav({ role: user.role, tenant, pendingApprovalCount })
        : { groups: [] as readonly AppShellNavGroup[], footerGroup: undefined },
    [user, tenant, pendingApprovalCount],
  );

  const commandGroups = useMemo<readonly CommandGroupData[]>(() => {
    const navItems = [...nav.groups, ...(nav.footerGroup ? [nav.footerGroup] : [])].flatMap((g) =>
      g.items.map((item) => ({
        id: item.path,
        label: item.label,
        hint: g.title,
      })),
    );
    return [
      {
        heading: '数字员工与能力快捷入口',
        items: [
          { id: '/agents?tab=agents', label: '数字员工', hint: '浏览专家并一键干活', keywords: ['数字员工', '专家', 'agents'] },
          { id: '/agents?tab=skills', label: '技能库', hint: '官方、行业与门店自建技能', keywords: ['技能', 'skills'] },
          { id: '/agents?tab=connectors', label: '连接器', hint: '官方连接器授权与自定义接入', keywords: ['连接器', '外部系统', 'connectors'] },
        ],
      },
      { heading: '主导航', items: navItems },
    ];
  }, [nav]);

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

  useEffect(() => {
    registerMerchantForbiddenHandler(() => {
      if (location.pathname === '/forbidden') return;
      void navigate('/forbidden', { replace: true });
    });
    return () => registerMerchantForbiddenHandler(null);
  }, [location.pathname, navigate]);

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
        searchPlaceholder="搜索数字员工、技能、连接器…"
        onSearchTrigger={() => setCommandOpen(true)}
        topbarTrailing={topbarTrailing}
        navGroups={nav.groups}
        footerGroup={nav.footerGroup}
        activePath={location.pathname}
        canvasMode={canvasMode}
        topBanner={
          resolvedBanner ? (
            <TopBanner
              tone={resolvedBanner.tone}
              message={resolvedBanner.message}
              onDismiss={
                resolvedBanner.dismissible ? () => setTrialBannerDismissed(true) : undefined
              }
              action={
                resolvedBanner.actionLabel && resolvedBanner.actionTarget ? (
                  <Button
                    type="button"
                    size="sm"
                    variant={resolvedBanner.tone === 'info' ? 'primary' : 'secondary'}
                    onClick={() => handleBannerAction(resolvedBanner.actionTarget!)}
                  >
                    {resolvedBanner.actionLabel}
                  </Button>
                ) : undefined
              }
            />
          ) : undefined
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
        <Outlet />
      </AppShell>
      <KybGateDrawer />
      <EnterpriseAdvisorModal open={advisorOpen} onOpenChange={setAdvisorOpen} />
      <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        groups={commandGroups}
        placeholder="搜索数字员工、技能、连接器或功能页…"
        onSelect={(targetPath) => {
          setCommandOpen(false);
          void navigate(targetPath);
        }}
      />
    </>
  );
}
