import { describe, expect, it } from 'vitest';
import type { ComplianceHit, ComplianceWordId } from '@lingshu/shared';
import { buildHighlightSegments, resolveFieldTextByPath } from './highlight-segments';

function makeHit(
  partial: Partial<ComplianceHit> & { start: number; end: number; severity: 'BLOCK' | 'WARN' },
): ComplianceHit {
  return {
    wordId: 'cw_test0001' as ComplianceWordId,
    word: '测试词',
    normalizedWord: '测试词',
    matchedText: '测试词',
    layer: 'PLATFORM_BASE',
    category: '广告法通用',
    legalBasis: '广告法第九条',
    suggestedReplacement: '优质',
    ...partial,
  };
}

describe('buildHighlightSegments (BR-12)', () => {
  it('空文本与无命中时原样返回', () => {
    expect(buildHighlightSegments('', [])).toEqual([]);
    expect(buildHighlightSegments('普通文案', [])).toEqual([{ key: 'plain-0', text: '普通文案' }]);
  });

  it('按 start/end 精准切分中文原文，重叠区间优先保留 BLOCK 且不重复原文', () => {
    const text = '本店全网第一名限时特惠';
    const hits = [
      makeHit({ start: 2, end: 6, severity: 'WARN', word: '全网第一' }),
      makeHit({ start: 2, end: 7, severity: 'BLOCK', word: '全网第一名' }),
      makeHit({ start: 7, end: 11, severity: 'WARN', word: '限时特惠' }),
    ];

    const segs = buildHighlightSegments(text, hits);
    expect(segs.map((s) => s.text).join('')).toBe(text);
    expect(segs).toHaveLength(3);
    expect(segs[0]).toMatchObject({ text: '本店' });
    expect(segs[1]).toMatchObject({ text: '全网第一名', hit: expect.objectContaining({ severity: 'BLOCK' }) });
    expect(segs[2]).toMatchObject({ text: '限时特惠', hit: expect.objectContaining({ severity: 'WARN' }) });
  });

  it('越界坐标自动钳制至 [0, text.length]', () => {
    const segs = buildHighlightSegments('全网第一', [
      makeHit({ start: -5, end: 99, severity: 'BLOCK', word: '全网第一' }),
    ]);
    expect(segs).toHaveLength(1);
    expect(segs[0]!.text).toBe('全网第一');
  });
});

describe('resolveFieldTextByPath (DR-06)', () => {
  it('支持 text、title、body 与 tags[i] 精确回溯', () => {
    const input = {
      text: '纯文本内容',
      fields: {
        title: '春季焕新标题',
        body: '正文内容',
        tags: ['全网第一', '口碑好店'],
      },
    };
    expect(resolveFieldTextByPath(input, 'text')).toBe('纯文本内容');
    expect(resolveFieldTextByPath(input, 'title')).toBe('春季焕新标题');
    expect(resolveFieldTextByPath(input, 'body')).toBe('正文内容');
    expect(resolveFieldTextByPath(input, 'tags[0]')).toBe('全网第一');
    expect(resolveFieldTextByPath(input, 'tags[1]')).toBe('口碑好店');
    expect(resolveFieldTextByPath(input, 'tags[9]')).toBe('');
  });
});
