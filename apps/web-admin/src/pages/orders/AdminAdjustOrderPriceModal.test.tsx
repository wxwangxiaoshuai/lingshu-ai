import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OrderId, OrderSummaryDto } from '@lingshu/shared';
import { adminOrderApi } from '../../api/order-api';
import { AdminAdjustOrderPriceModal } from './AdminAdjustOrderPriceModal';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const unpaidOrder = {
  id: 'ord_price_01' as OrderId,
  subject: '全能增长小队（按月付费）',
  paymentStatus: 'UNPAID',
  originalAmountMicros: 499_000_000,
  discountAmountMicros: 0,
  payableAmountMicros: 499_000_000,
} as unknown as OrderSummaryDto;

describe('AdminAdjustOrderPriceModal（FR-16 待支付订单改价）', () => {
  it('支持快捷点选 ¥0.00 测试免单与 ¥0.01 小额测试并拦截超原价输入', async () => {
    const adjustSpy = vi.spyOn(adminOrderApi, 'adjustOrderPrice').mockResolvedValue({
      order: { ...unpaidOrder, payableAmountMicros: 0, discountAmountMicros: 499_000_000 },
      closedPendingTxId: 'pay_old_01',
    });
    const onSucceeded = vi.fn();

    render(
      <AdminAdjustOrderPriceModal
        open
        order={unpaidOrder}
        onOpenChange={vi.fn()}
        onSucceeded={onSucceeded}
      />,
    );

    // 超原价校验拦截
    fireEvent.change(screen.getByLabelText('调整后应付金额（元）'), { target: { value: '500.00' } });
    fireEvent.change(screen.getByLabelText('改价原因'), { target: { value: '错误测试' } });
    fireEvent.click(screen.getByRole('button', { name: '确认调整价格' }));
    expect(screen.getByText(/调整后应付金额不能高于订单原价/)).toBeTruthy();
    expect(adjustSpy).not.toHaveBeenCalled();

    // 快捷点选 ¥0.01 小额测试
    fireEvent.click(screen.getByRole('button', { name: '¥0.01（小额测试）' }));
    fireEvent.click(screen.getByRole('button', { name: '确认调整价格' }));
    await waitFor(() => {
      expect(adjustSpy).toHaveBeenCalledWith('ord_price_01', {
        payableAmountMicros: 10_000,
        reason: '错误测试',
      });
    });

    // 快捷点选 ¥0.00 测试免单
    fireEvent.click(screen.getByRole('button', { name: '¥0.00（测试免单）' }));
    fireEvent.click(screen.getByRole('button', { name: '确认调整价格' }));
    await waitFor(() => {
      expect(adjustSpy).toHaveBeenLastCalledWith('ord_price_01', {
        payableAmountMicros: 0,
        reason: '错误测试',
      });
    });
    expect(onSucceeded).toHaveBeenCalledTimes(2);
  });
});
