import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiResult, FileIdSchema } from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { FileService } from '@lingshu/core-domains/file';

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

/** 商家端通用对象存储直传路由（挂入 prefix: /api/v1/merchant） */
export function registerMerchantFileRoutes(
  app: FastifyInstance,
  deps: { fileService: FileService; guards: AuthGuards },
): void {
  app.post(
    '/files/presign',
    { preHandler: [deps.guards.requireMerchantAuth({ isWriteAction: true })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const body = PresignBodySchema.parse(req.body);
      const data = await deps.fileService.presignUpload(ctx, body);
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.post(
    '/files/:fileId/confirm',
    { preHandler: [deps.guards.requireMerchantAuth({ isWriteAction: true })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const { fileId } = FileIdParamsSchema.parse(req.params);
      const data = await deps.fileService.confirmUpload(ctx, fileId);
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.get(
    '/files/:fileId/download-url',
    { preHandler: [deps.guards.requireMerchantAuth()] },
    async (req) => {
      const ctx = req.tenantContext!;
      const { fileId } = FileIdParamsSchema.parse(req.params);
      const data = await deps.fileService.getDownloadUrl(ctx, fileId);
      return ApiResult.ok(data, req.traceId);
    },
  );
}
