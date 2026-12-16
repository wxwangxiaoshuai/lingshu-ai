import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { IdFactory } from '@lingshu/shared';
import { RefundRecovery } from './RefundRecovery';

const api = vi.hoisted(() => ({ getOrderDetail: vi.fn(), syncRefundStatus: vi.fn(), post: vi.fn() }));
vi.mock('../../api/order-api', () => ({ adminOrderApi: api }));
vi.mock('../../api-client', () => ({ adminFetch: api.post, handleAdminApiError: vi.fn() }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const tenantId = IdFactory.tenant();
const record = {
  orderId: IdFactory.order(), id: IdFactory.subscriptionRefundRecord(), refundOrderId: IdFactory.refundOrder(),
  refundMode: 'STANDARD_REVOKE', rollbackStatus: 'PENDING', reason: '退款', amountMicros: 10000,
  settledAt: null, createdAt: new Date().toISOString(),
} as const;
const refund = { id: record.refundOrderId, tenantId, orderId: record.orderId, idempotencyKey: 'original' };

it('未知只查原单，禁止权益回收', async () => {
  const pending = { ...refund, status: 'PENDING' };
  api.getOrderDetail.mockResolvedValue({ refunds: [pending] });
  api.syncRefundStatus.mockResolvedValue({ refund: pending });
  render(<RefundRecovery tenantId={tenantId} record={record} reload={vi.fn()} />);
  fireEvent.click(screen.getByText('查原退款单'));
  await screen.findByText('退款结果待确认');
  expect(api.syncRefundStatus).toHaveBeenCalledWith(record.orderId, refund.id);
  expect(screen.queryByText('补办权益')).toBeNull();
  expect(api.post).not.toHaveBeenCalled();
});

it('已退待回收仅调用补办接口并绑定原键', async () => {
  api.getOrderDetail.mockResolvedValue({ refunds: [{ ...refund, status: 'SUCCEEDED' }] });
  render(<RefundRecovery tenantId={tenantId} record={record} reload={vi.fn()} />);
  fireEvent.click(screen.getByText('查原退款单'));
  fireEvent.click(await screen.findByText('补办权益'));
  await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
  expect(api.post.mock.calls[0]?.[0]).toBe('/api/v1/admin/subscriptions/refunds/' + record.id + '/recover-entitlements');
  expect(JSON.parse(api.post.mock.calls[0]?.[1].body)).toEqual({
    tenantId, orderId: record.orderId, recordId: record.id, refundId: refund.id, idempotencyKey: 'original',
  });
});
