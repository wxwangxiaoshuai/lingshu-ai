import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  AppError,
  FileIdSchema,
  PLATFORM_TENANT_ID,
  type TenantContext,
} from '@lingshu/shared';
import type { FileService } from '@lingshu/core-domains/file';
import type { AuthGuards } from '../../plugins/auth-guard.js';

const PresignBodySchema = z.object({
  bizDomain: z.string().trim().min(1, '缺少业务域'),
  bizScene: z.string().trim().min(1, '缺少业务场景'),
  fileName: z.string().trim().min(1, '缺少文件名').max(200),
  mimeType: z.string().trim().min(3, '缺少文件 MIME 类型').max(120),
  declaredSizeBytes: z.number().int().positive('文件大小必须大于 0'),
  idempotencyKey: z.string().trim().min(4, '缺少幂等键').max(128),
});

const FileIdParamsSchema = z.object({
  fileId: FileIdSchema,
});

/** 管理端受控直传白名单：仅放行平台官方行业知识库文档与图片 */
const ADMIN_ALLOWED_KB_SCENES = new Set(['kb:document', 'kb:image']);

function buildPlatformCtx(req: FastifyRequest): TenantContext {
  const ctx = req.tenantContext!;
  return {
    ...ctx,
    tenantId: PLATFORM_TENANT_ID,
    role: 'platform_admin',
  };
}

/** 管理端受控文件直传路由（挂入 prefix: /api/v1/admin，严禁越权上传非平台知识库场景） */
export function registerAdminFileRoutes(
  app: FastifyInstance,
  deps: { fileService: FileService; guards: AuthGuards },
): void {
  const kbManage = deps.guards.requireAdminAuth({ permission: 'admin.kb.manage' });

  app.post('/files/presign', { preHandler: [kbManage] }, async (req) => {
    const body = PresignBodySchema.parse(req.body);
    const key = `${body.bizDomain.toLowerCase()}:${body.bizScene.toLowerCase()}`;
    if (!ADMIN_ALLOWED_KB_SCENES.has(key)) {
      throw AppError.forbidden('管理端仅允许直传平台官方行业知识库文档或图片');
    }
    const data = await deps.fileService.presignUpload(buildPlatformCtx(req), body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/files/:fileId/confirm', { preHandler: [kbManage] }, async (req) => {
    const { fileId } = FileIdParamsSchema.parse(req.params);
    const data = await deps.fileService.confirmUpload(buildPlatformCtx(req), fileId);
    return ApiResult.ok(data, req.traceId);
  });
}
