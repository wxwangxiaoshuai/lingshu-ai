import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AiMarkdown } from './ai-markdown.js';
import {
  AiConversation,
  AiDecisionCard,
  AiMessageBubble,
  AiPromptComposer,
  AiReasoningBlock,
} from './ai-chat.js';

describe('灵枢 AI 对话组件族（packages/ui/src/ai）', () => {
  it('AiConversation 空态与消息流渲染正常', () => {
    const { rerender } = render(
      <AiConversation isEmpty emptyTitle="开始试跑" emptyDescription="输入提示词体验">
        {null}
      </AiConversation>,
    );
    expect(screen.getByText('开始试跑')).toBeTruthy();

    rerender(
      <AiConversation isEmpty={false}>
        <AiMessageBubble role="user" content="你好" />
        <AiMessageBubble role="assistant" content="**你好**，我是灵枢助手" meta="命中模型 · 120ms" />
      </AiConversation>,
    );
    expect(screen.getAllByText('你好')).toHaveLength(2);
    expect(screen.getByText('命中模型 · 120ms')).toBeTruthy();
  });

  it('AiReasoningBlock 支持点击折叠与展开', () => {
    render(<AiReasoningBlock content="第一步分析语义，第二步生成回复" defaultOpen />);
    expect(screen.getByText('第一步分析语义，第二步生成回复')).toBeTruthy();
    const btn = screen.getByRole('button', { name: /深度思考过程/ });
    fireEvent.click(btn);
    expect(screen.queryByText('第一步分析语义，第二步生成回复')).toBeNull();
  });

  it('AiMarkdown 正确渲染表格、引用块、分割线、有序列表、代码块与行内样式', () => {
    const md = [
      '### 修改点对照',
      '> 本店精选健康护理类商品',
      '---',
      '| 原表述 | 问题 | 修改方式 |',
      '|---|---|---|',
      '| 全场最低价 | 绝对化用语 | 改为~~最低价~~ **限时优惠** |',
      '1. 第一条建议',
      '2. 查看 [合规文档](https://example.com/guide)',
      '```json',
      '{"ok":true}',
      '```',
    ].join('\n');

    render(<AiMarkdown content={md} />);
    expect(screen.getByText('修改点对照')).toBeTruthy();
    expect(screen.getByText('本店精选健康护理类商品')).toBeTruthy();
    expect(screen.getByRole('table')).toBeTruthy();
    expect(screen.getByText('原表述')).toBeTruthy();
    expect(screen.getByText('全场最低价')).toBeTruthy();
    expect(screen.getByText('限时优惠')).toBeTruthy();
    expect(screen.getByText('第一条建议')).toBeTruthy();
    expect(screen.getByRole('link', { name: '合规文档' }).getAttribute('href')).toBe('https://example.com/guide');
    expect(screen.getByText('{"ok":true}')).toBeTruthy();
    expect(screen.getByRole('button', { name: '复制代码块' })).toBeTruthy();
  });

  it('AiDecisionCard 区分校准与未校准徽标', () => {
    render(
      <AiDecisionCard
        conclusion="判断通过（YES）"
        confidenceBps={7800}
        calibrated={false}
        reason="模型不支持置信度校准，已降级自评"
      />,
    );
    expect(screen.getByText('普通自评（未校准）')).toBeTruthy();
    expect(screen.getByText('78.0%')).toBeTruthy();
  });

  it('AiPromptComposer 支持快捷样例、Enter 提交与停止生成', () => {
    const onChange = vi.fn();
    const onSubmit = vi.fn();
    const onStop = vi.fn();
    const { rerender } = render(
      <AiPromptComposer
        value="测试提示词"
        onChange={onChange}
        onSubmit={onSubmit}
        onStop={onStop}
        quickPrompts={['帮我润色一条门店文案']}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '帮我润色一条门店文案' }));
    expect(onChange).toHaveBeenCalledWith('帮我润色一条门店文案');

    const textarea = screen.getByRole('textbox', { name: '测试输入提示词' });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
    expect(onSubmit).toHaveBeenCalledTimes(1);

    rerender(
      <AiPromptComposer
        value="测试提示词"
        onChange={onChange}
        onSubmit={onSubmit}
        onStop={onStop}
        running
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /停止生成/ }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });
});
