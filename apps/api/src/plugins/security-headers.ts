import type { FastifyInstance } from 'fastify';

export interface RegisterSecurityHeadersOptions {
  /** 默认 X-Frame-Options：主 API 为 DENY，GEO 独立托管实例为 SAMEORIGIN */
  readonly defaultFrameOptions?: 'DENY' | 'SAMEORIGIN';
  /** 仅在 production 且 x-forwarded-proto === 'https' 时下发 HSTS */
  readonly isProduction?: boolean;
  /** 显式豁免 X-Frame-Options 的路由前缀（如企微侧边栏 iframe 与公开素材代理） */
  readonly frameExemptPrefixes?: readonly string[];
}

const DEFAULT_FRAME_EXEMPT_PREFIXES: readonly string[] = [
  '/api/v1/wecom-sidebar',
  '/api/v1/public/wecom-media',
];

function stripQuery(url: string): string {
  const idx = url.indexOf('?');
  return idx >= 0 ? url.slice(0, idx) : url;
}

/**
 * 902 全站安全响应头插件：
 * - 统一注入 nosniff、Referrer-Policy、X-DNS-Prefetch-Control、Permissions-Policy；
 * - X-Frame-Options 支持按实例区分（主 API DENY + 企微豁免；GEO 独立实例 SAMEORIGIN）；
 * - 生产 HTTPS 流量下发 HSTS。
 */
export function registerSecurityHeaders(
  app: FastifyInstance,
  options: RegisterSecurityHeadersOptions = {},
): void {
  const defaultFrameOptions = options.defaultFrameOptions ?? 'DENY';
  const isProduction = options.isProduction ?? false;
  const exemptPrefixes = options.frameExemptPrefixes ?? DEFAULT_FRAME_EXEMPT_PREFIXES;

  app.addHook('onSend', async (req, reply, payload) => {
    if (!reply.hasHeader('X-Content-Type-Options')) {
      reply.header('X-Content-Type-Options', 'nosniff');
    }
    if (!reply.hasHeader('Referrer-Policy')) {
      reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    }
    if (!reply.hasHeader('X-DNS-Prefetch-Control')) {
      reply.header('X-DNS-Prefetch-Control', 'off');
    }
    if (!reply.hasHeader('Permissions-Policy')) {
      reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    }

    const path = stripQuery(req.url);
    const isFrameExempt = exemptPrefixes.some(
      (prefix) => path === prefix || path.startsWith(`${prefix}/`),
    );
    if (!isFrameExempt && !reply.hasHeader('X-Frame-Options')) {
      reply.header('X-Frame-Options', defaultFrameOptions);
    }

    if (isProduction) {
      const forwardedProto = req.headers['x-forwarded-proto'];
      const proto = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto;
      if (proto === 'https' && !reply.hasHeader('Strict-Transport-Security')) {
        reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      }
    }

    return payload;
  });
}
