import { ApiHttpError } from '../api-client';

/** 会话探测失败后的重试间隔。只覆盖 API 重启窗口，不把登录页一直停在加载。 */
export const SESSION_PROBE_RETRY_MS = 1500;

/**
 * 网络中断和 5xx 不代表 Redis 会话失效。
 * 只有 401 才结束本地登录态。403 进入无权限页，不清登录。
 */
export function isTransientAdminSessionProbe(error: unknown): boolean {
  if (!(error instanceof ApiHttpError)) return false;
  return error.status === 'network' || (typeof error.status === 'number' && error.status >= 500);
}
