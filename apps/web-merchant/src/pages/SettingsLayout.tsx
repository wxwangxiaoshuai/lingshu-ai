import { Navigate, NavLink, Outlet, useNavigate } from 'react-router';
import { hasAnyPermission } from '@lingshu/shared/permissions';
import { ErrorPage, PageContainer, toast } from '@lingshu/ui';
import { MERCHANT_SETTINGS_ROUTES } from '../router/routes';
import { MERCHANT_ROLE_LABELS, useMerchantSession } from '../session/merchant-session';

/** 访问 /settings 时自动跳至当前角色首个有权子页；全无权则渲染 403 */
export function SettingsIndexRedirect() {
  const { user } = useMerchantSession();
  const navigate = useNavigate();

  if (!user) return null;

  const firstAllowed = MERCHANT_SETTINGS_ROUTES.find((tab) =>
    hasAnyPermission(user.role, [tab.permission]),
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
  const visibleTabs = user
    ? MERCHANT_SETTINGS_ROUTES.filter((tab) => hasAnyPermission(user.role, [tab.permission]))
    : [];

  return (
    <PageContainer title="设置" description="管理门店、团队成员、企业认证、订阅账本与桌面执行端">
      <nav aria-label="设置子导航" className="flex flex-wrap gap-1 border-b border-hairline pb-3">
        {visibleTabs.map((tab) => (
          <NavLink
            key={tab.path}
            to={tab.path}
            className={({ isActive }) =>
              `rounded-lg px-3 py-1.5 text-label font-medium transition-colors ${
                isActive
                  ? 'bg-surface-selected text-brand-action'
                  : 'text-content-muted hover:bg-surface-hover hover:text-content'
              }`
            }
          >
            {tab.label}
          </NavLink>
        ))}
      </nav>
      <div className="pt-2">
        <Outlet />
      </div>
    </PageContainer>
  );
}
