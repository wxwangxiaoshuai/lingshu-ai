import type { FastifyRequest } from 'fastify';
import { AppError } from '@lingshu/shared';
import type { WecomSidebarAuthService, WecomSidebarPrincipal } from '@lingshu/core-domains/wecom';

export const SIDEBAR_SESSION_COOKIE_NAME = 'ls_wcsid';
export const SIDEBAR_FALLBACK_HEADER = 'x-wecom-sidebar-token';

declare module 'fastify' {
  interface FastifyRequest {
    wecomSidebarPrincipal?: WecomSidebarPrincipal;
  }
}

function parseCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) {
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return null;
}

/** R2-P1-5：Cookie 写路由强制 AND 语义 CSRF 校验（Origin/Referer 白名单 AND X-Requested-With: XMLHttpRequest） */
export function assertSidebarCookieCsrf(
  req: FastifyRequest,
  allowedOrigins: readonly string[],
): void {
  const originHeader = req.headers.origin;
  const refererHeader = req.headers.referer;
  let candidateOrigin = '';
  if (typeof originHeader === 'string' && originHeader.trim()) {
    candidateOrigin = originHeader.trim().toLowerCase();
  } else if (typeof refererHeader === 'string' && refererHeader.trim()) {
    try {
      candidateOrigin = new URL(refererHeader.trim()).origin.toLowerCase();
    } catch {
      candidateOrigin = '';
    }
  }
  const hasValidOrigin = Boolean(candidateOrigin) && allowedOrigins.includes(candidateOrigin);
  const hasCustomHeader = req.headers['x-requested-with'] === 'XMLHttpRequest';
  if (!hasValidOrigin || !hasCustomHeader) {
    throw AppError.forbidden('非法跨站请求，请在企业微信侧边栏内重试');
  }
}

export interface CreateSidebarAuthGuardDeps {
  readonly authService: WecomSidebarAuthService;
  readonly staticAllowedOrigins: readonly string[];
}

export function createSidebarAuthGuard(deps: CreateSidebarAuthGuardDeps) {
  return function requireSidebarAuth(opts?: { readonly isWriteAction?: boolean }) {
    return async (req: FastifyRequest): Promise<void> => {
      const method = req.method.toUpperCase();
      const isHttpWrite = method !== 'GET' && method !== 'HEAD';
      // R3-P2-2：显式支持 isWriteAction: false（如 POST /js-sdk/sign 保留 CSRF 且放行 FROZEN_READONLY 只读鉴权）
      const isWriteAction = opts?.isWriteAction ?? isHttpWrite;

      const headerToken = req.headers[SIDEBAR_FALLBACK_HEADER];
      const fallbackToken = typeof headerToken === 'string' && headerToken.trim() ? headerToken.trim() : null;
      const cookieToken = parseCookieValue(req.headers.cookie, SIDEBAR_SESSION_COOKIE_NAME);

      const usedCookie = !fallbackToken && Boolean(cookieToken);
      const rawToken = fallbackToken ?? cookieToken;
      if (!rawToken) {
        throw AppError.unauthorized('请重新在企业微信侧边栏打开');
      }

      if (usedCookie && isHttpWrite) {
        const host = typeof req.headers.host === 'string' ? req.headers.host.trim().toLowerCase() : '';
        const dynamicOrigins = new Set<string>(deps.staticAllowedOrigins.map((o) => o.toLowerCase()));
        if (host) {
          dynamicOrigins.add(`https://${host}`);
          dynamicOrigins.add(`http://${host}`);
        }
        assertSidebarCookieCsrf(req, [...dynamicOrigins]);
      }

      const principal = await deps.authService.verifySidebarSessionLive(rawToken, { isWriteAction });
      req.wecomSidebarPrincipal = principal;
    };
  };
}
