import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getJobDisplayName,
  JOB_QUEUE_LABELS,
  JOB_QUEUE_VALUES,
  JOB_STATE_LABELS,
  JOB_TRIGGER_SOURCE_LABELS,
  type JobDetailDto,
  type JobQueryState,
  type JobQueueName,
  type JobSummaryDto,
} from '@lingshu/shared';
import {
  Button,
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
import { JobDetailModal } from './JobDetailModal';

const STATE_OPTIONS: readonly { value: JobQueryState; label: string }[] = [
  { value: 'failed', label: JOB_STATE_LABELS.failed },
  { value: 'waiting', label: JOB_STATE_LABELS.waiting },
  { value: 'active', label: JOB_STATE_LABELS.active },
  { value: 'delayed', label: JOB_STATE_LABELS.delayed },
  { value: 'completed', label: JOB_STATE_LABELS.completed },
];

const QUEUE_OPTIONS = JOB_QUEUE_VALUES.map((q) => ({ value: q, label: JOB_QUEUE_LABELS[q] }));

function formatTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { hour12: false });
}

export interface QueueJobsTabProps {
  readonly queueName: JobQueueName;
  readonly onQueueChange: (queue: JobQueueName) => void;
  readonly canManageJobs: boolean;
  readonly refreshTick: number;
  readonly onMutated: () => Promise<void>;
  readonly onOverlayOpenChange: (open: boolean) => void;
}

export function QueueJobsTab({
  queueName,
  onQueueChange,
  canManageJobs,
  refreshTick,
  onMutated,
  onOverlayOpenChange,
}: QueueJobsTabProps) {
  const [state, setState] = useState<JobQueryState>('failed');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [rows, setRows] = useState<readonly JobSummaryDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detail, setDetail] = useState<JobDetailDto | null>(null);

  const hasLoadedRef = useRef(false);
  const prevRefreshTickRef = useRef(refreshTick);

  const loadJobs = useCallback(
    async (silent = false) => {
      if (!silent || !hasLoadedRef.current) {
        setLoading(true);
        setError(undefined);
      }
      try {
        const res = await adminJobsApi.listJobs(queueName, { state, page, pageSize });
        setRows(res.items);
        setTotal(res.pagination.total);
        hasLoadedRef.current = true;
        setError(undefined);
      } catch (err) {
        if (!silent) {
          setError(err instanceof Error ? err.message : '加载任务列表失败');
          handleAdminApiError(err);
        }
      } finally {
        setLoading(false);
      }
    },
    [queueName, state, page, pageSize],
  );

  useEffect(() => {
    const isTickRefresh = refreshTick !== prevRefreshTickRef.current;
    prevRefreshTickRef.current = refreshTick;
    void loadJobs(isTickRefresh);
  }, [loadJobs, refreshTick]);

  const handleOpenDetail = async (row: JobSummaryDto) => {
    setDetailModalOpen(true);
    onOverlayOpenChange(true);
    setDetailLoading(true);
    setDetail(null);
    try {
      const data = await adminJobsApi.getJobDetail(row.queueName, row.jobId);
      setDetail(data);
    } catch (err) {
      handleAdminApiError(err);
    } finally {
      setDetailLoading(false);
    }
  };

  const handleCloseDetailModal = (open: boolean) => {
    setDetailModalOpen(open);
    onOverlayOpenChange(open);
  };

  const handleRetry = async (row: JobSummaryDto) => {
    setRetryingId(row.jobId);
    try {
      await adminJobsApi.retryJob(row.queueName, row.jobId);
      toast.success('已重新入队重试');
      await Promise.all([loadJobs(), onMutated()]);
    } catch (err) {
      handleAdminApiError(err);
    } finally {
      setRetryingId(null);
    }
  };

  const columns: readonly DataTableColumn<JobSummaryDto>[] = [
    {
      key: 'jobName',
      header: '任务类型',
      sticky: 'left',
      cell: (row) => (
        <div className="min-w-40 max-w-60 space-y-0.5">
          <Text as="p" size="body" weight="medium" className="truncate">
            {getJobDisplayName(row.jobName)}
          </Text>
          <Text as="p" size="label" mono tone="muted" className="truncate" title={row.jobId}>
            {row.jobId}
          </Text>
        </div>
      ),
    },
    {
      key: 'state',
      header: '状态',
      cell: (row) => (
        <StatusBadge
          tone={
            row.state === 'failed'
              ? 'red'
              : row.state === 'completed'
                ? 'green'
                : row.state === 'active'
                  ? 'blue'
                  : 'orange'
          }
        >
          {JOB_STATE_LABELS[row.state]}
        </StatusBadge>
      ),
    },
    {
      key: 'triggerSource',
      header: '触发来源',
      cell: (row) => (
        <Text size="label" tone="muted">
          {row.triggerSource ? JOB_TRIGGER_SOURCE_LABELS[row.triggerSource] : '—'}
        </Text>
      ),
    },
    {
      key: 'attempts',
      header: '重试进度',
      numeric: true,
      cell: (row) => (
        <Text size="label" mono>
          {row.attemptsMade} / {row.maxAttempts}
        </Text>
      ),
    },
    {
      key: 'failedReason',
      header: '失败摘要',
      cell: (row) => (
        <Text
          size="label"
          tone={row.failedReason ? 'danger' : 'muted'}
          className="block max-w-[240px] truncate"
          title={row.failedReason ?? undefined}
        >
          {row.failedReason ?? '—'}
        </Text>
      ),
    },
    {
      key: 'timestamp',
      header: '入队时间',
      cell: (row) => (
        <Text size="label" mono tone="muted">
          {formatTime(row.timestamp)}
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
          <Button type="button" variant="text" size="sm" onClick={() => void handleOpenDetail(row)}>
            详情
          </Button>
          {row.state === 'failed' && canManageJobs ? (
            <Button type="button"
              variant="text"
              size="sm"
              loading={retryingId === row.jobId}
              onClick={() => void handleRetry(row)}
            >
              重试
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          aria-label="选择业务队列"
          value={queueName}
          onValueChange={(next) => {
            onQueueChange(next);
            setPage(1);
          }}
          options={QUEUE_OPTIONS}
        />
        <SegmentedControl
          aria-label="按任务状态筛选"
          value={state}
          onValueChange={(next) => {
            setState(next);
            setPage(1);
          }}
          options={STATE_OPTIONS}
        />
      </div>

      {!loading && !error && rows.length === 0 ? (
        <EmptyState
          title={state === 'failed' ? '当前队列运行平稳，暂无失败任务' : '暂无符合条件的任务'}
          description={`队列「${JOB_QUEUE_LABELS[queueName]}」在「${JOB_STATE_LABELS[state]}」状态下暂无记录。`}
        />
      ) : (
        <>
          <DataTable
            label="队列任务列表"
            columns={columns}
            rows={rows}
            getRowKey={(r) => r.jobId}
            getRowTone={(r) => (r.state === 'failed' ? 'danger' : undefined)}
            loading={loading}
            error={error}
            onRetry={() => void loadJobs()}
          />
          <Pagination
            page={page}
            pageSize={pageSize}
            total={total}
            onPageChange={setPage}
            onPageSizeChange={(nextSize) => {
              setPageSize(nextSize);
              setPage(1);
            }}
          />
        </>
      )}

      <JobDetailModal
        open={detailModalOpen}
        onOpenChange={handleCloseDetailModal}
        loading={detailLoading}
        jobDetail={detail}
      />
    </div>
  );
}
