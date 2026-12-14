import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ORDER_FULFILLMENT_STATUSES,
  ORDER_PAYMENT_STATUSES,
  type OrderFulfillmentStatus,
  type OrderPaymentStatus,
} from '@lingshu/shared/enums';
import {
  formatMicrosCurrency,
  getFulfillmentStatusMeta,
  localDateToIsoBoundary,
  ORDER_FULFILLMENT_STATUS_META,
  ORDER_PAYMENT_STATUS_META,
  type OrderSummaryDto,
} from '@lingshu/shared/orders';
import type { OrderId } from '@lingshu/shared';
import { hasPermission } from '@lingshu/shared/permissions';
import {
  Button,
  DateRange,
  EmptyState,
  InlineCallout,
  OrderListTopline,
  OrderRecordList,
  Pagination,
  SelectInput,
  Skeleton,
  type DateRangeValue,
  type OrderRecordRowData,
} from '@lingshu/ui';
import { RefreshCw } from 'lucide-react';
import { handleMerchantApiError } from '../../api-client';
import { merchantOrderApi } from '../../api/order-api';
import { OrderCashierModal } from '../../components/cashier/OrderCashierModal';
import { useMerchantSession } from '../../session/merchant-session';
import { MerchantOrderDetailDrawer } from './MerchantOrderDetailDrawer';

const DEFAULT_PAGE_SIZE = 10;

const PAYMENT_FILTER_OPTIONS = [
  { value: 'all', label: '全部支付状态' },
  ...ORDER_PAYMENT_STATUSES.map((s) => ({ value: s, label: ORDER_PAYMENT_STATUS_META[s].label })),
];

const FULFILLMENT_FILTER_OPTIONS = [
  { value: 'all', label: '全部履约状态' },
  ...ORDER_FULFILLMENT_STATUSES.map((s) => ({ value: s, label: ORDER_FULFILLMENT_STATUS_META[s].label })),
];

