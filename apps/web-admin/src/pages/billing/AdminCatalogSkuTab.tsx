import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  CatalogSkuEntity,
  CatalogSkuType,
  CatalogStatus,
} from '@lingshu/shared';
import { microsToYuanString } from '@lingshu/shared/money';
import {
  AlertDialog,
  Button,
  DataTable,
  EmptyState,
  Pagination,
  SelectInput,
  StatusBadge,
  Tag,
  Text,
  TextInput,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { adminBillingApi } from '../../api/billing-api';
import { AdminSkuFormDrawer } from './AdminSkuFormDrawer';
import { AdminVersionHistoryDrawer } from './AdminVersionHistoryDrawer';
import {
  ADMIN_PLAN_NAMES,
  CATALOG_STATUS_META,
  CATALOG_STATUS_OPTIONS,
  formatAdminDateTime,
  PURCHASE_CHANNEL_META,
  SKU_TYPE_META,
  SKU_TYPE_OPTIONS,
} from './billing-labels';

const DEFAULT_PAGE_SIZE = 10;

export interface AdminCatalogSkuTabProps {
  readonly createTrigger: number;
}

/** 管理端 /billing「商品目录 SKU」Tab（FR-08 / FR-09） */
export function AdminCatalogSkuTab(props: AdminCatalogSkuTabProps) {
  const [keyword, setKeyword] = useState('');
  const [skuType, setSkuType] = useState('all');
  const [status, setStatus] = useState('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [rows, setRows] = useState<readonly CatalogSkuEntity[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editingSku, setEditingSku] = useState<CatalogSkuEntity | null>(null);
  const [versionTarget, setVersionTarget] = useState<CatalogSkuEntity | null>(null);
  const [statusAction, setStatusAction] = useState<{
    readonly sku: CatalogSkuEntity;
    readonly nextStatus: CatalogStatus;
  } | null>(null);
  const [statusSubmitting, setStatusSubmitting] = useState(false);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await adminBillingApi.listSkus({
        page,
        pageSize,
        skuType: skuType === 'all' ? undefined : (skuType as CatalogSkuType),
        status: status === 'all' ? undefined : (status as CatalogStatus),
        keyword: keyword.trim() || undefined,
      });
      setRows(res.items);
      setTotal(res.pagination.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载商品目录失败');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, skuType, status, keyword]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (props.createTrigger > 0) {
      setEditingSku(null);
      setFormOpen(true);
    }
  }, [props.createTrigger]);

  async function handleConfirmStatus() {
    if (!statusAction || statusSubmitting) return;
    setStatusSubmitting(true);
    try {
      await adminBillingApi.updateSkuStatus(statusAction.sku.skuCode, {
        status: statusAction.nextStatus,
        changeNote: `管理端切换状态为 ${CATALOG_STATUS_META[statusAction.nextStatus].label}`,
      });
      toast.success(`商品 ${statusAction.sku.skuCode} 状态已更新`);
      setStatusAction(null);
      void loadList();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '切换商品状态失败');
    } finally {
      setStatusSubmitting(false);
    }
  }

  const columns = useMemo<readonly DataTableColumn<CatalogSkuEntity>[]>(
    () => [
      {
        key: 'sku',
        header: '商品编码与名称',
        sticky: 'left',
        cell: (row) => (
          <div className="space-y-0.5">
            <div className="flex items-center gap-1.5">
              <Text weight="medium">{row.displayName}</Text>
              {row.badgeText ? <Tag tone="blue">{row.badgeText}</Tag> : null}
            </div>
            <Text as="div" size="label" mono tone="muted">{row.skuCode}</Text>
          </div>
        ),
      },
      {
        key: 'type',
        header: '分类与渠道',
        cell: (row) => (
          <div className="flex flex-wrap items-center gap-1.5">
            <Tag tone={SKU_TYPE_META[row.skuType].tone}>{SKU_TYPE_META[row.skuType].label}</Tag>
            <Tag tone={PURCHASE_CHANNEL_META[row.purchaseChannel].tone}>
              {PURCHASE_CHANNEL_META[row.purchaseChannel].label}
            </Tag>
          </div>
        ),
      },
      {
        key: 'plan',
        header: '关联档位',
        cell: (row) => (
          <Text size="label" tone="muted">
            {row.planCode ? ADMIN_PLAN_NAMES[row.planCode] : '—'}
          </Text>
        ),
      },
      {
        key: 'price',
        header: '基准价 / 指导价',
        cell: (row) => (
          <div className="space-y-0.5">
            <Text size="body" weight="semibold" mono>
              ¥{microsToYuanString(row.basePriceMicros)}
            </Text>
            {row.purchaseChannel === 'CONTACT_SALES' ? (
              <Text as="div" size="label" tone="warning">内部指导价 · 商家不可见</Text>
            ) : row.cycleDiscounts.firstMonthPromoPriceMicros !== undefined ? (
              <Text as="div" size="label" tone="brand">
                首月特惠 ¥{microsToYuanString(row.cycleDiscounts.firstMonthPromoPriceMicros)}
              </Text>
            ) : null}
          </div>
        ),
      },
      {
        key: 'status',
        header: '版本与状态',
        cell: (row) => (
          <div className="flex items-center gap-1.5">
            <Tag tone="gray">v{row.version}</Tag>
            <StatusBadge tone={CATALOG_STATUS_META[row.status].tone}>
              {CATALOG_STATUS_META[row.status].label}
            </StatusBadge>
          </div>
        ),
      },
      {
        key: 'updatedAt',
        header: '更新时间',
        cell: (row) => <Text size="label" mono tone="muted">{formatAdminDateTime(row.updatedAt)}</Text>,
      },
      {
        key: 'actions',
        header: '操作',
        align: 'right',
        sticky: 'right',
        cell: (row) => (
          <div className="flex items-center justify-end gap-1">
            <Button
              type="button"
              size="sm"
              variant="text"
              onClick={() => {
                setEditingSku(row);
                setFormOpen(true);
              }}
            >
              编辑
            </Button>
            <Button
              type="button"
              size="sm"
              variant="text"
              onClick={() => setVersionTarget(row)}
            >
              版本
            </Button>
            {row.status === 'ACTIVE' ? (
              <Button
                type="button"
                size="sm"
                variant="danger-outline"
                onClick={() => setStatusAction({ sku: row, nextStatus: 'ARCHIVED' })}
              >
                归档
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="text"
                onClick={() => setStatusAction({ sku: row, nextStatus: 'ACTIVE' })}
              >
                上架
              </Button>
            )}
          </div>
        ),
      },
    ],
    [],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-60">
          <TextInput
            aria-label="搜索商品编码或名称"
            placeholder="搜索商品编码或名称…"
            value={keyword}
            onChange={(e) => {
              setKeyword(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <div className="w-40">
          <SelectInput
            aria-label="按商品分类筛选"
            value={skuType}
            onValueChange={(v) => {
              setSkuType(v);
              setPage(1);
            }}
            options={SKU_TYPE_OPTIONS}
          />
        </div>
        <div className="w-36">
          <SelectInput
            aria-label="按商品状态筛选"
            value={status}
            onValueChange={(v) => {
              setStatus(v);
              setPage(1);
            }}
            options={CATALOG_STATUS_OPTIONS}
          />
        </div>
      </div>

      {!loading && !error && rows.length === 0 ? (
        <EmptyState title="暂无符合条件的商品 SKU" description="可调整筛选条件或点击右上角新建商品。" />
      ) : (
        <DataTable
          label="商品目录 SKU 列表"
          columns={columns}
          rows={rows}
          getRowKey={(r) => r.skuCode}
          loading={loading}
          error={error ?? undefined}
          onRetry={() => void loadList()}
        />
      )}

      {total > 0 ? (
        <Pagination
          aria-label="商品目录分页"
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

      <AdminSkuFormDrawer
        open={formOpen}
        onOpenChange={setFormOpen}
        editingSku={editingSku}
        onSaved={() => void loadList()}
      />

      <AdminVersionHistoryDrawer
        open={Boolean(versionTarget)}
        onOpenChange={(open) => {
          if (!open) setVersionTarget(null);
        }}
        targetKind="sku"
        targetKey={versionTarget?.skuCode ?? null}
        targetTitle={versionTarget?.displayName}
      />

      <AlertDialog
        open={Boolean(statusAction)}
        onOpenChange={(open) => {
          if (!open) setStatusAction(null);
        }}
        tone={statusAction?.nextStatus === 'ARCHIVED' ? 'danger' : 'default'}
        title={`确认将商品「${statusAction?.sku.displayName ?? ''}」切换为${statusAction ? CATALOG_STATUS_META[statusAction.nextStatus].label : ''}？`}
        description="状态变更将立即生效并递增版本号，同一套餐档位同时仅允许存在一条已上架商品。"
        confirmLabel="确认切换状态"
        loading={statusSubmitting}
        onConfirm={() => void handleConfirmStatus()}
      />
    </div>
  );
}
