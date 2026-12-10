import { describe, expect, it } from 'vitest';
import { MerchantApiError } from '../api-client';
import { isTransientMerchantSessionProbe } from './session-probe';

describe('商家端会话探测', () => {
  it('网络错误和 5xx 保持登录并重试', () => {
    expect(
      isTransientMerchantSessionProbe(
        new MerchantApiError({ code: 'NETWORK_ERROR', httpStatus: 0, message: '网络连接异常' }),
      ),
    ).toBe(true);
    expect(
      isTransientMerchantSessionProbe(
        new MerchantApiError({ code: 'SYS_INTERNAL_ERROR', httpStatus: 502, message: '网关错误' }),
      ),
    ).toBe(true);
  });

  it('401 视为会话结束', () => {
    expect(
      isTransientMerchantSessionProbe(
        new MerchantApiError({ code: 'AUTH_SESSION_EXPIRED', httpStatus: 401, message: '登录状态已过期' }),
      ),
    ).toBe(false);
  });
});
