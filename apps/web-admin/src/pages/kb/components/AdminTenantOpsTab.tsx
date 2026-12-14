import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import type {
  AdminKbTenantsOverviewDto,
  AdminTenantKbDocItem,
  KbDocumentStatus,
  KbId,
} from '@lingshu/shared';
import { KB_DOCUMENT_STATUS_LABELS, KB_SOURCE_TYPE_LABELS } from '@lingshu/shared/kb-labels';
import {
  Button,
  DataTable,
  InlineCallout,
  OpsStatsStrip,
  Pagination,
  SelectInput,
  StatusBadge,
  Tag,
  Text,
  TextInput,
  Tooltip,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { adminKbApi } from '../../../api/kb-api';
import {
  canRetryAdminDoc,
  formatBytes,
  formatDateTime,
  getAdminDocStatusTone,
  isAdminDocProcessing,
  resolveTenantDisplayName,
  useAdminSilentPolling,
} from '../kb-admin-helpers';
import { AdminReindexDrawer } from './AdminReindexDrawer';

interface AdminTenantOpsTabProps {
  readonly canManage: boolean;
}

const PAGE_SIZE = 20;

const STATUS_OPTIONS = [
  { value: 'ALL', label: '全部状态' },
  { value: 'FAILED', label: KB_DOCUMENT_STATUS_LABELS.FAILED },
  { value: 'REJECTED_UNSAFE', label: KB_DOCUMENT_STATUS_LABELS.REJECTED_UNSAFE },
  { value: 'QUEUED', label: KB_DOCUMENT_STATUS_LABELS.QUEUED },
  { value: 'PARSING', label: KB_DOCUMENT_STATUS_LABELS.PARSING },
  { value: 'MODERATION', label: KB_DOCUMENT_STATUS_LABELS.MODERATION },
  { value: 'EMBEDDING', label: KB_DOCUMENT_STATUS_LABELS.EMBEDDING },
  { value: 'READY', label: KB_DOCUMENT_STATUS_LABELS.READY },
] as const;

/** 管理端 Tab 2：跨租户脱敏运维监控与平滑 Re-index（OpsStatsStrip + 失败行高亮 + 多维度模糊搜索） */
export function AdminTenantOpsTab(props: AdminTenantOpsTabProps) {
  const [overview, setOverview] = useState<AdminKbTenantsOverviewDto | null>(null);
  const [keywordInput, setKeywordInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<readonly AdminTenantKbDocItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reindexTarget, setReindexTarget] = useState<{ readonly kbId: KbId; readonly kbName: string } | null>(null);
  const requestSeqRef = useRef(0);

  const loadData = useCallback(
    async (opts: { targetPage: number; silent?: boolean }) => {
      const seq = ++requestSeqRef.current;
      if (!opts.silent) setLoading(true);
      try {
        const [ov, docs] = await Promise.all([
          adminKbApi.getTenantsOverview(),
          adminKbApi.listTenantDocuments({
            page: opts.targetPage,
            pageSize: PAGE_SIZE,
            keyword: keyword || undefined,
            status: statusFilter === 'ALL' ? undefined : (statusFilter as KbDocumentStatus),
          }),
        ]);
        if (seq !== requestSeqRef.current) return;
        setLoadError('');
        setOverview(ov);
        setRows(docs.items);
        setTotal(docs.pagination.total);
      } catch (err) {
        if (!opts.silent && seq === requestSeqRef.current) {
          setLoadError(err instanceof Error ? err.message : '加载跨租户运维数据失败');
        }
      } finally {
        if (!opts.silent && seq === requestSeqRef.current) setLoading(false);
      }
    },
    [keyword, statusFilter],
  );

  useEffect(() => {
    setPage(1);
    void loadData({ targetPage: 1 });
  }, [keyword, statusFilter, loadData]);

  const hasProcessing = useMemo(() => rows.some((r) => isAdminDocProcessing(r.status)), [rows]);
  useAdminSilentPolling(hasProcessing, async () => {
    await loadData({ targetPage: page, silent: true });
  });

  const handleRetry = useCallback(
    async (row: AdminTenantKbDocItem) => {
      try {
        await adminKbApi.retryTenantDocument(row.tenantId, row.id);
        toast.success('已重新提交解析队列');
        void loadData({ targetPage: page, silent: true });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '重试失败');
      }
    },
    [page, loadData],
  );

  const columns: readonly DataTableColumn<AdminTenantKbDocItem>[] = useMemo(
    () => [
      {
        key: 'title',
        header: '文档标题',
        sticky: 'left',
        cell: (row) => (
          <div className="min-w-[180px] max-w-[240px] space-y-0.5">
            <Text as="p" size="body" weight="medium" truncate>{row.title}</Text>
            <Tag tone="gray">{KB_SOURCE_TYPE_LABELS[row.sourceType]}</Tag>
          </div>
        ),
      },
      {
        key: 'tenant',
        header: '租户',
        cell: (row) => (
          <div className="min-w-[150px] space-y-0.5">
            <Text as="p" size="body" truncate>{resolveTenantDisplayName(row.tenantId, row.tenantName)}</Text>
            <Text as="p" size="label" tone="muted" mono truncate>{row.tenantId}</Text>
          </div>
        ),
      },
      {
        key: 'kb',
        header: '知识库',
        cell: (row) => (
          <div className="min-w-[140px] space-y-0.5">
            <Text as="p" size="body" truncate>{row.kbName ?? '未命名知识库'}</Text>
            <Text as="p" size="label" tone="muted" mono truncate>{row.kbId}</Text>
          </div>
        ),
      },
      {
        key: 'size',
        header: '大小 / 页数',
        numeric: true,
        cell: (row) => (
          <Text size="label" tone="muted" mono>
            {formatBytes(row.fileSizeBytes)}
            {row.pageCount ? ` · ${row.pageCount} 页` : ''}
          </Text>
        ),
      },
      {
        key: 'status',
        header: '解析状态',
        cell: (row) => (
          <StatusBadge
            tone={getAdminDocStatusTone(row.status)}
            hint={row.status === 'FAILED' || row.status === 'REJECTED_UNSAFE' ? row.errorMessage?.trim() || '解析没有完成，请重试。' : null}
          >
            {KB_DOCUMENT_STATUS_LABELS[row.status]}
          </StatusBadge>
        ),
      },
      {
        key: 'error',
        header: '错误摘要',
        cell: (row) =>
          row.errorCode || row.errorMessage ? (
            <div className="max-w-[200px] space-y-0.5">
              {row.errorCode ? <Text as="p" size="label" tone="danger" mono>{row.errorCode}</Text> : null}
              {row.errorMessage ? <Text as="p" size="label" tone="muted" truncate>{row.errorMessage}</Text> : null}
            </div>
          ) : (
            <Text size="label" tone="muted">—</Text>
          ),
      },
      {
        key: 'updatedAt',
        header: '更新时间',
        cell: (row) => <Text size="label" tone="muted" mono>{formatDateTime(row.updatedAt)}</Text>,
      },
      {
        key: 'actions',
        header: '操作',
        sticky: 'right',
        cell: (row) => (
          <div className="flex items-center gap-1">
            {props.canManage && canRetryAdminDoc(row) ? (
              <Button type="button" variant="text" size="sm" onClick={() => void handleRetry(row)}>
                重试解析
              </Button>
            ) : props.canManage && row.status === 'FAILED' ? (
              <Tooltip content="纯文本或 Q&A 失败记录需由租户删除后重新提交">
                <span>
                  <Button type="button" variant="text" size="sm" disabled>重试解析</Button>
                </span>
              </Tooltip>
            ) : null}
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() => setReindexTarget({ kbId: row.kbId, kbName: row.kbName ?? '未命名知识库' })}
            >
              重建索引
            </Button>
          </div>
        ),
      },
    ],
    [props.canManage, handleRetry],
  );

  return (
    <div className="space-y-4">
      <InlineCallout tone="info">
        隐私保护生效中：当前视图仅展示脱敏元数据（文档标题、状态、大小与错误摘要），不展示任何租户正文、切片或原件。
      </InlineCallout>

      <OpsStatsStrip
        ariaLabel="跨租户知识库运维概览"
        items={[
          { key: 'kbs', label: '知识库', value: (overview?.summary.totalKbs ?? 0).toLocaleString() },
          { key: 'docs', label: '文档总数', value: (overview?.summary.totalDocs ?? 0).toLocaleString() },
          { key: 'processing', label: '解析中', value: (overview?.summary.processingDocCount ?? 0).toLocaleString() },
          { key: 'failed', label: '失败待处理', value: (overview?.summary.failedDocCount ?? 0).toLocaleString() },
        ]}
      />

      <div className="flex flex-wrap items-center gap-2">
        <div className="w-full sm:w-72">
          <TextInput
            value={keywordInput}
            aria-label="搜索知识库、文档或租户"
            placeholder="搜索知识库、文档标题、租户名或 ID…"
            onChange={(e) => setKeywordInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) setKeyword(keywordInput.trim());
            }}
          />
        </div>
        <div className="w-36">
          <SelectInput
            aria-label="按文档状态筛选"
            value={statusFilter}
            options={[...STATUS_OPTIONS]}
            onValueChange={setStatusFilter}
          />
        </div>
        <Button type="button" variant="primary" size="sm" onClick={() => setKeyword(keywordInput.trim())}>
          <Search className="size-3.5" aria-hidden="true" />
          查询
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => setStatusFilter(statusFilter === 'FAILED' ? 'ALL' : 'FAILED')}
        >
          {statusFilter === 'FAILED' ? '显示全部' : '仅看失败'}
        </Button>
        <Button
          type="button"
          variant="text"
          size="sm"
          onClick={() => {
            setKeywordInput('');
            setKeyword('');
            setStatusFilter('ALL');
          }}
        >
          重置
        </Button>
        <Button type="button" variant="text" size="sm" onClick={() => void loadData({ targetPage: page })}>
          <RefreshCw className="size-3.5" aria-hidden="true" />
          刷新
        </Button>
      </div>

      {loadError ? (
        <InlineCallout tone="error">
          {loadError}
          <Button variant="text" onClick={() => void loadData({ targetPage: page })}>重新加载</Button>
        </InlineCallout>
      ) : null}

      <DataTable
        label="跨租户脱敏文档运维列表"
        columns={columns}
        rows={rows}
        getRowKey={(r) => r.id}
        getRowTone={(r) => (r.status === 'FAILED' || r.status === 'REJECTED_UNSAFE' ? 'danger' : undefined)}
        loading={loading}
        emptyText="当前筛选条件下暂无文档记录"
      />

      {total > PAGE_SIZE ? (
        <Pagination
          page={page}
          pageSize={PAGE_SIZE}
          total={total}
          onPageChange={(next) => {
            setPage(next);
            void loadData({ targetPage: next });
          }}
        />
      ) : null}

      <AdminReindexDrawer
        open={Boolean(reindexTarget)}
        onOpenChange={(open) => { if (!open) setReindexTarget(null); }}
        kbId={reindexTarget?.kbId ?? null}
        kbName={reindexTarget?.kbName ?? ''}
        canManage={props.canManage}
      />
    </div>
  );
}
