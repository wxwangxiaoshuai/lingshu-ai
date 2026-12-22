import { Readable } from 'node:stream';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { AppError, type Logger } from '@lingshu/shared';
import {
  StorageProviderUnavailableError,
  type HeadObjectOutput,
  type StorageProviderPort,
} from './storage-provider.port.js';
import {
  collectReadableToBuffer,
  putTencentCosObjectStream,
} from './tencent-cos-stream.js';

const COS_HTTP_TIMEOUT_MS = 5_000;

/** RFC 3986 严格百分号编码（COS V5 签名规范要求 !'()* 均需大写十六进制编码） */
export function cosUriEncode(input: string, encodeSlash = true): string {
  return encodeURIComponent(input)
    .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%2F/gi, encodeSlash ? '%2F' : '/');
}

function sha1Hex(data: string): string {
  return createHash('sha1').update(data, 'utf8').digest('hex');
}

function hmacSha1Hex(key: string, data: string): string {
  return createHmac('sha1', key).update(data, 'utf8').digest('hex');
}

export interface CosV5SignInput {
  readonly secretId: string;
  readonly secretKey: string;
  readonly method: 'PUT' | 'POST' | 'GET' | 'HEAD' | 'DELETE';
  readonly pathname: string;
  readonly headers: Record<string, string>;
  readonly queryParams?: Record<string, string>;
  readonly startTimestampSec: number;
  readonly endTimestampSec: number;
}

/**
 * 腾讯云 COS V5 标准签名构造器（纯函数，可直接对照官方测试向量单测）
 * 规范：SignKey = HMAC-SHA1(SecretKey, KeyTime) -> HttpString -> StringToSign -> Signature
 */
