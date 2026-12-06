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
        allowed: false,
        maxRefundableMicros: 0,
        willRevokeEntitlements: true,
        willRevokeCredits: true,
        effectiveLineItemIds: ['li_1'],
      })
      .mockResolvedValueOnce({
        allowed: true,
        maxRefundableMicros: 399_000_000,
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
});
