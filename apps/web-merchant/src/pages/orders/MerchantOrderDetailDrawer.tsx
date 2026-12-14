import { useCallback, useEffect, useState } from 'react';
import {
  formatMicrosCurrency,
  getFulfillmentStatusMeta,
  ORDER_PAYMENT_STATUS_META,
  PAYMENT_CHANNEL_LABELS,
  PAYMENT_TX_STATUS_META,
  REFUND_ORDER_STATUS_META,
  type OrderDetailDto,
} from '@lingshu/shared/orders';
import type { OrderId } from '@lingshu/shared';
import {
  Accordion,
  AlertDialog,
  Button,
  InlineCallout,
  Modal,
  OrderBillHeader,
  OrderInlineNote,
  OrderKvRow,
  OrderStatusDot,
  Skeleton,
  Text,
  Textarea,
  toast,
} from '@lingshu/ui';
import { Copy, RefreshCw } from 'lucide-react';
import { handleMerchantApiError } from '../../api-client';
import { merchantOrderApi } from '../../api/order-api';

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleString('zh-CN', { hour12: false });
}

export interface MerchantOrderDetailDrawerProps {
  readonly orderId: OrderId | null;
  readonly open: boolean;
  readonly canManageBilling: boolean;
  readonly isRiskFrozen: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onOpenCashier: (orderId: OrderId) => void;
  readonly onOrderMutated: () => void;
}

