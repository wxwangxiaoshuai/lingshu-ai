import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getJobDisplayName,
  JOB_QUEUE_LABELS,
  JOB_QUEUE_TO_DLQ,
  JOB_QUEUE_VALUES,
  type DlqBatchReplayResultDto,
  type DlqJobDto,
  type JobQueueName,
} from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  Checkbox,
  DataTable,
  EmptyState,
  Pagination,
  SegmentedControl,
  StatusBadge,
  Text,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { handleAdminApiError } from '../../api-client';
import { adminJobsApi } from '../../api/jobs-api';
import { DlqBatchReplayModal } from './DlqBatchReplayModal';
import { JobDetailDrawer } from './JobDetailDrawer';

const MAX_BATCH_SELECT = 50;
const QUEUE_OPTIONS = JOB_QUEUE_VALUES.map((q) => ({ value: q, label: JOB_QUEUE_LABELS[q] }));

function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { hour12: false });
}

export interface DlqTabProps {
  readonly canManageJobs: boolean;
  readonly refreshTick: number;
  readonly onMutated: () => Promise<void>;
  readonly onOverlayOpenChange: (open: boolean) => void;
}

export function DlqTab({
  canManageJobs,
  refreshTick,
  onMutated,
  onOverlayOpenChange,
}: DlqTabProps) {
  const [sourceQueue, setSourceQueue] = useState<JobQueueName>('system_maintenance');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [rows, setRows] = useState<readonly DlqJobDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [detailRow, setDetailRow] = useState<DlqJobDto | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DlqJobDto | null>(null);
  const [replayingId, setReplayingId] = useState<string | null>(null);

  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [batchSubmitting, setBatchSubmitting] = useState(false);
  const [batchResult, setBatchResult] = useState<DlqBatchReplayResultDto | null>(null);

  const syncOverlay = (next: { detail?: boolean; del?: boolean; batch?: boolean }) => {
    const anyOpen =
      (next.detail ?? detailRow !== null) ||
      (next.del ?? deleteTarget !== null) ||
      (next.batch ?? batchModalOpen);
    onOverlayOpenChange(anyOpen);
  };

  const hasLoadedRef = useRef(false);
  const prevRefreshTickRef = useRef(refreshTick);

  const loadDlq = useCallback(
    async (silent = false) => {
      if (!silent || !hasLoadedRef.current) {
        setLoading(true);
        setError(undefined);
      }
      try {
        const res = await adminJobsApi.listDlq({ sourceQueue, page, pageSize });
        setRows(res.items);
        setTotal(res.pagination.total);
        hasLoadedRef.current = true;
        setError(undefined);
      } catch (err) {
        if (!silent) {
          setError(err instanceof Error ? err.message : '加载死信队列失败');
          handleAdminApiError(err);
        }
      } finally {
        setLoading(false);
      }
    },
    [sourceQueue, page, pageSize],
  );

  useEffect(() => {
    const isTickRefresh = refreshTick !== prevRefreshTickRef.current;
    prevRefreshTickRef.current = refreshTick;
    void loadDlq(isTickRefresh);
  }, [loadDlq, refreshTick]);

  const toggleOne = (id: string, checked: boolean) => {
    if (checked) {
      if (selectedIds.length >= MAX_BATCH_SELECT) {
        toast.warning(`单次批量重放最多勾选 ${MAX_BATCH_SELECT} 条记录`);
        return;
      }
      setSelectedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    } else {
      setSelectedIds((prev) => prev.filter((item) => item !== id));
    }
  };

  const allOnPageSelected = rows.length > 0 && rows.every((r) => selectedIds.includes(r.dlqJobId));

  const toggleAllOnPage = (checked: boolean) => {
    if (!checked) {
      setSelectedIds([]);
      return;
    }
    const capped = rows.slice(0, MAX_BATCH_SELECT).map((r) => r.dlqJobId);
    if (rows.length > MAX_BATCH_SELECT) {
      toast.warning(`单次最多勾选 ${MAX_BATCH_SELECT} 条，已自动选取前 ${MAX_BATCH_SELECT} 条`);
    }
    setSelectedIds(capped);
  };

  const handleSingleReplay = async (row: DlqJobDto) => {
    setReplayingId(row.dlqJobId);
    try {
      const res = await adminJobsApi.replayDlqJob(row.dlqQueueName, row.dlqJobId);
      toast.success(`重放成功，新任务 ID：${res.replayedJobId}`);
      setSelectedIds((prev) => prev.filter((id) => id !== row.dlqJobId));
      await Promise.all([loadDlq(), onMutated()]);
    } catch (err) {
      handleAdminApiError(err);
    } finally {
      setReplayingId(null);
    }
  };

  const handleBatchConfirm = async () => {
    if (selectedIds.length === 0) return;
    setBatchSubmitting(true);
    try {
      const dlqQueueName = JOB_QUEUE_TO_DLQ[sourceQueue];
      const res = await adminJobsApi.replayDlqBatch(dlqQueueName, selectedIds);
      setBatchResult(res);
      setSelectedIds([]);
      await Promise.all([loadDlq(), onMutated()]);
    } catch (err) {
      handleAdminApiError(err);
    } finally {
      setBatchSubmitting(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    syncOverlay({ del: false });
    try {
      await adminJobsApi.deleteDlqJob(target.dlqQueueName, target.dlqJobId);
      toast.success('已删除该条死信记录');
      setSelectedIds((prev) => prev.filter((id) => id !== target.dlqJobId));
      await Promise.all([loadDlq(), onMutated()]);
    } catch (err) {
      handleAdminApiError(err);
    }
  };

  const columns: readonly DataTableColumn<DlqJobDto>[] = [
    ...(canManageJobs
      ? [
          {
            key: 'select',
            header: (
              <Checkbox
                aria-label="全选当前页死信"
                checked={allOnPageSelected}
                onCheckedChange={(v) => toggleAllOnPage(v === true)}
              />
            ),
            sticky: 'left' as const,
            cell: (row: DlqJobDto) => (
              <Checkbox
                aria-label={`选择死信 ${row.dlqJobId}`}
                checked={selectedIds.includes(row.dlqJobId)}
                onCheckedChange={(v) => toggleOne(row.dlqJobId, v === true)}
              />
            ),
          },
        ]
      : []),
    {
      key: 'sourceJobName',
      header: '原任务类型',
      cell: (row) => (
        <div className="space-y-0.5">
          <Text as="div" size="body" weight="medium">
            {getJobDisplayName(row.sourceJobName)}
          </Text>
          <Text as="div" size="label" mono tone="muted">
            {row.dlqJobId}
          </Text>
        </div>
      ),
    },
    {
      key: 'errorCode',
      header: '错误码 / 摘要',
      cell: (row) => (
        <div className="max-w-[260px] space-y-0.5">
          {row.errorCode ? (
            <Text as="div" size="label" mono tone="danger">
              {row.errorCode}
            </Text>
          ) : null}
          <Text as="div" size="label" tone="muted" className="truncate" title={row.failedReason}>
            {row.failedReason}
          </Text>
        </div>
      ),
    },
    {
      key: 'retryable',
      header: '可重试性',
      cell: (row) => (
        <StatusBadge tone={row.retryable ? 'blue' : 'gray'}>
          {row.retryable ? '可重放' : '人工排查'}
        </StatusBadge>
      ),
    },
    {
      key: 'attemptsMade',
      header: '尝试次数',
      numeric: true,
      cell: (row) => (
        <Text size="label" mono>
          {String(row.attemptsMade)}
        </Text>
      ),
    },
    {
      key: 'failedAt',
      header: '失败时间',
      cell: (row) => (
        <Text size="label" mono tone="muted">
          {formatTime(row.failedAt)}
        </Text>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      align: 'right',
      cell: (row) => (
        <div className="flex items-center justify-end gap-1">
          <Button type="button"
            variant="text"
            size="sm"
            onClick={() => {
              setDetailRow(row);
              syncOverlay({ detail: true });
            }}
          >
            详情
          </Button>
          {canManageJobs ? (
            <>
              <Button type="button"
                variant="text"
                size="sm"
                loading={replayingId === row.dlqJobId}
                onClick={() => void handleSingleReplay(row)}
              >
                重放
              </Button>
              <Button type="button"
                variant="danger-outline"
                size="sm"
                onClick={() => {
                  setDeleteTarget(row);
                  syncOverlay({ del: true });
                }}
              >
                删除
              </Button>
            </>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          aria-label="按来源队列筛选死信"
          value={sourceQueue}
          onValueChange={(next) => {
            setSourceQueue(next);
            setPage(1);
            setSelectedIds([]);
          }}
          options={QUEUE_OPTIONS}
        />

        {canManageJobs ? (
          <div className="flex items-center gap-3">
            {selectedIds.length > 0 ? (
              <Text size="label" tone="muted">
                已勾选 <Text mono>{selectedIds.length}</Text> / {MAX_BATCH_SELECT} 条
              </Text>
            ) : null}
            <Button type="button"
              variant="primary"
              disabled={selectedIds.length === 0}
              onClick={() => {
                setBatchResult(null);
                setBatchModalOpen(true);
                syncOverlay({ batch: true });
              }}
            >
              批量重放{selectedIds.length > 0 ? `（${selectedIds.length}）` : ''}
            </Button>
          </div>
        ) : null}
      </div>

      {!loading && !error && rows.length === 0 ? (
        <EmptyState
          title="死信队列为空，无需人工干预"
          description={`来源队列「${JOB_QUEUE_LABELS[sourceQueue]}」当前没有待处理的死信记录。`}
        />
      ) : (
        <>
          <DataTable
            label="死信队列列表"
            columns={columns}
            rows={rows}
            getRowKey={(r) => r.dlqJobId}
            loading={loading}
            error={error}
            onRetry={() => void loadDlq()}
          />
          <Pagination
            page={page}
            pageSize={pageSize}
            total={total}
            onPageChange={(nextPage) => {
              setPage(nextPage);
              setSelectedIds([]);
            }}
            onPageSizeChange={(nextSize) => {
              setPageSize(nextSize);
              setPage(1);
              setSelectedIds([]);
            }}
          />
        </>
      )}

      <JobDetailDrawer
        open={detailRow !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDetailRow(null);
            syncOverlay({ detail: false });
          }
        }}
        dlqDetail={detailRow}
      />

      <DlqBatchReplayModal
        open={batchModalOpen}
        onOpenChange={(open) => {
          setBatchModalOpen(open);
          syncOverlay({ batch: open });
        }}
        queueLabel={JOB_QUEUE_LABELS[sourceQueue]}
        selectedCount={selectedIds.length}
        submitting={batchSubmitting}
        result={batchResult}
        onConfirm={handleBatchConfirm}
      />

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
            syncOverlay({ del: false });
          }
        }}
        title="确认删除该条死信记录？"
        description="删除后无法再重放此任务，请确认已完成排查或无需恢复。"
        confirmLabel="确认删除"
        tone="danger"
        onConfirm={handleDeleteConfirm}
      />
    </div>
  );
}
