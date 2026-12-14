import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileText, MoreHorizontal, RefreshCw, Search, Upload } from 'lucide-react';
import type { KbDocumentStatus } from '@lingshu/shared';
import { KB_DOCUMENT_STATUS_LABELS, KB_SOURCE_TYPE_LABELS } from '@lingshu/shared/kb-labels';
import {
  AlertDialog,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EmptyState,
  InlineCallout,
  KnowledgeLightList,
  KnowledgeLightRow,
  Pagination,
  SelectInput,
  StatusBadge,
  Text,
  TextInput,
  Tooltip,
  toast,
} from '@lingshu/ui';
import { merchantKbApi, type KbDocumentDto, type MerchantKbDto } from '../../../api/kb-api';
import {
  canRetryDocument,
  formatBytes,
  formatDateTime,
  getDocumentStatusTone,
  isDocumentProcessing,
} from '../kb-permissions';
import { useKbSilentPolling } from '../use-kb-polling';
import { KbChunksDrawer } from './KbChunksDrawer';
import { KbDocMetaModal } from './KbDocMetaModal';
import { KbUploadDrawer } from './KbUploadDrawer';

interface KbDocumentsPanelProps {
  readonly kb: MerchantKbDto;
  readonly canWrite: boolean;
  readonly onStatsChanged: () => void;
}

const PAGE_SIZE = 10;

const STATUS_OPTIONS = [
  { value: 'ALL', label: '全部状态' },
  { value: 'READY', label: KB_DOCUMENT_STATUS_LABELS.READY },
  { value: 'QUEUED', label: KB_DOCUMENT_STATUS_LABELS.QUEUED },
  { value: 'PARSING', label: KB_DOCUMENT_STATUS_LABELS.PARSING },
  { value: 'MODERATION', label: KB_DOCUMENT_STATUS_LABELS.MODERATION },
  { value: 'EMBEDDING', label: KB_DOCUMENT_STATUS_LABELS.EMBEDDING },
  { value: 'FAILED', label: KB_DOCUMENT_STATUS_LABELS.FAILED },
  { value: 'REJECTED_UNSAFE', label: KB_DOCUMENT_STATUS_LABELS.REJECTED_UNSAFE },
] as const;

