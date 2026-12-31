import { lookup as dnsLookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { AppError } from '@lingshu/shared';
import { assertSafeRemoteIp, assertSafeRemoteUrl } from '../domain/ssrf-policy.js';

export const MAX_TOOL_RESPONSE_BYTES = 1_048_576; // 1MB 硬截断上限（BR-10）

export interface SsrfSafeFetchOptions {
  readonly allowLocalhostDev: boolean;
  readonly maxRedirects?: number;
  readonly defaultTimeoutMs?: number;
  /** 可选自定义 DNS lookup（供单测注入，默认使用 node:dns/promises） */
  readonly dnsLookupImpl?: (hostname: string) => Promise<readonly LookupAddress[]>;
}

/** 构造在 TCP 建连瞬间校验全部 A/AAAA 记录的防 DNS Rebinding lookup 函数（完整兼容 Node 20+/24 autoSelectFamily options.all） */
export function createSafeLookup(
  allowLocalhostDev: boolean,
  dnsLookupImpl?: (hostname: string) => Promise<readonly LookupAddress[]>,
): LookupFunction {
  const resolveDns = dnsLookupImpl ?? ((host: string) => dnsLookup(host, { all: true }));
  return (hostname, options, callback) => {
    const returnAll = typeof options === 'object' && options !== null && options.all === true;
    resolveDns(hostname)
      .then((records) => {
        if (records.length === 0) {
          throw AppError.of({
            code: 'CONNECTOR_SSRF_BLOCKED',
            httpStatus: 403,
            message: `域名解析为空：${hostname}`,
          });
        }
        for (const rec of records) {
          assertSafeRemoteIp(rec.address, allowLocalhostDev);
        }
        if (returnAll) {
          (callback as (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void)(
            null,
            records.map((r) => ({ address: r.address, family: r.family })),
          );
          return;
        }
        const first = records[0]!;
        callback(null, first.address, first.family);
      })
      .catch((err) => {
        if (returnAll) {
          (callback as (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void)(
            err as NodeJS.ErrnoException,
            [],
          );
          return;
        }
        callback(err as NodeJS.ErrnoException, '', 4);
      });
  };
}

async function serializeBody(body: BodyInit | null | undefined): Promise<Buffer | undefined> {
  if (body === null || body === undefined) return undefined;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), 'utf8');
  // 兼容 ReadableStream / Blob
  const res = new Response(body);
  return Buffer.from(await res.arrayBuffer());
}

function sendSingleHopRequest(
  targetUrl: URL,
  init: RequestInit,
  safeLookup: LookupFunction,
  bodyBuffer: Buffer | undefined,
  timeoutMs: number,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const isHttps = targetUrl.protocol === 'https:';
    const transport = isHttps ? https : http;
    const headersObj: Record<string, string> = {};
    if (init.headers) {
      const h = new Headers(init.headers);
      h.forEach((value, key) => {
        headersObj[key] = value;
      });
    }
    if (bodyBuffer && !headersObj['content-length']) {
      headersObj['content-length'] = String(bodyBuffer.byteLength);
    }

    const req = transport.request(
      {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname,
        port: targetUrl.port || (isHttps ? 443 : 80),
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: (init.method ?? 'GET').toUpperCase(),
        headers: headersObj,
        lookup: safeLookup,
        timeout: timeoutMs,
      },
      (res) => {
        const responseHeaders = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (v === undefined) continue;
          if (Array.isArray(v)) {
            for (const item of v) responseHeaders.append(k, item);
          } else {
            responseHeaders.set(k, v);
          }
        }
        const status = res.statusCode ?? 500;
        const noBodyStatus = status === 204 || status === 205 || status === 304;
        const stream = noBodyStatus
          ? null
          : new ReadableStream<Uint8Array>({
              start(controller) {
                res.on('data', (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)));
                res.on('end', () => controller.close());
                res.on('error', (err) => controller.error(err));
              },
              cancel() {
                res.destroy();
              },
            });
        resolve(new Response(stream, { status, statusText: res.statusMessage ?? '', headers: responseHeaders }));
      },
    );

    const onAbort = () => {
      req.destroy(new DOMException('请求已中止', 'AbortError'));
    };
    if (init.signal) {
      if (init.signal.aborted) {
        onAbort();
        return;
      }
      init.signal.addEventListener('abort', onAbort, { once: true });
    }

    req.on('timeout', () => {
      req.destroy(new Error('外部请求超时'));
    });
    req.on('error', (err) => {
      if (init.signal) init.signal.removeEventListener('abort', onAbort);
      reject(err);
    });
    req.on('close', () => {
      if (init.signal) init.signal.removeEventListener('abort', onAbort);
    });

    if (bodyBuffer) req.write(bodyBuffer);
    req.end();
  });
}

