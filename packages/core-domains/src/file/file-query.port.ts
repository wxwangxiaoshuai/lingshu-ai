import { AppError, type TenantContext, type FileId, type TenantId, type TraceId, type UserId } from '@lingshu/shared';
import type { StorageProviderRegistry } from '../infra/storage/storage-provider.port.js';
import type { FileStore } from './file.store.js';

type Actor=Pick<TenantContext,'tenantId'|'userId'|'storeId'>;
export type AllowedFileScene={ readonly bizDomain:string; readonly bizScene?:string };

function matchesAllowedScenes(row:import('@lingshu/db').StorageFileRow,allowedScenes?:readonly AllowedFileScene[]) {
  if(!allowedScenes)return true;
  return allowedScenes.some(s=>s.bizDomain===row.bizDomain&&(!s.bizScene||s.bizScene===row.bizScene));
}

// 只在受信任调用链传递主体，不能从客户端提供的文件编号推断访问权。
export function canReadSourceFile(row:import('@lingshu/db').StorageFileRow,actor?:Actor,allowedScenes?:readonly AllowedFileScene[]) {
  if(row.bizDomain==='assets'||row.sourceReleasedAt)return false;
  if(!matchesAllowedScenes(row,allowedScenes))return false;
  if (row.bizScene !== 'chat_attachment' && row.bizScene !== 'tool_spill' && row.bizDomain !== 'model_runtime') {
    return true;
  }
  return actor?.tenantId===row.tenantId&&actor.userId===row.uploadedBy&&(actor.storeId??null)===row.originStoreId;
}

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
    expected?: { readonly actor?:Actor; readonly bizDomain?: string; readonly bizScene?: string; readonly allowedScenes?: readonly AllowedFileScene[] },
  ): Promise<ConfirmedFileInfo>;
  /** 单次 IN 批量查询同租户下已确认文件（缺失、越权或不在白名单场景的文件不会出现在结果中） */
  getConfirmedFilesBatch?(tenantId: TenantId, fileIds: readonly FileId[],actor?:Actor,allowedScenes?:readonly AllowedFileScene[]): Promise<ConfirmedFileInfo[]>;
  getSignedReadUrl(tenantId: TenantId, fileId: FileId, ttlSeconds?: number,actor?:Actor,allowedScenes?:readonly AllowedFileScene[]): Promise<{ url: string; expiresAt: string }>;
  /** 服务端直读已确认文件的二进制内容（租户隔离 + CONFIRMED + 场景白名单强校验） */
  getObjectBuffer(
    tenantId: TenantId,
    fileId: FileId,actor?:Actor,allowedScenes?:readonly AllowedFileScene[],
  ): Promise<{ readonly buffer: Buffer; readonly mimeType: string; readonly originalFileName: string }>;
  /** 仅限平台管理端合规审核预览使用，强制写入 audit_logs */
  getSignedReadUrlPlatform(input: {
    fileId: FileId;
    actorUserId: UserId;
    traceId: TraceId;
    clientIp?: string | null;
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
      if (!row || !canReadSourceFile(row,expected?.actor,expected?.allowedScenes)) {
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

    async getConfirmedFilesBatch(tenantId, fileIds,actor,allowedScenes) {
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
      return rows.filter(row=>canReadSourceFile(row,actor,allowedScenes)).map((row) => ({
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

    async getSignedReadUrl(tenantId, fileId, ttlSeconds = DEFAULT_READ_TTL_SECONDS,actor,allowedScenes) {
      const row = await deps.fileStore.runInTenantTx(tenantId, (tx) =>
        deps.fileStore.findById(tx, tenantId, fileId),
      );
      if (!row || !canReadSourceFile(row,actor,allowedScenes)) {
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

    async getObjectBuffer(tenantId, fileId,actor,allowedScenes) {
      const row = await deps.fileStore.runInTenantTx(tenantId, (tx) =>
        deps.fileStore.findById(tx, tenantId, fileId),
      );
      if (!row || !canReadSourceFile(row,actor,allowedScenes)) {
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

    async getSignedReadUrlPlatform({ fileId, actorUserId, traceId, clientIp, ttlSeconds = DEFAULT_READ_TTL_SECONDS }) {
      const row = await deps.fileStore.runInPlatformTx(async (tx) => {
        const found = await deps.fileStore.findByIdPlatform(tx, fileId);
        if (!found) return null;
        await deps.fileStore.writeAdminPreviewAuditPlatform(tx, {
          tenantId: found.tenantId as TenantId,
          actorUserId,
          fileId: found.id as FileId,
          traceId,
          clientIp: clientIp ?? null,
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
