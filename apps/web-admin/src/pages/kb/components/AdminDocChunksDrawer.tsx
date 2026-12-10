import { useCallback, useEffect, useState } from 'react';
import { KB_CHUNK_TYPE_LABELS, KB_DOCUMENT_STATUS_LABELS } from '@lingshu/shared/kb-labels';
import { Drawer, EmptyState, InlineCallout, Pagination, StatusBadge, Surface, Tag, Text, toast } from '@lingshu/ui';
import { adminKbApi, type AdminDocChunkDto, type AdminPlatformDocDto } from '../../../api/kb-api';
import { getAdminDocStatusTone } from '../kb-admin-helpers';
import type { KbId } from '@lingshu/shared';

interface AdminDocChunksDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly kbId: KbId | null;
  readonly doc: AdminPlatformDocDto | null;
}

const PAGE_SIZE = 10;

/** 管理端只读查看一份资料或一次导入拆开后的片段 */
export function AdminDocChunksDrawer(props: AdminDocChunksDrawerProps) {
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [items, setItems] = useState<readonly AdminDocChunkDto[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (targetPage: number) => {
      if (!props.kbId || !props.doc) return;
      setLoading(true);
      try {
        const res = await adminKbApi.listPlatformDocChunks(props.kbId, props.doc.id, targetPage, PAGE_SIZE);
        setItems(res.items);
        setTotal(res.pagination.total);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '加载文档拆分失败');
      } finally {
        setLoading(false);
      }
    },
    [props.doc, props.kbId],
  );

  useEffect(() => {
    if (!props.open || !props.doc) return;
    setPage(1);
    void load(1);
  }, [props.open, props.doc, load]);

  const failed = props.doc?.status === 'FAILED' || props.doc?.status === 'REJECTED_UNSAFE';

  return (
    <Drawer
      open={props.open}
      onOpenChange={props.onOpenChange}
      size="md"
      title={props.doc ? `文档拆分 · ${props.doc.title}` : '文档拆分'}
      description="按入库后的片段查看正文。解析未完成时，这里不会有可检索的内容。"
    >
      <div className="space-y-4">
        {props.doc ? (
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={getAdminDocStatusTone(props.doc.status)} hint={failed ? props.doc.errorMessage : null}>
              {KB_DOCUMENT_STATUS_LABELS[props.doc.status]}
            </StatusBadge>
            <Text size="label" tone="muted" mono>
              {total} 条片段
            </Text>
          </div>
        ) : null}
        {failed ? (
          <InlineCallout tone="warn">{props.doc?.errorMessage?.trim() || '解析没有完成，当前没有可查看的拆分结果。'}</InlineCallout>
        ) : null}
        {loading ? (
          <Text size="body" tone="muted">
            正在加载拆分结果…
          </Text>
        ) : items.length === 0 ? (
          <EmptyState title="还没有拆分结果" description="文档生效后，段落和问答会逐条出现在这里。" />
        ) : (
          <div className="space-y-3">
            {items.map((chunk, index) => (
              <Surface key={chunk.id} tone="plain" radius="md" border="hairline" padding="md" className="space-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Text size="label" weight="semibold" mono>
                    #{(page - 1) * PAGE_SIZE + index + 1}
                  </Text>
                  <Tag tone="blue">{KB_CHUNK_TYPE_LABELS[chunk.chunkType]}</Tag>
                  {chunk.pageStart ? <Tag tone="gray">第 {chunk.pageStart} 页</Tag> : null}
                  <Tag tone={chunk.isEnabled ? 'green' : 'gray'}>{chunk.isEnabled ? '参与检索' : '已停用'}</Tag>
                </div>
                {chunk.sectionPath.length > 0 ? (
                  <Text as="p" size="label" tone="muted">
                    {chunk.sectionPath.join(' / ')}
                  </Text>
                ) : null}
                {chunk.qaQuestion ? (
                  <Text as="p" size="body" weight="medium">
                    {chunk.qaQuestion}
                  </Text>
                ) : null}
                <Text as="p" size="body" tone="muted" className="whitespace-pre-wrap">
                  {chunk.qaAnswer ?? chunk.content}
                </Text>
              </Surface>
            ))}
          </div>
        )}
        {total > PAGE_SIZE ? (
          <Pagination
            page={page}
            pageSize={PAGE_SIZE}
            total={total}
            onPageChange={(next) => {
              setPage(next);
              void load(next);
            }}
          />
        ) : null}
      </div>
    </Drawer>
  );
}
