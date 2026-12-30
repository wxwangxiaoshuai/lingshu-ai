import { AppError, type ConnectorHttpToolSpec } from '@lingshu/shared';
import { inferToolGovernance } from './inference.js';
import { normalizeToolJsonSchema } from './json-schema-normalizer.js';

export interface CompiledHttpToolDraft {
  readonly rawToolName: string;
  readonly displayName: string;
  readonly description: string;
  readonly inputJsonSchema: Record<string, unknown>;
  readonly httpSpec: ConnectorHttpToolSpec;
  readonly isWriteExternal: boolean;
  readonly hitlLevel: 'L1_AUTO' | 'L2_INLINE_CONFIRM' | 'L3_STRONG_APPROVAL';
  readonly inferenceSource: 'PROTOCOL_ANNOTATION' | 'SEMANTIC_HEURISTIC' | 'CONSERVATIVE_DEFAULT' | 'USER_OVERRIDE';
}

const VALID_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const PLACEHOLDER_RE = /\{\{([a-zA-Z0-9_.-]+)\}\}/g;
const EXACT_PLACEHOLDER_RE = /^\{\{([a-zA-Z0-9_.-]+)\}\}$/;

/** 递归插值嵌套 bodyTemplate（整值占位符保留原始类型，内联占位符转为字符串） */
function interpolateBodyValue(
  node: unknown,
  args: Record<string, unknown>,
  consumedKeys: Set<string>,
): { readonly value: unknown; readonly hadPlaceholder: boolean } {
  if (typeof node === 'string') {
    const exact = EXACT_PLACEHOLDER_RE.exec(node);
    if (exact) {
      const key = exact[1]!;
      consumedKeys.add(key);
      return { value: args[key] ?? null, hadPlaceholder: true };
    }
    let replaced = false;
    const interpolated = node.replace(PLACEHOLDER_RE, (_m, key: string) => {
      consumedKeys.add(key);
      replaced = true;
      const val = args[key];
      return val === undefined || val === null ? '' : String(val);
    });
    return { value: interpolated, hadPlaceholder: replaced };
  }
  if (Array.isArray(node)) {
    let hasAny = false;
    const mapped = node.map((item) => {
      const res = interpolateBodyValue(item, args, consumedKeys);
      if (res.hadPlaceholder) hasAny = true;
      return res.value;
    });
    return { value: mapped, hadPlaceholder: hasAny };
  }
  if (node && typeof node === 'object') {
    let hasAny = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      const res = interpolateBodyValue(v, args, consumedKeys);
      if (res.hadPlaceholder) hasAny = true;
      out[k] = res.value;
    }
    return { value: out, hadPlaceholder: hasAny };
  }
  return { value: node, hadPlaceholder: false };
}

function sanitizeToolName(raw: string): string {
  return (
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'http_action'
  );
}

