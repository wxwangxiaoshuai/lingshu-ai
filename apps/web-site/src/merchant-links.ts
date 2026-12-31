/**
 * 畅营家官网跳转商家端的基础域名解析与真实路径契约。
 * 构建期统一替换 index.html 中的 __MERCHANT_APP_ORIGIN__ 占位符，确保零客户端闪烁且杜绝坏链。
 */
export const DEFAULT_MERCHANT_APP_ORIGIN = 'https://merchant.cyjhub.com';

export const MERCHANT_ORIGIN_PLACEHOLDER = '__MERCHANT_APP_ORIGIN__';

/** 官网允许指向的商家端真实路由白名单（与 apps/web-merchant/src/App.tsx 一一对应） */
export const ALLOWED_MERCHANT_PATHS = [
  '/login',
  '/register',
  '/geo',
  '/settings/desktop',
] as const;

export type MerchantEntryPath = (typeof ALLOWED_MERCHANT_PATHS)[number];

/** 规范化并校验构建期注入的商家端原点（仅允许 http/https，强制剔除路径与尾斜杠） */
export function resolveMerchantAppOrigin(raw?: string): string {
  const candidate = (raw ?? '').trim() || DEFAULT_MERCHANT_APP_ORIGIN;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`VITE_MERCHANT_APP_ORIGIN 不是合法的 URL：${candidate}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`VITE_MERCHANT_APP_ORIGIN 仅支持 http 或 https 协议：${candidate}`);
  }
  return parsed.origin;
}

/** 将 HTML 模板中的商家端原点占位符替换为校验通过的真实原点 */
export function injectMerchantOrigin(html: string, rawOrigin?: string): string {
  const origin = resolveMerchantAppOrigin(rawOrigin);
  return html.replaceAll(MERCHANT_ORIGIN_PLACEHOLDER, origin);
}
