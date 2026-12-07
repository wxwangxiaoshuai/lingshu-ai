import { useCallback, useEffect, useState } from 'react';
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
  Card,
  DataTable,
  DateRange,
  EmptyState,
  InlineCallout,
  Pagination,
  SelectInput,
  StatusBadge,
  Surface,
  Text,
  type DataTableColumn,
  type DateRangeValue,
} from '@lingshu/ui';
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

/** 商家端「订单与账单」中心（/settings/orders） */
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

  const columns: readonly DataTableColumn<OrderSummaryDto>[] = [
    {
      key: 'subject',
      header: '订单信息',
      sticky: 'left',
      cell: (row) => (
        <div className="flex max-w-[196px] flex-col gap-0.5">
          <Text size="body" weight="medium" truncate title={row.subject}>
            {row.subject}
          </Text>
          <Text size="label" tone="subtle" mono truncate title={row.id}>
            {row.id}
          </Text>
        </div>
      ),
    },
    {
      key: 'bizType',
      header: '业务类型',
      cell: (row) => (
        <div className="flex max-w-[124px] flex-col gap-0.5">
          <Text size="label" tone="muted" truncate title={row.bizDomain}>
            {row.bizDomain}
          </Text>
          <Text size="label" tone="subtle" truncate title={row.bizType}>
            {row.bizType}
          </Text>
        </div>
      ),
    },
    {
      key: 'payableAmountMicros',
      header: '应付金额',
      numeric: true,
      align: 'right',
      cell: (row) => (
        <div className="flex flex-col items-end whitespace-nowrap">
          <Text size="body" weight="medium" mono>
            {formatMicrosCurrency(row.payableAmountMicros)}
          </Text>
          {row.refundedAmountMicros > 0 ? (
            <Text size="label" tone="muted" mono>
              已退 {formatMicrosCurrency(row.refundedAmountMicros)}
            </Text>
          ) : null}
        </div>
      ),
    },
    {
      key: 'paymentStatus',
      header: '支付状态',
      cell: (row) => (
        <StatusBadge tone={ORDER_PAYMENT_STATUS_META[row.paymentStatus].tone}>
          {ORDER_PAYMENT_STATUS_META[row.paymentStatus].label}
        </StatusBadge>
      ),
    },
    {
      key: 'fulfillmentStatus',
      header: '履约状态',
      cell: (row) => {
        const meta = getFulfillmentStatusMeta(row.paymentStatus, row.fulfillmentStatus);
        return <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>;
      },
    },
    {
      key: 'createdAt',
      header: '创建时间',
      cell: (row) => {
        const { date, time } = formatDateParts(row.createdAt);
        return (
          <div className="flex flex-col whitespace-nowrap">
            <Text size="label" tone="muted" mono>{date}</Text>
            {time ? <Text size="label" tone="subtle" mono>{time}</Text> : null}
          </div>
        );
      },
    },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      sticky: 'right',
      cell: (row) => {
        const isExpired = Date.now() >= new Date(row.expiresAt).getTime();
        const showPay = row.paymentStatus === 'UNPAID' && !isExpired && canManageBilling && !isRiskFrozen;
        return (
          <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
            {showPay ? (
              <Button size="sm" variant="primary" onClick={() => setCashierOrderId(row.id)}>
                去支付
              </Button>
            ) : null}
            <Button size="sm" variant="text" onClick={() => setDetailOrderId(row.id)}>
              查看详情
            </Button>
          </div>
        );
      },
    },
  ];

  return (
    <div className="flex flex-col gap-5">
      {isRiskFrozen ? (
        <InlineCallout tone="error">
          当前企业账号已冻结，暂不可发起支付或取消订单，请联系平台客服处理。
        </InlineCallout>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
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
          <Button size="sm" variant="text" onClick={resetFilters}>
            重置筛选
          </Button>
        ) : null}
      </div>

      {!loading && !error && items.length === 0 ? (
        hasActiveFilter ? (
          <EmptyState
            title="未找到匹配的订单"
            description="可尝试调整支付状态、履约状态或日期范围后重试。"
            action={
              <Button size="sm" variant="secondary" onClick={resetFilters}>
                清空筛选
              </Button>
            }
          />
        ) : (
          <EmptyState
            title="暂无订单记录"
            description="完成套餐开通或服务购买后，订单与账单将在此处展示。"
          />
        )
      ) : (
        <Card className="overflow-hidden p-0">
          <Surface border="bottom-hairline" className="flex items-center justify-between px-5 py-4">
            <Text as="h2" size="body" weight="semibold" tone="default">
              企业消费订单与账单
            </Text>
            <Text size="label" tone="muted">
              共 {total} 笔订单
            </Text>
          </Surface>
          <DataTable
            label="企业订单列表"
            columns={columns}
            rows={items}
            getRowKey={(row) => row.id}
            loading={loading}
            error={error ?? undefined}
            onRetry={() => void loadOrders()}
          />
        </Card>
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
