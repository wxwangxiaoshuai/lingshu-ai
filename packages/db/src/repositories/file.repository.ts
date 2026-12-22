import {filePins} from '../schema/assets.js';
import {tenantWhere} from '../tenant-scope.js';
import { notExists, and, count, eq, gt, inArray, isNull, lt } from 'drizzle-orm';
import type {
  FileId,
  StorageAccessLevel,
  StorageProviderCode,
  TenantId,
  UserId,
} from '@lingshu/shared';
import type { AnyDbTx, PlatformTx, TenantTx } from '../client.js';
import { storageFiles } from '../schema/storage.js';

export type StorageFileRow = typeof storageFiles.$inferSelect;

export interface CreateStorageFileInput {
  readonly id: FileId;
  readonly tenantId: TenantId;
  readonly bizDomain: string;
  readonly bizScene: string;
  readonly providerCode: StorageProviderCode;
  readonly bucketName: string;
  readonly objectKey: string;
  readonly originalFileName: string;
  readonly declaredMimeType: string;
  readonly declaredSizeBytes: number;
  readonly accessLevel: StorageAccessLevel;
  readonly idempotencyKey: string;
  readonly uploadedBy: UserId;
  readonly originStoreId?: string | null;
  readonly expiresAt: Date;
}

export interface ConfirmStorageFileInput {
  readonly actualMimeType: string;
  readonly actualSizeBytes: number;
  readonly etag: string | null;
  readonly confirmedAt: Date;
}

