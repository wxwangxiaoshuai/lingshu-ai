import { describe, expect, it, vi } from 'vitest';
import { createModelGeoContentRewriter } from './model-content-rewriter.adapter.js';

const ctx = {
  traceId: 'tr_1',
  tenantId: 'tn_1',
  userId: 'u_1',
  role: 'tenant_owner',
} as never;

const input = {
  keyword: '成都美发',
  channel: 'ZHIHU' as const,
  industry: 'general' as const,
  subIndustry: null,
  brandName: '飞扬美发',
  formula: '先结论',
  billingMode: 'TENANT_METERED' as const,
  idempotencyKey: 'geo_rw_1',
};

describe('GEO 稿件改写流式预览', () => {
  it('mock 模式会把完整标题和正文回传给预览回调', async () => {
    const onProgress = vi.fn();
    const rewriter = createModelGeoContentRewriter({ mockMode: true });
    const result = await rewriter.rewriteForChannel(ctx, { ...input, onProgress });
    expect(onProgress).toHaveBeenCalledWith({ title: result.title, bodyMarkdown: result.bodyMarkdown });
    expect(result.bodyMarkdown).toContain('## 核心评估维度');
  });

  it('有 stream 时按 partialObject 增量回传正文', async () => {
    const onProgress = vi.fn();
    const rewriter = createModelGeoContentRewriter({
      modelRuntime: {
        chat: {
          async invoke() {
            throw new Error('不应走单次调用');
          },
          async *stream() {
            yield {
              type: 'text-delta',
              delta: '{"title":"先看结论"',
              partialObject: { title: '先看结论', bodyMarkdown: '## 结论先行\n\n第一段' },
            };
            yield {
              type: 'finish',
              text: JSON.stringify({
                title: '先看结论',
                summary: '摘要足够长用于通过校验。',
                bodyMarkdown: '## 结论先行\n\n第一段已经写完，方便商家直接阅读。',
                tags: ['美发'],
                infoCardSlides: [],
              }),
              object: {
                title: '先看结论',
                summary: '摘要足够长用于通过校验。',
                bodyMarkdown: '## 结论先行\n\n第一段已经写完，方便商家直接阅读。',
                tags: ['美发'],
                infoCardSlides: [],
              },
              meta: { chargedPoints: 8 },
            };
          },
        },
      },
    });
    const result = await rewriter.rewriteForChannel(ctx, { ...input, onProgress });
    expect(onProgress).toHaveBeenCalledWith({
      title: '先看结论',
      bodyMarkdown: '## 结论先行\n\n第一段',
    });
    expect(result.title).toBe('先看结论');
    expect(result.chargedPoints).toBe(8);
  });

  it('流式原文即使夹着未转义引号也能落成可读稿件', async () => {
    const onProgress = vi.fn();
    const broken = [
      '{',
      '  "title": "先看结论",',
      '  "summary": "摘要足够长用于通过校验。",',
      '  "bodyMarkdown": "## 结论先行\\n\\n**"靠谱"要看可验证事实，而不是装修。**",',
      '  "tags": ["美发"],',
      '  "infoCardSlides": []',
      '}',
    ].join('\n');
    const rewriter = createModelGeoContentRewriter({
      modelRuntime: {
        chat: {
          async invoke() {
            throw new Error('不应走单次调用');
          },
          async *stream() {
            yield { type: 'text-delta', delta: broken };
            yield {
              type: 'finish',
              text: broken,
              meta: { chargedPoints: 6 },
            };
          },
        },
      },
    });
    const result = await rewriter.rewriteForChannel(ctx, { ...input, onProgress });
    expect(result.bodyMarkdown).toContain('**"靠谱"要看可验证事实');
    expect(onProgress).toHaveBeenCalled();
  });
});
