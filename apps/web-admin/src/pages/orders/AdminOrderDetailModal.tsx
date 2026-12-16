import {useCallback, useEffect, useRef, useState} from 'react';
import type { OrderDetailDto } from '@lingshu/shared/orders';
import type { OrderId, RefundOrderId } from '@lingshu/shared';
import { Button, Modal, InlineCallout, ScrollArea, Skeleton, Tabs, toast } from '@lingshu/ui';
import { Pencil } from 'lucide-react';
import { AdminOrderFlows } from './AdminOrderFlows';
import { AdminOrderSnapshot, AdminOrderSummary } from './AdminOrderSummary';
import {handleAdminApiError} from '../../api-client';
import {adminOrderApi} from '../../api/order-api';
import {useAdminSession} from '../../session/admin-session';
import {AdminAdjustOrderPriceModal} from './AdminAdjustOrderPriceModal';
import {CreateRefundModal, ResolveConflictModal, RetryFulfillmentModal, type RefundModalTarget, } from './AdminOrderActionModals';
import {AdminSubscriptionRefundModal} from './AdminSubscriptionRefundModal';

export interface AdminOrderDetailModalProps {
  readonly orderId: OrderId | null;
  readonly open: boolean;
  readonly canManageOrders: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onOrderMutated: () => void;
}

