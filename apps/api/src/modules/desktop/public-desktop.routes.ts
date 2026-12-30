import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { FileQueryPort, FileService } from '@lingshu/core-domains/file';
import {
  ApiResult,
  AppError,
  DesktopPlatformSchema,
  IdFactory,
  type DesktopSlotId,
  type FileId,
  type StoreId,
} from '@lingshu/shared';
import type { DesktopService } from './desktop.service.js';
import type { DesktopAssetSyncService } from './desktop-asset-sync.service.js';
import type { DesktopReleaseService } from './desktop-release.service.js';
import { registerPublicDesktopAssetSyncRoutes } from './public-desktop-asset-sync.routes.js';

const GEO_ALLOWED_DEVICE_DOWNLOAD_SCENES = new Set([
  'geo:infocards',
  'geo:syndicate_media',
  'geo:anchor_photos',
]);

function extractAllowedFileIdsFromArgs(argsJson: Record<string, unknown> | null): Set<string> {
  const allowed = new Set<string>();
  if (!argsJson) return allowed;
  const arr = argsJson['mediaFileIds'];
  if (Array.isArray(arr)) {
    for (const item of arr) {
      if (typeof item === 'string' && item.startsWith('file_')) allowed.add(item);
    }
  }
  const cover = argsJson['coverFileId'];
  if (typeof cover === 'string' && cover.startsWith('file_')) allowed.add(cover);
  return allowed;
}

const ClaimBodySchema = z.object({
  code: z.string().regex(/^\d{6}$/, '请输入 6 位数字配对码'),
  deviceName: z.string().trim().min(1).max(80),
  platform: z.enum(['macos', 'windows']),
  osVersion: z.string().trim().min(1).max(64),
  appVersion: z.string().trim().min(1).max(32),
});

const PollBodySchema = z.object({
  claimTicket: z.string().min(8).max(128),
});

const CreateSlotBodySchema = z.object({
  slotId: z.string().startsWith('dslot_').optional(),
  platform: DesktopPlatformSchema,
  accountLabel: z.string().trim().min(1).max(80),
  purpose: z.enum(['GENERAL', 'CONTENT_PUBLISH', 'GEO_PROBE']).optional(),
  storeId: z.string().startsWith('st_').nullable().optional(),
});

const UpdateSlotBodySchema = z.object({
  expectedVersion: z.number().int().min(1),
  storeId: z.string().startsWith('st_').nullable().optional(),
  accountLabel: z.string().trim().min(1).max(80).optional(),
  purpose: z.enum(['GENERAL', 'CONTENT_PUBLISH', 'GEO_PROBE']).optional(),
  health: z.enum(['READY', 'BUSY', 'LOGIN_EXPIRED', 'NEED_HUMAN']).optional(),
});

const EvidencePresignBodySchema = z.object({
  executionId: z.string().min(4).max(128),
  fileName: z.string().trim().min(1).max(120),
  mimeType: z.enum(['image/png', 'image/jpeg']),
  declaredSizeBytes: z.number().int().min(1).max(10 * 1024 * 1024),
  idempotencyKey: z.string().min(4).max(128),
});

const EvidenceConfirmBodySchema = z.object({
  executionId: z.string().min(4).max(128),
  fileId: z.string().startsWith('file_'),
});

export interface PublicDesktopRoutesDeps {
  readonly signCode?:(objectKey:string,bytes:number)=>Promise<{uploadUrl:string;headers:Record<string,string>}>;
  readonly desktopService: DesktopService;
  readonly desktopAssetSyncService?: DesktopAssetSyncService;
  readonly desktopReleaseService?: DesktopReleaseService;
  readonly fileService?: FileService;
  readonly fileQueryPort?: FileQueryPort;
}

