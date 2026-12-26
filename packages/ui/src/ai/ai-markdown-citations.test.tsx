import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AiMarkdown,
  stripAllInlineCitationMarkers,
  stripStreamingTrailingCitation,
  type InlineCitationIndex,
} from './ai-markdown.js';
import { ComplianceHighlightedText } from './compliance-highlighted-text.js';

const mockCitationIndex: InlineCitationIndex = {
  kb: new Map([
    [
      1,
      {
        kind: 'kb',
        index: 1,
        key: 'cite_kb_1',
        shortLabel: '春节放假通知',
        title: '2026 春节门店营业与放假通知.pdf',
        meta: '第 2 页 · 营业安排',
        snippet: '除夕营业至 16:00，初一至初三调休，初四恢复正常营业。',
      },
    ],
    [
      2,
      {
        kind: 'kb',
        index: 2,
        key: 'cite_kb_2',
        shortLabel: '内部薪酬制度',
        title: '内部薪酬制度.docx',
        unavailableReason: '当前角色无权查看该资料原文',
      },
    ],
  ]),
  web: new Map([
    [
      1,
      {
        kind: 'web',
        index: 1,
        key: 'web_1',
        shortLabel: '行业观察',
        title: '2026 本地生活春节消费趋势报告',
        meta: '行业观察 · 2026-12-20',
        snippet: '春节期间到店餐饮与体验类核销环比增长 32%。',
        url: 'https://news.example.com/trend',
      },
    ],
  ]),
};

describe('FR-20：句内引用泡泡流式解析、防闪现、嵌套样式与合规保偏移', () => {
  afterEach(() => cleanup());
  it('streaming=true 时隐藏行尾未闭合 [kb: / [web: 尾巴，且不误伤普通文本', () => {
    expect(stripStreamingTrailingCitation('门店除夕营业至 16:00 [kb:', true)).toBe('门店除夕营业至 16:00 ');
    expect(stripStreamingTrailingCitation('门店除夕营业至 16:00 [kb:1', true)).toBe('门店除夕营业至 16:00 ');
    expect(stripStreamingTrailingCitation('行业趋势增长 [web:', true)).toBe('行业趋势增长 ');
    expect(stripStreamingTrailingCitation('普通方括号 [说明', true)).toBe('普通方括号 [说明');
    expect(stripStreamingTrailingCitation('门店除夕营业至 16:00 [kb:1]', false)).toBe('门店除夕营业至 16:00 [kb:1]');
    expect(stripAllInlineCitationMarkers('结论 [kb:1] 与趋势 [web:1]')).toBe('结论  与趋势 ');
  });

  it('解析正文与加粗嵌套中的 [kb:1]/[web:1]，幻觉编号静默剥离，代码块不误解析，点击展开摘录并支持居中 Modal', () => {
    const onInspectKbCitation = vi.fn();
    render(
      <AiMarkdown
        content={[
          '除夕安排：**营业至 16:00 [kb:1]**，幻觉编号[kb:99]不应露出，趋势参考 [web:1]。',
          '',
          '无权资料参考 [kb:2]。',
          '',
          '```text',
          '代码块中的 [kb:1] 保持原样',
          '```',
        ].join('\n')}
        citationIndex={mockCitationIndex}
        onInspectKbCitation={onInspectKbCitation}
      />,
    );

    expect(screen.queryByText(/\[kb:99\]/)).toBeNull();
    expect(screen.getByText('代码块中的 [kb:1] 保持原样')).toBeTruthy();

    // 点击知识库泡泡 → 展开原位摘录卡 → 点击查看完整切片触发 Modal 回调
    fireEvent.click(screen.getByRole('button', { name: '查看来源：2026 春节门店营业与放假通知.pdf' }));
    expect(screen.getByText(/除夕营业至 16:00/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '查看完整切片' }));
    expect(onInspectKbCitation).toHaveBeenCalledWith('cite_kb_1');

    // 点击无权知识库泡泡 → 仅显示不可用原因，不提供查看完整切片
    fireEvent.click(screen.getByRole('button', { name: '查看来源：内部薪酬制度.docx' }));
    expect(screen.getByText('当前角色无权查看该资料原文')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '查看完整切片' })).toBeNull();

    // 点击联网泡泡 → 展示安全外链
    fireEvent.click(screen.getByRole('button', { name: '查看来源：2026 本地生活春节消费趋势报告' }));
    const extLink = screen.getByRole('link', { name: /打开原文来源/ });
    expect(extLink.getAttribute('href')).toBe('https://news.example.com/trend');
  });

  it('ComplianceHighlightedText 先按原始 UTF-16 切片再清洗孤立标记，保证合规高亮零偏移错位', () => {
    const raw = '参考资料[kb:99]写到全网第一低价[kb:1]促销';
    const start = raw.indexOf('全网第一');
    const end = start + '全网第一'.length;

    render(
      <ComplianceHighlightedText
        content={raw}
        annotations={[
          {
            start,
            end,
            severity: 'BLOCK',
            matchedText: '全网第一',
            reason: '广告法禁用绝对化用语',
            suggestedReplacement: '门店热销',
          },
        ]}
        citationIndex={mockCitationIndex}
      />,
    );

    // 精确高亮「全网第一」且无裸 [kb:99] / [kb:1] 泄露
    expect(screen.getByRole('button', { name: '查看合规提示：全网第一' })).toBeTruthy();
    expect(screen.queryByText(/\[kb:/)).toBeNull();
  });
});
