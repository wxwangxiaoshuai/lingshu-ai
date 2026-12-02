import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  PageQuerySchema,
  TenantIdSchema,
  TenantIndustrySchema,
  TenantStatusSchema,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { AdminTenantService } from './admin-tenant.service.js';

const ListAdminTenantsQuerySchema = PageQuerySchema.extend({
  keyword: z.string().trim().max(50).optional(),
  status: z.preprocess((v) => (v === '' || v === 'all' ? undefined : v), TenantStatusSchema.optional()),
  isFrozen: z
    .enum(['all', 'true', 'false'])
    .optional()
    .transform((v) => (v === 'true' ? true : v === 'false' ? false : undefined)),
  industry: z.preprocess((v) => (v === '' || v === 'all' ? undefined : v), TenantIndustrySchema.optional()),
});

const FreezeReasonBodySchema = z.object({
  reason: z.string().trim().min(2, '操作原因需为 2~200 字').max(200, '操作原因需为 2~200 字'),
});

/** 管理端租户治理路由（挂入 prefix: /api/v1/admin） */
export function registerAdminTenantRoutes(
  app: FastifyInstance,
  deps: { adminTenantService: AdminTenantService; guards: AuthGuards },
): void {
  app.get(
    '/tenants',
    { preHandler: [deps.guards.requireAdminAuth({ permission: 'admin.tenants.manage' })] },
    async (req) => {
      const query = ListAdminTenantsQuerySchema.parse(req.query);
      const res = await deps.adminTenantService.listTenants({
        page: query.page,
        pageSize: query.pageSize,
        keyword: query.keyword,
        status: query.status,
        isFrozen: query.isFrozen,
        industry: query.industry,
      });
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.get(
    '/tenants/:tenantId',
    { preHandler: [deps.guards.requireAdminAuth({ permission: 'admin.tenants.manage' })] },
    async (req) => {
      const params = req.params as { tenantId: string };
      const tenantId = TenantIdSchema.parse(params.tenantId);
      const detail = await deps.adminTenantService.getTenantDetail(tenantId);
      return ApiResult.ok(detail, req.traceId);
    },
  );

  app.post(
    '/tenants/:tenantId/freeze',
    { preHandler: [deps.guards.requireAdminAuth({ permission: 'admin.tenants.manage' })] },
    async (req) => {
      const params = req.params as { tenantId: string };
      const tenantId = TenantIdSchema.parse(params.tenantId);
      const body = FreezeReasonBodySchema.parse(req.body);
      const res = await deps.adminTenantService.freezeTenant(req.tenantContext!, tenantId, body.reason);
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/tenants/:tenantId/unfreeze',
    { preHandler: [deps.guards.requireAdminAuth({ permission: 'admin.tenants.manage' })] },
    async (req) => {
      const params = req.params as { tenantId: string };
      const tenantId = TenantIdSchema.parse(params.tenantId);
      const body = FreezeReasonBodySchema.parse(req.body);
      const res = await deps.adminTenantService.unfreezeTenant(req.tenantContext!, tenantId, body.reason);
      return ApiResult.ok(res, req.traceId);
    },
  );
}
