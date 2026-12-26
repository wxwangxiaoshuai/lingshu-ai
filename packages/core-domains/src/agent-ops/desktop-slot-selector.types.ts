import type {
  DesktopDeviceId,
  DesktopPlatform,
  DesktopSlotId,
  StoreId,
  TenantContext,
} from '@lingshu/shared';

export type SlotSelectionPurpose =
  | 'content_search'
  | 'content_inspect'
  | 'geo_probe'
  | 'viral_sweep'
  | 'comment_scan'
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
