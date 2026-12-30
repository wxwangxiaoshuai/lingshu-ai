import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../errors.js';
import {
  createWecomOpsAlertClient,
  isValidWecomWebhookUrl,
  redactOpsAlertText,
  type OpsAlertDedupStore,
} from './wecom-ops-alert.js';

describe('wecom-ops-alert', () => {
  it('校验企业微信 Webhook URL 白名单并拒绝 SSRF 地址', () => {
    expect(
      isValidWecomWebhookUrl('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abcdef123456'),
    ).toBe(true);
    expect(isValidWecomWebhookUrl('http://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abcdef123456')).toBe(
      false,
    );
    expect(isValidWecomWebhookUrl('https://evil.example.com/cgi-bin/webhook/send?key=abcdef123456')).toBe(
      false,
    );
    expect(isValidWecomWebhookUrl('https://qyapi.weixin.qq.com/cgi-bin/webhook/send')).toBe(false);
    expect(isValidWecomWebhookUrl('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=123')).toBe(false);
  });

  it('脱敏 Bearer/token/secret 与手机号原文', () => {
    const raw =
      'Authorization=Bearer eyJhbGciOi.abc.def token=tok_123456 secret:mySecret99 mobile 13812345678';
    const redacted = redactOpsAlertText(raw);
    expect(redacted).not.toContain('eyJhbGciOi');
    expect(redacted).not.toContain('tok_123456');
    expect(redacted).not.toContain('mySecret99');
    expect(redacted).not.toContain('13812345678');
    expect(redacted).toContain('138****5678');
  });

  it('未配置 Webhook 时降级为 warn 日志且不抛错', async () => {
    const warn = vi.fn();
    const client = createWecomOpsAlertClient({
      envLabel: 'test',
      logger: { warn } as never,
    });
    const res = await client.notify({
      severity: 'WARN',
      fingerprint: 'fp-1',
      title: '测试告警',
      module: 'api',
      summary: '5xx 突增',
    });
    expect(res).toEqual({ delivered: false, reason: 'disabled' });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('支持去重、去重器异常 fail-open 与正常推送脱敏 Markdown', async () => {
    const fetchFn = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const seen = new Set<string>();
    const dedupStore: OpsAlertDedupStore = {
      async tryAcquire(fp) {
        if (seen.has(fp)) return false;
        seen.add(fp);
        return true;
      },
    };

    const client = createWecomOpsAlertClient({
      webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=testkey123456',
      envLabel: 'beta-prod',
      dedupStore,
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    const first = await client.notify({
      severity: 'CRITICAL',
      fingerprint: 'rls-violation',
      title: '租户隔离熔断',
      module: 'api',
      summary: '用户 13900139000 token=abc12345 触发越权',
      details: { tenantId: 'ten_1', secret: 'topsecret' },
      suggestion: '立即排查 SQL',
    });
    expect(first).toEqual({ delivered: true, reason: 'sent' });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const firstInit = fetchFn.mock.calls[0]?.[1];
    const body = JSON.parse(String(firstInit?.body ?? '{}')) as {
      msgtype: string;
      markdown: { content: string };
    };
    expect(body.msgtype).toBe('markdown');
    expect(body.markdown.content).toContain('[畅营家运维告警]');
    expect(body.markdown.content).toContain('139****9000');
    expect(body.markdown.content).not.toContain('abc12345');
    expect(body.markdown.content).not.toContain('topsecret');
    expect(body.markdown.content).toContain('- **secret**：***');

    // 同指纹第二次被去重
    const second = await client.notify({
      severity: 'CRITICAL',
      fingerprint: 'rls-violation',
      title: '租户隔离熔断',
      module: 'api',
      summary: '重复触发',
    });
    expect(second).toEqual({ delivered: false, reason: 'deduped' });
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // 去重器故障时 fail-open 放行
    const brokenClient = createWecomOpsAlertClient({
      webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=testkey123456',
      envLabel: 'beta-prod',
      dedupStore: {
        async tryAcquire() {
          throw new Error('redis down');
        },
      },
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    const third = await brokenClient.notify({
      severity: 'CRITICAL',
      fingerprint: 'rls-violation-2',
      title: '租户隔离熔断',
      module: 'api',
      summary: 'Redis 宕机仍需告警',
    });
    expect(third).toEqual({ delivered: true, reason: 'sent' });
  });

  it('AppError.rateLimited 返回 429 与 RATE_LIMITED 错误码', () => {
    const err = AppError.rateLimited('请求过于频繁', { retryAfterSeconds: 12 });
    expect(err.code).toBe('RATE_LIMITED');
    expect(err.httpStatus).toBe(429);
    expect(err.retryable).toBe(true);
    expect(err.detail).toEqual({ retryAfterSeconds: 12 });
  });
});
