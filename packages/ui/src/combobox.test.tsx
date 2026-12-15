import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Combobox } from './combobox.js';

describe('Combobox (remote search & double-line description)', () => {
  it('支持双行 description 渲染与受控 onSearchChange + shouldFilter=false 远程检索', () => {
    const onValueChange = vi.fn();
    const onSearchChange = vi.fn();

    render(
      <Combobox
        aria-label="测试商家白名单"
        placeholder="搜索并添加商家"
        shouldFilter={false}
        onSearchChange={onSearchChange}
        onValueChange={onValueChange}
        options={[
          { value: 'tn_alpha', label: '星辰美妆旗舰店', description: 'tn_alpha' },
          { value: 'tn_beta', label: '云帆数码严选', description: 'tn_beta' },
        ]}
      />,
    );

    const trigger = screen.getByRole('combobox', { name: '测试商家白名单' });
    fireEvent.click(trigger);

    expect(screen.getByText('星辰美妆旗舰店')).toBeTruthy();
    expect(screen.getByText('tn_alpha')).toBeTruthy();

    const input = screen.getByPlaceholderText('搜索…');
    fireEvent.change(input, { target: { value: '云帆' } });
    expect(onSearchChange).toHaveBeenCalledWith('云帆');

    fireEvent.click(screen.getByText('云帆数码严选'));
    expect(onValueChange).toHaveBeenCalledWith('tn_beta');
  });
});
