/** 只作请求与登录会话的一致性校验，不能作为身份凭据。 */
export const MERCHANT_CONTEXT_HEADER = 'x-merchant-context';
export const MERCHANT_RENEW_HEADER = 'x-merchant-renew';
export const MERCHANT_BOOTSTRAP = 'bootstrap';

export function isSameStoreDemotion(before: string, after: string, changedStore: boolean) {
  return !changedStore && before === 'store_manager' && after === 'store_operator';
}
