import { Image as ImageIcon, Upload } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import {
  AssetIdSchema,
  hasPermission,
  type AssetAnchorView,
  type AssetQuota,
  type AssetView,
  type BrandAnchorSlot,
} from '@lingshu/shared';
import {
  Button,
  EmptyState,
  Heading,
  InlineCallout,
  LibraryCapacity,
  SegmentedControl,
  Text,
  toast,
} from '@lingshu/ui';
import { merchantFetch } from '../api-client';
import { useMerchantReadOnly, useMerchantSession } from '../session/merchant-session';
import { AssetActions } from './AssetActions';
import { AssetAnchors } from './AssetAnchors';
import { AssetFilterBar } from './AssetFilterBar';
import { AssetGallery } from './AssetGallery';
import { AssetUpload } from './AssetUpload';
import { DesktopSyncCapsuleModal, type MerchantDesktopSyncOverview } from './DesktopSyncCapsuleModal';

const base = '/api/v1/merchant/assets';
const TABS = [
  { value: 'ACTIVE', label: '全部素材' },
  { value: 'ARCHIVED_REF', label: '归档保护' },
  { value: 'TRASHED', label: '回收站' },
] as const;
const FILTER_KEYS = [
  'q', 'mediaType', 'shotRole', 'aspectRatio', 'compliance', 'analysis', 'source', 'anchorSlot', 'storeId', 'scope', 'sort',
] as const;
const ACTIVE_ONLY_KEYS = new Set(['anchorSlot', 'analysis', 'compliance']);

export function AssetsPage() {
  const { user, tenant, currentStoreId } = useMerchantSession();
  return <Library key={[tenant?.id, useMerchantReadOnly(), user?.id, user?.role, currentStoreId].join('/')} />;
}

