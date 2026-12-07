import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import type { KybStatus } from '@lingshu/shared';
import {
  Button,
  Card,
  DataTable,
  FormField,
  PageContainer,
  Pagination,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Text,
  TextInput,
  type DataTableColumn,
} from '@lingshu/ui';
import { handleAdminApiError } from '../../api-client';
import { adminKybApi, type AdminKybRecord } from '../../api/kyb-api';
import { formatDateTime, KYB_STATUS_LABEL, KYB_STATUS_TONE } from './kyb-labels';

const DEFAULT_PAGE_SIZE = 10;
type Queue = 'pending' | 'all';

interface DraftFilters {
  readonly tenantId: string;
  readonly companyName: string;
  readonly creditCode: string;
  readonly status: '' | KybStatus;
}

const EMPTY_FILTERS: DraftFilters = { tenantId: '', companyName: '', creditCode: '', status: '' };

const STATUS_OPTIONS = [
  { value: '', label: '全部状态' },
  ...(Object.keys(KYB_STATUS_LABEL) as KybStatus[]).map((status) => ({ value: status, label: KYB_STATUS_LABEL[status] })),
];

/** 管理端企业认证工作台。筛选要点「查询」才发请求，待复审数量用分页 total。 */
export function AdminKybPage() {
  const navigate = useNavigate();
  const [queue, setQueue] = useState<Queue>('pending');
  const [draft, setDraft] = useState<DraftFilters>(EMPTY_FILTERS);
  const [applied, setApplied] = useState<DraftFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [rows, setRows] = useState<readonly AdminKybRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [pendingTotal, setPendingTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (syncPending = false) => {
    setLoading(true);
    setError(null);
    try {
      const status = queue === 'pending' ? 'MANUAL_REVIEW_PENDING' : applied.status || undefined;
      const result = await adminKybApi.list({
        page,
        pageSize,
        status,
        tenantId: applied.tenantId,
        companyName: applied.companyName,
        creditCode: applied.creditCode,
      });
      setRows(result.items);
      setTotal(result.pagination.total);
      if (queue === 'pending') {
        setPendingTotal(result.pagination.total);
      } else if (syncPending) {
        const pendingRes = await adminKybApi.list({ page: 1, pageSize: 1, status: 'MANUAL_REVIEW_PENDING' });
        setPendingTotal(pendingRes.pagination.total);
      }
    } catch (err) {
      handleAdminApiError(err, { onFallback: (message) => setError(message) });
    } finally {
      setLoading(false);
    }
  }, [applied, page, pageSize, queue]);

  useEffect(() => {
    void load();
  }, [load]);

  const columns: readonly DataTableColumn<AdminKybRecord>[] = [
    {
      key: 'company',
      header: '企业名称',
      cell: (row) => (
        <Button type="button" variant="link" onClick={() => void navigate(`/kyb/${encodeURIComponent(row.id)}`)}>
          {row.companyName}
        </Button>
      ),
    },
    { key: 'credit', header: '统一社会信用代码', cell: (row) => <Text mono>{row.creditCode}</Text> },
    {
      key: 'status',
      header: '状态',
      cell: (row) => <StatusBadge tone={KYB_STATUS_TONE[row.status]}>{KYB_STATUS_LABEL[row.status]}</StatusBadge>,
    },
    {
      key: 'attempts',
      header: '剩余免费核验',
      numeric: true,
      cell: (row) => <Text mono>{String(row.remainingFreeAttempts)}</Text>,
    },
    { key: 'created', header: '提交时间', cell: (row) => <Text mono tone="muted">{formatDateTime(row.createdAt)}</Text> },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      sticky: 'right',
      cell: (row) => (
        <Button
          type="button"
          variant={row.status === 'MANUAL_REVIEW_PENDING' ? 'primary' : 'text'}
          size="sm"
          onClick={() => void navigate(`/kyb/${encodeURIComponent(row.id)}`)}
        >
          {row.status === 'MANUAL_REVIEW_PENDING' ? '审核处理' : '查看详情'}
        </Button>
      ),
    },
  ];

  const search = (event: FormEvent) => {
    event.preventDefault();
    setPage(1);
    setApplied(draft);
  };

  const reset = () => {
    setDraft(EMPTY_FILTERS);
    setApplied(EMPTY_FILTERS);
    setPage(1);
  };

  return (
    <PageContainer title="企业认证" description="检索认证档案，处理人工复审与合规撤销">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl
            aria-label="认证队列"
            value={queue}
            onValueChange={(value) => {
              setQueue(value);
              setPage(1);
            }}
            options={[
              { value: 'pending', label: `待复审 ${pendingTotal}` },
              { value: 'all', label: '全部' },
            ]}
          />
          <Text size="label" tone="muted">
            共 <Text mono weight="semibold">{total}</Text> 条认证记录
          </Text>
        </div>

        <Card padding="md">
          <form className="flex flex-wrap items-end gap-3" onSubmit={search}>
            <div className="min-w-[180px] flex-1">
              <FormField label="租户">
                {(control) => (
                  <TextInput
                    {...control}
                    name="tenantId"
                    autoComplete="off"
                    placeholder="输入租户 ID…"
                    value={draft.tenantId}
                    onChange={(event) => setDraft({ ...draft, tenantId: event.target.value })}
                  />
                )}
              </FormField>
            </div>
            <div className="min-w-[180px] flex-1">
              <FormField label="企业名称">
                {(control) => (
                  <TextInput
                    {...control}
                    name="companyName"
                    autoComplete="organization"
                    placeholder="输入企业名称…"
                    value={draft.companyName}
                    onChange={(event) => setDraft({ ...draft, companyName: event.target.value })}
                  />
                )}
              </FormField>
            </div>
            <div className="min-w-[180px] flex-1">
              <FormField label="信用代码">
                {(control) => (
                  <TextInput
                    {...control}
                    name="creditCode"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="输入信用代码…"
                    value={draft.creditCode}
                    onChange={(event) => setDraft({ ...draft, creditCode: event.target.value })}
                  />
                )}
              </FormField>
            </div>
            {queue === 'all' ? (
              <div className="min-w-[150px]">
                <FormField label="状态">
                  {(control) => (
                    <SelectInput
                      id={control.id}
                      aria-label="状态"
                      value={draft.status}
                      options={STATUS_OPTIONS}
                      onValueChange={(value) => setDraft({ ...draft, status: value as DraftFilters['status'] })}
                    />
                  )}
                </FormField>
              </div>
            ) : null}
            <div className="flex shrink-0 items-center gap-2">
              <Button type="submit" variant="primary">查询</Button>
              <Button type="button" variant="secondary" onClick={reset}>重置</Button>
            </div>
          </form>
        </Card>

        <DataTable
          label="企业认证列表"
          columns={columns}
          rows={rows}
          getRowKey={(row) => row.id}
          loading={loading}
          error={error ?? undefined}
          onRetry={() => void load()}
          emptyText="没有符合条件的认证档案"
        />
        <Pagination
          page={page}
          pageSize={pageSize}
          total={total}
          onPageChange={setPage}
          onPageSizeChange={(next) => {
            setPageSize(next);
            setPage(1);
          }}
          aria-label="认证列表分页"
        />
      </div>
    </PageContainer>
  );
}
