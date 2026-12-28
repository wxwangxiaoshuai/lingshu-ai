import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Download, FileSpreadsheet, MessageSquareText, Plus, Trash2 } from 'lucide-react';
import {
  AlertDialog,
  Button,
  EmptyState,
  Heading,
  InlineCallout,
  KnowledgeImportTable,
  KnowledgeLightList,
  KnowledgeLightRow,
  Pagination,
  StatusBadge,
  Switch,
  Tag,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import { merchantKbApi, type KbDocumentDto, type KbParentChunkDto, type MerchantKbDto } from '../../../api/kb-api';
import {
  formatDateTime,
  getDocumentStatusTone,
  getFriendlyDocStatusLabel,
  isDocumentProcessing,
  resolveValidityBadge,
  triggerBlobDownload,
} from '../kb-permissions';
import { useKbSilentPolling } from '../use-kb-polling';
import { KbChunksModal } from './KbChunksModal';
import { KbQaBatchModal } from './KbQaBatchModal';

function QaAnswerText(props: { readonly text: string }) {
  const [open, setOpen] = useState(false);
  const long = props.text.length > 68;
  return (
    <div className="space-y-1">
      <Text as="p" size="label" tone="muted" className={open ? 'whitespace-pre-wrap' : 'line-clamp-2'}>
        {props.text}
      </Text>
      {long ? (
        <Button type="button" variant="text" size="sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? '收起' : '展开全部'}
        </Button>
      ) : null}
    </div>
  );
}

interface KbQaPanelProps {
  readonly kb: MerchantKbDto;
  readonly canWrite: boolean;
  readonly onStatsChanged: () => void;
}

const PAGE_SIZE = 10;

/** 商家端知识库：标准问答管理（即时搜索 + 单条删除 + 有效期标签 + 导入记录默认折叠） */
export function KbQaPanel(props: KbQaPanelProps) {
  const [page, setPage] = useState(1);
  const [keywordInput, setKeywordInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [rows, setRows] = useState<readonly KbParentChunkDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [editingChunk, setEditingChunk] = useState<KbParentChunkDto | null>(null);
  const [batches, setBatches] = useState<readonly KbDocumentDto[]>([]);
  const [importsExpanded, setImportsExpanded] = useState(false);
  const [deletingBatch, setDeletingBatch] = useState<KbDocumentDto | null>(null);
  const [deletingQa, setDeletingQa] = useState<KbParentChunkDto | null>(null);
  const [inspectBatch, setInspectBatch] = useState<KbDocumentDto | null>(null);
  const [deleting, setDeleting] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(keywordInput.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [keywordInput]);

  const loadQa = useCallback(
    async (targetPage: number, silent = false) => {
      const seq = ++request.current;
      if (!silent) setLoading(true);
      try {
        const [res, batchRes] = await Promise.all([
          merchantKbApi.listQa(props.kb.id, targetPage, PAGE_SIZE, keyword || undefined),
          merchantKbApi.listDocuments(props.kb.id, { page: 1, pageSize: 50, contentKind: 'qa_batch' }),
        ]);
        if (seq !== request.current) return;
        setLoadError('');
        setRows(res.items);
        setTotal(res.pagination.total);
        setBatches(batchRes.items);
        if (batchRes.items.some((b) => isDocumentProcessing(b.status) || b.status === 'FAILED' || b.status === 'REJECTED_UNSAFE')) {
          setImportsExpanded(true);
        }
      } catch (err) {
        if (seq === request.current && !silent) setLoadError(err instanceof Error ? err.message : '加载问答失败');
      } finally {
        if (seq === request.current) setLoading(false);
      }
    },
    [props.kb.id, keyword],
  );

  useEffect(() => {
    setPage(1);
    void loadQa(1);
  }, [props.kb.id, keyword, loadQa]);

  const batchProcessing = batches.some((batch) => isDocumentProcessing(batch.status));
  const processing = useRef(false);
  useEffect(() => {
    if (processing.current && !batchProcessing) props.onStatsChanged();
    processing.current = batchProcessing;
  }, [batchProcessing, props.onStatsChanged]);

  useKbSilentPolling(batchProcessing && !loading, async () => {
    await loadQa(page, true);
  });

  const handleToggle = useCallback(
    async (row: KbParentChunkDto, checked: boolean) => {
      try {
        const updated = await merchantKbApi.updateChunk(props.kb.id, row.id, { isEnabled: checked });
        setRows((prev) => prev.map((item) => (item.id === row.id ? { ...item, isEnabled: updated.isEnabled } : item)));
        toast.success(checked ? '已启用该问答' : '已停用该问答');
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '切换失败');
      }
    },
    [props.kb.id],
  );

  const handleDeleteQa = async () => {
    if (!deletingQa) return;
    setDeleting(true);
    try {
      await merchantKbApi.deleteQaChunk(props.kb.id, deletingQa.id);
      toast.success('已删除该条标准问答');
      setDeletingQa(null);
      props.onStatsChanged();
      const next = page > 1 && rows.length === 1 ? page - 1 : page;
      setPage(next);
      void loadQa(next);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    } finally {
      setDeleting(false);
    }
  };

  const handleExport = async (format: 'csv' | 'json') => {
    try {
      const blob = await merchantKbApi.exportQaFile(props.kb.id, format);
      triggerBlobDownload(blob, `${props.kb.name}-标准问答.${format}`);
      toast.success(`已导出 ${format === 'csv' ? '表格（CSV）' : 'JSON'} 文件`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '导出失败');
    }
  };

  return (
    <div className="space-y-5">
      <section aria-label="标准问答" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-64">
              <TextInput
                type="search"
                aria-label="搜索标准问答"
                placeholder="搜索问题、相似问或答复…"
                value={keywordInput}
                onChange={(e) => setKeywordInput(e.target.value)}
              />
            </div>
            {total > 0 ? (
              <Button type="button" variant="secondary" size="sm" onClick={() => void handleExport('csv')}>
                <Download className="size-3.5" aria-hidden="true" />
                导出表格
              </Button>
            ) : null}
          </div>

          {props.canWrite && (rows.length > 0 || keyword) ? (
            <Button type="button" variant="primary" size="sm" onClick={() => { setEditingChunk(null); setDetailModalOpen(true); }}>
              <Plus className="size-3.5" aria-hidden="true" />
              新增 / 批量导入问答
            </Button>
          ) : null}
        </div>

        {loadError ? (
          <InlineCallout tone="error">
            {loadError}
            <Button variant="text" onClick={() => void loadQa(page)}>重新加载</Button>
          </InlineCallout>
        ) : !rows.length && batchProcessing ? (
          <InlineCallout tone="info">问答正在学习入库，完成后将自动显示。</InlineCallout>
        ) : !rows.length && !loading && keyword ? (
          <EmptyState title="没有匹配的标准问答" actionLabel="清除搜索" onAction={() => { setKeywordInput(''); setKeyword(''); }} />
        ) : rows.length === 0 && !loading ? (
          <EmptyState
            icon={<MessageSquareText className="size-5" aria-hidden="true" />}
            title="还没有标准问答"
            description={
              props.canWrite
                ? '把客户常问的高频问题写成标准答案，或直接用 Excel 表格模板批量导入，AI 遇到时会优先照着答复。'
                : '该知识库尚未配置标准问答。'
            }
            actionLabel={props.canWrite ? '新增 / 批量导入问答' : undefined}
            onAction={props.canWrite ? () => { setEditingChunk(null); setDetailModalOpen(true); } : undefined}
          />
        ) : (
          <KnowledgeLightList>
            {rows.map((row) => {
              const validity = resolveValidityBadge(row.effectiveFrom, row.expiresAt);
              return (
                <KnowledgeLightRow key={row.id}>
                  <MessageSquareText className="size-4 shrink-0" aria-hidden="true" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Text size="body" weight="medium">{row.qaQuestion ?? '未命名问题'}</Text>
                      {validity ? <Tag tone={validity.tone}>{validity.label}</Tag> : null}
                      {row.qaSimilarQuestions.slice(0, 3).map((q) => <Tag key={q} tone="gray">{q}</Tag>)}
                      {row.qaSimilarQuestions.length > 3 ? <Text size="label" tone="muted">+{row.qaSimilarQuestions.length - 3}</Text> : null}
                    </div>
                    <QaAnswerText text={row.qaAnswer ?? row.content} />
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <Text size="label" tone="muted" mono>{formatDateTime(row.updatedAt)}</Text>
                    {props.canWrite ? (
                      <>
                        <Switch checked={row.isEnabled} onCheckedChange={(checked) => void handleToggle(row, checked)} aria-label={`启用问答 ${row.qaQuestion ?? row.id}`} />
                        <Button type="button" variant="text" size="sm" onClick={() => { setEditingChunk(row); setDetailModalOpen(true); }}>编辑</Button>
                        <Button type="button" variant="text" size="sm" aria-label={`删除问答 ${row.qaQuestion ?? ''}`} onClick={() => setDeletingQa(row)}>
                          <Trash2 className="size-3.5" aria-hidden="true" />
                        </Button>
                      </>
                    ) : (
                      <StatusBadge tone={row.isEnabled ? 'green' : 'gray'}>{row.isEnabled ? '已启用' : '已停用'}</StatusBadge>
                    )}
                  </div>
                </KnowledgeLightRow>
              );
            })}
          </KnowledgeLightList>
        )}

        {total > PAGE_SIZE ? (
          <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPageChange={(next) => { setPage(next); void loadQa(next); }} />
        ) : null}
      </section>

      {batches.length > 0 ? (
        <section aria-label="导入记录" className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Heading level={3} size="section">批量导入记录</Heading>
              <Text size="label" tone="muted" mono>{batches.length} 批{batchProcessing ? ' · 学习中' : ''}</Text>
            </div>
            <Button type="button" variant="text" size="sm" aria-expanded={importsExpanded} onClick={() => setImportsExpanded((v) => !v)}>
              {importsExpanded ? '收起' : '查看记录'}
              {importsExpanded ? <ChevronUp className="size-3.5" aria-hidden="true" /> : <ChevronDown className="size-3.5" aria-hidden="true" />}
            </Button>
          </div>
          {importsExpanded ? (
            <KnowledgeImportTable headers={['批次名称', '更新时间', '状态', '操作']}>
              {batches.map((row) => (
                <tr key={row.id}>
                  <td>
                    <div className="flex items-center gap-2">
                      <FileSpreadsheet className="size-4 shrink-0" aria-hidden="true" />
                      <Button type="button" variant="text" size="sm" onClick={() => setInspectBatch(row)}>{row.title}</Button>
                    </div>
                  </td>
                  <td><Text size="label" tone="muted" mono>{formatDateTime(row.updatedAt)}</Text></td>
                  <td>
                    <StatusBadge
                      tone={getDocumentStatusTone(row.status)}
                      hint={row.status === 'FAILED' || row.status === 'REJECTED_UNSAFE' ? row.errorMessage?.trim() || '学习未能完成，可删除记录后重新导入。' : null}
                    >
                      {getFriendlyDocStatusLabel(row.status)}
                    </StatusBadge>
                  </td>
                  <td>
                    <div className="flex items-center justify-end gap-1">
                      <Button type="button" variant="text" size="sm" onClick={() => setInspectBatch(row)}>查看内容</Button>
                      {props.canWrite ? (
                        <Button type="button" variant="text" size="sm" aria-label={`删除导入记录 ${row.title}`} onClick={() => setDeletingBatch(row)}>
                          <Trash2 className="size-3.5" aria-hidden="true" />
                        </Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </KnowledgeImportTable>
          ) : null}
        </section>
      ) : null}

      <KbChunksModal open={Boolean(inspectBatch)} onOpenChange={(open) => { if (!open) setInspectBatch(null); }} kbId={props.kb.id} doc={inspectBatch} canWrite={false} allowRawDownload={false} />
      <KbQaBatchModal open={detailModalOpen} onOpenChange={setDetailModalOpen} kbId={props.kb.id} editingChunk={editingChunk} onSaved={() => { props.onStatsChanged(); setPage(1); void loadQa(1); }} />

      <AlertDialog
        open={Boolean(deletingQa)}
        onOpenChange={(open) => { if (!open) setDeletingQa(null); }}
        tone="danger"
        title="确认删除这条标准问答"
        description={`删除「${deletingQa?.qaQuestion ?? ''}」后，AI 将不再引用该答复，且不可恢复。`}
        confirmLabel="确认删除"
        loading={deleting}
        onConfirm={() => void handleDeleteQa()}
      />

      <AlertDialog
        open={Boolean(deletingBatch)}
        onOpenChange={(open) => { if (!open) setDeletingBatch(null); }}
        tone="danger"
        title="删除这条导入记录"
        description={`删除「${deletingBatch?.title ?? ''}」后可重新导入，已拆开保留的标准问答不会受影响。`}
        confirmLabel="确认删除"
        loading={deleting}
        onConfirm={() => {
          if (!deletingBatch) return;
          setDeleting(true);
          void merchantKbApi
            .deleteDocument(props.kb.id, deletingBatch.id)
            .then(() => { toast.success('已删除导入记录'); setDeletingBatch(null); props.onStatsChanged(); void loadQa(page); })
            .catch((err: unknown) => toast.error(err instanceof Error ? err.message : '删除失败'))
            .finally(() => setDeleting(false));
        }}
      />
    </div>
  );
}
