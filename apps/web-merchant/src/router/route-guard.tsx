import type { ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { hasAnyPermission, hasPermission, type PermissionCode } from '@lingshu/shared/permissions';
import { EmptyState, ErrorPage, PageSkeleton, toast } from '@lingshu/ui';
import { MERCHANT_ROLE_LABELS, useMerchantSession } from '../session/merchant-session';

export function MerchantRouteGuard(props: {
  requiredPermissions?: readonly PermissionCode[];
  entitlementKey?: string;
  entitlementLabel?: string;
  children: ReactNode;
}) {
  const session = useMerchantSession();
  const navigate = useNavigate();
  const location = useLocation();

  if (session.status === 'loading') {
    return <PageSkeleton variant="detail" />;
  }

  if (session.status === 'unauthenticated' || !session.user) {
    const redirect = encodeURIComponent(`${location.pathname}${location.search}`);
    return (
      <ErrorPage
        variant="401"
        onPrimaryAction={() => void navigate(`/login?redirect=${redirect}`, { replace: true })}
        onSecondaryAction={() => void navigate('/workbench', { replace: true })}
      />
    );
  }

  if (!hasAnyPermission(session.user.role, props.requiredPermissions)) {
    return (
      <ErrorPage
        variant="403"
        detail={`当前角色：${MERCHANT_ROLE_LABELS[session.user.role]}`}
        onPrimaryAction={() => toast.info('请联系企业主理人或平台管理员开通权限')}
        onSecondaryAction={() => void navigate('/workbench')}
      />
    );
  }

  if (
    props.entitlementKey &&
    session.tenant &&
    !session.tenant.entitlementKeys.includes(props.entitlementKey)
  ) {
    const canViewBilling = hasPermission(session.user.role, 'billing.view');
    return (
      <div className="mx-auto max-w-[640px] px-6 py-12">
        <EmptyState
          title={`${props.entitlementLabel ?? '该功能'}需升级套餐后开通`}
          description={
            canViewBilling
              ? `当前套餐（${session.tenant.planName}）暂未包含此能力，升级套餐后即可立即使用。`
              : `当前套餐（${session.tenant.planName}）暂未包含此能力，请联系企业主理人升级套餐后使用。`
          }
          actionLabel={canViewBilling ? '查看套餐方案' : undefined}
          onAction={canViewBilling ? () => void navigate('/settings/billing') : undefined}
        />
      </div>
    );
  }

  return <>{props.children}</>;
}

/** 404 路由页：按 React Router v7 location.key !== 'default' 判定站内历史栈，防跳出站外 */
export function MerchantNotFoundPage() {
  const navigate = useNavigate();
  const location = useLocation();

  return (
    <ErrorPage
      variant="404"
      onPrimaryAction={() => void navigate('/workbench', { replace: true })}
      onSecondaryAction={() => {
        if (location.key !== 'default') {
          void navigate(-1);
        } else {
          void navigate('/workbench', { replace: true });
        }
      }}
    />
  );
}
