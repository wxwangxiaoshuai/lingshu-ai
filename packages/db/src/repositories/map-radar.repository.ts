import { desc, eq, sql } from 'drizzle-orm';
import {
  IdFactory,
  type MapCompetitorRadarItem,
  type MapDesktopEnhancementStatus,
  type MapOwnPoiItem,
  type MapPoiRadarSnapshotId,
  type MapProspectItem,
  type MapProspectStats,
  type MapProviderCode,
  type MapRadarTriggerSource,
  type MapSearchBatchId,
  type SessionId,
  type StoreId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { geoPoiAudits } from '../schema/geo.js';
import {
  mapPoiRadarSnapshots,
  mapProspectBatches,
  mapQuotaLedgers,
  type MapPoiRadarSnapshotRow,
  type MapProspectBatchRow,
  type MapQuotaLedgerRow,
} from '../schema/map-radar.js';
import { stores } from '../schema/tenant.js';

export type { MapPoiRadarSnapshotRow, MapProspectBatchRow, MapQuotaLedgerRow };

/**
 * 923 地图拓客与门店 POI 雷达租户安全仓储
 * 严格要求所有方法显式传入必填 tenantId 并经 createTenantScope 约束隔离
 */
export const mapRadarRepository = {
  /** 锁行读取或初始化租户当期配额账本（FOR UPDATE 防同租户并发穿透） */
  async lockOrCreateQuotaLedger(
    tx: TenantTx,
    tenantId: TenantId,
    periodKey: string,
  ): Promise<MapQuotaLedgerRow> {
    const scope = createTenantScope(tx, tenantId);
    await scope.tx
      .insert(mapQuotaLedgers)
      .values({
        id: IdFactory.mapQuotaLedger(),
        tenantId,
        periodKey,
        reservedCount: 0,
        usedCount: 0,
      })
      .onConflictDoNothing({
        target: [mapQuotaLedgers.tenantId, mapQuotaLedgers.periodKey],
      });

    const rows = await scope
      .selectFrom(mapQuotaLedgers, eq(mapQuotaLedgers.periodKey, periodKey))
      .for('update')
      .limit(1);
    return rows[0]!;
  },

  /** 原子增加在途预占次数 */
  async reserveQuota(
    tx: TenantTx,
    tenantId: TenantId,
    periodKey: string,
    delta = 1,
  ): Promise<MapQuotaLedgerRow> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        mapQuotaLedgers,
        {
          reservedCount: sql`${mapQuotaLedgers.reservedCount} + ${delta}`,
          updatedAt: new Date(),
        },
        eq(mapQuotaLedgers.periodKey, periodKey),
      )
      .returning();
    return row!;
  },

  /** 事务成功提交：将预占次数原子转入已消耗次数 */
  async commitReservedQuota(
    tx: TenantTx,
    tenantId: TenantId,
    periodKey: string,
    delta = 1,
  ): Promise<MapQuotaLedgerRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        mapQuotaLedgers,
        {
          reservedCount: sql`GREATEST(0, ${mapQuotaLedgers.reservedCount} - ${delta})`,
          usedCount: sql`${mapQuotaLedgers.usedCount} + ${delta}`,
          updatedAt: new Date(),
        },
        eq(mapQuotaLedgers.periodKey, periodKey),
      )
      .returning();
    return row ?? null;
  },

  /** 失败或 0 结果释放预占（绝不扣减 used_count） */
  async releaseReservedQuota(
    tx: TenantTx,
    tenantId: TenantId,
    periodKey: string,
    delta = 1,
  ): Promise<MapQuotaLedgerRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        mapQuotaLedgers,
        {
          reservedCount: sql`GREATEST(0, ${mapQuotaLedgers.reservedCount} - ${delta})`,
          updatedAt: new Date(),
        },
        eq(mapQuotaLedgers.periodKey, periodKey),
      )
      .returning();
    return row ?? null;
  },

  /** 落盘 B2B 地图找客批次快照 */
  async createProspectBatch(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly storeId: StoreId | null;
      readonly createdByUserId: UserId;
      readonly city: string;
      readonly districtLabel: string;
      readonly industryKeyword: string;
      readonly radiusMeters: number;
      readonly centerLat: number | null;
      readonly centerLng: number | null;
      readonly providerCode: MapProviderCode;
      readonly cacheHit: boolean;
      readonly batchTag: string;
      readonly stats: MapProspectStats;
      readonly items: MapProspectItem[];
    },
  ): Promise<MapProspectBatchRow> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope.tx
      .insert(mapProspectBatches)
      .values({
        id: IdFactory.mapSearchBatch(),
        tenantId,
        storeId: input.storeId,
        createdByUserId: input.createdByUserId,
        city: input.city,
        districtLabel: input.districtLabel,
        industryKeyword: input.industryKeyword,
        radiusMeters: input.radiusMeters,
        centerLat: input.centerLat,
        centerLng: input.centerLng,
        providerCode: input.providerCode,
        cacheHit: input.cacheHit,
        batchTag: input.batchTag,
        statsJson: input.stats,
        itemsJson: input.items,
        importedPoiKeysJson: [],
      })
      .returning();
    return row!;
  },

  async findProspectBatchById(
    tx: TenantTx,
    tenantId: TenantId,
    batchId: MapSearchBatchId,
  ): Promise<MapProspectBatchRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(mapProspectBatches, eq(mapProspectBatches.id, batchId))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 幂等并入已入 944 线索池的商户指纹列表 */
  async updateBatchImportedPoiKeys(
    tx: TenantTx,
    tenantId: TenantId,
    batchId: MapSearchBatchId,
    importedPoiKeys: string[],
  ): Promise<MapProspectBatchRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const [row] = await scope
      .update(
        mapProspectBatches,
        {
          importedPoiKeysJson: importedPoiKeys,
          importedAt: now,
          updatedAt: now,
        },
        eq(mapProspectBatches.id, batchId),
      )
      .returning();
    return row ?? null;
  },

  /** 落盘 C 端门店 POI 竞品雷达快照 */
  async createPoiRadarSnapshot(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly storeId: StoreId;
      readonly triggerSource: MapRadarTriggerSource;
      readonly actualRadiusMeters: number;
      readonly expandedTo5km: boolean;
      readonly desktopEnhanced: boolean;
      readonly enhancementStatus: MapDesktopEnhancementStatus;
      readonly desktopExecutionId?: string | null;
      readonly sourceSessionId?: SessionId | null;
      readonly sourceSurfaceId?: string | null;
      readonly healthScore: number;
      readonly ownPoiItems: MapOwnPoiItem[];
      readonly competitors: MapCompetitorRadarItem[];
      readonly painPoints: Array<{ competitorName: string; weakness: string; counterAngle: string }>;
    },
  ): Promise<MapPoiRadarSnapshotRow> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope.tx
      .insert(mapPoiRadarSnapshots)
      .values({
        id: IdFactory.mapPoiRadarSnapshot(),
        tenantId,
        storeId: input.storeId,
        triggerSource: input.triggerSource,
        actualRadiusMeters: input.actualRadiusMeters,
        expandedTo5km: input.expandedTo5km,
        desktopEnhanced: input.desktopEnhanced,
        enhancementStatus: input.enhancementStatus,
        desktopExecutionId: input.desktopExecutionId ?? null,
        sourceSessionId: input.sourceSessionId ?? null,
        sourceSurfaceId: input.sourceSurfaceId ?? null,
        healthScore: input.healthScore,
        ownPoiSummaryJson: input.ownPoiItems,
        competitorsJson: input.competitors,
        painPointsJson: input.painPoints,
      })
      .returning();
    return row!;
  },

  async findPoiRadarSnapshotById(
    tx: TenantTx,
    tenantId: TenantId,
    snapshotId: MapPoiRadarSnapshotId,
  ): Promise<MapPoiRadarSnapshotRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(mapPoiRadarSnapshots, eq(mapPoiRadarSnapshots.id, snapshotId))
      .limit(1);
    return rows[0] ?? null;
  },

  async findLatestPoiRadarSnapshot(
    tx: TenantTx,
    tenantId: TenantId,
    storeId: StoreId,
  ): Promise<MapPoiRadarSnapshotRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(mapPoiRadarSnapshots, eq(mapPoiRadarSnapshots.storeId, storeId))
      .orderBy(desc(mapPoiRadarSnapshots.createdAt))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 绑定异步桌面端 poi.reviews.scan 执行 ID */
  async bindSnapshotDesktopExecution(
    tx: TenantTx,
    tenantId: TenantId,
    snapshotId: MapPoiRadarSnapshotId,
    input: {
      readonly desktopExecutionId: string | null;
      readonly enhancementStatus: MapDesktopEnhancementStatus;
    },
  ): Promise<MapPoiRadarSnapshotRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        mapPoiRadarSnapshots,
        {
          desktopExecutionId: input.desktopExecutionId,
          enhancementStatus: input.enhancementStatus,
          updatedAt: new Date(),
        },
        eq(mapPoiRadarSnapshots.id, snapshotId),
      )
      .returning();
    return row ?? null;
  },

  /** 桌面端异步增强回执结算更新（幂等锁行后调用） */
  async updatePoiRadarSnapshotEnhancement(
    tx: TenantTx,
    tenantId: TenantId,
    snapshotId: MapPoiRadarSnapshotId,
    patch: {
      readonly desktopEnhanced: boolean;
      readonly enhancementStatus: MapDesktopEnhancementStatus;
      readonly healthScore?: number;
      readonly ownPoiItems?: MapOwnPoiItem[];
      readonly competitors?: MapCompetitorRadarItem[];
      readonly painPoints?: Array<{ competitorName: string; weakness: string; counterAngle: string }>;
    },
  ): Promise<MapPoiRadarSnapshotRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        mapPoiRadarSnapshots,
        {
          desktopEnhanced: patch.desktopEnhanced,
          enhancementStatus: patch.enhancementStatus,
          ...(patch.healthScore !== undefined ? { healthScore: patch.healthScore } : {}),
          ...(patch.ownPoiItems !== undefined ? { ownPoiSummaryJson: patch.ownPoiItems } : {}),
          ...(patch.competitors !== undefined ? { competitorsJson: patch.competitors } : {}),
          ...(patch.painPoints !== undefined ? { painPointsJson: patch.painPoints } : {}),
          updatedAt: new Date(),
        },
        eq(mapPoiRadarSnapshots.id, snapshotId),
      )
      .returning();
    return row ?? null;
  },

  /** 缓存门店地理编码坐标，避免重复消耗 geocode 配额 */
  async updateStoreCoordinates(
    tx: TenantTx,
    tenantId: TenantId,
    storeId: StoreId,
    coords: { readonly latitude: number; readonly longitude: number },
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      stores,
      {
        latitude: coords.latitude,
        longitude: coords.longitude,
        updatedAt: new Date(),
      },
      eq(stores.id, storeId),
    );
  },

  /** 平台级清理指定测试租户的 923 临时数据（仅用于测试清理，确保开发环境零残留） */
  async cleanupTenantDataPlatform(ptx: PlatformTx, tenantId: TenantId): Promise<void> {
    await ptx.delete(geoPoiAudits).where(eq(geoPoiAudits.tenantId, tenantId));
    await ptx.delete(mapQuotaLedgers).where(eq(mapQuotaLedgers.tenantId, tenantId));
    await ptx.delete(mapProspectBatches).where(eq(mapProspectBatches.tenantId, tenantId));
    await ptx.delete(mapPoiRadarSnapshots).where(eq(mapPoiRadarSnapshots.tenantId, tenantId));
  },
};
