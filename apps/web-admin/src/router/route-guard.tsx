import type { ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { PermissionCode } from '@lingshu/shared/permissions';
import { ErrorPage, PageSkeleton, toast } from '@lingshu/ui';
import { useAdminSession } from '../session/admin-session';

export function AdminRouteGuard(props: {
  requiredPermissions?: readonly PermissionCode[];
  children: ReactNode;
}) {
  const session = useAdminSession();
  const navigate = useNavigate();
  const location = useLocation();

  if (session.status === 'loading') {
    if (session.connectionIssue) {
      return (
        <ErrorPage
          variant="network"
          title="暂时无法连接服务"
          description="接口还没就绪。恢复后会自动继续，已有登录不会被清掉。"
          primaryLabel="重试"
          onPrimaryAction={() => void session.refreshSession()}
          onSecondaryAction={() => void navigate('/login', { replace: true })}
          secondaryLabel="去登录"
        />
      );
    }
    return <PageSkeleton variant="detail" />;
  }

  if (session.status === 'unauthenticated' || !session.user) {
    const redirect = encodeURIComponent(`${location.pathname}${location.search}`);
    return (
      <ErrorPage
        variant="401"
        onPrimaryAction={() => void navigate(`/login?redirect=${redirect}`, { replace: true })}
        onSecondaryAction={() => void navigate('/overview', { replace: true })}
      />
    );
  }

  const hasAllowedPermission =
    !props.requiredPermissions ||
    props.requiredPermissions.length === 0 ||
    props.requiredPermissions.some((perm) => session.permissions.includes(perm));

  if (!hasAllowedPermission) {
    return (
      <ErrorPage
        variant="403"
        detail="当前角色：平台运营管理员"
        onPrimaryAction={() => toast.info('请联系平台超级管理员开通权限')}
        onSecondaryAction={() => void navigate('/overview')}
      />
    );
  }

  return <>{props.children}</>;
}

/** 接口 403 的落点：保持登录，只展示无权限页。 */
export function AdminForbiddenPage() {
  const navigate = useNavigate();

  return (
    <ErrorPage
      variant="403"
      detail="当前角色：平台运营管理员"
      onPrimaryAction={() => toast.info('请联系平台超级管理员开通权限')}
      onSecondaryAction={() => void navigate('/overview')}
    />
  );
}

/** 404 路由页：按 React Router v7 location.key !== 'default' 判定站内历史栈 */
export function AdminNotFoundPage() {
  const navigate = useNavigate();
  const location = useLocation();

  return (
    <ErrorPage
      variant="404"
      onPrimaryAction={() => void navigate('/overview', { replace: true })}
      onSecondaryAction={() => {
        if (location.key !== 'default') {
          void navigate(-1);
        } else {
          void navigate('/overview', { replace: true });
        }
      }}
    />
  );
}
