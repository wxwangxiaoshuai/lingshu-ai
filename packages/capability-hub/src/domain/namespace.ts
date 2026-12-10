import { createHash } from 'node:crypto';

const NAMESPACED_RE = /^conn_([a-z0-9_]{1,14})_([a-f0-9]{4})__([a-zA-Z0-9_-]+)$/;

/**
 * 构造满足 ^[a-zA-Z0-9_-]{1,64}$ 的跨连接器全局唯一工具名（BR-13）
 * 使用 connectorId 短哈希隔离不同租户/个人同名 slug 连接器，避免工具名冲突。
 */
export function buildNamespacedToolName(
  connectorId: string,
  connectorSlug: string,
  rawToolName: string,
): string {
  const safeSlug = connectorSlug.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 14) || 'ext';
  const shortHash = createHash('sha256').update(connectorId).digest('hex').slice(0, 4);
  const safeTool = rawToolName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'tool';
  const prefix = `conn_${safeSlug}_${shortHash}__`;
  const maxToolLen = 64 - prefix.length;
  if (safeTool.length <= maxToolLen) {
    return `${prefix}${safeTool}`;
  }
  const toolHash = createHash('sha256').update(rawToolName).digest('hex').slice(0, 6);
  return `${prefix}${safeTool.slice(0, Math.max(1, maxToolLen - 7))}_${toolHash}`;
}

/** 反解析命名空间工具名，非连接器工具返回 null */
export function parseNamespacedToolName(namespacedToolName: string): {
  readonly slugPrefix: string;
  readonly shortHash: string;
  readonly rawToolSuffix: string;
} | null {
  const match = NAMESPACED_RE.exec(namespacedToolName);
  if (!match) return null;
  return {
    slugPrefix: match[1]!,
    shortHash: match[2]!,
    rawToolSuffix: match[3]!,
  };
}
