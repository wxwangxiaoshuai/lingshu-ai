import { createHash } from 'node:crypto';
import { IdFactory } from '@lingshu/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DecryptedProviderConfig, ProtocolExecutor } from '../types.js';
import { discoverVendorModels, probeProviderConnection } from './discovery.js';
import { createHttpModerationDriver, decideModerationOutcome } from './moderation-driver.js';
import { maskApiKey } from '../security/credential-cipher.js';

const provider = {
  protocol: 'moderation_aliyun',
  baseUrl: 'https://moderation.example.test',
  apiKey: JSON.stringify({ accessKeyId: 'LTAI1234567890', accessKeySecret: 'test-signing-secret' }),
  customHeaders: { authorization: 'stale', 'X-Acs-Action': 'stale', 'x-test': 'trace' },
} satisfies Pick<DecryptedProviderConfig, 'protocol' | 'baseUrl' | 'apiKey' | 'customHeaders'>;

const executor: ProtocolExecutor = {
  generateText: vi.fn(),
  streamText: vi.fn(),
};
const driver = createHttpModerationDriver(executor);
const defaults = {
  provider: {
    ...provider,
    id: IdFactory.modelProvider(),
    displayName: '审核测试渠道',
    preset: 'custom',
    providerCode: 'test',
    defaultTimeoutMs: 10_000,
  } satisfies DecryptedProviderConfig,
  providerModelId: 'comment_detection',
  reviewBps: 4_000,
  blockBps: 8_000,
  signal: new AbortController().signal,
} as const;

afterEach(() => vi.unstubAllGlobals());

