import { formatMicrosCurrency, PAYMENT_CHANNEL_LABELS, PAYMENT_TX_STATUS_META, REFUND_ORDER_STATUS_META, type OrderDetailDto } from '@lingshu/shared/orders';
import type { RefundOrderId } from '@lingshu/shared';
import { Button, LightTable, StatusBadge, Text } from '@lingshu/ui';
import { RefreshCw } from 'lucide-react';
import type { RefundModalTarget } from './AdminOrderActionModals';
import { shouldUseSubscriptionRefundWizard } from './AdminSubscriptionRefundModal';
import { formatDateTime } from './AdminOrderSummary';

interface FlowProps {
  detail: OrderDetailDto;
  canManageOrders: boolean;
  syncingRefundId: RefundOrderId | null;
  handleSyncRefund: (id: RefundOrderId) => Promise<void>;
  getRemainingTxRefundMicros: (id: string, amount: number) => number;
  setRefundTarget: (target: RefundModalTarget) => void;
  setSubRefundOpen: (open: boolean) => void;
}

export function AdminOrderFlows({
  detail, canManageOrders, syncingRefundId, handleSyncRefund,
  getRemainingTxRefundMicros, setRefundTarget, setSubRefundOpen,
}: FlowProps) {
  const { order } = detail;
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Text size="body" weight="semibold">支付流水（{detail.transactions.length}）</Text>
        {detail.transactions.length === 0 ? (
          <Text size="label" tone="muted">暂无支付流水</Text>
        ) : (
          <LightTable stickyActions label="支付尝试流水">
            <thead>
              <tr>
                <th>渠道 / 外部单号</th>
                <th>金额</th>
                <th>状态</th>
                <th>操作 / 时间</th>
              </tr>
            </thead>
            <tbody>
              {detail.transactions.map((tx) => (
                <tr key={tx.id}>
                  <td>
                    <div className="flex max-w-60 flex-col gap-1 [overflow-wrap:anywhere]">
                      <div className="flex items-center gap-1.5">
                        <Text size="label" weight="medium">{PAYMENT_CHANNEL_LABELS[tx.channelCode]}</Text>
                        {tx.id === order.paidTxId ? <Text size="label" tone="muted">主交易</Text> : null}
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

      {detail.refunds.length > 0 && <div className="space-y-2">
        <Text size="body" weight="semibold">
          退款记录（{detail.refunds.length}）
        </Text>
          <LightTable stickyActions label="退款记录">
            <thead>
              <tr>
                <th>退款单号 / 类型</th>
                <th>金额</th>
                <th>状态</th>
                <th>操作 / 时间</th>
              </tr>
            </thead>
            <tbody>
              {detail.refunds.map((rfd) => (
                <tr key={rfd.id}>
                  <td>
                    <div className="flex max-w-60 flex-col gap-1 [overflow-wrap:anywhere]">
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
      </div>}
    </div>
  );
}
