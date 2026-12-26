import { useEffect, useMemo, useState } from 'react';
import {
  planMapSweepRoute,
  type MapProspectBatchDetailDto,
  type MapRouteTravelMode,
} from '@lingshu/shared';
import {
  Button,
  Divider,
  Heading,
  Modal,
  SegmentedControl,
  StatusBadge,
  Surface,
  Text,
  toast,
} from '@lingshu/ui';
import { merchantFetch } from '../../api-client';

export interface MapRoutePlannerModalProps {
  readonly open: boolean;
  readonly batchId: string | null;
  readonly sourceSessionId?: string | null;
  readonly onClose: () => void;
  readonly onBatchImported?: (importedPoiKeys: readonly string[]) => void;
}

const ALLOWED_MAP_NAV_PREFIXES = ['https://uri.amap.com/', 'https://api.map.baidu.com/'] as const;

function buildSafeNavUrl(provider: 'amap' | 'baidu', name: string, lat: number, lng: number): string {
  const encodedName = encodeURIComponent(name);
  const url =
    provider === 'amap'
      ? `https://uri.amap.com/marker?position=${lng},${lat}&name=${encodedName}`
      : `https://api.map.baidu.com/marker?location=${lat},${lng}&title=${encodedName}&output=html&coord_type=gcj02`;
  return ALLOWED_MAP_NAV_PREFIXES.some((prefix) => url.startsWith(prefix)) ? url : '#';
}

/**
 * Feature 923 居中大弹窗《扫街路线规划与外勤作战单》（零 Drawer、零地图瓦片 SDK、纯 SVG 矢量拓扑）
 * 单站导航外链严格收口至宿主弹窗层并做协议白名单校验（严禁进入 packages/ui/src/ai）
 */
