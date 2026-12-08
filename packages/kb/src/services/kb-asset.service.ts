import {
  AppError,
  PLATFORM_TENANT_ID,
  type FileId,
  type KbChunkAssetId,
  type TenantContext,
} from '@lingshu/shared';
import { kbDocumentRepository, kbRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import type { FileService } from '@lingshu/core-domains/file';

export interface KbAssetServiceDeps {
  readonly db: LingShuDb;
  readonly fileService: FileService;
}

export type KbAssetService = ReturnType<typeof createKbAssetService>;

/**
 * 知识库图片资产受控签名读取服务（CHG-02）：
 * - 租户私有资产：直接校验归属后签发短期下载链接
 * - 平台官方库资产：先在租户事务查 kb_tenant_mounts 校验挂载，再在 PLATFORM_TENANT_ID 事务内校验 PUBLISHED 平台库后签发，零放宽 FORCE RLS
 */
export function createKbAssetService(deps: KbAssetServiceDeps) {
  return {
    async getControlledAssetDownloadUrl(
      ctx: TenantContext,
      assetId: KbChunkAssetId,
      ttlSeconds = 300,
    ): Promise<{ readonly assetId: KbChunkAssetId; readonly downloadUrl: string; readonly expiresAt: string }> {
      // 1) 先查当前租户私有资产
      const ownAsset = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        kbDocumentRepository.findAssetById(tx, ctx.tenantId, assetId),
      );
      if (ownAsset) {
        const signed = await deps.fileService.getDownloadUrl(ctx, ownAsset.storageFileId as FileId, ttlSeconds);
        return { assetId, downloadUrl: signed.downloadUrl, expiresAt: signed.expiresAt };
      }

      // 2) 非本租户资产：查当前租户已挂载的平台库列表
      const mountedKbIds = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        kbRepository.listActiveMountedPlatformKbIds(tx, ctx.tenantId),
      );
      if (mountedKbIds.length === 0) {
        throw AppError.of({
          code: 'KB_PLATFORM_MOUNT_REQUIRED',
          httpStatus: 403,
          message: '未找到该图片资产或尚未挂载对应平台官方知识库',
        });
      }

      // 3) 在 PLATFORM_TENANT_ID 事务内校验目标资产属于已挂载且 PUBLISHED 的平台库
      const platformAsset = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, async (tx) => {
        const publishedKbs = await kbRepository.listByTenant(tx, PLATFORM_TENANT_ID, {
          scope: 'PLATFORM_SHARED',
          status: 'PUBLISHED',
          kbIds: mountedKbIds,
        });
        const publishedIds = publishedKbs.map((k) => k.id as (typeof mountedKbIds)[number]);
        if (publishedIds.length === 0) return null;
        return kbDocumentRepository.findPublishedPlatformAssetById(tx, PLATFORM_TENANT_ID, assetId, publishedIds);
      });

      if (!platformAsset) {
        throw AppError.of({
          code: 'KB_PLATFORM_MOUNT_REQUIRED',
          httpStatus: 403,
          message: '未找到该图片资产或未挂载对应已发布平台知识库',
        });
      }

      // 4) 以 PLATFORM_TENANT_ID 上下文签发短期链接，绝不放宽 storage_files FORCE RLS
      const platformCtx: TenantContext = { ...ctx, tenantId: PLATFORM_TENANT_ID };
      const signed = await deps.fileService.getDownloadUrl(
        platformCtx,
        platformAsset.storageFileId as FileId,
        ttlSeconds,
      );
      return { assetId, downloadUrl: signed.downloadUrl, expiresAt: signed.expiresAt };
    },
  };
}
