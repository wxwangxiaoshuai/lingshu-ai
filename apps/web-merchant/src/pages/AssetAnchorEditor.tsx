import { Check, Volume2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BRAND_ANCHOR_LABELS, type AssetAnchorView, type AssetView, type CursorResult } from '@lingshu/shared';
import { Button, Modal, StatusBadge, Text, TextInput, toast } from '@lingshu/ui';
import { merchantFetch } from '../api-client';

const base = '/api/v1/merchant/assets';

function previewUrl(asset: AssetView) {
  if (asset.mediaType === 'AUDIO') return null;
  return base + '/' + asset.id + '/preview' + (asset.mediaType === 'VIDEO' ? '?cover=1' : '');
}

export interface AssetAnchorEditorProps {
  readonly slot: AssetAnchorView;
  readonly store: string;
  readonly close: () => void;
  readonly upload: () => void;
  readonly refresh: () => void;
}

export function AssetAnchorEditor({ slot, store, close, upload, refresh }: AssetAnchorEditorProps) {
  const [items, setItems] = useState<AssetView[]>(slot.items);
  const [choices, setChoices] = useState<readonly AssetView[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  const [confirmUpload, setConfirmUpload] = useState(false);

  const dirty = items.map((i) => i.id).join(',') !== slot.items.map((i) => i.id).join(',');

  async function fetchCandidates(nextCursor?: string | null) {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ limit: '40' });
      if (store) qs.set('storeId', store);
      if (nextCursor) qs.set('cursor', nextCursor);
      const page = await merchantFetch<CursorResult<AssetView>>(base + '?' + qs.toString());
      setCursor(page.nextCursor);
      const valid = page.items.filter((a) => a.light !== 'BLOCKED' && (!a.storeId || a.storeId === store));
      setChoices((old) => (nextCursor ? [...old, ...valid] : valid));
    } catch {
      toast.error('候选素材加载失败');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void fetchCandidates(null);
  }, [store]);

  async function save() {
    setSaving(true);
    try {
      const target = store ? { scope: 'STORE_ONLY' as const, storeId: store } : { scope: 'BRAND_SHARED' as const, storeId: null };
      const body = JSON.stringify({
        idempotencyKey: crypto.randomUUID(),
        target,
        revision: slot.revision,
        items: items.map((a) => ({ assetId: a.id, revision: a.revision })),
      });
      await merchantFetch(base + '/anchors/' + slot.slot, { method: 'PUT', body });
      toast.success('已保存锚点「' + BRAND_ANCHOR_LABELS[slot.slot] + '」');
      close();
      refresh();
    } catch {
      toast.error('锚点保存失败，请刷新后重试');
    } finally {
      setSaving(false);
    }
  }

  function togglePick(asset: AssetView) {
    if (items.some((i) => i.id === asset.id)) {
      setItems(items.filter((i) => i.id !== asset.id));
      return;
    }
    if (items.length >= 5) {
      toast.error('单个锚点最多绑定 5 条素材');
      return;
    }
    setItems([...items, asset]);
  }

  const keyword = search.trim().toLowerCase();
  const filteredChoices = choices.filter(
    (a) => !keyword || a.title.toLowerCase().includes(keyword) || a.tags.some((t) => t.toLowerCase().includes(keyword)),
  );

  return (
    <Modal
      appearance="library"
      size="lg"
      open
      title={(slot.items.length ? '管理锚点：' : '补充锚点：') + BRAND_ANCHOR_LABELS[slot.slot]}
      description="最多绑定 5 条，首条为 AI 优先使用的主视觉。"
      onOpenChange={(v) => { if (!v && !saving) close(); }}
      footer={
        <>
          <Text size="label" tone="muted" className="mr-auto">
            {dirty ? '有未保存的改动' : '未做修改'}
          </Text>
          <Button disabled={saving} onClick={close}>取消</Button>
          <Button disabled={saving || !dirty} variant="primary" onClick={save}>
            {saving ? '保存中…' : '保存锚点'}
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <div className="grid gap-2">
          <div className="flex items-center justify-between gap-2">
            <Text size="label" weight="semibold">已绑定 {items.length} / 5</Text>
            <Text size="label" tone="muted">点击「设为主视觉」可调整优先级</Text>
          </div>
          {items.length === 0 ? (
            <Text size="label" tone="muted" role="status">暂未绑定素材，请从下方缩略图网格点击勾选或上传新素材。</Text>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {items.map((item, idx) => {
                const thumb = previewUrl(item);
                return (
                  <div key={item.id} className="library-thumb-option flex items-center gap-2.5 p-2" data-selected={idx === 0}>
                    <div className="grid h-11 w-14 shrink-0 place-items-center overflow-hidden">
                      {thumb ? (
                        <img width={56} height={44} className="size-full object-cover" alt="" src={thumb} />
                      ) : (
                        <Volume2 aria-hidden size={18} />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        {idx === 0 && <StatusBadge tone="blue">主视觉</StatusBadge>}
                        <Text size="label" weight="semibold" truncate>{item.title}</Text>
                      </div>
                      {item.light === 'UNCHECKED' && <Text size="label" tone="muted">未体检 · AI 暂不使用</Text>}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {idx > 0 && (
                        <Button size="sm" variant="secondary" onClick={() => setItems([item, ...items.filter((a) => a.id !== item.id)])}>
                          设为主视觉
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => setItems(items.filter((a) => a.id !== item.id))}>
                        移出
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="grid gap-2.5 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Text size="label" weight="semibold">从素材库挑选（点击勾选）</Text>
            <div className="flex items-center gap-2">
              <TextInput
                type="search"
                autoComplete="off"
                aria-label="搜索候选素材"
                placeholder="搜索名称或标签…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-48"
              />
              <Button
                size="sm"
                variant="secondary"
                disabled={saving}
                onClick={() => (dirty ? setConfirmUpload(true) : upload())}
              >
                ＋ 上传新素材
              </Button>
            </div>
          </div>

          {confirmUpload && (
            <div role="alert" className="library-upload-warning flex flex-wrap items-center justify-between gap-2">
              <Text size="label">当前锚点有未保存的改动，直接上传将放弃这些改动。</Text>
              <div className="flex gap-1.5">
                <Button size="sm" variant="ghost" onClick={() => setConfirmUpload(false)}>继续编辑</Button>
                <Button size="sm" variant="secondary" onClick={upload}>放弃并上传</Button>
              </div>
            </div>
          )}

          {loading && choices.length === 0 ? (
            <Text size="label" tone="muted" role="status">正在加载候选素材…</Text>
          ) : filteredChoices.length === 0 ? (
            <Text size="label" tone="muted" role="status">暂无匹配的候选素材</Text>
          ) : (
            <div className="grid max-h-[280px] grid-cols-2 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-4">
              {filteredChoices.map((asset) => {
                const picked = items.some((i) => i.id === asset.id);
                const thumb = previewUrl(asset);
                return (
                  <Button
                    key={asset.id}
                    variant="ghost"
                    className="library-thumb-option relative grid h-auto w-full grid-cols-1 gap-0 p-0 text-left"
                    data-selected={picked}
                    aria-pressed={picked}
                    onClick={() => togglePick(asset)}
                  >
                    <span className="relative grid aspect-[1.45] w-full place-items-center overflow-hidden">
                      {thumb ? (
                        <img width={160} height={110} className="size-full object-cover" alt="" src={thumb} loading="lazy" />
                      ) : (
                        <Volume2 aria-hidden size={22} />
                      )}
                      {picked && (
                        <span className="library-badge library-thumb-check absolute right-1.5 top-1.5 grid size-5 place-items-center">
                          <Check aria-hidden size={12} />
                        </span>
                      )}
                    </span>
                    <span className="grid gap-0.5 p-2">
                      <Text size="label" weight="medium" truncate>{asset.title}</Text>
                      <Text size="label" tone="muted" truncate>{asset.aspectRatio ?? asset.mediaType}</Text>
                    </span>
                  </Button>
                );
              })}
            </div>
          )}

          {cursor && (
            <div className="flex justify-center">
              <Button size="sm" variant="secondary" disabled={loading} onClick={() => void fetchCandidates(cursor)}>
                {loading ? '加载中…' : '加载更多候选素材'}
              </Button>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
