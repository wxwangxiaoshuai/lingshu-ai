import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { shouldEndPortalSession, shouldOpenForbiddenPage } from '@lingshu/shared';
import { ErrorPage, toast } from '@lingshu/ui';
import { ApiHttpError, mapErrorToVariant } from '../api-client';

/**
 * 管理端 API 失败的页面落点：
 * - 401：提示一次并回到登录页
 * - 403 无权限：交给全局跳转到无权限页，这里不再铺第二份错误
 * - 业务 403：仍留在当前页的无权限说明
 * - 404 / 429 / 500 / network：沿用对应 ErrorPage
 */
export function AdminApiErrorPage(props: {
  error: unknown;
  isFetching: boolean;
  onRetry: () => void;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const variant = mapErrorToVariant(props.error);
  const detail = props.error instanceof Error ? props.error.message : undefined;
  const redirect = encodeURIComponent(`${location.pathname}${location.search}`);
  const httpStatus =
    props.error instanceof ApiHttpError && props.error.status !== 'network' ? props.error.status : 0;
  const code = props.error instanceof ApiHttpError ? props.error.code : undefined;
  const leaveForLogin = shouldEndPortalSession(httpStatus, code);
  const leaveForForbidden = shouldOpenForbiddenPage(httpStatus, code);

  useEffect(() => {
    if (!leaveForLogin) return;
    toast.warning(detail?.trim() || '请重新登录后再继续操作', { id: 'admin-session-expired' });
    void navigate(`/login?redirect=${redirect}`, { replace: true });
  }, [leaveForLogin, detail, navigate, redirect]);

  if (leaveForLogin || leaveForForbidden) return null;

  if (variant === '403') {
    return (
      <ErrorPage
        variant="403"
        detail={detail}
        onPrimaryAction={() => toast.info('请联系平台超级管理员开通权限')}
        onSecondaryAction={() => void navigate('/overview')}
      />
    );
  }

  if (variant === '404') {
    return (
      <ErrorPage
        variant="404"
        detail={detail}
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

  return (
    <ErrorPage
      variant={variant}
      detail={detail}
      primaryLoading={props.isFetching}
      onPrimaryAction={props.onRetry}
    />
  );
}
