import { useCallback, useEffect, useRef, useState } from 'react';
import {
  formatMicrosCurrency,
  getFulfillmentStatusMeta,
  ORDER_PAYMENT_STATUS_META,
  PAYMENT_CHANNEL_LABELS,
  PAYMENT_TX_STATUS_META,
  REFUND_ORDER_STATUS_META,
  type OrderDetailDto,
} from '@lingshu/shared/orders';
import type { OrderId, RefundOrderId } from '@lingshu/shared';
import {
  Accordion,
  Button,
  Drawer,
  InlineCallout,
  KeyValueList,
  LightTable,
  Skeleton,
  StatusBadge,
  Surface,
  Text,
  toast,
  type KeyValueItem,
} from '@lingshu/ui';
import { Copy, Pencil, RefreshCw } from 'lucide-react';
import { handleAdminApiError } from '../../api-client';
import { adminOrderApi } from '../../api/order-api';
import { useAdminSession } from '../../session/admin-session';
import { AdminAdjustOrderPriceModal } from './AdminAdjustOrderPriceModal';
import {
  CreateRefundModal,
  ResolveConflictModal,
  RetryFulfillmentModal,
  type RefundModalTarget,
} from './AdminOrderActionModals';
import {
  AdminSubscriptionRefundModal,
  shouldUseSubscriptionRefundWizard,
} from './AdminSubscriptionRefundModal';

/** 递归展平嵌套业务快照为结构化键值列表，禁止回退裸 JSON.stringify */
function flattenSnapshotValue(
  value: unknown,
  labelPath: string,
  keyPath: string,
  depth = 0,
): KeyValueItem[] {
  if (value === null || value === undefined) {
    return [{ key: keyPath, label: labelPath, value: '—', mono: true }];
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return [{ key: keyPath, label: labelPath, value: String(value), mono: true }];
  }
  if (depth >= 5) {
    return [{ key: keyPath, label: labelPath, value: Array.isArray(value) ? `[${value.length} 项]` : '[嵌套对象]', mono: true }];
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return [{ key: keyPath, label: labelPath, value: '（空列表）', mono: true }];
    }
    return value.flatMap((item, idx) =>
      flattenSnapshotValue(item, `${labelPath}[${idx}]`, `${keyPath}[${idx}]`, depth + 1),
    );
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) {
    return [{ key: keyPath, label: labelPath, value: '（空对象）', mono: true }];
  }
  return entries.flatMap(([k, v]) =>
    flattenSnapshotValue(v, `${labelPath}.${k}`, `${keyPath}.${k}`, depth + 1),
  );
}

function flattenRecordEntries(
  record: Record<string, unknown> | null | undefined,
  group: string,
  keyPrefix: string,
): KeyValueItem[] {
  if (!record) return [];
  return Object.entries(record).flatMap(([k, v]) =>
    flattenSnapshotValue(v, `${group} · ${k}`, `${keyPrefix}.${k}`),
  );
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  return Number.isNaN(dt.getTime()) ? '—' : dt.toLocaleString('zh-CN', { hour12: false });
}

export interface AdminOrderDetailDrawerProps {
  readonly orderId: OrderId | null;
  readonly open: boolean;
  readonly canManageOrders: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onOrderMutated: () => void;
}

