import {
  auditRepository,
  fileRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type ConfirmStorageFileInput,
  type CreateStorageFileInput,
  type LingShuDb,
  type PlatformTx,
  type StorageFileRow,
  type TenantTx,
} from '@lingshu/db';
import type { FileId, TenantId, TraceId, UserId } from '@lingshu/shared';

/** 文件中心唯一真实 PG16 存储封装（严禁新增 in-memory 假实现） */
export interface FileStore {
  runInTenantTx<T>(tenantId: TenantId, fn: (tx: TenantTx) => Promise<T>): Promise<T>;
  runInPlatformTx<T>(fn: (tx: PlatformTx) => Promise<T>): Promise<T>;
  findById(tx: TenantTx, tenantId: TenantId, fileId: FileId): Promise<StorageFileRow | null>;
  findConfirmedByIds?(tx: TenantTx, tenantId: TenantId, fileIds: readonly FileId[]): Promise<StorageFileRow[]>;
  findByIdPlatform(tx: PlatformTx, fileId: FileId): Promise<StorageFileRow | null>;
  findByIdempotencyKey(tx: TenantTx, tenantId: TenantId, idempotencyKey: string): Promise<StorageFileRow | null>;
  countActivePendingByTenant(tx: TenantTx, tenantId: TenantId, now: Date): Promise<number>;
  createPending(tx: TenantTx, input: CreateStorageFileInput): Promise<StorageFileRow>;
  markConfirmed(
    tx: TenantTx,
    tenantId: TenantId,
    fileId: FileId,
    input: ConfirmStorageFileInput,
  ): Promise<StorageFileRow | null>;
  markDeleted(tx: TenantTx, tenantId: TenantId, fileId: FileId, now: Date): Promise<StorageFileRow | null>;
  listExpiredPendingPlatform(tx: PlatformTx, now: Date, limit: number): Promise<StorageFileRow[]>;
  listUnpurgedDeletedPlatform(tx: PlatformTx, limit: number): Promise<StorageFileRow[]>;
  markExpiredPlatform(tx: PlatformTx, fileId: FileId, now: Date): Promise<boolean>;
  markPurgedPlatform(tx: PlatformTx, fileId: FileId, now: Date): Promise<void>;
  writeAdminPreviewAuditPlatform(
    tx: PlatformTx,
    input: {
      tenantId: TenantId;
      actorUserId: UserId;
      fileId: FileId;
      traceId: TraceId;
      clientIp?: string | null;
      bizDomain: string;
      bizScene: string;
    },
  ): Promise<void>;
}

export function createPgFileStore(db: LingShuDb): FileStore {
  return {
    runInTenantTx: (tenantId, fn) => withTenantTransaction(db, tenantId, fn),
    runInPlatformTx: (fn) => withPlatformAdminTransaction(db, fn),
    findById: (tx, tenantId, fileId) => fileRepository.findById(tx, tenantId, fileId),
    findConfirmedByIds: (tx, tenantId, fileIds) => fileRepository.findConfirmedByIds(tx, tenantId, fileIds),
    findByIdPlatform: (tx, fileId) => fileRepository.findByIdPlatform(tx, fileId),
    findByIdempotencyKey: (tx, tenantId, idempotencyKey) =>
      fileRepository.findByIdempotencyKey(tx, tenantId, idempotencyKey),
    countActivePendingByTenant: (tx, tenantId, now) => fileRepository.countActivePendingByTenant(tx, tenantId, now),
    createPending: (tx, input) => fileRepository.createPending(tx, input),
    markConfirmed: (tx, tenantId, fileId, input) => fileRepository.markConfirmed(tx, tenantId, fileId, input),
    markDeleted: (tx, tenantId, fileId, now) => fileRepository.markDeleted(tx, tenantId, fileId, now),
    listExpiredPendingPlatform: (tx, now, limit) => fileRepository.listExpiredPendingPlatform(tx, now, limit),
    listUnpurgedDeletedPlatform: (tx, limit) => fileRepository.listUnpurgedDeletedPlatform(tx, limit),
    markExpiredPlatform: (tx, fileId, now) => fileRepository.markExpiredPlatform(tx, fileId, now),
    markPurgedPlatform: (tx, fileId, now) => fileRepository.markPurgedPlatform(tx, fileId, now),
    async writeAdminPreviewAuditPlatform(tx, input) {
      await auditRepository.append(tx, {
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        action: 'file.admin_preview',
        targetType: 'storage_file',
        targetId: input.fileId,
        traceId: input.traceId,
        clientIp: input.clientIp ?? null,
        afterSnapshot: { bizDomain: input.bizDomain, bizScene: input.bizScene },
      });
    },
  };
}
