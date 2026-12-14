import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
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
  OpsEntityCell,
  OpsStateDot,
  PageSkeleton,
  Pagination,
  SelectInput,
  Text,
  TextInput,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { adminBillingApi } from '../../api/billing-api';
import { AdminSkuFormDrawer } from './AdminSkuFormDrawer';
import { AdminVersionHistoryDrawer } from './AdminVersionHistoryDrawer';
import {
  ADMIN_OPS_STATUS_LABEL,
  ADMIN_PLAN_NAMES,
  CATALOG_STATUS_META,
  CATALOG_STATUS_OPTIONS,
  catalogOpsTone,
  formatAdminDateTime,
  PURCHASE_CHANNEL_META,
  SKU_TYPE_META,
  SKU_TYPE_OPTIONS,
} from './billing-labels';

const DEFAULT_PAGE_SIZE = 10;

export interface AdminCatalogSkuTabProps {
  readonly createTrigger: number;
  readonly onRequestCreate: () => void;
}

/** 管理端 /billing「商品目录」Tab：对齐原型 ops 面板与查询条 */
export function AdminCatalogSkuTab(props: AdminCatalogSkuTabProps) {
  const [draftKeyword, setDraftKeyword] = useState('');
  const [draftSkuType, setDraftSkuType] = useState('all');
  const [draftStatus, setDraftStatus] = useState('all');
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

  const applyFilters = (event: FormEvent) => {
    event.preventDefault();
    setKeyword(draftKeyword);
    setSkuType(draftSkuType);
    setStatus(draftStatus);
    setPage(1);
  };

  const resetFilters = () => {
    setDraftKeyword('');
    setDraftSkuType('all');
    setDraftStatus('all');
    setKeyword('');
    setSkuType('all');
    setStatus('all');
    setPage(1);
  };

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
        header: '商品名称',
        sticky: 'left',
        cell: (row) => (
          <OpsEntityCell
            markName={row.displayName}
            showMark={false}
            name={row.displayName}
            sub={row.skuCode}
          />
        ),
      },
      {
        key: 'type',
        header: '分类与渠道',
        cell: (row) => (
          <Text size="label">
            {SKU_TYPE_META[row.skuType].label} · {PURCHASE_CHANNEL_META[row.purchaseChannel].label}
          </Text>
        ),
      },
      {
        key: 'plan',
        header: '关联档位',
        cell: (row) => (
          <Text size="label">{row.planCode ? ADMIN_PLAN_NAMES[row.planCode] : '—'}</Text>
        ),
      },
      {
        key: 'agents',
        header: '数字员工权益',
        cell: (row) => {
          if (row.skuType !== 'PLAN') {
            return <Text size="label" tone="muted">—</Text>;
          }
          const enabled = Array.isArray(row.payload.enabledAgents) ? row.payload.enabledAgents.length : 0;
          const tempHire =
            row.payload.allowTempHire && Array.isArray(row.payload.tempHireableAgents)
              ? row.payload.tempHireableAgents.length
              : 0;
          return (
            <div className="space-y-0.5">
              <Text as="p" size="label">内置 {enabled} 位</Text>
              {tempHire > 0 ? (
                <Text as="p" size="label" tone="muted">按次雇佣 {tempHire} 位</Text>
              ) : null}
            </div>
          );
        },
      },
      {
        key: 'price',
        header: '基准价',
        cell: (row) => (
          <Text size="label" mono weight="semibold">
            ¥{microsToYuanString(row.basePriceMicros)}
          </Text>
        ),
      },
      {
        key: 'promo',
        header: '首月特惠',
        cell: (row) =>
          row.cycleDiscounts.firstMonthPromoPriceMicros !== undefined ? (
            <Text size="label" mono>
              ¥{microsToYuanString(row.cycleDiscounts.firstMonthPromoPriceMicros)}
            </Text>
          ) : (
            <Text size="label" tone="muted">
              —
            </Text>
          ),
      },
      {
        key: 'status',
        header: '状态',
        cell: (row) => (
          <OpsStateDot tone={catalogOpsTone(row.status)}>
            {ADMIN_OPS_STATUS_LABEL[row.status]}
          </OpsStateDot>
        ),
      },
      {
        key: 'version',
        header: '版本',
        cell: (row) => (
          <Text size="label" mono>
            v{row.version}
          </Text>
        ),
      },
      {
        key: 'actions',
        header: '操作',
        align: 'right',
        sticky: 'right',
        cell: (row) => (
          <div className="admin-ops-acts">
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
            <Button type="button" size="sm" variant="text" onClick={() => setVersionTarget(row)}>
              版本
            </Button>
            <Button
              type="button"
              size="sm"
              variant="text"
              onClick={() =>
                setStatusAction({
                  sku: row,
                  nextStatus: row.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE',
                })
              }
            >
              切换状态
            </Button>
          </div>
        ),
      },
    ],
    [],
  );

  return (
    <section className="admin-ops-panel">
      <div className="admin-ops-panel-head">
        <h2>
          商品目录 <small>· {loading ? '…' : total}</small>
        </h2>
        <Button type="button" variant="primary" onClick={props.onRequestCreate}>
          新建商品
        </Button>
      </div>

      <form className="admin-ops-query" onSubmit={applyFilters} onReset={resetFilters}>
        <div className="admin-ops-search">
          <TextInput
            aria-label="编码或名称"
            placeholder="编码或名称"
            value={draftKeyword}
            onChange={(e) => setDraftKeyword(e.target.value)}
          />
        </div>
        <div className="admin-ops-filter">
          <SelectInput
            aria-label="分类与渠道"
            value={draftSkuType}
            onValueChange={setDraftSkuType}
            options={SKU_TYPE_OPTIONS}
          />
        </div>
        <div className="admin-ops-filter">
          <SelectInput
            aria-label="状态"
            value={draftStatus}
            onValueChange={setDraftStatus}
            options={CATALOG_STATUS_OPTIONS.map((opt) =>
              opt.value === 'ACTIVE'
                ? { ...opt, label: '已启用' }
                : opt.value === 'ARCHIVED'
                  ? { ...opt, label: '已停用' }
                  : opt,
            )}
          />
        </div>
        <Button type="submit" variant="secondary">
          查询
        </Button>
        <Button type="reset" variant="text">
          重置
        </Button>
      </form>

      {loading ? (
        <PageSkeleton variant="table" label="正在加载商品目录" />
      ) : error ? (
        <EmptyState title="加载失败" description={error} />
      ) : rows.length === 0 ? (
        <EmptyState
          title="暂无匹配的商品"
          description={
            keyword || skuType !== 'all' || status !== 'all'
              ? '未找到匹配结果，请调整筛选条件。'
              : '可点击右上角新建商品。'
          }
        />
      ) : (
        <DataTable
          label="商品目录列表"
          columns={columns}
          rows={rows}
          getRowKey={(r) => r.skuCode}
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
        title={`确认将商品「${statusAction?.sku.displayName ?? ''}」切换为${statusAction ? ADMIN_OPS_STATUS_LABEL[statusAction.nextStatus] : ''}？`}
        description="状态变更将立即生效并递增版本号，同一套餐档位同时仅允许存在一条已启用商品。"
        confirmLabel="确认切换状态"
        loading={statusSubmitting}
        onConfirm={() => void handleConfirmStatus()}
      />
    </section>
  );
}
