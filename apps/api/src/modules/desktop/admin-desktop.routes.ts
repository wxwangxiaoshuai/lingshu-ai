import type { FastifyInstance } from 'fastify';
import {
  AdminDesktopDeviceListQuerySchema,
  AdminDesktopForceUnbindBodySchema,
  ApiResult,
  AppError,
  type DesktopDeviceId,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { AdminDesktopService } from './admin-desktop.service.js';

function parseDeviceId(raw: unknown): DesktopDeviceId {
  if (typeof raw !== 'string' || !raw.startsWith('ddev_') || raw.length > 64) {
    throw AppError.notFound('桌面设备不存在');
  }
  return raw as DesktopDeviceId;
}

/** 管理端桌面端与节点运维 API（挂 /api/v1/admin，与商家端 /desktop 物理隔离） */
export function registerAdminDesktopRoutes(
  app: FastifyInstance,
  deps: { readonly service: AdminDesktopService; readonly guards: AuthGuards },
): void {
  const readGuard = [deps.guards.requireAdminAuth({ permission: 'admin.overview.read' })];
  const manageGuard = [deps.guards.requireAdminAuth({ permission: 'admin.tenants.manage' })];

  app.get('/desktop/fleet-summary', { preHandler: readGuard }, async (req) => {
    return ApiResult.ok(await deps.service.getFleetSummary(), req.traceId);
  });

  app.get('/desktop/devices', { preHandler: readGuard }, async (req) => {
    const query = AdminDesktopDeviceListQuerySchema.parse(req.query ?? {});
    return ApiResult.ok(await deps.service.listDevices(query), req.traceId);
  });

  app.get('/desktop/devices/:deviceId', { preHandler: readGuard }, async (req) => {
    const deviceId = parseDeviceId((req.params as { deviceId?: string }).deviceId);
    return ApiResult.ok(await deps.service.getDeviceDetail(deviceId), req.traceId);
  });

  app.post('/desktop/devices/:deviceId/force-unbind', { preHandler: manageGuard }, async (req) => {
    const deviceId = parseDeviceId((req.params as { deviceId?: string }).deviceId);
    const parsed = AdminDesktopForceUnbindBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw AppError.validation({ reason: ['请填写 4 到 200 字的解绑原因。'] }, '请填写 4 到 200 字的解绑原因。');
    }
    const actorUserId = req.authUser?.id;
    if (!actorUserId) throw AppError.unauthorized('请先登录管理控制台');
    return ApiResult.ok(
      await deps.service.forceUnbind({
        deviceId,
        reason: parsed.data.reason,
        actorUserId,
        traceId: req.traceId,
        clientIp: req.ip,
      }),
      req.traceId,
    );
  });
}
