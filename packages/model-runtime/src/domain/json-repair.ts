import type { z } from 'zod';
import type { JsonRepairLevel } from '@lingshu/shared';

export interface JsonRepairResult<T> {
  readonly ok: true;
  readonly data: T;
  readonly repairLevel: Extract<JsonRepairLevel, 'NONE' | 'L1' | 'L2'>;
}

export interface JsonRepairFailure {
  readonly ok: false;
  readonly errorSummary: string;
}

/**
 * L1 修复：剥离 Markdown ```json 围栏与首尾非 JSON 解释性噪声
 */
export function extractJsonCandidateL1(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/```(?:json|JSON)?\s*([\s\S]*?)```/);
  const inner = fenceMatch ? fenceMatch[1]!.trim() : trimmed;

  const firstObj = inner.indexOf('{');
  const firstArr = inner.indexOf('[');
  let start = -1;
  if (firstObj !== -1 && firstArr !== -1) {
    start = Math.min(firstObj, firstArr);
  } else {
    start = Math.max(firstObj, firstArr);
  }
  if (start === -1) return inner;

  const openChar = inner[start];
  const closeChar = openChar === '{' ? '}' : ']';
  const end = inner.lastIndexOf(closeChar);
  if (end > start) {
    return inner.slice(start, end + 1);
  }
  return inner.slice(start);
}

/**
 * L2 修复：纯 TS 容错状态机（零外部依赖）
 * 支持修复：单引号键/值、未加引号键名、多余尾逗号、截断未闭合引号与括号
 */
export function repairJsonTextL2(input: string): string {
  let text = extractJsonCandidateL1(input);

  // 1. 移除单行与多行 JS 注释（仅在字符串外部）
  text = stripCommentsOutsideStrings(text);

  // 2. 将字符串外部的单引号字符串转换为双引号
  text = convertSingleQuotedStrings(text);

  // 3. 为未加引号的对象键补齐双引号（如 { foo: 1 } -> { "foo": 1 }）
  text = text.replace(/([{,]\s*)([a-zA-Z_$][a-zA-Z0-9_$-]*)(\s*:)/g, '$1"$2"$3');

  // 4. 清理尾逗号（, } 或 , ]）
  text = text.replace(/,\s*([}\]])/g, '$1');

  // 5. 自动补齐截断的引号与嵌套括号（同时支撑流式 partialObject 解析）
  text = closeTruncatedJson(text);

  // 6. 补齐后再清理一次可能暴露的尾逗号
  text = text.replace(/,\s*([}\]])/g, '$1');

  return text;
}

function stripCommentsOutsideStrings(src: string): string {
  let out = '';
  let inString = false;
  let quote = '';
  let escaped = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    const next = src[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        inString = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 1;
      continue;
    }
    out += ch;
  }
  return out;
}

function convertSingleQuotedStrings(src: string): string {
  let out = '';
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (inDouble) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (escaped) {
        out += ch === "'" ? "'" : `\\${ch}`;
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === "'") {
        inSingle = false;
        out += '"';
      } else if (ch === '"') {
        out += '\\"';
      } else {
        out += ch;
      }
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      out += ch;
    } else if (ch === "'") {
      inSingle = true;
      out += '"';
    } else {
      out += ch;
    }
  }
  return out;
}

function closeTruncatedJson(src: string): string {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  let result = src.trim();

  for (let i = 0; i < result.length; i++) {
    const ch = result[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      stack.push('}');
    } else if (ch === '[') {
      stack.push(']');
    } else if ((ch === '}' || ch === ']') && stack.length > 0 && stack[stack.length - 1] === ch) {
      stack.pop();
    }
  }

  if (inString) {
    result += '"';
  }
  // 若末尾悬空冒号或逗号（如 {"a":），补 null 或去尾逗号
  result = result.replace(/:\s*$/, ': null').replace(/,\s*$/, '');
  while (stack.length > 0) {
    result += stack.pop();
  }
  return result;
}

/**
 * 执行 NONE -> L1 -> L2 同步解析与 Zod 校验；全部失败返回格式化 Zod/Syntax 错误供 L3 纠错提示使用
 */
export function parseStructuredWithRepair<T>(
  rawText: string,
  schema: z.ZodType<T>,
): JsonRepairResult<T> | JsonRepairFailure {
  // 0. 直接解析
  const direct = tryParseAndValidate(rawText.trim(), schema);
  if (direct.ok) {
    return { ok: true, data: direct.data, repairLevel: 'NONE' };
  }

  // 1. L1：剥离 Markdown 围栏与噪声
  const l1Candidate = extractJsonCandidateL1(rawText);
  const l1 = tryParseAndValidate(l1Candidate, schema);
  if (l1.ok) {
    return { ok: true, data: l1.data, repairLevel: 'L1' };
  }

  // 2. L2：纯 TS 容错修复
  const l2Candidate = repairJsonTextL2(rawText);
  const l2 = tryParseAndValidate(l2Candidate, schema);
  if (l2.ok) {
    return { ok: true, data: l2.data, repairLevel: 'L2' };
  }

  return { ok: false, errorSummary: l2.error };
}

/** 流式场景尽力解析不完整缓冲区产出 partialObject（永不抛错） */
export function tryParsePartialObject<T>(buffer: string): Partial<T> | undefined {
  if (!buffer || (!buffer.includes('{') && !buffer.includes('['))) return undefined;
  try {
    const repaired = repairJsonTextL2(buffer);
    const parsed: unknown = JSON.parse(repaired);
    if (parsed !== null && typeof parsed === 'object') {
      return parsed as Partial<T>;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function tryParseAndValidate<T>(
  text: string,
  schema: z.ZodType<T>,
): { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: `JSON 语法错误: ${err instanceof Error ? err.message : String(err)}` };
  }
  const validated = schema.safeParse(parsed);
  if (validated.success) {
    return { ok: true, data: validated.data };
  }
  const issues = validated.error.issues
    .slice(0, 6)
    .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
    .join('; ');
  return { ok: false, error: `Schema 校验失败: ${issues}` };
}

/**
 * Tool 参数归一化（FR-08）：
 * 1. 递归清理 undefined 与空字符串可选键；
 * 2. 若直接 safeParse 失败，尝试安全的字符串弱类型转换（"42" -> 42、"true"/"false" -> boolean）后再校验。
 */
export function normalizeToolArguments<T>(
  rawArgs: unknown,
  schema: z.ZodType<T>,
): { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: string } {
  const cleaned = cleanToolValue(rawArgs);
  const first = schema.safeParse(cleaned);
  if (first.success) {
    return { ok: true, data: first.data };
  }
  const coerced = coerceWeakPrimitives(cleaned);
  const second = schema.safeParse(coerced);
  if (second.success) {
    return { ok: true, data: second.data };
  }
  const issues = second.error.issues
    .slice(0, 5)
    .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
    .join('; ');
  return { ok: false, error: issues };
}

function cleanToolValue(val: unknown): unknown {
  if (Array.isArray(val)) {
    return val.map(cleanToolValue);
  }
  if (val !== null && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v === undefined || v === '') continue;
      out[k] = cleanToolValue(v);
    }
    return out;
  }
  return val;
}

function coerceWeakPrimitives(val: unknown): unknown {
  if (Array.isArray(val)) {
    return val.map(coerceWeakPrimitives);
  }
  if (val !== null && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = coerceWeakPrimitives(v);
    }
    return out;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed === 'true') return true;
    if (trimmed === 'false') return false;
    if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n)) return n;
    }
  }
  return val;
}
