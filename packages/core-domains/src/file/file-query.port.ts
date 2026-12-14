import { AppError, type FileId, type TenantId, type TraceId, type UserId } from '@lingshu/shared';
import type { StorageProviderRegistry } from '../infra/storage/storage-provider.port.js';
import type { FileStore } from './file.store.js';

const DEFAULT_READ_TTL_SECONDS = 300;

export interface ConfirmedFileInfo {
  readonly fileId: FileId;
  readonly tenantId: TenantId;
  readonly bizDomain: string;
  readonly bizScene: string;
  readonly originalFileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly confirmedAt: string;
}

/** 管理端受控预览签发的只读下载信息（向后兼容 KYB 与合规白名单预览） */
export interface PlatformSignedReadUrl {
  readonly url: string;
  readonly expiresAt: string;
  readonly mimeType: string;
  readonly originalFileName: string;
}

/** 跨模块统一只读与访问 Port：严禁上层业务域直查 storage_files 表或导入 StorageProviderPort */
export interface FileQueryPort {
  getConfirmedFile(
    tenantId: TenantId,
    fileId: FileId,
    expected?: { readonly bizDomain?: string; readonly bizScene?: string },
  ): Promise<ConfirmedFileInfo>;
  /** 单次 IN 批量查询同租户下已确认文件（缺失或跨租户文件不会出现在结果中） */
  getConfirmedFilesBatch?(tenantId: TenantId, fileIds: readonly FileId[]): Promise<ConfirmedFileInfo[]>;
  getSignedReadUrl(tenantId: TenantId, fileId: FileId, ttlSeconds?: number): Promise<{ url: string; expiresAt: string }>;
  /** 服务端直读已确认文件的二进制内容（租户隔离 + CONFIRMED 强校验） */
  getObjectBuffer(
    tenantId: TenantId,
    fileId: FileId,
  ): Promise<{ readonly buffer: Buffer; readonly mimeType: string; readonly originalFileName: string }>;
  /** 仅限平台管理端合规审核预览使用，强制写入 audit_logs */
  getSignedReadUrlPlatform(input: {
    fileId: FileId;
    actorUserId: UserId;
    traceId: TraceId;
    ttlSeconds?: number;
  }): Promise<PlatformSignedReadUrl>;
  markFileDeleted(tenantId: TenantId, fileId: FileId): Promise<void>;
}

