import pino, { type Logger } from 'pino';

export type { Logger };

/** 全局敏感字段脱敏路径：覆盖单层、双层嵌套与常见请求体入参，严禁泄露密钥/手机号/证件号/聊天原文 */
const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.body.password',
  'req.body.mobile',
  'req.body.creditCode',
  'req.body.huiyanToken',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.secret',
  '*.apiKey',
  '*.idCardNo',
  '*.legalPersonIdNo',
  '*.mobile',
  '*.phone',
  '*.chatContent',
  '*.*.password',
  '*.*.passwordHash',
  '*.*.token',
  '*.*.secret',
  '*.*.apiKey',
  '*.*.idCardNo',
  '*.*.legalPersonIdNo',
  '*.*.mobile',
  '*.*.phone',
  '*.*.chatContent',
];

export function createLogger(service: string, level = process.env.LOG_LEVEL ?? 'info'): Logger {
  return pino({
    level,
    base: { service },
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]',
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}
