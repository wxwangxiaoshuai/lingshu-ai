import { useEffect, useMemo } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { Bell, HelpCircle } from 'lucide-react';
import { hasAnyPermission } from '@lingshu/shared/permissions';
import {
  AppShell,
  AuthRedirectingView,
  BrandLogo,
  Button,
  Divider,
  StatusBadge,
  Text,
  toast,
  type AppShellNavGroup,
} from '@lingshu/ui';
import { registerAdminForbiddenHandler } from '../api-client';
import { ADMIN_ALL_ROUTES, ADMIN_NAV_GROUPS } from '../router/routes';
import { useAdminSession } from '../session/admin-session';
import { AdminUserMenu } from './AdminUserMenu';

export function AdminAppShell() {
  const { status, user } = useAdminSession();
  const location = useLocation();
  const navigate = useNavigate();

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
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="消息通知"
        onClick={() => toast.info('平台告警与消息通知即将上线')}
      >
        <Bell className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="帮助中心"
        onClick={() => toast.info('管理端运维文档即将上线')}
      >
        <HelpCircle className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
      </Button>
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
    <AppShell
      sidebarVariant="admin"
      storageKey="ls.admin.sidebar.collapsed"
      navAriaLabel="管理端主导航"
      brand={brand}
      searchPlaceholder="搜索租户、用户、会话…"
      onSearchTrigger={() => toast.info('全局搜索功能即将上线')}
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
  );
}
