import { createHash, createHmac, randomUUID } from 'node:crypto';
import { AppError } from '@lingshu/shared';

import { z } from 'zod';

const credentialSchema = z.object({
  accessKeyId: z.string().trim().regex(/^[A-Za-z0-9]+$/),
  accessKeySecret: z.string().trim().min(1),
}).strict();

type Acs3Credential = z.infer<typeof credentialSchema>;

export function parseAcs3Credential(rawKey: string): Acs3Credential {
  const parsed = credentialSchema.safeParse(decodeCredential(rawKey));
  if (parsed.success) return parsed.data;
  throw AppError.validation({ apiKey: ['请同时填写有效的 AccessKey ID 与 AccessKey Secret'] });
}

function decodeCredential(value: string): unknown {
  const trimmed = value.trim();
  if (trimmed.startsWith('{')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return undefined;
    }
  }
  const sep = trimmed.indexOf(':');
  if (sep > 0 && sep < trimmed.length - 1) {
    return {
      accessKeyId: trimmed.slice(0, sep),
      accessKeySecret: trimmed.slice(sep + 1),
    };
  }
  return undefined;
}

function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function hmacSha256Hex(secret: string, content: string): string {
  return createHmac('sha256', secret).update(content, 'utf8').digest('hex');
}

function formatUtcIso8601(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * 阿里云 OpenAPI V3（ACS3-HMAC-SHA256）RPC Form POST 签名器（零第三方 SDK 依赖）
 * - 适用于内容安全 2.0（green-cip.*.aliyuncs.com，Version: 2022-03-02）
 */
export function signAcs3FormRequest(input: {
  readonly baseUrl: string;
  readonly action: string;
  readonly version: string;
  readonly credential: Acs3Credential;
  readonly formParams: Record<string, string>;
  readonly customHeaders?: Record<string, string>;
  readonly now?: Date;
}): {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
} {
  const parsedUrl = new URL(input.baseUrl);
  if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password ||
      parsedUrl.pathname !== '/' || parsedUrl.search || parsedUrl.hash) {
    throw AppError.validation({ baseUrl: ['请填写审核服务的 HTTPS 根地址'] });
  }
  const bodyParams = new URLSearchParams(input.formParams);
  const body = bodyParams.toString();
  const payloadHash = sha256Hex(body);
  const timestamp = formatUtcIso8601(input.now ?? new Date());
  const nonce = randomUUID();

  // 参与签名的规范请求头（必须全小写并按字典序排序）
  const signableHeaders: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded; charset=utf-8',
    host: parsedUrl.host,
    'x-acs-action': input.action,
    'x-acs-content-sha256': payloadHash,
    'x-acs-date': timestamp,
    'x-acs-signature-nonce': nonce,
    'x-acs-version': input.version,
  };

  const sortedKeys = Object.keys(signableHeaders).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${signableHeaders[k]!.trim()}\n`).join('');
  const signedHeaders = sortedKeys.join(';');

  const canonicalRequest = [
    'POST',
    '/',
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const stringToSign = `ACS3-HMAC-SHA256\n${sha256Hex(canonicalRequest)}`;
  const signature = hmacSha256Hex(input.credential.accessKeySecret, stringToSign);
  const authorization = `ACS3-HMAC-SHA256 Credential=${input.credential.accessKeyId},SignedHeaders=${signedHeaders},Signature=${signature}`;

  // 大小写不同的同名请求头也会破坏签名，因此统一由签名器控制。
  const customHeaders = Object.entries(input.customHeaders ?? {}).filter(([name]) => {
    const key = name.toLowerCase();
    return key !== 'authorization' && !key.startsWith('x-acs-') && !(key in signableHeaders);
  });
  return {
    url: parsedUrl.href,
    headers: {
      Accept: 'application/json',
      ...Object.fromEntries(customHeaders),
      'Content-Type': signableHeaders['content-type']!,
      'x-acs-action': input.action,
      'x-acs-version': input.version,
      'x-acs-date': timestamp,
      'x-acs-signature-nonce': nonce,
      'x-acs-content-sha256': payloadHash,
      Authorization: authorization,
    },
    body,
  };
}
