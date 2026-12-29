import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  AppError,
  CreateDashboardPinBodySchema,
  DashboardAskBodySchema,
  DashboardPinDataQuerySchema,
  DashboardPinIdSchema,
  DashboardSnapshotQuerySchema,
  UpdateDashboardPinBodySchema,
  assertPermission,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { DashboardAskService } from './dashboard-ask.service.js';
import type { DashboardPinService } from './dashboard-pin.service.js';
import type { DashboardSnapshotService } from './dashboard-snapshot.service.js';

function parseOrThrow<TOut, TDef extends z.ZodTypeDef, TIn>(
  schema: z.ZodType<TOut, TDef, TIn>,
  raw: unknown,
): TOut {
  const res = schema.safeParse(raw);
  if (!res.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of res.error.issues) {
      const key = issue.path.join('.') || '_root';
      fieldErrors[key] = [...(fieldErrors[key] ?? []), issue.message];
    }
    throw AppError.validation(fieldErrors);
  }
  return res.data;
}

const PinIdParamSchema = z.object({
  pinId: DashboardPinIdSchema,
});

export interface MerchantDashboardRoutesDeps {
  readonly guards: AuthGuards;
  readonly snapshotService: DashboardSnapshotService;
  readonly askService: DashboardAskService;
  readonly pinService: DashboardPinService;
}

/** 商家端液态经营驾驶舱 REST 路由（Feature 908，挂载于 /api/v1/merchant） */
export function registerMerchantDashboardRoutes(
  app: FastifyInstance,
  deps: MerchantDashboardRoutesDeps,
): void {
  const readAuth = deps.guards.requireMerchantAuth({
    permission: 'brief.view',
    allowFrozenReadonly: true,
  });
  const writeAuth = deps.guards.requireMerchantAuth({
    permission: 'brief.view',
    isWriteAction: true,
  });

  app.get('/dashboard/snapshot', { preHandler: [readAuth] }, async (req) => {
    const query = parseOrThrow(DashboardSnapshotQuerySchema, req.query ?? {});
    const data = await deps.snapshotService.getSnapshot(req.tenantContext!, query);
    return ApiResult.ok(data, req.tenantContext!.traceId);
  });

  app.post('/dashboard/ask', { preHandler: [writeAuth] }, async (req) => {
    const ctx = req.tenantContext!;
    assertPermission(ctx, 'workspace.chat');
    const body = parseOrThrow(DashboardAskBodySchema, req.body ?? {});
    const data = await deps.askService.askQuestion(ctx, body);
    return ApiResult.ok(data, ctx.traceId);
  });

  app.post('/dashboard/pins', { preHandler: [writeAuth] }, async (req, reply) => {
    const body = parseOrThrow(CreateDashboardPinBodySchema, req.body ?? {});
    const data = await deps.pinService.createPin(req.tenantContext!, body);
    return reply.code(201).send(ApiResult.ok(data, req.tenantContext!.traceId));
  });

  app.patch('/dashboard/pins/:pinId', { preHandler: [writeAuth] }, async (req) => {
    const { pinId } = parseOrThrow(PinIdParamSchema, req.params ?? {});
    const body = parseOrThrow(UpdateDashboardPinBodySchema, req.body ?? {});
    const data = await deps.pinService.updatePin(req.tenantContext!, pinId, body);
    return ApiResult.ok(data, req.tenantContext!.traceId);
  });

  app.delete('/dashboard/pins/:pinId', { preHandler: [writeAuth] }, async (req) => {
    const { pinId } = parseOrThrow(PinIdParamSchema, req.params ?? {});
    const data = await deps.pinService.deletePin(req.tenantContext!, pinId);
    return ApiResult.ok(data, req.tenantContext!.traceId);
  });

  app.get('/dashboard/pins/:pinId/data', { preHandler: [readAuth] }, async (req) => {
    const { pinId } = parseOrThrow(PinIdParamSchema, req.params ?? {});
    const query = parseOrThrow(DashboardPinDataQuerySchema, req.query ?? {});
    const data = await deps.pinService.getPinData(req.tenantContext!, pinId, query);
    return ApiResult.ok(data, req.tenantContext!.traceId);
  });
}