export function buildCosV5Authorization(input: CosV5SignInput): {
  authorization: string;
  keyTime: string;
  headerList: string;
  urlParamList: string;
  signature: string;
} {
  const keyTime = `${input.startTimestampSec};${input.endTimestampSec}`;
  const signKey = hmacSha1Hex(input.secretKey, keyTime);

  const normalizedHeaders = Object.entries(input.headers)
    .map(([k, v]) => [k.trim().toLowerCase(), v.trim()] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const headerList = normalizedHeaders.map(([k]) => cosUriEncode(k)).join(';');
  const httpHeaders = normalizedHeaders.map(([k, v]) => `${cosUriEncode(k)}=${cosUriEncode(v)}`).join('&');

  const normalizedParams = Object.entries(input.queryParams ?? {})
    .map(([k, v]) => [k.trim().toLowerCase(), v] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const urlParamList = normalizedParams.map(([k]) => cosUriEncode(k)).join(';');
  const httpParameters = normalizedParams.map(([k, v]) => `${cosUriEncode(k)}=${cosUriEncode(v)}`).join('&');

  const canonicalPath = input.pathname.startsWith('/') ? input.pathname : `/${input.pathname}`;
  const httpString = `${input.method.toLowerCase()}\n${canonicalPath}\n${httpParameters}\n${httpHeaders}\n`;
  const stringToSign = `sha1\n${keyTime}\n${sha1Hex(httpString)}\n`;
  const signature = hmacSha1Hex(signKey, stringToSign);

  const authorization = [
    'q-sign-algorithm=sha1',
    `q-ak=${input.secretId}`,
    `q-sign-time=${keyTime}`,
    `q-key-time=${keyTime}`,
    `q-header-list=${headerList}`,
    `q-url-param-list=${urlParamList}`,
    `q-signature=${signature}`,
  ].join('&');

  return { authorization, keyTime, headerList, urlParamList, signature };
}

export interface MockCosObject {
  readonly objectKey: string;
  readonly contentType: string;
  readonly contentLength: number;
  readonly etag: string;
  readonly body: Buffer;
  readonly uploadedAt: Date;
}

export interface MockCosPendingToken {
  readonly exclusive?: boolean;
  readonly token: string;
  readonly objectKey: string;
  readonly expectedContentType: string;
  readonly expectedContentLength: number;
  readonly expiresAt: Date;
}

export interface MockTencentCosHandle {
  readonly adapter: StorageProviderPort;
  readonly objects: Map<string, MockCosObject>;
  readonly pendingTokens: Map<string, MockCosPendingToken>;
  /** 供 /api/v1/public/storage/mock-upload/:token 路由写入模拟对象并强校 Header */
  handleMockUpload(input: {
    token: string;
    contentType: string;
    body: Buffer;
  }): { ok: true; etag: string } | { ok: false; status: number; message: string };
}

/** 腾讯云 COS 协议级 Mock 适配器（开发/CI 零外网依赖，支持真实 PUT 路由联调与头强校验） */
export function createMockTencentCosAdapter(opts: {
  bucketName?: string;
  baseUploadUrl?: string;
  baseDownloadUrl?: string;
  now?: () => Date;
} = {}): MockTencentCosHandle {
  const bucketName = opts.bucketName ?? 'lingshu-mock-bucket';
  const baseUploadUrl = opts.baseUploadUrl ?? '/api/v1/public/storage/mock-upload';
  const baseDownloadUrl = opts.baseDownloadUrl ?? '/api/v1/public/storage/mock-download';
  const nowFn = opts.now ?? (() => new Date());

  const objects = new Map<string, MockCosObject>();
  const pendingTokens = new Map<string, MockCosPendingToken>();

  const adapter: StorageProviderPort = {
    getProviderCode: () => 'TENCENT_COS',
    getBucketName: () => bucketName,

    async presignUpload(input) {
      const token = randomBytes(16).toString('hex');
      const expiresAt = new Date(nowFn().getTime() + input.expiresInSeconds * 1000);
      pendingTokens.set(token, {
        token,
        objectKey: input.objectKey,
        expectedContentType: input.contentType,
        exclusive: input.exclusive,
        expectedContentLength: input.contentLength,
        expiresAt,
      });
      return {
        uploadUrl: `${baseUploadUrl}/${token}`,
        method: 'PUT',
        headers: {
          'Content-Type': input.contentType,
          'Content-Length': String(input.contentLength),
        },
        expiresAt,
      };
    },

    async putObjectStream(input) {
      const body = await collectReadableToBuffer(input.body);
      const etag = `"${createHash('md5').update(body).digest('hex')}"`;
      const normalizedType = input.contentType.split(';')[0]?.trim().toLowerCase() || 'application/octet-stream';
      objects.set(input.objectKey, {
        objectKey: input.objectKey,
        contentType: normalizedType,
        contentLength: body.byteLength,
        etag,
        body,
        uploadedAt: nowFn(),
      });
      return { etag, contentLength: body.byteLength };
    },

    async headObject(objectKey): Promise<HeadObjectOutput> {
      const obj = objects.get(objectKey);
      if (!obj) return { exists: false };
      return {
        exists: true,
        contentLength: obj.contentLength,
        contentType: obj.contentType,
        etag: obj.etag,
      };
    },

    async presignDownload(input) {
      const expiresAt = new Date(nowFn().getTime() + input.expiresInSeconds * 1000);
      const sig = sha1Hex(`${input.objectKey}:${expiresAt.getTime()}`).slice(0, 16);
      return {
        downloadUrl: `${baseDownloadUrl}/${bucketName}/${cosUriEncode(input.objectKey, false)}?sign=${sig}&expires=${Math.floor(expiresAt.getTime() / 1000)}`,
        expiresAt,
      };
    },

    async getObjectBuffer(objectKey) {
      const obj = objects.get(objectKey);
      if (!obj) {
        throw AppError.of({ code: 'FILE_NOT_FOUND', httpStatus: 404, message: '模拟对象存储文件不存在' });
      }
      return Buffer.from(obj.body);
    },

    async deleteObject(objectKey) {
      objects.delete(objectKey);
    },
  };

  return {
    adapter,
    objects,
    pendingTokens,
    handleMockUpload({ token, contentType, body }) {
      const ticket = pendingTokens.get(token);
      if (!ticket) {
        return { ok: false, status: 403, message: '无效的上传凭证' };
      }
      if (ticket.expiresAt.getTime() <= nowFn().getTime()) {
        pendingTokens.delete(token);
        return { ok: false, status: 403, message: '上传凭证已过期' };
      }
      const normalizedType = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
      if (normalizedType !== ticket.expectedContentType.toLowerCase()) {
        return { ok: false, status: 403, message: 'Content-Type 与预签名声明不匹配' };
      }
      if (ticket.exclusive && objects.has(ticket.objectKey)) {
        return { ok:false, status:403, message:'禁止覆盖已上传的文件' };
      }
      if (body.byteLength !== ticket.expectedContentLength) {
        return { ok: false, status: 403, message: 'Content-Length 与预签名声明不匹配' };
      }
      const etag = `"${createHash('md5').update(body).digest('hex')}"`;
      objects.set(ticket.objectKey, {
        objectKey: ticket.objectKey,
        contentType: normalizedType,
        contentLength: body.byteLength,
        etag,
        body,
        uploadedAt: nowFn(),
      });
      pendingTokens.delete(token);
      return { ok: true, etag };
    },
  };
}

export interface ProdTencentCosConfig {
  readonly secretId: string;
  readonly secretKey: string;
  readonly bucket: string;
  readonly region: string;
  readonly endpoint?: string;
  readonly logger: Logger;
}

/** 腾讯云 COS 生产适配器（Node 24 原生 fetch + COS V5 签名，零重型 SDK 依赖） */
export function createProdTencentCosAdapter(config: ProdTencentCosConfig): StorageProviderPort {
  const host = config.endpoint
    ? new URL(config.endpoint).host
    : `${config.bucket}.cos.${config.region}.myqcloud.com`;
  const protocol = config.endpoint ? new URL(config.endpoint).protocol : 'https:';

  function buildObjectUrl(objectKey: string, query?: string): string {
    const encodedPath = cosUriEncode(objectKey, false);
    const base = `${protocol}//${host}/${encodedPath}`;
    return query ? `${base}?${query}` : base;
  }

  return {
    getProviderCode: () => 'TENCENT_COS',
    getBucketName: () => config.bucket,

    async presignUpload(input) {
      const nowSec = Math.floor(Date.now() / 1000);
      const endSec = nowSec + input.expiresInSeconds;
      // 素材直传锁定字节和不可覆盖头，实际长度由浏览器随请求体自动发送。
      const headers = {
        host,
        'content-type': input.contentType,
        ...(input.exclusive ? {'content-length':String(input.contentLength),'x-cos-forbid-overwrite':'true'} : {}),
      };
      const signed = buildCosV5Authorization({
        secretId: config.secretId,
        secretKey: config.secretKey,
        method: 'PUT',
        pathname: `/${input.objectKey}`,
        headers,
        startTimestampSec: nowSec,
        endTimestampSec: endSec,
      });
      return {
        uploadUrl: buildObjectUrl(input.objectKey, signed.authorization),
        method: 'PUT',
        headers: {
          'Content-Type': input.contentType,
          ...(input.exclusive ? {'x-cos-forbid-overwrite':'true'} : {}),
        },
        expiresAt: new Date(endSec * 1000),
      };
    },

    async putObjectStream(input) {
      return putTencentCosObjectStream(
        {
          host,
          protocol,
          buildObjectUrl,
          logger: config.logger,
          signRequest({ method, pathname, headers, queryParams, expiresSec = 300 }) {
            const nowSec = Math.floor(Date.now() / 1000);
            return buildCosV5Authorization({
              secretId: config.secretId,
              secretKey: config.secretKey,
              method,
              pathname,
              headers,
              queryParams,
              startTimestampSec: nowSec,
              endTimestampSec: nowSec + expiresSec,
            }).authorization;
          },
        },
        input,
      );
    },

    async headObject(objectKey): Promise<HeadObjectOutput> {
      const nowSec = Math.floor(Date.now() / 1000);
      const signed = buildCosV5Authorization({
        secretId: config.secretId,
        secretKey: config.secretKey,
        method: 'HEAD',
        pathname: `/${objectKey}`,
        headers: { host },
        startTimestampSec: nowSec,
        endTimestampSec: nowSec + 60,
      });
      try {
        const res = await fetch(buildObjectUrl(objectKey), {
          method: 'HEAD',
          headers: { Authorization: signed.authorization },
          signal: AbortSignal.timeout(COS_HTTP_TIMEOUT_MS),
        });
        if (res.status === 404) return { exists: false };
        if (!res.ok) {
          throw new StorageProviderUnavailableError('TENCENT_COS', `COS headObject 返回异常状态 ${res.status}`);
        }
        const lenHeader = res.headers.get('content-length');
        return {
          exists: true,
          contentLength: lenHeader ? Number(lenHeader) : undefined,
          contentType: res.headers.get('content-type')?.split(';')[0]?.trim(),
          etag: res.headers.get('etag') ?? undefined,
        };
      } catch (err) {
        if (err instanceof StorageProviderUnavailableError) throw err;
        config.logger.warn({ err, objectKey }, 'COS headObject 网络调用失败');
        throw new StorageProviderUnavailableError('TENCENT_COS', '对象存储核验服务暂时不可用', err);
      }
    },

    async presignDownload(input) {
      const nowSec = Math.floor(Date.now() / 1000);
      const endSec = nowSec + input.expiresInSeconds;
      const signed = buildCosV5Authorization({
        secretId: config.secretId,
        secretKey: config.secretKey,
        method: 'GET',
        pathname: `/${input.objectKey}`,
        headers: { host },
        startTimestampSec: nowSec,
        endTimestampSec: endSec,
      });
      return {
        downloadUrl: buildObjectUrl(input.objectKey, signed.authorization),
        expiresAt: new Date(endSec * 1000),
      };
    },

    async readRange(objectKey, start, end) {
      const { downloadUrl } = await this.presignDownload({ objectKey, expiresInSeconds: 120 });
      const response = await fetch(downloadUrl, {
        redirect: 'error', headers: { Range: `bytes=${start}-${end}` },
        signal: AbortSignal.timeout(COS_HTTP_TIMEOUT_MS * 3),
      });
      if (response.status !== 206 || !response.body ||
        !response.headers.get('content-range')?.startsWith(`bytes ${start}-${end}/`)) {
        await response.body?.cancel();
        throw new StorageProviderUnavailableError('TENCENT_COS', '媒体范围读取失败');
      }
      const reader = response.body.getReader();
      return Readable.from((async function* () {
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) return;
            yield chunk.value;
          }
        } finally {
          await reader.cancel();
        }
      })(), { objectMode: false });
    },

    async getObjectBuffer(objectKey) {
      const nowSec = Math.floor(Date.now() / 1000);
      const signed = buildCosV5Authorization({
        secretId: config.secretId,
        secretKey: config.secretKey,
        method: 'GET',
        pathname: `/${objectKey}`,
        headers: { host },
        startTimestampSec: nowSec,
        endTimestampSec: nowSec + 120,
      });
      try {
        const res = await fetch(buildObjectUrl(objectKey), {
          method: 'GET',
          headers: { Authorization: signed.authorization },
          signal: AbortSignal.timeout(COS_HTTP_TIMEOUT_MS * 3),
        });
        if (res.status === 404) {
          throw AppError.of({ code: 'FILE_NOT_FOUND', httpStatus: 404, message: '对象存储文件不存在' });
        }
        if (!res.ok) {
          throw new StorageProviderUnavailableError('TENCENT_COS', `COS getObjectBuffer 返回异常状态 ${res.status}`);
        }
        return Buffer.from(await res.arrayBuffer());
      } catch (err) {
        if (err instanceof AppError || err instanceof StorageProviderUnavailableError) throw err;
        config.logger.warn({ err, objectKey }, 'COS getObjectBuffer 网络调用失败');
        throw new StorageProviderUnavailableError('TENCENT_COS', '对象存储读取服务暂时不可用', err);
      }
    },

    async deleteObject(objectKey) {
      const nowSec = Math.floor(Date.now() / 1000);
      const signed = buildCosV5Authorization({
        secretId: config.secretId,
        secretKey: config.secretKey,
        method: 'DELETE',
        pathname: `/${objectKey}`,
        headers: { host },
        startTimestampSec: nowSec,
        endTimestampSec: nowSec + 60,
      });
      try {
        const res = await fetch(buildObjectUrl(objectKey), {
          method: 'DELETE',
          headers: { Authorization: signed.authorization },
          signal: AbortSignal.timeout(COS_HTTP_TIMEOUT_MS),
        });
        if (res.status === 404 || res.ok) return;
        throw new StorageProviderUnavailableError('TENCENT_COS', `COS deleteObject 返回异常状态 ${res.status}`);
      } catch (err) {
        if (err instanceof StorageProviderUnavailableError) throw err;
        config.logger.warn({ err, objectKey }, 'COS deleteObject 网络调用失败');
        throw new StorageProviderUnavailableError('TENCENT_COS', '对象存储删除服务暂时不可用', err);
      }
    },
  };
}
