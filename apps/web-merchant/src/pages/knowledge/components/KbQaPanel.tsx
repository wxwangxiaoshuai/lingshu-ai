import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, MessageSquareText, Plus } from 'lucide-react';
import { KB_DOCUMENT_STATUS_LABELS } from '@lingshu/shared/kb-labels';
import {
  Accordion,
  AlertDialog,
  Button,
  DataTable,
  Divider,
  EmptyState,
  Pagination,
  StatusBadge,
  Switch,
  Tag,
  Text,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { merchantKbApi, type KbDocumentDto, type KbParentChunkDto, type MerchantKbDto } from '../../../api/kb-api';
import { formatDateTime, getDocumentStatusTone, isDocumentProcessing, triggerBlobDownload } from '../kb-permissions';
import { useKbSilentPolling } from '../use-kb-polling';
import { KbChunksDrawer } from './KbChunksDrawer';
import { KbQaBatchDrawer } from './KbQaBatchDrawer';

function QaAnswerText(props: { readonly text: string }) {
  const [open, setOpen] = useState(false);
  const long = props.text.length > 42;
  return (
    <div className="max-w-xl space-y-1">
      <Text as="p" size="body" tone="muted" className={open ? undefined : 'line-clamp-2'}>
        {props.text}
      </Text>
      {long ? (
        <Button type="button" variant="text" size="sm" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          {open ? '收起原文' : '查看原文'}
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

/** 商家端知识库右栏：标准 Q&A 列表、启停微调与 JSON/CSV 导出 */
export function KbQaPanel(props: KbQaPanelProps) {
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<readonly KbParentChunkDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingChunk, setEditingChunk] = useState<KbParentChunkDto | null>(null);
  const [batches, setBatches] = useState<readonly KbDocumentDto[]>([]);
  const [deletingBatch, setDeletingBatch] = useState<KbDocumentDto | null>(null);
  const [inspectBatch, setInspectBatch] = useState<KbDocumentDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadQa = useCallback(
    async (targetPage: number) => {
      setLoading(true);
      try {
        const [res, batchRes] = await Promise.all([
          merchantKbApi.listQa(props.kb.id, targetPage, PAGE_SIZE),
          merchantKbApi.listDocuments(props.kb.id, { page: 1, pageSize: 50, contentKind: 'qa_batch' }),
        ]);
        setRows(res.items);
        setTotal(res.pagination.total);
        setBatches(batchRes.items);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '加载 Q&A 列表失败');
      } finally {
        setLoading(false);
      }
    },
    [props.kb.id],
  );

  useEffect(() => {
    setPage(1);
    void loadQa(1);
  }, [props.kb.id, loadQa]);

  const batchProcessing = batches.some((batch) => isDocumentProcessing(batch.status));
  useKbSilentPolling(batchProcessing, async () => {
    await loadQa(page);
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

  const handleExport = async (format: 'json' | 'csv') => {
    try {
      const blob = await merchantKbApi.exportQaFile(props.kb.id, format);
      triggerBlobDownload(blob, `${props.kb.name}-qa.${format}`);
      toast.success(`已导出 ${format.toUpperCase()} 文件`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '导出失败');
    }
  };

  const columns: readonly DataTableColumn<KbParentChunkDto>[] = useMemo(
    () => [
      {
        key: 'question',
        header: '标准问 / 相似问',
        sticky: 'left',
        cell: (row) => (
          <div className="min-w-[220px] max-w-[300px] space-y-1">
            <Text as="p" size="body" weight="medium">
              {row.qaQuestion ?? '未命名问题'}
            </Text>
            {row.qaSimilarQuestions.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {row.qaSimilarQuestions.slice(0, 3).map((q) => (
                  <Tag key={q} tone="gray">
                    {q}
                  </Tag>
                ))}
                {row.qaSimilarQuestions.length > 3 ? (
                  <Text size="label" tone="muted">
                    +{row.qaSimilarQuestions.length - 3}
                  </Text>
                ) : null}
              </div>
            ) : null}
          </div>
        ),
      },
      {
        key: 'answer',
        header: '标准答复',
        cell: (row) => <QaAnswerText text={row.qaAnswer ?? row.content} />,
      },
      {
        key: 'enabled',
        header: '参与检索',
        cell: (row) =>
          props.canWrite ? (
            <Switch
              checked={row.isEnabled}
              onCheckedChange={(checked) => void handleToggle(row, checked)}
              aria-label={`启用问答 ${row.qaQuestion ?? row.id}`}
            />
          ) : (
            <Tag tone={row.isEnabled ? 'green' : 'gray'}>{row.isEnabled ? '已启用' : '已停用'}</Tag>
          ),
      },
      {
        key: 'updatedAt',
        header: '更新时间',
        cell: (row) => (
          <Text size="label" tone="muted" mono>
            {formatDateTime(row.updatedAt)}
          </Text>
        ),
      },
      ...(props.canWrite
        ? [
            {
              key: 'actions',
              header: '操作',
              sticky: 'right' as const,
              cell: (row: KbParentChunkDto) => (
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  onClick={() => {
                    setEditingChunk(row);
                    setDrawerOpen(true);
                  }}
                >
                  编辑
                </Button>
              ),
            },
          ]
        : []),
    ],
    [props.canWrite, handleToggle],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={() => void handleExport('json')}>
            <Download className="size-3.5" aria-hidden="true" />
            导出 JSON
          </Button>
          <Button type="button" variant="secondary" size="sm" onClick={() => void handleExport('csv')}>
            <Download className="size-3.5" aria-hidden="true" />
            导出 CSV
          </Button>
        </div>

        {props.canWrite ? (
          <Button
            type="button"
            variant="primary"
            onClick={() => {
              setEditingChunk(null);
              setDrawerOpen(true);
            }}
          >
            <Plus className="size-4" aria-hidden="true" />
            新增 Q&A
          </Button>
        ) : null}
      </div>

      {batches.length > 0 ? (
        <Accordion
          type="single"
          collapsible
          defaultValue={batchProcessing ? ['imports'] : []}
          items={[
            {
              value: 'imports',
              title: `导入记录（${batches.length} 批${batchProcessing ? ' · 解析中' : ''}）`,
              content: (
                <div className="space-y-1">
                  {batches.map((row, idx) => (
                    <div key={row.id}>
                      {idx > 0 ? <Divider className="my-1" /> : null}
                      <div className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <Button type="button" variant="text" size="sm" onClick={() => setInspectBatch(row)}>
                            {row.title}
                          </Button>
                          <StatusBadge
                            tone={getDocumentStatusTone(row.status)}
                            hint={
                              row.status === 'FAILED' || row.status === 'REJECTED_UNSAFE'
                                ? row.errorMessage?.trim() || '解析没有完成，问答原文没有留存，只能删除后重新导入。'
                                : null
                            }
                          >
                            {KB_DOCUMENT_STATUS_LABELS[row.status]}
                          </StatusBadge>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <Text size="label" tone="muted" mono>
                            {formatDateTime(row.updatedAt)}
                          </Text>
                          <Button type="button" variant="text" size="sm" onClick={() => setInspectBatch(row)}>
                            查看拆分
                          </Button>
                          {props.canWrite ? (
                            <Button type="button" variant="text" size="sm" onClick={() => setDeletingBatch(row)}>
                              删除
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ),
            },
          ]}
        />
      ) : null}

      {rows.length === 0 && !loading ? (
        <EmptyState
          icon={<MessageSquareText className="size-5" aria-hidden="true" />}
          title="暂无标准 Q&A"
          description={
            props.canWrite
              ? '录入高频客户问题与标准答复，或下载 JSON / CSV 模板批量导入。'
              : '该知识库尚未配置标准 Q&A。'
          }
          actionLabel={props.canWrite ? '新增标准 Q&A' : undefined}
          onAction={
            props.canWrite
              ? () => {
                  setEditingChunk(null);
                  setDrawerOpen(true);
                }
              : undefined
          }
        />
      ) : (
        <DataTable
          label="标准 Q&A 列表"
          columns={columns}
          rows={rows}
          getRowKey={(r) => r.id}
          loading={loading}
        />
      )}

      {total > PAGE_SIZE ? (
        <Pagination
          page={page}
          pageSize={PAGE_SIZE}
          total={total}
          onPageChange={(next) => {
            setPage(next);
            void loadQa(next);
          }}
        />
      ) : null}

      <KbChunksDrawer
        open={Boolean(inspectBatch)}
        onOpenChange={(open) => {
          if (!open) setInspectBatch(null);
        }}
        kbId={props.kb.id}
        doc={inspectBatch}
        canWrite={false}
      />
      <KbQaBatchDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        kbId={props.kb.id}
        editingChunk={editingChunk}
        onSaved={() => {
          props.onStatsChanged();
          void loadQa(1);
        }}
      />
      <AlertDialog
        open={Boolean(deletingBatch)}
        onOpenChange={(open) => {
          if (!open) setDeletingBatch(null);
        }}
        tone="danger"
        title="删除这条导入记录"
        description={`删除「${deletingBatch?.title ?? ''}」后，可以重新导入。已经拆开并保留的标准问答不会被一起删掉。`}
        confirmLabel="确认删除"
        loading={deleting}
        onConfirm={() => {
          if (!deletingBatch) return;
          setDeleting(true);
          void merchantKbApi
            .deleteDocument(props.kb.id, deletingBatch.id)
            .then(() => {
              toast.success('已删除这条导入');
              setDeletingBatch(null);
              void loadQa(page);
            })
            .catch((err: unknown) => toast.error(err instanceof Error ? err.message : '删除失败'))
            .finally(() => setDeleting(false));
        }}
      />
    </div>
  );
}
