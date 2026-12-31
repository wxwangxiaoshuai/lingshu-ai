/**
 * 标准 MCP 协议客户端适配器（D5 四条隔离防线）：
 * 1. 全仓仅本文件允许 import @modelcontextprotocol/sdk，不对外泄漏任何 SDK 类型；
 * 2. 底层强制注入 ssrfSafeFetch 并包装 401 WWW-Authenticate 拦截器，禁用 SDK 内置 OAuth；
 * 3. 无状态短生命周期：每次 listTools / callTool 现场 connect -> 执行 -> finally close()；
 * 4. 严禁 import 或支持 stdio 传输协议（云端硬红线 BR-05）。
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AppError, type ConnectorToolSnapshot } from '@lingshu/shared';
import { inferToolGovernance } from '../domain/inference.js';
import { normalizeToolJsonSchema } from '../domain/json-schema-normalizer.js';
import { buildNamespacedToolName } from '../domain/namespace.js';
import { MAX_TOOL_RESPONSE_BYTES } from '../security/ssrf-fetch.js';
import { ConnectorAuthRequiredError, parseWwwAuthenticateHeader } from './errors.js';

export interface McpConnectionParams {
  readonly transportType: 'MCP_STREAMABLE_HTTP';
  readonly endpointUrl: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetchImpl: typeof fetch;
  readonly signal?: AbortSignal;
}

/** 包装 Response.body：在流式传输阶段（含 chunked / SSE）实时计数，超 1MB 立即中止防 OOM */
function wrapResponseWithStreamByteLimit(res: Response, maxBytes: number): Response {
  if (!res.body) return res;
  let total = 0;
  const sourceReader = res.body.getReader();
  const guardedStream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await sourceReader.read();
      if (done) {
        controller.close();
        return;
      }
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await sourceReader.cancel().catch(() => undefined);
          controller.error(
            AppError.of({
              code: 'TOOL_RESPONSE_TOO_LARGE',
              httpStatus: 413,
              message: `外部 MCP 流式响应体积超过 ${maxBytes} 字节上限`,
            }),
          );
          return;
        }
        controller.enqueue(value);
      }
    },
    cancel(reason) {
      return sourceReader.cancel(reason);
    },
  });
  return new Response(guardedStream, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}

/** 包装 fetch：拦截 401/403 WWW-Authenticate、透传 AbortSignal 并流式强制限制 1MB 体积 */
function wrapFetchWithAuthAndSizeGuard(
  baseFetch: typeof fetch,
  extraHeaders?: Readonly<Record<string, string>>,
  outerSignal?: AbortSignal,
): typeof fetch {
  return async (input, init) => {
    const mergedHeaders = new Headers(init?.headers);
    if (extraHeaders) {
      for (const [k, v] of Object.entries(extraHeaders)) {
        if (!mergedHeaders.has(k)) mergedHeaders.set(k, v);
      }
    }
    const signal =
      outerSignal && init?.signal
        ? AbortSignal.any([outerSignal, init.signal])
        : (init?.signal ?? outerSignal);
    const res = await baseFetch(input, { ...init, headers: mergedHeaders, signal });
    if (res.status === 401 || res.status === 403) {
      const wwwAuth = res.headers.get('www-authenticate');
      if (res.status === 401 || (wwwAuth && /insufficient_scope/i.test(wwwAuth))) {
        const parsed = parseWwwAuthenticateHeader(wwwAuth);
        await res.body?.cancel().catch(() => undefined);
        throw new ConnectorAuthRequiredError({
          message:
            parsed.error === 'insufficient_scope'
              ? '外部连接器需要额外权限范围（Step-Up），请完成增量授权'
              : '外部连接器凭证已失效或未授权，请重新授权',
          requiredScopes: parsed.scopes,
          isStepUp: parsed.error === 'insufficient_scope' || parsed.scopes.length > 0,
          wwwAuthenticate: wwwAuth ?? undefined,
        });
      }
    }
    const contentLength = Number(res.headers.get('content-length') ?? 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_TOOL_RESPONSE_BYTES) {
      await res.body?.cancel().catch(() => undefined);
      throw AppError.of({
        code: 'TOOL_RESPONSE_TOO_LARGE',
        httpStatus: 413,
        message: `外部 MCP 响应体积超过 1MB 上限（${contentLength} 字节）`,
      });
    }
    return wrapResponseWithStreamByteLimit(res, MAX_TOOL_RESPONSE_BYTES);
  };
}

