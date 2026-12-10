const SENSITIVE_KEY_RE =
  /(password|passwd|secret|token|apikey|api_key|authorization|cookie|credential|private_key|idcard|id_card|mobile|phone)/i;
const MAX_RESPONSE_PREVIEW_BYTES = 16 * 1024;

/** 递归脱敏审计载荷中的敏感键与超长数组（NFR-02 / P1-5） */
export function redactAuditValue(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]');
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactAuditValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : redactAuditValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** 构造脱敏后的业务入参对象（永不包含认证头与明文凭证） */
export function redactAuditRequestPayload(
  args: Record<string, unknown> | undefined | null,
): Record<string, unknown> | null {
  if (!args) return null;
  return redactAuditValue(args) as Record<string, unknown>;
}

/** 构造脱敏并截断至 ≤16KB 的响应文本摘要 */
export function buildAuditedResponsePreview(rawText: string): {
  readonly responsePreview: string;
  readonly responseTruncated: boolean;
} {
  let sanitized = rawText;
  try {
    sanitized = JSON.stringify(redactAuditValue(JSON.parse(rawText)));
  } catch {
    sanitized = rawText.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]');
  }
  const buf = Buffer.from(sanitized, 'utf8');
  if (buf.byteLength <= MAX_RESPONSE_PREVIEW_BYTES) {
    return { responsePreview: sanitized, responseTruncated: false };
  }
  return {
    responsePreview: buf.subarray(0, MAX_RESPONSE_PREVIEW_BYTES).toString('utf8'),
    responseTruncated: true,
  };
}
