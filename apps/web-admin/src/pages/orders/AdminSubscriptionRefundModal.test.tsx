import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OrderId, OrderSummaryDto } from '@lingshu/shared';
import { adminBillingApi } from '../../api/billing-api';
import { AdminSubscriptionRefundModal } from './AdminSubscriptionRefundModal';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const mockOrder = {
  id: 'ord_sub_983' as OrderId,
  subject: '全能增长小队（按月付费）',
  bizDomain: 'subscription',
  payableAmountMicros: 499_000_000,
  refundedAmountMicros: 100_000_000,
} as unknown as OrderSummaryDto;

describe('AdminSubscriptionRefundModal（真实 SubscriptionRefundPreviewResult 契约回归）', () => {
  it('标准撤销可退上限为 0 时禁用提交，切换客诉折让后高亮 COPY-09 并可提交', async () => {
    const previewSpy = vi
      .spyOn(adminBillingApi, 'previewSubscriptionRefund')
      .mockResolvedValueOnce({
        quoteId: crypto.randomUUID(), cutoff: new Date().toISOString(), expiresAt: new Date(Date.now() + 300000).toISOString(),
        allowed: false,
        maxRefundableMicros: '0',
        willRevokeEntitlements: true,
        willRevokeCredits: true,
        effectiveLineItemIds: ['li_1'],
      })
      .mockResolvedValueOnce({
        quoteId: crypto.randomUUID(), cutoff: new Date().toISOString(), expiresAt: new Date(Date.now() + 300000).toISOString(),
        allowed: true,
        maxRefundableMicros: '399000000',
        willRevokeEntitlements: false,
        willRevokeCredits: false,
        effectiveLineItemIds: [],
      });

    render(
      <AdminSubscriptionRefundModal
        open
        order={mockOrder}
        onOpenChange={vi.fn()}
        onSucceeded={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('¥499.00 / ¥100.00')).toBeTruthy();
      expect(screen.getByText('¥0.00')).toBeTruthy();
    });
    expect((screen.getByRole('button', { name: '确认发起退款' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('radio', { name: '客诉折让（不回滚权益）' }));

    await waitFor(() => {
      expect(previewSpy).toHaveBeenCalledTimes(2);
      expect(screen.getByText(/客诉折让仅向原支付渠道退还指定金额/)).toBeTruthy();
      expect(screen.getByText('¥399.00')).toBeTruthy();
    });
    expect((screen.getByRole('button', { name: '确认发起退款' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('P0-7 / AC-54：原因为空时行内报错并聚焦原因框，编辑后清除错误', async () => {
    vi.spyOn(adminBillingApi, 'previewSubscriptionRefund').mockResolvedValue({
      quoteId: crypto.randomUUID(), cutoff: new Date().toISOString(), expiresAt: new Date(Date.now() + 300000).toISOString(),
      allowed: true, maxRefundableMicros: '399000000', willRevokeEntitlements: true, willRevokeCredits: true,
      effectiveLineItemIds: ['li_1'],
    });
    render(<AdminSubscriptionRefundModal open order={mockOrder} onOpenChange={vi.fn()} onSucceeded={vi.fn()} />);
    await waitFor(() => expect((screen.getByRole('button', { name: '确认发起退款' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: '确认发起退款' }));
    const alert = await screen.findByText('请填写退款原因（至少 2 个字符）');
    expect(alert).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: /退款原因/ }));
    fireEvent.change(screen.getByRole('textbox', { name: /退款原因/ }), { target: { value: '客户要求' } });
    expect(screen.queryByText('请填写退款原因（至少 2 个字符）')).toBeNull();
  });

  it('P0-7：预约退款展示到期核对说明，非法月序号聚焦截止字段', async () => {
    vi.spyOn(adminBillingApi, 'listOrderSegments').mockResolvedValue([
      { id: 'seg_1', planCode: 'GROWTH', state: 'ACTIVE', startAt: '2026-01-01T00:00:00.000Z', endAt: '2026-02-01T00:00:00.000Z' },
    ]);
    const order = { ...mockOrder, tenantId: 'tn_1' } as OrderSummaryDto;
    render(<AdminSubscriptionRefundModal open order={order} onOpenChange={vi.fn()} onSucceeded={vi.fn()} />);
    fireEvent.click(screen.getByRole('radio', { name: '预约退款' }));
    expect(await screen.findByText(/到期金额低于约定或权益范围变化时，将保留服务并重新核对/)).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: /截止服务月序号/ }), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: '确认发起退款' }));
    expect(await screen.findByText('请填写 1 到 12 的服务月序号')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: /截止服务月序号/ }));
  });
});