function formatDateParts(iso: string): { date: string; time: string } {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return { date: '—', time: '' };
  const date = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  const time = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}:${String(dt.getSeconds()).padStart(2, '0')}`;
  return { date, time };
}

function toRecordRow(row: OrderSummaryDto): OrderRecordRowData {
  const { date, time } = formatDateParts(row.createdAt);
  const payMeta = ORDER_PAYMENT_STATUS_META[row.paymentStatus];
  const fulMeta = getFulfillmentStatusMeta(row.paymentStatus, row.fulfillmentStatus);
  const isEnergy = /加油|积分|能量|CREDIT/i.test(`${row.subject} ${row.bizType}`);
  return {
    id: row.id,
    subject: row.subject,
    bizLabel: row.bizType || undefined,
    energy: isEnergy,
    amountLabel: formatMicrosCurrency(row.payableAmountMicros),
    refundLabel: row.refundedAmountMicros > 0
      ? `已退 ${formatMicrosCurrency(row.refundedAmountMicros)}`
      : undefined,
    paymentLabel: payMeta.label,
    paymentTone: payMeta.tone,
    fulfillmentLabel: fulMeta.label,
    fulfillmentTone: fulMeta.tone,
    dateLabel: date,
    timeLabel: time || undefined,
  };
}

/** 商家端「订单与账单」：1:1 复刻 orders.html 记录栅格（非 DataTable 卡片壳） */
export function MerchantOrdersPage() {
  const { user, tenant } = useMerchantSession();
  const canManageBilling = user ? hasPermission(user.role, 'billing.manage') : false;
  const isRiskFrozen = tenant?.isFrozen === true;

  const [paymentFilter, setPaymentFilter] = useState<'all' | OrderPaymentStatus>('all');
  const [fulfillmentFilter, setFulfillmentFilter] = useState<'all' | OrderFulfillmentStatus>('all');
  const [dateRange, setDateRange] = useState<DateRangeValue>({ from: null, to: null });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);

  const [items, setItems] = useState<readonly OrderSummaryDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [detailOrderId, setDetailOrderId] = useState<OrderId | null>(null);
  const [cashierOrderId, setCashierOrderId] = useState<OrderId | null>(null);

  const hasActiveFilter =
    paymentFilter !== 'all' || fulfillmentFilter !== 'all' || Boolean(dateRange.from || dateRange.to);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const createdFrom = dateRange.from ? localDateToIsoBoundary(dateRange.from, 'start') ?? undefined : undefined;
      const createdTo = dateRange.to ? localDateToIsoBoundary(dateRange.to, 'end') ?? undefined : undefined;
      const res = await merchantOrderApi.listOrders({
        page,
        pageSize,
        paymentStatus: paymentFilter === 'all' ? undefined : paymentFilter,
        fulfillmentStatus: fulfillmentFilter === 'all' ? undefined : fulfillmentFilter,
        createdFrom,
        createdTo,
      });
      setItems(res.items);
      setTotal(res.pagination.total);
    } catch (err) {
      handleMerchantApiError(err, { onFallback: (msg) => setError(msg) });
    } finally {
      setLoading(false);
    }
  }, [dateRange.from, dateRange.to, fulfillmentFilter, page, pageSize, paymentFilter]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  function resetFilters() {
    setPaymentFilter('all');
    setFulfillmentFilter('all');
    setDateRange({ from: null, to: null });
    setPage(1);
  }

  const recordRows = useMemo(() => items.map(toRecordRow), [items]);
  const itemById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);

  return (
    <div className="flex flex-col gap-1">
      {isRiskFrozen ? (
        <InlineCallout tone="error">
          当前企业账号已冻结，暂不可发起支付或取消订单，请联系平台客服处理。
        </InlineCallout>
      ) : null}

      <OrderListTopline
        action={
          <Button size="sm" variant="link" loading={loading} onClick={() => void loadOrders()}>
            <RefreshCw className="size-3.5" aria-hidden="true" />
            刷新
          </Button>
        }
      />

      <div className="cashier-order-filters">
        <div className="w-40">
          <SelectInput
            aria-label="按支付状态筛选"
            value={paymentFilter}
            onValueChange={(v) => {
              setPaymentFilter(v as 'all' | OrderPaymentStatus);
              setPage(1);
            }}
            options={PAYMENT_FILTER_OPTIONS}
          />
        </div>
        <div className="w-40">
          <SelectInput
            aria-label="按履约状态筛选"
            value={fulfillmentFilter}
            onValueChange={(v) => {
              setFulfillmentFilter(v as 'all' | OrderFulfillmentStatus);
              setPage(1);
            }}
            options={FULFILLMENT_FILTER_OPTIONS}
          />
        </div>
        <div className="w-64">
          <DateRange
            ariaLabel="按创建日期范围筛选"
            size="md"
            value={dateRange}
            onChange={(next) => {
              setDateRange(next);
              setPage(1);
            }}
          />
        </div>
        {hasActiveFilter ? (
          <Button size="sm" variant="link" onClick={resetFilters}>
            重置
          </Button>
        ) : null}
      </div>

      {error ? (
        <EmptyState
          title="订单加载失败"
          description={error}
          action={
            <Button size="sm" variant="primary" onClick={() => void loadOrders()}>
              重新加载
            </Button>
          }
        />
      ) : loading && items.length === 0 ? (
        <div className="space-y-3 py-4">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : items.length === 0 ? (
        hasActiveFilter ? (
          <EmptyState
            title="没有匹配的订单"
            description="试试调整日期或状态。"
            action={
              <Button size="sm" variant="primary" onClick={resetFilters}>
                清除筛选
              </Button>
            }
          />
        ) : (
          <EmptyState
            title="暂无订单"
            description="订阅套餐或购买加油包后，订单会出现在这里。"
          />
        )
      ) : (
        <OrderRecordList
          rows={recordRows}
          loading={loading}
          renderActions={(row) => {
            const source = itemById.get(row.id as OrderId);
            const isExpired = source ? Date.now() >= new Date(source.expiresAt).getTime() : false;
            const showPay =
              source?.paymentStatus === 'UNPAID' && !isExpired && canManageBilling && !isRiskFrozen;
            return (
              <>
                <Button size="sm" variant="link" onClick={() => setDetailOrderId(row.id as OrderId)}>
                  查看详情
                </Button>
                {showPay ? (
                  <Button size="sm" variant="primary" onClick={() => setCashierOrderId(row.id as OrderId)}>
                    去支付
                  </Button>
                ) : null}
              </>
            );
          }}
        />
      )}

      {total > 0 ? (
        <Pagination
          aria-label="订单分页"
          page={page}
          pageSize={pageSize}
          total={total}
          onPageChange={setPage}
          onPageSizeChange={(next) => {
            setPageSize(next);
            setPage(1);
          }}
        />
      ) : null}

      <MerchantOrderDetailDrawer
        orderId={detailOrderId}
        open={Boolean(detailOrderId)}
        canManageBilling={canManageBilling}
        isRiskFrozen={isRiskFrozen}
        onOpenChange={(open) => {
          if (!open) setDetailOrderId(null);
        }}
        onOpenCashier={(id) => setCashierOrderId(id)}
        onOrderMutated={() => void loadOrders()}
      />

      <OrderCashierModal
        open={Boolean(cashierOrderId)}
        orderId={cashierOrderId}
        onOpenChange={(open) => {
          if (!open) setCashierOrderId(null);
        }}
        onPaidSuccess={() => void loadOrders()}
        onOrderClosed={() => void loadOrders()}
      />
    </div>
  );
}