/** 商家端知识库：资料文档无外框轻列表（对齐 957 knowledge.html，含 4s 静默轮询与覆盖/微调/重试） */
export function KbDocumentsPanel(props: KbDocumentsPanelProps) {
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [keywordInput, setKeywordInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [rows, setRows] = useState<readonly KbDocumentDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');

  const [uploadOpen, setUploadOpen] = useState(false);
  const [overrideDoc, setOverrideDoc] = useState<KbDocumentDto | null>(null);
  const [metaDoc, setMetaDoc] = useState<KbDocumentDto | null>(null);
  const [chunksDoc, setChunksDoc] = useState<KbDocumentDto | null>(null);
  const [chunksInitialMode, setChunksInitialMode] = useState<'chunks' | 'source'>('chunks');
  const [deletingDoc, setDeletingDoc] = useState<KbDocumentDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const requestSeqRef = useRef(0);

  const fetchDocs = useCallback(
    async (opts: { targetPage: number; silent?: boolean }) => {
      const seq = ++requestSeqRef.current;
      if (!opts.silent) setLoading(true);
      try {
        const res = await merchantKbApi.listDocuments(props.kb.id, {
          page: opts.targetPage,
          pageSize: PAGE_SIZE,
          status: statusFilter === 'ALL' ? undefined : (statusFilter as KbDocumentStatus),
          keyword: keyword || undefined,
          contentKind: 'material',
        });
        if (seq !== requestSeqRef.current) return;
        setLoadError('');
        setRows(res.items);
        setTotal(res.pagination.total);
      } catch (err) {
        if (!opts.silent && seq === requestSeqRef.current) {
          setLoadError(err instanceof Error ? err.message : '加载文档列表失败');
        }
      } finally {
        if (!opts.silent && seq === requestSeqRef.current) setLoading(false);
      }
    },
    [props.kb.id, statusFilter, keyword],
  );

  useEffect(() => {
    setPage(1);
    void fetchDocs({ targetPage: 1 });
  }, [props.kb.id, statusFilter, keyword, fetchDocs]);

  const hasProcessing = useMemo(() => rows.some((r) => isDocumentProcessing(r.status)), [rows]);
  const processingRef = useRef(false);
  useEffect(() => {
    if (processingRef.current && !hasProcessing && !keyword && statusFilter === 'ALL') props.onStatsChanged();
    processingRef.current = hasProcessing;
  }, [hasProcessing, keyword, statusFilter, props.onStatsChanged]);

  useKbSilentPolling(hasProcessing && !loading, async () => {
    await fetchDocs({ targetPage: page, silent: true });
  });

  const handleDownload = useCallback(
    async (doc: KbDocumentDto) => {
      try {
        const { downloadUrl } = await merchantKbApi.getDocumentDownloadUrl(props.kb.id, doc.id);
        window.open(downloadUrl, '_blank', 'noopener,noreferrer');
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '获取原件下载链接失败');
      }
    },
    [props.kb.id],
  );

  const handleRetry = useCallback(
    async (doc: KbDocumentDto) => {
      try {
        await merchantKbApi.retryDocument(props.kb.id, doc.id);
        toast.success('已重新提交解析队列');
        void fetchDocs({ targetPage: page, silent: true });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '重试失败');
      }
    },
    [props.kb.id, page, fetchDocs],
  );

  const handleDelete = async () => {
    if (!deletingDoc) return;
    setDeleting(true);
    try {
      await merchantKbApi.deleteDocument(props.kb.id, deletingDoc.id);
      toast.success('文档已删除');
      setDeletingDoc(null);
      props.onStatsChanged();
      const next = page > 1 && rows.length === 1 ? page - 1 : page;
      setPage(next);
      void fetchDocs({ targetPage: next });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    } finally {
      setDeleting(false);
    }
  };

  const openDocDrawer = (doc: KbDocumentDto, mode: 'chunks' | 'source') => {
    setChunksInitialMode(mode);
    setChunksDoc(doc);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-56">
            <TextInput
              value={keywordInput}
              aria-label="按文档标题搜索"
              placeholder="搜索文档标题…"
              onChange={(e) => setKeywordInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) setKeyword(keywordInput.trim());
              }}
            />
          </div>
          <div className="w-36">
            <SelectInput
              aria-label="按状态筛选"
              value={statusFilter}
              options={[...STATUS_OPTIONS]}
              onValueChange={setStatusFilter}
            />
          </div>
          <Button type="button" variant="secondary" size="sm" onClick={() => setKeyword(keywordInput.trim())}>
            <Search className="size-3.5" aria-hidden="true" />
            搜索
          </Button>
          <Button
            type="button"
            variant="text"
            size="sm"
            aria-label="刷新文档列表"
            onClick={() => void fetchDocs({ targetPage: page })}
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
            刷新
          </Button>
        </div>

        {props.canWrite && (rows.length > 0 || keyword || statusFilter !== 'ALL') ? (
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => {
              setOverrideDoc(null);
              setUploadOpen(true);
            }}
          >
            <Upload className="size-3.5" aria-hidden="true" />
            上传资料
          </Button>
        ) : null}
      </div>

      {hasProcessing ? (
        <InlineCallout tone="info">存在正在解析入库的文档，系统每 4 秒自动静默刷新状态。</InlineCallout>
      ) : null}

      {loadError ? (
        <InlineCallout tone="error">
          {loadError}
          <Button variant="text" onClick={() => void fetchDocs({ targetPage: page })}>重新加载</Button>
        </InlineCallout>
      ) : !rows.length && !loading && (keyword || statusFilter !== 'ALL') ? (
        <EmptyState
          title="没有符合条件的资料"
          actionLabel="清除筛选"
          onAction={() => {
            setKeywordInput('');
            setKeyword('');
            setStatusFilter('ALL');
          }}
        />
      ) : rows.length === 0 && !loading ? (
        <EmptyState
          icon={<FileText className="size-5" aria-hidden="true" />}
          title="当前知识库暂无文档资料"
          description={
            props.canWrite
              ? '支持上传 PDF、Word、Excel、Markdown、CSV、图文海报或直接粘贴纯文本。'
              : '该知识库尚未收录文档资料。'
          }
          actionLabel={props.canWrite ? '上传第一份资料' : undefined}
          onAction={
            props.canWrite
              ? () => {
                  setOverrideDoc(null);
                  setUploadOpen(true);
                }
              : undefined
          }
        />
      ) : (
        <KnowledgeLightList>
          {rows.map((row) => {
            const metaParts = [
              KB_SOURCE_TYPE_LABELS[row.sourceType],
              formatBytes(row.fileSizeBytes),
              row.pageCount ? `${row.pageCount} 页` : null,
              `v${row.activeVersion > 0 ? row.activeVersion : row.latestVersion}`,
              formatDateTime(row.updatedAt),
            ].filter(Boolean);

            return (
              <KnowledgeLightRow key={row.id}>
                <FileText className="size-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <Button type="button" variant="text" size="sm" onClick={() => openDocDrawer(row, 'chunks')}>
                    <span className="break-words text-left">{row.title}</span>
                  </Button>
                  <Text as="p" size="label" tone="muted" mono>
                    {metaParts.join(' · ')}
                  </Text>
                </div>

                <StatusBadge
                  tone={getDocumentStatusTone(row.status)}
                  hint={
                    row.status === 'FAILED' || row.status === 'REJECTED_UNSAFE'
                      ? row.errorMessage?.trim() || '解析没有完成，请重试。'
                      : null
                  }
                >
                  {KB_DOCUMENT_STATUS_LABELS[row.status]}
                </StatusBadge>

                <div className="flex flex-wrap items-center gap-1">
                  <Button type="button" variant="text" size="sm" onClick={() => openDocDrawer(row, 'chunks')}>
                    查看拆分
                  </Button>
                  <Button type="button" variant="text" size="sm" onClick={() => openDocDrawer(row, 'source')}>
                    预览原件
                  </Button>
                  {props.canWrite && canRetryDocument(row) ? (
                    <Button type="button" variant="text" size="sm" onClick={() => void handleRetry(row)}>
                      重试
                    </Button>
                  ) : props.canWrite && row.status === 'FAILED' ? (
                    <Tooltip content="纯文本或 Q&A 失败记录请删除后重新提交">
                      <span>
                        <Button type="button" variant="text" size="sm" disabled>
                          重试
                        </Button>
                      </span>
                    </Tooltip>
                  ) : null}
                  {props.canWrite || row.sourceType === 'FILE' || row.sourceType === 'IMAGE' ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button type="button" variant="text" size="sm" aria-label={`更多操作 ${row.title}`}>
                          <MoreHorizontal className="size-4" aria-hidden="true" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {row.sourceType === 'FILE' || row.sourceType === 'IMAGE' ? (
                          <DropdownMenuItem onSelect={() => void handleDownload(row)}>
                            <Download className="size-3.5" aria-hidden="true" />
                            下载原件
                          </DropdownMenuItem>
                        ) : null}
                        {props.canWrite ? (
                          <>
                            <DropdownMenuItem
                              onSelect={() => {
                                setOverrideDoc(row);
                                setUploadOpen(true);
                              }}
                            >
                              覆盖更新版本
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => setMetaDoc(row)}>编辑标题与有效期</DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem tone="danger" onSelect={() => setDeletingDoc(row)}>
                              删除文档
                            </DropdownMenuItem>
                          </>
                        ) : null}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null}
                </div>
              </KnowledgeLightRow>
            );
          })}
        </KnowledgeLightList>
      )}

      {total > PAGE_SIZE ? (
        <Pagination
          page={page}
          pageSize={PAGE_SIZE}
          total={total}
          onPageChange={(next) => {
            setPage(next);
            void fetchDocs({ targetPage: next });
          }}
        />
      ) : null}

      <KbUploadDrawer
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        kbId={props.kb.id}
        overrideDoc={overrideDoc}
        onSubmitted={() => {
          props.onStatsChanged();
          setPage(1);
          void fetchDocs({ targetPage: 1 });
        }}
      />

      <KbDocMetaModal
        open={Boolean(metaDoc)}
        onOpenChange={(open) => {
          if (!open) setMetaDoc(null);
        }}
        kbId={props.kb.id}
        doc={metaDoc}
        onSaved={() => void fetchDocs({ targetPage: page })}
      />

      <KbChunksDrawer
        open={Boolean(chunksDoc)}
        onOpenChange={(open) => {
          if (!open) setChunksDoc(null);
        }}
        kbId={props.kb.id}
        doc={chunksDoc}
        canWrite={props.canWrite}
        initialMode={chunksInitialMode}
      />

      <AlertDialog
        open={Boolean(deletingDoc)}
        onOpenChange={(open) => {
          if (!open) setDeletingDoc(null);
        }}
        tone="danger"
        title="确认删除文档"
        description={`删除《${deletingDoc?.title ?? ''}》后，关联切片与检索索引将被永久移除，数字员工将不再召回该内容。`}
        confirmLabel="确认删除"
        loading={deleting}
        onConfirm={() => void handleDelete()}
      />
    </div>
  );
}
