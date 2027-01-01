import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, IdFactory } from '@lingshu/shared';
import { createProdAliyunFourFactorAdapter } from './aliyun-four-factor.adapter.js';
import { KybProviderUnavailableError } from './kyb-provider.port.js';

const logger = createLogger('test-kyb', 'silent');

describe('createProdAliyunFourFactorAdapter (AC-02)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  const sampleInput = {
    companyName: '上海测试科技有限公司',
    creditCode: '91310000MA1FL00000',
    legalPersonName: '张三',
    legalPersonIdNo: '310101199001011234',
    traceId: IdFactory.trace(),
  };

  it('rejects mismatch when code is "0" (API call succeeded) but data.result is "0"', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ code: '0', data: { result: '0', desc: '企业四要素不一致' } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    ) as typeof fetch;

    const adapter = createProdAliyunFourFactorAdapter({
      endpoint: 'https://kyb.example.com/verify',
      appCode: 'test-app-code',
      logger,
    });
    const res = await adapter.verifyEnterpriseFourFactors(sampleInput);
    expect(res.passed).toBe(false);
    expect(res.reason).toContain('不一致');
  });

  it('fails closed when data.result is missing even if code is "0"', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ code: 0, message: 'ok' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    ) as typeof fetch;

    const adapter = createProdAliyunFourFactorAdapter({
      endpoint: 'https://kyb.example.com/verify',
      appCode: 'test-app-code',
      logger,
    });
    const res = await adapter.verifyEnterpriseFourFactors(sampleInput);
    expect(res.passed).toBe(false);
  });

  it('passes only when API code is successful and data.result is strictly "1"', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ code: '0', data: { result: '1', desc: '一致' } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    ) as typeof fetch;

    const adapter = createProdAliyunFourFactorAdapter({
      endpoint: 'https://kyb.example.com/verify',
      appCode: 'test-app-code',
      logger,
    });
    const res = await adapter.verifyEnterpriseFourFactors(sampleInput);
    expect(res.passed).toBe(true);
  });

  it('throws KybProviderUnavailableError on upstream 5xx', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response('upstream error', { status: 503 }),
    ) as typeof fetch;

    const adapter = createProdAliyunFourFactorAdapter({
      endpoint: 'https://kyb.example.com/verify',
      appCode: 'test-app-code',
      logger,
    });
    await expect(adapter.verifyEnterpriseFourFactors(sampleInput)).rejects.toBeInstanceOf(
      KybProviderUnavailableError,
    );
  });
});