function Library() {
  const { user, stores, currentStoreId } = useMerchantSession();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [upload, setUpload] = useState<{ slot?: BrandAnchorSlot; store?: string; files?: File[] }>();
  const [refreshTick, setRefreshTick] = useState(0);
  const [quota, setQuota] = useState<AssetQuota>();
  const [desktopOverview, setDesktopOverview] = useState<MerchantDesktopSyncOverview | null>(null);
  const [asset, setAsset] = useState<AssetView>();
  const [galleryItems, setGalleryItems] = useState<readonly AssetView[]>([]);
  const [anchorSlots, setAnchorSlots] = useState<readonly AssetAnchorView[]>([]);
  const [editSlotRequest, setEditSlotRequest] = useState<BrandAnchorSlot>();
  const [message, setMessage] = useState('');
  const [pageDragging, setPageDragging] = useState(false);
  const dragDepth = useRef(0);
  const trigger = useRef<HTMLElement | null>(null);

  const choices = user?.role === 'store_operator' ? TABS.slice(0, 2) : TABS;
  const status = choices.find((t) => t.value === params.get('tab'))?.value ?? 'ACTIVE';
  const id = params.get('assetId');

  // 从 URL Query 读取当前筛选条件，刷新或分享链接自然保留。
  const criteria = useMemo(() => {
    const map: Record<string, string> = {};
    for (const k of FILTER_KEYS) {
      const v = params.get(k);
      if (v) map[k] = v;
    }
    return map;
  }, [params]);

  const [searchText, setSearchText] = useState(criteria.q ?? '');
  useEffect(() => {
    setSearchText(criteria.q ?? '');
  }, [criteria.q]);

  const updateCriteria = useCallback((next: Record<string, string>, nextTab?: string) => {
    const sp = new URLSearchParams();
    const targetTab = nextTab ?? status;
    if (targetTab !== 'ACTIVE') sp.set('tab', targetTab);
    for (const k of FILTER_KEYS) {
      if (targetTab !== 'ACTIVE' && ACTIVE_ONLY_KEYS.has(k)) continue;
      const v = next[k];
      if (v) sp.set(k, v);
    }
    setParams(sp, { replace: true });
  }, [status, setParams]);

  // 搜索框输入 220ms 后同步至 URL Query，避免每次按键抖动。
  useEffect(() => {
    if (searchText === (criteria.q ?? '')) return;
    const timer = window.setTimeout(() => {
      const next = { ...criteria };
      if (searchText.trim()) next.q = searchText.trim();
      else delete next.q;
      updateCriteria(next);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchText, criteria, updateCriteria]);

  const anchorStore = stores.length === 1
    ? stores[0]!.id
    : user?.role === 'tenant_owner'
      ? criteria.storeId ?? ''
      : currentStoreId ?? '';
  const missing = user?.role !== 'tenant_owner' && !currentStoreId;
  const hasFilters = Object.keys(criteria).length > 0;
  const empty = status === 'ACTIVE' && quota?.counts?.ACTIVE === 0 && !hasFilters;
  const full = !!quota && quota.usedBytes >= quota.quotaBytes;
  const frozen = useMerchantReadOnly();
  const canUpload = !frozen && !!quota && !full && !missing;
  const query = useMemo(() => new URLSearchParams({ ...criteria, status }).toString(), [criteria, status]);

  useEffect(() => {
    const controller = new AbortController();
    void merchantFetch<AssetQuota>(base + '/quota', { signal: controller.signal })
      .then(setQuota)
      .catch(() => { if (!controller.signal.aborted) setMessage('无法获取素材容量'); });
    void merchantFetch<MerchantDesktopSyncOverview>('/api/v1/merchant/desktop/asset-folders', { signal: controller.signal })
      .then(setDesktopOverview)
      .catch(() => { /* 未配置桌面端时保持空态 */ });
    return () => controller.abort();
  }, [refreshTick]);

  useEffect(() => {
    setAsset(undefined);
    if (!id) return;
    const controller = new AbortController();
    if (AssetIdSchema.safeParse(id).success) {
      void merchantFetch<AssetView>(base + '/' + encodeURIComponent(id), { signal: controller.signal })
        .then((result) => { if (!controller.signal.aborted) setAsset(result); })
        .catch(() => { if (!controller.signal.aborted) setMessage('素材不可用'); });
    }
    return () => controller.abort();
  }, [id]);

  const anchorMap = useMemo(() => {
    const map = new Map<string, BrandAnchorSlot[]>();
    for (const s of anchorSlots) {
      for (const item of s.items) {
        const list = map.get(item.id) ?? [];
        list.push(s.slot);
        map.set(item.id, list);
      }
    }
    return map;
  }, [anchorSlots]);

  const storeNameMap = useMemo(() => new Map(stores.map((s) => [s.id, s.name])), [stores]);

  function openAssetById(assetId: string) {
    const sp = new URLSearchParams(params);
    sp.set('assetId', assetId);
    setParams(sp, { replace: true });
  }

  function closeAssetDetail() {
    const sp = new URLSearchParams(params);
    sp.delete('assetId');
    setParams(sp, { replace: true });
    requestAnimationFrame(() => trigger.current?.focus());
  }

  function switchTab(nextTab: string) {
    updateCriteria(criteria, nextTab);
  }

  function handleUploadClick(slot?: BrandAnchorSlot, store?: string) {
    if (canUpload) {
      setUpload({ slot, store });
      return;
    }
    if (frozen) toast.error('企业已冻结，当前仅可浏览和下载');
    else if (full) toast.error('素材存储容量已满，请先清理回收站或升级套餐');
    else if (missing) toast.error('账号尚未关联门店，请联系企业主关联后再上传');
  }

  const currentIdx = id ? galleryItems.findIndex((i) => i.id === id) : -1;
  const prevAsset = currentIdx > 0 ? galleryItems[currentIdx - 1] : undefined;
  const nextAsset = currentIdx >= 0 && currentIdx < galleryItems.length - 1 ? galleryItems[currentIdx + 1] : undefined;
  const totalForTab = quota?.counts?.[status as keyof NonNullable<AssetQuota['counts']>];

  return (
    <div
      className="library-page relative mx-auto w-full max-w-[1536px] px-library-inset py-library-block"
      onDragEnter={(e) => {
        if (upload || asset || !canUpload || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        dragDepth.current += 1;
        setPageDragging(true);
      }}
      onDragOver={(e) => {
        if (pageDragging) e.preventDefault();
      }}
      onDragLeave={() => {
        if (!pageDragging) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setPageDragging(false);
      }}
      onDrop={(e) => {
        if (!pageDragging) return;
        e.preventDefault();
        dragDepth.current = 0;
        setPageDragging(false);
        const dropped = [...e.dataTransfer.files];
        if (dropped.length && canUpload) setUpload({ files: dropped });
      }}
    >
      {pageDragging && (
        <div className="library-drop-overlay fixed inset-6 z-40 grid place-items-center">
          <div className="flex flex-col items-center gap-2 text-center">
            <Upload aria-hidden size={36} />
            <Heading level={2} size="section">松开鼠标即可上传到素材库</Heading>
            <Text size="label" tone="muted">支持图片、视频、音频，自动跳过不合规格式</Text>
          </div>
        </div>
      )}

      <header className="flex flex-wrap items-center justify-between gap-4 pb-library-heading">
        <div className="flex flex-wrap items-center gap-4">
          <Heading level={1} size="metric">素材库</Heading>
          <SegmentedControl
            aria-label="素材状态"
            value={status}
            options={choices.map((t) => ({
              ...t,
              label: t.label + ' ' + (quota?.counts?.[t.value as keyof NonNullable<AssetQuota['counts']>] ?? ''),
            }))}
            onValueChange={switchTab}
          />
        </div>
        <div className="flex items-center gap-3">
          {quota && (
            <LibraryCapacity
              quota={quota}
              onOpenTrash={user?.role !== 'store_operator' ? () => switchTab('TRASHED') : undefined}
              onUpgrade={user && hasPermission(user.role, 'billing.view') ? () => navigate('/settings/billing') : undefined}
            />
          )}
          <DesktopSyncCapsuleModal
            overview={desktopOverview}
            onGoDesktopSettings={() => navigate('/settings/desktop')}
            onSyncTriggered={() => setRefreshTick((v) => v + 1)}
            onViewSyncedAssets={() => updateCriteria({ source: 'DESKTOP_SYNC' }, 'ACTIVE')}
          />
          {!empty && (
            <Button
              variant="primary"
              aria-disabled={!canUpload}
              onClick={() => handleUploadClick()}
            >
              ＋ 上传素材
            </Button>
          )}
        </div>
      </header>

      <div className="grid gap-2">
        {missing && (
          <InlineCallout tone="warn">
            <Text size="label">账号尚未关联门店，请联系企业主为您关联门店后再上传素材。</Text>
          </InlineCallout>
        )}
        {quota && quota.usedBytes >= quota.quotaBytes * 0.85 && (
          <InlineCallout tone={full ? 'error' : 'warn'}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Text size="label">
                <Text weight="semibold">{full ? '素材容量已满，暂时无法新增。' : '素材容量即将用完。'}</Text>
                {' '}回收站占用 {(quota.trashedBytes / 1024 ** 3).toFixed(2)} GB，归档保护占用 {(quota.archivedBytes / 1024 ** 3).toFixed(2)} GB。
              </Text>
              <div className="flex items-center gap-2">
                {user?.role !== 'store_operator' && (
                  <Button size="sm" variant="secondary" onClick={() => switchTab('TRASHED')}>清理回收站</Button>
                )}
                {user && hasPermission(user.role, 'billing.view') && (
                  <Button size="sm" variant="primary" onClick={() => navigate('/settings/billing')}>升级套餐</Button>
                )}
              </div>
            </div>
          </InlineCallout>
        )}
        {frozen && (
          <InlineCallout tone="warn">
            <Text size="label">企业已冻结，当前素材库仅支持浏览和下载原件。</Text>
          </InlineCallout>
        )}
        {message && (
          <InlineCallout tone="error">
            <div className="flex items-center justify-between gap-2">
              <Text size="label">{message}</Text>
              <Button size="sm" variant="ghost" onClick={() => setMessage('')}>知道了</Button>
            </div>
          </InlineCallout>
        )}
      </div>

      {status === 'ACTIVE' && (!empty || params.get('view') === 'anchors') && (
        <AssetAnchors
          store={anchorStore}
          version={refreshTick}
          selected={criteria.anchorSlot}
          editSlotRequest={editSlotRequest}
          onEditSlotHandled={() => setEditSlotRequest(undefined)}
          onSlotsLoaded={setAnchorSlots}
          upload={(slot, store) => handleUploadClick(slot, store)}
          refresh={() => setRefreshTick((v) => v + 1)}
          select={(slot, store) => {
            const next = { ...criteria };
            if (slot) next.anchorSlot = slot; else delete next.anchorSlot;
            delete next.scope;
            if (store) next.storeId = store; else delete next.storeId;
            updateCriteria(next);
          }}
        />
      )}

      {!empty && (
        <AssetFilterBar
          status={status}
          criteria={criteria}
          searchText={searchText}
          stores={stores}
          isOwner={user?.role === 'tenant_owner'}
          onSearchTextChange={setSearchText}
          onCriteriaChange={(next) => updateCriteria(next)}
          onResetAll={() => {
            setSearchText('');
            updateCriteria({});
          }}
        />
      )}

      {upload && (
        <AssetUpload
          initialSlot={upload.slot}
          initialStore={upload.store}
          initialFiles={upload.files}
          onClose={() => { setUpload(undefined); setRefreshTick((v) => v + 1); }}
        />
      )}

      {empty ? (
        <EmptyState
          icon={<ImageIcon className="size-5" strokeWidth={1.65} aria-hidden="true" />}
          title="暂无创意素材"
          description="上传门店实拍、产品视频或口播音频，也可直接把文件拖入页面，供 AI 创作复用。"
          action={
            <Button variant="primary" size="sm" aria-disabled={!canUpload} onClick={() => handleUploadClick()}>
              <Upload className="size-3.5" aria-hidden="true" />
              上传素材
            </Button>
          }
        />
      ) : (
        <AssetGallery
          status={status}
          query={query}
          refreshTick={refreshTick}
          totalCount={totalForTab}
          trashedBytes={quota?.trashedBytes}
          hasFilters={hasFilters}
          pollingPaused={Boolean(upload || asset)}
          anchorMap={anchorMap}
          storeNameMap={storeNameMap}
          onItemsChange={setGalleryItems}
          onRefresh={() => setRefreshTick((v) => v + 1)}
          onFilterFailed={() => updateCriteria({ ...criteria, analysis: 'FAILED' }, 'ACTIVE')}
          onResetFilters={() => {
            setSearchText('');
            updateCriteria({});
          }}
          onOpen={(item) => {
            trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            openAssetById(item.id);
          }}
        />
      )}

      {asset && asset.id === id && (
        <AssetActions
          key={asset.id}
          asset={asset}
          stepIndex={currentIdx >= 0 ? currentIdx : undefined}
          stepTotal={galleryItems.length}
          onPrev={prevAsset ? () => openAssetById(prevAsset.id) : undefined}
          onNext={nextAsset ? () => openAssetById(nextAsset.id) : undefined}
          boundSlots={anchorMap.get(asset.id)}
          onManageAnchor={(slot) => {
            closeAssetDetail();
            setEditSlotRequest(slot);
          }}
          close={closeAssetDetail}
          done={() => {
            closeAssetDetail();
            setRefreshTick((v) => v + 1);
          }}
        />
      )}
    </div>
  );
}
