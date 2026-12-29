import {
  WORKBENCH_MAX_SELECTED_ASSETS,
  type AssetComplianceStatus,
  type AssetId,
  type AssetMediaType,
  type AssetView,
  type StoreId,
} from '@lingshu/shared';
import {
  Button,
  EmptyState,
  InlineCallout,
  Modal,
  ScrollArea,
  SegmentedControl,
  Skeleton,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import { AlertTriangle, Check, Film, Music, Play, Search, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { merchantFetch } from '../../api-client';

export interface SelectedWorkbenchAsset {
  readonly assetId: AssetId;
  readonly title: string;
  readonly mediaType: AssetMediaType;
  readonly light: AssetComplianceStatus;
}

export interface WorkbenchAssetPickerModalProps {
  readonly open: boolean;
  readonly initialSelected: readonly SelectedWorkbenchAsset[];
  readonly currentStoreId?: StoreId | null;
  readonly isSingleStore?: boolean;
  readonly onClose: () => void;
  readonly onConfirm: (selected: readonly SelectedWorkbenchAsset[]) => void;
  readonly onGoToAssets?: () => void;
}

type MediaFilter = 'ALL' | AssetMediaType;
type ScopeFilter = 'AVAILABLE' | 'BRAND_SHARED' | 'STORE_ONLY';

interface AssetListResponse {
  readonly items: readonly AssetView[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

const MEDIA_FILTER_OPTIONS = [
  { value: 'ALL' as const, label: '全部' },
  { value: 'IMAGE' as const, label: '图片' },
  { value: 'VIDEO' as const, label: '视频' },
  { value: 'AUDIO' as const, label: '音频' },
];

const SCOPE_FILTER_OPTIONS = [
  { value: 'AVAILABLE' as const, label: '全部可用' },
  { value: 'BRAND_SHARED' as const, label: '品牌共用' },
  { value: 'STORE_ONLY' as const, label: '当前门店' },
];

function formatDuration(durationMs: number | null): string | null {
  if (!durationMs || durationMs <= 0) return null;
  const totalSec = Math.max(1, Math.round(durationMs / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function mediaTypeLabel(type: AssetMediaType): string {
  if (type === 'VIDEO') return '视频';
  if (type === 'AUDIO') return '音频';
  return '图片';
}

export function buildAssetPreviewThumbUrl(assetId: AssetId, mediaType: AssetMediaType): string | undefined {
  if (mediaType === 'AUDIO') return undefined;
  return `/api/v1/merchant/assets/${encodeURIComponent(assetId)}/preview${mediaType === 'VIDEO' ? '?cover=1' : ''}`;
}

/**
 * 工作台输入坞 `+` 菜单「从素材库挑选」居中画廊弹窗（Feature 920）：
 * 对接真实 932 `GET /api/v1/merchant/assets`，支持搜索/媒体类型/多店范围/分页加载/已选回显与上限 6 项防呆。
 */
export function WorkbenchAssetPickerModal({
  open,
  initialSelected,
  currentStoreId = null,
  isSingleStore = true,
  onClose,
  onConfirm,
  onGoToAssets,
}: WorkbenchAssetPickerModalProps) {
  const [queryInput, setQueryInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [mediaFilter, setMediaFilter] = useState<MediaFilter>('ALL');
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>('AVAILABLE');
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [items, setItems] = useState<readonly AssetView[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [selectedList, setSelectedList] = useState<readonly SelectedWorkbenchAsset[]>([]);
  const requestSeqRef = useRef(0);

  // 打开时同步草稿已选集合，并重置筛选为默认态
  useEffect(() => {
    if (!open) return;
    setSelectedList(initialSelected.slice(0, WORKBENCH_MAX_SELECTED_ASSETS));
    setQueryInput('');
    setDebouncedQuery('');
    setMediaFilter('ALL');
    setScopeFilter('AVAILABLE');
    setLoadError(null);
  }, [open, initialSelected]);

  // 300ms 搜索防抖
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      setDebouncedQuery(queryInput.trim());
    }, 300);
    return () => window.clearTimeout(timer);
  }, [open, queryInput]);

  const fetchAssets = useCallback(
    async (cursor?: string) => {
      const reqId = ++requestSeqRef.current;
      if (cursor) setLoadingMore(true);
      else setLoading(true);
      setLoadError(null);

      try {
        const params = new URLSearchParams();
        params.set('limit', '24');
        params.set('status', 'ACTIVE');
        if (debouncedQuery) params.set('q', debouncedQuery);
        if (mediaFilter !== 'ALL') params.set('mediaType', mediaFilter);
        if (!isSingleStore && currentStoreId) {
          if (scopeFilter === 'BRAND_SHARED') {
            params.set('scope', 'BRAND_SHARED');
          } else if (scopeFilter === 'STORE_ONLY') {
            params.set('scope', 'STORE_ONLY');
            params.set('storeId', currentStoreId);
          } else {
            params.set('storeId', currentStoreId);
          }
        } else if (currentStoreId) {
          params.set('storeId', currentStoreId);
        }
        if (cursor) params.set('cursor', cursor);

        const res = await merchantFetch<AssetListResponse>(`/api/v1/merchant/assets?${params.toString()}`);
        if (reqId !== requestSeqRef.current) return;
        const safeItems = (Array.isArray(res?.items) ? res.items : []).filter((it) => it.light !== 'BLOCKED');
        setItems((prev) => (cursor ? [...prev, ...safeItems] : safeItems));
        setNextCursor(res?.nextCursor ?? null);
        setHasMore(Boolean(res?.hasMore && res?.nextCursor));
      } catch (err) {
        if (reqId !== requestSeqRef.current) return;
        if (!cursor) setItems([]);
        setLoadError(err instanceof Error ? err.message : '加载素材库失败，请稍后重试');
      } finally {
        if (reqId === requestSeqRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [debouncedQuery, mediaFilter, scopeFilter, isSingleStore, currentStoreId],
  );

  useEffect(() => {
    if (!open) return;
    void fetchAssets();
  }, [open, fetchAssets]);

  const selectedIdSet = useMemo(() => new Set(selectedList.map((s) => s.assetId)), [selectedList]);
  const reachedCap = selectedList.length >= WORKBENCH_MAX_SELECTED_ASSETS;
  const hasActiveFilter = Boolean(debouncedQuery || mediaFilter !== 'ALL' || scopeFilter !== 'AVAILABLE');

  const toggleItem = (item: AssetView) => {
    const exists = selectedIdSet.has(item.id);
    if (exists) {
      setSelectedList((prev) => prev.filter((s) => s.assetId !== item.id));
      return;
    }
    if (selectedList.length >= WORKBENCH_MAX_SELECTED_ASSETS) {
      toast.info(`单次对话最多选用 ${WORKBENCH_MAX_SELECTED_ASSETS} 项素材`);
      return;
    }
    setSelectedList((prev) => [
      ...prev,
      {
        assetId: item.id,
        title: item.title,
        mediaType: item.mediaType,
        light: item.light,
      },
    ]);
  };

  const resetFilters = () => {
    setQueryInput('');
    setDebouncedQuery('');
    setMediaFilter('ALL');
    setScopeFilter('AVAILABLE');
  };

  return (
    <Modal
      open={open}
      onOpenChange={(v) => {
        if (!v) onClose();
      }}
      title="从素材库挑选"
      description={`勾选门店实拍图、海报或短视频直接注入本轮上下文，单次最多选用 ${WORKBENCH_MAX_SELECTED_ASSETS} 项`}
      size="lg"
      viewport="stable"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Text size="label" tone={reachedCap ? 'brand' : 'muted'} weight={reachedCap ? 'semibold' : 'medium'} mono>
              已选 {selectedList.length}/{WORKBENCH_MAX_SELECTED_ASSETS}
            </Text>
            {selectedList.length > 0 ? (
              <Button
                type="button"
                variant="text"
                size="sm"
                onClick={() => setSelectedList([])}
              >
                清空已选
              </Button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={onClose}>
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={selectedList.length === 0 && initialSelected.length === 0}
              onClick={() => {
                onConfirm(selectedList);
                onClose();
              }}
            >
              {selectedList.length > 0 ? `确认选用（${selectedList.length}）` : '确认选用'}
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        {/* 筛选工具栏：单行轻盈收口，窄屏自动折行 */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-48 flex-1">
            <TextInput
              type="search"
              name="assetSearch"
              controlSize="md"
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder="搜索素材名称或标签…"
              aria-label="搜索素材名称或标签"
              autoComplete="off"
              spellCheck={false}
              prefixIcon={<Search className="h-3.5 w-3.5" aria-hidden="true" />}
              suffix={
                queryInput ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="清除搜索词"
                    onClick={() => {
                      setQueryInput('');
                      setDebouncedQuery('');
                    }}
                    className="size-6"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                ) : null
              }
            />
          </div>

          <SegmentedControl
            aria-label="按媒体类型筛选"
            size="sm"
            options={MEDIA_FILTER_OPTIONS}
            value={mediaFilter}
            onValueChange={setMediaFilter}
          />

          {!isSingleStore && currentStoreId ? (
            <SegmentedControl
              aria-label="按门店范围筛选"
              size="sm"
              options={SCOPE_FILTER_OPTIONS}
              value={scopeFilter}
              onValueChange={setScopeFilter}
            />
          ) : null}
        </div>

        {/* 内容画廊区 */}
        {loadError ? (
          <InlineCallout tone="error">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{loadError}</span>
              <Button type="button" variant="secondary" size="sm" onClick={() => void fetchAssets()}>
                重新加载
              </Button>
            </div>
          </InlineCallout>
        ) : null}

        {loading ? (
          <div className="workbench-picker-grid py-1" aria-label="正在加载门店素材">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="workbench-picker-skeleton">
                <Skeleton className="aspect-[16/10] w-full" />
                <div className="flex items-center justify-between gap-2">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-4 w-10" />
                </div>
              </div>
            ))}
          </div>
        ) : loadError && items.length === 0 ? (
          // 首屏或筛选失败会清空列表；此时只保留上方重试条，空态留给真正无素材或无匹配结果
          null
        ) : items.length === 0 ? (
          hasActiveFilter ? (
            <EmptyState
              title="没有找到匹配的素材"
              description="换个关键词或媒体类型再试试。"
              action={
                <Button type="button" variant="secondary" size="sm" onClick={resetFilters}>
                  清空筛选
                </Button>
              }
            />
          ) : (
            <EmptyState
              title="素材库里还没有可用素材"
              description="上传门店实拍图或短视频到素材库后，对话时可随时直接选用。"
              action={
                onGoToAssets ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      onClose();
                      onGoToAssets();
                    }}
                  >
                    前往素材库
                  </Button>
                ) : undefined
              }
            />
          )
        ) : (
          <ScrollArea ariaLabel="门店素材列表" className="max-h-[54vh] pr-1">
            <div className="workbench-picker-grid p-0.5">
              {items.map((item) => {
                const checked = selectedIdSet.has(item.id);
                const dimmed = !checked && reachedCap;
                const durationText = formatDuration(item.durationMs);
                const thumbUrl = buildAssetPreviewThumbUrl(item.id, item.mediaType);
                return (
                  <div
                    key={item.id}
                    role="checkbox"
                    tabIndex={0}
                    aria-checked={checked}
                    aria-disabled={dimmed || undefined}
                    aria-label={`选择素材 ${item.title}${item.light === 'WARNING' ? '，含需留意合规提示' : ''}`}
                    onClick={() => toggleItem(item)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        toggleItem(item);
                      }
                    }}
                    className={[
                      'workbench-picker-card',
                      checked ? 'workbench-picker-card-selected' : '',
                      dimmed ? 'workbench-picker-card-dimmed' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    <div
                      className={[
                        'workbench-picker-cover',
                        item.mediaType === 'AUDIO' ? 'workbench-picker-cover-audio grid place-items-center' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                    >
                      {item.light === 'WARNING' ? (
                        <span className="workbench-picker-badge-warn">
                          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                          需留意
                        </span>
                      ) : null}

                      <span
                        className={checked ? 'workbench-picker-check workbench-picker-check-on' : 'workbench-picker-check'}
                        aria-hidden="true"
                      >
                        {checked ? <Check className="h-3.5 w-3.5" strokeWidth={2.6} /> : null}
                      </span>

                      {item.mediaType !== 'AUDIO' && thumbUrl ? (
                        <img
                          src={thumbUrl}
                          alt={item.title}
                          width={260}
                          height={162}
                          loading="lazy"
                          className="size-full object-cover transition-transform duration-200 hover:scale-[1.03] motion-reduce:transition-none motion-reduce:hover:scale-100"
                        />
                      ) : (
                        <div className="flex flex-col items-center gap-1.5">
                          <Music className="h-6 w-6 opacity-85" aria-hidden="true" />
                          <Text size="label" tone="brand" weight="medium">
                            音频素材
                          </Text>
                        </div>
                      )}

                      {item.mediaType === 'VIDEO' ? (
                        <span className="workbench-picker-badge-dur" aria-hidden="true">
                          <Play className="h-2.5 w-2.5 fill-current" />
                          {durationText ?? '视频'}
                        </span>
                      ) : item.mediaType === 'AUDIO' && durationText ? (
                        <span className="workbench-picker-badge-dur" aria-hidden="true">
                          {durationText}
                        </span>
                      ) : null}
                    </div>

                    <div className="flex min-w-0 items-center justify-between gap-2 px-0.5">
                      <Text size="label" weight="medium" truncate title={item.title} className="min-w-0">
                        {item.title}
                      </Text>
                      <span className="shrink-0">
                        <Text size="label" tone="subtle">
                          {item.mediaType === 'VIDEO' ? (
                            <span className="inline-flex items-center gap-1">
                              <Film className="h-3 w-3" aria-hidden="true" />
                              视频
                            </span>
                          ) : (
                            mediaTypeLabel(item.mediaType)
                          )}
                        </Text>
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            {hasMore && nextCursor ? (
              <div className="flex justify-center pt-3">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={loadingMore}
                  disabled={loadingMore}
                  onClick={() => void fetchAssets(nextCursor)}
                >
                  {loadingMore ? '正在加载更多…' : '加载更多素材'}
                </Button>
              </div>
            ) : null}
          </ScrollArea>
        )}
      </div>
    </Modal>
  );
}
