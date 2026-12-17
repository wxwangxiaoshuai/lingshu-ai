/**
 * 将站内相对路径（如 /invite/xxx）解析为可分享的完整绝对 URL。
 * 非相对路径或非浏览器环境原样返回，避免破坏已含协议的完整链接。
 */
export function resolveShareableUrl(pathOrUrl: string | undefined, explicitOrigin?: string): string | undefined {
  if (!pathOrUrl) return pathOrUrl;
  if (!pathOrUrl.startsWith('/')) return pathOrUrl;
  const origin =
    explicitOrigin ??
    (typeof globalThis !== 'undefined' && 'location' in globalThis && globalThis.location?.origin
      ? globalThis.location.origin
      : '');
  if (!origin || origin === 'null') return pathOrUrl;
  return `${origin.replace(/\/$/, '')}${pathOrUrl}`;
}
