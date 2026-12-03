import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Divider, Heading, Icon, Surface, Text } from './index.js';

afterEach(cleanup);

describe('语义原语', () => {
  it('Text 按字阶与语义色输出 Token 类，mono 使用等宽数字', () => {
    render(<Text size="label" tone="danger" mono>¥12.30</Text>);
    const el = screen.getByText('¥12.30');
    expect(el.className).toContain('text-label');
    expect(el.className).toContain('text-danger');
    expect(el.className).toContain('num');
  });

  it('Text 的 className 可覆盖语义色（tailwind-merge 识别自定义字阶）', () => {
    render(<Text size="body" tone="muted" className="text-content">x</Text>);
    expect(screen.getByText('x').className).not.toContain('text-content-muted');
  });

  it('Heading 的语义层级与视觉字阶解耦', () => {
    render(<Heading level={1} size="display-md">标题</Heading>);
    const el = screen.getByRole('heading', { level: 1, name: '标题' });
    expect(el.className).toContain('text-display-md');
  });

  it('Surface 输出底色 / 圆角 / 阴影档位，Divider 与 Icon 为装饰性', () => {
    render(
      <>
        <Surface data-testid="s" tone="warning" radius="lg" elevation="card" padding="md">c</Surface>
        <Divider />
        <Icon tone="brand"><svg data-testid="i" /></Icon>
      </>,
    );
    const s = screen.getByTestId('s');
    expect(s.className).toMatch(/bg-warning-subtle/);
    expect(s.className).toMatch(/rounded-lg/);
    expect(s.className).toMatch(/shadow-card/);
    expect(screen.getByTestId('i').parentElement?.getAttribute('aria-hidden')).toBe('true');
    expect(document.querySelector('[role="presentation"]')?.getAttribute('aria-hidden')).toBe('true');
  });
});
