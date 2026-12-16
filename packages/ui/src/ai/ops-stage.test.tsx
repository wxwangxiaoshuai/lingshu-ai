import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApprovalQueue } from './approval-queue.js';
import { ReachCapabilityBoard } from './reach-stage.js';

afterEach(() => cleanup());

describe('ApprovalQueue', () => {
  it('空列表不渲染表头，有数据时可键盘聚焦操作按钮', () => {
    const { rerender } = render(
      <ApprovalQueue label="审批记录列表" headers={['审批事项', '操作']} blank="当前没有待审批事项" />,
    );
    expect(screen.getByRole('heading', { name: '当前没有待审批事项' })).toBeTruthy();
    expect(document.querySelector('.feedback-art-stage')).toBeTruthy();
    expect(screen.queryByRole('columnheader')).toBeNull();

    const onOpen = vi.fn();
    rerender(
      <ApprovalQueue
        label="审批记录列表"
        headers={['审批事项', '数字员工', '等级 / 积分', '剩余有效期', '操作']}
        rows={[{
          id: 'hitl_1',
          title: '发布周末到店活动笔记',
          meta: '总店 · 李运营发起',
          roleCode: 'acquisition',
          actorName: '获客官',
          metric: 'L2 · 12 点',
          state: '剩 18 分钟',
          tone: 'urgent',
          action: '立即审批',
          onOpen,
        }]}
      />,
    );
    expect(screen.getByRole('columnheader', { name: '审批事项' })).toBeTruthy();
    const action = screen.getByRole('button', { name: '立即审批' });
    action.focus();
    expect(document.activeElement).toBe(action);
    fireEvent.click(action);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('空态恢复动作不写进状态文案', () => {
    const onRetry = vi.fn();
    render(
      <ApprovalQueue
        label="自动授权规则列表"
        variant="rules"
        headers={['数字员工', '自动执行']}
        blank="自动授权规则加载失败，请重新加载。"
        blankAction={<button type="button" onClick={onRetry}>重新加载</button>}
      />,
    );
    expect(screen.getByRole('heading', { name: '自动授权规则加载失败，请重新加载。' })).toBeTruthy();
    expect(screen.queryByRole('columnheader')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('ReachCapabilityBoard', () => {
  it('未认证可申请认证，已认证不代表服务已开通', () => {
    const onEnable = vi.fn();
    const { rerender } = render(
      <ReachCapabilityBoard
        certified={false}
        items={[{
          id: 'outbound',
          kind: 'outbound',
          roleCode: 'voice_outbound',
          title: 'AI 外呼任务',
          description: '批量回访潜在客户。',
          action: '开通 AI 外呼',
          onEnable,
        }]}
      />,
    );
    expect(screen.getByText('需企业实名认证')).toBeTruthy();
    const open = screen.getByRole('button', { name: '开通 AI 外呼' });
    open.focus();
    expect(document.activeElement).toBe(open);
    fireEvent.click(open);
    expect(onEnable).toHaveBeenCalledTimes(1);

    rerender(
      <ReachCapabilityBoard
        certified
        items={[{
          id: 'outbound',
          kind: 'outbound',
          roleCode: 'voice_outbound',
          title: 'AI 外呼任务',
          description: '批量回访潜在客户。',
          action: '开通 AI 外呼',
          onEnable,
        }]}
      />,
    );
    expect(screen.getByText('尚未确认服务配置')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(onEnable).toHaveBeenCalledTimes(1);
  });
});
