import { desktopRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import { RedisKeys, type StoreId } from '@lingshu/shared';
import type { DesktopOfflineDeviceItem, DesktopStatusQueryPort, DesktopStatusSnapshot } from './desktop-status.port.js';

export interface DesktopStatusRedisClient {
  mget(...keys: string[]): Promise<Array<string | null>>;
}

/**
 * 真实桌面端在线态只读适配器（查 PG ACTIVE 设备 + Redis MGET 批量在线路由）
 */
export function createRedisDesktopStatusPort(deps: {
  readonly db: LingShuDb;
  readonly redis: DesktopStatusRedisClient;
  readonly now?: () => Date;
}): DesktopStatusQueryPort {
  const nowFn = deps.now ?? (() => new Date());

  return {
    async getDesktopStatus(input): Promise<DesktopStatusSnapshot> {
      const devices = await withTenantTransaction(deps.db, input.tenantId, (tx) =>
        desktopRepository.listDevices(tx, input.tenantId, { includeRevoked: false }),
      );
      const filtered = input.storeId
        ? devices.filter((d) => !d.storeId || d.storeId === input.storeId)
        : devices;

      if (filtered.length === 0) {
        return {
          status: 'CONNECTED',
          onlineCount: 0,
          totalBoundCount: 0,
          offlineDevices: [],
        };
      }

      const keys = filtered.map((d) => RedisKeys.desktopOnline(input.tenantId, d.id));
      const states = await deps.redis.mget(...keys);
      const nowMs = nowFn().getTime();

      let onlineCount = 0;
      const offlineDevices: DesktopOfflineDeviceItem[] = [];
      for (let i = 0; i < filtered.length; i++) {
        const device = filtered[i]!;
        if (states[i]) {
          onlineCount += 1;
        } else {
          const lastSeen = device.lastSeenAt ?? device.createdAt;
          const offlineMinutes = Math.max(0, Math.floor((nowMs - lastSeen.getTime()) / 60_000));
          offlineDevices.push({
            deviceId: device.id,
            deviceName: device.deviceName,
            storeId: (device.storeId as StoreId | null) ?? null,
            offlineMinutes,
            lastSeenAtIso: lastSeen.toISOString(),
          });
        }
      }

      return {
        status: 'CONNECTED',
        onlineCount,
        totalBoundCount: filtered.length,
        offlineDevices,
      };
    },
  };
}
