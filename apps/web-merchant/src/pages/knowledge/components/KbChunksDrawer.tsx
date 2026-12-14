import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ArrowUpRight, Files, Image as ImageIcon, PenLine } from 'lucide-react';
import type { KbChunkAssetId, KbId, KbParentChunkId } from '@lingshu/shared';
import { KB_CHUNK_TYPE_LABELS } from '@lingshu/shared/kb-labels';
import {
  Button,
  Drawer,
  EmptyState,
  InlineCallout,
  KnowledgeChunkItem,
  KnowledgeChunkSummary,
  Modal,
  Pagination,
  Switch,
  Tag,
  Text,
  Textarea,
  toast,
} from '@lingshu/ui';
import { merchantKbApi, type KbDocumentDto, type KbParentChunkDto } from '../../../api/kb-api';
import { isBillingBlockError } from '../kb-permissions';
import { useKbAssetPreview } from '../use-kb-asset-preview';
import { KbSourcePreviewPane } from './KbSourcePreviewPane';

interface KbChunksDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly kbId: KbId;
  readonly doc: KbDocumentDto | null;
  readonly canWrite: boolean;
  readonly initialMode?: 'chunks' | 'source';
}

const PAGE_SIZE = 10;

/** 640px 文档分片与原件对照抽屉（对齐 957 knowledge.html#chunks & #source） */
export function KbChunksDrawer(props: KbChunksDrawerProps) {
  const navigate = useNavigate();
  const { urls, ensureAssetUrl } = useKbAssetPreview();
  const [viewMode, setViewMode] = useState<'chunks' | 'source'>('chunks');
  const [sourceFocusChunkId, setSourceFocusChunkId] = useState<KbParentChunkId | null>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [items, setItems] = useState<readonly KbParentChunkDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [editingId, setEditingId] = useState<KbParentChunkId | null>(null);
  const [draftContent, setDraftContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [billingBlocked, setBillingBlocked] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{ readonly url: string; readonly caption: string } | null>(null);
  const requestSeqRef = useRef(0);

  const loadChunks = useCallback(
    async (targetPage: number) => {
      if (!props.doc) return;
      const seq = ++requestSeqRef.current;
      setLoading(true);
      try {
        const res = await merchantKbApi.listDocChunks(props.kbId, props.doc.id, targetPage, PAGE_SIZE);
        if (seq !== requestSeqRef.current) return;
        setItems(res.items);
        setTotal(res.pagination.total);
        for (const chunk of res.items) {
          for (const asset of chunk.assets ?? []) void ensureAssetUrl(asset.id);
        }
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        toast.error(err instanceof Error ? err.message : '加载切片失败');
      } finally {
        if (seq === requestSeqRef.current) setLoading(false);
      }
    },
    [props.kbId, props.doc, ensureAssetUrl],
  );

  useEffect(() => {
    if (!props.open || !props.doc) return;
    setPage(1);
    setEditingId(null);
    setBillingBlocked(null);
    setSourceFocusChunkId(null);
    setViewMode(props.initialMode ?? 'chunks');
    void loadChunks(1);
  }, [props.open, props.doc, props.initialMode, loadChunks]);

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
      if (isBillingBlockError(err)) setBillingBlocked(msg);
      else toast.error(msg);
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

  const openOriginalDownload = async (pageNo?: number | null) => {
    if (!props.doc) return;
    try {
      const { downloadUrl } = await merchantKbApi.getDocumentDownloadUrl(props.kbId, props.doc.id);
      const isPdf = props.doc.originalFileName?.toLowerCase().endsWith('.pdf');
      const targetUrl = isPdf && pageNo ? `${downloadUrl}#page=${pageNo}` : downloadUrl;
      window.open(targetUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '获取原件链接失败');
    }
  };

  const focusChunk = useMemo(
    () => items.find((c) => c.id === sourceFocusChunkId) ?? items[0] ?? null,
    [items, sourceFocusChunkId],
  );
  const sourcePageNo = focusChunk?.pageNo ?? null;
  const sourcePageChunks = useMemo(
    () => (sourcePageNo ? items.filter((c) => c.pageNo === sourcePageNo) : items),
    [items, sourcePageNo],
  );
  const enabledCount = items.filter((c) => c.isEnabled).length;
  const canDownloadRaw = props.doc?.sourceType === 'FILE' || props.doc?.sourceType === 'IMAGE';

  return (
    <>
      <Drawer
        open={props.open}
        onOpenChange={props.onOpenChange}
        size="md"
        title={viewMode === 'source' ? '预览原件' : props.doc ? `文档拆分 · ${props.doc.title}` : '文档拆分'}
        description={
          viewMode === 'source'
            ? `${props.doc?.title ?? ''}${sourcePageNo ? ` · 第 ${sourcePageNo} 页` : ''}`
            : props.canWrite
              ? '可停用无关段落或原位微调正文，保存后会重新计算检索索引。'
              : '当前为只读视图，可查看段落与附图。'
        }
      >
        <div className="space-y-4">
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
                  ? '这次导入没有留下可检索的片段，请检查原件或重试解析。'
                  : '文档生效后，段落和问答会逐条出现在这里。'
              }
            />
          ) : viewMode === 'source' ? (
            <KbSourcePreviewPane
              doc={props.doc}
              focusChunk={focusChunk}
              pageChunks={sourcePageChunks}
              urls={urls}
              canDownloadRaw={canDownloadRaw}
              onBack={() => setViewMode('chunks')}
              onOpenDownload={(pageNo) => void openOriginalDownload(pageNo)}
              onOpenLightbox={(assetId, caption) => void openLightbox(assetId, caption)}
            />
          ) : (
            <div className="space-y-3">
              <KnowledgeChunkSummary>
                <Files className="size-4 shrink-0" aria-hidden="true" />
                <Text size="body" weight="semibold" mono>{total} 个片段</Text>
                <Text size="label" tone="muted">· 当前页 {enabledCount} 个参与检索</Text>
                <div className="ml-auto">
                  <Button
                    type="button"
                    variant="text"
                    size="sm"
                    onClick={() => {
                      setSourceFocusChunkId(items[0]?.id ?? null);
                      setViewMode('source');
                    }}
                  >
                    预览原件
                    <ArrowUpRight className="size-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </KnowledgeChunkSummary>

              {!props.canWrite ? (
                <Text as="p" size="label" tone="muted">只读视图，可查看片段与附图。</Text>
              ) : null}

              <div>
                {items.map((chunk, idx) => {
                  const isEditing = editingId === chunk.id;
                  const seqNo = String((page - 1) * PAGE_SIZE + idx + 1).padStart(2, '0');
                  return (
                    <KnowledgeChunkItem key={chunk.id} disabled={!chunk.isEnabled} className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Text size="label" weight="semibold" mono>#{seqNo}</Text>
                          <Tag tone="blue">{KB_CHUNK_TYPE_LABELS[chunk.chunkType]}</Tag>
                          {chunk.pageNo ? (
                            <Button
                              type="button"
                              variant="text"
                              size="sm"
                              onClick={() => {
                                setSourceFocusChunkId(chunk.id);
                                setViewMode('source');
                              }}
                            >
                              第 {chunk.pageNo} 页
                            </Button>
                          ) : null}
                          {chunk.sectionPath.length > 0 ? (
                            <Text size="label" tone="muted" truncate>{chunk.sectionPath.join(' / ')}</Text>
                          ) : null}
                        </div>

                        {props.canWrite ? (
                          <div className="flex items-center gap-2">
                            <Switch
                              checked={chunk.isEnabled}
                              onCheckedChange={(checked) => void handleToggle(chunk, checked)}
                              aria-label={`片段 ${seqNo} 参与检索`}
                            />
                            <Text size="label" tone="muted">{chunk.isEnabled ? '参与检索' : '已停用'}</Text>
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
                                <PenLine className="size-3.5" aria-hidden="true" />
                                微调
                              </Button>
                            ) : null}
                          </div>
                        ) : (
                          <Text size="label" tone="muted">{chunk.isEnabled ? '只读' : '已停用'}</Text>
                        )}
                      </div>

                      {isEditing ? (
                        <div className="space-y-2">
                          <Textarea
                            value={draftContent}
                            rows={5}
                            aria-label="编辑切片正文"
                            onChange={(e) => setDraftContent(e.target.value)}
                          />
                          <div className="flex items-center justify-between gap-2">
                            <Text size="label" tone="muted">保存后会重新计算检索索引</Text>
                            <div className="flex items-center gap-2">
                              <Button type="button" variant="secondary" size="sm" onClick={() => setEditingId(null)}>
                                取消
                              </Button>
                              <Button type="button" variant="primary" size="sm" loading={saving} onClick={() => void handleSaveEdit(chunk.id)}>
                                保存微调
                              </Button>
                            </div>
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
                              <Button key={asset.id} type="button" variant="secondary" size="sm" onClick={() => void openLightbox(asset.id, label)}>
                                {thumbUrl ? (
                                  <img src={thumbUrl} alt={label} width={24} height={24} className="size-5 object-cover" />
                                ) : (
                                  <ImageIcon className="size-3.5" aria-hidden="true" />
                                )}
                                <span>{label}</span>
                              </Button>
                            );
                          })}
                        </div>
                      ) : null}
                    </KnowledgeChunkItem>
                  );
                })}
              </div>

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
            <img src={lightbox.url} alt={lightbox.caption} width={960} height={640} className="max-h-[70vh] w-auto object-contain" />
          </div>
        ) : null}
      </Modal>
    </>
  );
}
