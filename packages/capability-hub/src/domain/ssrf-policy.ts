import { isIP } from 'node:net';
import { AppError } from '@lingshu/shared';

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let val = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    val = (val << 8) | n;
  }
  return val >>> 0;
}

function inCidrV4(ipInt: number, baseIp: string, prefixLen: number): boolean {
  const base = ipv4ToInt(baseIp)!;
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (base & mask);
}

/** 判断 IPv4/IPv6 是否属于私网、环回、链路本地、云元数据或保留网段 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase();
  const ver = isIP(normalized);
  if (ver === 4) {
    const n = ipv4ToInt(normalized);
    if (n === null) return true;
    return (
      inCidrV4(n, '0.0.0.0', 8) || // 当前网络
      inCidrV4(n, '10.0.0.0', 8) || // RFC 1918
      inCidrV4(n, '100.64.0.0', 10) || // CGNAT
      inCidrV4(n, '127.0.0.0', 8) || // Loopback
      inCidrV4(n, '169.254.0.0', 16) || // Link-Local & 云元数据 169.254.169.254
      inCidrV4(n, '172.16.0.0', 12) || // RFC 1918
      inCidrV4(n, '192.0.0.0', 24) || // IETF 协议保留
      inCidrV4(n, '192.0.2.0', 24) || // TEST-NET-1
      inCidrV4(n, '192.168.0.0', 16) || // RFC 1918
      inCidrV4(n, '198.18.0.0', 15) || // 基准测试网段
      inCidrV4(n, '224.0.0.0', 4) || // 组播
      inCidrV4(n, '240.0.0.0', 4) // 保留/广播
    );
  }
  if (ver === 6) {
    // 处理 IPv4-mapped IPv6（::ffff:127.0.0.1 或 ::ffff:7f00:1）
    if (normalized.startsWith('::ffff:')) {
      const tail = normalized.slice(7);
      if (isIP(tail) === 4) return isPrivateOrReservedIp(tail);
      const hexParts = tail.split(':');
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0]!, 16);
        const lo = parseInt(hexParts[1]!, 16);
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          const v4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
          return isPrivateOrReservedIp(v4);
        }
      }
    }
    if (normalized === '::' || normalized === '::1') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // ULA fc00::/7
    if (
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb')
    ) {
      return true; // Link-Local fe80::/10
    }
    if (normalized.startsWith('ff')) return true; // 组播
    return false;
  }
  return true;
}

function isLoopbackIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase();
  if (normalized === '::1' || normalized === '::ffff:127.0.0.1') return true;
  if (isIP(normalized) === 4) {
    const n = ipv4ToInt(normalized);
    return n !== null && inCidrV4(n, '127.0.0.0', 8);
  }
  return false;
}

/** 校验解析后的目标 IP（在生产环境下永远忽略 allowLocalhostDev） */
export function assertSafeRemoteIp(ip: string, allowLocalhostDev: boolean): void {
  const effectiveAllowLocal = allowLocalhostDev && process.env.NODE_ENV !== 'production';
  if (effectiveAllowLocal && isLoopbackIp(ip)) return;
  if (isPrivateOrReservedIp(ip)) {
    throw AppError.of({
      code: 'CONNECTOR_SSRF_BLOCKED',
      httpStatus: 403,
      message: `禁止访问私网、环回或云元数据地址（${ip}）`,
    });
  }
}

/** 校验外部连接器 URL 协议与主机名合法性（BR-05） */
export function assertSafeRemoteUrl(rawUrl: string, allowLocalhostDev: boolean): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw AppError.of({
      code: 'CONNECTOR_SSRF_BLOCKED',
      httpStatus: 400,
      message: '外部连接器 URL 格式无效',
    });
  }
  const effectiveAllowLocal = allowLocalhostDev && process.env.NODE_ENV !== 'production';
  const isLocalHost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]';
  if (parsed.protocol !== 'https:' && !(effectiveAllowLocal && parsed.protocol === 'http:' && isLocalHost)) {
    throw AppError.of({
      code: 'CONNECTOR_SSRF_BLOCKED',
      httpStatus: 403,
      message: '外部连接器仅允许使用 HTTPS 协议',
    });
  }
  if (parsed.username || parsed.password) {
    throw AppError.of({
      code: 'CONNECTOR_SSRF_BLOCKED',
      httpStatus: 400,
      message: 'URL 中禁止内嵌明文账号或密码',
    });
  }
  const bareHost = parsed.hostname.replace(/^\[|\]$/g, '');
  if (isIP(bareHost)) {
    assertSafeRemoteIp(bareHost, allowLocalhostDev);
  } else if (bareHost.endsWith('.internal') || bareHost.endsWith('.local') || bareHost === 'metadata.google.internal') {
    throw AppError.of({
      code: 'CONNECTOR_SSRF_BLOCKED',
      httpStatus: 403,
      message: `禁止访问内部域名（${bareHost}）`,
    });
  }
  return parsed;
}
