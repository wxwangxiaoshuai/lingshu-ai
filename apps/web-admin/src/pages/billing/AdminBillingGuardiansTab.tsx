import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  formatCronZh,
  getJobDisplayName,
  JOB_QUEUE_LABELS,
  TenantIdSchema,
  type JobSchedulerDto,
} from '@lingshu/shared';
import {
  Button,
  DataTable,
  EmptyState,
  FormField,
  Modal,
  OpsEntityCell,
  OpsStateDot,
  PageSkeleton,
  SelectInput,
  Text,
  TextInput,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { handleAdminApiError } from '../../api-client';
import { adminJobsApi } from '../../api/jobs-api';
import { useAdminSession } from '../../session/admin-session';
import { hasPermission } from '@lingshu/shared/permissions';

/** 计费域相关守护任务（对齐原型「周期守护任务」归属） */
const BILLING_JOB_PREFIXES = [
  'subscription.',
  'credit.',
  'order.',
] as const;

function formatTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { hour12: false });
}

function isBillingGuardian(jobName: string): boolean {
  return BILLING_JOB_PREFIXES.some((prefix) => jobName.startsWith(prefix));
}

/** 订阅与计费 · 周期守护任务 Tab（对齐原型 billing/2） */
export function AdminBillingGuardiansTab() {
  const { user } = useAdminSession();
  const canManage = Boolean(user && hasPermission(user.role, 'admin.jobs.manage'));

  const [rows, setRows] = useState<readonly JobSchedulerDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draftKeyword, setDraftKeyword] = useState('');
  const [draftQueue, setDraftQueue] = useState('');
  const [keyword, setKeyword] = useState('');
  const [queueFilter, setQueueFilter] = useState('');

  const [target, setTarget] = useState<JobSchedulerDto | null>(null);
  const [batchSizeRaw, setBatchSizeRaw] = useState('');
  const [tenantIdRaw, setTenantIdRaw] = useState('');
  const [batchError, setBatchError] = useState<string | undefined>();
  const [tenantError, setTenantError] = useState<string | undefined>();
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await adminJobsApi.listSchedulers();
      const billing = list.filter((row) => isBillingGuardian(row.jobName));
      // 计费域无命中时回退展示全量守护任务，避免 job-worker 命名差异导致空白
      setRows(billing.length > 0 ? billing : list);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载周期守护任务失败');
      handleAdminApiError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const queueOptions = useMemo(() => {
    const values = [...new Set(rows.map((r) => r.queueName))];
    return [
      { value: '', label: '全部归属域' },
      ...values.map((q) => ({ value: q, label: JOB_QUEUE_LABELS[q] })),
    ];
  }, [rows]);

  const visible = useMemo(() => {
    const term = keyword.trim().toLowerCase();
    return rows.filter((row) => {
      if (queueFilter && row.queueName !== queueFilter) return false;
      if (!term) return true;
      const hay = `${getJobDisplayName(row.jobName)} ${row.jobName} ${row.description}`.toLowerCase();
      return hay.includes(term);
    });
  }, [rows, keyword, queueFilter]);

  const applyFilters = (event: FormEvent) => {
    event.preventDefault();
    setKeyword(draftKeyword);
    setQueueFilter(draftQueue);
  };

  const resetFilters = () => {
    setDraftKeyword('');
    setDraftQueue('');
    setKeyword('');
    setQueueFilter('');
  };

  const openTrigger = (row: JobSchedulerDto) => {
    setTarget(row);
    setBatchSizeRaw('');
    setTenantIdRaw('');
    setBatchError(undefined);
    setTenantError(undefined);
  };

  const closeTrigger = () => setTarget(null);

  const submitTrigger = async () => {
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
        setTenantError('租户 ID 格式不正确');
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
      toast.success(`已触发守护任务（任务 ID：${res.jobId}）`);
      closeTrigger();
      void load();
    } catch (err) {
      handleAdminApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const columns: readonly DataTableColumn<JobSchedulerDto>[] = [
    {
      key: 'name',
      header: '任务名称',
      sticky: 'left',
      cell: (row) => (
        <OpsEntityCell
          markName={getJobDisplayName(row.jobName)}
          showMark={false}
          name={getJobDisplayName(row.jobName)}
          sub={row.jobName}
        />
      ),
    },
    {
      key: 'cron',
      header: '执行周期',
      cell: (row) => (
        <Text size="label">{formatCronZh(row.pattern)}</Text>
      ),
    },
    {
      key: 'domain',
      header: '归属域',
      cell: (row) => <Text size="label">{JOB_QUEUE_LABELS[row.queueName]}</Text>,
    },
    {
      key: 'next',
      header: '下次执行',
      cell: (row) => (
        <Text size="label" mono tone="muted">
          {formatTime(row.nextRunAt)}
        </Text>
      ),
    },
    {
      key: 'status',
      header: '状态',
      cell: () => <OpsStateDot tone="ok">运行中</OpsStateDot>,
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      align: 'right',
      cell: (row) =>
        canManage ? (
          <div className="admin-ops-acts">
            <Button type="button" variant="text" size="sm" onClick={() => openTrigger(row)}>
              手动触发
            </Button>
          </div>
        ) : (
          <Text size="label" tone="muted">
            —
          </Text>
        ),
    },
  ];

  return (
    <section className="admin-ops-panel">
      <div className="admin-ops-panel-head">
        <h2>
          周期守护任务 <small>· {loading ? '…' : visible.length}</small>
        </h2>
      </div>

      <form className="admin-ops-query" onSubmit={applyFilters} onReset={resetFilters}>
        <div className="admin-ops-search">
          <TextInput
            aria-label="编码或名称"
            placeholder="编码或名称…"
            value={draftKeyword}
            onChange={(e) => setDraftKeyword(e.target.value)}
          />
        </div>
        <div className="admin-ops-filter">
          <SelectInput
            aria-label="归属域"
            value={draftQueue}
            onValueChange={setDraftQueue}
            options={queueOptions}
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
        <PageSkeleton variant="table" label="正在加载周期守护任务" />
      ) : error ? (
        <EmptyState
          title="加载失败"
          description={error}
          action={
            <Button type="button" size="sm" variant="primary" onClick={() => void load()}>
              重新加载
            </Button>
          }
        />
      ) : visible.length === 0 ? (
        <EmptyState
          title="暂无匹配的守护任务"
          description={keyword || queueFilter ? '未找到匹配结果，请调整筛选条件。' : '当前暂无计费域周期守护任务。'}
        />
      ) : (
        <DataTable
          label="周期守护任务列表"
          columns={columns}
          rows={visible}
          getRowKey={(r) => r.schedulerId}
        />
      )}

      <Modal
        open={target !== null}
        onOpenChange={(open) => {
          if (!open) closeTrigger();
        }}
        size="md"
        title={target ? `手动触发「${getJobDisplayName(target.jobName)}」` : '手动触发'}
        footer={
          <div className="admin-ops-end-ops" style={{ marginTop: 0 }}>
            <Button type="button" variant="secondary" onClick={closeTrigger} disabled={submitting}>
              取消
            </Button>
            <Button type="button" variant="primary" loading={submitting} onClick={() => void submitTrigger()}>
              确认手动触发
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <FormField label="单批处理条数（可选）" error={batchError}>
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
          <FormField label="限定租户（可选）" error={tenantError}>
            {(c) => (
              <TextInput
                {...c}
                autoComplete="off"
                spellCheck={false}
                placeholder="例如：tn_…"
                value={tenantIdRaw}
                onChange={(e) => setTenantIdRaw(e.target.value)}
              />
            )}
          </FormField>
        </div>
      </Modal>
    </section>
  );
}