/** 分割 cURL 命令行参数（支持单引号与双引号） */
function tokenizeShellCommand(cmd: string): string[] {
  const cleaned = cmd.replace(/\\\r?\n/g, ' ').trim();
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]!;
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < cleaned.length) {
        current += cleaned[i + 1]!;
        i += 1;
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

/** 解析 cURL 命令为结构化 HTTP 工具草案（FR-04） */
export function parseCurlCommand(curlText: string): CompiledHttpToolDraft {
  const tokens = tokenizeShellCommand(curlText);
  if (tokens.length === 0 || tokens[0]!.toLowerCase() !== 'curl') {
    throw AppError.validation({ curl: ['请输入以 curl 开头的合法命令'] });
  }
  let method: ConnectorHttpToolSpec['method'] = 'GET';
  let explicitMethod = false;
  let url = '';
  const headers: Record<string, string> = {};
  let rawBody: string | undefined;

  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if ((tok === '-X' || tok === '--request') && tokens[i + 1]) {
      const m = tokens[++i]!.toUpperCase();
      if (VALID_METHODS.has(m)) {
        method = m as ConnectorHttpToolSpec['method'];
        explicitMethod = true;
      }
    } else if ((tok === '-H' || tok === '--header') && tokens[i + 1]) {
      const line = tokens[++i]!;
      const idx = line.indexOf(':');
      if (idx > 0) {
        const key = line.slice(0, idx).trim();
        const val = line.slice(idx + 1).trim();
        // 剥离敏感认证头，引导走四级凭证保险箱配置
        if (!/^(authorization|x-api-key|cookie)$/i.test(key)) {
          headers[key] = val;
        }
      }
    } else if ((tok === '-d' || tok === '--data' || tok === '--data-raw' || tok === '--data-binary') && tokens[i + 1]) {
      rawBody = tokens[++i]!;
      if (!explicitMethod) method = 'POST';
    } else if (!tok.startsWith('-') && /^https?:\/\//i.test(tok)) {
      url = tok;
    }
  }

  if (!url) {
    throw AppError.validation({ curl: ['未在 cURL 命令中识别到合法的 HTTP(S) URL'] });
  }

  const parsedUrl = new URL(url);
  const properties: Record<string, Record<string, unknown>> = {};
  const required: string[] = [];

  // 提取 URL 占位符 {{param}} 与 Query 参数
  for (const m of url.matchAll(PLACEHOLDER_RE)) {
    const key = m[1]!;
    properties[key] = { type: 'string', description: `URL 模板参数 ${key}` };
    if (!required.includes(key)) required.push(key);
  }
  for (const [qKey] of parsedUrl.searchParams.entries()) {
    if (!properties[qKey]) {
      properties[qKey] = { type: 'string', description: `查询参数 ${qKey}` };
    }
  }

  let bodyTemplate: unknown;
  if (rawBody) {
    try {
      const parsedBody = JSON.parse(rawBody) as unknown;
      bodyTemplate = parsedBody;
      if (parsedBody && typeof parsedBody === 'object' && !Array.isArray(parsedBody)) {
        for (const [k, v] of Object.entries(parsedBody as Record<string, unknown>)) {
          const valType = typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : 'string';
          properties[k] = { type: valType, description: `请求体字段 ${k}` };
        }
      }
    } catch {
      bodyTemplate = rawBody;
    }
  }

  const pathSeg = parsedUrl.pathname.split('/').filter(Boolean).slice(-2).join('_') || 'request';
  const rawToolName = sanitizeToolName(`${method.toLowerCase()}_${pathSeg}`);
  const gov = inferToolGovernance({ rawToolName, httpMethod: method, httpPath: parsedUrl.pathname });

  return {
    rawToolName,
    displayName: `${method} ${parsedUrl.pathname}`,
    description: `调用外部接口 ${method} ${parsedUrl.origin}${parsedUrl.pathname}`,
    inputJsonSchema: normalizeToolJsonSchema({ type: 'object', properties, required }),
    httpSpec: { method, urlTemplate: url, headers, bodyTemplate },
    isWriteExternal: gov.isWriteExternal,
    hitlLevel: gov.hitlLevel,
    inferenceSource: gov.inferenceSource,
  };
}

/** 解析 OpenAPI 3.x JSON 对象为结构化 HTTP 工具草案列表（FR-04） */
export function parseOpenApiSpec(rawSpec: unknown): CompiledHttpToolDraft[] {
  if (!rawSpec || typeof rawSpec !== 'object' || Array.isArray(rawSpec)) {
    throw AppError.validation({ spec: ['OpenAPI 规范必须为合法 JSON 对象'] });
  }
  const spec = rawSpec as Record<string, unknown>;
  const servers = Array.isArray(spec.servers) ? (spec.servers as Array<{ url?: string }>) : [];
  const baseUrl = (servers[0]?.url ?? '').replace(/\/+$/, '');
  const paths = spec.paths as Record<string, Record<string, unknown>> | undefined;
  if (!paths || typeof paths !== 'object') {
    throw AppError.validation({ spec: ['OpenAPI 规范缺少 paths 定义'] });
  }

  const drafts: CompiledHttpToolDraft[] = [];
  for (const [pathKey, pathItem] of Object.entries(paths)) {
    if (!pathItem || typeof pathItem !== 'object') continue;
    for (const [rawMethod, opRaw] of Object.entries(pathItem)) {
      const method = rawMethod.toUpperCase();
      if (!VALID_METHODS.has(method) || !opRaw || typeof opRaw !== 'object') continue;
      const op = opRaw as Record<string, unknown>;
      const rawToolName = sanitizeToolName(
        typeof op.operationId === 'string' && op.operationId.trim()
          ? op.operationId
          : `${method.toLowerCase()}_${pathKey}`,
      );
      const properties: Record<string, Record<string, unknown>> = {};
      const required: string[] = [];

      const params = Array.isArray(op.parameters) ? (op.parameters as Array<Record<string, unknown>>) : [];
      for (const p of params) {
        if (typeof p.name !== 'string') continue;
        const pSchema = (p.schema as Record<string, unknown> | undefined) ?? { type: 'string' };
        properties[p.name] = {
          ...pSchema,
          description: typeof p.description === 'string' ? p.description : `${String(p.in ?? 'query')} 参数`,
        };
        if (p.required === true && !required.includes(p.name)) required.push(p.name);
      }

      const reqBody = op.requestBody as { content?: Record<string, { schema?: Record<string, unknown> }> } | undefined;
      const jsonBodySchema = reqBody?.content?.['application/json']?.schema;
      if (jsonBodySchema?.properties && typeof jsonBodySchema.properties === 'object') {
        for (const [k, v] of Object.entries(jsonBodySchema.properties as Record<string, Record<string, unknown>>)) {
          properties[k] = v;
        }
        if (Array.isArray(jsonBodySchema.required)) {
          for (const rk of jsonBodySchema.required as string[]) {
            if (!required.includes(rk)) required.push(rk);
          }
        }
      }

      const normalizedPath = pathKey.replace(/\{([a-zA-Z0-9_]+)\}/g, '{{$1}}');
      const urlTemplate = baseUrl ? `${baseUrl}${normalizedPath}` : normalizedPath;
      const gov = inferToolGovernance({
        rawToolName,
        httpMethod: method as ConnectorHttpToolSpec['method'],
        httpPath: pathKey,
      });

      drafts.push({
        rawToolName,
        displayName: typeof op.summary === 'string' && op.summary.trim() ? op.summary.trim() : rawToolName,
        description:
          typeof op.description === 'string' && op.description.trim()
            ? op.description.trim()
            : typeof op.summary === 'string' && op.summary.trim()
              ? op.summary.trim()
              : `${method} ${pathKey}`,
        inputJsonSchema: normalizeToolJsonSchema({ type: 'object', properties, required }),
        httpSpec: { method: method as ConnectorHttpToolSpec['method'], urlTemplate },
        isWriteExternal: gov.isWriteExternal,
        hitlLevel: gov.hitlLevel,
        inferenceSource: gov.inferenceSource,
      });
    }
  }
  return drafts;
}