/** 管理端订单排障与退款运维弹窗 */
export function AdminOrderDetailModal({
  orderId,
  open,
  canManageOrders,
  onOpenChange,
  onOrderMutated,
}: AdminOrderDetailModalProps) {
  const [tab, setTab] = useState('flows');
  const [detail, setDetail] = useState<OrderDetailDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncingRefundId, setSyncingRefundId] = useState<RefundOrderId | null>(null);

  const { permissions } = useAdminSession();
  const canAdjustPrice = permissions.includes('admin.billing.adjust');
  const [retryOpen, setRetryOpen] = useState(false);
  const [resolveOpen, setResolveOpen] = useState(false);
  const [refundTarget, setRefundTarget] = useState<RefundModalTarget | null>(null);
  const [subRefundOpen, setSubRefundOpen] = useState(false);
  const [adjustPriceOpen, setAdjustPriceOpen] = useState(false);
  const requestSeqRef = useRef(0);

  const loadDetail = useCallback(async (id: OrderId) => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const next = await adminOrderApi.getOrderDetail(id);
      if (seq !== requestSeqRef.current) return;
      setDetail(next);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      handleAdminApiError(err, { onFallback: (msg) => setError(msg) });
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open && orderId) {
      setTab('flows');
      void loadDetail(orderId);
    } else if (!open) {
      requestSeqRef.current += 1;
      setDetail(null);
      setError(null);
      setRefundTarget(null);
    }
    return () => {
      requestSeqRef.current += 1;
    };
  }, [open, orderId, loadDetail]);

  async function handleSyncRefund(refundId: RefundOrderId) {
    if (!orderId || syncingRefundId) return;
    setSyncingRefundId(refundId);
    try {
      await adminOrderApi.syncRefundStatus(orderId, refundId);
      toast.success('退款状态已同步');
      await loadDetail(orderId);
      onOrderMutated();
    } catch (err) {
      handleAdminApiError(err);
    } finally {
      setSyncingRefundId(null);
    }
  }

  function handleMutated() {
    if (orderId) void loadDetail(orderId);
    onOrderMutated();
  }

  const order = detail?.order;

  /** 计算单笔支付流水扣除已成功/处理中退款后的剩余可退微元（常规与双付统一按流水精准核算） */
  function getRemainingTxRefundMicros(txId: string, txAmountMicros: number): number {
    const used = (detail?.refunds ?? [])
      .filter(
        (rfd) =>
          rfd.paymentTransactionId === txId &&
          (rfd.status === 'SUCCEEDED' || rfd.status === 'PENDING'),
      )
      .reduce((sum, rfd) => sum + rfd.amountMicros, 0);
    return Math.max(0, txAmountMicros - used);
  }

  const pendingDuplicateTxs = (detail?.transactions ?? []).filter(
    (tx) => tx.status === 'DUPLICATE_PAID' && getRemainingTxRefundMicros(tx.id, tx.amountMicros) > 0,
  );

  // 严格对齐 994 order.rules.ts 与 PRD BR-04 前置条件（退款动作已下沉至各支付流水行内，确保渠道与流水一一对应）
  const canRetryFulfillment = Boolean(
    canManageOrders && order && order.paymentStatus === 'PAID' && order.fulfillmentStatus === 'FAILED',
  );
  const canResolveConflict = Boolean(
    canManageOrders && order && order.fulfillmentStatus === 'CONFLICT',
  );

  return (
    <>
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        size="lg"
        viewport="stable"
        scroll="pane"
        title="订单详情"
        footer={
          order && (canRetryFulfillment || canResolveConflict) ? (
            <>
              {canRetryFulfillment ? (
                <Button size="sm" variant="primary" onClick={() => setRetryOpen(true)}>
                  重试履约
                </Button>
              ) : null}
              {canResolveConflict ? (
                <Button size="sm" variant="secondary" onClick={() => setResolveOpen(true)}>
                  标记人工已处置
                </Button>
              ) : null}
            </>
          ) : undefined
        }
      >
        {loading && !detail ? (
          <div className="space-y-4">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : error ? (
          <InlineCallout tone="error">
            <div className="flex items-center justify-between gap-3">
              <span>订单详情加载失败：{error}</span>
              {orderId ? (
                <Button size="sm" variant="secondary" onClick={() => void loadDetail(orderId)}>
                  重新加载
                </Button>
              ) : null}
            </div>
          </InlineCallout>
        ) : order && detail ? (
          <div className="flex min-h-0 flex-1 flex-col gap-4">
            <div className="shrink-0 space-y-4">
            {pendingDuplicateTxs.length > 0 ? (
              <InlineCallout tone="error">
                检测到 {pendingDuplicateTxs.length} 笔待退还的重复支付流水，请在「支付与退款」中核对。
              </InlineCallout>
            ) : null}
            {order.fulfillmentError ? (
              <InlineCallout tone="error">履约异常：{order.fulfillmentError}</InlineCallout>
            ) : null}
            {order.resolutionNote ? (
              <InlineCallout tone="info">人工处置说明：{order.resolutionNote}</InlineCallout>
            ) : null}

            <AdminOrderSummary order={order} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Tabs ariaLabel="订单详情视图" value={tab} onChange={setTab} items={[
                { value: 'flows', label: '支付与退款' },
                { value: 'snapshot', label: '商品与业务快照' },
              ]} />
                {canAdjustPrice && order.paymentStatus === 'UNPAID' ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    onClick={() => setAdjustPriceOpen(true)}
                  >
                    <Pencil className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    调整应付金额
                  </Button>
                ) : null}
            </div>
            </div>
            <ScrollArea ariaLabel="订单详情当前页签" className="min-h-0 flex-1">
              {tab === 'snapshot' ? <AdminOrderSnapshot order={order} /> : (
                <AdminOrderFlows
                  detail={detail}
                  canManageOrders={canManageOrders}
                  syncingRefundId={syncingRefundId}
                  handleSyncRefund={handleSyncRefund}
                  getRemainingTxRefundMicros={getRemainingTxRefundMicros}
                  setRefundTarget={setRefundTarget}
                  setSubRefundOpen={setSubRefundOpen}
                />
              )}
            </ScrollArea>
          </div>
        ) : null}
      </Modal>

      {order ? (
        <>
          <RetryFulfillmentModal
            open={retryOpen}
            order={order}
            onOpenChange={setRetryOpen}
            onSucceeded={handleMutated}
          />
          <ResolveConflictModal
            open={resolveOpen}
            order={order}
            onOpenChange={setResolveOpen}
            onSucceeded={handleMutated}
          />
          <CreateRefundModal
            open={Boolean(refundTarget)}
            order={order}
            target={refundTarget}
            onOpenChange={(next) => {
              if (!next) setRefundTarget(null);
            }}
            onSucceeded={handleMutated}
          />
          <AdminSubscriptionRefundModal
            open={subRefundOpen}
            order={order}
            onOpenChange={setSubRefundOpen}
            onSucceeded={handleMutated}
          />
          <AdminAdjustOrderPriceModal
            open={adjustPriceOpen}
            order={order}
            onOpenChange={setAdjustPriceOpen}
            onSucceeded={handleMutated}
          />
        </>
      ) : null}
    </>
  );
}
