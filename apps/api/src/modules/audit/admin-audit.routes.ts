import type { FastifyInstance } from 'fastify';
import { ApiResult, AuditLogListQuerySchema } from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { AdminAuditService } from './admin-audit.service.js';

/** 管理端审计只读接口。查阅本身不写审计，也不提供导出或改删。 */
export function registerAdminAuditRoutes(
  app: FastifyInstance,
  deps: { readonly service: AdminAuditService; readonly guards: AuthGuards },
): void {
  const readGuard = [deps.guards.requireAdminAuth({ permission: 'admin.audit.read' })];

  app.get('/audit-logs', { preHandler: readGuard }, async (req) => {
    const query = AuditLogListQuerySchema.parse(req.query ?? {});
    const page = await deps.service.list(query, req.traceId);
    const hasAny = page.pagination.total > 0 ? true : await deps.service.hasAny();
    return ApiResult.ok({ ...page, hasAny }, req.traceId);
  });

  app.get('/audit-logs/:id', { preHandler: readGuard }, async (req) => {
    const id = (req.params as { id?: string }).id ?? '';
    return ApiResult.ok(await deps.service.getDetail(id, req.traceId), req.traceId);
  });
}
