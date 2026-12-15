import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { BrandLogo, BrandMark } from './index.js';

afterEach(cleanup);

describe('BrandMark', () => {
  it('以 img 角色暴露无障碍名称，并支持预设与自定义尺寸', () => {
    render(
      <>
        <BrandMark size="lg" />
        <BrandMark size={16} title="迷你标志" />
      </>,
    );
    expect(screen.getByRole('img', { name: '灵枢 AI' }).getAttribute('width')).toBe('48');
    expect(screen.getByRole('img', { name: '迷你标志' }).getAttribute('width')).toBe('16');
  });

  it('多实例、多变体的渐变 id 互不冲突', () => {
    const { container } = render(
      <>
        <BrandMark variant="color" />
        <BrandMark variant="color" />
        <BrandMark variant="dark" />
      </>,
    );
    const ids = Array.from(container.querySelectorAll('linearGradient')).map((n) => n.id);
    expect(ids.length).toBe(12);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('mono 变体不含渐变并跟随 currentColor', () => {
    const { container } = render(<BrandMark variant="mono" />);
    expect(container.querySelectorAll('linearGradient').length).toBe(0);
    expect(container.querySelectorAll('path[fill="currentColor"], g[fill="currentColor"]').length).toBeGreaterThan(0);
  });

  it('组件源码内不含十六进制颜色（全部走 Token）', () => {
    const { container } = render(<BrandMark />);
    expect(container.innerHTML).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?!\))/);
  });
});

describe('BrandLogo', () => {
  it('默认仅显示一行矢量字标，深浅底分别使用亮蓝与品牌蓝', () => {
    const { container, rerender } = render(<BrandLogo />);
    expect(screen.queryByText('LINGSHU AI')).toBeNull();
    expect(container.querySelector('path[fill="var(--brand-blue)"]')).toBeTruthy();
    rerender(<BrandLogo variant="dark" />);
    expect(container.querySelector('path[fill="var(--brand-azure)"]')).toBeTruthy();
  });

  it('字标可见，标志作为装饰隐藏', () => {
    const { container } = render(<BrandLogo showSubtitle />);
    expect(screen.getByText('灵枢 AI')).toBeTruthy();
    expect(screen.getByText('LINGSHU AI')).toBeTruthy();
    expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });
});
