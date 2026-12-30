import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from '@lingshu/ui';
import { formatLastSeen, HEALTH_META, PLATFORM_LABELS, PURPOSE_LABELS,
  type OverviewSlotDto, type OverviewResponseDto, type PairStatusDto, type ViewMode, type FilterTab } from './desktop-overview';
import { hasPermission, type DesktopReleaseLatestDto } from '@lingshu/shared';
import { merchantFetch } from '../api-client';
import { useMerchantSession } from '../session/merchant-session';
import type { DesktopBindStep, DesktopNodeItem } from './SettingsDesktopDialogs';
/**
 * 商家端「设置 · 桌面执行端」：接入真实控制面 API，支持配对轮询确认、「按电脑看 / 按渠道账号看」双视图与槽位行内编辑
 */
export function useDesktopSettings() {
  const navigate = useNavigate();
  const { user, tenant } = useMerchantSession();
  const canManage = !!user && hasPermission(user.role, 'billing.manage');
  const canBind = user ? hasPermission(user.role, 'desktop.bind') : false;

  const [overview, setOverview] = useState<OverviewResponseDto | null>(null);
  const [slots, setSlots] = useState<readonly OverviewSlotDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('devices');
  const [filter, setFilter] = useState<FilterTab>('all');
  const [storeFilter, setStoreFilter] = useState('ALL');
  const [platformFilter, setPlatformFilter] = useState('ALL');
  const [purposeFilter, setPurposeFilter] = useState('ALL');
  const [healthFilter, setHealthFilter] = useState('ALL');
  const [bindStep, setBindStep] = useState<DesktopBindStep>('closed');
  const [pollError, setPollError] = useState(false);
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [pendingFingerprint, setPendingFingerprint] = useState<string | null>(null);
  const [pendingDeviceName, setPendingDeviceName] = useState<string | undefined>(undefined);
  const [confirmingBind, setConfirmingBind] = useState(false);
  const [inspectNode, setInspectNode] = useState<DesktopNodeItem | null>(null);
  const [desktopRelease, setDesktopRelease] = useState<DesktopReleaseLatestDto | null>(null);

  const loadData = useCallback(async () => {
    setLoadError(null);
    try {
      const [ovData, slData] = await Promise.all([
        merchantFetch<OverviewResponseDto>('/api/v1/merchant/desktop/overview'),
        merchantFetch<OverviewSlotDto[]>('/api/v1/merchant/desktop/slots'),
      ]);
      setOverview(ovData);
      setSlots(Array.isArray(slData) ? slData : []);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '加载桌面执行端状态失败，请稍后重试';
      setLoadError(msg);
      toast.error(msg);
      return false;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadData();
      }
    }, 10_000);
    const onFocus = () => void loadData();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [loadData]);

  // 公开只读接口拉取桌面端最新版本清单（挂载时拉一次，失败静默降级不阻断配对与状态查看）
  useEffect(() => {
    let active = true;
    void fetch('/api/v1/public/desktop/releases/latest', { headers: { accept: 'application/json' } })
      .then((res) => (res.ok ? (res.json() as Promise<{ ok?: boolean; data?: DesktopReleaseLatestDto }>) : null))
      .then((payload) => {
        if (active && payload?.ok && payload.data && typeof payload.data.available === 'boolean') {
          setDesktopRelease(payload.data);
        }
      })
      .catch(() => {
        // 版本清单不可用时显式降级为 null，界面展示「安装包准备中」且不阻断配对与状态查看
        if (active) setDesktopRelease(null);
      });
    return () => {
      active = false;
    };
  }, []);

  // 配对码展示期间每 2 秒轮询 /pair-codes/:code/status，认领后自动流转至确认弹窗
  useEffect(() => {
    if (bindStep !== 'code' || !pairCode) return;
    let active = true;
    const timer = setInterval(() => {
      void merchantFetch<PairStatusDto>(`/api/v1/merchant/desktop/pair-codes/${encodeURIComponent(pairCode)}/status`)
        .then((res) => {
          if (!active) return;
          setPollError(false);
          if (res.status === 'CLAIMED' && res.claimFingerprint) {
            setPendingFingerprint(res.claimFingerprint);
            setPendingDeviceName(res.claimedMeta?.deviceName);
            setBindStep('confirm');
          } else if (res.status === 'EXPIRED') {
            toast.warning('配对码已过期，请重新生成');
            setBindStep('closed');
            setPairCode(null);
          }
        })
        .catch(() => { if (active) setPollError(true); });
    }, 2_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [bindStep, pairCode]);

  const subscriptionInactive = overview?.subscriptionActive === false;

  const startBind = async () => {
    if (subscriptionInactive) {
      toast.info('当前尚未开通有效订阅套餐，开通后即可绑定桌面电脑');
      return;
    }
    if (overview && overview.quota.usedDesktopNodes >= overview.quota.maxDesktopNodes) {
      setBindStep('full');
      return;
    }
    try {
      const data = await merchantFetch<{ code: string }>('/api/v1/merchant/desktop/pair-codes', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setPollError(false);
      setPairCode(data.code);
      setPendingFingerprint(null);
      setPendingDeviceName(undefined);
      setBindStep('code');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '生成配对码失败，请稍后重试');
    }
  };

  const handleConfirmBind = async () => {
    if (!pairCode || !pendingFingerprint) return;
    setConfirmingBind(true);
    try {
      await merchantFetch<{ deviceId: string; deviceName: string }>(
        `/api/v1/merchant/desktop/pair-codes/${encodeURIComponent(pairCode)}/confirm`,
        {
          method: 'POST',
          body: JSON.stringify({ claimFingerprint: pendingFingerprint }),
        },
      );
      setBindStep('done');
      toast.success('电脑已成功绑定，正在等待桌面端上线…');
      void loadData();
      // 桌面端约 1-2s 内轮询领取凭证并建立 WSS 连接，延迟复刷一次自动切为「在线」
      setTimeout(() => void loadData(), 2_500);
      setTimeout(() => void loadData(), 5_000);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '确认配对失败，请重试');
    } finally {
      setConfirmingBind(false);
    }
  };

  const handleSlotPatch = async (slotId: string, patch: { purpose?: string; storeId?: string | null }) => {
    try {
      await merchantFetch(`/api/v1/merchant/desktop/slots/${encodeURIComponent(slotId)}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      toast.success('账号配置已更新');
      void loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新账号配置失败');
    }
  };

  const handleDeleteSlot = async (slotId: string) => {
    try {
      await merchantFetch(`/api/v1/merchant/desktop/slots/${encodeURIComponent(slotId)}`, {
        method: 'DELETE',
      });
      toast.success('平台账号已删除');
      void loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除平台账号失败，请稍后重试');
    }
  };

  const handleUnbind = async (deviceId: string) => {
    try {
      await merchantFetch(`/api/v1/merchant/desktop/devices/${encodeURIComponent(deviceId)}/unbind`, {
        method: 'POST',
      });
      toast.success('设备已解绑并下线');
      setInspectNode(null);
      void loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '解绑设备失败，请稍后重试');
    }
  };

  const nodes = useMemo<readonly DesktopNodeItem[]>(
    () =>
      (overview?.devices ?? []).map((d) => ({
        id: d.id,
        name: d.deviceName,
        storeName: d.storeName ?? '默认门店',
        online: d.online,
        lastSeen: d.online ? '刚刚' : formatLastSeen(d.lastSeenAt),
        busySlots: d.slots.filter((s) => s.health === 'BUSY').length,
        totalSlots: d.slotCount,
        slotItems: d.slots.map((s) => {
          const hm = HEALTH_META[s.health] ?? { label: '待检测', tone: 'gray' as const };
          return {
            id: s.id,
            platform: s.platform,
            platformLabel: PLATFORM_LABELS[s.platform] ?? s.platform,
            accountLabel: s.accountLabel,
            purposeLabel: PURPOSE_LABELS[s.purpose] ?? '通用',
            healthLabel: hm.label,
            healthTone: hm.tone,
          };
        }),
      })),
    [overview],
  );

  const storeOptions = useMemo(() => {
    const names = Array.from(new Set([...nodes.map((n) => n.storeName), ...slots.map((slot) => slot.storeName ?? '默认门店')]));
    return [{ value: 'ALL', label: '全部门店' }, ...names.map((name) => ({ value: name, label: name }))];
  }, [nodes, slots]);

  const storeIdOptions = useMemo(
    () => (overview?.stores ?? []).map((s) => ({ value: s.id, label: s.name })),
    [overview?.stores],
  );

  const filteredNodes = useMemo(
    () =>
      nodes.filter((n) => {
        if (filter === 'online' && !n.online) return false;
        if (filter === 'offline' && n.online) return false;
        if (storeFilter !== 'ALL' && n.storeName !== storeFilter) return false;
        return true;
      }),
    [nodes, filter, storeFilter],
  );

  const filteredSlots = useMemo(
    () =>
      slots.filter((s) => {
        if (storeFilter !== 'ALL' && (s.storeName ?? '默认门店') !== storeFilter) return false;
        if (platformFilter !== 'ALL' && s.platform !== platformFilter) return false;
        if (purposeFilter !== 'ALL' && s.purpose !== purposeFilter) return false;
        if (healthFilter !== 'ALL' && s.health !== healthFilter) return false;
        return true;
      }),
    [slots, storeFilter, platformFilter, purposeFilter, healthFilter],
  );

  function clearFilters() {
    setFilter('all');
    setPlatformFilter('ALL');
    setPurposeFilter('ALL');
    setHealthFilter('ALL');
    setStoreFilter('ALL');
  }

  return {
    pollError, tenant, canBind, overview, slots, loading, loadError, viewMode, setViewMode, filter, setFilter,
    storeFilter, setStoreFilter, platformFilter, setPlatformFilter, purposeFilter, setPurposeFilter,
    healthFilter, setHealthFilter, bindStep, setBindStep, pairCode, setPairCode, pendingFingerprint,
    pendingDeviceName, confirmingBind, inspectNode, setInspectNode, desktopRelease, loadData, subscriptionInactive,
    startBind, handleConfirmBind, handleSlotPatch, handleDeleteSlot, handleUnbind, nodes, storeOptions, storeIdOptions,
    filteredNodes, filteredSlots, navigate, canManage, clearFilters,
  };
}