describe('签名内容安全协议', () => {
  it('按模态签名请求并识别文本风险，忽略图片白名单结果', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        Code: 200,
        Data: { labels: 'sexual_content', reason: '{"riskLevel":"high","riskWords":"不得写入调用摘要"}' },
      }))
      .mockResolvedValueOnce(Response.json({
        Code: 200,
        Data: { RiskLevel: 'none', Result: [{ Label: 'nonLabel_lib', Confidence: 100 }] },
      }));
    vi.stubGlobal('fetch', fetchMock);
    const out = await driver.check({
      ...defaults,
      items: [{ type: 'text', text: '审核样本' }, { type: 'image', imageUrl: 'https://example.test/image' }],
    });
    expect(out.categories).toEqual([{ category: 'porn', label: '涉黄低俗', scoreBps: 9_500, flagged: true }]);
    expect(decideModerationOutcome(out.categories, 4_000, 8_000)).toBe('block');
    expect(out.reasonSummary).toBe('检测到涉黄低俗风险');

    const [, textOptions] = fetchMock.mock.calls[0]!;
    const headers = new Headers(textOptions?.headers);
    const body = String(textOptions?.body);
    expect(headers.get('x-acs-action')).toBe('TextModeration');
    expect(headers.get('x-acs-content-sha256')).toBe(createHash('sha256').update(body).digest('hex'));
    expect(headers.get('authorization')).toMatch(/^ACS3-HMAC-SHA256 Credential=LTAI1234567890,SignedHeaders=.+,Signature=[a-f0-9]{64}$/);
    expect(headers.get('x-test')).toBe('trace');
    expect(new URLSearchParams(body).get('Service')).toBe('comment_detection');
    const [, imageOptions] = fetchMock.mock.calls[1]!;
    expect(new Headers(imageOptions?.headers).get('x-acs-action')).toBe('ImageModeration');
    expect(new URLSearchParams(String(imageOptions?.body)).get('Service')).toBe('baselineCheck');
  });

  it.each([{ Code: 200 }, { Code: 200, Data: {} }, { Code: 403, Message: '上游敏感内容' }])(
    '审核与探活均拒绝无效裁决 %#',
    async (reply) => {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json(reply)));
      await expect(driver.check({ ...defaults, items: [{ type: 'text', text: '样本' }] }))
        .rejects.toMatchObject({ code: 'MODEL_PROVIDER_UNAVAILABLE' });
      const probe = await probeProviderConnection(defaults.provider);
      expect(probe.ok).toBe(false);
      expect(probe.errorReason).not.toContain('上游敏感内容');
    },
  );

  it('内置清单可离线读取，并绑定六个独立审核服务码', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const result = await discoverVendorModels(defaults.provider);
    expect(result.models.map((model) => [model.providerModelId, model.defaultConfigJson])).toEqual([
      ['query_security_check_pro', { supportedModalities: ['text'], imageSource: 'https_or_inline' }],
      ['response_security_check_pro', { supportedModalities: ['text'], imageSource: 'https_or_inline' }],
      ['img_query_security_check', { supportedModalities: ['image'], imageSource: 'https_or_inline' }],
      ['img_response_security_check', { supportedModalities: ['image'], imageSource: 'https_or_inline' }],
      ['text_img_security_check', { supportedModalities: ['text', 'image'], imageSource: 'https_or_inline' }],
      ['text_file_sec_sync_check', { supportedModalities: ['text', 'file'] }],
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([['PASS', 'pass'], ['watch', 'review'], ['mask', 'review'], ['block', 'block']])(
    '图文在一次调用中传入并保留厂商裁决 %s',
    async (suggestion, decision) => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
        Code: 200, RequestId: 'guard-123', Data: { Suggestion: suggestion, Detail: [{ RawContent: '秘密原文' }] },
      }));
      vi.stubGlobal('fetch', fetchMock);
      const out = await driver.check({
        ...defaults,
        providerModelId: 'text_img_security_check',
        items: [{ type: 'text', text: '文本' }, { type: 'image', imageUrl: 'https://example.test/image.png' }],
      });
      expect(out).toMatchObject({ decision, flatUnits: 1, upstreamRequestId: 'guard-123' });
      expect(JSON.stringify(out)).not.toContain('秘密原文');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, request] = fetchMock.mock.calls[0]!;
      expect(new Headers(request?.headers).get('x-acs-action')).toBe('MultiModalGuard');
      const form = new URLSearchParams(String(request?.body));
      expect(form.get('Service')).toBe('text_img_security_check');
      expect(JSON.parse(form.get('ServiceParameters')!)).toEqual({
        content: '文本',
        imageUrls: ['https://example.test/image.png'],
      });
    },
  );

  it('内联图片走 Base64 专用接口，文本和图片仍在同一请求', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ Code: 200, Data: { Suggestion: 'pass' } }));
    vi.stubGlobal('fetch', fetchMock);
    const out = await driver.check({
      ...defaults,
      providerModelId: 'text_img_security_check',
      items: [{ type: 'text', text: '公开样例' }, { type: 'image', imageUrl: 'data:image/png;base64,AA==' }],
    });
    expect(out).toMatchObject({ decision: 'pass', flatUnits: 1 });
    const [, request] = fetchMock.mock.calls[0]!;
    expect(new Headers(request?.headers).get('x-acs-action')).toBe('MultiModalGuardForBase64');
    const form = new URLSearchParams(String(request?.body));
    expect(form.get('Service')).toBe('text_img_security_check');
    expect(form.get('ImageBase64Str')).toBe('AA==');
    expect(JSON.parse(form.get('ServiceParameters')!)).toEqual({ content: '公开样例' });
  });

  it('已登记的文本与文件服务使用正确动作和文件字段', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      Code: 200, Data: { Suggestion: 'pass' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(driver.check({
      ...defaults, providerModelId: 'text_file_sec_sync_check', items: [{ type: 'text', text: '文本' }],
    })).rejects.toMatchObject({ code: 'VALIDATION_FAILED', message: expect.stringContaining('需要文件链接') });
    expect(fetchMock).not.toHaveBeenCalled();
    const out = await driver.check({
      ...defaults,
      providerModelId: 'text_file_sec_sync_check',
      items: [{ type: 'text', text: '文本' }, { type: 'file', fileUrl: 'https://example.test/document.pdf' }],
    });
    expect(out).toMatchObject({ decision: 'pass', flatUnits: 1 });
    const [, options] = fetchMock.mock.calls[0]!;
    expect(new Headers(options?.headers).get('x-acs-action')).toBe('MultiModalGuard');
    const body = new URLSearchParams(String(options?.body));
    expect(body.get('Service')).toBe('text_file_sec_sync_check');
    expect(JSON.parse(body.get('ServiceParameters')!)).toEqual({
      content: '文本',
      fileUrls: ['https://example.test/document.pdf'],
    });
  });

  it('校验服务模态，并拒绝未知裁决', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      Code: 200, Data: { Suggestion: 'unknown' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(driver.check({
      ...defaults, providerModelId: 'img_response_security_check', items: [{ type: 'text', text: '样本' }],
    })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(driver.check({
      ...defaults, providerModelId: 'response_security_check_pro', items: [{ type: 'text', text: '样本' }],
    })).rejects.toMatchObject({ code: 'MODEL_PROVIDER_UNAVAILABLE' });
  });

  it('上游业务码 408 提示核对 Base64 专用接口授权，并保留请求 ID', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ Code: 408, RequestId: 'guard-denied-1', Data: null })));
    await expect(driver.check({
      ...defaults,
      providerModelId: 'img_query_security_check',
      items: [{ type: 'image', imageUrl: 'data:image/png;base64,AA==' }],
    })).rejects.toMatchObject({
      retryable: false,
      message: expect.stringMatching(/RAM 权限.*MultiModalGuardForBase64.*Code 408.*guard-denied-1/),
    });
  });

  it('掩码只显示访问标识的部分字符', () => {
    expect(maskApiKey(provider.apiKey)).toBe('AK:LTAI****7890');
    expect(maskApiKey('{"accessKeySecret":"bad-secret"}')).toBe('****');
  });
});
