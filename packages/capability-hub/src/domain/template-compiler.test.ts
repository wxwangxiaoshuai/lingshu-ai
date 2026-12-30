import { describe, expect, it } from 'vitest';
import { compileTemplateBlueprint } from './template-compiler.js';

describe('template-compiler', () => {
  it('群机器人未填可选密钥时降级为 signingStrategy=NONE 与 authScope=NONE', () => {
    const noSecret = compileTemplateBlueprint({
      templateCode: 'webhook_group_card',
      ownerScope: 'TENANT',
      fields: { webhookUrl: 'https://open.example.com/open-apis/bot/v2/hook/test-id' },
      allowLocalhostDev: false,
    });
    expect(noSecret.authScope).toBe('NONE');
    expect(noSecret.authType).toBe('NONE');
    expect(noSecret.httpTools[0]?.httpSpec?.signingStrategy).toBe('NONE');

    const withSecret = compileTemplateBlueprint({
      templateCode: 'webhook_group_card',
      ownerScope: 'TENANT',
      fields: { webhookUrl: 'https://open.example.com/open-apis/bot/v2/hook/test-id' },
      secret: 'my-secret',
      allowLocalhostDev: false,
    });
    expect(withSecret.authScope).toBe('TENANT_SHARED');
    expect(withSecret.authType).toBe('API_KEY');
    expect(withSecret.authConfig).toEqual({ apiKeyIn: 'signing' });
    expect(withSecret.httpTools[0]?.httpSpec?.signingStrategy).toBe('HMAC_SHA256_BODY_TIMESTAMP');
  });

  it('SSRF 拦截内网地址并拦截非法标识注入', () => {
    expect(() =>
      compileTemplateBlueprint({
        templateCode: 'webhook_group_internal',
        ownerScope: 'TENANT',
        fields: { webhookUrl: 'http://127.0.0.1:8080/hook' },
        allowLocalhostDev: false,
      }),
    ).toThrow();

    expect(() =>
      compileTemplateBlueprint({
        templateCode: 'form_workflow_table',
        ownerScope: 'TENANT',
        fields: {
          baseUrl: 'https://api.jiandaoyun.com',
          appId: '../bad',
          entryId: 'entry_1',
        },
        secret: 'k_123',
        allowLocalhostDev: false,
      }),
    ).toThrow(/格式不合法/);
  });

  it('快递 100 模板将 customer 落盘 authConfig.signingMeta 并使用 MD5 表单签名', () => {
    const compiled = compileTemplateBlueprint({
      templateCode: 'express_logistics_query',
      ownerScope: 'TENANT',
      fields: { customer: 'CUST_100' },
      secret: 'KEY_100',
      allowLocalhostDev: false,
    });
    expect(compiled.authConfig).toEqual({ apiKeyIn: 'signing', signingMeta: { customer: 'CUST_100' } });
    expect(compiled.httpTools[0]?.httpSpec?.signingStrategy).toBe('MD5_FORM_PARAM_KEY_CUSTOMER');
  });

  it('L3 工单写入模板的测试探针强制携带 X-CYJ-Dry-Run: true', () => {
    const compiled = compileTemplateBlueprint({
      templateCode: 'bridge_lead_ticket',
      ownerScope: 'TENANT',
      fields: { endpointUrl: 'https://api.example.com/cyj/tickets' },
      allowLocalhostDev: false,
    });
    expect(compiled.testProbe.kind).toBe('HTTP_DRY_RUN');
    expect(compiled.testProbe.httpSpec?.headers?.['X-CYJ-Dry-Run']).toBe('true');
  });
});
