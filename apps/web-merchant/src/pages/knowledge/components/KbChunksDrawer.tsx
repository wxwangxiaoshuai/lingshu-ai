import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { Image as ImageIcon } from 'lucide-react';
import type { KbChunkAssetId, KbId, KbParentChunkId } from '@lingshu/shared';
import { KB_CHUNK_TYPE_LABELS } from '@lingshu/shared/kb-labels';
import {
  Button,
  Drawer,
  EmptyState,
  InlineCallout,
  Modal,
  Pagination,
  Surface,
  Switch,
  Tag,
  Text,
  Textarea,
  toast,
} from '@lingshu/ui';
import { merchantKbApi, type KbDocumentDto, type KbParentChunkDto } from '../../../api/kb-api';
import { isBillingBlockError } from '../kb-permissions';
import { useKbAssetPreview } from '../use-kb-asset-preview';

interface KbChunksDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly kbId: KbId;
  readonly doc: KbDocumentDto | null;
  readonly canWrite: boolean;
}

const PAGE_SIZE = 10;

/** 640px 文档切片浏览与原位微调抽屉（附带内嵌图受控签名缩略与灯箱放大） */
export function KbChunksDrawer(props: KbChunksDrawerProps) {
  const navigate = useNavigate();
  const { urls, ensureAssetUrl } = useKbAssetPreview();
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [items, setItems] = useState<readonly KbParentChunkDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [editingId, setEditingId] = useState<KbParentChunkId | null>(null);
  const [draftContent, setDraftContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [billingBlocked, setBillingBlocked] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{ readonly url: string; readonly caption: string } | null>(null);

  const loadChunks = useCallback(async (targetPage: number) => {
    if (!props.doc) return;
    setLoading(true);
    try {
      const res = await merchantKbApi.listDocChunks(props.kbId, props.doc.id, targetPage, PAGE_SIZE);
      setItems(res.items);
      setTotal(res.pagination.total);
      for (const chunk of res.items) {
        for (const asset of chunk.assets ?? []) {
          void ensureAssetUrl(asset.id);
        }
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载切片失败');
    } finally {
      setLoading(false);
    }
  }, [props.kbId, props.doc, ensureAssetUrl]);

  useEffect(() => {
    if (!props.open || !props.doc) return;
    setPage(1);
    setEditingId(null);
    setBillingBlocked(null);
    void loadChunks(1);
  }, [props.open, props.doc, loadChunks]);

  const handleToggle = async (chunk: KbParentChunkDto, nextEnabled: boolean) => {
    try {
      const updated = await merchantKbApi.updateChunk(props.kbId, chunk.id, { isEnabled: nextEnabled });
      setItems((prev) => prev.map((c) => (c.id === chunk.id ? { ...c, isEnabled: updated.isEnabled } : c)));
      toast.success(nextEnabled ? '已启用该片段参与检索' : '已停用该片段');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '切换状态失败');
    }
  };

  const handleSaveEdit = async (chunkId: KbParentChunkId) => {
    const trimmed = draftContent.trim();
    if (!trimmed) {
      toast.error('切片正文不能为空');
      return;
    }
    setSaving(true);
    setBillingBlocked(null);
    try {
      const updated = await merchantKbApi.updateChunk(props.kbId, chunkId, { content: trimmed });
      setItems((prev) => prev.map((c) => (c.id === chunkId ? { ...c, content: updated.content } : c)));
      setEditingId(null);
      toast.success('片段内容已更新并重新计算索引');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '保存微调失败';
      if (isBillingBlockError(err)) {
        setBillingBlocked(msg);
      } else {
        toast.error(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  const openLightbox = async (assetId: KbChunkAssetId, caption: string) => {
    const url = await ensureAssetUrl(assetId);
    if (!url) {
      toast.error('图片预览链接获取失败，请稍后重试');
      return;
    }
    setLightbox({ url, caption });
  };

  return (
    <>
      <Drawer
        open={props.open}
        onOpenChange={props.onOpenChange}
        size="md"
        title={props.doc ? `文档拆分 · ${props.doc.title}` : '文档拆分'}
        description={
          props.canWrite
            ? '这里是入库后的片段。可停用无关段落，或直接改正文，保存后会更新检索索引。'
            : '这里是入库后的片段。当前为只读，可以查看段落和附带图片。'
        }
      >
        <div className="space-y-4">
          {!props.canWrite ? (
            <InlineCallout tone="info">当前为只读视图，片段内容不可编辑或停用。</InlineCallout>
          ) : null}
          {props.doc && (props.doc.status === 'FAILED' || props.doc.status === 'REJECTED_UNSAFE') ? (
            <InlineCallout tone="warn">
              {props.doc.errorMessage?.trim() || '解析没有完成，这里还没有可查看的片段。'}
            </InlineCallout>
          ) : null}

          {billingBlocked ? (
            <InlineCallout tone="warn">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>{billingBlocked}</span>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    props.onOpenChange(false);
                    void navigate('/settings/billing');
                  }}
                >
                  前往订阅与账本
                </Button>
              </div>
            </InlineCallout>
          ) : null}

          {loading ? (
            <Text size="body" tone="muted">正在加载切片内容…</Text>
          ) : items.length === 0 ? (
            <EmptyState
              title="还没有拆分结果"
              description={
                props.doc?.status === 'FAILED' || props.doc?.status === 'REJECTED_UNSAFE'
                  ? '这次导入没有留下可检索的片段。问答原文没有落盘，需要删除后重新导入。'
                  : '文档生效后，段落和问答会逐条出现在这里。'
              }
            />
          ) : (
            <div className="space-y-3">
              {items.map((chunk, idx) => {
                const isEditing = editingId === chunk.id;
                return (
                  <Surface key={chunk.id} tone="plain" radius="md" border="hairline" padding="md" className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Text size="label" weight="semibold" mono>
                          #{(page - 1) * PAGE_SIZE + idx + 1}
                        </Text>
                        <Tag tone="blue">{KB_CHUNK_TYPE_LABELS[chunk.chunkType]}</Tag>
                        {chunk.pageNo ? <Tag tone="gray">第 {chunk.pageNo} 页</Tag> : null}
                        {chunk.sectionPath.length > 0 ? (
                          <Text size="label" tone="muted" truncate>
                            {chunk.sectionPath.join(' / ')}
                          </Text>
                        ) : null}
                      </div>
                      {props.canWrite ? (
                        <div className="flex items-center gap-2">
                          <Switch
                            checked={chunk.isEnabled}
                            onCheckedChange={(checked) => void handleToggle(chunk, checked)}
                            aria-label={`启用片段 ${(page - 1) * PAGE_SIZE + idx + 1}`}
                          />
                          {chunk.chunkType !== 'QA' && !isEditing ? (
                            <Button
                              type="button"
                              variant="text"
                              size="sm"
                              onClick={() => {
                                setEditingId(chunk.id);
                                setDraftContent(chunk.content);
                              }}
                            >
                              微调
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    {isEditing ? (
                      <div className="space-y-2">
                        <Textarea
                          value={draftContent}
                          rows={6}
                          aria-label="编辑切片正文"
                          onChange={(e) => setDraftContent(e.target.value)}
                        />
                        <div className="flex items-center justify-end gap-2">
                          <Button type="button" variant="secondary" size="sm" onClick={() => setEditingId(null)}>
                            取消
                          </Button>
                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            loading={saving}
                            onClick={() => void handleSaveEdit(chunk.id)}
                          >
                            保存微调
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <Text as="p" size="body" tone={chunk.isEnabled ? 'default' : 'muted'} className="whitespace-pre-wrap">
                        {chunk.content}
                      </Text>
                    )}

                    {(chunk.assets?.length ?? 0) > 0 ? (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {chunk.assets!.map((asset) => {
                          const thumbUrl = urls[asset.id];
                          const label = asset.caption || (asset.pageNo ? `第 ${asset.pageNo} 页附图` : '内嵌附图');
                          return (
                            <Button
                              key={asset.id}
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => void openLightbox(asset.id, label)}
                            >
                              {thumbUrl ? (
                                <img
                                  src={thumbUrl}
                                  alt={label}
                                  width={24}
                                  height={24}
                                  className="size-5 object-cover"
                                />
                              ) : (
                                <ImageIcon className="size-3.5" aria-hidden="true" />
                              )}
                              <span>{label}</span>
                            </Button>
                          );
                        })}
                      </div>
                    ) : null}
                  </Surface>
                );
              })}

              {total > PAGE_SIZE ? (
                <Pagination
                  page={page}
                  pageSize={PAGE_SIZE}
                  total={total}
                  onPageChange={(next) => {
                    setPage(next);
                    void loadChunks(next);
                  }}
                />
              ) : null}
            </div>
          )}
        </div>
      </Drawer>

      <Modal
        open={Boolean(lightbox)}
        onOpenChange={(open) => {
          if (!open) setLightbox(null);
        }}
        size="lg"
        title={lightbox?.caption ?? '附图预览'}
      >
        {lightbox ? (
          <div className="flex justify-center">
            <img
              src={lightbox.url}
              alt={lightbox.caption}
              width={960}
              height={640}
              className="max-h-[70vh] w-auto object-contain"
            />
          </div>
        ) : null}
      </Modal>
    </>
  );
}
