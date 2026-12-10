import type { Plugin } from 'vite';

/** 本地商家端主机名。浏览器不按端口隔离 Cookie，必须与管理端使用不同主机。 */
export const MERCHANT_DEV_PORTAL_HOST = 'merchant.localhost';

const SHARED_LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/**
 * 把落在 localhost / 127.0.0.1 / ::1 上的开发请求重定向到端自己的主机。
 * 这些名字在浏览器里共用一枚 Host-Only Cookie，后登录的一端会覆盖另一端。
 * 已在目标主机、或其它主机名（例如局域网 IP）保持原样。
 */
export function resolveDevPortalRedirect(
  hostHeader: string | undefined,
  requestUrl: string | undefined,
  canonicalHost: string,
): string | null {
  const hostname = readHostname(hostHeader);
  if (!hostname || hostname === canonicalHost || !SHARED_LOOPBACK_HOSTS.has(hostname)) {
    return null;
  }
  const port = readPort(hostHeader);
  const portSuffix = port ? `:${port}` : '';
  return `http://${canonicalHost}${portSuffix}${safeRequestPath(requestUrl)}`;
}

export function portalDevHostPlugin(canonicalHost: string): Plugin {
  return {
    name: 'lingshu-portal-dev-host',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const location = resolveDevPortalRedirect(req.headers.host, req.url, canonicalHost);
        if (!location) {
          next();
          return;
        }
        res.statusCode = 302;
        res.setHeader('Location', location);
        res.setHeader('Cache-Control', 'no-store');
        res.end();
      });
    },
  };
}

function readHostname(hostHeader: string | undefined): string | null {
  if (!hostHeader) return null;
  if (hostHeader.startsWith('[')) {
    const end = hostHeader.indexOf(']');
    return end > 1 ? hostHeader.slice(1, end) : null;
  }
  const colon = hostHeader.lastIndexOf(':');
  if (colon > 0 && /^\d+$/.test(hostHeader.slice(colon + 1))) {
    return hostHeader.slice(0, colon);
  }
  return hostHeader;
}

function readPort(hostHeader: string | undefined): string | null {
  if (!hostHeader) return null;
  if (hostHeader.startsWith('[')) {
    const end = hostHeader.indexOf(']');
    if (end < 0) return null;
    const rest = hostHeader.slice(end + 1);
    return rest.startsWith(':') && /^\d+$/.test(rest.slice(1)) ? rest.slice(1) : null;
  }
  const colon = hostHeader.lastIndexOf(':');
  if (colon > 0 && /^\d+$/.test(hostHeader.slice(colon + 1))) {
    return hostHeader.slice(colon + 1);
  }
  return null;
}

function safeRequestPath(requestUrl: string | undefined): string {
  if (!requestUrl || !requestUrl.startsWith('/') || requestUrl.startsWith('//') || requestUrl.includes('\\')) {
    return '/';
  }
  return requestUrl;
}