export const fileRepository = {
  async findById(tx: TenantTx, tenantId: TenantId, fileId: FileId): Promise<StorageFileRow | null> {
    const rows = await tx
      .select()
      .from(storageFiles)
      .where(and(eq(storageFiles.tenantId, tenantId), eq(storageFiles.id, fileId)))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 单次 IN 批量查询同租户下已确认文件，消除消息门禁与历史快照的 N+1 查库 */
  async findConfirmedByIds(
    tx: AnyDbTx,
    tenantId: TenantId,
    fileIds: readonly FileId[],
  ): Promise<StorageFileRow[]> {
    if (fileIds.length === 0) return [];
    const uniqueIds = [...new Set(fileIds)];
    return tx
      .select()
      .from(storageFiles)
      .where(
        and(
          eq(storageFiles.tenantId, tenantId),
          eq(storageFiles.status, 'CONFIRMED'),
          inArray(storageFiles.id, uniqueIds),
        ),
      );
  },

  /** 平台管理端合规审核按 fileId 查询（仅限 withPlatformAdminTransaction 调用） */
  async findByIdPlatform(tx: PlatformTx, fileId: FileId): Promise<StorageFileRow | null> {
    const rows = await tx
      .select()
      .from(storageFiles)
      .where(eq(storageFiles.id, fileId))
      .limit(1);
    return rows[0] ?? null;
  },

  async findByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<StorageFileRow | null> {
    const rows = await tx
      .select()
      .from(storageFiles)
      .where(and(eq(storageFiles.tenantId, tenantId), eq(storageFiles.idempotencyKey, idempotencyKey)))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 统计同租户当前未过期活跃 PENDING 文件数（防恶意高频预签名刷库） */
  async countActivePendingByTenant(tx: TenantTx, tenantId: TenantId, now: Date): Promise<number> {
    const rows = await tx
      .select({ total: count() })
      .from(storageFiles)
      .where(
        and(
          eq(storageFiles.tenantId, tenantId),
          eq(storageFiles.status, 'PENDING'),
          gt(storageFiles.expiresAt, now),
        ),
      );
    return Number(rows[0]?.total ?? 0);
  },

  async createPending(tx: TenantTx, input: CreateStorageFileInput): Promise<StorageFileRow> {
    const rows = await tx
      .insert(storageFiles)
      .values({
        id: input.id,
        tenantId: input.tenantId,
        bizDomain: input.bizDomain,
        bizScene: input.bizScene,
        providerCode: input.providerCode,
        bucketName: input.bucketName,
        objectKey: input.objectKey,
        originalFileName: input.originalFileName,
        declaredMimeType: input.declaredMimeType,
        declaredSizeBytes: input.declaredSizeBytes,
        accessLevel: input.accessLevel,
        status: 'PENDING',
        idempotencyKey: input.idempotencyKey,
        uploadedBy: input.uploadedBy,
        originStoreId:input.originStoreId,
        expiresAt: input.expiresAt,
      })
      .returning();
    return rows[0]!;
  },

  async markConfirmed(
    tx: TenantTx,
    tenantId: TenantId,
    fileId: FileId,
    input: ConfirmStorageFileInput,
  ): Promise<StorageFileRow | null> {
    const rows = await tx
      .update(storageFiles)
      .set({
        status: 'CONFIRMED',
        actualMimeType: input.actualMimeType,
        actualSizeBytes: input.actualSizeBytes,
        etag: input.etag,
        confirmedAt: input.confirmedAt,
        updatedAt: input.confirmedAt,
      })
      .where(and(eq(storageFiles.tenantId, tenantId), eq(storageFiles.id, fileId), eq(storageFiles.status, 'PENDING')))
      .returning();
    return rows[0] ?? null;
  },

  async markDeleted(tx: TenantTx, tenantId: TenantId, fileId: FileId, now: Date): Promise<StorageFileRow | null> {
    // 先锁文件再读引用，避免并发入库刚提交的保留标记落在更新快照之外。
    await tx.select({id:storageFiles.id}).from(storageFiles)
      .where(tenantWhere(storageFiles,tenantId,eq(storageFiles.id,fileId))).for('update');
    // 即使素材仍在使用，也必须保留来源释放意图，禁止来源再次取流。
    await tx.update(storageFiles).set({sourceReleasedAt:now}).where(tenantWhere(storageFiles,tenantId,
      eq(storageFiles.id,fileId),isNull(storageFiles.sourceReleasedAt)));
    const pins=tx.select({id:filePins.id}).from(filePins).where(tenantWhere(filePins,tenantId,eq(filePins.fileId,fileId)));
    const rows = await tx
      .update(storageFiles)
      .set({
        status: 'DELETED',
        deletedAt: now,
        updatedAt: now,
      })
      .where(and(eq(storageFiles.tenantId, tenantId), eq(storageFiles.id, fileId),notExists(pins)))
      .returning();
    return rows[0] ?? null;
  },

  /** 后台孤儿扫描：查询超时未确认的 PENDING 文件（仅限 withPlatformAdminTransaction 调用） */
  async listExpiredPendingPlatform(tx: PlatformTx, now: Date, limit: number): Promise<StorageFileRow[]> {
    return tx
      .select()
      .from(storageFiles)
      .where(and(eq(storageFiles.status, 'PENDING'), lt(storageFiles.expiresAt, now)))
      .limit(limit);
  },

  /** 后台已删文件扫描：查询已逻辑删除但尚未物理清理云端的记录（仅限 withPlatformAdminTransaction 调用） */
  async listUnpurgedDeletedPlatform(tx: PlatformTx, limit: number): Promise<StorageFileRow[]> {
    return tx
      .select()
      .from(storageFiles)
      .where(and(inArray(storageFiles.status, ['DELETED', 'EXPIRED']), isNull(storageFiles.purgedAt)))
      .limit(limit);
  },

  async markExpiredPlatform(tx: PlatformTx, fileId: FileId, now: Date): Promise<boolean> {
    const claimed = await tx
      .update(storageFiles)
      .set({ status: 'EXPIRED', updatedAt: now })
      .where(and(eq(storageFiles.id, fileId), eq(storageFiles.status, 'PENDING'), lt(storageFiles.expiresAt, now)))
      .returning({ id: storageFiles.id });
    return claimed.length === 1;
  },

  async markPurgedPlatform(tx: PlatformTx, fileId: FileId, now: Date): Promise<void> {
    await tx
      .update(storageFiles)
      .set({ purgedAt: now, updatedAt: now })
      .where(and(eq(storageFiles.id, fileId), inArray(storageFiles.status, ['DELETED', 'EXPIRED']), isNull(storageFiles.purgedAt)));
  },
};
