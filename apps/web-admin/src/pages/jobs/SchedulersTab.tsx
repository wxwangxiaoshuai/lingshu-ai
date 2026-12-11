import { useCallback, useEffect, useRef, useState } from 'react';
import {
  formatCronZh,
  getJobDisplayName,
  JOB_QUEUE_LABELS,
  TenantIdSchema,
  type JobQueueName,
  type JobSchedulerDto,
} from '@lingshu/shared';
import {
  Button,
  DataTable,
  EmptyState,
  FormField,
  Modal,
  Text,
  TextInput,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { handleAdminApiError } from '../../api-client';
import { adminJobsApi } from '../../api/jobs-api';

function formatTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { hour12: false });
}

export interface SchedulersTabProps {
  readonly canManageJobs: boolean;
  readonly refreshTick: number;
  readonly onTriggered: (queueName: JobQueueName) => void;
  readonly onOverlayOpenChange: (open: boolean) => void;
}

export function SchedulersTab({
  canManageJobs,
  refreshTick,
  onTriggered,
  onOverlayOpenChange,
}: SchedulersTabProps) {
  const [rows, setRows] = useState<readonly JobSchedulerDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const [target, setTarget] = useState<JobSchedulerDto | null>(null);
  const [batchSizeRaw, setBatchSizeRaw] = useState('');
  const [tenantIdRaw, setTenantIdRaw] = useState('');
  const [batchError, setBatchError] = useState<string | undefined>();
  const [tenantError, setTenantError] = useState<string | undefined>();
  const [submitting, setSubmitting] = useState(false);

  const hasLoadedRef = useRef(false);
  const prevRefreshTickRef = useRef(refreshTick);

  const loadSchedulers = useCallback(async (silent = false) => {
    if (!silent || !hasLoadedRef.current) {
      setLoading(true);
      setError(undefined);
    }
    try {
      const list = await adminJobsApi.listSchedulers();
      setRows(list);
      hasLoadedRef.current = true;
      setError(undefined);
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : '加载定时守护任务失败');
        handleAdminApiError(err);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const isTickRefresh = refreshTick !== prevRefreshTickRef.current;
    prevRefreshTickRef.current = refreshTick;
    void loadSchedulers(isTickRefresh);
  }, [loadSchedulers, refreshTick]);

  const openTriggerModal = (row: JobSchedulerDto) => {
    setTarget(row);
    setBatchSizeRaw('');
    setTenantIdRaw('');
    setBatchError(undefined);
    setTenantError(undefined);
    onOverlayOpenChange(true);
  };

  const closeModal = () => {
    setTarget(null);
    onOverlayOpenChange(false);
  };

  const handleSubmitTrigger = async () => {
    if (!target) return;
    let batchSize: number | undefined;
    let tenantId: string | undefined;
    let hasError = false;

    const trimmedBatch = batchSizeRaw.trim();
    if (trimmedBatch !== '') {
      const parsed = Number(trimmedBatch);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) {
        setBatchError('单批数量须为 1–500 之间的整数');
        hasError = true;
      } else {
        setBatchError(undefined);
        batchSize = parsed;
      }
    } else {
      setBatchError(undefined);
    }

    const trimmedTenant = tenantIdRaw.trim();
    if (trimmedTenant !== '') {
      const checked = TenantIdSchema.safeParse(trimmedTenant);
      if (!checked.success) {
        setTenantError('租户 ID 格式不正确（示例：tn_xxxxxxxx）');
        hasError = true;
      } else {
        setTenantError(undefined);
        tenantId = checked.data;
      }
    } else {
      setTenantError(undefined);
    }

    if (hasError) return;

    setSubmitting(true);
    try {
      const res = await adminJobsApi.triggerScheduler(target.jobName, {
        ...(batchSize !== undefined ? { batchSize } : {}),
        ...(tenantId !== undefined ? { tenantId } : {}),
      });
      toast.success(`已触发守护任务（任务 ID：${res.jobId} · TraceId：${res.traceId}）`, {
        action: {
          label: '查看任务',
          onClick: () => onTriggered(res.queueName),
        },
      });
      closeModal();
    } catch (err) {
      handleAdminApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const columns: readonly DataTableColumn<JobSchedulerDto>[] = [
    {
      key: 'name',
      header: '守护任务',
      sticky: 'left',
      cell: (row) => (
        <div className="space-y-0.5">
          <Text as="div" size="body" weight="medium">
            {getJobDisplayName(row.jobName)}
          </Text>
          <Text as="div" size="label" tone="muted">
            {row.description}
          </Text>
        </div>
      ),
    },
    {
      key: 'queue',
      header: '所属队列',
      cell: (row) => <Text size="label">{JOB_QUEUE_LABELS[row.queueName]}</Text>,
    },
    {
      key: 'cron',
      header: '调度周期（东八区）',
      cell: (row) => (
        <div className="space-y-0.5">
          <Text as="div" size="body">
            {formatCronZh(row.pattern)}
          </Text>
          <Text as="div" size="label" mono tone="muted">
            {row.pattern} · {row.tz}
          </Text>
        </div>
      ),
    },
    {
      key: 'nextRunAt',
      header: '下次执行时间',
      cell: (row) => (
        <Text size="label" mono tone="muted">
          {formatTime(row.nextRunAt)}
        </Text>
      ),
    },
    {
      key: 'iterationCount',
      header: '已执行次数',
      numeric: true,
      cell: (row) => (
        <Text size="label" mono>
          {String(row.iterationCount)}
        </Text>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      align: 'right',
      cell: (row) =>
        canManageJobs ? (
          <Button type="button" variant="text" size="sm" onClick={() => openTriggerModal(row)}>
            手动触发
          </Button>
        ) : (
          <Text size="label" tone="muted">
            仅只读
          </Text>
        ),
    },
  ];

  return (
    <div className="space-y-4">
      {!loading && !error && rows.length === 0 ? (
        <EmptyState
          title="暂未注册定时守护任务"
          description="请确认后台任务执行节点已启动并完成周期调度注册。"
        />
      ) : (
        <DataTable
          label="定时守护任务列表"
          columns={columns}
          rows={rows}
          getRowKey={(r) => r.schedulerId}
          loading={loading}
          error={error}
          onRetry={() => void loadSchedulers()}
        />
      )}

      <Modal
        open={target !== null}
        onOpenChange={(open) => {
          if (!open) closeModal();
        }}
        size="md"
        title={target ? `手动触发「${getJobDisplayName(target.jobName)}」` : '手动触发守护任务'}
        description="任务将立即投递至对应业务队列异步执行，以下参数均为可选。"
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="secondary" onClick={closeModal} disabled={submitting}>
              取消
            </Button>
            <Button type="button" variant="primary" loading={submitting} onClick={() => void handleSubmitTrigger()}>
              立即触发
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <FormField
            label="单批处理条数（可选）"
            description="留空则使用默认批次大小，填写范围 1–500"
            error={batchError}
          >
            {(c) => (
              <TextInput
                {...c}
                inputMode="numeric"
                placeholder="例如：100"
                value={batchSizeRaw}
                onChange={(e) => setBatchSizeRaw(e.target.value)}
              />
            )}
          </FormField>

          <FormField
            label="限定租户 ID（可选）"
            description="仅需针对单个租户补跑时填写，留空表示全平台范围"
            error={tenantError}
          >
            {(c) => (
              <TextInput
                {...c}
                autoComplete="off"
                spellCheck={false}
                placeholder="例如：tn_01j…"
                value={tenantIdRaw}
                onChange={(e) => setTenantIdRaw(e.target.value)}
              />
            )}
          </FormField>
        </div>
      </Modal>
    </div>
  );
}
