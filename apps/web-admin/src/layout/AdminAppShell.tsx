import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { Bell, HelpCircle } from 'lucide-react';
import { hasAnyPermission } from '@lingshu/shared/permissions';
import {
  AppShell,
  AuthRedirectingView,
  BrandLogo,
  Button,
  CommandPalette,
  Divider,
  Popover,
  StatusBadge,
  Text,
  type AppShellNavGroup,
  type CommandGroupData,
} from '@lingshu/ui';
import { registerAdminForbiddenHandler } from '../api-client';
import { ADMIN_ALL_ROUTES, ADMIN_NAV_GROUPS } from '../router/routes';
import { useAdminSession } from '../session/admin-session';
import { AdminUserMenu } from './AdminUserMenu';

/** 顶栏图标的说明面板：说明现状和下一步，避免一点就消失的提示 */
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

export function AdminAppShell() {
  const { status, user } = useAdminSession();
  const location = useLocation();
  const navigate = useNavigate();
  const [commandOpen, setCommandOpen] = useState(false);

  const navGroups = useMemo<readonly AppShellNavGroup[]>(() => {
    if (!user) return [];
    return ADMIN_NAV_GROUPS.map((group) => ({
      id: group.id,
      title: group.title,
      items: group.items
        .filter((item) => hasAnyPermission(user.role, item.requiredPermissions))
        .map((item) => ({
          id: item.id,
          label: item.label,
          path: item.path,
          icon: item.icon,
        })),
    })).filter((group) => group.items.length > 0);
  }, [user]);

  const commandGroups = useMemo<readonly CommandGroupData[]>(() => {
    return navGroups.map((group) => ({
      heading: group.title ?? '概览',
      items: group.items.map((item) => {
        const route = ADMIN_ALL_ROUTES.find((candidate) => candidate.path === item.path);
        return {
          id: item.path,
          label: item.label,
          hint: route?.implemented ? undefined : '接入中',
          keywords: route ? [route.label, route.description] : [item.label],
        };
      }),
    }));
  }, [navGroups]);

  const brand = (
    <Link to="/overview" aria-label="灵枢 AI 管理控制台首页" className="flex items-center">
      <BrandLogo size="sm" badge={<StatusBadge tone="blue">管理控制台</StatusBadge>} />
    </Link>
  );

  const currentRoute = ADMIN_ALL_ROUTES.find(
    (route) => location.pathname === route.path || location.pathname.startsWith(`${route.path}/`),
  );

  const topbarLeading = currentRoute ? (
    <>
      <Divider orientation="vertical" className="mx-1 h-4" />
      <Text as="span" weight="semibold" truncate>{currentRoute.label}</Text>
    </>
  ) : null;

  const topbarTrailing = (
    <div className="flex items-center gap-1.5">
      <ShellNoticeButton
        label="消息通知"
        icon={<Bell className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />}
        title="平台通知"
        body="告警与站内消息会汇总在这里。当前可先到系统概览查看待处理事务。"
        action={{ label: '查看系统概览', onSelect: () => void navigate('/overview') }}
      />
      <ShellNoticeButton
        label="帮助中心"
        icon={<HelpCircle className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />}
        title="帮助"
        body="运维文档还在整理。现在可以用顶部搜索，按功能名称直接跳转。"
      />
      <AdminUserMenu />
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
    registerAdminForbiddenHandler(() => {
      if (location.pathname === '/forbidden') return;
      void navigate('/forbidden', { replace: true });
    });
    return () => registerAdminForbiddenHandler(null);
  }, [location.pathname, navigate]);

  if (shouldAutoRedirect) {
    return <AuthRedirectingView message="当前尚未登录或会话已失效，正在前往管理端登录页…" />;
  }

  return (
    <>
      <AppShell
        sidebarVariant="admin"
        storageKey="ls.admin.sidebar.collapsed"
        navAriaLabel="管理端主导航"
        brand={brand}
        searchPlaceholder="搜索功能页面…"
        onSearchTrigger={() => setCommandOpen(true)}
        topbarLeading={topbarLeading}
        topbarTrailing={topbarTrailing}
        navGroups={navGroups}
        activePath={location.pathname}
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
      <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        groups={commandGroups}
        placeholder="搜索功能页面…"
        onSelect={(targetPath) => {
          setCommandOpen(false);
          void navigate(targetPath);
        }}
      />
    </>
  );
}
