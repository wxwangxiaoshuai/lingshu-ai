import http from 'node:http';
import https from 'node:https';
import type { Readable } from 'node:stream';
import type { Logger } from '@lingshu/shared';
import {
  StorageProviderUnavailableError,
  type PutObjectStreamInput,
  type PutObjectStreamOutput,
} from './storage-provider.port.js';

/** 腾讯云 COS 分片上传每片阈值（5MB，堆内存峰值恒定 <= 10MB，满足 NFR-03 < 32MB 红线） */
const MULTIPART_CHUNK_BYTES = 5 * 1024 * 1024;
const STREAM_UPLOAD_TIMEOUT_MS = 120_000;

export interface CosStreamSignFn {
  (input: {
    readonly method: 'PUT' | 'POST' | 'DELETE';
    readonly pathname: string;
    readonly headers: Record<string, string>;
    readonly queryParams?: Record<string, string>;
    readonly expiresSec?: number;
  }): string;
}

export interface CosStreamUploadDeps {
  readonly host: string;
  readonly protocol: string;
  readonly buildObjectUrl: (objectKey: string, query?: string) => string;
  readonly signRequest: CosStreamSignFn;
  readonly logger: Logger;
}

/** 已知 contentLength 时直接以 Node 原生流式 PUT 上传 COS（零全量缓冲） */
function putKnownLengthStream(
  deps: CosStreamUploadDeps,
  input: PutObjectStreamInput & { readonly contentLength: number },
): Promise<PutObjectStreamOutput> {
  const auth = deps.signRequest({
    method: 'PUT',
    pathname: `/${input.objectKey}`,
    headers: {
      host: deps.host,
      'content-type': input.contentType,
      'content-length': String(input.contentLength),
    },
    expiresSec: 300,
  });

  const targetUrl = new URL(deps.buildObjectUrl(input.objectKey));
  const transport = targetUrl.protocol === 'https:' ? https : http;

  return new Promise<PutObjectStreamOutput>((resolve, reject) => {
    const req = transport.request(
      targetUrl,
      {
        method: 'PUT',
        timeout: STREAM_UPLOAD_TIMEOUT_MS,
        headers: {
          Authorization: auth,
          'Content-Type': input.contentType,
          'Content-Length': String(input.contentLength),
        },
      },
      (res) => {
        res.resume();
        const status = res.statusCode ?? 0;
        if (status >= 200 && status < 300) {
          resolve({
            etag: String(res.headers.etag ?? ''),
            contentLength: input.contentLength,
          });
          return;
        }
        reject(new StorageProviderUnavailableError('TENCENT_COS', `COS 流式上传返回异常状态 ${status}`));
      },
    );
    req.on('timeout', () => {
      req.destroy(new StorageProviderUnavailableError('TENCENT_COS', 'COS 流式上传超时'));
    });
    req.on('error', (err) => {
      if (err instanceof StorageProviderUnavailableError) {
        reject(err);
      } else {
        reject(new StorageProviderUnavailableError('TENCENT_COS', 'COS 流式上传网络失败', err));
      }
    });
    input.body.on('error', (err) => {
      req.destroy(err);
      reject(err);
    });
    input.body.pipe(req);
  });
}

