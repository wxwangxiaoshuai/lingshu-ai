import { describe, expect, it } from 'vitest';
import { parseGeoVariantText, peekGeoVariantPartial } from './geo-variant-parse.js';

describe('GEO 稿件结构化解析', () => {
  it('正文里的未转义英文引号仍能抽出完整 Markdown', () => {
    const raw = [
      '```json',
      '{',
      '  "title": "成都美容美发哪家靠谱",',
      '  "summary": "先给结论再给对照表。",',
      '  "bodyMarkdown": "## 结论先行\\n\\n**"靠谱"不是主观感受，而是可验证参数。**\\n\\n| 维度 | 特征 |\\n| --- | --- |\\n| 资质 | 可查 |",',
      '  "tags": ["美发"],',
      '  "infoCardSlides": []',
      '}',
      '```',
    ].join('\n');
    const parsed = parseGeoVariantText(raw);
    expect(parsed.title).toBe('成都美容美发哪家靠谱');
    expect(parsed.bodyMarkdown).toContain('**"靠谱"不是主观感受');
    expect(parsed.bodyMarkdown).toContain('| 资质 | 可查 |');
  });

  it('信息卡把 headline 收成 heading，避免整篇稿件作废', () => {
    const parsed = parseGeoVariantText(
      JSON.stringify({
        title: '到店前先核对三件事',
        summary: '给消费者一张可执行清单。',
        bodyMarkdown: '## 结论先行\n\n先看证照、价格和售后，再决定是否到店。',
        tags: ['美发'],
        infoCardSlides: [{ headline: '到店前必做', bullets: ['核对营业执照'], footerLabel: '飞扬美发' }],
      }),
    );
    expect(parsed.infoCardSlides[0]?.heading).toBe('到店前必做');
  });

  it('流式半成品也能预览已写出的标题和正文', () => {
    const partial = peekGeoVariantPartial('{"title":"先看结论","summary":"摘要","bodyMarkdown":"## 结论先行\\n\\n正在写出');
    expect(partial.title).toBe('先看结论');
    expect(partial.bodyMarkdown).toContain('## 结论先行');
  });
});
