import { createHash, createHmac } from 'node:crypto';
import { AppError, type HttpSigningStrategy } from '@lingshu/shared';

export interface SignableHttpRequest {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
}

export interface HttpSigningInput {
  readonly strategy: HttpSigningStrategy;
  readonly request: SignableHttpRequest;
  readonly args: Record<string, unknown>;
  readonly signingSecret?: string;
  readonly signingMeta?: Readonly<Record<string, string>>;
  readonly nowMs?: number;
}

/**
 * 对编译后的 HTTP 请求执行受控内置密码学签名（零外部脚本执行、零新第三方依赖、密钥仅在内存瞬时使用）
 */
export function applyHttpSigning(input: HttpSigningInput): SignableHttpRequest {
  if (input.strategy === 'NONE') return input.request;
  const secret = input.signingSecret?.trim();
  if (!secret) {
    throw AppError.of({
      code: 'CONNECTOR_AUTH_REQUIRED',
      httpStatus: 401,
      message: '缺少接口签名密钥，请检查连接器凭证配置',
    });
  }

  const nowMs = input.nowMs ?? Date.now();

  if (input.strategy === 'HMAC_SHA256_BODY_TIMESTAMP') {
    const timestamp = String(Math.floor(nowMs / 1000));
    const sign = createHmac('sha256', `${timestamp}\n${secret}`).update('').digest('base64');
    const parsedBody = input.request.body
      ? (JSON.parse(input.request.body) as Record<string, unknown>)
      : {};
    return {
      url: input.request.url,
      headers: { ...input.request.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...parsedBody, timestamp, sign }),
    };
  }

  if (input.strategy === 'HMAC_SHA256_QUERY_TIMESTAMP') {
    const timestamp = String(nowMs);
    const sign = createHmac('sha256', secret).update(`${timestamp}\n${secret}`).digest('base64');
    const urlObj = new URL(input.request.url);
    urlObj.searchParams.set('timestamp', timestamp);
    urlObj.searchParams.set('sign', sign);
    return {
      url: urlObj.toString(),
      headers: { ...input.request.headers },
      body: input.request.body,
    };
  }

  if (input.strategy === 'MD5_FORM_PARAM_KEY_CUSTOMER') {
    const customer = input.signingMeta?.customer?.trim();
    if (!customer) {
      throw AppError.validation({ customer: ['缺少物流接口商户编号（customer）配置'] });
    }
    const paramJson = JSON.stringify(input.args);
    const sign = createHash('md5')
      .update(`${paramJson}${secret}${customer}`, 'utf8')
      .digest('hex')
      .toUpperCase();
    const formBody = new URLSearchParams({ customer, sign, param: paramJson }).toString();
    return {
      url: input.request.url,
      headers: {
        ...input.request.headers,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: formBody,
    };
  }

  return input.request;
}
