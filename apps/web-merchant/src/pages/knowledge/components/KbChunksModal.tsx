import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ArrowUpRight, Files, Image as ImageIcon, PenLine } from 'lucide-react';
import type { KbChunkAssetId, KbChunkEnabledFilter, KbId, KbParentChunkId } from '@lingshu/shared';
import { KB_CHUNK_TYPE_LABELS } from '@lingshu/shared/kb-labels';
import {
  Button,
  EmptyState,
  InlineCallout,
  KnowledgeChunkItem,
  KnowledgeChunkSummary,
  Modal,
  Pagination,
  SegmentedControl,
  Switch,
  Tag,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { merchantKbApi, type KbDocumentDto, type KbParentChunkDto } from '../../../api/kb-api';
import { isBillingBlockError } from '../kb-permissions';
import { useKbAssetPreview } from '../use-kb-asset-preview';

interface KbChunksModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly kbId: KbId;
  readonly doc: KbDocumentDto | null;
  readonly canWrite: boolean;
  readonly allowRawDownload?: boolean;
}

const PAGE_SIZE = 10;

/** AI 学习内容查看与纠错弹窗：支持关键词搜索、启用状态筛选、原位微调与打开原件 */
export function KbChunksModal(props: KbChunksModalProps) {
  const navigate = useNavigate();
  const { urls, ensureAssetUrl } = useKbAssetPreview();
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [keywordInput, setKeywordInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [enabledFilter, setEnabledFilter] = useState<KbChunkEnabledFilter>('all');
  const [items, setItems] = useState<readonly KbParentChunkDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [editingId, setEditingId] = useState<KbParentChunkId | null>(null);
  const [draftContent, setDraftContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [billingBlocked, setBillingBlocked] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{ readonly url: string; readonly caption: string } | null>(null);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(keywordInput.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [keywordInput]);

  const loadChunks = useCallback(
    async (targetPage: number) => {
      if (!props.doc) return;
      const seq = ++requestSeqRef.current;
      setLoading(true);
      try {
        const res = await merchantKbApi.listDocChunks(props.kbId, props.doc.id, targetPage, PAGE_SIZE, {
          keyword: keyword || undefined,
          enabled: enabledFilter,
        });
        if (seq !== requestSeqRef.current) return;
        setItems(res.items);
        setTotal(res.pagination.total);
        if (props.allowRawDownload !== false) {
          for (const chunk of res.items) {
            for (const asset of chunk.assets ?? []) void ensureAssetUrl(asset.id);
          }
        }
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        toast.error(err instanceof Error ? err.message : '加载学习内容失败');
      } finally {
        if (seq === requestSeqRef.current) setLoading(false);
      }
    },
    [props.kbId, props.doc, props.allowRawDownload, keyword, enabledFilter, ensureAssetUrl],
  );

  useEffect(() => {
    if (!props.open || !props.doc) return;
    setPage(1);
    setKeywordInput('');
    setKeyword('');
    setEnabledFilter('all');
    setEditingId(null);
    setBillingBlocked(null);
  }, [props.open, props.doc]);

  useEffect(() => {
    if (!props.open || !props.doc) return;
    setPage(1);
    void loadChunks(1);
  }, [props.open, props.doc, keyword, enabledFilter, loadChunks]);

  const handleToggle = async (chunk: KbParentChunkDto, nextEnabled: boolean) => {
    try {
      const updated = await merchantKbApi.updateChunk(props.kbId, chunk.id, { isEnabled: nextEnabled });
      setItems((prev) => prev.map((c) => (c.id === chunk.id ? { ...c, isEnabled: updated.isEnabled } : c)));
      toast.success(nextEnabled ? '已启用该段内容' : '已停用该段内容，AI 将不再引用');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '切换状态失败');
    }
  };

  const handleSaveEdit = async (chunkId: KbParentChunkId) => {
    const trimmed = draftContent.trim();
    if (!trimmed) { toast.error('内容不能为空'); return; }
    setSaving(true);
    setBillingBlocked(null);
    try {
      const updated = await merchantKbApi.updateChunk(props.kbId, chunkId, { content: trimmed });
      setItems((prev) => prev.map((c) => (c.id === chunkId ? { ...c, content: updated.content } : c)));
      setEditingId(null);
      toast.success('内容已修改并更新 AI 记忆');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '保存失败';
      if (isBillingBlockError(err)) setBillingBlocked(msg);
      else toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  const openOriginalDownload = async (pageNo?: number | null) => {
    if (!props.doc) return;
    try {
      const { downloadUrl } = await merchantKbApi.getDocumentDownloadUrl(props.kbId, props.doc.id);
      const isPdf = props.doc.originalFileName?.toLowerCase().endsWith('.pdf');
      window.open(isPdf && pageNo ? `${downloadUrl}#page=${pageNo}` : downloadUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '获取原件链接失败');
    }
  };

  const openLightbox = async (assetId: KbChunkAssetId, caption: string) => {
    const url = await ensureAssetUrl(assetId);
    if (!url) { toast.error('图片预览链接获取失败'); return; }
    setLightbox({ url, caption });
  };

  const canDownloadRaw =
    props.allowRawDownload !== false && (props.doc?.sourceType === 'FILE' || props.doc?.sourceType === 'IMAGE');

  return (
    <>
      <Modal
        open={props.open}
        onOpenChange={props.onOpenChange}
        size="lg"
        title={props.doc ? `AI 学习内容 · ${props.doc.title}` : 'AI 学习内容'}
        description={
          props.canWrite
            ? '查看 AI 从这份资料里提取的段落；如发现识别不准或过期内容，可直接修改或关闭开关。'
            : '当前为只读视图，可搜索并查看 AI 提取的知识段落。'
        }
      >
        <div className="space-y-4">
          {props.doc && (props.doc.status === 'FAILED' || props.doc.status === 'REJECTED_UNSAFE') ? (
            <InlineCallout tone="warn">{props.doc.errorMessage?.trim() || '学习未能完成，暂无可用内容。'}</InlineCallout>
          ) : null}

          {billingBlocked ? (
            <InlineCallout tone="warn">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>{billingBlocked}</span>
                <Button type="button" variant="primary" size="sm" onClick={() => { props.onOpenChange(false); void navigate('/settings/billing'); }}>
                  前往订阅与账本
                </Button>
              </div>
            </InlineCallout>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="w-full sm:w-64">
              <TextInput
                type="search"
                aria-label="搜索学习内容"
                placeholder="搜索段落关键词…"
                value={keywordInput}
                onChange={(e) => setKeywordInput(e.target.value)}
              />
            </div>
            <SegmentedControl
              aria-label="按启用状态筛选"
              value={enabledFilter}
              onValueChange={(v) => setEnabledFilter(v as KbChunkEnabledFilter)}
              options={[
                { value: 'all', label: '全部' },
                { value: 'enabled', label: '启用中' },
                { value: 'disabled', label: '已停用' },
              ]}
            />
          </div>

          <KnowledgeChunkSummary>
            <Files className="size-4 shrink-0" aria-hidden="true" />
            <Text size="body" weight="semibold" mono>共 {total} 段内容</Text>
            {canDownloadRaw ? (
              <div className="ml-auto">
                <Button type="button" variant="text" size="sm" onClick={() => void openOriginalDownload()}>
                  打开原件文件
                  <ArrowUpRight className="size-3.5" aria-hidden="true" />
                </Button>
              </div>
            ) : null}
          </KnowledgeChunkSummary>

          {loading ? (
            <Text size="body" tone="muted">正在加载内容…</Text>
          ) : items.length === 0 ? (
            <EmptyState
              title={keyword || enabledFilter !== 'all' ? '没有匹配的段落' : '还没有提取出学习内容'}
              description={keyword || enabledFilter !== 'all' ? '可尝试清空搜索词或切换筛选状态。' : '资料学习生效后，提取出的段落将显示在这里。'}
              actionLabel={keyword || enabledFilter !== 'all' ? '清除筛选' : undefined}
              onAction={keyword || enabledFilter !== 'all' ? () => { setKeywordInput(''); setKeyword(''); setEnabledFilter('all'); } : undefined}
            />
          ) : (
            <div className="space-y-3">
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
                          {chunk.pageNo ? <Text size="label" tone="muted">第 {chunk.pageNo} 页</Text> : null}
                          {chunk.sectionPath.length > 0 ? <Text size="label" tone="muted" truncate>{chunk.sectionPath.join(' / ')}</Text> : null}
                        </div>

                        {props.canWrite ? (
                          <div className="flex items-center gap-2">
                            <Switch checked={chunk.isEnabled} onCheckedChange={(checked) => void handleToggle(chunk, checked)} aria-label={`第 ${seqNo} 段参与回答`} />
                            <Text size="label" tone="muted">{chunk.isEnabled ? '启用中' : '已停用'}</Text>
                            {chunk.chunkType !== 'QA' && !isEditing ? (
                              <Button type="button" variant="text" size="sm" onClick={() => { setEditingId(chunk.id); setDraftContent(chunk.content); }}>
                                <PenLine className="size-3.5" aria-hidden="true" />
                                修改
                              </Button>
                            ) : null}
                          </div>
                        ) : (
                          <Text size="label" tone="muted">{chunk.isEnabled ? '启用中' : '已停用'}</Text>
                        )}
                      </div>

                      {isEditing ? (
                        <div className="space-y-2">
                          <Textarea value={draftContent} rows={5} aria-label="修改内容正文" onChange={(e) => setDraftContent(e.target.value)} />
                          <div className="flex items-center justify-end gap-2">
                            <Button type="button" variant="secondary" size="sm" onClick={() => setEditingId(null)}>取消</Button>
                            <Button type="button" variant="primary" size="sm" loading={saving} onClick={() => void handleSaveEdit(chunk.id)}>保存修改</Button>
                          </div>
                        </div>
                      ) : (
                        <Text as="p" size="body" tone={chunk.isEnabled ? 'default' : 'muted'} className="whitespace-pre-wrap">{chunk.content}</Text>
                      )}

                      {props.allowRawDownload !== false && (chunk.assets?.length ?? 0) > 0 ? (
                        <div className="flex flex-wrap gap-2 pt-1">
                          {chunk.assets!.map((asset) => {
                            const thumbUrl = urls[asset.id];
                            const label = asset.caption || (asset.pageNo ? `第 ${asset.pageNo} 页附图` : '内嵌附图');
                            return (
                              <Button key={asset.id} type="button" variant="secondary" size="sm" onClick={() => void openLightbox(asset.id, label)}>
                                {thumbUrl ? <img src={thumbUrl} alt={label} width={24} height={24} className="size-5 object-cover" /> : <ImageIcon className="size-3.5" aria-hidden="true" />}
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
                <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPageChange={(next) => { setPage(next); void loadChunks(next); }} />
              ) : null}
            </div>
          )}
        </div>
      </Modal>

      <Modal open={Boolean(lightbox)} onOpenChange={(open) => { if (!open) setLightbox(null); }} size="lg" title={lightbox?.caption ?? '附图预览'}>
        {lightbox ? (
          <div className="flex justify-center">
            <img src={lightbox.url} alt={lightbox.caption} width={960} height={640} className="max-h-[70vh] w-auto object-contain" />
          </div>
        ) : null}
      </Modal>
    </>
  );
}