/** 安全编译运行时 HTTP 请求（路径参数严格 encodeURIComponent 防止路径穿越） */
export function compileHttpRequest(
  spec: ConnectorHttpToolSpec,
  args: Record<string, unknown>,
): {
  readonly method: ConnectorHttpToolSpec['method'];
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
} {
  const consumedKeys = new Set<string>();
  const interpolatedUrl = spec.urlTemplate.replace(PLACEHOLDER_RE, (_m, key: string) => {
    consumedKeys.add(key);
    const val = args[key];
    if (val === undefined || val === null) {
      throw AppError.validation({ [key]: [`缺少 URL 路径参数 ${key}`] });
    }
    const str = String(val);
    if (str.includes('..') || str.includes('/') || str.includes('\\')) {
      throw AppError.validation({ [key]: ['路径参数包含非法穿越字符'] }, '路径参数包含非法穿越字符');
    }
    return encodeURIComponent(str);
  });

  const urlObj = new URL(interpolatedUrl);
  const headers: Record<string, string> = {};
  if (spec.headers) {
    for (const [k, v] of Object.entries(spec.headers)) {
      headers[k] = v.replace(PLACEHOLDER_RE, (_m, key: string) => {
        consumedKeys.add(key);
        return args[key] !== undefined && args[key] !== null ? String(args[key]) : '';
      });
    }
  }

  let body: string | undefined;
  if (spec.method === 'GET' || spec.method === 'HEAD') {
    for (const [k, v] of Object.entries(args)) {
      if (consumedKeys.has(k) || v === undefined || v === null) continue;
      urlObj.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
  } else {
    if (spec.contentType === 'application/x-www-form-urlencoded') {
      const formParams = new URLSearchParams();
      for (const [k, v] of Object.entries(args)) {
        if (consumedKeys.has(k) || v === undefined || v === null) continue;
        formParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
      }
      body = formParams.toString();
      if (!headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
      }
    } else if (spec.bodyTemplate !== undefined) {
      const interpolated = interpolateBodyValue(spec.bodyTemplate, args, consumedKeys);
      if (interpolated.hadPlaceholder) {
        body =
          typeof interpolated.value === 'string'
            ? interpolated.value
            : JSON.stringify(interpolated.value);
      } else {
        const remaining: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(args)) {
          if (!consumedKeys.has(k) && v !== undefined) remaining[k] = v;
        }
        if (
          spec.bodyTemplate &&
          typeof spec.bodyTemplate === 'object' &&
          !Array.isArray(spec.bodyTemplate)
        ) {
          body = JSON.stringify({ ...(spec.bodyTemplate as Record<string, unknown>), ...remaining });
        } else if (Object.keys(remaining).length > 0) {
          body = JSON.stringify(remaining);
        }
      }
      if (body !== undefined && !headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = 'application/json';
      }
    } else {
      const remaining: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(args)) {
        if (!consumedKeys.has(k) && v !== undefined) remaining[k] = v;
      }
      if (Object.keys(remaining).length > 0) {
        body = JSON.stringify(remaining);
      }
      if (body !== undefined && !headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = 'application/json';
      }
    }
  }

  return { method: spec.method, url: urlObj.toString(), headers, body };
}
