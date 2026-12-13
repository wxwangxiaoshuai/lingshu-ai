import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { Bell, HelpCircle } from 'lucide-react';
import {
  AppShell,
  AuthRedirectingView,
  BrandMark,
  Button,
  CommandPalette,
  Popover,
  Text,
  TopBanner,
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

/** 顶栏图标的说明面板：写清现状和下一步，避免一点就消失的提示 */
function ShellNoticeButton(props: {
  label: string;
  icon: ReactNode;
  title: string;
  body: string;
  action?: { label: string; onSelect: () => void };
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      side="bottom"
      contentClassName="w-80"
      trigger={
        <Button type="button" variant="ghost" size="icon" aria-label={props.label}>
          {props.icon}
        </Button>
      }
    >
      <div className="space-y-2 p-1">
        <Text as="p" weight="semibold">{props.title}</Text>
        <Text as="p" size="label" tone="muted">{props.body}</Text>
        {props.action ? (
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => {
              setOpen(false);
              props.action?.onSelect();
            }}
          >
            {props.action.label}
          </Button>
        ) : null}
      </div>
    </Popover>
  );
}

export function MerchantAppShell() {
  const { status, user, tenant, subscriptionView, pendingApprovalCount } = useMerchantSession();
  const location = useLocation();
  const navigate = useNavigate();
  const [trialBannerDismissed, setTrialBannerDismissed] = useState(false);
  const [advisorOpen, setAdvisorOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);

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
        : {
            groups: [] as readonly AppShellNavGroup[],
            footerGroup: undefined,
            comingSoonItems: [],
          },
    [user, tenant, pendingApprovalCount],
  );
  const navPaths = [...nav.groups, ...(nav.footerGroup ? [nav.footerGroup] : [])].flatMap((group) =>
    group.items.map((item) => item.path),
  );
  const canOpenApprovals = navPaths.includes('/approvals');
  const canOpenWorkbench = navPaths.includes('/workbench');

  const commandGroups = useMemo<readonly CommandGroupData[]>(() => {
    const navItems = [...nav.groups, ...(nav.footerGroup ? [nav.footerGroup] : [])].flatMap((g) =>
      g.items.map((item) => ({
        id: item.path,
        label: item.label,
        hint: g.title,
      })),
    );
    const comingSoonSearchItems = nav.comingSoonItems.map((item) => ({
      id: item.path,
      label: item.label,
      hint: '即将上线',
    }));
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
      ...(comingSoonSearchItems.length > 0
        ? [{ heading: '即将上线', items: comingSoonSearchItems }]
        : []),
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
      <ShellNoticeButton
        label="消息通知"
        icon={<Bell className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />}
        title="消息通知"
        body={
          canOpenApprovals
            ? '任务完成和账户提醒会汇总在这里。需要你确认的经营动作，请到审批中心处理。'
            : '任务完成和账户提醒会汇总在这里。当前还没有新的站内消息。'
        }
        action={
          canOpenApprovals
            ? { label: '前往审批中心', onSelect: () => void navigate('/approvals') }
            : undefined
        }
      />
      <ShellNoticeButton
        label="帮助中心"
        icon={<HelpCircle className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />}
        title="帮助"
        body="使用指南还在整理。现在可以用顶部搜索找到数字员工、技能和功能页，或直接在经营总管家里说出目标。"
        action={
          canOpenWorkbench
            ? { label: '打开经营总管家', onSelect: () => void navigate('/workbench') }
            : undefined
        }
      />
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
        searchPlaceholder="搜索员工、技能、连接器…"
        onSearchTrigger={() => setCommandOpen(true)}
        topbarTrailing={topbarTrailing}
        navGroups={nav.groups}
        footerGroup={nav.footerGroup}
        comingSoonMenu={
          nav.comingSoonItems.length > 0
            ? { label: '即将上线', items: nav.comingSoonItems }
            : undefined
        }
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
        placeholder="搜索员工、技能、连接器或功能页…"
        onSelect={(targetPath) => {
          setCommandOpen(false);
          void navigate(targetPath);
        }}
      />
    </>
  );
}