/** 管理端订单排障与退款运维抽屉（640px） */
export function AdminOrderDetailDrawer({
  orderId,
  open,
  canManageOrders,
  onOpenChange,
  onOrderMutated,
}: AdminOrderDetailDrawerProps) {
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
      <Drawer
        open={open}
        onOpenChange={onOpenChange}
        title="订单排障与运维处置"
        description={order ? `${order.subject} · 租户 ${order.tenantId}` : '查看订单交易流水、履约快照与退款记录'}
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
          <div className="flex flex-col gap-5">
            {pendingDuplicateTxs.length > 0 ? (
              <InlineCallout tone="error">
                检测到 {pendingDuplicateTxs.length} 笔待退还的重复支付流水（DUPLICATE_PAID），请在下表对应流水行点击「退还多付款」原路退还。
              </InlineCallout>
            ) : null}
            {order.fulfillmentError ? (
              <InlineCallout tone="error">履约异常：{order.fulfillmentError}</InlineCallout>
            ) : null}
            {order.resolutionNote ? (
              <InlineCallout tone="info">人工处置说明：{order.resolutionNote}</InlineCallout>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <StatusBadge tone={ORDER_PAYMENT_STATUS_META[order.paymentStatus].tone}>
                  {ORDER_PAYMENT_STATUS_META[order.paymentStatus].label}
                </StatusBadge>
                <StatusBadge
                  tone={getFulfillmentStatusMeta(order.paymentStatus, order.fulfillmentStatus).tone}
                >
                  {getFulfillmentStatusMeta(order.paymentStatus, order.fulfillmentStatus).label}
                </StatusBadge>
              </div>
              <div className="flex items-center gap-1">
                <Text size="label" tone="muted" mono>{order.id}</Text>
                <Button
                  size="sm"
                  variant="text"
                  aria-label="复制订单号"
                  onClick={() => {
                    void navigator.clipboard?.writeText(order.id);
                    toast.success('订单号已复制');
                  }}
                >
                  <Copy className="size-3.5" aria-hidden="true" />
                </Button>
              </div>
            </div>

            <Surface tone="subtle" radius="md" border="hairline" className="grid grid-cols-4 gap-3 p-4">
              <div>
                <Text size="label" tone="muted">原价</Text>
                <Text as="p" size="body" weight="medium" mono>
                  {formatMicrosCurrency(order.originalAmountMicros)}
                </Text>
              </div>
              <div>
                <Text size="label" tone="muted">优惠</Text>
                <Text as="p" size="body" weight="medium" mono>
                  -{formatMicrosCurrency(order.discountAmountMicros)}
                </Text>
              </div>
              <div>
                <Text size="label" tone="muted">应付</Text>
                <Text as="p" size="section" weight="semibold" mono>
                  {formatMicrosCurrency(order.payableAmountMicros)}
                </Text>
              </div>
              <div>
                <Text size="label" tone="muted">已退</Text>
                <Text as="p" size="body" weight="medium" mono>
                  {formatMicrosCurrency(order.refundedAmountMicros)}
                </Text>
              </div>
            </Surface>

            <Accordion
              type="multiple"
              defaultValue={['items']}
              items={[
                {
                  value: 'items',
                  title: '商品明细快照',
                  meta: `${order.itemsSnapshot.length} 项`,
                  content:
                    order.itemsSnapshot.length === 0 ? (
                      <Text size="label" tone="muted">无商品明细</Text>
                    ) : (
                      <LightTable label="商品明细快照">
                        <thead>
                          <tr>
                            <th>名称</th>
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
                  value: 'payload',
                  title: '业务参数与快照',
                  content: (() => {
                    const items: KeyValueItem[] = [
                      ...flattenRecordEntries(order.bizPayload, '下单参数', 'payload'),
                      ...flattenRecordEntries(order.bizSnapshot, '履约快照', 'snapshot'),
                    ];
                    return (
                      <KeyValueList
                        items={items}
                        columns={1}
                        emptyLabel="暂无业务参数与快照"
                      />
                    );
                  })(),
                },
              ]}
            />

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Text size="body" weight="semibold">
                  支付尝试流水（{detail.transactions.length}）
                </Text>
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
              {detail.transactions.length === 0 ? (
                <Text size="label" tone="muted">暂无支付流水</Text>
              ) : (
                <LightTable label="支付尝试流水">
                  <thead>
                    <tr>
                      <th>渠道 / 外部单号</th>
                      <th>金额</th>
                      <th>状态</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.transactions.map((tx) => (
                      <tr key={tx.id}>
                        <td>
                          <div className="flex flex-col gap-0.5">
                            <div className="flex items-center gap-1.5">
                              <Text size="label" weight="medium">{PAYMENT_CHANNEL_LABELS[tx.channelCode]}</Text>
                              {tx.id === order.paidTxId ? <StatusBadge tone="green">主成交</StatusBadge> : null}
                            </div>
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
                          {(() => {
                            if (tx.status === 'DUPLICATE_PAID') {
                              const remainingDupMicros = getRemainingTxRefundMicros(tx.id, tx.amountMicros);
                              if (remainingDupMicros <= 0) {
                                return <StatusBadge tone="gray">多付款已退/处理中</StatusBadge>;
                              }
                              if (!canManageOrders) {
                                return <StatusBadge tone="orange">待退还</StatusBadge>;
                              }
                              return (
                                <Button
                                  size="sm"
                                  variant="danger-outline"
                                  onClick={() =>
                                    setRefundTarget({
                                      mode: 'duplicate',
                                      tx,
                                      remainingMicros: remainingDupMicros,
                                    })
                                  }
                                >
                                  退还多付款
                                </Button>
                              );
                            }
                            if (tx.status === 'SUCCEEDED' && tx.id === order.paidTxId && tx.channelCode !== 'ZERO_AMOUNT') {
                              const remainingMainMicros = getRemainingTxRefundMicros(tx.id, tx.amountMicros);
                              if (remainingMainMicros <= 0) {
                                return <StatusBadge tone="gray">已退/退款中</StatusBadge>;
                              }
                              if (!canManageOrders) {
                                return (
                                  <Text size="label" tone="subtle" mono>
                                    {formatDateTime(tx.paidAt ?? tx.createdAt)}
                                  </Text>
                                );
                              }
                              return (
                                <Button
                                  size="sm"
                                  variant="danger-outline"
                                  onClick={() => {
                                    if (shouldUseSubscriptionRefundWizard(order, tx)) {
                                      setSubRefundOpen(true);
                                      return;
                                    }
                                    setRefundTarget({
                                      mode: 'regular',
                                      tx,
                                      remainingMicros: remainingMainMicros,
                                    });
                                  }}
                                >
                                  发起退款
                                </Button>
                              );
                            }
                            return (
                              <Text size="label" tone="subtle" mono>
                                {formatDateTime(tx.paidAt ?? tx.closedAt ?? tx.createdAt)}
                              </Text>
                            );
                          })()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </LightTable>
              )}
            </div>

            <div className="space-y-2">
              <Text size="body" weight="semibold">
                逆向退款记录（{detail.refunds.length}）
              </Text>
              {detail.refunds.length === 0 ? (
                <Text size="label" tone="muted">暂无退款记录</Text>
              ) : (
                <LightTable label="逆向退款记录">
                  <thead>
                    <tr>
                      <th>退款单号 / 类型</th>
                      <th>金额</th>
                      <th>状态</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.refunds.map((rfd) => (
                      <tr key={rfd.id}>
                        <td>
                          <div className="flex flex-col gap-0.5">
                            <Text size="label" mono>{rfd.outRefundNo}</Text>
                            <Text size="label" tone="subtle">
                              {rfd.isDuplicatePaymentRefund ? '双付专属退款' : '常规退款'} · {rfd.reason}
                            </Text>
                            {rfd.failReason ? (
                              <Text size="label" tone="danger">失败：{rfd.failReason}</Text>
                            ) : null}
                          </div>
                        </td>
                        <td><Text size="label" mono>{formatMicrosCurrency(rfd.amountMicros)}</Text></td>
                        <td>
                          <StatusBadge tone={REFUND_ORDER_STATUS_META[rfd.status].tone}>
                            {REFUND_ORDER_STATUS_META[rfd.status].label}
                          </StatusBadge>
                        </td>
                        <td>
                          {canManageOrders && rfd.status === 'PENDING' ? (
                            <Button
                              size="sm"
                              variant="secondary"
                              loading={syncingRefundId === rfd.id}
                              onClick={() => void handleSyncRefund(rfd.id)}
                            >
                              <RefreshCw className="size-3.5" aria-hidden="true" />
                              同步状态
                            </Button>
                          ) : (
                            <Text size="label" tone="subtle" mono>
                              {formatDateTime(rfd.refundedAt ?? rfd.createdAt)}
                            </Text>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </LightTable>
              )}
            </div>
          </div>
        ) : null}
      </Drawer>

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