/** 商家端订单详情居中 Modal：对齐 orders.html detail（非侧滑抽屉） */
export function MerchantOrderDetailDrawer({
  orderId,
  open,
  canManageBilling,
  isRiskFrozen,
  onOpenChange,
  onOpenCashier,
  onOrderMutated,
}: MerchantOrderDetailDrawerProps) {
  const [detail, setDetail] = useState<OrderDetailDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [closeDialogOpen, setCloseDialogOpen] = useState(false);
  const [closeReason, setCloseReason] = useState('');
  const [closing, setClosing] = useState(false);

  const loadDetail = useCallback(async (id: OrderId) => {
    setLoading(true);
    setError(null);
    try {
      setDetail(await merchantOrderApi.getOrderDetail(id));
    } catch (err) {
      handleMerchantApiError(err, { onFallback: (msg) => setError(msg) });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open && orderId) void loadDetail(orderId);
    else if (!open) {
      setDetail(null);
      setError(null);
      setCloseReason('');
    }
  }, [open, orderId, loadDetail]);

  async function handleSyncStatus() {
    if (!orderId || syncing) return;
    setSyncing(true);
    try {
      const res = await merchantOrderApi.syncOrderStatus(orderId);
      await loadDetail(orderId);
      onOrderMutated();
      toast[res.throttled ? 'info' : 'success'](res.throttled ? '刷新过于频繁，请稍候再试' : '订单状态已刷新');
    } catch (err) {
      handleMerchantApiError(err);
    } finally {
      setSyncing(false);
    }
  }

  async function handleConfirmClose() {
    if (!orderId || closing) return;
    setClosing(true);
    try {
      const res = await merchantOrderApi.closeOrder(orderId, closeReason.trim() || undefined);
      setCloseDialogOpen(false);
      setCloseReason('');
      await loadDetail(orderId);
      onOrderMutated();
      if (res.kind === 'already_paid') toast.success(res.message);
      else if (res.kind === 'already_closed') toast.info(res.message);
      else toast.success('订单已取消');
    } catch (err) {
      handleMerchantApiError(err);
    } finally {
      setClosing(false);
    }
  }

  const order = detail?.order;
  const isUnpaid = order?.paymentStatus === 'UNPAID';
  const isExpired = order ? Date.now() >= new Date(order.expiresAt).getTime() : false;
  const canPay = Boolean(order && isUnpaid && !isExpired && canManageBilling && !isRiskFrozen);
  const canClose = Boolean(order && isUnpaid && canManageBilling && !isRiskFrozen);
  const paid = order ? !['CLOSED', 'UNPAID'].includes(order.paymentStatus) : false;
  const payMeta = order ? ORDER_PAYMENT_STATUS_META[order.paymentStatus] : null;
  const fulMeta = order
    ? getFulfillmentStatusMeta(order.paymentStatus, order.fulfillmentStatus)
    : null;
  const fulfillmentNote =
    order?.paymentStatus === 'PAID' && order.fulfillmentStatus === 'FAILED'
      ? '款项已收到，权益发放失败，请联系支持。无需重复付款。'
      : order?.paymentStatus === 'PAID' && order.fulfillmentStatus === 'PENDING'
        ? '款项已收到，正在发放权益，请稍后刷新。无需重复付款。'
        : null;

  return (
    <>
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        size="md"
        title="订单详情"
        footer={
          order ? (
            <>
              <Button size="sm" variant="secondary" loading={syncing} onClick={() => void handleSyncStatus()}>
                <RefreshCw className="size-3.5" aria-hidden="true" />
                刷新状态
              </Button>
              {canClose ? (
                <Button size="sm" variant="danger-outline" onClick={() => setCloseDialogOpen(true)}>
                  取消订单
                </Button>
              ) : null}
              {canPay ? (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => {
                    onOpenChange(false);
                    onOpenCashier(order.id);
                  }}
                >
                  去支付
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
            <Skeleton className="h-32 w-full" />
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
        ) : order && payMeta && fulMeta ? (
          <div className="flex flex-col gap-1">
            {isRiskFrozen ? (
              <InlineCallout tone="error">
                当前企业账号已冻结，暂不可发起支付或取消订单，请联系平台客服处理。
              </InlineCallout>
            ) : null}

            <OrderBillHeader
              title={`${order.subject}${order.bizType ? ` · ${order.bizType}` : ''}`}
              payment={<OrderStatusDot label={payMeta.label} tone={payMeta.tone} />}
              fulfillment={<OrderStatusDot label={fulMeta.label} tone={fulMeta.tone} />}
            />

            {fulfillmentNote ? <OrderInlineNote>{fulfillmentNote}</OrderInlineNote> : null}

            <OrderKvRow
              label="订单号"
              value={
                <span className="inline-flex items-center gap-2">
                  <Text as="span" size="body" mono>{order.id}</Text>
                  <Button
                    size="sm"
                    variant="link"
                    aria-label="复制订单号"
                    onClick={() => {
                      void navigator.clipboard?.writeText(order.id);
                      toast.success('订单号已复制');
                    }}
                  >
                    <Copy className="size-3.5" aria-hidden="true" />
                    复制
                  </Button>
                </span>
              }
            />
            <OrderKvRow label="创建时间" value={formatDateTime(order.createdAt)} />
            <OrderKvRow
              label={paid ? '支付时间' : '支付截止'}
              value={formatDateTime(paid ? order.paidAt : order.expiresAt)}
            />
            {order.closeReason ? <OrderKvRow label="关闭原因" value={order.closeReason} /> : null}

            <Accordion
              type="multiple"
              defaultValue={['items']}
              items={[
                {
                  value: 'items',
                  title: '商品明细',
                  content: (
                    <>
                      <OrderKvRow label="业务类型" value={`${order.bizDomain} / ${order.bizType}`} />
                      <OrderKvRow label="原价" value={formatMicrosCurrency(order.originalAmountMicros)} />
                      <OrderKvRow
                        label="优惠抵扣"
                        value={
                          order.discountAmountMicros > 0
                            ? `−${formatMicrosCurrency(order.discountAmountMicros)}`
                            : formatMicrosCurrency(0)
                        }
                      />
                      <OrderKvRow label="应付金额" value={formatMicrosCurrency(order.payableAmountMicros)} />
                    </>
                  ),
                },
                {
                  value: 'transactions',
                  title: `支付尝试 · ${detail?.transactions.length ?? 0}`,
                  content:
                    !detail || detail.transactions.length === 0 ? (
                      <Text size="label" tone="muted">暂无支付记录</Text>
                    ) : (
                      detail.transactions.map((tx) => (
                        <div key={tx.id} className="py-2">
                          <OrderKvRow
                            label={`${PAYMENT_CHANNEL_LABELS[tx.channelCode]} · ${PAYMENT_TX_STATUS_META[tx.status].label}`}
                            value={formatMicrosCurrency(tx.amountMicros)}
                          />
                          <OrderKvRow label="渠道单号" value={tx.outTradeNo} />
                          <OrderKvRow
                            label="付款时间"
                            value={formatDateTime(tx.paidAt ?? tx.closedAt ?? tx.createdAt)}
                          />
                        </div>
                      ))
                    ),
                },
                {
                  value: 'refunds',
                  title: `退款记录 · ${detail?.refunds.length ?? 0}`,
                  content:
                    !detail || detail.refunds.length === 0 ? (
                      <Text size="label" tone="muted">暂无退款记录</Text>
                    ) : (
                      detail.refunds.map((rfd) => (
                        <div key={rfd.id} className="py-2">
                          <OrderKvRow
                            label={`已退款 · ${REFUND_ORDER_STATUS_META[rfd.status].label}`}
                            value={formatMicrosCurrency(rfd.amountMicros)}
                          />
                          <OrderKvRow label="退款单号" value={rfd.outRefundNo} />
                          <OrderKvRow label="退款原因" value={rfd.reason || '—'} />
                        </div>
                      ))
                    ),
                },
              ]}
            />
          </div>
        ) : null}
      </Modal>

      <AlertDialog
        open={closeDialogOpen}
        onOpenChange={setCloseDialogOpen}
        tone="danger"
        title="确认取消该订单？"
        description="取消后订单将关闭，无法继续支付。如已付款，系统会自动核验并保留付款记录。"
        confirmLabel="确认取消"
        loading={closing}
        onConfirm={() => void handleConfirmClose()}
      >
        <div className="mt-3">
          <Textarea
            aria-label="取消原因"
            placeholder="取消原因（选填）"
            maxLength={200}
            rows={3}
            value={closeReason}
            onChange={(e) => setCloseReason(e.target.value)}
          />
        </div>
      </AlertDialog>
    </>
  );
}
