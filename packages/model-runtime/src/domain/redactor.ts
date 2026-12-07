const MAX_BODY_CHARS = 8_000;

/** 高敏凭证与 PII 脱敏规则集合 */
const REDACTION_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  // Bearer Token
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]'],
  // 常见厂商 API Key 前缀（sk- / sk-ant- / AIza / AKID / gsk_ / rk_）
  [/\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|AKID[A-Za-z0-9]{16,})/g, '[REDACTED]'],
  // data:image/* Base64 图像替换为摘要，避免大体积图像写入观测表
  [/data:image\/([a-zA-Z0-9.+-]+);base64,[A-Za-z0-9+/=]{32,}/g, '[IMAGE_BASE64:$1]'],
  // 978 NFR-03：PDF / 通用二进制 Base64 载荷脱敏
  [/data:application\/pdf;base64,[A-Za-z0-9+/=]{32,}/gi, '[MEDIA_BASE64_REDACTED]'],
  [/("(?:file_base64|pdf_base64|image_base64|content_base64)"\s*:\s*")[^"]{16,}(")/gi, '$1[MEDIA_BASE64_REDACTED]$2'],
  // 中国大陆 18 位身份证号
  [/(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g, '[REDACTED]'],
  // 中国大陆 11 位手机号
  [/(?<!\d)1[3-9]\d{9}(?!\d)/g, '[REDACTED]'],
  // 电子邮箱
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED]'],
  // JSON 键值对中的敏感字段（apiKey / authorization / secret / password / token）
  [/("(?:api_?key|authorization|secret|password|access_?token)"\s*:\s*")[^"]+(")/gi, '$1[REDACTED]$2'],
];

/**
 * BR-08 / NFR-03：强制脱敏观测正文（清洗密钥、Bearer、手机号、身份证、邮箱与 Base64 图像），并截断至 8KB
 */
export function redactPayload(raw: unknown): string {
  let text: string;
  if (typeof raw === 'string') {
    text = raw;
  } else {
    try {
      text = JSON.stringify(raw);
    } catch {
      text = String(raw);
    }
  }

  for (const [pattern, replacement] of REDACTION_PATTERNS) {
    text = text.replace(pattern, replacement);
  }

  if (text.length > MAX_BODY_CHARS) {
    return `${text.slice(0, MAX_BODY_CHARS)}...[TRUNCATED]`;
  }
  return text;
}
