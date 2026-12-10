/**
 * 归一化远端 MCP/OpenAPI JSON Schema，确保满足大模型工具调用顶层 object 约束（D7 / P0-2）
 */
export function normalizeToolJsonSchema(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { type: 'object', properties: {} };
  }
  const src = { ...(raw as Record<string, unknown>) };
  if (src.type !== 'object') src.type = 'object';
  if (!src.properties || typeof src.properties !== 'object' || Array.isArray(src.properties)) {
    src.properties = {};
  }
  return src;
}

function checkType(expected: unknown, val: unknown): boolean {
  if (expected === 'string') return typeof val === 'string';
  if (expected === 'number') return typeof val === 'number' && Number.isFinite(val);
  if (expected === 'integer') return typeof val === 'number' && Number.isInteger(val);
  if (expected === 'boolean') return typeof val === 'boolean';
  if (expected === 'array') return Array.isArray(val);
  if (expected === 'object') return typeof val === 'object' && val !== null && !Array.isArray(val);
  if (expected === 'null') return val === null;
  if (Array.isArray(expected)) return expected.some((t) => checkType(t, val));
  return true;
}

function validateNode(
  schema: Record<string, unknown>,
  value: unknown,
  path: string,
  issues: string[],
  depth: number,
): void {
  if (depth > 8 || value === undefined) return;
  if (value === null) {
    const t = schema.type;
    if (t && !(t === 'null' || (Array.isArray(t) && t.includes('null')))) {
      issues.push(`参数 ${path} 不能为 null`);
    }
    return;
  }
  if (schema.type !== undefined && !checkType(schema.type, value)) {
    issues.push(`参数 ${path} 必须为 ${String(schema.type)}`);
    return;
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    issues.push(`参数 ${path} 必须为允许枚举值之一`);
  }
  if (typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
    for (const key of required) {
      if (obj[key] === undefined || obj[key] === null) {
        issues.push(`缺少必填参数 ${path ? `${path}.${key}` : key}`);
      }
    }
    const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
    for (const [key, nested] of Object.entries(obj)) {
      const propSchema = props[key];
      if (!propSchema) continue;
      validateNode(propSchema, nested, path ? `${path}.${key}` : key, issues, depth + 1);
    }
  } else if (Array.isArray(value) && schema.items && typeof schema.items === 'object' && !Array.isArray(schema.items)) {
    const itemSchema = schema.items as Record<string, unknown>;
    for (let i = 0; i < Math.min(value.length, 50); i += 1) {
      validateNode(itemSchema, value[i], `${path}[${i}]`, issues, depth + 1);
    }
  }
}

/** 轻量 JSON Schema 校验器（供 ToolPlane 步骤 ③ 与 HITL 改稿校验动态连接器工具入参） */
export function validateArgsAgainstJsonSchema(
  schema: Record<string, unknown>,
  rawArgs: unknown,
):
  | { readonly ok: true; readonly data: Record<string, unknown> }
  | { readonly ok: false; readonly issues: string[] } {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return { ok: false, issues: ['工具入参必须为 JSON 对象'] };
  }
  const issues: string[] = [];
  validateNode(normalizeToolJsonSchema(schema), rawArgs, '', issues, 0);
  return issues.length === 0
    ? { ok: true, data: rawArgs as Record<string, unknown> }
    : { ok: false, issues };
}
