import { Download, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { BRAND_ANCHOR_LABELS, type AssetView, type BrandAnchorSlot, type CursorResult } from '@lingshu/shared';
import { Button, Checkbox, InlineCallout, LibraryCard, Modal, Surface, Text, toast } from '@lingshu/ui';
import { merchantFetch } from '../api-client';
import { useMerchantReadOnly, useMerchantSession } from '../session/merchant-session';
import { AssetActions } from './AssetActions';
import { AssetBatchBar } from './AssetBatchBar';
import { SHOT_ROLE_LABELS } from './AssetFilterBar';
import { beginUnderstanding } from './AssetUnderstand';

const base = '/api/v1/merchant/assets';
const POLL_INTERVAL_MS = 5000;

function useAssets(query: string, refreshTick: number, silentTick: number) {
  const [page, setPage] = useState<CursorResult<AssetView> & { keywordOnly?: boolean }>();
  const [cursor, setCursor] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [retry, setRetry] = useState(0);
  const prevQuery = useRef(query);
  const prevSilent = useRef(silentTick);

  useEffect(() => {
    const queryChanged = prevQuery.current !== query;
    const isSilent = !queryChanged && prevSilent.current !== silentTick;
    prevQuery.current = query;
    prevSilent.current = silentTick;
    if (queryChanged && cursor) {
      setCursor('');
      return;
    }
    const controller = new AbortController();
    if (!isSilent) {
      setBusy(true);
      setError('');
    }
    const timer = setTimeout(() => {
      const path = base + '?' + query + (!isSilent && cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
      void merchantFetch<CursorResult<AssetView> & { keywordOnly?: boolean }>(path, { signal: controller.signal })
        .then((result) => {
          if (controller.signal.aborted) return;
          setPage((old) => (!isSilent && cursor && old ? { ...result, items: [...old.items, ...result.items] } : result));
        })
        .catch(() => {
          if (!controller.signal.aborted && !isSilent) setError('素材加载失败，请重试');
        })
        .finally(() => {
          if (!controller.signal.aborted && !isSilent) setBusy(false);
        });
    }, isSilent ? 0 : 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, cursor, retry, refreshTick, silentTick]);

  return { page, error, busy, load: () => setCursor(page?.nextCursor ?? ''), retry: () => setRetry((x) => x + 1) };
}

export interface AssetGalleryProps {
  readonly status: string;
  readonly query: string;
  readonly refreshTick: number;
  readonly totalCount?: number;
  readonly trashedBytes?: number;
  readonly hasFilters: boolean;
  readonly pollingPaused: boolean;
  readonly anchorMap: ReadonlyMap<string, readonly BrandAnchorSlot[]>;
  readonly storeNameMap: ReadonlyMap<string, string>;
  readonly onOpen: (asset: AssetView) => void;
  readonly onItemsChange: (items: readonly AssetView[]) => void;
  readonly onRefresh: () => void;
  readonly onFilterFailed: () => void;
  readonly onResetFilters: () => void;
}

export function AssetGallery({
  status,
  query,
  refreshTick,
  totalCount,
  trashedBytes = 0,
  hasFilters,
  pollingPaused,
  anchorMap,
  storeNameMap,
  onOpen,
  onItemsChange,
  onRefresh,
  onFilterFailed,
  onResetFilters,
}: AssetGalleryProps) {
  const frozen = useMerchantReadOnly();
  const { user, currentStoreId, stores } = useMerchantSession();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [silentTick, setSilentTick] = useState(0);
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false);
  const [emptying, setEmptying] = useState(false);
  const { page, error, busy, load, retry } = useAssets(query, refreshTick, silentTick);

  const items = page?.items ?? [];

  useEffect(() => {
    onItemsChange(items);
  }, [items, onItemsChange]);

  // Tab 或查询切换时清空已选项，避免跨视图误操作。
  useEffect(() => {
    setSelectedIds([]);
  }, [status, query]);

  // 列表有排队中/理解中素材且页面可见时每 5 秒静默刷新，全部完成后自动停止。
  const hasInFlight = items.some((i) => i.analysis === 'QUEUED' || i.analysis === 'PROCESSING');
  useEffect(() => {
    if (!hasInFlight || pollingPaused) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') setSilentTick((t) => t + 1);
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [hasInFlight, pollingPaused]);

  const canManageItem = (asset: AssetView) => !frozen && (
    user?.role === 'tenant_owner' || (user?.role === 'store_manager' && !!currentStoreId && asset.storeId === currentStoreId)
  );
  const manageableItems = items.filter(canManageItem);
  const selectedAssets = items.filter((a) => selectedIds.includes(a.id));
  const allSelected = manageableItems.length > 0 && manageableItems.slice(0, 20).every((a) => selectedIds.includes(a.id));

  function toggleOne(asset: AssetView, checked: boolean) {
    if (checked) {
      if (selectedIds.length >= 20) {
        toast.error('单次批量操作最多选择 20 项素材');
        return;
      }
      setSelectedIds((old) => (old.includes(asset.id) ? old : [...old, asset.id]));
    } else {
      setSelectedIds((old) => old.filter((id) => id !== asset.id));
    }
  }

  function toggleSelectAll() {
    if (allSelected) {
      setSelectedIds([]);
      return;
    }
    const next = manageableItems.slice(0, 20).map((a) => a.id);
    if (manageableItems.length > 20) toast.info('已选中本页前 20 项（单次上限 20 项）');
    setSelectedIds(next);
  }

  async function quickUnderstand(asset: AssetView) {
    try {
      const quote = await merchantFetch<{ points: number; affordable: boolean }>(base + '/quote', {
        method: 'POST',
        body: JSON.stringify({ items: [{ assetId: asset.id, revision: asset.revision }] }),
      });
      if (!quote.affordable) {
        toast.error('积分不足，请先充值后再提交 AI 理解');
        return;
      }
      await beginUnderstanding([{ assetId: asset.id, revision: asset.revision }], quote.points, crypto.randomUUID());
      toast.success(`已提交「${asset.title}」进行 AI 理解`);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '提交 AI 理解失败');
    }
  }

  async function handleEmptyTrash() {
    setEmptying(true);
    try {
      const res = await merchantFetch<{ purgedCount: number; remainingCount: number }>(base + '/trash/empty', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          ...(user?.role !== 'tenant_owner' && currentStoreId ? { storeId: currentStoreId } : {}),
        }),
      });
      toast.success(
        res.remainingCount > 0
          ? `已清理 ${res.purgedCount} 项，回收站还剩 ${res.remainingCount} 项可继续清空`
          : `已清空回收站（共清除 ${res.purgedCount} 项并释放空间）`,
      );
      setConfirmEmptyTrash(false);
      setSelectedIds([]);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '清空回收站失败');
    } finally {
      setEmptying(false);
    }
  }

  const failedCount = status === 'ACTIVE' ? items.filter((i) => i.analysis === 'FAILED').length : 0;
  const recovering = items.find((i) => i.recovering);
  const canEmptyTrash = status === 'TRASHED' && !frozen && user?.role !== 'store_operator' && items.length > 0;

  return (
    <section aria-label="素材画廊" aria-busy={busy} className="mt-4 grid gap-4">
      {recovering && (
        <InlineCallout tone="info">
          <div className="grid gap-0.5">
            <Text size="label" weight="semibold">{recovering.title} · 正在恢复分析结果</Text>
            <Text size="label">系统正在自动恢复该素材的理解结果，请勿重复提交。</Text>
          </div>
        </InlineCallout>
      )}
      {failedCount > 0 && (
        <InlineCallout tone="warn">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="grid gap-0.5">
              <Text size="label" weight="semibold">{failedCount} 条素材 AI 理解失败（未扣积分）</Text>
              <Text size="label">可一键筛出失败项，批量重试 AI 理解。</Text>
            </div>
            <Button size="sm" variant="secondary" onClick={onFilterFailed}>只看失败项</Button>
          </div>
        </InlineCallout>
      )}
      {canEmptyTrash && (
        <Surface padding="sm" radius="md" className="flex flex-wrap items-center justify-between gap-2">
          <Text size="label" tone="muted">
            回收站素材保留 7 天后自动清除，当前共占用 <Text mono weight="semibold">{(trashedBytes / 1024 ** 3).toFixed(2)} GB</Text>
          </Text>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" onClick={toggleSelectAll}>{allSelected ? '取消全选' : '全选本页'}</Button>
            <Button size="sm" variant="danger-outline" onClick={() => setConfirmEmptyTrash(true)}>一键清空回收站</Button>
          </div>
        </Surface>
      )}

      <div className="grid grid-cols-1 gap-library-grid min-[561px]:grid-cols-2 lg:grid-cols-4">
        {items.map((asset) => {
          const canManage = canManageItem(asset);
          const checked = selectedIds.includes(asset.id);
          const boundSlots = anchorMap.get(asset.id);
          const firstAnchorLabel = boundSlots?.[0] ? BRAND_ANCHOR_LABELS[boundSlots[0]] : undefined;
          const storeName = asset.storeId ? (storeNameMap.get(asset.storeId) ?? '门店专属') : '全品牌通用';
          const shotRoleLabel = SHOT_ROLE_LABELS[asset.shotRole] ?? '';
          const canQuickUnderstand = canManage && asset.status === 'ACTIVE' && ['STORED_ONLY', 'FAILED'].includes(asset.analysis);

          return (
            <div key={asset.id} className="group relative min-w-0">
              <LibraryCard
                asset={asset}
                url={base + '/' + asset.id + '/preview'}
                checked={checked}
                anchorLabel={firstAnchorLabel}
                storeName={storeName}
                shotRoleLabel={shotRoleLabel}
                onOpen={() => onOpen(asset)}
                quickActions={
                  asset.status === 'ACTIVE' ? (
                    <>
                      {canQuickUnderstand && (
                        <Button
                          size="sm"
                          variant="primary"
                          aria-label={'提交AI理解' + asset.title}
                          onClick={(e) => { e.stopPropagation(); void quickUnderstand(asset); }}
                        >
                          <Sparkles aria-hidden size={12} /> 理解
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="secondary"
                        className="library-card-quick"
                        aria-label={'下载' + asset.title}
                        onClick={(e) => { e.stopPropagation(); window.location.assign(base + '/' + asset.id + '/download'); }}
                      >
                        <Download aria-hidden size={12} />
                      </Button>
                    </>
                  ) : undefined
                }
              />
              {canManage && asset.status !== 'ACTIVE' && <AssetActions asset={asset} done={onRefresh} compact />}
              {canManage && (
                <Checkbox
                  aria-label={'选择' + asset.title}
                  checked={checked}
                  className={
                    'absolute left-3 top-3 z-10 '
                    + (checked ? '' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100')
                  }
                  onCheckedChange={(on) => toggleOne(asset, Boolean(on))}
                />
              )}
            </div>
          );
        })}
      </div>

      <div role="status" className="flex flex-wrap items-center justify-center gap-3 py-2">
        {page?.keywordOnly && <Text size="label" tone="muted">语义检索暂不可用，仅显示关键词匹配</Text>}
        {error && (
          <>
            <Text tone="danger">{error}</Text>
            <Button size="sm" onClick={retry}>重试</Button>
          </>
        )}
        {busy && <Text size="label" tone="muted">正在加载素材…</Text>}
        {!busy && !error && !items.length && (
          <div className="flex flex-col items-center gap-2 py-8">
            <Text tone="muted">暂无符合条件的素材</Text>
            {hasFilters && <Button size="sm" variant="secondary" onClick={onResetFilters}>清空筛选条件</Button>}
          </div>
        )}
        {!busy && !error && items.length > 0 && (
          <Text size="label" tone="muted">
            已展示 <Text mono weight="semibold">{items.length}</Text>
            {typeof totalCount === 'number' && !hasFilters ? <> / <Text mono weight="semibold">{totalCount}</Text></> : null} 条素材
            {hasInFlight ? ' · 理解中素材每 5 秒自动刷新' : ''}
          </Text>
        )}
        {!busy && !error && page?.hasMore && <Button size="sm" variant="secondary" onClick={load}>加载更多</Button>}
      </div>

      {selectedAssets.length > 0 && (
        <AssetBatchBar
          status={status}
          items={selectedAssets}
          stores={stores}
          isOwner={user?.role === 'tenant_owner'}
          allSelected={allSelected}
          onToggleSelectAll={toggleSelectAll}
          clear={() => setSelectedIds([])}
          refresh={onRefresh}
        />
      )}

      {confirmEmptyTrash && (
        <Modal
          open
          appearance="library"
          title="确认一键清空回收站"
          onOpenChange={(open) => { if (!open && !emptying) setConfirmEmptyTrash(false); }}
          footer={
            <>
              <Button disabled={emptying} onClick={() => setConfirmEmptyTrash(false)}>取消</Button>
              <Button disabled={emptying} variant="danger" onClick={handleEmptyTrash}>
                {emptying ? '清空中…' : '确认清空回收站'}
              </Button>
            </>
          }
        >
          <Text>清空后回收站内所有素材将彻底删除且无法恢复，并立即释放存储空间。</Text>
        </Modal>
      )}
    </section>
  );
}