export function createFileQueryPort(deps: {
  fileStore: FileStore;
  storageRegistry: StorageProviderRegistry;
  now?: () => Date;
}): FileQueryPort {
  const nowFn = deps.now ?? (() => new Date());

  return {
    async getConfirmedFile(tenantId, fileId, expected) {
      const row = await deps.fileStore.runInTenantTx(tenantId, (tx) =>
        deps.fileStore.findById(tx, tenantId, fileId),
      );
      if (!row) {
        throw AppError.of({ code: 'FILE_NOT_FOUND', httpStatus: 404, message: '引用的文件不存在' });
      }
      if (row.status !== 'CONFIRMED') {
        throw AppError.of({ code: 'FILE_NOT_CONFIRMED', httpStatus: 409, message: '引用的文件尚未确认上传' });
      }
      if (expected?.bizDomain && row.bizDomain !== expected.bizDomain) {
        throw AppError.of({ code: 'FILE_POLICY_VIOLATION', httpStatus: 422, message: '文件业务域不匹配' });
      }
      if (expected?.bizScene && row.bizScene !== expected.bizScene) {
        throw AppError.of({ code: 'FILE_POLICY_VIOLATION', httpStatus: 422, message: '文件业务场景不匹配' });
      }
      return {
        fileId: row.id as FileId,
        tenantId: row.tenantId as TenantId,
        bizDomain: row.bizDomain,
        bizScene: row.bizScene,
        originalFileName: row.originalFileName,
        mimeType: row.actualMimeType ?? row.declaredMimeType,
        sizeBytes: row.actualSizeBytes ?? row.declaredSizeBytes,
        confirmedAt: (row.confirmedAt ?? row.updatedAt).toISOString(),
      };
    },

    async getConfirmedFilesBatch(tenantId, fileIds) {
      if (fileIds.length === 0) return [];
      const uniqueIds = [...new Set(fileIds)];
      const rows = deps.fileStore.findConfirmedByIds
        ? await deps.fileStore.runInTenantTx(tenantId, (tx) =>
            deps.fileStore.findConfirmedByIds!(tx, tenantId, uniqueIds),
          )
        : (
            await deps.fileStore.runInTenantTx(tenantId, (tx) =>
              Promise.all(uniqueIds.map((fid) => deps.fileStore.findById(tx, tenantId, fid))),
            )
          ).filter((r): r is NonNullable<typeof r> => Boolean(r && r.status === 'CONFIRMED'));
      return rows.map((row) => ({
        fileId: row.id as FileId,
        tenantId: row.tenantId as TenantId,
        bizDomain: row.bizDomain,
        bizScene: row.bizScene,
        originalFileName: row.originalFileName,
        mimeType: row.actualMimeType ?? row.declaredMimeType,
        sizeBytes: row.actualSizeBytes ?? row.declaredSizeBytes,
        confirmedAt: (row.confirmedAt ?? row.updatedAt).toISOString(),
      }));
    },

    async getSignedReadUrl(tenantId, fileId, ttlSeconds = DEFAULT_READ_TTL_SECONDS) {
      const row = await deps.fileStore.runInTenantTx(tenantId, (tx) =>
        deps.fileStore.findById(tx, tenantId, fileId),
      );
      if (!row) {
        throw AppError.of({ code: 'FILE_NOT_FOUND', httpStatus: 404, message: '文件不存在' });
      }
      if (row.status !== 'CONFIRMED') {
        throw AppError.of({ code: 'FILE_NOT_CONFIRMED', httpStatus: 409, message: '文件尚未确认完成' });
      }
      const provider = deps.storageRegistry.get(row.providerCode);
      const signed = await provider.presignDownload({ objectKey: row.objectKey, expiresInSeconds: ttlSeconds });
      return {
        url: signed.downloadUrl,
        expiresAt: signed.expiresAt.toISOString(),
        mimeType: row.actualMimeType ?? row.declaredMimeType,
        originalFileName: row.originalFileName,
      };
    },

    async getObjectBuffer(tenantId, fileId) {
      const row = await deps.fileStore.runInTenantTx(tenantId, (tx) =>
        deps.fileStore.findById(tx, tenantId, fileId),
      );
      if (!row) {
        throw AppError.of({ code: 'FILE_NOT_FOUND', httpStatus: 404, message: '文件不存在' });
      }
      if (row.status !== 'CONFIRMED') {
        throw AppError.of({ code: 'FILE_NOT_CONFIRMED', httpStatus: 409, message: '文件尚未确认完成' });
      }
      const provider = deps.storageRegistry.get(row.providerCode);
      const buffer = await provider.getObjectBuffer(row.objectKey);
      return {
        buffer,
        mimeType: row.actualMimeType ?? row.declaredMimeType,
        originalFileName: row.originalFileName,
      };
    },

    async getSignedReadUrlPlatform({ fileId, actorUserId, traceId, ttlSeconds = DEFAULT_READ_TTL_SECONDS }) {
      const row = await deps.fileStore.runInPlatformTx(async (tx) => {
        const found = await deps.fileStore.findByIdPlatform(tx, fileId);
        if (!found) return null;
        await deps.fileStore.writeAdminPreviewAuditPlatform(tx, {
          tenantId: found.tenantId as TenantId,
          actorUserId,
          fileId: found.id as FileId,
          traceId,
          bizDomain: found.bizDomain,
          bizScene: found.bizScene,
        });
        return found;
      });
      if (!row) {
        throw AppError.of({ code: 'FILE_NOT_FOUND', httpStatus: 404, message: '文件不存在' });
      }
      if (row.status !== 'CONFIRMED') {
        throw AppError.of({ code: 'FILE_NOT_CONFIRMED', httpStatus: 409, message: '文件尚未确认完成' });
      }
      const provider = deps.storageRegistry.get(row.providerCode);
      const signed = await provider.presignDownload({ objectKey: row.objectKey, expiresInSeconds: ttlSeconds });
      return {
        url: signed.downloadUrl,
        expiresAt: signed.expiresAt.toISOString(),
        mimeType: row.actualMimeType ?? row.declaredMimeType,
        originalFileName: row.originalFileName,
      };
    },

    async markFileDeleted(tenantId, fileId) {
      await deps.fileStore.runInTenantTx(tenantId, (tx) =>
        deps.fileStore.markDeleted(tx, tenantId, fileId, nowFn()),
      );
    },
  };
}
