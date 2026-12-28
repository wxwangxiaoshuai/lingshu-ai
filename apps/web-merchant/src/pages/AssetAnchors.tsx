import { ChevronDown, ChevronUp } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BRAND_ANCHOR_LABELS, type AssetAnchorView } from '@lingshu/shared';
import { Button, Heading, LibraryAnchor, SelectInput, StatusBadge, Text, toast } from '@lingshu/ui';
import { merchantFetch } from '../api-client';
import { useMerchantReadOnly, useMerchantSession } from '../session/merchant-session';
import { AssetAnchorEditor } from './AssetAnchorEditor';

const base = '/api/v1/merchant/assets';
const EXPANDED_STORAGE_KEY = 'ls:assets:anchors-expanded';

function readInitialExpanded(): boolean {
  try {
    return window.localStorage.getItem(EXPANDED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export interface AssetAnchorsProps {
  readonly version: number;
  readonly store: string;
  readonly selected?: string;
  readonly editSlotRequest?: AssetAnchorView['slot'];
  readonly onEditSlotHandled?: () => void;
  readonly onSlotsLoaded?: (slots: readonly AssetAnchorView[]) => void;
  readonly select: (slot: string, store: string) => void;
  readonly upload: (slot: AssetAnchorView['slot'], store: string) => void;
  readonly refresh: () => void;
}

export function AssetAnchors({
  store,
  version,
  selected,
  editSlotRequest,
  onEditSlotHandled,
  onSlotsLoaded,
  select,
  upload,
  refresh,
}: AssetAnchorsProps) {
  const { stores, currentStoreId, user } = useMerchantSession();
  const [slots, setSlots] = useState<AssetAnchorView[]>([]);
  const [editing, setEditing] = useState<AssetAnchorView>();
  const [expanded, setExpanded] = useState<boolean>(readInitialExpanded);
  const manage = !useMerchantReadOnly() && (
    user?.role === 'tenant_owner' || (user?.role === 'store_manager' && !!store && store === currentStoreId)
  );

  useEffect(() => {
    const request = new AbortController();
    void merchantFetch<AssetAnchorView[]>(base + '/anchors' + (store ? '?storeId=' + store : ''), { signal: request.signal })
      .then((data) => {
        if (request.signal.aborted) return;
        setSlots(data);
        onSlotsLoaded?.(data);
      })
      .catch(() => {
        if (!request.signal.aborted) toast.error('锚点加载失败');
      });
    return () => request.abort();
  }, [store, version]);

  useEffect(() => {
    if (!editSlotRequest || !slots.length) return;
    const found = slots.find((s) => s.slot === editSlotRequest);
    if (found) setEditing(found);
    onEditSlotHandled?.();
  }, [editSlotRequest, slots, onEditSlotHandled]);

  function toggleExpanded() {
    const next = !expanded;
    setExpanded(next);
    try {
      window.localStorage.setItem(EXPANDED_STORAGE_KEY, next ? '1' : '0');
    } catch {
      /* 忽略隐私模式写入限制 */
    }
  }

  const configuredCount = slots.filter((s) => s.items.length > 0).length;
  const fallback = slots.find((s) => s.fallback && s.items[0]?.light === 'UNCHECKED');
  const [showResult, setShowResult] = useState('');

  return (
    <>
      {fallback?.fallback && (
        <section className="library-anchors mb-3 flex flex-wrap items-center gap-3" aria-live="polite">
          <Text size="label" weight="semibold">
            {showResult === fallback.fallback.id
              ? 'AI 选用全品牌素材「' + fallback.fallback.title + '」，本店原主视觉仍保留。'
              : fallback.items[0]?.title + ' · 未体检，AI 暂不使用。本店暂无其他可用素材，已回退至全品牌' + BRAND_ANCHOR_LABELS[fallback.slot] + '。'}
          </Text>
          <Button size="sm" disabled={showResult === fallback.fallback.id} onClick={() => setShowResult(fallback.fallback!.id)}>
            查看取材结果
          </Button>
        </section>
      )}

      <section className={expanded ? 'library-anchors mt-3' : 'library-anchors-strip mt-3'} aria-label="品牌视觉锚点">
        {!expanded ? (
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex shrink-0 items-center gap-1.5 pr-1">
              <Text size="label" weight="semibold">品牌锚点</Text>
              <StatusBadge tone="blue">{configuredCount}/7</StatusBadge>
            </div>
            <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-0.5">
              {slots.map((s) => {
                const main = s.items[0];
                return (
                  <LibraryAnchor
                    key={s.slot}
                    compact
                    count={s.items.length}
                    label={BRAND_ANCHOR_LABELS[s.slot]}
                    title={main?.title}
                    selected={selected === s.slot}
                    manage={manage}
                    onManage={() => setEditing(s)}
                    onClick={() => (main ? select(selected === s.slot ? '' : s.slot, store) : setEditing(s))}
                    preview={main && main.mediaType !== 'AUDIO' ? base + '/' + main.id + '/preview' + (main.mediaType === 'VIDEO' ? '?cover=1' : '') : undefined}
                  />
                );
              })}
            </div>
            {stores.length > 1 && (
              <SelectInput
                controlSize="md"
                aria-label="锚点范围"
                className="w-auto"
                options={[
                  { value: '', label: '全品牌锚点' },
                  ...stores
                    .filter((s) => user?.role === 'tenant_owner' || s.id === currentStoreId)
                    .map((s) => ({ value: s.id, label: s.name })),
                ]}
                value={store}
                onValueChange={(s) => select('', s)}
              />
            )}
            <Button variant="ghost" size="sm" aria-expanded={false} onClick={toggleExpanded}>
              展开大图 <ChevronDown aria-hidden size={14} />
            </Button>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Heading level={2} size="section">品牌视觉锚点</Heading>
              <Text size="label" tone="muted">已配置 {configuredCount} / 7 · AI 创作优先使用</Text>
              {stores.length > 1 && (
                <SelectInput
                  controlSize="md"
                  aria-label="锚点范围"
                  className="ml-auto w-auto"
                  options={[
                    { value: '', label: '全品牌默认锚点' },
                    ...stores
                      .filter((s) => user?.role === 'tenant_owner' || s.id === currentStoreId)
                      .map((s) => ({ value: s.id, label: s.name + '（本店覆写）' })),
                  ]}
                  value={store}
                  onValueChange={(s) => select('', s)}
                />
              )}
              <Button variant="ghost" size="sm" className={stores.length > 1 ? '' : 'ml-auto'} aria-expanded={true} onClick={toggleExpanded}>
                收起为紧凑条 <ChevronUp aria-hidden size={14} />
              </Button>
            </div>
            <div className="mt-3 flex gap-2.5 overflow-x-auto max-[1120px]:[&>div]:min-w-[136px] min-[1121px]:grid min-[1121px]:grid-cols-7">
              {slots.map((s) => {
                const main = s.items[0];
                return (
                  <LibraryAnchor
                    key={s.slot}
                    label={BRAND_ANCHOR_LABELS[s.slot]}
                    title={main?.title}
                    selected={selected === s.slot}
                    manage={manage}
                    onManage={() => setEditing(s)}
                    onClick={() => (main ? select(selected === s.slot ? '' : s.slot, store) : setEditing(s))}
                    preview={main && main.mediaType !== 'AUDIO' ? base + '/' + main.id + '/preview' + (main.mediaType === 'VIDEO' ? '?cover=1' : '') : undefined}
                  />
                );
              })}
            </div>
          </>
        )}

        {editing && (
          <AssetAnchorEditor
            slot={editing}
            store={store}
            close={() => setEditing(undefined)}
            upload={() => {
              const targetSlot = editing.slot;
              setEditing(undefined);
              upload(targetSlot, store);
            }}
            refresh={refresh}
          />
        )}
      </section>
    </>
  );
}
