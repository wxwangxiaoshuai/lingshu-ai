import { desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import {
  IdFactory,
  type AssetId,
  type AssetScope,
  type DesktopAssetFolderId,
  type DesktopAssetFolderStatus,
  type DesktopAssetSyncBatchId,
  type DesktopAssetSyncSkipReason,
  type DesktopAssetSyncStats,
  type DesktopDeviceId,
  type DesktopExecutionId,
  type DesktopFolderSyncTrigger,
  type DesktopSyncBatchStatus,
  type DesktopSyncBroadcastStatus,
  type DesktopSyncUnderstandMode,
  type ProactiveBroadcastItemId,
  type StoreId,
  type TenantId,
} from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { mediaAssets } from '../schema/assets.js';
import {
  desktopAssetFolders,
  desktopAssetSyncBatches,
  type DesktopAssetFolderRow,
  type DesktopAssetSyncBatchRow,
} from '../schema/desktop.js';

export type DesktopAssetFolderInsert = Omit<typeof desktopAssetFolders.$inferInsert, 'tenantId'>;

const EMPTY_STATS: DesktopAssetSyncStats = {
  uploaded: 0,
  dedupSkipped: 0,
  filterSkipped: 0,
  quotaBlocked: 0,
  failed: 0,
  storedOnly: 0,
  complianceBlocked: 0,
};

/** 922 桌面端本机授权目录与同步批次仓储（强租户隔离：全方法必填 tenantId 并使用 createTenantScope） */
export const desktopAssetSyncRepo = {
  async listFoldersByDevice(
    tx: TenantTx,
    tenantId: TenantId,
    deviceId: DesktopDeviceId,
  ): Promise<DesktopAssetFolderRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(
        desktopAssetFolders,
        eq(desktopAssetFolders.deviceId, deviceId),
        isNull(desktopAssetFolders.deletedAt),
        ne(desktopAssetFolders.status, 'REMOVED'),
      )
      .orderBy(desc(desktopAssetFolders.isDefaultDropBox), desc(desktopAssetFolders.createdAt));
  },

  async listFoldersByTenant(tx: TenantTx, tenantId: TenantId): Promise<DesktopAssetFolderRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(
        desktopAssetFolders,
        isNull(desktopAssetFolders.deletedAt),
        ne(desktopAssetFolders.status, 'REMOVED'),
      )
      .orderBy(desc(desktopAssetFolders.isDefaultDropBox), desc(desktopAssetFolders.createdAt));
  },

  async findActiveFolderById(
    tx: TenantTx,
    tenantId: TenantId,
    folderId: DesktopAssetFolderId,
  ): Promise<DesktopAssetFolderRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(
        desktopAssetFolders,
        eq(desktopAssetFolders.id, folderId),
        isNull(desktopAssetFolders.deletedAt),
        ne(desktopAssetFolders.status, 'REMOVED'),
      )
      .limit(1);
    return row ?? null;
  },

  async countActiveFoldersByDevice(
    tx: TenantTx,
    tenantId: TenantId,
    deviceId: DesktopDeviceId,
  ): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope.tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(desktopAssetFolders)
      .where(
        scope.where(
          desktopAssetFolders,
          eq(desktopAssetFolders.deviceId, deviceId),
          isNull(desktopAssetFolders.deletedAt),
          ne(desktopAssetFolders.status, 'REMOVED'),
        ),
      );
    return row?.cnt ?? 0;
  },

  async insertFolder(
    tx: TenantTx,
    tenantId: TenantId,
    values: DesktopAssetFolderInsert,
  ): Promise<DesktopAssetFolderRow> {
    const [row] = await createTenantScope(tx, tenantId).insert(desktopAssetFolders, values).returning();
    return row!;
  },

  async clearDefaultDropBoxForDevice(
    tx: TenantTx,
    tenantId: TenantId,
    deviceId: DesktopDeviceId,
    excludeFolderId?: DesktopAssetFolderId,
    now: Date = new Date(),
  ): Promise<void> {
    const conds = [
      eq(desktopAssetFolders.deviceId, deviceId),
      eq(desktopAssetFolders.isDefaultDropBox, true),
      isNull(desktopAssetFolders.deletedAt),
    ];
    if (excludeFolderId) conds.push(ne(desktopAssetFolders.id, excludeFolderId));
    await createTenantScope(tx, tenantId).update(desktopAssetFolders, { isDefaultDropBox: false, updatedAt: now }, ...conds);
  },

  async updateFolder(
    tx: TenantTx,
    tenantId: TenantId,
    folderId: DesktopAssetFolderId,
    patch: {
      readonly displayName?: string;
      readonly locationHint?: string;
      readonly isDefaultDropBox?: boolean;
      readonly autoWatchEnabled?: boolean;
      readonly status?: DesktopAssetFolderStatus;
      readonly lastSyncAt?: Date;
      readonly lastSyncStatus?: DesktopSyncBatchStatus | null;
      readonly lastSyncSummaryJson?: DesktopAssetSyncStats | null;
    },
    now: Date = new Date(),
  ): Promise<DesktopAssetFolderRow | null> {
    const [row] = await createTenantScope(tx, tenantId)
      .update(desktopAssetFolders, { ...patch, updatedAt: now }, eq(desktopAssetFolders.id, folderId), isNull(desktopAssetFolders.deletedAt))
      .returning();
    return row ?? null;
  },

  async softDeleteFolder(
    tx: TenantTx,
    tenantId: TenantId,
    folderId: DesktopAssetFolderId,
    now: Date = new Date(),
  ): Promise<DesktopAssetFolderRow | null> {
    const [row] = await createTenantScope(tx, tenantId)
      .update(
        desktopAssetFolders,
        { status: 'REMOVED', autoWatchEnabled: false, isDefaultDropBox: false, deletedAt: now, updatedAt: now },
        eq(desktopAssetFolders.id, folderId),
        isNull(desktopAssetFolders.deletedAt),
      )
      .returning();
    return row ?? null;
  },

  /** 范围化活跃指纹去重（STORE_ONLY 匹配 BRAND_SHARED 或本店；BRAND_SHARED 仅匹配 BRAND_SHARED） */
  async findActiveFingerprints(
    tx: TenantTx,
    tenantId: TenantId,
    fingerprints: readonly string[],
    assetScope: AssetScope,
    storeId: StoreId | null,
  ): Promise<Map<string, AssetId>> {
    const unique = [...new Set(fingerprints.filter((f) => f.length > 0))];
    if (unique.length === 0) return new Map();
    const scope = createTenantScope(tx, tenantId);
    const visibilityCond =
      assetScope === 'STORE_ONLY' && storeId
        ? or(eq(mediaAssets.scope, 'BRAND_SHARED'), eq(mediaAssets.storeId, storeId))!
        : eq(mediaAssets.scope, 'BRAND_SHARED');
    const rows = await scope.tx
      .select({ fingerprint: mediaAssets.fingerprint, id: mediaAssets.id })
      .from(mediaAssets)
      .where(
        scope.where(
          mediaAssets,
          inArray(mediaAssets.fingerprint, unique),
          inArray(mediaAssets.status, ['ACTIVE', 'ARCHIVED_REF']),
          visibilityCond,
        ),
      );
    const map = new Map<string, AssetId>();
    for (const r of rows) {
      if (!map.has(r.fingerprint)) map.set(r.fingerprint, r.id as AssetId);
    }
    return map;
  },

  async ensureSyncBatch(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly batchId?: DesktopAssetSyncBatchId;
      readonly idempotencyKey: string;
      readonly deviceId: DesktopDeviceId;
      readonly folderId: DesktopAssetFolderId | null;
      readonly storeId: StoreId | null;
      readonly executionId?: DesktopExecutionId | null;
      readonly triggerSource: DesktopFolderSyncTrigger;
      readonly understandMode: DesktopSyncUnderstandMode;
    },
  ): Promise<DesktopAssetSyncBatchRow> {
    const scope = createTenantScope(tx, tenantId);
    if (input.batchId) {
      const [byId] = await scope.selectFrom(desktopAssetSyncBatches, eq(desktopAssetSyncBatches.id, input.batchId)).limit(1);
      if (byId) return byId;
    }
    const [byIdem] = await scope.selectFrom(desktopAssetSyncBatches, eq(desktopAssetSyncBatches.idempotencyKey, input.idempotencyKey)).limit(1);
    if (byIdem) return byIdem;
    const batchInsert: Omit<typeof desktopAssetSyncBatches.$inferInsert, 'tenantId'> = {
      id: input.batchId ?? IdFactory.desktopAssetSyncBatch(),
      deviceId: input.deviceId,
      folderId: input.folderId,
      storeId: input.storeId,
      executionId: input.executionId ?? null,
      triggerSource: input.triggerSource,
      understandMode: input.understandMode,
      status: 'SYNCING',
      uploadedAssetIds: [],
      statsJson: { ...EMPTY_STATS },
      skipReasonsJson: [],
      broadcastStatus: 'PENDING',
      idempotencyKey: input.idempotencyKey,
    };
    const [inserted] = await scope.insert(desktopAssetSyncBatches, batchInsert).returning();
    return inserted!;
  },

  async findBatchById(tx: TenantTx, tenantId: TenantId, batchId: DesktopAssetSyncBatchId): Promise<DesktopAssetSyncBatchRow | null> {
    const [row] = await createTenantScope(tx, tenantId).selectFrom(desktopAssetSyncBatches, eq(desktopAssetSyncBatches.id, batchId)).limit(1);
    return row ?? null;
  },

  async findBatchByExecutionId(tx: TenantTx, tenantId: TenantId, executionId: DesktopExecutionId): Promise<DesktopAssetSyncBatchRow | null> {
    const [row] = await createTenantScope(tx, tenantId)
      .selectFrom(desktopAssetSyncBatches, eq(desktopAssetSyncBatches.executionId, executionId))
      .orderBy(desc(desktopAssetSyncBatches.createdAt))
      .limit(1);
    return row ?? null;
  },

  async appendUploadedAssetToBatch(
    tx: TenantTx,
    tenantId: TenantId,
    batchId: DesktopAssetSyncBatchId,
    assetId: AssetId,
    now: Date = new Date(),
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.tx
      .update(desktopAssetSyncBatches)
      .set({
        uploadedAssetIds: sql`CASE WHEN ${assetId} = ANY(${desktopAssetSyncBatches.uploadedAssetIds}) THEN ${desktopAssetSyncBatches.uploadedAssetIds} ELSE array_append(${desktopAssetSyncBatches.uploadedAssetIds}, ${assetId}) END`,
        updatedAt: now,
      })
      .where(scope.where(desktopAssetSyncBatches, eq(desktopAssetSyncBatches.id, batchId)));
  },

  async completeSyncBatch(
    tx: TenantTx,
    tenantId: TenantId,
    batchId: DesktopAssetSyncBatchId,
    input: {
      readonly status: DesktopSyncBatchStatus;
      readonly stats: DesktopAssetSyncStats;
      readonly skipReasons: readonly DesktopAssetSyncSkipReason[];
      readonly broadcastStatus?: DesktopSyncBroadcastStatus;
    },
    now: Date = new Date(),
  ): Promise<DesktopAssetSyncBatchRow | null> {
    const [row] = await createTenantScope(tx, tenantId)
      .update(
        desktopAssetSyncBatches,
        {
          status: input.status,
          statsJson: input.stats,
          skipReasonsJson: input.skipReasons.slice(0, 20) as DesktopAssetSyncSkipReason[],
          ...(input.broadcastStatus ? { broadcastStatus: input.broadcastStatus } : {}),
          finishedAt: now,
          updatedAt: now,
        },
        eq(desktopAssetSyncBatches.id, batchId),
      )
      .returning();
    return row ?? null;
  },

  async markBatchesBroadcastStatus(
    tx: TenantTx,
    tenantId: TenantId,
    batchIds: readonly DesktopAssetSyncBatchId[],
    broadcastStatus: DesktopSyncBroadcastStatus,
    broadcastItemId?: ProactiveBroadcastItemId | null,
    now: Date = new Date(),
  ): Promise<void> {
    if (batchIds.length === 0) return;
    await createTenantScope(tx, tenantId).update(
      desktopAssetSyncBatches,
      { broadcastStatus, ...(broadcastItemId !== undefined ? { broadcastItemId } : {}), updatedAt: now },
      inArray(desktopAssetSyncBatches.id, [...batchIds]),
    );
  },

  async listRecentBatchesByDevice(tx: TenantTx, tenantId: TenantId, deviceId: DesktopDeviceId, limit = 5): Promise<DesktopAssetSyncBatchRow[]> {
    return createTenantScope(tx, tenantId)
      .selectFrom(desktopAssetSyncBatches, eq(desktopAssetSyncBatches.deviceId, deviceId))
      .orderBy(desc(desktopAssetSyncBatches.createdAt))
      .limit(Math.min(Math.max(1, limit), 20));
  },

  async listRecentBatchesByTenant(tx: TenantTx, tenantId: TenantId, limit = 10): Promise<DesktopAssetSyncBatchRow[]> {
    return createTenantScope(tx, tenantId)
      .selectFrom(desktopAssetSyncBatches)
      .orderBy(desc(desktopAssetSyncBatches.createdAt))
      .limit(Math.min(Math.max(1, limit), 50));
  },
} as const;
