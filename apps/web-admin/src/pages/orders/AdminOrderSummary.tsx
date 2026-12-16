import { useState } from 'react';
import { snapshotBenefits, snapshotSummary } from './order-snapshot';
import { formatMicrosCurrency, getFulfillmentStatusMeta, ORDER_PAYMENT_STATUS_META, type OrderDetailDto } from '@lingshu/shared/orders';
import { Button, KeyValueList, LightTable, OrderBillHeader, OrderStatusDot, Text, toast, type KeyValueItem } from '@lingshu/ui';
import { Copy } from 'lucide-react';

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

export function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  return Number.isNaN(dt.getTime()) ? '—' : dt.toLocaleString('zh-CN', { hour12: false });
}

type Props = { order: OrderDetailDto['order'] };

function Identifier({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      <Text size="label" tone="muted">{label}</Text>
      <Text size="label" mono>{value}</Text>
      <Button size="sm" variant="text" aria-label={`复制${label}`} onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          toast.success(`${label}已复制`);
        } catch {
          toast.error('复制失败，请手动复制');
        }
      }}>
        <Copy className="size-3.5" aria-hidden="true" />
      </Button>
    </div>
  );
}

export function AdminOrderSummary({ order }: Props) {
  const pay = ORDER_PAYMENT_STATUS_META[order.paymentStatus];
  const fulfillment = getFulfillmentStatusMeta(order.paymentStatus, order.fulfillmentStatus);
  const closedPending = order.paymentStatus === 'CLOSED' && order.fulfillmentStatus === 'PENDING';
  return (
    <div className="space-y-2 [overflow-wrap:anywhere]">
      <OrderBillHeader title={order.subject} amount={formatMicrosCurrency(order.payableAmountMicros)}
        payment={<OrderStatusDot label={pay.label} tone={pay.tone} />}
        fulfillment={closedPending ? null : <OrderStatusDot label={fulfillment.label} tone={fulfillment.tone} />}
      />
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <Identifier label="订单号" value={order.id} />
        <Identifier label="租户 ID" value={order.tenantId} />
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1">
        <Text size="label" tone="muted">创建于 {formatDateTime(order.createdAt)}</Text>
        <Text size="label" tone="muted">原价 {formatMicrosCurrency(order.originalAmountMicros)}</Text>
        <Text size="label" tone="muted">优惠 {formatMicrosCurrency(order.discountAmountMicros)}</Text>
        <Text size="label" tone="muted">已退 {formatMicrosCurrency(order.refundedAmountMicros)}</Text>
      </div>
    </div>
  );
}

export function AdminOrderSnapshot({ order }: Props) {
  const [expanded, setExpanded] = useState(false);
  const benefitsByItem = snapshotBenefits(order);
  const items = expanded ? [
    { key: 'domain', label: '业务域', value: order.bizDomain },
    { key: 'type', label: '业务类型', value: order.bizType },
    ...flattenRecordEntries(order.bizPayload, '下单参数', 'payload'),
    ...flattenRecordEntries(order.bizSnapshot, '履约快照', 'snapshot'),
  ] : [];
  return (
    <div className="space-y-4 [overflow-wrap:anywhere]">
      {order.itemsSnapshot.length > 0 && (
        <LightTable label="商品明细快照">
          <thead>
            <tr>
              <th>名称</th>
              <th>数量</th>
              <th className="text-right">小计</th>
            </tr>
          </thead>
          <tbody>
            {order.itemsSnapshot.map((item) => (
              <tr key={item.skuCode}>
                <td>{item.name}</td>
                <td><Text size="label" mono>{item.quantity}</Text></td>
                <td className="text-right"><Text size="label" mono>{formatMicrosCurrency(item.subtotalMicros)}</Text></td>
              </tr>
            ))}
          </tbody>
        </LightTable>
      )}
      <KeyValueList items={snapshotSummary(order)} columns={3} />
      {benefitsByItem.map((benefits, index) => (
        <section key={index} className="space-y-2">
          <Text as="h3" size="body" weight="semibold">下单时的商品权益{benefitsByItem.length > 1 ? ` · ${index + 1}` : ''}</Text>
          <KeyValueList items={benefits} columns={3} />
        </section>
      ))}
      {!order.bizSnapshot && <Text as="p" size="label" tone="muted">此订单未保存履约快照</Text>}
      <Button size="sm" variant="text" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? '收起排障字段' : '查看排障字段'}
      </Button>
      {expanded && <KeyValueList items={items} columns={2} />}
    </div>
  );
}
