/**
 * 强脱敏管线（NFR-03 / R4 共用核心）：
 * 覆盖中国大陆手机号、18 位身份证号、18 位统一社会信用代码/营业执照号、16~19 位银行卡号、密钥 Token 与敏感键名
 */

const MOBILE_RE = /(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g;
const ID_CARD_RE = /(?<!\d)([1-9]\d{5})\d{8}(\d{3}[\dXx])(?!\d)/g;
const BIZ_LICENSE_RE =
  /(?<![A-Z0-9])([0-9A-HJ-NPQRTUWXY]{2}\d{6})[0-9A-HJ-NPQRTUWXY]{8}([0-9A-HJ-NPQRTUWXY]{2})(?![A-Z0-9])/g;
const BANK_CARD_RE = /(?<!\d)(\d{4})\d{8,11}(\d{4})(?!\d)/g;
const SECRET_TOKEN_RE = /\b(?:Bearer\s+|sk-|ls_live_|ls_test_|whsec_|AKID)[A-Za-z0-9_\-.]{8,}\b/gi;

const SENSITIVE_KEYS = new Set([
  'password',
  'token',
  'secret',
  'authorization',
  'apikey',
  'accesskey',
  'mobile',
  'phone',
  'idcard',
  'licenseno',
  'bankcard',
  'customername',
  'contactname',
  'realname',
]);

/** 对纯文本执行全量正则脱敏 */
export function redactSensitiveText(input: string): string {
  return input
    .replace(SECRET_TOKEN_RE, '[REDACTED_SECRET]')
    .replace(ID_CARD_RE, '$1********$2')
    .replace(BIZ_LICENSE_RE, '$1********$2')
    .replace(BANK_CARD_RE, '$1********$2')
    .replace(MOBILE_RE, '$1****$2');
}

/** 递归脱敏任意 JSON 结构（深度上限 12，防止循环引用） */
export function redactSensitiveData(value: unknown, depth = 0): unknown {
  if (depth > 12 || value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSensitiveText(value);
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEYS.has(k.toLowerCase()) ? '[REDACTED]' : redactSensitiveData(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** 出口层二次扫描：检测文本中是否仍存在未脱敏高敏模式（测试与导出兜底断言） */
export function containsUnredactedSensitivePattern(text: string): boolean {
  MOBILE_RE.lastIndex = 0;
  ID_CARD_RE.lastIndex = 0;
  BIZ_LICENSE_RE.lastIndex = 0;
  BANK_CARD_RE.lastIndex = 0;
  SECRET_TOKEN_RE.lastIndex = 0;
  return (
    SECRET_TOKEN_RE.test(text) ||
    ID_CARD_RE.test(text) ||
    BIZ_LICENSE_RE.test(text) ||
    BANK_CARD_RE.test(text) ||
    MOBILE_RE.test(text)
  );
}
