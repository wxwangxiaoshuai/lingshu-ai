import type { Logger } from '../logger.js';

export type OpsAlertSeverity = 'CRITICAL' | 'WARN' | 'INFO';

export interface OpsAlertPayload {
  readonly severity: OpsAlertSeverity;
  readonly fingerprint: string;
  readonly title: string;
  readonly module: string;
  readonly summary: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null | undefined>>;
  readonly suggestion?: string;
  readonly dedupSeconds?: number;
}

export interface OpsAlertDeliveryResult {
  readonly delivered: boolean;
  readonly reason: 'sent' | 'deduped' | 'disabled' | 'failed';
}

export interface OpsAlertDedupStore {
  tryAcquire(fingerprint: string, ttlSeconds: number): Promise<boolean>;
}

export interface OpsAlertClient {
  notify(payload: OpsAlertPayload): Promise<OpsAlertDeliveryResult>;
}

export interface CreateWecomOpsAlertClientOptions {
  readonly webhookUrl?: string;
  readonly envLabel: string;
  readonly defaultDedupSeconds?: number;
  readonly timeoutMs?: number;
  readonly dedupStore?: OpsAlertDedupStore;
  readonly logger?: Logger;
  readonly fetchFn?: typeof fetch;
}

const WECOM_WEBHOOK_HOST = 'qyapi.weixin.qq.com';
const WECOM_WEBHOOK_PATH = '/cgi-bin/webhook/send';
const SENSITIVE_DETAIL_KEY_RE = /authorization|token|secret|password|passwd|api_?key/i;

/**
 * 校验企业微信群机器人 Webhook URL 合法性（防 SSRF）：
 * 仅允许 https://qyapi.weixin.qq.com/cgi-bin/webhook/send 且必须携带非空 key 参数。
 */
export function isValidWecomWebhookUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:') return false;
    if (parsed.hostname !== WECOM_WEBHOOK_HOST) return false;
    if (parsed.pathname !== WECOM_WEBHOOK_PATH) return false;
    const key = parsed.searchParams.get('key');
    return Boolean(key && key.trim().length >= 8);
  } catch {
    return false;
  }
}

/**
 * 对告警文本执行严格脱敏，避免凭证、Token 或手机号原文外泄到运维群。
 */
export function redactOpsAlertText(input: string): string {
  return input
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer ***')
    .replace(
      /(\b(?:authorization|token|access_token|refresh_token|secret|password|passwd|api_key|apikey|key)\s*[:=]\s*)([^\s,;'"&]+)/gi,
      '$1***',
    )
    .replace(/(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g, '$1****$2');
}

function formatSeverityTag(severity: OpsAlertSeverity): string {
  if (severity === 'CRITICAL') return '<font color="warning">CRITICAL</font>';
  if (severity === 'WARN') return '<font color="comment">WARN</font>';
  return '<font color="info">INFO</font>';
}

function buildMarkdownContent(envLabel: string, payload: OpsAlertPayload): string {
  const lines: string[] = [
    `### [畅营家运维告警][${formatSeverityTag(payload.severity)}] ${redactOpsAlertText(payload.title)}`,
    `> **环境**：\`${redactOpsAlertText(envLabel)}\``,
    `> **模块**：\`${redactOpsAlertText(payload.module)}\``,
    `> **摘要**：${redactOpsAlertText(payload.summary)}`,
  ];

  if (payload.details) {
    const detailPairs = Object.entries(payload.details)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([k, v]) => {
        const maskedValue = SENSITIVE_DETAIL_KEY_RE.test(k)
          ? '***'
          : redactOpsAlertText(String(v));
        return `- **${redactOpsAlertText(k)}**：${maskedValue}`;
      });
    if (detailPairs.length > 0) {
      lines.push('', '**详情**', ...detailPairs);
    }
  }

  if (payload.suggestion) {
    lines.push('', `**排查建议**：${redactOpsAlertText(payload.suggestion)}`);
  }

  lines.push(`**时间**：${new Date().toISOString()}`);
  return lines.join('\n');
}

/**
 * 轻量级企业微信群机器人运维告警客户端：
 * - 未配置 Webhook 时降级为结构化 warn 日志；
 * - 可选注入 Redis 去重器，去重器不可用时 fail-open 放行以防丢失 CRITICAL 告警；
 * - 3s 超时且全链路吞错降级，绝不阻塞或拖垮业务主链路。
 */
export function createWecomOpsAlertClient(
  options: CreateWecomOpsAlertClientOptions,
): OpsAlertClient {
  const webhookUrl = options.webhookUrl?.trim();
  const defaultDedupSeconds = options.defaultDedupSeconds ?? 300;
  const timeoutMs = options.timeoutMs ?? 3000;
  const fetchImpl = options.fetchFn ?? fetch;

  if (webhookUrl && !isValidWecomWebhookUrl(webhookUrl)) {
    throw new Error(
      'OPS_ALERT_WECOM_WEBHOOK_URL 必须为合法的企业微信群机器人地址（https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...）',
    );
  }

  return {
    async notify(payload: OpsAlertPayload): Promise<OpsAlertDeliveryResult> {
      const ttlSeconds = payload.dedupSeconds ?? defaultDedupSeconds;

      if (options.dedupStore && ttlSeconds > 0) {
        try {
          const acquired = await options.dedupStore.tryAcquire(payload.fingerprint, ttlSeconds);
          if (!acquired) {
            return { delivered: false, reason: 'deduped' };
          }
        } catch (err) {
          options.logger?.warn(
            { err, fingerprint: payload.fingerprint, module: payload.module },
            'ops_alert_dedup_unavailable_fail_open',
          );
        }
      }

      if (!webhookUrl) {
        options.logger?.warn(
          {
            opsAlert: {
              severity: payload.severity,
              env: options.envLabel,
              module: payload.module,
              fingerprint: payload.fingerprint,
              title: redactOpsAlertText(payload.title),
              summary: redactOpsAlertText(payload.summary),
            },
          },
          'ops_alert_webhook_not_configured',
        );
        return { delivered: false, reason: 'disabled' };
      }

      const content = buildMarkdownContent(options.envLabel, payload);
      try {
        const res = await fetchImpl(webhookUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            msgtype: 'markdown',
            markdown: { content },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (!res.ok) {
          options.logger?.warn(
            { status: res.status, fingerprint: payload.fingerprint, module: payload.module },
            'ops_alert_webhook_http_failed',
          );
          return { delivered: false, reason: 'failed' };
        }

        const body = (await res.json().catch(() => null)) as { errcode?: number; errmsg?: string } | null;
        if (body && typeof body.errcode === 'number' && body.errcode !== 0) {
          options.logger?.warn(
            { errcode: body.errcode, errmsg: body.errmsg, fingerprint: payload.fingerprint },
            'ops_alert_webhook_biz_failed',
          );
          return { delivered: false, reason: 'failed' };
        }

        return { delivered: true, reason: 'sent' };
      } catch (err) {
        options.logger?.warn(
          { err, fingerprint: payload.fingerprint, module: payload.module },
          'ops_alert_webhook_request_error',
        );
        return { delivered: false, reason: 'failed' };
      }
    },
  };
}
