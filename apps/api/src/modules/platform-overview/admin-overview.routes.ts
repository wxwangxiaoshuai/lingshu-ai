import type { FastifyInstance } from 'fastify';
import { ApiResult, IdFactory, type Logger } from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { TenantQueryPort } from '../tenant/tenant-query.port.js';
import type { AdminDesktopService } from '../desktop/admin-desktop.service.js';

/** 管理端跨领域驾驶舱概览只读聚合路由（挂入 prefix: /api/v1/admin） */
export function registerAdminOverviewRoutes(
  app: FastifyInstance,
  deps: {
    tenantQueryPort: TenantQueryPort;
    guards: AuthGuards;
    adminDesktopService?: AdminDesktopService;
    logger?: Logger;
  },
): void {
  app.get(
    '/overview',
    { preHandler: [deps.guards.requireAdminAuth({ permission: 'admin.overview.read' })] },
    async (req) => {
      const activeTenants = await deps.tenantQueryPort.countActiveTenants();
      let onlineDesktopNodes: number | null = null;
      let offlineDesktopNodes: number | null = null;
      if (deps.adminDesktopService) {
        try {
          const fleet = await deps.adminDesktopService.getFleetSummary();
          onlineDesktopNodes = fleet.onlineCount;
          offlineDesktopNodes = fleet.offlineCount;
        } catch (err) {
          deps.logger?.warn({ err, traceId: req.traceId }, '系统概览读取桌面执行端指标失败');
        }
      }
      // 未接入指标一律返回 null，前端展示「—」，严禁回填假 KPI（957 Page 09 / C-15）
      return ApiResult.ok(
        {
          activeTenants,
          grossMarginPct: null,
          onlineDesktopNodes,
          offlineDesktopNodes,
          complianceBlocksToday: null,
          snapshotId: IdFactory.trace(),
        },
        req.traceId,
      );
    },
  );
}