export function MapRoutePlannerModal({
  open,
  batchId,
  sourceSessionId,
  onClose,
  onBatchImported,
}: MapRoutePlannerModalProps) {
  const [loading, setLoading] = useState(false);
  const [batch, setBatch] = useState<MapProspectBatchDetailDto | null>(null);
  const [travelMode, setTravelMode] = useState<MapRouteTravelMode>('WALKING');
  const [skippedSet, setSkippedSet] = useState<Set<string>>(() => new Set());
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (!open || !batchId) return;
    let cancelled = false;
    setLoading(true);
    setSkippedSet(new Set());
    merchantFetch<MapProspectBatchDetailDto>(`/api/v1/merchant/map/batches/${encodeURIComponent(batchId)}`)
      .then((data: MapProspectBatchDetailDto) => {
        if (!cancelled) setBatch(data);
      })
      .catch(() => {
        if (!cancelled) toast.error('加载扫街批次详情失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, batchId]);

  const activeItems = useMemo(() => {
    if (!batch) return [];
    return batch.items.filter((it) => !it.locked && !skippedSet.has(it.poiFingerprint));
  }, [batch, skippedSet]);

  const planned = useMemo(() => {
    if (!batch || activeItems.length === 0) {
      return { orderedStops: [], totalDistanceMeters: 0, estimatedDurationMinutes: 0 };
    }
    const origin = {
      lat: batch.centerLat ?? activeItems[0]!.lat,
      lng: batch.centerLng ?? activeItems[0]!.lng,
    };
    return planMapSweepRoute({
      origin,
      stops: activeItems.map((it) => ({
        poiFingerprint: it.poiFingerprint,
        name: it.name,
        lat: it.lat,
        lng: it.lng,
      })),
      travelMode,
    });
  }, [batch, activeItems, travelMode]);

  const itemByFp = useMemo(() => {
    return new Map((batch?.items ?? []).map((it) => [it.poiFingerprint, it]));
  }, [batch]);

  // 将经纬度线性归一化投影至 480x320 SVG 画布坐标
  const projectedPoints = useMemo(() => {
    const coords = planned.orderedStops
      .map((s) => {
        const it = itemByFp.get(s.poiFingerprint);
        return it ? { ...s, lat: it.lat, lng: it.lng, name: it.name } : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    if (coords.length === 0) return [];
    const lats = coords.map((c) => c.lat);
    const lngs = coords.map((c) => c.lng);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLng = Math.min(...lngs);
    const maxLng = Math.max(...lngs);
    const spanLat = Math.max(0.001, maxLat - minLat);
    const spanLng = Math.max(0.001, maxLng - minLng);

    return coords.map((c) => ({
      ...c,
      x: Math.round(40 + ((c.lng - minLng) / spanLng) * 400),
      y: Math.round(280 - ((c.lat - minLat) / spanLat) * 240),
    }));
  }, [planned.orderedStops, itemByFp]);

  const handleCopyWechatPlan = async () => {
    if (!batch || planned.orderedStops.length === 0) return;
    const lines = [
      `【${batch.batchTag} 外勤扫街作战单】`,
      `出行方式：${travelMode === 'WALKING' ? '步行扫街' : '驾车扫街'} | 总里程约 ${(planned.totalDistanceMeters / 1000).toFixed(1)}km | 预计 ${planned.estimatedDurationMinutes} 分钟`,
      '',
      ...planned.orderedStops.map((s) => {
        const it = itemByFp.get(s.poiFingerprint);
        if (!it) return '';
        const phoneStr = it.noPublicPhone ? '无公开电话（顺路登门）' : (it.publicPhone ?? '');
        const amapUrl = buildSafeNavUrl('amap', it.name, it.lat, it.lng);
        return `${s.order}. ${it.name}（${it.address}）\n   电话：${phoneStr}\n   导航：${amapUrl}\n   破冰话术：${it.visitScript}`;
      }),
    ].filter(Boolean);
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      toast.success('已复制微信外勤作战清单');
    } catch {
      toast.error('复制失败，请检查浏览器剪贴板权限');
    }
  };

  const handleImportAll = async () => {
    if (!batch || activeItems.length === 0) return;
    setImporting(true);
    try {
      const res = await merchantFetch<{ importedCount: number; importedPoiKeys: string[] }>(
        `/api/v1/merchant/map/batches/${encodeURIComponent(batch.batchId)}/import-leads`,
        {
          method: 'POST',
          body: JSON.stringify({
            poiFingerprints: activeItems.map((it) => it.poiFingerprint),
            idempotencyKey: `map_modal_import_${batch.batchId}_${activeItems.length}`,
            ...(sourceSessionId ? { sourceSessionId } : {}),
          }),
        },
      );
      toast.success(`已入 944 线索池 ${res.importedCount} 家`);
      setBatch((prev) => (prev ? { ...prev, importedPoiKeys: res.importedPoiKeys } : prev));
      onBatchImported?.(res.importedPoiKeys);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '入池失败，请稍后重试');
    } finally {
      setImporting(false);
    }
  };

  const toggleSkip = (fp: string) => {
    setSkippedSet((prev) => {
      const next = new Set(prev);
      if (next.has(fp)) next.delete(fp);
      else next.add(fp);
      return next;
    });
  };

  return (
    <Modal
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      title={batch ? `扫街路线规划 · ${batch.batchTag}` : '扫街路线规划'}
      size="xl"
    >
      {loading ? (
        <div className="py-12 flex justify-center">
          <Text tone="muted">正在加载扫街路线与完整破冰话术…</Text>
        </div>
      ) : !batch ? (
        <div className="py-12 flex justify-center">
          <Text tone="muted">未找到该地图找客批次</Text>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone="blue">计划拜访 {planned.orderedStops.length} 家</StatusBadge>
              <StatusBadge tone="gray">
                总里程 {(planned.totalDistanceMeters / 1000).toFixed(1)} km
              </StatusBadge>
              <StatusBadge tone="gray">预计耗时 {planned.estimatedDurationMinutes} 分钟</StatusBadge>
            </div>
            <SegmentedControl
              aria-label="扫街出行方式"
              value={travelMode}
              onValueChange={(v) => setTravelMode(v as MapRouteTravelMode)}
              options={[
                { value: 'WALKING', label: '步行扫街' },
                { value: 'DRIVING', label: '驾车扫街' },
              ]}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* 左侧 55%：纯 SVG 矢量平面投影拓扑图 */}
            <div className="lg:col-span-7">
              <Surface tone="subtle" border="hairline" radius="lg" padding="md">
                <div className="flex flex-col gap-2">
                  <Heading level={3} size="section">
                    商圈矢量拓扑路线图（不走回头路）
                  </Heading>
                  <svg
                    viewBox="0 0 480 320"
                    className="w-full h-80"
                    role="img"
                    aria-label="扫街路线矢量拓扑图"
                  >
                    {projectedPoints.length > 1 ? (
                      <polyline
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeDasharray="4 3"
                        points={projectedPoints.map((p) => `${p.x},${p.y}`).join(' ')}
                      />
                    ) : null}
                    {projectedPoints.map((pt) => (
                      <g key={pt.poiFingerprint}>
                        <circle cx={pt.x} cy={pt.y} r="11" fill="var(--brand-blue)" />
                        <text
                          x={pt.x}
                          y={pt.y + 4}
                          textAnchor="middle"
                          fontSize="10"
                          fill="var(--bg-surface)"
                        >
                          {pt.order}
                        </text>
                      </g>
                    ))}
                  </svg>
                </div>
              </Surface>
            </div>

            {/* 右侧 45%：站序外勤作战单（内部细滚动） */}
            <div className="lg:col-span-5 flex flex-col gap-2 max-h-96 overflow-y-auto overscroll-contain pr-1">
              {planned.orderedStops.map((stop) => {
                const it = itemByFp.get(stop.poiFingerprint);
                if (!it) return null;
                return (
                  <Surface key={stop.poiFingerprint} tone="plain" border="hairline" radius="md" padding="sm">
                    <div className="flex flex-col gap-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <Text weight="medium">
                          #{stop.order} {it.name}
                        </Text>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => toggleSkip(stop.poiFingerprint)}
                        >
                          跳过此店
                        </Button>
                      </div>
                      <Text size="label" tone="muted">
                        {it.address} · 距上一站 {stop.legDistanceMeters}m
                      </Text>
                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={buildSafeNavUrl('amap', it.name, it.lat, it.lng)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="hover:underline focus-visible:underline focus-visible:outline-none"
                        >
                          <Text size="label" tone="brand">
                            高德导航
                          </Text>
                        </a>
                        <a
                          href={buildSafeNavUrl('baidu', it.name, it.lat, it.lng)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="hover:underline focus-visible:underline focus-visible:outline-none"
                        >
                          <Text size="label" tone="brand">
                            百度导航
                          </Text>
                        </a>
                      </div>
                    </div>
                  </Surface>
                );
              })}
              {skippedSet.size > 0 ? (
                <Button size="sm" variant="ghost" onClick={() => setSkippedSet(new Set())}>
                  恢复已跳过的 {skippedSet.size} 家商户
                </Button>
              ) : null}
            </div>
          </div>

          <Divider />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button variant="secondary" onClick={handleCopyWechatPlan}>
              复制微信外勤作战清单
            </Button>
            <div className="flex items-center gap-2">
              <Button variant="ghost" onClick={onClose}>
                关闭
              </Button>
              {!batch.isTrialPlan ? (
                <Button
                  variant="primary"
                  disabled={importing || activeItems.length === 0}
                  onClick={handleImportAll}
                >
                  {importing ? '正在入池…' : `将当前 ${activeItems.length} 家入线索池`}
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
