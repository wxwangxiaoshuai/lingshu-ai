import { useEffect, useMemo, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { Bell, HelpCircle, LogOut } from 'lucide-react';
import { hasAnyPermission } from '@lingshu/shared/permissions';
import {
  AppShell,
  AuthRedirectingView,
  BrandLogo,
  Popover,
  StatusBadge,
  toast,
  type AppShellNavGroup,
} from '@lingshu/ui';
import { ADMIN_NAV_GROUPS } from '../router/routes';
import { useAdminSession } from '../session/admin-session';

export function AdminAppShell() {
  const { status, user, logout } = useAdminSession();
  const location = useLocation();
  const navigate = useNavigate();
  const [userMenuOpen, setUserMenuOpen] = useState(false);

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

  const headerActions = (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        aria-label="消息通知"
        onClick={() => toast.info('平台告警与消息通知即将上线')}
        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-content-muted transition-colors hover:bg-surface-hover hover:text-content"
      >
        <Bell className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="帮助中心"
        onClick={() => toast.info('管理端运维文档即将上线')}
        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-content-muted transition-colors hover:bg-surface-hover hover:text-content"
      >
        <HelpCircle className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
      </button>
      {user ? (
        <Popover
          open={userMenuOpen}
          onOpenChange={setUserMenuOpen}
          align="end"
          contentClassName="w-48"
          trigger={
            <button
              type="button"
              aria-label={`管理员菜单：${user.name}`}
              className="ml-1 inline-flex h-8 items-center gap-2 rounded-lg px-2 text-label font-medium text-content transition-colors hover:bg-surface-hover"
            >
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-surface-selected text-label font-semibold text-brand-action">
                管
              </span>
              <span className="hidden max-w-24 truncate sm:inline">{user.name}</span>
            </button>
          }
        >
          <div className="space-y-2 p-1">
            <div className="space-y-1 border-b border-hairline px-2 pb-2">
              <div className="truncate text-body font-semibold text-content">{user.name}</div>
              <StatusBadge tone="blue">platform_admin</StatusBadge>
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
      headerActions={headerActions}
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
