import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrderCashierContent } from './OrderCashierContent';

const api = vi.hoisted(() => ({ getOrderDetail: vi.fn() }));
vi.mock('../../api/order-api', () => ({ merchantOrderApi: api }));
vi.mock('../../session/merchant-session', () => ({
  useMerchantSession: () => ({ user: { role: 'tenant_owner' }, tenant: null, refreshSubscription: vi.fn() }),
}));

const activating = {
  order: {
    id: 'ord_1', paymentStatus: 'PAID', fulfillmentStatus: 'PENDING', payableAmountMicros: 1_000_000,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(), bizPayload: {}, bizSnapshot: null, subject: '套餐',
  },
  refunds: [], transactions: [],
};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); api.getOrderDetail.mockReset(); });

describe('P0-6 收银台开通轮询', () => {
  it('断网时不发轮询请求；轮询偶发失败保留上次可信状态而非清空收银台', async () => {
    api.getOrderDetail.mockResolvedValueOnce(activating);
    render(<MemoryRouter><OrderCashierContent orderId={'ord_1' as never} onPaidSuccess={() => undefined} /></MemoryRouter>);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(screen.getByText('已付款，正在开通。')).toBeTruthy();
    const base = api.getOrderDetail.mock.calls.length;

    // 轮询失败：保留已加载状态
    api.getOrderDetail.mockRejectedValue(new Error('网络抖动'));
    await act(async () => { await vi.advanceTimersByTimeAsync(3_500); });
    expect(api.getOrderDetail.mock.calls.length).toBeGreaterThan(base);
    expect(screen.queryByText(/收银台加载失败/)).toBeNull();
    expect(screen.getByText('已付款，正在开通。')).toBeTruthy();

    // 断网：不再请求
    const calls = api.getOrderDetail.mock.calls.length;
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(api.getOrderDetail.mock.calls.length).toBe(calls);
  });

  it('父组件每次渲染传入新回调时，30 秒后仍自动停止轮询', async () => {
    api.getOrderDetail.mockResolvedValue(activating);
    const { rerender } = render(<MemoryRouter><OrderCashierContent orderId={'ord_1' as never} onPaidSuccess={() => undefined} /></MemoryRouter>);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    for (let i = 0; i < 12; i += 1) {
      rerender(<MemoryRouter><OrderCashierContent orderId={'ord_1' as never} onPaidSuccess={() => undefined} /></MemoryRouter>);
      await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    }
    const calls = api.getOrderDetail.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(api.getOrderDetail.mock.calls.length).toBe(calls);
  });
});
