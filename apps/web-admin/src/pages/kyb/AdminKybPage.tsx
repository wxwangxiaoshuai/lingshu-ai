import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import type { KybStatus } from '@lingshu/shared';
import {
  Button,
  DataTable,
  EmptyState,
  OpsEntityCell,
  OpsStateDot,
  PageContainer,
  PageSkeleton,
  Pagination,
  SelectInput,
  Text,
  TextInput,
  type DataTableColumn,
} from '@lingshu/ui';
import { handleAdminApiError } from '../../api-client';
import { adminKybApi, type AdminKybRecord } from '../../api/kyb-api';
import { AdminApiErrorPage } from '../AdminApiErrorPage';
import {
  ADMIN_KYB_STATUS_LABEL,
  formatDateTime,
  kybOpsTone,
} from './kyb-labels';

const DEFAULT_PAGE_SIZE = 10;

interface DraftFilters {
  readonly keyword: string;
  readonly status: '' | KybStatus;
}

const EMPTY_FILTERS: DraftFilters = { keyword: '', status: '' };

const STATUS_OPTIONS = [
  { value: '', label: '全部状态' },
  ...(Object.keys(ADMIN_KYB_STATUS_LABEL) as KybStatus[])
    .filter((status) => status !== 'UNSUBMITTED')
    .map((status) => ({ value: status, label: ADMIN_KYB_STATUS_LABEL[status] })),
];

/** 关键词同时覆盖企业名称与信用代码：纯字母数字长串按信用代码查 */
function resolveKeyword(keyword: string): { companyName?: string; creditCode?: string } {
  const term = keyword.trim();
  if (!term) return {};
  if (/^[0-9A-Za-z]{10,}$/.test(term)) return { creditCode: term };
  return { companyName: term };
}

/** 管理端企业认证队列：对齐原型 admin-ops `#kyb` 面板 / 待复审提示 / 查询条 */
export function AdminKybPage() {
  const navigate = useNavigate();
  const [draft, setDraft] = useState<DraftFilters>(EMPTY_FILTERS);
  const [applied, setApplied] = useState<DraftFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [rows, setRows] = useState<readonly AdminKybRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [pendingTotal, setPendingTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const resolved = resolveKeyword(applied.keyword);
      const result = await adminKybApi.list({
        page,
        pageSize,
        status: applied.status || undefined,
        companyName: resolved.companyName,
        creditCode: resolved.creditCode,
      });
      setRows(result.items);
      setTotal(result.pagination.total);

      const pendingRes = await adminKybApi.list({
        page: 1,
        pageSize: 1,
        status: 'MANUAL_REVIEW_PENDING',
      });
      setPendingTotal(pendingRes.pagination.total);
    } catch (err) {
      handleAdminApiError(err, { onFallback: (message) => setError(message) });
    } finally {
      setLoading(false);
    }
  }, [applied, page, pageSize]);

  useEffect(() => {
    void load();
  }, [load]);

  const openDetail = (row: AdminKybRecord) => {
    void navigate(`/kyb/${encodeURIComponent(row.id)}`);
  };

  const columns: readonly DataTableColumn<AdminKybRecord>[] = [
    {
      key: 'company',
      header: '企业名称',
      sticky: 'left',
      cell: (row) => (
        <OpsEntityCell
          markName={row.companyName}
          showMark={false}
          name={
            <Button type="button" variant="link" onClick={() => openDetail(row)}>
              {row.companyName}
            </Button>
          }
          sub={row.id}
        />
      ),
    },
    {
      key: 'credit',
      header: '统一社会信用代码',
      cell: (row) => (
        <Text size="label" mono>
          {row.creditCode}
        </Text>
      ),
    },
    {
      key: 'status',
      header: '状态',
      cell: (row) => (
        <OpsStateDot tone={kybOpsTone(row.status)}>
          {ADMIN_KYB_STATUS_LABEL[row.status]}
        </OpsStateDot>
      ),
    },
    {
      key: 'attempts',
      header: '剩余免费核验',
      numeric: true,
      cell: (row) => (
        <Text size="label" mono>
          {row.remainingFreeAttempts} 次
        </Text>
      ),
    },
    {
      key: 'created',
      header: '提交时间',
      cell: (row) => (
        <Text size="label" mono tone="muted">
          {formatDateTime(row.createdAt)}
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
          <Button type="button" variant="text" size="sm" onClick={() => openDetail(row)}>
            {row.status === 'MANUAL_REVIEW_PENDING' ? '审核处理' : '查看详情'}
          </Button>
        </div>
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

  const viewPendingOnly = () => {
    const next: DraftFilters = { keyword: '', status: 'MANUAL_REVIEW_PENDING' };
    setDraft(next);
    setApplied(next);
    setPage(1);
  };

  return (
    <PageContainer
      title="企业认证"
      description="核对企业资料，处理人工复审与认证撤销。"
      width="workspace"
    >
      <div className="admin-ops">
        <div className="admin-ops-note" role="status">
          待复审 {pendingTotal} 家
          <Button
            type="button"
            variant="text"
            size="sm"
            className="admin-ops-note-act"
            onClick={viewPendingOnly}
          >
            只看待复审
          </Button>
        </div>

        <section className="admin-ops-panel">
          <div className="admin-ops-panel-head">
            <h2>
              认证队列 <small>· {loading ? '…' : total}</small>
            </h2>
          </div>

          <form className="admin-ops-query" onSubmit={search} onReset={reset}>
            <div className="admin-ops-search">
              <TextInput
                aria-label="企业名称或信用代码"
                placeholder="企业名称或信用代码"
                value={draft.keyword}
                onChange={(event) => setDraft({ ...draft, keyword: event.target.value })}
              />
            </div>
            <div className="admin-ops-filter">
              <SelectInput
                aria-label="状态"
                value={draft.status}
                options={STATUS_OPTIONS}
                onValueChange={(value) =>
                  setDraft({ ...draft, status: value as DraftFilters['status'] })
                }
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
            <PageSkeleton variant="table" label="正在加载认证队列" />
          ) : error ? (
            <AdminApiErrorPage
              error={new Error(error)}
              isFetching={false}
              onRetry={() => void load()}
            />
          ) : rows.length === 0 ? (
            <EmptyState
              title="暂无匹配的认证记录"
              description={
                applied.keyword || applied.status
                  ? '未找到匹配结果，请调整筛选条件。'
                  : '当前暂无认证队列记录。'
              }
            />
          ) : (
            <DataTable
              label="企业认证列表"
              columns={columns}
              rows={rows}
              getRowKey={(row) => row.id}
            />
          )}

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
        </section>
      </div>
    </PageContainer>
  );
}
