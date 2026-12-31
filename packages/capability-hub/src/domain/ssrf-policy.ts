import { isIP } from 'node:net';
import {
  AppError,
  isLoopbackIpAddress,
  isPrivateOrReservedIpAddress,
} from '@lingshu/shared';

/** 判断 IPv4/IPv6 是否属于私网、环回、链路本地、云元数据或保留网段（委托 @lingshu/shared 128-bit 唯一真源） */
export function isPrivateOrReservedIp(ip: string): boolean {
  return isPrivateOrReservedIpAddress(ip);
}

/** 校验解析后的目标 IP（在生产环境下永远忽略 allowLocalhostDev） */
export function assertSafeRemoteIp(ip: string, allowLocalhostDev: boolean): void {
  const effectiveAllowLocal = allowLocalhostDev && process.env.NODE_ENV !== 'production';
  if (effectiveAllowLocal && isLoopbackIpAddress(ip)) return;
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