/** 桌面端免登录配对、版本清单与设备签名协议路由（/api/v1/public/desktop/*） */
export async function registerPublicDesktopRoutes(
  app: FastifyInstance,
  deps: PublicDesktopRoutesDeps,
): Promise<void> {
  if (deps.desktopReleaseService) {
    const releaseService = deps.desktopReleaseService;
    app.get('/api/v1/public/desktop/releases/latest', async () => {
      return ApiResult.ok(await releaseService.getLatestRelease(), IdFactory.trace());
    });
  }
  app.post('/api/v1/public/desktop/pair/claim', async (req) => {
    const body = ClaimBodySchema.safeParse(req.body ?? {});
    if (!body.success) throw AppError.validation({}, '配对信息格式无效');
    const data = await deps.desktopService.claimPairCode(req.ip, body.data);
    return ApiResult.ok(data, IdFactory.trace());
  });

  app.post('/api/v1/public/desktop/pair/poll', async (req) => {
    const body = PollBodySchema.safeParse(req.body ?? {});
    if (!body.success) throw AppError.validation({}, '领取凭证格式无效');
    return ApiResult.ok(await deps.desktopService.pollPairTicket(body.data.claimTicket), IdFactory.trace());
  });

  app.get('/api/v1/public/desktop/bootstrap', async (req) => {
    const device = await deps.desktopService.authenticateDeviceHeader(req.headers.authorization);
    const base = await deps.desktopService.getBootstrap(device);
    const syncSection = deps.desktopAssetSyncService
      ? await deps.desktopAssetSyncService.getBootstrapSyncSection(device)
      : {};
    return ApiResult.ok({ ...base, ...syncSection }, IdFactory.trace());
  });

  if (deps.desktopAssetSyncService) {
    await registerPublicDesktopAssetSyncRoutes(app, {
      desktopService: deps.desktopService,
      desktopAssetSyncService: deps.desktopAssetSyncService,
    });
  }

  app.post('/api/v1/public/desktop/slots', async (req) => {
    const device = await deps.desktopService.authenticateDeviceHeader(req.headers.authorization);
    const body = CreateSlotBodySchema.safeParse(req.body ?? {});
    if (!body.success) throw AppError.validation({}, '槽位参数无效');
    const created = await deps.desktopService.createSlotFromDevice(device, {
      slotId: body.data.slotId as DesktopSlotId | undefined,
      platform: body.data.platform,
      accountLabel: body.data.accountLabel,
      purpose: body.data.purpose,
      storeId: body.data.storeId as StoreId | null | undefined,
    });
    return ApiResult.ok(created, IdFactory.trace());
  });

  app.patch('/api/v1/public/desktop/slots/:slotId', async (req) => {
    const device = await deps.desktopService.authenticateDeviceHeader(req.headers.authorization);
    const { slotId } = req.params as { slotId: string };
    const body = UpdateSlotBodySchema.safeParse(req.body ?? {});
    if (!body.success) throw AppError.validation({}, '槽位更新参数无效');
    const updated = await deps.desktopService.updateSlotFromDevice(device, slotId as DesktopSlotId, {
      expectedVersion: body.data.expectedVersion,
      storeId: body.data.storeId as StoreId | null | undefined,
      accountLabel: body.data.accountLabel,
      purpose: body.data.purpose,
      health: body.data.health,
    });
    return ApiResult.ok(updated, IdFactory.trace());
  });

  app.delete('/api/v1/public/desktop/slots/:slotId', async (req) => {
    const device = await deps.desktopService.authenticateDeviceHeader(req.headers.authorization);
    const { slotId } = req.params as { slotId: string };
    return ApiResult.ok(await deps.desktopService.deleteSlotFromDevice(device, slotId as DesktopSlotId), IdFactory.trace());
  });

  app.post('/api/v1/public/desktop/publication-code',async req=>{
    const device=await deps.desktopService.authenticateDeviceHeader(req.headers.authorization);
    const {executionId,bytes}=z.object({executionId:z.string().regex(/^[a-zA-Z0-9_-]{4,128}$/),bytes:z.number().int().min(1).max(262144)}).parse(req.body);
    const task=await deps.desktopService.assertExecutionOwnedByDevice(device,executionId);
    if(!deps.signCode||task.actionCode!=='wechat_mp.article'||task.status!=='NEED_HUMAN')throw AppError.forbidden('当前任务无需群发验证');
    const cosKey=`tenants/${device.tenantId}/desktop/verify/${executionId}/${IdFactory.trace()}.png`;
    const {uploadUrl,headers}=await deps.signCode(cosKey,bytes);
    return ApiResult.ok({uploadUrl,headers,media:{kind:'QR_CODE_IMAGE',cosKey,refreshable:true,expiresAtIso:new Date(Date.now()+120000).toISOString()}},IdFactory.trace());
  });
  app.post('/api/v1/public/desktop/evidence/presign', async (req) => {
    const device = await deps.desktopService.authenticateDeviceHeader(req.headers.authorization);
    const body = EvidencePresignBodySchema.safeParse(req.body ?? {});
    if (!body.success) throw AppError.validation({}, '存证预签参数无效');
    if (!deps.fileService) {
      throw AppError.internal('文件服务未装配');
    }
    const traceId = IdFactory.trace();
    const ownership = await deps.desktopService.assertExecutionOwnedByDevice(device, body.data.executionId);
    const presigned = await deps.fileService.presignDeviceUpload({
      tenantId: device.tenantId,
      uploadedBy: ownership.uploadedBy,
      traceId,
      bizDomain: 'desktop',
      bizScene: 'desktop_evidence',
      fileName: body.data.fileName,
      mimeType: body.data.mimeType,
      declaredSizeBytes: body.data.declaredSizeBytes,
      idempotencyKey: `dexec:${ownership.desktopExecutionId}:${body.data.idempotencyKey}`,
    });
    return ApiResult.ok(presigned, traceId);
  });

  app.post('/api/v1/public/desktop/evidence/confirm', async (req) => {
    const device = await deps.desktopService.authenticateDeviceHeader(req.headers.authorization);
    const body = EvidenceConfirmBodySchema.safeParse(req.body ?? {});
    if (!body.success) throw AppError.validation({}, '存证确认参数无效');
    if (!deps.fileService) {
      throw AppError.internal('文件服务未装配');
    }
    const traceId = IdFactory.trace();
    const ownership = await deps.desktopService.assertExecutionOwnedByDevice(device, body.data.executionId);
    const confirmed = await deps.fileService.confirmDeviceUpload({
      tenantId: device.tenantId,
      fileId: body.data.fileId as FileId,
      expectedBizDomain: 'desktop',
      expectedBizScene: 'desktop_evidence',
      expectedIdempotencyPrefix: `dexec:${ownership.desktopExecutionId}:`,
      traceId,
    });
    return ApiResult.ok(confirmed, traceId);
  });

  /** 933：设备端白名单配图短效预签名下载（双端场景白名单纵深防御，严禁跨设备/跨租户/跨场景 403） */
  app.post('/api/v1/public/desktop/executions/:executionId/files/:fileId/presign-download', async (req) => {
    const device = await deps.desktopService.authenticateDeviceHeader(req.headers.authorization);
    const { executionId, fileId } = req.params as { executionId: string; fileId: string };
    if (!deps.fileQueryPort) {
      throw AppError.internal('文件查询端口未装配');
    }

    const ownership = await deps.desktopService.assertExecutionOwnedByDevice(device, executionId, {
      allowNonActiveStatus: true,
    });
    if (!['DISPATCHING', 'RUNNING', 'NEED_HUMAN'].includes(ownership.status)) {
      throw AppError.forbidden('当前执行任务非活跃运行态，禁止拉取配图');
    }
    const allowedIds = extractAllowedFileIdsFromArgs(ownership.argsJson);
    if (!allowedIds.has(fileId)) {
      throw AppError.forbidden('请求文件不在当前执行授权白名单内');
    }
    const confirmed = await deps.fileQueryPort.getConfirmedFile(device.tenantId, fileId as FileId);
    if (!GEO_ALLOWED_DEVICE_DOWNLOAD_SCENES.has(`${confirmed.bizDomain}:${confirmed.bizScene}`)) {
      throw AppError.forbidden('目标文件场景不允许设备端下载');
    }
    const signed = await deps.fileQueryPort.getSignedReadUrl(device.tenantId, fileId as FileId, 120);
    return ApiResult.ok(
      {
        ...signed,
        mimeType: confirmed.mimeType,
        originalFileName: confirmed.originalFileName,
      },
      IdFactory.trace(),
    );
  });
}
