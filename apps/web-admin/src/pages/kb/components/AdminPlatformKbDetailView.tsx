import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Search, Upload } from 'lucide-react';
import type { KbDocumentStatus, KbStatus } from '@lingshu/shared';
import {
  KB_DOCUMENT_STATUS_LABELS,
  KB_PLATFORM_STATUS_LABELS,
  KB_SOURCE_TYPE_LABELS,
} from '@lingshu/shared/kb-labels';
import {
  AlertDialog,
  Button,
  Card,
  DataTable,
  InlineCallout,
  KnowledgeIcon,
  Pagination,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Switch,
  Tag,
  Text,
  TextInput,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import {
  adminKbApi,
  type AdminPlatformDocDto,
  type AdminPlatformKbDto,
  type AdminPlatformQaDto,
} from '../../../api/kb-api';
import {
  canRetryAdminDoc,
  formatBytes,
  formatDateTime,
  getAdminDocStatusTone,
  isAdminDocProcessing,
  useAdminSilentPolling,
} from '../kb-admin-helpers';
import { AdminDocChunksDrawer } from './AdminDocChunksDrawer';
import { AdminKbSandboxPanel } from './AdminKbSandboxPanel';
import { AdminPlatformUploadDrawer } from './AdminPlatformUploadDrawer';
import { AdminReindexDrawer } from './AdminReindexDrawer';

const PAGE_SIZE = 10;

const DOC_STATUS_OPTIONS = [
  { value: 'ALL', label: '全部状态' },
  { value: 'READY', label: KB_DOCUMENT_STATUS_LABELS.READY },
  { value: 'QUEUED', label: KB_DOCUMENT_STATUS_LABELS.QUEUED },
  { value: 'PARSING', label: KB_DOCUMENT_STATUS_LABELS.PARSING },
  { value: 'MODERATION', label: KB_DOCUMENT_STATUS_LABELS.MODERATION },
  { value: 'EMBEDDING', label: KB_DOCUMENT_STATUS_LABELS.EMBEDDING },
  { value: 'FAILED', label: KB_DOCUMENT_STATUS_LABELS.FAILED },
  { value: 'REJECTED_UNSAFE', label: KB_DOCUMENT_STATUS_LABELS.REJECTED_UNSAFE },
] as const;

function failureHint(status: string, errorMessage: string | null): string | null {
  if (status !== 'FAILED' && status !== 'REJECTED_UNSAFE') return null;
  return errorMessage?.trim() || '解析没有完成，请重试。';
}

function QaAnswerText(props: { readonly text: string }) {
  const [open, setOpen] = useState(false);
  const long = props.text.length > 42;
  return (
    <div className="max-w-xl space-y-1">
      <Text as="p" size="body" tone="muted" className={open ? undefined : 'line-clamp-2'}>
        {props.text}
      </Text>
      {long ? (
        <Button type="button" variant="text" size="sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? '收起原文' : '查看原文'}
        </Button>
      ) : null}
    </div>
  );
}

interface AdminPlatformKbDetailViewProps {
  readonly kb: AdminPlatformKbDto;
  readonly canManage: boolean;
  readonly subView: 'DOCS' | 'QA' | 'SANDBOX';
  readonly onSubViewChange: (view: 'DOCS' | 'QA' | 'SANDBOX') => void;
  readonly onEditKb: (kb: AdminPlatformKbDto) => void;
  readonly onDeleteKb: (kb: AdminPlatformKbDto) => void;
  readonly onQuickStatus: (kb: AdminPlatformKbDto, next: KbStatus) => void;
  readonly onStatsChanged: () => void;
}

/** 管理端单个平台官方行业库详情（资料文档 / 标准问答 / 召回测试） */
export function AdminPlatformKbDetailView(props: AdminPlatformKbDetailViewProps) {
  const { kb, subView } = props;
  const [inspectDoc, setInspectDoc] = useState<AdminPlatformDocDto | null>(null);
  const [docs, setDocs] = useState<readonly AdminPlatformDocDto[]>([]);
  const [docsTotal, setDocsTotal] = useState(0);
  const [docPage, setDocPage] = useState(1);
  const [docKeywordInput, setDocKeywordInput] = useState('');
  const [docKeyword, setDocKeyword] = useState('');
  const [docStatusFilter, setDocStatusFilter] = useState('ALL');
  const [qaList, setQaList] = useState<readonly AdminPlatformQaDto[]>([]);
  const [qaTotal, setQaTotal] = useState(0);
  const [qaPage, setQaPage] = useState(1);
  const [qaBatches, setQaBatches] = useState<readonly AdminPlatformDocDto[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState('');

  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadMode, setUploadMode] = useState<'DOC' | 'QA'>('DOC');
  const [editingQa, setEditingQa] = useState<AdminPlatformQaDto | null>(null);
  const [reindexOpen, setReindexOpen] = useState(false);
  const [deletingDoc, setDeletingDoc] = useState<AdminPlatformDocDto | null>(null);
  const [deleting, setDeleting] = useState(false);
  const seqRef = useRef(0);

  const loadDetail = useCallback(
    async (opts: { view: 'DOCS' | 'QA'; page: number; silent?: boolean; keyword?: string; status?: string }) => {
      const seq = ++seqRef.current;
      if (!opts.silent) setLoadingDetail(true);
      try {
        if (opts.view === 'DOCS') {
          const status = opts.status && opts.status !== 'ALL' ? (opts.status as KbDocumentStatus) : undefined;
          const res = await adminKbApi.listPlatformDocuments(kb.id, {
            page: opts.page,
            pageSize: PAGE_SIZE,
            contentKind: 'material',
            keyword: opts.keyword,
            status,
          });
          if (seq !== seqRef.current) return;
          setDetailError('');
          setDocs(res.items);
          setDocsTotal(res.pagination.total);
        } else {
          const [res, batches] = await Promise.all([
            adminKbApi.listPlatformQa(kb.id, opts.page, PAGE_SIZE),
            adminKbApi.listPlatformDocuments(kb.id, { page: 1, pageSize: 50, contentKind: 'qa_batch' }),
          ]);
          if (seq !== seqRef.current) return;
          setDetailError('');
          setQaList(res.items);
          setQaTotal(res.pagination.total);
          setQaBatches(batches.items);
        }
      } catch (err) {
        if (!opts.silent && seq === seqRef.current) {
          setDetailError(err instanceof Error ? err.message : '加载官方库内容失败');
        }
      } finally {
        if (!opts.silent && seq === seqRef.current) setLoadingDetail(false);
      }
    },
    [kb.id],
  );

  useEffect(() => {
    seqRef.current++;
    setDetailError('');
    if (subView === 'SANDBOX') return;
    void loadDetail({
      view: subView,
      page: subView === 'DOCS' ? docPage : qaPage,
      keyword: subView === 'DOCS' ? docKeyword : undefined,
      status: subView === 'DOCS' ? docStatusFilter : undefined,
    });
  }, [kb.id, subView, docPage, qaPage, docKeyword, docStatusFilter, loadDetail]);

  const hasProcessing = useMemo(
    () => (subView === 'DOCS' ? docs.some((d) => isAdminDocProcessing(d.status)) : qaBatches.some((d) => isAdminDocProcessing(d.status))),
    [subView, docs, qaBatches],
  );

  const processingRef = useRef(false);
  useEffect(() => {
    if (processingRef.current && !hasProcessing && !loadingDetail) props.onStatsChanged();
    processingRef.current = hasProcessing;
  }, [hasProcessing, loadingDetail, props.onStatsChanged]);

  useAdminSilentPolling(subView !== 'SANDBOX' && hasProcessing, async () => {
    if (subView === 'SANDBOX') return;
    await loadDetail({
      view: subView,
      page: subView === 'DOCS' ? docPage : qaPage,
      silent: true,
      keyword: subView === 'DOCS' ? docKeyword : undefined,
      status: subView === 'DOCS' ? docStatusFilter : undefined,
    });
  });

  const handleDeleteDoc = async () => {
    if (!deletingDoc) return;
    setDeleting(true);
    try {
      await adminKbApi.deletePlatformDocument(kb.id, deletingDoc.id);
      toast.success('官方文档已删除');
      setDeletingDoc(null);
      props.onStatsChanged();
      const view = subView === 'SANDBOX' ? 'QA' : subView;
      await loadDetail({
        view,
        page: view === 'DOCS' ? docPage : qaPage,
        keyword: view === 'DOCS' ? docKeyword : undefined,
        status: view === 'DOCS' ? docStatusFilter : undefined,
      });
      if (inspectDoc?.id === deletingDoc.id) setInspectDoc(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    } finally {
      setDeleting(false);
    }
  };

  const openOriginal = (doc: AdminPlatformDocDto) => {
    void adminKbApi
      .getPlatformDocumentDownloadUrl(kb.id, doc.id)
      .then((res) => window.open(res.downloadUrl, '_blank', 'noopener,noreferrer'))
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : '原件预览失败'));
  };

  const docColumns: readonly DataTableColumn<AdminPlatformDocDto>[] = [
    { key: 'title', header: '文档标题', sticky: 'left', cell: (r) => <Button type="button" variant="text" size="sm" onClick={() => setInspectDoc(r)}>{r.title}</Button> },
    { key: 'sourceType', header: '来源', cell: (r) => <Tag tone="gray">{KB_SOURCE_TYPE_LABELS[r.sourceType]}</Tag> },
    { key: 'status', header: '状态', cell: (r) => <StatusBadge tone={getAdminDocStatusTone(r.status)} hint={failureHint(r.status, r.errorMessage)}>{KB_DOCUMENT_STATUS_LABELS[r.status]}</StatusBadge> },
    { key: 'size', header: '大小', numeric: true, cell: (r) => <Text size="label" tone="muted" mono>{formatBytes(r.fileSizeBytes)}</Text> },
    { key: 'updatedAt', header: '更新时间', cell: (r) => <Text size="label" tone="muted" mono>{formatDateTime(r.updatedAt)}</Text> },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (r) => (
        <div className="flex items-center gap-1">
          <Button type="button" variant="text" size="sm" onClick={() => setInspectDoc(r)}>查看拆分</Button>
          {r.sourceType === 'FILE' || r.sourceType === 'IMAGE' ? (
            <Button type="button" variant="text" size="sm" onClick={() => openOriginal(r)}>预览原件</Button>
          ) : null}
          {props.canManage && canRetryAdminDoc(r) ? (
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() =>
                void adminKbApi
                  .retryPlatformDocument(kb.id, r.id)
                  .then(() => {
                    toast.success('已重新提交解析');
                    void loadDetail({ view: 'DOCS', page: docPage, silent: true, keyword: docKeyword, status: docStatusFilter });
                  })
                  .catch((err: unknown) => toast.error(err instanceof Error ? err.message : '重试失败'))
              }
            >
              重试
            </Button>
          ) : null}
          {props.canManage ? <Button type="button" variant="text" size="sm" onClick={() => setDeletingDoc(r)}>删除</Button> : null}
        </div>
      ),
    },
  ];

  const batchColumns: readonly DataTableColumn<AdminPlatformDocDto>[] = [
    { key: 'title', header: '名称', sticky: 'left', cell: (r) => <Button type="button" variant="text" size="sm" onClick={() => setInspectDoc(r)}>{r.title}</Button> },
    { key: 'status', header: '状态', cell: (r) => <StatusBadge tone={getAdminDocStatusTone(r.status)} hint={failureHint(r.status, r.errorMessage)}>{KB_DOCUMENT_STATUS_LABELS[r.status]}</StatusBadge> },
    { key: 'updatedAt', header: '更新时间', cell: (r) => <Text size="label" tone="muted" mono>{formatDateTime(r.updatedAt)}</Text> },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (r) => (
        <div className="flex items-center gap-1">
          <Button type="button" variant="text" size="sm" onClick={() => setInspectDoc(r)}>查看拆分</Button>
          {props.canManage ? <Button type="button" variant="text" size="sm" onClick={() => setDeletingDoc(r)}>删除</Button> : null}
        </div>
      ),
    },
  ];

  const qaColumns: readonly DataTableColumn<AdminPlatformQaDto>[] = [
    { key: 'q', header: '标准问', sticky: 'left', cell: (r) => <Text size="body" weight="medium">{r.qaQuestion ?? '—'}</Text> },
    { key: 'a', header: '标准答复', cell: (r) => <QaAnswerText text={r.qaAnswer ?? r.content} /> },
    {
      key: 'enabled',
      header: '参与检索',
      cell: (r) =>
        props.canManage ? (
          <Switch
            checked={r.isEnabled}
            aria-label={`启用官方问答 ${r.qaQuestion ?? r.id}`}
            onCheckedChange={(checked) =>
              void adminKbApi
                .updatePlatformChunk(kb.id, r.id, { isEnabled: checked })
                .then(() => {
                  setQaList((prev) => prev.map((it) => (it.id === r.id ? { ...it, isEnabled: checked } : it)));
                  toast.success(checked ? '已启用' : '已停用');
                })
                .catch((err: unknown) => toast.error(err instanceof Error ? err.message : '切换失败'))
            }
          />
        ) : (
          <Tag tone={r.isEnabled ? 'green' : 'gray'}>{r.isEnabled ? '已启用' : '已停用'}</Tag>
        ),
    },
    ...(props.canManage
      ? [{
          key: 'actions',
          header: '操作',
          sticky: 'right' as const,
          cell: (r: AdminPlatformQaDto) => (
            <Button type="button" variant="text" size="sm" onClick={() => { setEditingQa(r); setUploadMode('QA'); setUploadOpen(true); }}>
              编辑
            </Button>
          ),
        }]
      : []),
  ];

  return (
    <Card className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3.5">
          <KnowledgeIcon value={kb.icon} />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Text as="h2" className="break-words" size="section" weight="semibold">{kb.name}</Text>
              <StatusBadge tone={kb.status === 'PUBLISHED' ? 'green' : kb.status === 'ARCHIVED' ? 'gray' : 'blue'}>
                {KB_PLATFORM_STATUS_LABELS[kb.status]}
              </StatusBadge>
              {kb.bizScope ? <Tag tone="blue">{kb.bizScope}</Tag> : null}
            </div>
            <Text as="p" size="label" tone="muted" mono>
              {kb.docCount} 份文档 · {kb.chunkCount} 条切片{kb.description ? ` · ${kb.description}` : ''}
            </Text>
          </div>
        </div>
        {props.canManage ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setReindexOpen(true)}>重建索引</Button>
            <Button type="button" variant="secondary" size="sm" onClick={() => props.onEditKb(kb)}>编辑信息</Button>
            {kb.status !== 'PUBLISHED' ? (
              <>
                <Button type="button" variant="primary" size="sm" onClick={() => props.onQuickStatus(kb, 'PUBLISHED')}>发布上线</Button>
                <Button type="button" variant="danger-outline" size="sm" onClick={() => props.onDeleteKb(kb)}>删除行业库</Button>
              </>
            ) : (
              <Button type="button" variant="secondary" size="sm" onClick={() => props.onQuickStatus(kb, 'ARCHIVED')}>归档下线</Button>
            )}
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <SegmentedControl
            aria-label="切换资料、问答和试跑"
            value={subView}
            onValueChange={(v) => props.onSubViewChange(v as 'DOCS' | 'QA' | 'SANDBOX')}
            options={[
              { value: 'DOCS', label: '资料文档' },
              { value: 'QA', label: '标准问答' },
              { value: 'SANDBOX', label: '召回测试' },
            ]}
          />
          {subView !== 'SANDBOX' ? (
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() =>
                void loadDetail({
                  view: subView === 'QA' ? 'QA' : 'DOCS',
                  page: subView === 'DOCS' ? docPage : qaPage,
                  keyword: subView === 'DOCS' ? docKeyword : undefined,
                  status: subView === 'DOCS' ? docStatusFilter : undefined,
                })
              }
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              刷新
            </Button>
          ) : null}
        </div>
        {props.canManage && subView !== 'SANDBOX' ? (
          <Button type="button" variant="primary" size="sm" onClick={() => { setEditingQa(null); setUploadMode(subView === 'QA' ? 'QA' : 'DOC'); setUploadOpen(true); }}>
            <Upload className="size-3.5" aria-hidden="true" />
            {subView === 'QA' ? '录入标准问答' : '上传资料文档'}
          </Button>
        ) : null}
      </div>

      {detailError && subView !== 'SANDBOX' ? (
        <InlineCallout tone="error">{detailError}，请点击上方“刷新”重试。</InlineCallout>
      ) : subView === 'DOCS' ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-56">
              <TextInput
                value={docKeywordInput}
                aria-label="按文档标题搜索"
                placeholder="搜索文档标题…"
                onChange={(e) => setDocKeywordInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    setDocPage(1);
                    setDocKeyword(docKeywordInput.trim());
                  }
                }}
              />
            </div>
            <div className="w-36">
              <SelectInput
                aria-label="按状态筛选"
                value={docStatusFilter}
                options={[...DOC_STATUS_OPTIONS]}
                onValueChange={(value) => { setDocPage(1); setDocStatusFilter(value); }}
              />
            </div>
            <Button type="button" variant="secondary" size="sm" onClick={() => { setDocPage(1); setDocKeyword(docKeywordInput.trim()); }}>
              <Search className="size-3.5" aria-hidden="true" />
              搜索
            </Button>
          </div>
          <DataTable
            label="资料文档列表"
            columns={docColumns}
            rows={docs}
            getRowKey={(r) => r.id}
            loading={loadingDetail}
            emptyText={docKeyword || docStatusFilter !== 'ALL' ? '没有匹配的文档，请调整筛选条件' : '暂无资料文档'}
          />
          {docsTotal > PAGE_SIZE ? <Pagination page={docPage} pageSize={PAGE_SIZE} total={docsTotal} onPageChange={setDocPage} /> : null}
        </>
      ) : subView === 'QA' ? (
        <>
          <DataTable label="导入记录" columns={batchColumns} rows={qaBatches} getRowKey={(r) => r.id} loading={loadingDetail} emptyText="还没有导入记录" />
          <DataTable label="标准问答列表" columns={qaColumns} rows={qaList} getRowKey={(r) => r.id} loading={loadingDetail} emptyText="暂无标准问答" />
          {qaTotal > PAGE_SIZE ? <Pagination page={qaPage} pageSize={PAGE_SIZE} total={qaTotal} onPageChange={setQaPage} /> : null}
        </>
      ) : kb.status === 'ARCHIVED' ? (
        <InlineCallout tone="info">已归档的行业库不参与检索，恢复为草稿后可以测试。</InlineCallout>
      ) : (
        <AdminKbSandboxPanel key={kb.id} kbId={kb.id} kbName={kb.name} />
      )}

      <AdminPlatformUploadDrawer
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        kbId={kb.id}
        initialMode={uploadMode}
        editingQa={editingQa}
        onSubmitted={() => {
          props.onStatsChanged();
          void loadDetail({ view: subView === 'QA' ? 'QA' : 'DOCS', page: 1, keyword: subView === 'DOCS' ? docKeyword : undefined, status: subView === 'DOCS' ? docStatusFilter : undefined });
        }}
      />
      <AdminReindexDrawer open={reindexOpen} onOpenChange={setReindexOpen} kbId={kb.id} kbName={kb.name} canManage={props.canManage} />
      <AdminDocChunksDrawer open={Boolean(inspectDoc)} onOpenChange={(open) => { if (!open) setInspectDoc(null); }} kbId={kb.id} doc={inspectDoc} />
      <AlertDialog
        open={Boolean(deletingDoc)}
        onOpenChange={(open) => { if (!open) setDeletingDoc(null); }}
        tone="danger"
        title="确认删除官方文档"
        description={`删除《${deletingDoc?.title ?? ''}》后，已挂载租户将不再检索到该文档内容。`}
        confirmLabel="确认删除"
        loading={deleting}
        onConfirm={() => void handleDeleteDoc()}
      />
    </Card>
  );
}
