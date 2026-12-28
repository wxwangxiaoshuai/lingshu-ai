import { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, MessageSquareText } from 'lucide-react';
import { KB_BIZ_SCOPE_CATEGORY_LABELS } from '@lingshu/shared';
import {
  Button,
  EmptyState,
  KnowledgeLightList,
  KnowledgeLightRow,
  Modal,
  Pagination,
  SegmentedControl,
  StatusBadge,
  Tag,
  Text,
  toast,
} from '@lingshu/ui';
import {
  merchantKbApi,
  type KbDocumentDto,
  type KbParentChunkDto,
  type PlatformCatalogKbDto,
} from '../../../api/kb-api';
import { formatDateTime } from '../kb-permissions';

interface KbPlatformPreviewModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly kb: PlatformCatalogKbDto | null;
  readonly canMount: boolean;
  readonly busy: boolean;
  readonly onMount: (kb: PlatformCatalogKbDto) => void;
  readonly onRequestUnmount: (kb: PlatformCatalogKbDto) => void;
}

const PAGE_SIZE = 8;

/** 官方行业库先预览后挂载居中弹窗（只读浏览资料清单与标准问答，不提供原件下载） */
export function KbPlatformPreviewModal(props: KbPlatformPreviewModalProps) {
  const { kb } = props;
  const [view, setView] = useState<'DOCS' | 'QA'>('DOCS');
  const [page, setPage] = useState(1);
  const [docs, setDocs] = useState<readonly KbDocumentDto[]>([]);
  const [qas, setQas] = useState<readonly KbParentChunkDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const requestSeqRef = useRef(0);

  const loadContent = useCallback(
    async (targetView: 'DOCS' | 'QA', targetPage: number) => {
      if (!kb) return;
      const seq = ++requestSeqRef.current;
      setLoading(true);
      try {
        if (targetView === 'DOCS') {
          const res = await merchantKbApi.listDocuments(kb.id, { page: targetPage, pageSize: PAGE_SIZE, contentKind: 'material' });
          if (seq !== requestSeqRef.current) return;
          setDocs(res.items);
          setTotal(res.pagination.total);
        } else {
          const res = await merchantKbApi.listQa(kb.id, targetPage, PAGE_SIZE);
          if (seq !== requestSeqRef.current) return;
          setQas(res.items);
          setTotal(res.pagination.total);
        }
      } catch (err) {
        if (seq === requestSeqRef.current) {
          toast.error(err instanceof Error ? err.message : '加载行业库预览内容失败');
        }
      } finally {
        if (seq === requestSeqRef.current) setLoading(false);
      }
    },
    [kb],
  );

  useEffect(() => {
    if (!props.open || !kb) return;
    setView('DOCS');
    setPage(1);
    void loadContent('DOCS', 1);
  }, [props.open, kb, loadContent]);

  if (!kb) return null;
  const bizLabel = kb.bizScope ? (KB_BIZ_SCOPE_CATEGORY_LABELS[kb.bizScope] ?? kb.bizScope) : null;

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      size="lg"
      title={kb.name}
      description={kb.description || '平台官方维护的行业通用资料与标准问答，挂载后即可供门店数字员工参考。'}
      footer={
        <div className="flex items-center justify-between gap-2">
          <Text size="label" tone="muted" mono>{kb.docCount} 份资料 · {kb.chunkCount} 条内容</Text>
          <div className="flex items-center gap-2">
            <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>关闭</Button>
            {props.canMount ? (
              <Button
                type="button"
                variant={kb.mounted ? 'danger-outline' : 'primary'}
                loading={props.busy}
                onClick={() => (kb.mounted ? props.onRequestUnmount(kb) : props.onMount(kb))}
              >
                {kb.mounted ? '取消挂载' : '一键挂载使用'}
              </Button>
            ) : null}
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={kb.mounted ? 'green' : 'gray'}>{kb.mounted ? '已挂载' : '未挂载'}</StatusBadge>
            {bizLabel ? <Tag tone="blue">{bizLabel}</Tag> : null}
          </div>
          <SegmentedControl
            aria-label="预览官方行业库内容类型"
            value={view}
            onValueChange={(v) => {
              const next = v as 'DOCS' | 'QA';
              setView(next);
              setPage(1);
              void loadContent(next, 1);
            }}
            options={[
              { value: 'DOCS', label: '包含资料' },
              { value: 'QA', label: '标准问答' },
            ]}
          />
        </div>

        {loading ? (
          <div role="status" aria-live="polite"><Text size="body" tone="muted">正在加载预览内容…</Text></div>
        ) : view === 'DOCS' ? (
          docs.length === 0 ? (
            <EmptyState title="暂无资料文档" description="该行业库暂未收录文档资料，可切换查看「标准问答」。" />
          ) : (
            <KnowledgeLightList>
              {docs.map((doc) => (
                <KnowledgeLightRow key={doc.id}>
                  <FileText className="size-4 shrink-0" aria-hidden="true" />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <Text size="body" weight="medium">{doc.title}</Text>
                    <Text as="p" size="label" tone="muted" mono>更新于 {formatDateTime(doc.updatedAt)}</Text>
                  </div>
                </KnowledgeLightRow>
              ))}
            </KnowledgeLightList>
          )
        ) : qas.length === 0 ? (
          <EmptyState title="暂无标准问答" description="该行业库暂未收录标准问答。" />
        ) : (
          <KnowledgeLightList>
            {qas.map((qa) => (
              <KnowledgeLightRow key={qa.id}>
                <MessageSquareText className="size-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0 flex-1 space-y-1">
                  <Text size="body" weight="medium">{qa.qaQuestion ?? '未命名问题'}</Text>
                  <Text as="p" size="label" tone="muted" className="line-clamp-3 whitespace-pre-wrap">
                    {qa.qaAnswer ?? qa.content}
                  </Text>
                </div>
              </KnowledgeLightRow>
            ))}
          </KnowledgeLightList>
        )}

        {total > PAGE_SIZE ? (
          <Pagination
            page={page}
            pageSize={PAGE_SIZE}
            total={total}
            onPageChange={(next) => {
              setPage(next);
              void loadContent(view, next);
            }}
          />
        ) : null}
      </div>
    </Modal>
  );
}
