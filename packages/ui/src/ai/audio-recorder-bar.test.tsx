import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StepRail } from '../surfaces.js';
import { AudioRecorderBar } from './audio-recorder-bar.js';

describe('AudioRecorderBar & StepRail 多附件展开', () => {
  afterEach(cleanup);
  it('AudioRecorderBar 渲染等宽计时器并触发取消/挂入草稿/发送语音', () => {
    const onCancel = vi.fn();
    const onAttach = vi.fn();
    const onSend = vi.fn();

    render(
      <AudioRecorderBar
        elapsedSeconds={65}
        maxSeconds={300}
        onCancel={onCancel}
        onAttach={onAttach}
        onSend={onSend}
      />,
    );

    const statusEl = screen.getByText('正在录音');
    const timerEl = screen.getByText('01:05 / 05:00');
    expect(statusEl).toBeTruthy();
    expect(statusEl.getAttribute('aria-live')).toBe('polite');
    expect(timerEl).toBeTruthy();
    expect(timerEl.getAttribute('role')).toBe('timer');
    expect(timerEl.getAttribute('aria-live')).toBe('off');

    fireEvent.click(screen.getByRole('button', { name: '取消录音' }));
    fireEvent.click(screen.getByRole('button', { name: '挂入草稿附件' }));
    fireEvent.click(screen.getByRole('button', { name: '发送语音' }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onAttach).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('AudioRecorderBar 剩余 <= 10 秒进入警戒态，上传中禁用操作按钮', () => {
    const { rerender } = render(
      <AudioRecorderBar
        elapsedSeconds={292}
        maxSeconds={300}
        onCancel={() => undefined}
        onAttach={() => undefined}
        onSend={() => undefined}
      />,
    );

    expect(screen.getByText('即将达到时长上限')).toBeTruthy();

    rerender(
      <AudioRecorderBar
        elapsedSeconds={40}
        maxSeconds={300}
        uploading
        onCancel={() => undefined}
        onAttach={() => undefined}
        onSend={() => undefined}
      />,
    );
    expect(screen.getByText('正在上传语音…')).toBeTruthy();
    expect((screen.getByRole('button', { name: '发送语音' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('StepRail 多附件 details 支持点击展开与收起明细', () => {
    render(
      <StepRail
        label="附件处理"
        steps={[
          {
            id: 'input_materialize',
            label: '附件解析',
            detail: '已完成 2 个附件处理',
            status: 'complete',
            details: [
              { id: 'f1', label: '录音.wav', status: 'done', summary: '已复用历史识别结果' },
              { id: 'f2', label: '合同.pdf', status: 'done', summary: '已提取 2400 字' },
            ],
          },
        ]}
      />,
    );

    const toggleBtn = screen.getByRole('button', { name: '查看 2 项' });
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('录音.wav')).toBeNull();

    fireEvent.click(toggleBtn);
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('录音.wav')).toBeTruthy();
    expect(screen.getByText('合同.pdf')).toBeTruthy();
  });
});
