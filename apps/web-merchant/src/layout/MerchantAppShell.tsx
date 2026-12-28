import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { Bell, ChevronRight, HelpCircle } from 'lucide-react';
import {
  AppShell,
  AuthRedirectingView,
  BrandLogo,
  Button,
  CommandPalette,
  Divider,
  Icon,
  Popover,
  Surface,
  Text,
  TopBanner,
  type AppShellNavGroup,
  type CommandGroupData,
} from '@lingshu/ui';
import { registerMerchantForbiddenHandler } from '../api-client';
import { KybGateModal } from '../components/KybGateModal';
import { EnterpriseAdvisorModal } from '../pages/billing/EnterpriseAdvisorModal';
import { MERCHANT_PRIMARY_ROUTES } from '../router/routes';
import { useMerchantSession } from '../session/merchant-session';
import { buildMerchantNav } from './merchant-nav';
import { MerchantTopbarSlotProvider } from './merchant-topbar-context';
import { WorkbenchTextContext } from '../session/workbench-text';
import { StoreSwitcher } from './StoreSwitcher';
import { resolveMerchantTopBanner } from './subscription-banner';
import { UserMenu } from './UserMenu';

/** 顶栏通知弹层：对齐 merchant-shell.js 居中图标空态 + 跳转审批中心 */
function ShellNotificationPopover(props: { canOpenApprovals: boolean; onOpenApprovals: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      side="bottom"
      contentClassName="w-72 p-2.5"
      trigger={
        <Button type="button" variant="ghost" size="icon" aria-label="消息通知">
          <Bell className="h-[18px] w-[18px]" strokeWidth={1.75} aria-hidden="true" />
        </Button>
      }
    >
      <div className="space-y-2">
        <Text as="div" weight="semibold" className="px-2 py-1">消息通知</Text>
        <div className="flex flex-col items-center gap-1.5 py-4 text-center">
          <Surface tone="selected" radius="full" className="flex size-11 items-center justify-center">
            <Icon tone="brand"><Bell className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" /></Icon>
          </Surface>
          <Text as="div" weight="semibold">暂无新消息</Text>
          <Text as="div" size="label" tone="muted">待确认的经营操作可在审批中心查看</Text>
        </div>
        {props.canOpenApprovals ? (
          <>
            <Divider />
            <Button
              type="button"
              variant="text"
              size="sm"
              className="h-auto w-full justify-between px-2.5 py-2"
              onClick={() => {
                setOpen(false);
                props.onOpenApprovals();
              }}
            >
              <span>审批中心</span>
              <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            </Button>
          </>
        ) : null}
      </div>
    </Popover>
  );
}

/** 顶栏帮助弹层：对齐 merchant-shell.js 简短引导 + 跳转总管家 */
function ShellHelpPopover(props: { canOpenWorkbench: boolean; onOpenWorkbench: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      side="bottom"
      contentClassName="w-72 p-2.5"
      trigger={
        <Button type="button" variant="ghost" size="icon" aria-label="使用帮助">
          <HelpCircle className="h-[18px] w-[18px]" strokeWidth={1.75} aria-hidden="true" />
        </Button>
      }
    >
      <div className="space-y-2">
        <Text as="div" weight="semibold" className="px-2 py-1">使用帮助</Text>
        <Text as="p" size="label" tone="muted" className="px-2 leading-relaxed">
          按 Ctrl K 搜索功能，或在总管家里说出经营目标。点击标题旁的历史图标可找回对话。
        </Text>
        {props.canOpenWorkbench ? (
          <Button
            type="button"
            variant="text"
            size="sm"
            className="h-auto w-full justify-between px-2.5 py-2"
            onClick={() => {
              setOpen(false);
              props.onOpenWorkbench();
            }}
          >
            <span>AI 经营总管家</span>
            <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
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
  const [topbarSlot, setTopbarSlot] = useState<ReactNode | null>(null);
  const topbarSlotCtx = useMemo(() => ({ setSlot: setTopbarSlot }), []);
  const workbenchText = useMemo(() => new Map<string, string>(), [tenant?.id, user?.id]);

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
    <Link to="/workbench" aria-label="畅营家首页" className="flex items-center gap-2">
      <BrandLogo compactOnMobile />
    </Link>
  );

  const isSettingsRoute = location.pathname.startsWith('/settings');
  const defaultWhereLabel = isSettingsRoute ? '企业设置' : '商家工作台';
  const topbarLeading = topbarSlot ?? (
    <Text weight="semibold" className="whitespace-nowrap max-sm:hidden">{defaultWhereLabel}</Text>
  );

  const topbarTrailing = (
    <div className="flex items-center gap-1">
      <StoreSwitcher />
      <ShellNotificationPopover
        canOpenApprovals={canOpenApprovals}
        onOpenApprovals={() => void navigate('/approvals')}
      />
      <ShellHelpPopover
        canOpenWorkbench={canOpenWorkbench}
        onOpenWorkbench={() => void navigate('/workbench')}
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
    <MerchantTopbarSlotProvider value={topbarSlotCtx}>
      <AppShell
        sidebarVariant="merchant"
        sidebarIdentity={location.pathname==='/assets'}
        storageKey="ls.merchant.sidebar.collapsed"
        navAriaLabel="商家端主导航"
        brand={brand}
        searchPlaceholder="搜索任务、员工、功能…"
        onSearchTrigger={() => setCommandOpen(true)}
        topbarLeading={topbarLeading}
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
              appearance={resolvedBanner.kind === 'risk_frozen' || resolvedBanner.kind === 'frozen_readonly'
                ? 'frozen' : resolvedBanner.kind === 'grace_period' ? 'renewal' : 'default'}
              message={resolvedBanner.message}
              onDismiss={
                resolvedBanner.dismissible ? () => setTrialBannerDismissed(true) : undefined
              }
              action={
                resolvedBanner.actionLabel && resolvedBanner.actionTarget ? (
                  <Button
                    type="button"
                    size="sm"
                    variant={resolvedBanner.kind === 'grace_period' ? 'link' : resolvedBanner.tone === 'info' ? 'primary' : 'secondary'}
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
        <WorkbenchTextContext.Provider value={workbenchText}>
          <Outlet />
        </WorkbenchTextContext.Provider>
      </AppShell>
      <KybGateModal />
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
    </MerchantTopbarSlotProvider>
  );
}
