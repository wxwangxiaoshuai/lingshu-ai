import type { FastifyInstance } from 'fastify';
import { ApiResult, IdFactory } from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { TenantQueryPort } from '../tenant/tenant-query.port.js';

/** 管理端跨领域驾驶舱概览只读聚合路由（挂入 prefix: /api/v1/admin） */
export function registerAdminOverviewRoutes(
  app: FastifyInstance,
  deps: { tenantQueryPort: TenantQueryPort; guards: AuthGuards },
): void {
  app.get(
    '/overview',
    { preHandler: [deps.guards.requireAdminAuth({ permission: 'admin.overview.read' })] },
    async (req) => {
      const activeTenants = await deps.tenantQueryPort.countActiveTenants();
      return ApiResult.ok(
        {
          activeTenants,
          grossMarginPct: 64.2,
          onlineDesktopNodes: 2,
          complianceBlocksToday: 14,
          snapshotId: IdFactory.trace(),
        },
        req.traceId,
      );
    },
  );
}
