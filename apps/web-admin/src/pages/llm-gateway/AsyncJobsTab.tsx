import { useCallback, useEffect, useState } from 'react';
import {
  MODEL_ASYNC_CAPABILITY_FAMILY_LABELS,
  MODEL_ASYNC_JOB_STATUS_LABELS,
  type ModelAsyncCapabilityFamily,
  type ModelAsyncJobStatus,
} from '@lingshu/shared/model-runtime';
import { microsToYuanString } from '@lingshu/shared/money';
import {
  Button,
  DataTable,
  InlineCallout,
  Modal,
  Pagination,
  SelectInput,
  StatusBadge,
  Tag,
  Text,
  TextInput,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { adminModelGatewayApi, type AdminAsyncJobDto } from '../../api/model-gateway-api';
import { AsyncJobDetailDrawer } from './AsyncJobDetailDrawer';

export interface AsyncJobsTabProps {
  readonly initialActiveOnly?: boolean;
  readonly initialJobId?: string | null;
  readonly onGoToProviders?: () => void;
  readonly onActiveCountChange?: (count: number) => void;
}

const DEFAULT_PAGE_SIZE = 10;

const STATUS_OPTIONS = [
  { value: '__all__', label: '全部状态' },
  { value: '__active__', label: '仅看在途任务' },
  { value: 'QUEUED', label: MODEL_ASYNC_JOB_STATUS_LABELS.QUEUED },
  { value: 'RUNNING', label: MODEL_ASYNC_JOB_STATUS_LABELS.RUNNING },
  { value: 'TRANSFERRING', label: MODEL_ASYNC_JOB_STATUS_LABELS.TRANSFERRING },
  { value: 'SUCCEEDED', label: MODEL_ASYNC_JOB_STATUS_LABELS.SUCCEEDED },
  { value: 'FAILED', label: MODEL_ASYNC_JOB_STATUS_LABELS.FAILED },
  { value: 'TIMEOUT', label: MODEL_ASYNC_JOB_STATUS_LABELS.TIMEOUT },
  { value: 'CANCELLED', label: MODEL_ASYNC_JOB_STATUS_LABELS.CANCELLED },
];

const CAPABILITY_OPTIONS = [
  { value: '__all__', label: '全部能力类型' },
  { value: 'media.image_gen', label: MODEL_ASYNC_CAPABILITY_FAMILY_LABELS['media.image_gen'] },
  { value: 'media.video_gen', label: MODEL_ASYNC_CAPABILITY_FAMILY_LABELS['media.video_gen'] },
  { value: 'speech.asr', label: MODEL_ASYNC_CAPABILITY_FAMILY_LABELS['speech.asr'] },
  { value: 'speech.tts', label: MODEL_ASYNC_CAPABILITY_FAMILY_LABELS['speech.tts'] },
];

function isNonTerminal(status: ModelAsyncJobStatus): boolean {
  return status === 'PENDING' || status === 'QUEUED' || status === 'RUNNING' || status === 'TRANSFERRING';
}

function formatMultiplier(bps: number): string {
  return `${(bps / 10_000).toFixed(2).replace(/\.?0+$/, '')}x`;
}

/** Tab 2：异步任务监控、COS 成品验视、重试与人工释放预扣 */
export function AsyncJobsTab({
  initialActiveOnly = false,
  initialJobId = null,
  onGoToProviders,
  onActiveCountChange,
}: AsyncJobsTabProps) {
  const [statusFilter, setStatusFilter] = useState<string>(initialActiveOnly ? '__active__' : '__all__');
  const [capFilter, setCapFilter] = useState<string>('__all__');
  const [tenantFilter, setTenantFilter] = useState('');
  const [jobIdFilter, setJobIdFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);

  const [items, setItems] = useState<readonly AdminAsyncJobDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [detailJobId, setDetailJobId] = useState<string | null>(initialJobId);
  const [releaseTarget, setReleaseTarget] = useState<AdminAsyncJobDto | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  useEffect(() => {
    if (initialActiveOnly) setStatusFilter('__active__');
  }, [initialActiveOnly]);

  useEffect(() => {
    if (initialJobId) setDetailJobId(initialJobId);
  }, [initialJobId]);

  const loadJobs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await adminModelGatewayApi.listAsyncJobs({
        page,
        pageSize,
        activeOnly: statusFilter === '__active__' ? true : undefined,
        status:
          statusFilter !== '__all__' && statusFilter !== '__active__'
            ? (statusFilter as ModelAsyncJobStatus)
            : undefined,
        capabilityFamily: capFilter === '__all__' ? undefined : (capFilter as ModelAsyncCapabilityFamily),
        tenantId: tenantFilter.trim() || undefined,
        jobId: jobIdFilter.trim() || undefined,
      });
      setItems(res.items);
      setTotal(res.pagination.total);
      if (statusFilter === '__active__') {
        onActiveCountChange?.(res.pagination.total);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载异步模型任务列表失败');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, statusFilter, capFilter, tenantFilter, jobIdFilter, onActiveCountChange]);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  async function handleRetry(job: AdminAsyncJobDto) {
    setActionBusy(true);
    try {
      const created = await adminModelGatewayApi.retryAsyncJob(job.jobId);
      toast.success(`已重新发起任务，新作业号：${created.jobId}`);
      await loadJobs();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '重新发起任务失败');
    } finally {
      setActionBusy(false);
    }
  }

  async function handleConfirmReleaseHold() {
    if (!releaseTarget) return;
    setActionBusy(true);
    try {
      await adminModelGatewayApi.releaseAsyncJobHold(releaseTarget.jobId);
      toast.success('已释放预扣积分并取消该任务');
      setReleaseTarget(null);
      await loadJobs();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '释放预扣失败');
    } finally {
      setActionBusy(false);
    }
  }

  const columns: DataTableColumn<AdminAsyncJobDto>[] = [
    {
      key: 'jobId',
      header: '作业号',
      cell: (r) => <Text size="label" mono>{r.jobId}</Text>,
    },
    {
      key: 'capability',
      header: '能力类型',
      cell: (r) => <Tag tone="blue">{MODEL_ASYNC_CAPABILITY_FAMILY_LABELS[r.capabilityFamily]}</Tag>,
    },
    {
      key: 'model',
      header: '执行模型',
      cell: (r) => (
        <div className="space-y-0.5">
          <div>
            <Text size="label">
              {r.modelDisplayName
                ? r.modelArchived
                  ? `${r.modelDisplayName}（已归档）`
                  : r.modelDisplayName
                : r.modelKey ?? '待锁定'}
            </Text>
          </div>
          {r.modelKey ? (
            <div>
              <Text size="label" tone="muted" mono>
                {r.modelKey}
              </Text>
            </div>
          ) : null}
        </div>
      ),
    },
    {
      key: 'tenantId',
      header: '所属租户',
      cell: (r) => (
        <div className="space-y-0.5">
          <div>
            <Text size="label">{r.tenantName ?? r.tenantId}</Text>
          </div>
          <div>
            <Text size="label" tone="muted" mono>
              {r.tenantId}
            </Text>
          </div>
        </div>
      ),
    },
    {
      key: 'status',
      header: '状态',
      cell: (r) => {
        const tone =
          r.status === 'SUCCEEDED'
            ? 'green'
            : r.status === 'FAILED' || r.status === 'TIMEOUT'
              ? 'red'
              : r.status === 'CANCELLED'
                ? 'gray'
                : 'blue';
        return <StatusBadge tone={tone}>{MODEL_ASYNC_JOB_STATUS_LABELS[r.status]}</StatusBadge>;
      },
    },
    {
      key: 'spec',
      header: '倍率 / 轮询',
      numeric: true,
      cell: (r) => (
        <Text size="label" mono>
          {formatMultiplier(r.billingMultiplierBps)} · {r.pollCount} 次
        </Text>
      ),
    },
    {
      key: 'cost',
      header: '积分 / 成本',
      numeric: true,
      cell: (r) => {
        // 在途任务只展示预扣积分，完结后才显示实扣点与采购成本（对齐 gateway.html）
        if (isNonTerminal(r.status)) {
          const hold = r.billingSummary?.estimatedPoints ?? 0;
          return (
            <Text size="label" mono>
              {hold > 0 ? `预扣 ${hold.toLocaleString()} 点` : '—'}
            </Text>
          );
        }
        return (
          <Text size="label" mono>
            {(r.billingSummary?.chargedPoints ?? 0).toLocaleString()} 点 / ¥
            {microsToYuanString(r.billingSummary?.costCnyMicros ?? 0)}
          </Text>
        );
      },
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (r) => (
        <div className="flex items-center gap-1">
          <Button type="button" variant="text" size="sm" onClick={() => setDetailJobId(r.jobId)}>
            查看详情
          </Button>
          {r.status === 'FAILED' || r.status === 'TIMEOUT' ? (
            <Button
              type="button"
              variant="text"
              size="sm"
              disabled={actionBusy}
              onClick={() => void handleRetry(r)}
            >
              重新发起
            </Button>
          ) : null}
          {isNonTerminal(r.status) ? (
            <Button
              type="button"
              variant="text"
              size="sm"
              disabled={actionBusy}
              onClick={() => setReleaseTarget(r)}
            >
              释放预扣
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div className="gw-stage">
      <div className="gw-tools">
        <div className="w-40">
          <SelectInput
            aria-label="按异步状态筛选"
            value={statusFilter}
            onValueChange={(v) => {
              setStatusFilter(v);
              setPage(1);
            }}
            options={STATUS_OPTIONS}
          />
        </div>
        <div className="w-40">
          <SelectInput
            aria-label="按能力类型筛选"
            value={capFilter}
            onValueChange={(v) => {
              setCapFilter(v);
              setPage(1);
            }}
            options={CAPABILITY_OPTIONS}
          />
        </div>
        <div className="w-48">
          <TextInput
            name="tenantIdFilter"
            autoComplete="off"
            spellCheck={false}
            aria-label="按租户编号搜索"
            placeholder="租户编号"
            value={tenantFilter}
            onChange={(e) => {
              setTenantFilter(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <div className="w-52">
          <TextInput
            name="jobIdFilter"
            autoComplete="off"
            spellCheck={false}
            aria-label="按作业号搜索"
            placeholder="作业号或上游任务号"
            value={jobIdFilter}
            onChange={(e) => {
              setJobIdFilter(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <div className="gw-tools-grow">
          <Button type="button" variant="secondary" size="sm" onClick={() => void loadJobs()}>
            刷新
          </Button>
        </div>
      </div>

      {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

      <section className="gw-panel gw-sticky-actions space-y-4">
        {!loading && items.length === 0 ? (
          <div className="gw-zero">
            暂无异步模型任务
            {onGoToProviders ? (
              <div className="gw-zero-actions">
                <Button type="button" variant="primary" onClick={onGoToProviders}>
                  前往渠道与模型试跑
                </Button>
              </div>
            ) : null}
          </div>
        ) : (
          <>
            <DataTable
              label="异步模型任务表"
              columns={columns}
              rows={items}
              getRowKey={(r) => r.jobId}
              loading={loading}
              emptyText="暂无符合条件的异步模型任务"
            />
            {total > 0 ? (
              <Pagination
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
          </>
        )}
      </section>

      <AsyncJobDetailDrawer jobId={detailJobId} onClose={() => setDetailJobId(null)} />

      <Modal
        open={Boolean(releaseTarget)}
        onOpenChange={(open) => {
          if (!open) setReleaseTarget(null);
        }}
        title="确认释放预扣积分"
        footer={
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setReleaseTarget(null)}>
              取消
            </Button>
            <Button
              type="button"
              variant="danger"
              loading={actionBusy}
              onClick={() => void handleConfirmReleaseHold()}
            >
              确认释放预扣
            </Button>
          </div>
        }
      >
        <Text size="body">
          释放后该任务将标记为已取消，冻结的{' '}
          <Text mono weight="semibold">
            {(releaseTarget?.billingSummary?.estimatedPoints ?? 0).toLocaleString()}
          </Text>{' '}
          积分将立即退回租户账户。请确认上游任务已终止或不会产生计费。
        </Text>
      </Modal>
    </div>
  );
}
