import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TopBanner } from './banner.js';

afterEach(cleanup);

describe('TopBanner', () => {
  it('supports info tone and dismiss button', () => {
    const onDismiss = vi.fn();
    render(
      <TopBanner
        tone="info"
        message="面试体验期还剩 3 天"
        onDismiss={onDismiss}
        action={<button type="button">升级正式方案</button>}
      />,
    );

    expect(screen.getByRole('status').textContent).toContain('面试体验期还剩 3 天');
    fireEvent.click(screen.getByRole('button', { name: '关闭提示' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('宽限期用状态提示，积分不足保留告警语义和操作入口', () => {
    const { rerender } = render(
      <TopBanner appearance="renewal" tone="warn" message="宽限期还剩 3 天" action="立即续费" />,
    );
    expect(screen.getByRole('status').textContent).toContain('立即续费');
    rerender(<TopBanner appearance="credit" tone="warn" message="算力积分不足" action="去充值" />);
    expect(screen.getByRole('alert').textContent).toContain('去充值');
  });

  it('uses alert role for error tone without dismiss button when omitted', () => {
    render(<TopBanner tone="error" message="订阅已暂停" />);
    expect(screen.getByRole('alert').textContent).toContain('订阅已暂停');
    expect(screen.queryByRole('button', { name: '关闭提示' })).toBeNull();
  });
});
