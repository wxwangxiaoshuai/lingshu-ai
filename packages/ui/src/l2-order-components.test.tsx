import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Accordion,
  CashierBenefitStrip,
  CashierSuccessView,
  DatePicker,
  DateRange,
} from './index.js';

afterEach(cleanup);

describe('Accordion L2 组件', () => {
  const items = [
    { value: 'a', title: '商品明细', content: <div>明细内容 A</div> },
    { value: 'b', title: '支付流水', content: <div>流水内容 B</div> },
    { value: 'c', title: '退款记录', content: <div>退款内容 C</div> },
  ];

  it('single 模式下互斥展开并支持键盘方向键与 Home/End 导航', () => {
    render(<Accordion type="single" items={items} />);
    const btnA = screen.getByRole('button', { name: '商品明细' });
    const btnB = screen.getByRole('button', { name: '支付流水' });
    const btnC = screen.getByRole('button', { name: '退款记录' });

    expect(btnA.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(btnA);
    expect(btnA.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('明细内容 A')).toBeTruthy();

    fireEvent.click(btnB);
    expect(btnA.getAttribute('aria-expanded')).toBe('false');
    expect(btnB.getAttribute('aria-expanded')).toBe('true');

    btnA.focus();
    fireEvent.keyDown(btnA, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(btnB);
    fireEvent.keyDown(btnB, { key: 'End' });
    expect(document.activeElement).toBe(btnC);
    fireEvent.keyDown(btnC, { key: 'Home' });
    expect(document.activeElement).toBe(btnA);
    fireEvent.keyDown(btnA, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(btnC);
  });

  it('multiple 模式允许同时展开多项', () => {
    render(<Accordion type="multiple" defaultValue={['a']} items={items} />);
    fireEvent.click(screen.getByRole('button', { name: '支付流水' }));
    expect(screen.getByText('明细内容 A')).toBeTruthy();
    expect(screen.getByText('流水内容 B')).toBeTruthy();
  });
});

describe('DatePicker / DateRange L2 组件', () => {
  it('DatePicker 支持打开面板选择日期与一键清空', () => {
    const onChange = vi.fn();
    render(<DatePicker value="2026-12-04" onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: '清空日期' }));
    expect(onChange).toHaveBeenCalledWith(null);

    fireEvent.click(screen.getByRole('button', { name: '选择日期' }));
    fireEvent.click(screen.getByRole('button', { name: '2026-12-10' }));
    expect(onChange).toHaveBeenCalledWith('2026-12-10');
  });

  it('DateRange 支持快捷预设区间、起止日期点选与清空', () => {
    const onChange = vi.fn();
    render(<DateRange value={{ from: '2026-12-01', to: '2026-12-04' }} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: '清空日期' }));
    expect(onChange).toHaveBeenCalledWith({ from: null, to: null });

    fireEvent.click(screen.getByRole('button', { name: '选择日期范围' }));
    fireEvent.click(screen.getByRole('button', { name: '2026-12-12' }));
    fireEvent.click(screen.getByRole('button', { name: '2026-12-05' }));
    expect(onChange).toHaveBeenCalledWith({ from: '2026-12-05', to: '2026-12-12' });

    fireEvent.click(screen.getByRole('button', { name: '选择日期范围' }));
    fireEvent.click(screen.getByRole('button', { name: '近 7 天' }));
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it('CashierBenefitStrip 与 CashierSuccessView 渲染权益摘要与成交回执', () => {
    render(
      <>
        <CashierBenefitStrip summary="轻量获客组 · 支付后立得 15,000 能量点" savingsText="已省 ¥100.00" />
        <CashierSuccessView
          title="全能增长小队已就位！"
          subtitle="权益已秒级生效"
          receiptItems={[{ label: '已到账能量点', value: '+55,000 点' }]}
        />
      </>,
    );

    expect(screen.getByText('轻量获客组 · 支付后立得 15,000 能量点')).toBeTruthy();
    expect(screen.getByText('已省 ¥100.00')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('全能增长小队已就位！');
    expect(screen.getByText('+55,000 点')).toBeTruthy();
  });
});
