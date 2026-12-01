import { useLocation, useNavigate } from 'react-router';
import { ErrorPage, toast } from '@lingshu/ui';
import { mapErrorToVariant } from '../api-client';

/**
 * 统一封装管理端 API 请求失败时的 ErrorPage 变体映射与按钮行为（P1-03）：
 * - 401：主按钮跳转 /login?redirect=...，次按钮回 /overview
 * - 403：主按钮提示申请权限 Toast，次按钮回 /overview（不误绑 refetch）
 * - 404：主按钮回 /overview，次按钮按站内历史栈返回上一步
 * - 429 / 500 / network：主按钮执行重试并透传 primaryLoading={isFetching}，次按钮沿用内置默认 Toast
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

  if (variant === '401') {
    return (
      <ErrorPage
        variant="401"
        detail={detail}
        onPrimaryAction={() => void navigate(`/login?redirect=${redirect}`, { replace: true })}
        onSecondaryAction={() => void navigate('/overview', { replace: true })}
      />
    );
  }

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