/**
 * 构造防 DNS Rebinding + 逐跳重定向复检 + 跨 origin 剥离认证头的安全 fetch（D6 / BR-05 / P2-1）
 * 直接兼容标准 Web fetch 签名，可注入 @modelcontextprotocol/sdk 与 HTTP-to-MCP 桥接器。
 */
export function createSsrfSafeFetch(opts: SsrfSafeFetchOptions): typeof fetch {
  const maxRedirects = opts.maxRedirects ?? 3;
  const defaultTimeoutMs = opts.defaultTimeoutMs ?? 15_000;
  const safeLookup = createSafeLookup(opts.allowLocalhostDev, opts.dnsLookupImpl);

  return async function ssrfSafeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    let currentUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    let currentInit: RequestInit = {
      method: input instanceof Request ? input.method : undefined,
      headers: input instanceof Request ? input.headers : undefined,
      ...init,
    };
    let bodyBuffer = await serializeBody(
      currentInit.body !== undefined ? currentInit.body : input instanceof Request ? input.body : undefined,
    );

    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const parsedUrl = assertSafeRemoteUrl(currentUrl, opts.allowLocalhostDev);
      const res = await sendSingleHopRequest(parsedUrl, currentInit, safeLookup, bodyBuffer, defaultTimeoutMs);
      if (currentInit.redirect === 'manual') return res;
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) return res;
        // 丢弃 3xx 响应体，避免句柄泄漏
        await res.body?.cancel().catch(() => undefined);
        const nextUrl = new URL(location, currentUrl).toString();
        // P2-1：跨 origin 重定向自动剥离所有敏感认证头与非安全自定义认证头，防止凭证泄露给第三方域名
        if (new URL(nextUrl).origin !== parsedUrl.origin && currentInit.headers) {
          const sanitized = new Headers(currentInit.headers);
          for (const key of Array.from(sanitized.keys())) {
            const lower = key.toLowerCase();
            if (
              lower === 'authorization' ||
              lower === 'cookie' ||
              lower === 'x-api-key' ||
              lower.includes('token') ||
              lower.includes('secret') ||
              lower.includes('api-key') ||
              lower.includes('apikey')
            ) {
              sanitized.delete(key);
            }
          }
          currentInit = { ...currentInit, headers: sanitized };
        }
        // HTTP 301/302/303 重定向按规范将 POST 转为 GET 并清空请求体
        const methodUpper = (currentInit.method ?? 'GET').toUpperCase();
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && methodUpper === 'POST')) {
          currentInit = { ...currentInit, method: 'GET', body: undefined };
          bodyBuffer = undefined;
        }
        currentUrl = nextUrl;
        continue;
      }
      return res;
    }

    throw AppError.of({
      code: 'CONNECTOR_SSRF_BLOCKED',
      httpStatus: 400,
      message: `外部请求重定向次数超限（最大 ${maxRedirects} 跳）`,
    });
  };
}

/** 流式读取响应体，超过字节上限立即 cancel() 并抛出 TOOL_RESPONSE_TOO_LARGE（BR-10） */
export async function readResponseWithByteLimit(
  res: Response,
  maxBytes = MAX_TOOL_RESPONSE_BYTES,
): Promise<{ readonly text: string; readonly bytes: number }> {
  if (!res.body) return { text: '', bytes: 0 };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw AppError.of({
          code: 'TOOL_RESPONSE_TOO_LARGE',
          httpStatus: 413,
          message: `外部工具响应体积超过上限（最大 ${maxBytes} 字节）`,
        });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  return { text: merged.toString('utf8'), bytes: total };
}
