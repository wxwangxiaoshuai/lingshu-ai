import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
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
import {
  Button,
  Card,
  DataTable,
  DateRange,
  EmptyState,
  PageContainer,
  Pagination,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Surface,
  Text,
  TextInput,
  toast,
  type DataTableColumn,
  type DateRangeValue,
} from '@lingshu/ui';
import { Copy } from 'lucide-react';
import { handleAdminApiError } from '../../api-client';
import { adminOrderApi } from '../../api/order-api';
import { useAdminSession } from '../../session/admin-session';
import { AdminOrderDetailDrawer } from './AdminOrderDetailDrawer';

type QuickView = 'all' | 'failed' | 'conflict' | 'duplicate';

const DEFAULT_PAGE_SIZE = 10;

const QUICK_VIEW_OPTIONS: readonly { readonly value: QuickView; readonly label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'failed', label: '履约失败' },
  { value: 'conflict', label: '状态冲突' },
  { value: 'duplicate', label: '极端双付' },
];

const PAYMENT_OPTIONS = [
  { value: 'all', label: '全部支付状态' },
  ...ORDER_PAYMENT_STATUSES.map((s) => ({ value: s, label: ORDER_PAYMENT_STATUS_META[s].label })),
];

const FULFILLMENT_OPTIONS = [
  { value: 'all', label: '全部履约状态' },
  ...ORDER_FULFILLMENT_STATUSES.map((s) => ({ value: s, label: ORDER_FULFILLMENT_STATUS_META[s].label })),
];

function formatDateTime(iso: string): string {
  const dt = new Date(iso);
  return Number.isNaN(dt.getTime()) ? '—' : dt.toLocaleString('zh-CN', { hour12: false });
}

interface TextSearchFilters {
  readonly tenantId: string;
  readonly orderId: string;
  readonly outTradeNo: string;
  readonly bizDomain: string;
  readonly bizType: string;
}

const EMPTY_TEXT_FILTERS: TextSearchFilters = {
  tenantId: '',
  orderId: '',
  outTradeNo: '',
  bizDomain: '',
  bizType: '',
};

