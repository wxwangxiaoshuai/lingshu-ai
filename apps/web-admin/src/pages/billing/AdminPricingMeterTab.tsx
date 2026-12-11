import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PricingMeterEntity, PricingMeterMode, PricingMeterStatus } from '@lingshu/shared';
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
import { AdminMeterFormDrawer } from './AdminMeterFormDrawer';
import { AdminVersionHistoryDrawer } from './AdminVersionHistoryDrawer';
import {
  CATALOG_STATUS_META,
  CATALOG_STATUS_OPTIONS,
  CHARGING_STRATEGY_LABELS,
  formatAdminDateTime,
  METER_MODE_META,
  METER_MODE_OPTIONS,
} from './billing-labels';

const DEFAULT_PAGE_SIZE = 10;

export interface AdminPricingMeterTabProps {
  readonly createTrigger: number;
}

/** 管理端 /billing「计量与计价规则」Tab（FR-10 / FR-11） */
export function AdminPricingMeterTab(props: AdminPricingMeterTabProps) {
  const [keyword, setKeyword] = useState('');
  const [mode, setMode] = useState('all');
  const [status, setStatus] = useState('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [rows, setRows] = useState<readonly PricingMeterEntity[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editingMeter, setEditingMeter] = useState<PricingMeterEntity | null>(null);
  const [versionTarget, setVersionTarget] = useState<PricingMeterEntity | null>(null);
  const [statusAction, setStatusAction] = useState<{
    readonly meter: PricingMeterEntity;
    readonly nextStatus: PricingMeterStatus;
  } | null>(null);
  const [statusSubmitting, setStatusSubmitting] = useState(false);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await adminBillingApi.listMeters({
        page,
        pageSize,
        mode: mode === 'all' ? undefined : (mode as PricingMeterMode),
        status: status === 'all' ? undefined : (status as PricingMeterStatus),
        keyword: keyword.trim() || undefined,
      });
      setRows(res.items);
      setTotal(res.pagination.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载计量计价规则失败');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, mode, status, keyword]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (props.createTrigger > 0) {
      setEditingMeter(null);
      setFormOpen(true);
    }
  }, [props.createTrigger]);

  async function handleConfirmStatus() {
    if (!statusAction || statusSubmitting) return;
    setStatusSubmitting(true);
    try {
      await adminBillingApi.updateMeterStatus(statusAction.meter.meterKey, {
        status: statusAction.nextStatus,
        changeNote: `管理端切换规则状态为 ${CATALOG_STATUS_META[statusAction.nextStatus].label}`,
      });
      toast.success(`计量规则 ${statusAction.meter.meterKey} 状态已更新`);
      setStatusAction(null);
      void loadList();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '切换规则状态失败');
    } finally {
      setStatusSubmitting(false);
    }
  }

  const columns = useMemo<readonly DataTableColumn<PricingMeterEntity>[]>(
    () => [
      {
        key: 'meter',
        header: '规则标识与名称',
        sticky: 'left',
        cell: (row) => (
          <div className="space-y-0.5">
            <Text weight="medium">{row.displayName}</Text>
            <Text as="div" size="label" mono tone="muted">{row.meterKey}</Text>
          </div>
        ),
      },
      {
        key: 'mode',
        header: '计费模式',
        cell: (row) => (
          <div className="space-y-0.5">
            <Tag tone={METER_MODE_META[row.mode].tone}>{METER_MODE_META[row.mode].label}</Tag>
            {row.costConfig.mode === 'FLAT_UNIT' ? (
              <Text as="div" size="label" mono tone="muted">
                ¥{microsToYuanString(row.costConfig.unitCostMicros)} /{' '}
                {row.costConfig.priceBasisUnits && row.costConfig.priceBasisUnits > 1
                  ? `${row.costConfig.priceBasisUnits.toLocaleString()} `
                  : ''}
                {row.costConfig.unitName}
              </Text>
            ) : null}
          </div>
        ),
      },
      {
        key: 'strategy',
        header: '扣分策略',
        cell: (row) => (
          <div className="space-y-0.5">
            <Text size="label">{CHARGING_STRATEGY_LABELS[row.chargeConfig.strategy]}</Text>
            {row.chargeConfig.strategy === 'PLATFORM_ABSORBED' ? (
              <div>
                <Tag tone="wathet">平台承担 · 0 积分</Tag>
              </div>
            ) : (
              <Text as="div" size="label" mono tone="muted">
                {row.chargeConfig.strategy === 'COST_MARKUP'
                  ? `加价 ${(row.chargeConfig.markupBps / 10000).toFixed(2)}x`
                  : row.chargeConfig.pointsPerUnit !== undefined
                    ? `${row.chargeConfig.pointsPerUnit} 点/单位`
                    : '按百万 Token 固定点数'}
              </Text>
            )}
          </div>
        ),
      },
      {
        key: 'failure',
        header: '失败策略',
        cell: (row) => (
          <Tag tone={row.freeOnFailure ? 'green' : 'gray'}>
            {row.freeOnFailure ? '失败免扣' : '照常计费'}
          </Tag>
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
                setEditingMeter(row);
                setFormOpen(true);
              }}
            >
              编辑
            </Button>
            <Button type="button" size="sm" variant="text" onClick={() => setVersionTarget(row)}>
              版本
            </Button>
            {row.status === 'ACTIVE' ? (
              <Button
                type="button"
                size="sm"
                variant="danger-outline"
                onClick={() => setStatusAction({ meter: row, nextStatus: 'ARCHIVED' })}
              >
                归档
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="text"
                onClick={() => setStatusAction({ meter: row, nextStatus: 'ACTIVE' })}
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
            aria-label="搜索规则标识或名称"
            placeholder="搜索规则标识或名称…"
            value={keyword}
            onChange={(e) => {
              setKeyword(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <div className="w-40">
          <SelectInput
            aria-label="按计费模式筛选"
            value={mode}
            onValueChange={(v) => {
              setMode(v);
              setPage(1);
            }}
            options={METER_MODE_OPTIONS}
          />
        </div>
        <div className="w-36">
          <SelectInput
            aria-label="按规则状态筛选"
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
        <EmptyState title="暂无符合条件的计量规则" description="可调整筛选条件或点击右上角新建计价规则。" />
      ) : (
        <DataTable
          label="计量与计价规则列表"
          columns={columns}
          rows={rows}
          getRowKey={(r) => r.meterKey}
          loading={loading}
          error={error ?? undefined}
          onRetry={() => void loadList()}
        />
      )}

      {total > 0 ? (
        <Pagination
          aria-label="计量规则分页"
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

      <AdminMeterFormDrawer
        open={formOpen}
        onOpenChange={setFormOpen}
        editingMeter={editingMeter}
        onSaved={() => void loadList()}
      />

      <AdminVersionHistoryDrawer
        open={Boolean(versionTarget)}
        onOpenChange={(open) => {
          if (!open) setVersionTarget(null);
        }}
        targetKind="meter"
        targetKey={versionTarget?.meterKey ?? null}
        targetTitle={versionTarget?.displayName}
      />

      <AlertDialog
        open={Boolean(statusAction)}
        onOpenChange={(open) => {
          if (!open) setStatusAction(null);
        }}
        tone={statusAction?.nextStatus === 'ARCHIVED' ? 'danger' : 'default'}
        title={`确认将规则「${statusAction?.meter.displayName ?? ''}」切换为${statusAction ? CATALOG_STATUS_META[statusAction.nextStatus].label : ''}？`}
        description="规则状态变更后将刷新平台计价缓存并归档不可变快照。"
        confirmLabel="确认切换状态"
        loading={statusSubmitting}
        onConfirm={() => void handleConfirmStatus()}
      />
    </div>
  );
}
