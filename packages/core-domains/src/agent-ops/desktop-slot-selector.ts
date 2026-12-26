import { desktopRepository, storeRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import {
  CONTENT_INTEL_PLATFORMS,
  DESKTOP_PLATFORM_LABELS,
  RedisKeys,
  type DesktopDeviceId,
  type DesktopPlatform,
  type DesktopSlotId,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';

export type SlotSelectionPurpose =
  | 'content_search'
  | 'content_inspect'
  | 'geo_probe'
  | 'viral_sweep'
  | 'general';

export type SlotGapReason =
  | 'STORE_FROZEN'
  | 'NO_DEVICE'
  | 'ALL_OFFLINE'
  | 'ALL_PAUSED'
  | 'NO_PLATFORM_SLOT'
  | 'LOGIN_EXPIRED'
  | 'ALL_BUSY_OR_COOLDOWN';

export interface SelectedSlotMatch {
  readonly matched: true;
  readonly slotId: DesktopSlotId;
  readonly deviceId: DesktopDeviceId;
  readonly deviceName: string;
  readonly accountLabel: string;
  readonly platform: DesktopPlatform;
  readonly effectiveStoreId: StoreId | null;
  readonly storeName?: string;
  /** 当 allowOffline=true 回退选中离线设备槽位时为 false，供上层走 24h 离线待领队列 */
  readonly online: boolean;
  /** 同作用域内其余已在线且健康空闲的公域采集平台，供情报卡「再看看其他平台」使用 */
  readonly otherOnlinePlatforms: readonly DesktopPlatform[];
}

export interface UnmatchedSlotResult {
  readonly matched: false;
  readonly gapReason: SlotGapReason;
  readonly messageZh: string;
}

export type SlotSelectionResult = SelectedSlotMatch | UnmatchedSlotResult;

export interface EnrichedDesktopSlotView {
  readonly slotId: DesktopSlotId;
  readonly deviceId: DesktopDeviceId;
  readonly deviceName: string;
  readonly storeId: StoreId | null;
  readonly storeName?: string;
  readonly platform: DesktopPlatform;
  readonly platformLabel: string;
  readonly accountLabel: string;
  readonly purpose: string;
  readonly health: string;
  readonly online: boolean;
  readonly paused: boolean;
  readonly busy: boolean;
  readonly cooldownUntilIso: string | null;
}

export interface DesktopSlotSelector {
  listEnrichedSlots(
    ctx: TenantContext,
    filter?: { readonly platform?: DesktopPlatform; readonly purpose?: string },
  ): Promise<{
    readonly storeFrozen: boolean;
    readonly deviceCount: number;
    readonly slots: readonly EnrichedDesktopSlotView[];
  }>;
  selectSlot(
    ctx: TenantContext,
    input: {
      readonly purpose: SlotSelectionPurpose;
      readonly preferredPlatform?: DesktopPlatform;
      readonly explicitSlotId?: DesktopSlotId;
      readonly allowOffline?: boolean;
    },
  ): Promise<SlotSelectionResult>;
}

function isTenantWideRole(role: TenantContext['role']): boolean {
  return role === 'tenant_owner' || role === 'platform_admin';
}

/** 校验调用者是否可访问指定设备/槽位（effectiveStoreId === null 代表租户共享设备） */
export function canAccessStoreScopedSlot(
  ctx: TenantContext,
  effectiveStoreId: StoreId | null,
): boolean {
  if (isTenantWideRole(ctx.role)) return true;
  if (!ctx.storeId) return false;
  return effectiveStoreId === null || effectiveStoreId === ctx.storeId;
}

function parseCooldownUntilIso(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    return (JSON.parse(raw) as { untilIso?: string }).untilIso ?? new Date(Date.now() + 60_000).toISOString();
  } catch {
    return new Date(Date.now() + 60_000).toISOString();
  }
}

/**
 * 桌面执行端隐形自动选槽引擎（SSOT，供 open_desktop / sys_overview / viral 共用）：
 * - 单事务查设备+槽位+活跃占用+活跃门店，再用单次批量 Redis MGET 聚合在线态与冷却态，零 N+1；
 * - 强制门店隔离与冻结早退，支持租户共享设备（effectiveStoreId === null）；
 * - 支持 allowOffline=true 回退选中离线设备槽位，供 931 定时巡检入 24h 离线队列。
 */
export function createDesktopSlotSelector(deps: {
  readonly db: LingShuDb;
  readonly redis: { mget(...keys: string[]): Promise<Array<string | null>> };
}): DesktopSlotSelector {
  async function listEnrichedSlots(
    ctx: TenantContext,
    filter?: { readonly platform?: DesktopPlatform; readonly purpose?: string },
  ) {
    const snapshot = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      if (ctx.storeId) {
        const currentStore = await storeRepository.findById(tx, ctx.tenantId, ctx.storeId);
        if (!currentStore || currentStore.deletedAt || currentStore.status !== 'ACTIVE') {
          return {
            storeFrozen: true as const,
            devices: [],
            slots: [],
            activeSlotIds: new Set<string>(),
            storeMap: new Map<string, string>(),
          };
        }
      }
      const [devices, slots, activeSlotIds, stores] = await Promise.all([
        desktopRepository.listDevices(tx, ctx.tenantId, { includeRevoked: false }),
        desktopRepository.listSlots(tx, ctx.tenantId, {
          platform: filter?.platform,
          purpose: filter?.purpose,
        }),
        desktopRepository.listActiveExecutionSlotIds(tx, ctx.tenantId),
        storeRepository.listActiveByTenant(tx, ctx.tenantId),
      ]);
      const storeMap = new Map(stores.map((s) => [s.id, s.name]));
      return { storeFrozen: false as const, devices, slots, activeSlotIds, storeMap };
    });

    if (snapshot.storeFrozen) {
      return { storeFrozen: true, deviceCount: 0, slots: [] };
    }

    const activeDevices = snapshot.devices.filter((d) => {
      if (d.status !== 'ACTIVE') return false;
      return canAccessStoreScopedSlot(ctx, (d.storeId as StoreId | null) ?? null);
    });
    if (activeDevices.length === 0) {
      return { storeFrozen: false, deviceCount: 0, slots: [] };
    }

    const devById = new Map(activeDevices.map((d) => [d.id, d]));
    const visibleSlots = snapshot.slots.filter((s) => {
      const dev = devById.get(s.deviceId);
      if (!dev) return false;
      const effStore = ((s.storeId ?? dev.storeId) as StoreId | null) ?? null;
      if (effStore && !snapshot.storeMap.has(effStore)) return false;
      return canAccessStoreScopedSlot(ctx, effStore);
    });

    // 单次批量 Redis MGET 聚合在线态与风控冷却态（空数组早退防 ioredis 抛错）
    const onlineKeys = activeDevices.map((d) => RedisKeys.desktopOnline(ctx.tenantId, d.id));
    const cooldownKeys = visibleSlots.map((s) => RedisKeys.desktopSlotCooldown(ctx.tenantId, s.id));
    const allKeys = [...onlineKeys, ...cooldownKeys];
    const mgetRes = allKeys.length > 0 ? await deps.redis.mget(...allKeys) : [];

    const onlineDeviceIds = new Set<string>();
    activeDevices.forEach((d, idx) => {
      if (mgetRes[idx]) onlineDeviceIds.add(d.id);
    });

    const enriched: EnrichedDesktopSlotView[] = visibleSlots.map((s, idx) => {
      const dev = devById.get(s.deviceId)!;
      const effStore = ((s.storeId ?? dev.storeId) as StoreId | null) ?? null;
      const platform = s.platform as DesktopPlatform;
      return {
        slotId: s.id as DesktopSlotId,
        deviceId: dev.id as DesktopDeviceId,
        deviceName: dev.deviceName,
        storeId: effStore,
        storeName: effStore ? snapshot.storeMap.get(effStore) : undefined,
        platform,
        platformLabel: DESKTOP_PLATFORM_LABELS[platform] ?? platform,
        accountLabel: s.accountLabel,
        purpose: s.purpose,
        health: s.health,
        online: onlineDeviceIds.has(dev.id),
        paused: Boolean(dev.paused),
        busy: snapshot.activeSlotIds.has(s.id),
        cooldownUntilIso: parseCooldownUntilIso(mgetRes[activeDevices.length + idx]),
      };
    });

    return { storeFrozen: false, deviceCount: activeDevices.length, slots: enriched };
  }

  async function selectSlot(
    ctx: TenantContext,
    input: {
      readonly purpose: SlotSelectionPurpose;
      readonly preferredPlatform?: DesktopPlatform;
      readonly explicitSlotId?: DesktopSlotId;
      readonly allowOffline?: boolean;
    },
  ): Promise<SlotSelectionResult> {
    const { storeFrozen, deviceCount, slots } = await listEnrichedSlots(ctx);
    if (storeFrozen) {
      return { matched: false, gapReason: 'STORE_FROZEN', messageZh: '当前门店已停用，无法调度桌面执行端' };
    }
    if (deviceCount === 0) {
      return { matched: false, gapReason: 'NO_DEVICE', messageZh: '尚未绑定可用的桌面执行端' };
    }

    const scopePool = input.explicitSlotId ? slots.filter((s) => s.slotId === input.explicitSlotId) : slots;
    const isUsableOnline = (s: EnrichedDesktopSlotView) =>
      s.online && !s.paused && s.health === 'READY' && !s.busy && !s.cooldownUntilIso;
    const isUsableOffline = (s: EnrichedDesktopSlotView) =>
      !s.online && !s.paused && s.health === 'READY' && !s.cooldownUntilIso;

    const rankStoreAffinity = (s: EnrichedDesktopSlotView): number => {
      if (ctx.storeId && s.storeId === ctx.storeId) return 0;
      if (s.storeId === null) return 1;
      return 2;
    };

    const pickBest = (candidates: readonly EnrichedDesktopSlotView[]): EnrichedDesktopSlotView | null => {
      const onlineHit = candidates
        .filter(isUsableOnline)
        .sort((a, b) => rankStoreAffinity(a) - rankStoreAffinity(b))[0];
      if (onlineHit) return onlineHit;
      if (!input.allowOffline) return null;
      return (
        candidates
          .filter(isUsableOffline)
          .sort((a, b) => rankStoreAffinity(a) - rankStoreAffinity(b))[0] ?? null
      );
    };

    let chosen: EnrichedDesktopSlotView | null = null;
    let platformPool: readonly EnrichedDesktopSlotView[] = scopePool;

    if (input.purpose === 'geo_probe') {
      chosen = pickBest(scopePool.filter((s) => s.platform === 'generic')) ?? pickBest(scopePool);
    } else if (input.preferredPlatform) {
      platformPool = scopePool.filter((s) => s.platform === input.preferredPlatform);
      chosen = pickBest(platformPool);
    } else if (input.purpose === 'content_search') {
      for (const p of CONTENT_INTEL_PLATFORMS) {
        const hit = pickBest(scopePool.filter((s) => s.platform === p));
        if (hit) {
          chosen = hit;
          break;
        }
      }
      platformPool = scopePool.filter((s) =>
        (CONTENT_INTEL_PLATFORMS as readonly string[]).includes(s.platform),
      );
    } else {
      chosen = pickBest(scopePool);
    }

    if (chosen) {
      const otherOnlinePlatforms = CONTENT_INTEL_PLATFORMS.filter(
        (p) => p !== chosen!.platform && slots.some((s) => s.platform === p && isUsableOnline(s)),
      );
      return {
        matched: true,
        slotId: chosen.slotId,
        deviceId: chosen.deviceId,
        deviceName: chosen.deviceName,
        accountLabel: chosen.accountLabel,
        platform: chosen.platform,
        effectiveStoreId: chosen.storeId,
        storeName: chosen.storeName,
        online: chosen.online,
        otherOnlinePlatforms,
      };
    }

    const onlineSlots = scopePool.filter((s) => s.online);
    if (scopePool.length > 0 && onlineSlots.length === 0) {
      return { matched: false, gapReason: 'ALL_OFFLINE', messageZh: '已绑定的桌面电脑当前均离线' };
    }
    if (onlineSlots.length > 0 && onlineSlots.every((s) => s.paused)) {
      return { matched: false, gapReason: 'ALL_PAUSED', messageZh: '在线电脑已开启暂停接单' };
    }
    if (platformPool.length === 0) {
      return { matched: false, gapReason: 'NO_PLATFORM_SLOT', messageZh: '尚未配置对应平台的账号槽位' };
    }
    if (platformPool.some((s) => s.online && !s.paused && s.health !== 'READY')) {
      return {
        matched: false,
        gapReason: 'LOGIN_EXPIRED',
        messageZh: '对应平台账号登录已过期，请先在桌面端重新登录',
      };
    }
    return {
      matched: false,
      gapReason: 'ALL_BUSY_OR_COOLDOWN',
      messageZh: '当前账号槽位正忙或处于安全冷却中，请稍后再试',
    };
  }

  return { listEnrichedSlots, selectSlot };
}
