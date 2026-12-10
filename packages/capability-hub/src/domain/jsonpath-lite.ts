/**
 * 零 eval 轻量 JSONPath 白名单提取器（D5 / BR-10）
 * 仅支持受控路径语法：`$`、`$.a.b`、`$.items[0].name`、`$.items[*].id`、`$.data['key']`
 * 杜绝脚本表达式注入与 RCE 风险。
 */
const SAFE_JSONPATH_RE = /^\$(?:\.[a-zA-Z0-9_-]+|\[\d+\]|\[\*\]|\['[^']+'\]|\["[^"]+"\])*$/;

type PathToken =
  | { readonly kind: 'prop'; readonly key: string }
  | { readonly kind: 'index'; readonly index: number }
  | { readonly kind: 'wildcard' };

function tokenize(path: string): PathToken[] {
  const tokens: PathToken[] = [];
  let i = 1; // 跳过 '$'
  while (i < path.length) {
    if (path[i] === '.') {
      i += 1;
      const start = i;
      while (i < path.length && /[a-zA-Z0-9_-]/.test(path[i]!)) i += 1;
      tokens.push({ kind: 'prop', key: path.slice(start, i) });
      continue;
    }
    if (path[i] === '[') {
      const end = path.indexOf(']', i);
      const inner = path.slice(i + 1, end);
      if (inner === '*') {
        tokens.push({ kind: 'wildcard' });
      } else if (/^\d+$/.test(inner)) {
        tokens.push({ kind: 'index', index: Number(inner) });
      } else if (
        (inner.startsWith("'") && inner.endsWith("'")) ||
        (inner.startsWith('"') && inner.endsWith('"'))
      ) {
        tokens.push({ kind: 'prop', key: inner.slice(1, -1) });
      }
      i = end + 1;
      continue;
    }
    break;
  }
  return tokens;
}

function evalTokens(current: unknown, tokens: readonly PathToken[], idx: number): unknown {
  if (idx >= tokens.length) return current;
  if (current === null || current === undefined) return undefined;
  const tok = tokens[idx]!;
  if (tok.kind === 'prop') {
    if (typeof current !== 'object' || Array.isArray(current)) return undefined;
    if (tok.key === '__proto__' || tok.key === 'constructor' || tok.key === 'prototype') {
      return undefined;
    }
    return evalTokens((current as Record<string, unknown>)[tok.key], tokens, idx + 1);
  }
  if (tok.kind === 'index') {
    if (!Array.isArray(current)) return undefined;
    return evalTokens(current[tok.index], tokens, idx + 1);
  }
  // wildcard [*]
  if (!Array.isArray(current)) return undefined;
  return current.map((item) => evalTokens(item, tokens, idx + 1));
}

export function isValidJsonPathLite(expr: string): boolean {
  return SAFE_JSONPATH_RE.test(expr.trim());
}

/** 按轻量白名单 JSONPath 提取数据；非法表达式直接抛出 Error */
export function extractByJsonPath(data: unknown, expr: string): unknown {
  const trimmed = expr.trim();
  if (!SAFE_JSONPATH_RE.test(trimmed)) {
    throw new Error(`不支持的 JSONPath 表达式：${trimmed}`);
  }
  if (trimmed === '$') return data;
  return evalTokens(data, tokenize(trimmed), 0);
}
