import type { StoreId, TenantId, UserId } from '@lingshu/shared';

/**
 * 桌面端在线态只读窄端口（D4）：
 * 基线尚无 desktop_* 物理表时通过此端口隔离，未接入返回 NOT_CONNECTED_YET，
 * 后续桌面端心跳子系统上线仅需替换适配器，零侵入修改探针与简报聚合器。
 */
export interface DesktopOfflineDeviceItem {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly storeId: StoreId | null;
  readonly offlineMinutes: number;
  readonly lastSeenAtIso: string;
}

export interface DesktopStatusSnapshot {
  readonly status: 'CONNECTED' | 'NOT_CONNECTED_YET';
  readonly onlineCount: number;
  readonly totalBoundCount: number;
  readonly offlineDevices: readonly DesktopOfflineDeviceItem[];
}

export interface DesktopStatusQueryPort {
  getDesktopStatus(input: {
    readonly tenantId: TenantId;
    readonly storeId?: StoreId | null;
    readonly userId?: UserId;
  }): Promise<DesktopStatusSnapshot>;
}

/** 默认未接入态适配器：探针静默不误报、简报展示「数据接入中」、试跑如实提示 */
export function createNotConnectedDesktopStatusPort(): DesktopStatusQueryPort {
  return {
    async getDesktopStatus(): Promise<DesktopStatusSnapshot> {
      return {
        status: 'NOT_CONNECTED_YET',
        onlineCount: 0,
        totalBoundCount: 0,
        offlineDevices: [],
      };
    },
  };
}
