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
  Drawer,
  InlineCallout,
  LightTable,
  Skeleton,
  StatusBadge,
  Surface,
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

/** 商家端订单详情抽屉（520px）：状态头 + 价格三元组 + Accordion 折叠商品/1:N 支付/退款流水 + 底部操作栏 */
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
      const res = await merchantOrderApi.getOrderDetail(id);
      setDetail(res);
    } catch (err) {
      handleMerchantApiError(err, { onFallback: (msg) => setError(msg) });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open && orderId) {
      void loadDetail(orderId);
    } else if (!open) {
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
      if (res.throttled) {
        toast.info('刷新过于频繁，请稍候再试');
      } else {
        toast.success('订单状态已刷新');
      }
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
      if (res.kind === 'already_paid') {
        toast.success(res.message);
      } else if (res.kind === 'already_closed') {
        toast.info(res.message);
      } else {
        toast.success('订单已取消');
      }
    } catch (err) {
      handleMerchantApiError(err);
    } finally {
      setClosing(false);
    }
  }

  function handleCopyOrderId(id: string) {
    void navigator.clipboard?.writeText(id);
    toast.success('订单号已复制');
  }

  const order = detail?.order;
  const isUnpaid = order?.paymentStatus === 'UNPAID';
  const isExpired = order ? Date.now() >= new Date(order.expiresAt).getTime() : false;
  const canPay = Boolean(order && isUnpaid && !isExpired && canManageBilling && !isRiskFrozen);
  const canClose = Boolean(order && isUnpaid && canManageBilling && !isRiskFrozen);

  return (
    <>
      <Drawer
        open={open}
        onOpenChange={onOpenChange}
        title="订单详情"
        description={order ? order.subject : '查看订单价格明细、支付尝试流水与退款记录'}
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
        ) : order ? (
          <div className="flex flex-col gap-5">
            {isRiskFrozen ? (
              <InlineCallout tone="error">
                当前企业账号已冻结，暂不可发起支付或取消订单，请联系平台客服处理。
              </InlineCallout>
            ) : null}

            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone={ORDER_PAYMENT_STATUS_META[order.paymentStatus].tone}>
                  {ORDER_PAYMENT_STATUS_META[order.paymentStatus].label}
                </StatusBadge>
                <StatusBadge
                  tone={getFulfillmentStatusMeta(order.paymentStatus, order.fulfillmentStatus).tone}
                >
                  {getFulfillmentStatusMeta(order.paymentStatus, order.fulfillmentStatus).label}
                </StatusBadge>
                {isUnpaid && isExpired ? <StatusBadge tone="gray">已超时</StatusBadge> : null}
              </div>
              <div className="flex items-center gap-2">
                <Text size="label" tone="muted" mono>
                  订单号：{order.id}
                </Text>
                <Button
                  size="sm"
                  variant="text"
                  aria-label="复制订单号"
                  onClick={() => handleCopyOrderId(order.id)}
                >
                  <Copy className="size-3.5" aria-hidden="true" />
                </Button>
              </div>
              {order.closeReason ? (
                <Text size="label" tone="muted">
                  关闭原因：{order.closeReason}
                </Text>
              ) : null}
            </div>

            <Surface tone="subtle" radius="md" border="hairline" className="grid grid-cols-2 gap-3 p-4">
              <div>
                <Text size="label" tone="muted">订单原价</Text>
                <Text as="p" size="body" weight="medium" mono>
                  {formatMicrosCurrency(order.originalAmountMicros)}
                </Text>
              </div>
              <div>
                <Text size="label" tone="muted">优惠抵扣</Text>
                <Text as="p" size="body" weight="medium" mono>
                  -{formatMicrosCurrency(order.discountAmountMicros)}
                </Text>
              </div>
              <div>
                <Text size="label" tone="muted">应付金额</Text>
                <Text as="p" size="section" weight="semibold" mono>
                  {formatMicrosCurrency(order.payableAmountMicros)}
                </Text>
              </div>
              <div>
                <Text size="label" tone="muted">已退金额</Text>
                <Text as="p" size="body" weight="medium" mono>
                  {formatMicrosCurrency(order.refundedAmountMicros)}
                </Text>
              </div>
            </Surface>

            <div className="grid grid-cols-2 gap-2">
              <Text size="label" tone="muted">
                创建时间：<Text as="span" size="label" mono>{formatDateTime(order.createdAt)}</Text>
              </Text>
              <Text size="label" tone="muted">
                支付截止：<Text as="span" size="label" mono>{formatDateTime(order.expiresAt)}</Text>
              </Text>
              <Text size="label" tone="muted">
                支付时间：<Text as="span" size="label" mono>{formatDateTime(order.paidAt)}</Text>
              </Text>
              <Text size="label" tone="muted">
                业务类型：<Text as="span" size="label">{order.bizDomain} / {order.bizType}</Text>
              </Text>
            </div>

            <Accordion
              type="multiple"
              defaultValue={['items', 'transactions']}
              items={[
                {
                  value: 'items',
                  title: '商品明细快照',
                  meta: `${order.itemsSnapshot.length} 项`,
                  content:
                    order.itemsSnapshot.length === 0 ? (
                      <Text size="label" tone="muted">无商品明细快照</Text>
                    ) : (
                      <LightTable label="商品明细快照">
                        <thead>
                          <tr>
                            <th>商品名称</th>
                            <th>数量</th>
                            <th>小计</th>
                          </tr>
                        </thead>
                        <tbody>
                          {order.itemsSnapshot.map((item) => (
                            <tr key={item.skuCode}>
                              <td>{item.name}</td>
                              <td><Text size="label" mono>{item.quantity}</Text></td>
                              <td><Text size="label" mono>{formatMicrosCurrency(item.subtotalMicros)}</Text></td>
                            </tr>
                          ))}
                        </tbody>
                      </LightTable>
                    ),
                },
                {
                  value: 'transactions',
                  title: '支付尝试流水',
                  meta: `${detail.transactions.length} 条`,
                  content:
                    detail.transactions.length === 0 ? (
                      <Text size="label" tone="muted">暂无支付尝试记录</Text>
                    ) : (
                      <LightTable label="支付尝试流水">
                        <thead>
                          <tr>
                            <th>渠道 / 单号</th>
                            <th>金额</th>
                            <th>状态</th>
                            <th>时间</th>
                          </tr>
                        </thead>
                        <tbody>
                          {detail.transactions.map((tx) => (
                            <tr key={tx.id}>
                              <td>
                                <div className="flex flex-col">
                                  <Text size="label" weight="medium">{PAYMENT_CHANNEL_LABELS[tx.channelCode]}</Text>
                                  <Text size="label" tone="subtle" mono>{tx.outTradeNo}</Text>
                                </div>
                              </td>
                              <td><Text size="label" mono>{formatMicrosCurrency(tx.amountMicros)}</Text></td>
                              <td>
                                <StatusBadge tone={PAYMENT_TX_STATUS_META[tx.status].tone}>
                                  {PAYMENT_TX_STATUS_META[tx.status].label}
                                </StatusBadge>
                              </td>
                              <td>
                                <Text size="label" mono>
                                  {formatDateTime(tx.paidAt ?? tx.closedAt ?? tx.createdAt)}
                                </Text>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </LightTable>
                    ),
                },
                {
                  value: 'refunds',
                  title: '退款记录',
                  meta: `${detail.refunds.length} 条`,
                  content:
                    detail.refunds.length === 0 ? (
                      <Text size="label" tone="muted">暂无退款记录</Text>
                    ) : (
                      <LightTable label="退款记录">
                        <thead>
                          <tr>
                            <th>退款单号</th>
                            <th>金额</th>
                            <th>状态</th>
                            <th>原因</th>
                          </tr>
                        </thead>
                        <tbody>
                          {detail.refunds.map((rfd) => (
                            <tr key={rfd.id}>
                              <td><Text size="label" mono>{rfd.outRefundNo}</Text></td>
                              <td><Text size="label" mono>{formatMicrosCurrency(rfd.amountMicros)}</Text></td>
                              <td>
                                <StatusBadge tone={REFUND_ORDER_STATUS_META[rfd.status].tone}>
                                  {REFUND_ORDER_STATUS_META[rfd.status].label}
                                </StatusBadge>
                              </td>
                              <td><Text size="label">{rfd.reason}</Text></td>
                            </tr>
                          ))}
                        </tbody>
                      </LightTable>
                    ),
                },
              ]}
            />
          </div>
        ) : null}
      </Drawer>

      <AlertDialog
        open={closeDialogOpen}
        onOpenChange={setCloseDialogOpen}
        tone="danger"
        title="确认取消该订单？"
        description="取消后订单将关闭且不可继续支付；如您已完成付款，系统将自动核验并保留付款记录。"
        confirmLabel="确认取消订单"
        loading={closing}
        onConfirm={() => void handleConfirmClose()}
      >
        <div className="mt-3">
          <Textarea
            aria-label="取消原因（选填）"
            placeholder="选填取消原因（最多 200 字）"
            maxLength={200}
            rows={2}
            value={closeReason}
            onChange={(e) => setCloseReason(e.target.value)}
          />
        </div>
      </AlertDialog>
    </>
  );
}
