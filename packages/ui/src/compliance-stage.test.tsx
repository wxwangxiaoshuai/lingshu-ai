import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ComplianceGuide, ReachTimeTrack } from './compliance-stage.js';

describe('ComplianceGuide / ReachTimeTrack', () => {
  it('渲染白名单引导与可键盘操作的双握柄时段轨', () => {
    const onChange = vi.fn();
    render(
      <>
        <ComplianceGuide title="什么时候需要加白？" details="普通描述可直接写。">
          持有对应证明时才需要登记。
        </ComplianceGuide>
        <ReachTimeTrack
          startMinute={9 * 60}
          endMinute={19 * 60}
          legalStartMinute={8 * 60}
          legalEndMinute={21 * 60}
          onChange={onChange}
        />
      </>,
    );
    expect(screen.getByText('什么时候需要加白？')).toBeTruthy();
    expect(screen.getByRole('slider', { name: '开始时间' }).getAttribute('aria-valuetext')).toBe('09:00');
    expect(screen.getByRole('slider', { name: '结束时间' }).getAttribute('aria-valuetext')).toBe('19:00');
  });
});
