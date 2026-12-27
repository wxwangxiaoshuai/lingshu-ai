import type { FastifyInstance } from 'fastify';
import {
  AdminMemberCreateBodySchema,
  AdminMemberIdParamsSchema,
  AdminMemberListQuerySchema,
  ApiResult,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { AdminMembersService } from './admin-members.service.js';

/** 管理端成员账号治理。仅维护平台管理员，不含组织或商家成员。 */
export function registerAdminMembersRoutes(
  app: FastifyInstance,
  deps: { readonly service: AdminMembersService; readonly guards: AuthGuards },
): void {
  const manageGuard = [deps.guards.requireAdminAuth({ permission: 'admin.tenants.manage' })];

  app.get('/members', { preHandler: manageGuard }, async (req) => {
    const query = AdminMemberListQuerySchema.parse(req.query ?? {});
    return ApiResult.ok(await deps.service.list(req.tenantContext!, query), req.traceId);
  });

  app.post('/members', { preHandler: manageGuard }, async (req) => {
    const body = AdminMemberCreateBodySchema.parse(req.body);
    return ApiResult.ok(await deps.service.create(req.tenantContext!, body), req.traceId);
  });

  app.post('/members/:userId/disable', { preHandler: manageGuard }, async (req) => {
    const { userId } = AdminMemberIdParamsSchema.parse(req.params);
    return ApiResult.ok(await deps.service.disable(req.tenantContext!, userId), req.traceId);
  });

  app.post('/members/:userId/enable', { preHandler: manageGuard }, async (req) => {
    const { userId } = AdminMemberIdParamsSchema.parse(req.params);
    return ApiResult.ok(await deps.service.enable(req.tenantContext!, userId), req.traceId);
  });

  app.post('/members/:userId/reset-password', { preHandler: manageGuard }, async (req) => {
    const { userId } = AdminMemberIdParamsSchema.parse(req.params);
    return ApiResult.ok(await deps.service.resetPassword(req.tenantContext!, userId), req.traceId);
  });
}
