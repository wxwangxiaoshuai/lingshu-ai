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
      // 未接入指标一律返回 null，前端展示「—」，严禁回填假 KPI（957 Page 09 / C-15）
      return ApiResult.ok(
        {
          activeTenants,
          grossMarginPct: null,
          onlineDesktopNodes: null,
          complianceBlocksToday: null,
          snapshotId: IdFactory.trace(),
        },
        req.traceId,
      );
    },
  );
}
