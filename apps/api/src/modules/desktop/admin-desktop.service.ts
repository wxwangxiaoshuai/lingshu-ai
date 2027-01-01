import {
  auditRepository,
  desktopAdminRepository,
  desktopRepository,
  storeRepository,
  tenantRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DesktopDeviceRow,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  PagedResult,
  RedisKeys,
  type AdminDesktopDeviceDetailDto,
  type AdminDesktopDeviceListItemDto,
  type AdminDesktopDeviceListQuery,
  type AdminDesktopFleetSummaryDto,
  type AdminDesktopForceUnbindResultDto,
  type DesktopDeviceId,
  type Logger,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { RedisHandle } from '@lingshu/redis';
import {
  toAdminDesktopDetail,
  toAdminDesktopExecutionDto,
  toAdminDesktopListItem,
  toAdminDesktopSlotDto,
} from './admin-desktop.mapper.js';
import {
  kickRevokedDesktopDevice,
  publishDesktopUnbindFollowups,
  settleDesktopUnbindInTx,
  type CommentScanSettledItem,
  type PoiReviewsSettledItem,
  type ViralDesktopSettledItem,
} from './desktop-unbind.js';

type DesktopRedisClient = RedisHandle['client'];

export interface AdminDesktopServiceDeps {
  readonly db: LingShuDb;
  readonly redis: DesktopRedisClient;
  readonly logger: Logger;
  readonly enqueueGeoDesktopSettled?: (payload: {
    readonly tenantId: TenantId;
    readonly desktopExecutionId?: string;
    readonly probeResultId?: string;
    readonly terminalClass: 'CANCELLED' | 'RECONCILE_REQUIRED';
  }) => Promise<void>;
  readonly enqueueViralDesktopSettled?: (payload: ViralDesktopSettledItem) => Promise<void>;
  readonly enqueueCommentScanSettled?: (payload: CommentScanSettledItem) => Promise<void>;
  readonly enqueueMapPoiReviewsSettled?: (payload: PoiReviewsSettledItem) => Promise<void>;
}

async function mgetOnline(
  redis: DesktopRedisClient,
  rows: ReadonlyArray<{ readonly id: string; readonly tenantId: string }>,
): Promise<Map<string, boolean>> {
  const online = new Map<string, boolean>();
  if (rows.length === 0) return online;
  const CHUNK_SIZE = 500;
  for (let offset = 0; offset < rows.length; offset += CHUNK_SIZE) {
    const slice = rows.slice(offset, offset + CHUNK_SIZE);
    const keys = slice.map((row) => RedisKeys.desktopOnline(row.tenantId as TenantId, row.id));
    const values = await redis.mget(...keys);
    slice.forEach((row, index) => {
      online.set(row.id, Boolean(values[index]));
    });
  }
  return online;
}

function unhealthyCount(slots: ReadonlyArray<{ health: string }>): number {
  return slots.filter((slot) => slot.health === 'LOGIN_EXPIRED' || slot.health === 'NEED_HUMAN').length;
}

export function createAdminDesktopService(deps: AdminDesktopServiceDeps) {
  async function hydrateDevices(
    devices: readonly DesktopDeviceRow[],
    onlineMap: Map<string, boolean>,
  ): Promise<AdminDesktopDeviceListItemDto[]> {
    const tenantIds = [...new Set(devices.map((d) => d.tenantId))] as TenantId[];
    const storeIds = [...new Set(devices.map((d) => d.storeId).filter((id): id is string => Boolean(id)))];
    const deviceIds = devices.map((d) => d.id);
    const { tenantNames, storeNames, slots } = await withPlatformAdminTransaction(deps.db, async (tx) => {
      const [names, stores, slotRows] = await Promise.all([
        tenantRepository.findNamesByIdsPlatform(tx, tenantIds),
        storeRepository.findNamesByIdsPlatform(tx, storeIds as never),
        desktopAdminRepository.listSlotsByDeviceIdsPlatform(tx, deviceIds),
      ]);
      return { tenantNames: names, storeNames: stores, slots: slotRows };
    });
    const slotsByDevice = new Map<string, typeof slots>();
    for (const slot of slots) {
      const list = slotsByDevice.get(slot.deviceId) ?? [];
      list.push(slot);
      slotsByDevice.set(slot.deviceId, list);
    }
    return devices.map((device) => {
      const deviceSlots = slotsByDevice.get(device.id) ?? [];
      return toAdminDesktopListItem({
        device,
        tenantName: tenantNames.get(device.tenantId) ?? '未知商家',
        storeName: device.storeId ? (storeNames.get(device.storeId) ?? null) : null,
        online: onlineMap.get(device.id) === true,
        slotCount: deviceSlots.length,
        unhealthySlotCount: unhealthyCount(deviceSlots),
      });
    });
  }

  return {
    async getFleetSummary(): Promise<AdminDesktopFleetSummaryDto> {
      const base = await withPlatformAdminTransaction(deps.db, (tx) =>
        desktopAdminRepository.loadFleetBasePlatform(tx),
      );
      const onlineMap = await mgetOnline(deps.redis, base.activeKeys);
      let onlineCount = 0;
      for (const key of base.activeKeys) {
        if (onlineMap.get(key.id)) onlineCount += 1;
      }
      return {
        activeCount: base.activeCount,
        onlineCount,
        offlineCount: base.activeCount - onlineCount,
        pausedCount: base.pausedCount,
        queuedTaskCount: base.queuedTaskCount,
        runningTaskCount: base.runningTaskCount,
        loginExpiredSlotCount: base.loginExpiredSlotCount,
        needHumanSlotCount: base.needHumanSlotCount,
        appVersions: base.appVersions,
      };
    },

    async listDevices(query: AdminDesktopDeviceListQuery) {
      const q = query.q?.trim();
      const includeRevokedExactId = Boolean(q && q.startsWith('ddev_'));
      const tenantIds =
        q && !includeRevokedExactId
          ? await withPlatformAdminTransaction(deps.db, (tx) =>
              tenantRepository.findIdsByNameLikePlatform(tx, q),
            )
          : [];
      const candidates = await withPlatformAdminTransaction(deps.db, (tx) =>
        desktopAdminRepository.listDeviceKeysPlatform(tx, {
          q,
          tenantIds,
          paused: query.paused,
          platform: query.platform,
          appVersion: query.appVersion,
          attention: query.attention,
          includeRevokedExactId,
        }),
      );
      const onlineMap = await mgetOnline(deps.redis, candidates);
      const filtered = candidates.filter((row) => {
        if (includeRevokedExactId) return true;
        if (query.status === 'online') return onlineMap.get(row.id) === true;
        if (query.status === 'offline') return onlineMap.get(row.id) !== true && row.status === 'ACTIVE';
        return true;
      });
      const start = (query.page - 1) * query.pageSize;
      const pageRows = filtered.slice(start, start + query.pageSize);
      const items = await hydrateDevices(pageRows, onlineMap);
      return PagedResult.of(items, { page: query.page, pageSize: query.pageSize, total: filtered.length });
    },

    async getDeviceDetail(deviceId: DesktopDeviceId): Promise<AdminDesktopDeviceDetailDto> {
      const device = await withPlatformAdminTransaction(deps.db, (tx) =>
        desktopAdminRepository.findDeviceByIdPlatform(tx, deviceId),
      );
      if (!device) throw AppError.notFound('桌面设备不存在');
      const onlineMap = await mgetOnline(deps.redis, [device]);
      const [item] = await hydrateDevices([device], onlineMap);
      const { slots, executions, storeNames } = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const slotRows = await desktopAdminRepository.listSlotsByDeviceIdsPlatform(tx, [device.id]);
        const storeIds = [...new Set(slotRows.map((s) => s.storeId).filter((id): id is string => Boolean(id)))];
        const [execRows, names] = await Promise.all([
          desktopAdminRepository.listRecentExecutionsPlatform(tx, deviceId, 10),
          storeRepository.findNamesByIdsPlatform(tx, storeIds as never),
        ]);
        return { slots: slotRows, executions: execRows, storeNames: names };
      });
      return toAdminDesktopDetail({
        item: item!,
        slots: slots.map((slot) =>
          toAdminDesktopSlotDto(slot, slot.storeId ? (storeNames.get(slot.storeId) ?? null) : null),
        ),
        recentExecutions: executions.map(toAdminDesktopExecutionDto),
      });
    },

    async forceUnbind(input: {
      readonly deviceId: DesktopDeviceId;
      readonly reason: string;
      readonly actorUserId: UserId;
      readonly traceId: TraceId;
      readonly clientIp?: string | null;
    }): Promise<AdminDesktopForceUnbindResultDto> {
      const device = await withPlatformAdminTransaction(deps.db, (tx) =>
        desktopAdminRepository.findDeviceByIdPlatform(tx, input.deviceId),
      );
      if (!device) throw AppError.notFound('桌面设备不存在');
      if (device.status === 'REVOKED') {
        return { ok: true, alreadyRevoked: true, cancelledCount: 0, reconcileCount: 0 };
      }

      const tenantId = device.tenantId as TenantId;
      const tenantNames = await withPlatformAdminTransaction(deps.db, (tx) =>
        tenantRepository.findNamesByIdsPlatform(tx, [tenantId]),
      );
      const tenantName = tenantNames.get(tenantId) ?? '未知商家';
      const now = new Date();
      // 信号仓储与账本降级绑定 TenantTx：先定位商家，再进入该租户事务完成与商家解绑相同的原子收口
      const settled = await withTenantTransaction(deps.db, tenantId, async (tx) => {
        const current = await desktopRepository.findDeviceById(tx, tenantId, input.deviceId);
        if (!current) throw AppError.notFound('桌面设备不存在');
        if (current.status === 'REVOKED') {
          return { alreadyRevoked: true as const, cancelledCount: 0, reconcileCount: 0, wakes: [], committed: [], geoSettledItems: [] };
        }
        const cleanup = await desktopRepository.revokeDeviceAndCleanup(
          tx,
          tenantId,
          input.deviceId,
          input.actorUserId,
          now,
        );
        const follow = await settleDesktopUnbindInTx(tx, tenantId, cleanup, now);
        await auditRepository.append(tx, {
          tenantId,
          actorUserId: input.actorUserId,
          action: 'admin.desktop.force_unbind',
          targetType: 'desktop_device',
          targetId: input.deviceId,
          traceId: input.traceId,
          clientIp: input.clientIp ?? null,
          afterSnapshot: {
            tenantName,
            deviceName: current.deviceName,
            reason: input.reason,
          },
        });
        return {
          alreadyRevoked: false as const,
          cancelledCount: cleanup.cancelledOffline.length,
          reconcileCount: cleanup.inFlightReconcile.length,
          ...follow,
        };
      });

      if (settled.alreadyRevoked) {
        return { ok: true, alreadyRevoked: true, cancelledCount: 0, reconcileCount: 0 };
      }

      if (settled.geoSettledItems.length > 0 && deps.enqueueGeoDesktopSettled) {
        await Promise.allSettled(settled.geoSettledItems.map((p) => deps.enqueueGeoDesktopSettled!(p)));
      }
      if (settled.viralSettledItems.length > 0 && deps.enqueueViralDesktopSettled) {
        await Promise.allSettled(settled.viralSettledItems.map((p) => deps.enqueueViralDesktopSettled!(p)));
      }
      if (settled.commentScanSettledItems.length > 0 && deps.enqueueCommentScanSettled) {
        await Promise.allSettled(settled.commentScanSettledItems.map((p) => deps.enqueueCommentScanSettled!(p)));
      }
      if (settled.poiReviewsSettledItems.length > 0 && deps.enqueueMapPoiReviewsSettled) {
        await Promise.allSettled(settled.poiReviewsSettledItems.map((p) => deps.enqueueMapPoiReviewsSettled!(p)));
      }
      await kickRevokedDesktopDevice({
        redis: deps.redis,
        logger: deps.logger,
        tenantId,
        deviceId: input.deviceId,
      });
      await publishDesktopUnbindFollowups({
        redis: deps.redis,
        logger: deps.logger,
        tenantId,
        deviceId: input.deviceId,
        wakes: settled.wakes,
        committed: settled.committed,
      });
      deps.logger.info(
        {
          traceId: input.traceId,
          tenantId,
          deviceId: input.deviceId,
          actorUserId: input.actorUserId,
          cancelledCount: settled.cancelledCount,
          reconcileCount: settled.reconcileCount,
        },
        '平台已紧急解绑桌面设备并触发强踢',
      );
      return {
        ok: true,
        alreadyRevoked: false,
        cancelledCount: settled.cancelledCount,
        reconcileCount: settled.reconcileCount,
      };
    },
  };
}

export type AdminDesktopService = ReturnType<typeof createAdminDesktopService>;
