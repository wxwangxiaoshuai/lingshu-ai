import { describe, expect, it } from 'vitest';
import { ApiHttpError } from '../api-client';
import { isTransientAdminSessionProbe } from './session-probe';

describe('管理端会话探测', () => {
  it('网络错误和 5xx 保持登录并重试', () => {
    expect(isTransientAdminSessionProbe(new ApiHttpError('network', '无法连接到服务器'))).toBe(true);
    expect(isTransientAdminSessionProbe(new ApiHttpError(503, '服务重启中'))).toBe(true);
  });

  it('401 视为会话结束', () => {
    expect(isTransientAdminSessionProbe(new ApiHttpError(401, '登录状态已过期', 'AUTH_SESSION_EXPIRED'))).toBe(
      false,
    );
  });
});
