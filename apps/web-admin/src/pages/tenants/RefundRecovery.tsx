import { useState } from 'react';
import { OrderIdSchema, RecoverEntitlementsSchema, type RefundOrderDto } from '@lingshu/shared';
import type { SubscriptionRefundRecordDto } from '@lingshu/shared/subscription-views';
import { Button, Text, toast } from '@lingshu/ui';
import { adminFetch, handleAdminApiError } from '../../api-client';
import { adminOrderApi } from '../../api/order-api';

interface Props {
  tenantId: string;
  record: SubscriptionRefundRecordDto;
  reload: () => Promise<void>;
}

export function RefundRecovery({ tenantId, record, reload }: Props) {
  const [refund, setRefund] = useState<RefundOrderDto>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!record.refundOrderId || record.refundMode !== 'STANDARD_REVOKE' ||
    !['PENDING', 'FAILED'].includes(record.rollbackStatus)) return null;

  async function check() {
    const detail = await adminOrderApi.getOrderDetail(OrderIdSchema.parse(record.orderId));
    const row = detail.refunds.find(item => item.id === record.refundOrderId);
    if (!row || row.tenantId !== tenantId || row.isDuplicatePaymentRefund) {
      setError('未找到匹配的原退款单');
      return;
    }
    // 查询可能使资金终态收敛，并在同一事务中完成回收，刷新后再决定是否保留补办入口。
    if (row.status === 'PENDING') {
      setRefund((await adminOrderApi.syncRefundStatus(row.orderId, row.id)).refund);
    } else setRefund(row);
    await reload();
  }

  async function act() {
    setBusy(true);
    setError('');
    try {
      if (refund?.status !== 'SUCCEEDED') return await check();
      const body = RecoverEntitlementsSchema.parse({
        tenantId, recordId: record.id, orderId: record.orderId, refundId: refund.id,
        idempotencyKey: refund.idempotencyKey,
      });
      await adminFetch('/api/v1/admin/subscriptions/refunds/' + body.recordId + '/recover-entitlements',
        { method: 'POST', body: JSON.stringify(body) });
      toast.success('权益已补办');
      await reload();
    } catch (err) {
      handleAdminApiError(err);
      setError('未能确认结果，请重新查单');
      setRefund(undefined);
    } finally {
      setBusy(false);
    }
  }

  const paid = refund?.status === 'SUCCEEDED';
  return <div className="grid gap-1">
    <Text size="label" role="status" aria-live="polite">{error || (paid ? '钱已退回，套餐权益待处理。' :
      refund?.status === 'FAILED' ? '退款失败，无需回收' : refund ? '退款结果待确认' :
        record.rollbackStatus === 'FAILED' ? '退款状态待核对，请先查询原退款单。' : '退款状态待确认，请先查询原退款单。')}</Text>
    {refund?.status !== 'FAILED' && <Button type="button" size="sm" variant="secondary" loading={busy} disabled={busy}
      onClick={act}>{paid ? '补办权益' : '查原退款单'}</Button>}
  </div>;
}
