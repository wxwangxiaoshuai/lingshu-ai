import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, MessageSquareText, Plus } from 'lucide-react';
import {
  Button,
  DataTable,
  EmptyState,
  Pagination,
  Switch,
  Tag,
  Text,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { merchantKbApi, type KbParentChunkDto, type MerchantKbDto } from '../../../api/kb-api';
import { formatDateTime, triggerBlobDownload } from '../kb-permissions';
import { KbQaBatchDrawer } from './KbQaBatchDrawer';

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

  const loadQa = useCallback(
    async (targetPage: number) => {
      setLoading(true);
      try {
        const res = await merchantKbApi.listQa(props.kb.id, targetPage, PAGE_SIZE);
        setRows(res.items);
        setTotal(res.pagination.total);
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
        cell: (row) => (
          <div className="max-w-[360px]">
            <Text as="p" size="body" tone="muted" className="line-clamp-2">
              {row.qaAnswer ?? row.content}
            </Text>
          </div>
        ),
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
    </div>
  );
}