async function initiateMultipartUpload(
  deps: CosStreamUploadDeps,
  objectKey: string,
  contentType: string,
): Promise<string> {
  const auth = deps.signRequest({
    method: 'POST',
    pathname: `/${objectKey}`,
    headers: { host: deps.host, 'content-type': contentType },
    queryParams: { uploads: '' },
    expiresSec: 120,
  });
  const res = await fetch(deps.buildObjectUrl(objectKey, 'uploads'), {
    method: 'POST',
    headers: { Authorization: auth, 'Content-Type': contentType },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new StorageProviderUnavailableError('TENCENT_COS', `COS InitiateMultipartUpload 失败 (${res.status})`);
  }
  const xml = await res.text();
  const match = /<UploadId>([^<]+)<\/UploadId>/.exec(xml);
  if (!match?.[1]) {
    throw new StorageProviderUnavailableError('TENCENT_COS', 'COS InitiateMultipartUpload 未返回 UploadId');
  }
  return match[1];
}

async function uploadSinglePart(
  deps: CosStreamUploadDeps,
  objectKey: string,
  uploadId: string,
  partNumber: number,
  chunk: Buffer,
): Promise<{ readonly partNumber: number; readonly etag: string }> {
  const queryParams = { partNumber: String(partNumber), uploadId };
  const auth = deps.signRequest({
    method: 'PUT',
    pathname: `/${objectKey}`,
    headers: { host: deps.host, 'content-length': String(chunk.byteLength) },
    queryParams,
    expiresSec: 300,
  });
  const url = deps.buildObjectUrl(objectKey, `partNumber=${partNumber}&uploadId=${encodeURIComponent(uploadId)}`);
  const res = await fetch(url, {
    method: 'PUT',
    headers: { Authorization: auth, 'Content-Length': String(chunk.byteLength) },
    body: new Uint8Array(chunk),
    signal: AbortSignal.timeout(STREAM_UPLOAD_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new StorageProviderUnavailableError('TENCENT_COS', `COS 分片 ${partNumber} 上传失败 (${res.status})`);
  }
  const etag = res.headers.get('etag') ?? '';
  return { partNumber, etag };
}

async function completeMultipartUpload(
  deps: CosStreamUploadDeps,
  objectKey: string,
  uploadId: string,
  parts: ReadonlyArray<{ readonly partNumber: number; readonly etag: string }>,
): Promise<string> {
  const partsXml = parts
    .map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${p.etag}</ETag></Part>`)
    .join('');
  const body = `<CompleteMultipartUpload>${partsXml}</CompleteMultipartUpload>`;
  const auth = deps.signRequest({
    method: 'POST',
    pathname: `/${objectKey}`,
    headers: {
      host: deps.host,
      'content-type': 'application/xml',
      'content-length': String(Buffer.byteLength(body)),
    },
    queryParams: { uploadId },
    expiresSec: 120,
  });
  const res = await fetch(deps.buildObjectUrl(objectKey, `uploadId=${encodeURIComponent(uploadId)}`), {
    method: 'POST',
    headers: { Authorization: auth, 'Content-Type': 'application/xml' },
    body,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new StorageProviderUnavailableError('TENCENT_COS', `COS CompleteMultipartUpload 失败 (${res.status})`);
  }
  const xml = await res.text();
  return /<ETag>([^<]+)<\/ETag>/.exec(xml)?.[1] ?? '';
}

/** 异常清理已上传分片，防止 COS 存储桶残留孤儿分片计费（D3 / DR-06） */
async function abortMultipartUpload(
  deps: CosStreamUploadDeps,
  objectKey: string,
  uploadId: string,
): Promise<void> {
  try {
    const auth = deps.signRequest({
      method: 'DELETE',
      pathname: `/${objectKey}`,
      headers: { host: deps.host },
      queryParams: { uploadId },
      expiresSec: 60,
    });
    await fetch(deps.buildObjectUrl(objectKey, `uploadId=${encodeURIComponent(uploadId)}`), {
      method: 'DELETE',
      headers: { Authorization: auth },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (abortErr) {
    deps.logger.warn({ err: abortErr, objectKey, uploadId }, 'COS AbortMultipartUpload 清理失败');
  }
}

/** 未知长度流使用 COS 分片上传（每片 5MB），任意异常自动调用 AbortMultipartUpload */
async function putUnknownLengthMultipart(
  deps: CosStreamUploadDeps,
  input: PutObjectStreamInput,
): Promise<PutObjectStreamOutput> {
  const uploadId = await initiateMultipartUpload(deps, input.objectKey, input.contentType);
  const completedParts: Array<{ partNumber: number; etag: string }> = [];
  let totalBytes = 0;
  let partNumber = 1;
  let buffered: Buffer[] = [];
  let bufferedLen = 0;

  try {
    for await (const rawChunk of input.body as AsyncIterable<Buffer | Uint8Array>) {
      const buf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      buffered.push(buf);
      bufferedLen += buf.byteLength;
      totalBytes += buf.byteLength;

      while (bufferedLen >= MULTIPART_CHUNK_BYTES) {
        const merged = Buffer.concat(buffered, bufferedLen);
        const part = merged.subarray(0, MULTIPART_CHUNK_BYTES);
        const rest = merged.subarray(MULTIPART_CHUNK_BYTES);
        const uploaded = await uploadSinglePart(deps, input.objectKey, uploadId, partNumber, part);
        completedParts.push(uploaded);
        partNumber += 1;
        buffered = rest.byteLength > 0 ? [rest] : [];
        bufferedLen = rest.byteLength;
      }
    }

    if (bufferedLen > 0 || completedParts.length === 0) {
      const tail = bufferedLen > 0 ? Buffer.concat(buffered, bufferedLen) : Buffer.alloc(0);
      const uploaded = await uploadSinglePart(deps, input.objectKey, uploadId, partNumber, tail);
      completedParts.push(uploaded);
    }

    const etag = await completeMultipartUpload(deps, input.objectKey, uploadId, completedParts);
    return { etag, contentLength: totalBytes };
  } catch (err) {
    await abortMultipartUpload(deps, input.objectKey, uploadId);
    throw err;
  }
}

/** 统一入口：已知长度直传流式 PUT，未知长度走 5MB 分片上传（异常自动 Abort） */
export async function putTencentCosObjectStream(
  deps: CosStreamUploadDeps,
  input: PutObjectStreamInput,
): Promise<PutObjectStreamOutput> {
  if (input.contentLength !== undefined && input.contentLength > 0) {
    return putKnownLengthStream(deps, { ...input, contentLength: input.contentLength });
  }
  return putUnknownLengthMultipart(deps, input);
}

/** 消费任意 Node Readable 并安全归并（供 Mock 适配器验证流式转存与大小） */
export async function collectReadableToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const rawChunk of stream as AsyncIterable<Buffer | Uint8Array>) {
    chunks.push(Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk));
  }
  return Buffer.concat(chunks);
}
