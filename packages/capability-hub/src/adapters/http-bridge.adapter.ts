import { AppError, type ConnectorHttpToolSpec } from '@lingshu/shared';
import { compileHttpRequest } from '../domain/http-compiler.js';
import { applyHttpSigning } from '../domain/http-signer.js';
import { extractByJsonPath } from '../domain/jsonpath-lite.js';
import { MAX_TOOL_RESPONSE_BYTES, readResponseWithByteLimit } from '../security/ssrf-fetch.js';
import { ConnectorAuthRequiredError, parseWwwAuthenticateHeader } from './errors.js';

export interface HttpBridgeCallParams {
  readonly httpSpec: ConnectorHttpToolSpec;
  readonly args: Record<string, unknown>;
  readonly authHeaders?: Readonly<Record<string, string>>;
  readonly authQuery?: Readonly<Record<string, string>>;
  readonly signingSecret?: string;
  readonly signingMeta?: Readonly<Record<string, string>>;
  readonly fetchImpl: typeof fetch;
  readonly signal?: AbortSignal;
}

/**
 * 声明式 HTTP-to-MCP 桥接执行器（FR-04 / BR-10）：
 * 模板编译 -> 注入认证头/查询参数 -> ssrfSafeFetch -> 401 识别 -> 1MB 流式读取 -> JSONPath 裁剪
 */
export async function executeHttpBridgeTool(
  params: HttpBridgeCallParams,
): Promise<{ readonly text: string; readonly bytes: number; readonly statusCode: number }> {
  const compiled = compileHttpRequest(params.httpSpec, params.args);
  const urlObj = new URL(compiled.url);
  if (params.authQuery) {
    for (const [k, v] of Object.entries(params.authQuery)) {
      urlObj.searchParams.set(k, v);
    }
  }
  // 大小写不敏感合并请求头：避免 compiled.headers 中的小写 authorization 与 authHeaders.Authorization 并存拼接
  const mergedHeaders = new Headers(compiled.headers);
  if (params.authHeaders) {
    for (const [k, v] of Object.entries(params.authHeaders)) {
      mergedHeaders.set(k, v);
    }
  }
  const headers: Record<string, string> = {};
  mergedHeaders.forEach((value, key) => {
    headers[key] = value;
  });

  const finalReq =
    params.httpSpec.signingStrategy && params.httpSpec.signingStrategy !== 'NONE'
      ? applyHttpSigning({
          strategy: params.httpSpec.signingStrategy,
          request: { url: urlObj.toString(), headers, body: compiled.body },
          args: params.args,
          signingSecret: params.signingSecret,
          signingMeta: params.signingMeta,
        })
      : { url: urlObj.toString(), headers, body: compiled.body };

  const res = await params.fetchImpl(finalReq.url, {
    method: compiled.method,
    headers: finalReq.headers,
    body: finalReq.body,
    signal: params.signal,
  });

  if (res.status === 401 || res.status === 403) {
    const wwwAuth = res.headers.get('www-authenticate');
    if (res.status === 401 || (wwwAuth && /insufficient_scope/i.test(wwwAuth))) {
      const parsed = parseWwwAuthenticateHeader(wwwAuth);
      await res.body?.cancel().catch(() => undefined);
      throw new ConnectorAuthRequiredError({
        message:
          parsed.error === 'insufficient_scope'
            ? '外部接口需要更高权限范围（Step-Up），请完成增量授权'
            : '外部接口认证失败或凭证已过期，请重新授权',
        requiredScopes: parsed.scopes,
        isStepUp: parsed.error === 'insufficient_scope' || parsed.scopes.length > 0,
        wwwAuthenticate: wwwAuth ?? undefined,
      });
    }
  }

  const { text: rawText, bytes } = await readResponseWithByteLimit(res, MAX_TOOL_RESPONSE_BYTES);
  if (!res.ok) {
    throw AppError.of({
      code: 'SYS_INTERNAL_ERROR',
      httpStatus: 502,
      message: `外部 HTTP 接口返回异常状态码 ${res.status}`,
      retryable: res.status >= 500 || res.status === 429,
      detail: { status: res.status, preview: rawText.slice(0, 500) },
    });
  }

  if (params.httpSpec.jsonPathFilter) {
    try {
      const parsedJson = JSON.parse(rawText) as unknown;
      const extracted = extractByJsonPath(parsedJson, params.httpSpec.jsonPathFilter);
      const filteredText = typeof extracted === 'string' ? extracted : JSON.stringify(extracted ?? null);
      return { text: filteredText, bytes, statusCode: res.status };
    } catch {
      // 非 JSON 或裁剪失败时降级返回原始文本
    }
  }

  return { text: rawText, bytes, statusCode: res.status };
}