/** 平台管理端「订单与退款」跨租户运维工作台（/orders） */
export function AdminOrdersPage() {
  const { permissions } = useAdminSession();
  const canManageOrders =
    permissions.includes('admin.orders.manage') || permissions.includes('admin.tenants.manage');

  const [quickView, setQuickView] = useState<QuickView>('all');
  // 文本检索采用草稿/已提交分离，避免逐字输入不完整 ID 触发后端 400 校验报错（CR-01, CR-02）
  const [draftSearch, setDraftSearch] = useState<TextSearchFilters>(EMPTY_TEXT_FILTERS);
  const [appliedSearch, setAppliedSearch] = useState<TextSearchFilters>(EMPTY_TEXT_FILTERS);
  const [paymentFilter, setPaymentFilter] = useState<'all' | OrderPaymentStatus>('all');
  const [fulfillmentFilter, setFulfillmentFilter] = useState<'all' | OrderFulfillmentStatus>('all');
  const [dateRange, setDateRange] = useState<DateRangeValue>({ from: null, to: null });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);

  const [items, setItems] = useState<readonly OrderSummaryDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState<OrderId | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();

  // P1-02 / FR-12：消费租户详情退款记录跳转携带的 ?orderId= 参数，自动定位并打开详情抽屉
  useEffect(() => {
    const paramOrderId = searchParams.get('orderId')?.trim();
    if (!paramOrderId) return;
    setDraftSearch((prev) => ({ ...prev, orderId: paramOrderId }));
    setAppliedSearch((prev) => ({ ...prev, orderId: paramOrderId }));
    setSelectedOrderId(paramOrderId as OrderId);
    const next = new URLSearchParams(searchParams);
    next.delete('orderId');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const createdFrom = dateRange.from ? localDateToIsoBoundary(dateRange.from, 'start') ?? undefined : undefined;
      const createdTo = dateRange.to ? localDateToIsoBoundary(dateRange.to, 'end') ?? undefined : undefined;
      const effectiveFulfillment =
        quickView === 'failed'
          ? 'FAILED'
          : quickView === 'conflict'
            ? 'CONFLICT'
            : fulfillmentFilter === 'all'
              ? undefined
              : fulfillmentFilter;
      const res = await adminOrderApi.listOrders({
        page,
        pageSize,
        tenantId: appliedSearch.tenantId.trim() || undefined,
        orderId: appliedSearch.orderId.trim() || undefined,
        outTradeNo: appliedSearch.outTradeNo.trim() || undefined,
        bizDomain: appliedSearch.bizDomain.trim() || undefined,
        bizType: appliedSearch.bizType.trim() || undefined,
        paymentStatus: paymentFilter === 'all' ? undefined : paymentFilter,
        fulfillmentStatus: effectiveFulfillment,
        hasDuplicatePaid: quickView === 'duplicate' ? true : undefined,
        createdFrom,
        createdTo,
      });
      setItems(res.items);
      setTotal(res.pagination.total);
    } catch (err) {
      handleAdminApiError(err, { onFallback: (msg) => setError(msg) });
    } finally {
      setLoading(false);
    }
  }, [appliedSearch, dateRange.from, dateRange.to, fulfillmentFilter, page, pageSize, paymentFilter, quickView]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  function handleSearchSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setAppliedSearch(draftSearch);
    setPage(1);
  }

  function handleReset() {
    setQuickView('all');
    setDraftSearch(EMPTY_TEXT_FILTERS);
    setAppliedSearch(EMPTY_TEXT_FILTERS);
    setPaymentFilter('all');
    setFulfillmentFilter('all');
    setDateRange({ from: null, to: null });
    setPage(1);
  }

  const columns: readonly DataTableColumn<OrderSummaryDto>[] = [
    {
      key: 'id',
      header: '订单号 / 标题',
      sticky: 'left',
      cell: (row) => (
        <div className="flex max-w-[210px] flex-col gap-0.5">
          <Text size="body" weight="medium" truncate title={row.subject}>{row.subject}</Text>
          <Text size="label" tone="subtle" mono truncate title={row.id}>{row.id}</Text>
        </div>
      ),
    },
    {
      key: 'tenantId',
      header: '租户 ID',
      cell: (row) => (
        <div className="flex items-center gap-1">
          <Text size="label" mono>{row.tenantId}</Text>
          <Button
            size="sm"
            variant="text"
            aria-label={`复制租户 ID ${row.tenantId}`}
            onClick={() => {
              void navigator.clipboard?.writeText(row.tenantId);
              toast.success('租户 ID 已复制');
            }}
          >
            <Copy className="size-3" aria-hidden="true" />
          </Button>
        </div>
      ),
    },
    {
      key: 'biz',
      header: '业务域 / 类型',
      cell: (row) => <Text size="label" tone="muted">{row.bizDomain} / {row.bizType}</Text>,
    },
    {
      key: 'amount',
      header: '应付 / 已退',
      numeric: true,
      align: 'right',
      cell: (row) => (
        <div className="flex flex-col items-end">
          <Text size="body" weight="medium" mono>{formatMicrosCurrency(row.payableAmountMicros)}</Text>
          {row.refundedAmountMicros > 0 ? (
            <Text size="label" tone="muted" mono>已退 {formatMicrosCurrency(row.refundedAmountMicros)}</Text>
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
      key: 'anomaly',
      header: '异常类型',
      cell: (row) => {
        const labels: string[] = [];
        if (row.fulfillmentStatus === 'FAILED') labels.push('履约失败');
        if (row.fulfillmentStatus === 'CONFLICT') labels.push('状态冲突');
        if (row.hasDuplicatePaid) labels.push('极端双付');
        if (labels.length === 0) {
          return <Text size="label" tone="muted">—</Text>;
        }
        return (
          <div className="flex flex-wrap items-center gap-1.5">
            {labels.map((label) => (
              <StatusBadge key={label} tone="red">{label}</StatusBadge>
            ))}
          </div>
        );
      },
    },
    {
      key: 'createdAt',
      header: '创建时间',
      cell: (row) => <Text size="label" tone="muted" mono>{formatDateTime(row.createdAt)}</Text>,
    },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      sticky: 'right',
      cell: (row) => (
        <Button size="sm" variant="text" onClick={() => setSelectedOrderId(row.id)}>
          查看与处置
        </Button>
      ),
    },
  ];

  return (
    <PageContainer
      title="订单与退款"
      description="跨租户检索交易订单，处理履约异常、重复支付与原路退款。"
    >
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl
            aria-label="订单异常快捷视图"
            value={quickView}
            onValueChange={(next) => {
              setQuickView(next);
              setPage(1);
            }}
            options={QUICK_VIEW_OPTIONS}
          />
          <Button size="sm" variant="text" onClick={handleReset}>
            重置全部筛选
          </Button>
        </div>

        <form onSubmit={handleSearchSubmit} className="flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3 lg:grid-cols-6">
            <TextInput
              aria-label="按租户 ID 检索"
              name="tenantId"
              autoComplete="off"
              spellCheck={false}
              placeholder="输入租户编号…"
              value={draftSearch.tenantId}
              onChange={(e) => setDraftSearch((prev) => ({ ...prev, tenantId: e.target.value }))}
            />
            <TextInput
              aria-label="按订单号检索"
              name="orderId"
              autoComplete="off"
              spellCheck={false}
              placeholder="输入订单编号…"
              value={draftSearch.orderId}
              onChange={(e) => setDraftSearch((prev) => ({ ...prev, orderId: e.target.value }))}
            />
            <TextInput
              aria-label="按外部交易号检索"
              name="outTradeNo"
              autoComplete="off"
              spellCheck={false}
              placeholder="输入渠道交易单号…"
              value={draftSearch.outTradeNo}
              onChange={(e) => setDraftSearch((prev) => ({ ...prev, outTradeNo: e.target.value }))}
            />
            <SelectInput
              aria-label="按支付状态筛选"
              value={paymentFilter}
              onValueChange={(v) => {
                setPaymentFilter(v as 'all' | OrderPaymentStatus);
                setPage(1);
              }}
              options={PAYMENT_OPTIONS}
            />
            <SelectInput
              aria-label="按履约状态筛选"
              disabled={quickView === 'failed' || quickView === 'conflict'}
              value={
                quickView === 'failed'
                  ? 'FAILED'
                  : quickView === 'conflict'
                    ? 'CONFLICT'
                    : fulfillmentFilter
              }
              onValueChange={(v) => {
                setFulfillmentFilter(v as 'all' | OrderFulfillmentStatus);
                setPage(1);
              }}
              options={FULFILLMENT_OPTIONS}
            />
            <DateRange
              ariaLabel="按创建日期范围筛选"
              size="lg"
              value={dateRange}
              onChange={(next) => {
                setDateRange(next);
                setPage(1);
              }}
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="w-48">
              <TextInput
                aria-label="按业务域筛选"
                name="bizDomain"
                autoComplete="off"
                spellCheck={false}
                placeholder="业务模块（如订阅、积分）"
                value={draftSearch.bizDomain}
                onChange={(e) => setDraftSearch((prev) => ({ ...prev, bizDomain: e.target.value }))}
              />
            </div>
            <div className="w-48">
              <TextInput
                aria-label="按业务类型筛选"
                name="bizType"
                autoComplete="off"
                spellCheck={false}
                placeholder="业务类型（如套餐升级）"
                value={draftSearch.bizType}
                onChange={(e) => setDraftSearch((prev) => ({ ...prev, bizType: e.target.value }))}
              />
            </div>
            <Button type="submit" size="md" variant="primary">
              查询
            </Button>
          </div>
        </form>

        {!loading && !error && items.length === 0 ? (
          <EmptyState
            title="未找到匹配的订单"
            description="可尝试切换快捷视图或调整检索条件后重试。"
            action={
              <Button size="sm" variant="secondary" onClick={handleReset}>
                重置筛选
              </Button>
            }
          />
        ) : (
          <Card className="overflow-hidden p-0">
            <Surface border="bottom-hairline" className="flex items-center justify-between px-5 py-4">
              <Text as="h2" size="body" weight="semibold" tone="default">
                跨租户交易订单与退款治理
              </Text>
              <Text size="label" tone="muted">
                共 {total} 笔订单
              </Text>
            </Surface>
            <DataTable
              label="跨租户订单列表"
              columns={columns}
              rows={items}
              getRowKey={(row) => row.id}
              getRowTone={(row) => {
                if (row.fulfillmentStatus === 'FAILED' || row.hasDuplicatePaid) return 'danger';
                if (row.fulfillmentStatus === 'CONFLICT') return 'warning';
                return undefined;
              }}
              loading={loading}
              error={error ?? undefined}
              onRetry={() => void loadOrders()}
            />
          </Card>
        )}

        {total > 0 ? (
          <Pagination
            aria-label="管理端订单分页"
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
      </div>

      <AdminOrderDetailDrawer
        orderId={selectedOrderId}
        open={Boolean(selectedOrderId)}
        canManageOrders={canManageOrders}
        onOpenChange={(open) => {
          if (!open) setSelectedOrderId(null);
        }}
        onOrderMutated={() => void loadOrders()}
      />
    </PageContainer>
  );
}
