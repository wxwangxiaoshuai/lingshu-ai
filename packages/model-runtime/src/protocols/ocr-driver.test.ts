import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DecryptedProviderConfig, ProtocolExecutor } from '../types.js';
import { createHttpOcrDriver } from './ocr-driver.js';

const mockExecutor = {} as ProtocolExecutor;

function makeProvider(protocol: DecryptedProviderConfig['protocol'], baseUrl: string): DecryptedProviderConfig {
  return {
    id: 'mprv_test' as DecryptedProviderConfig['id'],
    providerCode: 'test_ocr',
    displayName: 'Test OCR',
    preset: 'custom',
    protocol,
    baseUrl,
    apiKey: 'sk-test',
    customHeaders: {},
    defaultTimeoutMs: 30_000,
  };
}

describe('CHG-03: OCR Driver 内嵌子图提取与分页透传', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('ocr_zhipu_layout 正确透传 start_page_id/end_page_id/return_crop_images 并解析 layout_details 子图', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            md_results: '# 第一页\n正文\n\n---\n\n# 第二页\n图说',
            data_info: { num_pages: 2 },
            layout_details: [
              [
                {
                  label: 'image',
                  crop_image: 'data:image/png;base64,iVBORw0KGgo=',
                  caption: '商品图1',
                  bbox_2d: [10, 20, 300, 400],
                },
              ],
              [
                {
                  label: 'image',
                  image_url: 'https://cdn.example.com/p2.png',
                },
              ],
            ],
            usage: { prompt_tokens: 100, completion_tokens: 200 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const driver = createHttpOcrDriver(mockExecutor);
    const out = await driver.parse({
      provider: makeProvider('ocr_zhipu_layout', 'https://open.bigmodel.cn/api/paas/v4'),
      providerModelId: 'glm-ocr',
      source: { signedUrl: 'https://cos.example.com/demo.pdf', mimeType: 'application/pdf' },
      outputFormat: 'markdown',
      pageRange: { start: 3, end: 8 },
      signal: new AbortController().signal,
    });

    expect(capturedBody).toMatchObject({
      model: 'glm-ocr',
      return_crop_images: true,
      start_page_id: 3,
      end_page_id: 8,
    });
    expect(out.pages).toHaveLength(2);
    expect(out.pages[0]?.extractedImages?.[0]).toMatchObject({
      mimeType: 'image/png',
      base64: 'iVBORw0KGgo=',
      caption: '商品图1',
    });
    expect(out.pages[1]?.extractedImages?.[0]).toMatchObject({
      url: 'https://cdn.example.com/p2.png',
    });
  });

  it('ocr_paddle 正确解析 layoutParsingResults[i].markdown.images 映射至 extractedImages', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            result: {
              layoutParsingResults: [
                {
                  markdown: {
                    text: '# 价目表\n![](imgs/a.png)',
                    images: {
                      'imgs/a.png': 'aW1hZ2UtYnl0ZXM=',
                      'imgs/b.jpg': 'https://paddle.local/b.jpg',
                    },
                  },
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    const driver = createHttpOcrDriver(mockExecutor);
    const out = await driver.parse({
      provider: makeProvider('ocr_paddle', 'http://127.0.0.1:8080'),
      providerModelId: 'pp-structure-v3',
      source: { buffer: new Uint8Array([1, 2, 3]), mimeType: 'application/pdf' },
      outputFormat: 'markdown',
      signal: new AbortController().signal,
    });

    expect(out.pages).toHaveLength(1);
    expect(out.pages[0]?.extractedImages).toEqual([
      { imageId: 'imgs/a.png', base64: 'aW1hZ2UtYnl0ZXM=' },
      { imageId: 'imgs/b.jpg', url: 'https://paddle.local/b.jpg' },
    ]);
  });
});
