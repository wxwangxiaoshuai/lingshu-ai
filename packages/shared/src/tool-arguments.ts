/** 轻量 JSON Schema 校验器（供动态连接器工具入参校验，零外部依赖 D7/P0-2） */
export function validateArgsByRawJsonSchema(
  schema: Record<string, unknown>,
  rawArgs: unknown,
): { readonly ok: true; readonly data: Record<string, unknown> } | { readonly ok: false; readonly issues: string[] } {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return { ok: false, issues: ['工具入参必须为 JSON 对象'] };
  }
  const args = rawArgs as Record<string, unknown>;
  const issues: string[] = [];
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  for (const key of required) {
    if (args[key] === undefined || args[key] === null) issues.push(`缺少必填参数 ${key}`);
  }
  const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  for (const [key, val] of Object.entries(args)) {
    const propSchema = props[key];
    if (!propSchema || val === undefined || val === null) continue;
    const expected = propSchema.type;
    if (expected === 'string' && typeof val !== 'string') issues.push(`参数 ${key} 必须为 string`);
    if (expected === 'number' && typeof val !== 'number') issues.push(`参数 ${key} 必须为 number`);
    if (expected === 'integer' && (!Number.isInteger(val))) issues.push(`参数 ${key} 必须为 integer`);
    if (expected === 'boolean' && typeof val !== 'boolean') issues.push(`参数 ${key} 必须为 boolean`);
    if (expected === 'array' && !Array.isArray(val)) issues.push(`参数 ${key} 必须为 array`);
    if (expected === 'object' && (typeof val !== 'object' || Array.isArray(val))) {
      issues.push(`参数 ${key} 必须为 object`);
    }
    if (Array.isArray(propSchema.enum) && !propSchema.enum.includes(val)) {
      issues.push(`参数 ${key} 必须为允许枚举值之一`);
    }
  }
  return issues.length === 0 ? { ok: true, data: args } : { ok: false, issues };
}
