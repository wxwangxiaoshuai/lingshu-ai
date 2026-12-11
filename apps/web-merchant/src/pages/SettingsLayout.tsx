import { Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { hasAnyPermission } from '@lingshu/shared/permissions';
import { ErrorPage, Heading, PageContainer, toast, Surface, Text, subNavItemClassName } from '@lingshu/ui';
import { MERCHANT_SETTINGS_ROUTES } from '../router/routes';
import { MERCHANT_ROLE_LABELS, useMerchantSession } from '../session/merchant-session';

/** 访问 /settings 时自动跳至当前角色首个有权子页；全无权则渲染 403 */
export function SettingsIndexRedirect() {
  const { user } = useMerchantSession();
  const navigate = useNavigate();

  if (!user) return null;

  const firstAllowed = MERCHANT_SETTINGS_ROUTES.find(
    (tab) => tab.permission && hasAnyPermission(user.role, [tab.permission]),
  );

  if (!firstAllowed) {
    return (
      <ErrorPage
        variant="403"
        detail={`当前角色：${MERCHANT_ROLE_LABELS[user.role]}`}
        onPrimaryAction={() => toast.info('请联系企业主理人或平台管理员开通权限')}
        onSecondaryAction={() => void navigate('/workbench')}
      />
    );
  }

  return <Navigate to={firstAllowed.path} replace />;
}

export function SettingsLayout() {
  const { user } = useMerchantSession();
  const location = useLocation();
  const visibleTabs = user
    ? MERCHANT_SETTINGS_ROUTES.filter((tab) => !tab.permission || hasAnyPermission(user.role, [tab.permission]))
    : [];
  const current = visibleTabs.find(
    (tab) => location.pathname === tab.path || location.pathname.startsWith(`${tab.path}/`),
  );

  return (
    <PageContainer title="设置" description="管理门店、团队成员、企业认证、合规与词库、订阅账本与桌面执行端">
      <Surface as="nav" border="bottom-hairline" aria-label="设置子导航" className="flex flex-wrap gap-1 pb-3">
        {visibleTabs.map((tab) => (
          <NavLink
            key={tab.path}
            to={tab.path}
            className={({ isActive }) => subNavItemClassName(isActive)}
          >
            {tab.label}
          </NavLink>
        ))}
      </Surface>
      {current ? (
        <header className="space-y-1">
          <Heading level={2} size="section">{current.label}</Heading>
          <Text as="p" tone="muted">{current.description}</Text>
        </header>
      ) : null}
      <div>
        <Outlet />
      </div>
    </PageContainer>
  );
}