function buildTransport(params: McpConnectionParams) {
  const guardedFetch = wrapFetchWithAuthAndSizeGuard(params.fetchImpl, params.headers, params.signal);
  const url = new URL(params.endpointUrl);
  const requestInit: RequestInit = {
    ...(params.headers ? { headers: { ...params.headers } } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
  };
  return new StreamableHTTPClientTransport(url, {
    requestInit,
    fetch: guardedFetch,
  });
}

async function withMcpClient<T>(
  params: McpConnectionParams,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({ name: 'lingshu-capability-hub', version: '0.1.0' });
  const transport = buildTransport(params);
  try {
    await client.connect(transport);
    return await fn(client);
  } finally {
    await client.close().catch(() => undefined);
  }
}

/** 发现远程 MCP Server 工具清单并转换为标准 ConnectorToolSnapshot[]（FR-03） */
export async function discoverMcpTools(
  params: McpConnectionParams & {
    readonly connectorId: string;
    readonly connectorSlug: string;
    readonly maxTools?: number;
  },
): Promise<ConnectorToolSnapshot[]> {
  const maxTools = params.maxTools ?? 100;
  return withMcpClient(params, async (client) => {
    const result = await client.listTools(
      undefined,
      params.signal ? { signal: params.signal } : undefined,
    );
    const rawTools = result.tools ?? [];
    if (rawTools.length > maxTools) {
      throw AppError.of({
        code: 'CONNECTOR_LIMIT_EXCEEDED',
        httpStatus: 400,
        message: `单个连接器工具数量超过软上限（当前 ${rawTools.length}，上限 ${maxTools}）`,
      });
    }
    return rawTools.map((tool) => {
      const annotations = tool.annotations
        ? {
            readOnlyHint: tool.annotations.readOnlyHint,
            destructiveHint: tool.annotations.destructiveHint,
            idempotentHint: tool.annotations.idempotentHint,
            openWorldHint: tool.annotations.openWorldHint,
          }
        : undefined;
      const gov = inferToolGovernance({
        rawToolName: tool.name,
        mcpAnnotations: annotations,
      });
      return {
        rawToolName: tool.name,
        namespacedToolName: buildNamespacedToolName(params.connectorId, params.connectorSlug, tool.name),
        displayName: tool.annotations?.title?.trim() || tool.name,
        description: tool.description?.trim() || tool.name,
        inputJsonSchema: normalizeToolJsonSchema(tool.inputSchema),
        isWriteExternal: gov.isWriteExternal,
        hitlLevel: gov.hitlLevel,
        inferenceSource: gov.inferenceSource,
        meterKey: null,
        annotations,
      };
    });
  });
}

/** 无状态短连接调用远程 MCP 工具，校验返回文本 ≤1MB */
export async function callMcpTool(
  params: McpConnectionParams & {
    readonly rawToolName: string;
    readonly args: Record<string, unknown>;
  },
): Promise<{ readonly text: string; readonly bytes: number; readonly isError: boolean }> {
  return withMcpClient(params, async (client) => {
    const res = await client.callTool(
      { name: params.rawToolName, arguments: params.args },
      undefined,
      params.signal ? { signal: params.signal } : undefined,
    );
    const content = Array.isArray(res.content) ? res.content : [];
    const textParts: string[] = [];
    for (const item of content) {
      if (item && typeof item === 'object' && 'type' in item) {
        if (item.type === 'text' && typeof (item as { text?: unknown }).text === 'string') {
          textParts.push((item as { text: string }).text);
        } else {
          textParts.push(JSON.stringify(item));
        }
      }
    }
    const text = textParts.length > 0 ? textParts.join('\n') : JSON.stringify(res);
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > MAX_TOOL_RESPONSE_BYTES) {
      throw AppError.of({
        code: 'TOOL_RESPONSE_TOO_LARGE',
        httpStatus: 413,
        message: `外部 MCP 工具输出超过 1MB 上限（${bytes} 字节）`,
      });
    }
    return { text, bytes, isError: res.isError === true };
  });
}
