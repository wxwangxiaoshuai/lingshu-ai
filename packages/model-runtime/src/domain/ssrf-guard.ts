import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Transform, type Readable } from 'node:stream';
import { AppError } from '@lingshu/shared';

const IPV6_LINK_LOCAL_REGEX = /^fe[89ab][0-9a-f]:/i;

/** 判定 IPv4 / IPv6 是否属于私网、回环、链路本地或云元数据保留段（Fail-Close） */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const normalized = rawIp.replace(/^\[|\]$/g, '');
  const ip = normalized.toLowerCase().startsWith('::ffff:') ? normalized.slice(7) : normalized;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number) as [number, number, number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64.0.0/10
      (a === 169 && b === 254) || // Link-local / 云元数据 169.254.169.254
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224 // 组播与保留段
    );
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    return (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      IPV6_LINK_LOCAL_REGEX.test(lower) // 完整覆盖 RFC 4291 fe80::/10 (fe80 ~ febf)
    );
  }
  return true;
}

export interface SafeResolvedMediaUrl {
  readonly url: URL;
  readonly pinnedAddress: string;
  readonly family: 4 | 6;
}

export interface SsrfGuardOptions {
  readonly allowHttpForLocalMock?: boolean;
  readonly allowPrivateIpForTest?: boolean;
}

/** 校验远程媒资 URL 并返回固定解析 IP，阻断私网/元数据/DNS Rebinding */
export async function assertSafeRemoteMediaUrl(
  rawUrl: string,
  opts: SsrfGuardOptions = {},
): Promise<SafeResolvedMediaUrl> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw AppError.of({
      code: 'MODEL_MEDIA_TRANSFER_FAILED',
      httpStatus: 502,
      message: '上游媒资地址格式非法',
      retryable: false,
    });
  }

  const allowedProtocols = opts.allowHttpForLocalMock ? ['https:', 'http:'] : ['https:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw AppError.of({
      code: 'MODEL_MEDIA_TRANSFER_FAILED',
      httpStatus: 502,
      message: '上游媒资协议不被允许',
      retryable: false,
    });
  }

  // Node URL.hostname 对 IPv6 字面量保留方括号（如 '[::1]'），必须先剥离再送入 net.isIP
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const ipVersion = net.isIP(host);
  if (ipVersion === 4 || ipVersion === 6) {
    if (!opts.allowPrivateIpForTest && isPrivateOrReservedIp(host)) {
      throw AppError.of({
        code: 'MODEL_MEDIA_TRANSFER_FAILED',
        httpStatus: 502,
        message: '拦截私网媒资地址（SSRF 防护）',
        retryable: false,
      });
    }
    return { url: parsed, pinnedAddress: host, family: ipVersion };
  }

  const records = await dns.lookup(host, { all: true });
  if (records.length === 0 || (!opts.allowPrivateIpForTest && records.some((r) => isPrivateOrReservedIp(r.address)))) {
    throw AppError.of({
      code: 'MODEL_MEDIA_TRANSFER_FAILED',
      httpStatus: 502,
      message: '拦截解析至私网的媒资域名（SSRF 防护）',
      retryable: false,
    });
  }
  const chosen = records[0]!;
  return { url: parsed, pinnedAddress: chosen.address, family: chosen.family === 6 ? 6 : 4 };
}

/**
 * 使用 Node 原生 http/https + 自定义 lookup 固定已校验 IP 发起流式 GET（零新增依赖）
 * - 彻底消除 DNS Rebinding TOCTOU 窗口
 * - 手控重定向，最多 3 跳，每跳重新执行 assertSafeRemoteMediaUrl
 */
export async function fetchSafeRemoteMediaStream(
  rawUrl: string,
  opts: SsrfGuardOptions & { readonly maxRedirects?: number; readonly timeoutMs?: number } = {},
): Promise<{ readonly stream: Readable; readonly contentType: string; readonly contentLength?: number }> {
  let currentUrl = rawUrl;
  const maxRedirects = opts.maxRedirects ?? 3;
  const timeoutMs = opts.timeoutMs ?? 60_000;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const resolved = await assertSafeRemoteMediaUrl(currentUrl, opts);
    const transport = resolved.url.protocol === 'https:' ? https : http;
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = transport.request(
        resolved.url,
        {
          method: 'GET',
          timeout: timeoutMs,
          servername: resolved.url.protocol === 'https:' ? resolved.url.hostname.replace(/^\[|\]$/g, '') : undefined,
          lookup(_hostname, _options, cb) {
            cb(null, resolved.pinnedAddress, resolved.family);
          },
        },
        resolve,
      );
      req.on('timeout', () => req.destroy(new Error('UPSTREAM_MEDIA_FETCH_TIMEOUT')));
      req.on('error', reject);
      req.end();
    });

    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400) {
      const location = res.headers.location;
      res.resume();
      if (!location || hop === maxRedirects) {
        throw AppError.of({
          code: 'MODEL_MEDIA_TRANSFER_FAILED',
          httpStatus: 502,
          message: '上游媒资重定向异常或超出跳数限制',
        });
      }
      currentUrl = new URL(location, resolved.url).toString();
      continue;
    }
    if (status < 200 || status >= 300) {
      res.resume();
      const isTransient = status >= 500 || status === 429 || status === 408;
      throw AppError.of({
        code: 'MODEL_MEDIA_TRANSFER_FAILED',
        httpStatus: 502,
        message: `上游媒资拉取失败（HTTP ${status}）`,
        retryable: isTransient,
      });
    }
    const rawLen = Number(res.headers['content-length']);
    return {
      stream: res,
      contentType: res.headers['content-type']?.split(';')[0]?.trim() || 'application/octet-stream',
      contentLength: Number.isFinite(rawLen) && rawLen > 0 ? rawLen : undefined,
    };
  }

  throw AppError.of({
    code: 'MODEL_MEDIA_TRANSFER_FAILED',
    httpStatus: 502,
    message: '上游媒资重定向超出限制',
  });
}

