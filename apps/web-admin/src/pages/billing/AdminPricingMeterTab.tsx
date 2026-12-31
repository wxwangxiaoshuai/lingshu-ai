import { formatDiscountBps } from './version-snapshot-helpers';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import type { PricingMeterEntity, PricingMeterMode, PricingMeterStatus } from '@lingshu/shared';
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
import { AdminMeterFormModal } from './AdminMeterFormModal';
import { AdminVersionHistoryModal } from './AdminVersionHistoryModal';
import {
  ADMIN_OPS_STATUS_LABEL,
  CATALOG_STATUS_META,
  CATALOG_STATUS_OPTIONS,
  catalogOpsTone,
  CHARGING_STRATEGY_LABELS,
  METER_MODE_META,
  METER_MODE_OPTIONS,
} from './billing-labels';

const DEFAULT_PAGE_SIZE = 10;

export interface AdminPricingMeterTabProps {
  readonly createTrigger: number;
  readonly onRequestCreate: () => void;
}

/** 管理端 /billing「计量与计价规则」Tab：对齐原型 ops 面板（含峰谷时段） */
export function AdminPricingMeterTab(props: AdminPricingMeterTabProps) {
  const [draftKeyword, setDraftKeyword] = useState('');
  const [draftMode, setDraftMode] = useState('all');
  const [draftStatus, setDraftStatus] = useState('all');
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

  const applyFilters = (event: FormEvent) => {
    event.preventDefault();
    setKeyword(draftKeyword);
    setMode(draftMode);
    setStatus(draftStatus);
    setPage(1);
  };

  const resetFilters = () => {
    setDraftKeyword('');
    setDraftMode('all');
    setDraftStatus('all');
    setKeyword('');
    setMode('all');
    setStatus('all');
    setPage(1);
  };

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
        header: '规则名称',
        sticky: 'left',
        cell: (row) => (
          <OpsEntityCell
            markName={row.displayName}
            showMark={false}
            name={row.displayName}
            sub={row.meterKey}
          />
        ),
      },
      {
        key: 'mode',
        header: '计费模式',
        cell: (row) => <Text size="label">{METER_MODE_META[row.mode].label}</Text>,
      },
      {
        key: 'strategy',
        header: '扣分策略',
        cell: (row) => {
          if (row.chargeConfig.strategy === 'COST_MARKUP') {
            return (
              <Text size="label" mono>
                成本 × {(row.chargeConfig.markupBps / 10000).toFixed(2)}
              </Text>
            );
          }
          if (row.chargeConfig.strategy === 'FIXED_POINTS') {
            if (row.mode === 'LLM_TOKEN') {
              const inPts = row.chargeConfig.inputUncachedPointsPerMillion ?? 0;
              const outPts = row.chargeConfig.outputPointsPerMillion ?? 0;
              return (
                <Text size="label" mono>
                  {CHARGING_STRATEGY_LABELS.FIXED_POINTS} · {inPts}/{outPts} 分/百万
                </Text>
              );
            }
            return (
              <Text size="label">
                {CHARGING_STRATEGY_LABELS.FIXED_POINTS}
                {row.chargeConfig.pointsPerUnit !== undefined
                  ? ` · ${row.chargeConfig.pointsPerUnit} 分`
                  : ''}
              </Text>
            );
          }
          return <Text size="label">平台承担</Text>;
        },
      },
      {
        key: 'offPeak',
        header: '峰谷时段',
        cell: (row) => {
          const schedule =
            row.costConfig.mode === 'LLM_TOKEN' ? row.costConfig.offPeakSchedule : undefined;
          if (!schedule?.enabled) {
            return <Text size="label" tone="muted">全天统一价</Text>;
          }
          const discount = formatDiscountBps(schedule.offPeakDiscountBps);
          return (
            <Text size="label" mono>
              谷时 {discount}
            </Text>
          );
        },
      },
      {
        key: 'failure',
        header: '失败策略',
        cell: (row) => (
          <Text size="label">{row.freeOnFailure ? '失败免扣' : '照常计费'}</Text>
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
                setEditingMeter(row);
                setFormOpen(true);
              }}
            >
              编辑
            </Button>
            <Button
              type="button"
              size="sm"
              variant="text"
              onClick={() => {
                setEditingMeter(row);
                setFormOpen(true);
              }}
            >
              毛利试算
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
                  meter: row,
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
          计量与计价规则 <small>· {loading ? '…' : total}</small>
        </h2>
        <Button type="button" variant="primary" onClick={props.onRequestCreate}>
          新建计价规则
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
            aria-label="计费模式"
            value={draftMode}
            onValueChange={setDraftMode}
            options={METER_MODE_OPTIONS}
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
        <PageSkeleton variant="table" label="正在加载计价规则" />
      ) : error ? (
        <EmptyState title="加载失败" description={error} />
      ) : rows.length === 0 ? (
        <EmptyState
          title="暂无匹配的计价规则"
          description={
            keyword || mode !== 'all' || status !== 'all'
              ? '未找到匹配结果，请调整筛选条件。'
              : '可点击右上角新建计价规则。'
          }
        />
      ) : (
        <DataTable
          label="计量与计价规则列表"
          columns={columns}
          rows={rows}
          getRowKey={(r) => r.meterKey}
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

      <AdminMeterFormModal
        open={formOpen}
        onOpenChange={setFormOpen}
        editingMeter={editingMeter}
        onSaved={() => void loadList()}
      />

      <AdminVersionHistoryModal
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
        title={`确认将规则「${statusAction?.meter.displayName ?? ''}」切换为${statusAction ? ADMIN_OPS_STATUS_LABEL[statusAction.nextStatus] : ''}？`}
        description="规则状态变更后将刷新平台计价缓存并归档不可变快照。"
        confirmLabel="确认切换状态"
        loading={statusSubmitting}
        onConfirm={() => void handleConfirmStatus()}
      />
    </section>
  );
}
