import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  AppError,
  DesktopAssetFolderIdSchema,
  DesktopDeviceIdSchema,
  DesktopSyncUnderstandModeSchema,
  type DesktopDeviceId,
  type DesktopSlotId,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { DesktopService } from './desktop.service.js';
import type { DesktopAssetSyncService } from './desktop-asset-sync.service.js';

const PairCodeBodySchema = z.object({
  storeId: z.string().startsWith('st_').optional(),
});

const ConfirmPairBodySchema = z.object({
  claimFingerprint: z.string().min(4).max(64),
  deviceName: z.string().trim().min(1).max(80).optional(),
  storeId: z.string().startsWith('st_').optional(),
});

const UpdateDeviceBodySchema = z.object({
  deviceName: z.string().trim().min(1).max(80).optional(),
  storeId: z.string().startsWith('st_').nullable().optional(),
});

const UpdateSlotBodySchema = z.object({
  storeId: z.string().startsWith('st_').nullable().optional(),
  purpose: z.enum(['GENERAL', 'CONTENT_PUBLISH', 'GEO_PROBE']).optional(),
});

const TriggerRemoteFolderSyncBodySchema = z
  .object({
    deviceId: DesktopDeviceIdSchema.optional(),
    folderId: DesktopAssetFolderIdSchema.optional(),
    understandMode: DesktopSyncUnderstandModeSchema.optional(),
  })
  .strict();

export interface MerchantDesktopRoutesDeps {
  readonly guards: AuthGuards;
  readonly desktopService: DesktopService;
  readonly desktopAssetSyncService?: DesktopAssetSyncService;
  readonly cancelExecution: (ctx: TenantContext, executionId: string, reason?: string) => Promise<unknown>;
}

/**
 * 商家端桌面执行器与槽位资产管理路由（挂在 /api/v1/merchant 前缀下，路径为 /desktop/*）
 */
export async function registerMerchantDesktopRoutes(
  app: FastifyInstance,
  deps: MerchantDesktopRoutesDeps,
): Promise<void> {
  const readAuth = deps.guards.requireMerchantAuth();
  const bindAuth = deps.guards.requireMerchantAuth({ permission: 'desktop.bind' });
  const operateAuth = deps.guards.requireMerchantAuth({ permission: 'desktop.operate' });

  app.get('/desktop/overview', { preHandler: readAuth }, async (req) => {
    const ctx = req.tenantContext!;
    return ApiResult.ok(await deps.desktopService.getOverview(ctx), ctx.traceId);
  });

  app.get('/desktop/slots', { preHandler: readAuth }, async (req) => {
    const ctx = req.tenantContext!;
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const data = await deps.desktopService.listSlots(ctx, {
      platform: q.platform,
      purpose: q.purpose,
      health: q.health,
      storeId: q.storeId as StoreId | undefined,
    });
    return ApiResult.ok(data, ctx.traceId);
  });

  app.post('/desktop/pair-codes', { preHandler: bindAuth }, async (req) => {
    const ctx = req.tenantContext!;
    const body = PairCodeBodySchema.safeParse(req.body ?? {});
    if (!body.success) throw AppError.validation({}, '配对参数无效');
    const data = await deps.desktopService.createPairCode(ctx, {
      storeId: body.data.storeId as StoreId | undefined,
    });
    return ApiResult.ok(data, ctx.traceId);
  });

  app.get('/desktop/pair-codes/:code/status', { preHandler: bindAuth }, async (req) => {
    const ctx = req.tenantContext!;
    const { code } = req.params as { code: string };
    return ApiResult.ok(await deps.desktopService.getPairCodeStatus(ctx, code), ctx.traceId);
  });

  app.post('/desktop/pair-codes/:code/confirm', { preHandler: bindAuth }, async (req) => {
    const ctx = req.tenantContext!;
    const { code } = req.params as { code: string };
    const body = ConfirmPairBodySchema.safeParse(req.body ?? {});
    if (!body.success) throw AppError.validation({}, '确认配对参数无效');
    const data = await deps.desktopService.confirmPairCode(ctx, code, {
      claimFingerprint: body.data.claimFingerprint,
      deviceName: body.data.deviceName,
      storeId: body.data.storeId as StoreId | undefined,
    });
    return ApiResult.ok(data, ctx.traceId);
  });

  app.patch('/desktop/devices/:deviceId', { preHandler: bindAuth }, async (req) => {
    const ctx = req.tenantContext!;
    const { deviceId } = req.params as { deviceId: string };
    const body = UpdateDeviceBodySchema.safeParse(req.body ?? {});
    if (!body.success) throw AppError.validation({}, '设备更新参数无效');
    const updated = await deps.desktopService.updateDeviceMeta(ctx, deviceId as DesktopDeviceId, {
      deviceName: body.data.deviceName,
      storeId: body.data.storeId as StoreId | null | undefined,
    });
    return ApiResult.ok(updated, ctx.traceId);
  });

  app.post('/desktop/devices/:deviceId/unbind', { preHandler: bindAuth }, async (req) => {
    const ctx = req.tenantContext!;
    const { deviceId } = req.params as { deviceId: string };
    return ApiResult.ok(await deps.desktopService.unbindDevice(ctx, deviceId as DesktopDeviceId), ctx.traceId);
  });

  app.patch('/desktop/slots/:slotId', { preHandler: bindAuth }, async (req) => {
    const ctx = req.tenantContext!;
    const { slotId } = req.params as { slotId: string };
    const body = UpdateSlotBodySchema.safeParse(req.body ?? {});
    if (!body.success) throw AppError.validation({}, '槽位更新参数无效');
    const row = await deps.desktopService.updateSlotFromMerchant(ctx, slotId as DesktopSlotId, {
      storeId: body.data.storeId as StoreId | null | undefined,
      purpose: body.data.purpose,
    });
    return ApiResult.ok(row, ctx.traceId);
  });

  app.delete('/desktop/slots/:slotId', { preHandler: bindAuth }, async (req) => {
    const ctx = req.tenantContext!;
    const { slotId } = req.params as { slotId: string };
    return ApiResult.ok(
      await deps.desktopService.deleteSlotFromMerchant(ctx, slotId as DesktopSlotId),
      ctx.traceId,
    );
  });

  app.post('/desktop/executions/:executionId/cancel', { preHandler: operateAuth }, async (req) => {
    const ctx = req.tenantContext!;
    const { executionId } = req.params as { executionId: string };
    const body = (req.body ?? {}) as { reason?: string };
    return ApiResult.ok(await deps.cancelExecution(ctx, executionId, body.reason), ctx.traceId);
  });

  if (deps.desktopAssetSyncService) {
    const assetSync = deps.desktopAssetSyncService;
    app.get('/desktop/asset-folders', { preHandler: readAuth }, async (req) => {
      const ctx = req.tenantContext!;
      return ApiResult.ok(await assetSync.listMerchantAssetFolders(ctx), ctx.traceId);
    });

    app.post('/desktop/asset-folders/sync', { preHandler: operateAuth }, async (req) => {
      const ctx = req.tenantContext!;
      const body = TriggerRemoteFolderSyncBodySchema.safeParse(req.body ?? {});
      if (!body.success) throw AppError.validation({}, '远程同步参数无效');
      return ApiResult.ok(await assetSync.triggerRemoteFolderSync(ctx, body.data), ctx.traceId);
    });
  }
}
