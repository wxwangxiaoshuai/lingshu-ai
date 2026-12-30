import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { compileHttpRequest } from './http-compiler.js';
import { applyHttpSigning } from './http-signer.js';

describe('http-signer & nested bodyTemplate compiler', () => {
  it('HMAC_SHA256_BODY_TIMESTAMP 在 JSON Body 注入秒级 timestamp 与 sign', () => {
    const nowMs = 1_735_555_200_000;
    const secret = 'sec_demo_001';
    const signed = applyHttpSigning({
      strategy: 'HMAC_SHA256_BODY_TIMESTAMP',
      request: {
        url: 'https://open.example.com/hook/abc',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ msg_type: 'interactive' }),
      },
      args: {},
      signingSecret: secret,
      nowMs,
    });
    const body = JSON.parse(signed.body!) as Record<string, unknown>;
    const expectedTs = String(Math.floor(nowMs / 1000));
    const expectedSign = createHmac('sha256', `${expectedTs}\n${secret}`).update('').digest('base64');
    expect(body.timestamp).toBe(expectedTs);
    expect(body.sign).toBe(expectedSign);
    expect(body.msg_type).toBe('interactive');
  });

  it('HMAC_SHA256_QUERY_TIMESTAMP 在 URL Query 注入毫秒 timestamp 与 sign', () => {
    const nowMs = 1_735_555_200_123;
    const secret = 'SEC_demo_002';
    const signed = applyHttpSigning({
      strategy: 'HMAC_SHA256_QUERY_TIMESTAMP',
      request: {
        url: 'https://oapi.example.com/robot/send?access_token=tok1',
        headers: {},
        body: '{"msgtype":"markdown"}',
      },
      args: {},
      signingSecret: secret,
      nowMs,
    });
    const urlObj = new URL(signed.url);
    const expectedSign = createHmac('sha256', secret).update(`${nowMs}\n${secret}`).digest('base64');
    expect(urlObj.searchParams.get('timestamp')).toBe(String(nowMs));
    expect(urlObj.searchParams.get('sign')).toBe(expectedSign);
    expect(urlObj.searchParams.get('access_token')).toBe('tok1');
  });

  it('MD5_FORM_PARAM_KEY_CUSTOMER 组装表单并生成大写 MD5 签名', () => {
    const args = { com: 'shunfeng', num: 'SF123456' };
    const signed = applyHttpSigning({
      strategy: 'MD5_FORM_PARAM_KEY_CUSTOMER',
      request: {
        url: 'https://poll.example.com/poll/query.do',
        headers: {},
      },
      args,
      signingSecret: 'key_abc',
      signingMeta: { customer: 'CUST_999' },
    });
    const form = new URLSearchParams(signed.body);
    const paramJson = JSON.stringify(args);
    const expected = createHash('md5')
      .update(`${paramJson}key_abcCUST_999`, 'utf8')
      .digest('hex')
      .toUpperCase();
    expect(form.get('customer')).toBe('CUST_999');
    expect(form.get('param')).toBe(paramJson);
    expect(form.get('sign')).toBe(expected);
    expect(signed.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
  });

  it('缺签名密钥时抛出 401', () => {
    expect(() =>
      applyHttpSigning({
        strategy: 'HMAC_SHA256_BODY_TIMESTAMP',
        request: { url: 'https://open.example.com/hook', headers: {} },
        args: {},
      }),
    ).toThrow(/缺少接口签名密钥/);
  });

  it('compileHttpRequest 支持嵌套 bodyTemplate 递归插值并兼容存量浅合并', () => {
    const nested = compileHttpRequest(
      {
        method: 'POST',
        urlTemplate: 'https://open.example.com/hook',
        bodyTemplate: {
          msg_type: 'interactive',
          card: {
            header: { title: { content: '{{title}}' } },
            payload: '{{fields}}',
          },
        },
      },
      { title: '线索提醒', fields: { score: 95 }, extraUnused: 'ignored' },
    );
    expect(JSON.parse(nested.body!)).toEqual({
      msg_type: 'interactive',
      card: {
        header: { title: { content: '线索提醒' } },
        payload: { score: 95 },
      },
    });

    const legacy = compileHttpRequest(
      {
        method: 'POST',
        urlTemplate: 'https://api.example.com/v1/items',
        bodyTemplate: { source: 'legacy' },
      },
      { name: 'item1' },
    );
    expect(JSON.parse(legacy.body!)).toEqual({ source: 'legacy', name: 'item1' });
  });
});
