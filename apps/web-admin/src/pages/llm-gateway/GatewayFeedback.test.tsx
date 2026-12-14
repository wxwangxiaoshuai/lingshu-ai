import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PricingMeterFormDrawer } from '../../components/pricing/PricingMeterFormDrawer';
import { PricingFeedback, ProviderProbeFeedback } from './GatewayFeedback';

afterEach(cleanup);

it('配价后跳过已生效和预留模型，继续当前筛选范围的下一项', () => {
  const saved = { id: '1', displayName: '视频生成', meterStatus: 'ACTIVE', modelType: 'video_gen' } as const;
  const next = { ...saved, id: '3', meterStatus: 'UNPRICED' } as const;
  const rows = [saved, { ...next, id: '2', modelType: 'realtime_voice' }, next] as const;
  const open = vi.fn();
  render(<PricingFeedback<typeof rows[number]> saved={saved} rows={rows} onOpen={open} onDismiss={vi.fn()} />);
  fireEvent.click(screen.getByText('下一项（剩 1）'));
  expect(open).toHaveBeenCalledWith(next);
  fireEvent.click(screen.getByText('查看配置'));
  expect(open).toHaveBeenLastCalledWith(saved);
});

it('历史异常不推断原因，只读账号不展示配置按钮', () => {
  const provider = {
    status: 'ACTIVE', lastProbeAt: '2026-01-01T12:00:00Z', lastProbeLatencyMs: null, lastProbeStatus: 'FAILED',
  } as const;
  const view = render(<ProviderProbeFeedback provider={provider} />);
  expect(screen.getByText(/请重新探活查看原因/)).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
  const edit = vi.fn();
  view.rerender(<ProviderProbeFeedback provider={provider} reason="请求超时" onEdit={edit} />);
  expect(screen.getByText('请求超时')).toBeTruthy();
  fireEvent.click(screen.getByText('检查配置'));
  expect(edit).toHaveBeenCalledOnce();
});

it('包价实时换算，切换高级设置保留已填价格', () => {
  const model = { modelKey: 'test.video', displayName: '视频生成', modelType: 'video_gen' } as const;
  const props = { open: true, lockedModel: model, editingMeter: null, onSaved: vi.fn(), onOpenChange: vi.fn() };
  const view = render(<PricingMeterFormDrawer {...props} />);
  const cost = screen.getByLabelText(/采购总价（元）/) as HTMLInputElement;
  fireEvent.change(cost, { target: { value: '10' } });
  fireEvent.change(screen.getByLabelText(/采购数量/), { target: { value: '100' } });
  expect(screen.getByText(/折合每.*约 ¥0.1/)).toBeTruthy();
  const toggle = screen.getByRole('button', { name: /高级计价设置/ });
  expect(toggle.textContent).toContain('展开');
  fireEvent.click(toggle);
  expect(toggle.textContent).toContain('收起');
  fireEvent.click(toggle);
  view.rerender(<PricingMeterFormDrawer {...props} />);
  expect(cost.value).toBe('10');
});
