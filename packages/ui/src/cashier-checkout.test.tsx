import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  OrderBillHeader,
  OrderRecordList,
  OrderStatusDot,
  toOrderStatusDotTone,
} from './cashier-checkout.js';

describe('OrderRecordList / OrderStatusDot', () => {
  it('渲染记录栅格、圆点状态，并触发查看详情', () => {
    const onDetail = vi.fn();
    render(
      <>
        <OrderStatusDot label="待支付" tone={toOrderStatusDotTone('orange')} />
        <OrderRecordList
          rows={[
            {
              id: 'LS1',
              subject: '轻量获客组',
              bizLabel: '续费 · 月付',
              amountLabel: '¥199.00',
              paymentLabel: '待支付',
              paymentTone: 'orange',
              fulfillmentLabel: '待履约',
              fulfillmentTone: 'dim',
              dateLabel: '2026-12-14',
              timeLabel: '14:32:08',
            },
          ]}
          renderActions={() => (
            <button type="button" onClick={onDetail}>查看详情</button>
          )}
        />
        <OrderBillHeader
          title="轻量获客组 · 续费 · 月付"
          payment={<OrderStatusDot label="待支付" tone="orange" />}
          fulfillment={<OrderStatusDot label="待履约" tone="dim" />}
        />
      </>,
    );
    expect(screen.getAllByText(/轻量获客组/).length).toBeGreaterThan(0);
    expect(screen.getByText('¥199.00')).toBeTruthy();
    expect(screen.getByLabelText('企业订单列表')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '查看详情' }));
    expect(onDetail).toHaveBeenCalledOnce();
  });
});
