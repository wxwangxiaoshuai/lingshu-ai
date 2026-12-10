/**
 * 运行期 401 / insufficient_scope 统一授权异常：
 * 在 MCP / HTTP 底层 fetch 包装层直接捕获并抛出，避免被 SDK 吞掉 WWW-Authenticate 细节。
 */
export class ConnectorAuthRequiredError extends Error {
  readonly isConnectorAuthRequired = true;
  readonly requiredScopes: readonly string[];
  readonly isStepUp: boolean;
  readonly wwwAuthenticate?: string;

  constructor(opts: {
    readonly message: string;
    readonly requiredScopes?: readonly string[];
    readonly isStepUp?: boolean;
    readonly wwwAuthenticate?: string;
  }) {
    super(opts.message);
    this.name = 'ConnectorAuthRequiredError';
    this.requiredScopes = opts.requiredScopes ?? [];
    this.isStepUp = opts.isStepUp ?? false;
    this.wwwAuthenticate = opts.wwwAuthenticate;
  }
}

export function isConnectorAuthRequiredError(err: unknown): err is ConnectorAuthRequiredError {
  return (
    err instanceof ConnectorAuthRequiredError ||
    (typeof err === 'object' &&
      err !== null &&
      (err as { isConnectorAuthRequired?: unknown }).isConnectorAuthRequired === true)
  );
}

/** 解析 RFC 6750 / RFC 9728 WWW-Authenticate 响应头（提取 error 与 scope 列表） */
export function parseWwwAuthenticateHeader(headerVal: string | null | undefined): {
  readonly error?: string;
  readonly scopes: readonly string[];
  readonly resourceMetadata?: string;
} {
  if (!headerVal) return { scopes: [] };
  const errorMatch = /\berror="([^"]+)"/i.exec(headerVal);
  const scopeMatch = /\bscope="([^"]+)"/i.exec(headerVal);
  const metaMatch = /\bresource_metadata="([^"]+)"/i.exec(headerVal);
  const scopes = scopeMatch?.[1]
    ? scopeMatch[1]
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  return {
    error: errorMatch?.[1],
    scopes,
    resourceMetadata: metaMatch?.[1],
  };
}
