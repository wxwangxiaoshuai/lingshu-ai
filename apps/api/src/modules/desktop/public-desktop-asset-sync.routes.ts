import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  AppError,
  AssetScopeSchema,
  DesktopAssetFolderIdSchema,
  DesktopAssetFolderStatusSchema,
  DesktopAssetSyncBatchIdSchema,
  DesktopAssetSyncSkipReasonSchema,
  DesktopAssetSyncStatsSchema,
  DesktopFolderSyncTriggerSchema,
  DesktopSyncBatchStatusSchema,
  DesktopSyncUnderstandModeSchema,
  FileIdSchema,
  IdFactory,
  StoreIdSchema,
} from '@lingshu/shared';
import type { DesktopService } from './desktop.service.js';
import type { DesktopAssetSyncService } from './desktop-asset-sync.service.js';

const CreateFolderBodySchema = z
  .object({
    displayName: z.string().trim().min(1).max(80),
    locationHint: z.string().trim().min(1).max(160),
    scope: AssetScopeSchema.default('STORE_ONLY'),
    storeId: StoreIdSchema.nullable().optional(),
    isDefaultDropBox: z.boolean().optional(),
    autoWatchEnabled: z.boolean().optional(),
  })
  .strict();

const UpdateFolderBodySchema = z
  .object({
    displayName: z.string().trim().min(1).max(80).optional(),
    locationHint: z.string().trim().min(1).max(160).optional(),
    isDefaultDropBox: z.boolean().optional(),
    autoWatchEnabled: z.boolean().optional(),
    status: DesktopAssetFolderStatusSchema.optional(),
  })
  .strict();

const PreviewDedupBodySchema = z
  .object({
    fingerprints: z.array(z.string().trim().min(16).max(128)).max(2000),
    scope: AssetScopeSchema.optional(),
    storeId: StoreIdSchema.nullable().optional(),
  })
  .strict();

const PrecheckBodySchema = z
  .object({
    batchId: DesktopAssetSyncBatchIdSchema.optional(),
    idempotencyKey: z.string().trim().min(4).max(128),
    folderId: DesktopAssetFolderIdSchema,
    triggerSource: DesktopFolderSyncTriggerSchema,
    understandMode: DesktopSyncUnderstandModeSchema.default('LATEST_20'),
    maxTickets: z.number().int().min(1).max(10).optional(),
    items: z
      .array(
        z
          .object({
            clientItemId: z.string().trim().min(1).max(128),
            sha256: z.string().trim().min(16).max(128),
            fileName: z.string().trim().min(1).max(255),
            mimeType: z.string().trim().min(1).max(128),
            sizeBytes: z.number().int().positive().safe(),
            subFolderTag: z.string().trim().min(1).max(30).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();

const ConfirmBodySchema = z
  .object({
    batchId: DesktopAssetSyncBatchIdSchema,
    presignIdempotencyKey: z.string().trim().min(4).max(128),
    fileId: FileIdSchema,
    subFolderTag: z.string().trim().min(1).max(30).optional(),
    shouldUnderstand: z.boolean().default(false),
  })
  .strict();

const CompleteBatchBodySchema = z
  .object({
    status: DesktopSyncBatchStatusSchema,
    stats: DesktopAssetSyncStatsSchema,
    skipReasons: z.array(DesktopAssetSyncSkipReasonSchema).max(20).default([]),
  })
  .strict();

/** 922 设备侧本机授权目录与同步协议路由（Device 签名鉴权） */
export async function registerPublicDesktopAssetSyncRoutes(
  app: FastifyInstance,
  deps: {
    readonly desktopService: DesktopService;
    readonly desktopAssetSyncService: DesktopAssetSyncService;
  },
): Promise<void> {
  app.post('/api/v1/public/desktop/asset-folders', async (req) => {
    const device = await deps.desktopService.authenticateDeviceHeader(req.headers.authorization);
    const body = CreateFolderBodySchema.safeParse(req.body ?? {});
    if (!body.success) throw AppError.validation({}, '授权目录参数无效');
    return ApiResult.ok(await deps.desktopAssetSyncService.createFolderForDevice(device, body.data), IdFactory.trace());
  });

  app.patch('/api/v1/public/desktop/asset-folders/:folderId', async (req) => {
    const device = await deps.desktopService.authenticateDeviceHeader(req.headers.authorization);
    const folderId = DesktopAssetFolderIdSchema.parse((req.params as { folderId: string }).folderId);
    const body = UpdateFolderBodySchema.safeParse(req.body ?? {});
    if (!body.success) throw AppError.validation({}, '授权目录更新参数无效');
    return ApiResult.ok(
      await deps.desktopAssetSyncService.updateFolderForDevice(device, folderId, body.data),
      IdFactory.trace(),
    );
  });

  app.delete('/api/v1/public/desktop/asset-folders/:folderId', async (req) => {
    const device = await deps.desktopService.authenticateDeviceHeader(req.headers.authorization);
    const folderId = DesktopAssetFolderIdSchema.parse((req.params as { folderId: string }).folderId);
    return ApiResult.ok(
      await deps.desktopAssetSyncService.deleteFolderForDevice(device, folderId),
      IdFactory.trace(),
    );
  });

  app.post('/api/v1/public/desktop/asset-sync/preview-dedup', async (req) => {
    const device = await deps.desktopService.authenticateDeviceHeader(req.headers.authorization);
    const body = PreviewDedupBodySchema.safeParse(req.body ?? {});
    if (!body.success) throw AppError.validation({}, '指纹预览参数无效');
    return ApiResult.ok(
      await deps.desktopAssetSyncService.previewDedupForDevice(device, body.data),
      IdFactory.trace(),
    );
  });

  app.post('/api/v1/public/desktop/asset-sync/precheck', async (req) => {
    const device = await deps.desktopService.authenticateDeviceHeader(req.headers.authorization);
    const body = PrecheckBodySchema.safeParse(req.body ?? {});
    if (!body.success) throw AppError.validation({}, '同步预检参数无效');
    return ApiResult.ok(
      await deps.desktopAssetSyncService.precheckBatchForDevice(device, body.data),
      IdFactory.trace(),
    );
  });

  app.post('/api/v1/public/desktop/asset-sync/confirm', async (req) => {
    const device = await deps.desktopService.authenticateDeviceHeader(req.headers.authorization);
    const body = ConfirmBodySchema.safeParse(req.body ?? {});
    if (!body.success) throw AppError.validation({}, '素材确认入库参数无效');
    return ApiResult.ok(
      await deps.desktopAssetSyncService.confirmBatchItemForDevice(device, body.data),
      IdFactory.trace(),
    );
  });

  app.post('/api/v1/public/desktop/asset-sync/batches/:batchId/complete', async (req) => {
    const device = await deps.desktopService.authenticateDeviceHeader(req.headers.authorization);
    const batchId = DesktopAssetSyncBatchIdSchema.parse((req.params as { batchId: string }).batchId);
    const body = CompleteBatchBodySchema.safeParse(req.body ?? {});
    if (!body.success) throw AppError.validation({}, '批次完成参数无效');
    return ApiResult.ok(
      await deps.desktopAssetSyncService.completeSyncBatchForDevice(device, batchId, body.data),
      IdFactory.trace(),
    );
  });
}
