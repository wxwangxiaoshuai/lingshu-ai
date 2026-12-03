import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiResult, KybIdSchema, KybStatusSchema, TenantIdSchema } from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { KybAdminService } from './kyb-admin.service.js';

const AdminListQuerySchema = z.object({
  tenantId: TenantIdSchema.optional(),
  status: KybStatusSchema.optional(),
  companyName: z.string().trim().max(100).optional(),
  creditCode: z.string().trim().max(32).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const KybIdParamsSchema = z.object({
  kybId: KybIdSchema,
});

const AdminReviewBodySchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  reviewNote: z.string().trim().max(500).optional(),
  idempotencyKey: z.string().trim().min(4, '缺少幂等键').max(128),
});

const AdminRevokeBodySchema = z.object({
  reason: z.string().trim().min(5, '撤销原因不少于 5 个字').max(500),
  resetFreeAttempts: z.boolean().optional(),
  idempotencyKey: z.string().trim().min(4, '缺少幂等键').max(128),
});

/** 平台管理端企业实名认证审核与风控撤销路由（挂入 prefix: /api/v1/admin） */
export function registerAdminKybRoutes(
  app: FastifyInstance,
  deps: { kybAdminService: KybAdminService; guards: AuthGuards },
): void {
  app.get(
    '/kyb',
    { preHandler: [deps.guards.requireAdminAuth({ anyPermissions: ['admin.kyb.review', 'admin.overview.read'] })] },
    async (req) => {
      const query = AdminListQuerySchema.parse(req.query);
      const data = await deps.kybAdminService.listKybs(query);
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.get(
    '/kyb/:kybId',
    { preHandler: [deps.guards.requireAdminAuth({ anyPermissions: ['admin.kyb.review', 'admin.overview.read'] })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const { kybId } = KybIdParamsSchema.parse(req.params);
      const data = await deps.kybAdminService.getKybDetail(ctx, kybId);
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.post(
    '/kyb/:kybId/review',
    { preHandler: [deps.guards.requireAdminAuth({ permission: 'admin.kyb.review' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const { kybId } = KybIdParamsSchema.parse(req.params);
      const body = AdminReviewBodySchema.parse(req.body);
      const data = await deps.kybAdminService.reviewKyb(ctx, kybId, body);
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.post(
    '/kyb/:kybId/revoke',
    { preHandler: [deps.guards.requireAdminAuth({ permission: 'admin.kyb.review' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const { kybId } = KybIdParamsSchema.parse(req.params);
      const body = AdminRevokeBodySchema.parse(req.body);
      const data = await deps.kybAdminService.revokeKyb(ctx, kybId, body);
      return ApiResult.ok(data, req.traceId);
    },
  );
}