/** 流式字节计数与上限守卫（零缓冲累积，超限立即 destroy 阻断 OOM） */
export function createByteLimitTransform(maxBytes: number): {
  readonly stream: Transform;
  readonly getBytesRead: () => number;
} {
  let bytesRead = 0;
  const stream = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      bytesRead += chunk.byteLength;
      if (bytesRead > maxBytes) {
        cb(
          AppError.of({
            code: 'MODEL_MEDIA_TRANSFER_FAILED',
            httpStatus: 413,
            message: `上游成品体积超出上限（>${maxBytes} 字节）`,
            retryable: false,
          }),
        );
        return;
      }
      cb(null, chunk);
    },
  });
  return { stream, getBytesRead: () => bytesRead };
}

/** 经 SSRF 防护与流式字节上限拉取远程小体积资源到 Buffer（供同步音频/转写详情/合成成品下载复用） */
export async function fetchSafeRemoteBuffer(
  rawUrl: string,
  opts: SsrfGuardOptions & { readonly maxBytes: number; readonly maxRedirects?: number; readonly timeoutMs?: number },
): Promise<{ readonly buffer: Buffer; readonly contentType: string }> {
  const fetched = await fetchSafeRemoteMediaStream(rawUrl, opts);
  const limiter = createByteLimitTransform(opts.maxBytes);
  fetched.stream.on('error', (err) => limiter.stream.destroy(err));
  limiter.stream.on('error', () => fetched.stream.destroy());
  const piped = fetched.stream.pipe(limiter.stream);
  const chunks: Buffer[] = [];
  for await (const chunk of piped) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return { buffer: Buffer.concat(chunks), contentType: fetched.contentType };
}

/** 判定是否为云元数据或链路本地保留地址（即使允许内网私有化部署也必须拦截） */
function isCloudMetadataOrLinkLocal(rawIp: string): boolean {
  const normalized = rawIp.replace(/^\[|\]$/g, '');
  const ip = normalized.toLowerCase().startsWith('::ffff:') ? normalized.slice(7) : normalized;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number) as [number, number, number, number];
    return a === 0 || (a === 169 && b === 254);
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    return lower === '::' || IPV6_LINK_LOCAL_REGEX.test(lower);
  }
  return false;
}

/**
 * 校验上游模型服务端点 URL（SSRF 防护）：
 * - 强制仅允许 http/https（默认仅 https，allowHttpForLocalMock / allowPrivateNetwork 可放行 http）
 * - 始终拦截云元数据地址（169.254.0.0/16、fe80::/10、0.0.0.0）
 * - 默认拦截私网/回环 IP（allowPrivateIpForTest / allowPrivateNetwork 时允许内网部署）
 */
export async function assertSafeUpstreamUrl(
  rawUrl: string,
  opts: SsrfGuardOptions & { readonly allowPrivateNetwork?: boolean } = {},
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw AppError.of({
      code: 'PROVIDER_MISCONFIGURED',
      httpStatus: 422,
      message: '上游模型服务地址格式非法',
      retryable: false,
    });
  }

  const allowHttp = Boolean(opts.allowHttpForLocalMock || opts.allowPrivateNetwork);
  const allowedProtocols = allowHttp ? ['https:', 'http:'] : ['https:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw AppError.of({
      code: 'PROVIDER_MISCONFIGURED',
      httpStatus: 422,
      message: '上游模型服务协议不被允许',
      retryable: false,
    });
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const allowPrivate = Boolean(opts.allowPrivateIpForTest || opts.allowPrivateNetwork);
  const ipVersion = net.isIP(host);
  if (ipVersion === 4 || ipVersion === 6) {
    if (isCloudMetadataOrLinkLocal(host)) {
      throw AppError.of({
        code: 'PROVIDER_MISCONFIGURED',
        httpStatus: 422,
        message: '拦截云元数据或保留地址（SSRF 防护）',
        retryable: false,
      });
    }
    if (!allowPrivate && isPrivateOrReservedIp(host)) {
      throw AppError.of({
        code: 'PROVIDER_MISCONFIGURED',
        httpStatus: 422,
        message: '拦截私网上游地址（SSRF 防护）',
        retryable: false,
      });
    }
    return parsed;
  }

  const records = await dns.lookup(host, { all: true });
  if (records.length === 0 || records.some((r) => isCloudMetadataOrLinkLocal(r.address))) {
    throw AppError.of({
      code: 'PROVIDER_MISCONFIGURED',
      httpStatus: 422,
      message: '拦截解析至云元数据或保留地址的上游域名（SSRF 防护）',
      retryable: false,
    });
  }
  if (!allowPrivate && records.some((r) => isPrivateOrReservedIp(r.address))) {
    throw AppError.of({
      code: 'PROVIDER_MISCONFIGURED',
      httpStatus: 422,
      message: '拦截解析至私网的上游域名（SSRF 防护）',
      retryable: false,
    });
  }
  return parsed;
}
