import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { TextMark } from './text-mark.js';

describe('TextMark', () => {
  it('未传 onClick 时渲染静态 mark 元素并应用语义 tone 类', () => {
    const { container } = render(<TextMark tone="warning">限时特惠</TextMark>);
    const mark = container.querySelector('mark');
    expect(mark).not.toBeNull();
    expect(mark?.textContent).toBe('限时特惠');
    expect(mark?.className).toContain('bg-warning-subtle');
    expect(mark?.className).toContain('border-warning/40');
  });

  it('传入 onClick 时渲染语义化 button 并支持 active / aria-pressed 与点击', () => {
    const onClick = vi.fn();
    render(
      <TextMark tone="danger" active onClick={onClick} title="强制拦截词">
        全网第一
      </TextMark>,
    );
    const btn = screen.getByRole('button', { name: '全网第一' });
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect(btn.className).toContain('bg-danger-subtle');
    expect(btn.className).toContain('ring-focus');
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
