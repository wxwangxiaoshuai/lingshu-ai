import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  CreatePricingMeterInputSchema,
  PageQuerySchema,
  PricingMeterModeSchema,
  PricingMeterStatusSchema,
  SimulateMarginInputSchema,
  UpdatePricingMeterInputSchema,
  UpdatePricingMeterStatusInputSchema,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { PricingService } from '@lingshu/core-domains/catalog-pricing';

const ListAdminMetersQuerySchema = PageQuerySchema.extend({
  mode: z.preprocess((v) => (v === '' || v === 'all' ? undefined : v), PricingMeterModeSchema.optional()),
  status: z.preprocess((v) => (v === '' || v === 'all' ? undefined : v), PricingMeterStatusSchema.optional()),
  keyword: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().trim().max(64).optional(),
  ),
});

const MeterKeyParamSchema = z.object({
  meterKey: z.string().trim().min(1).max(64),
});

const MeterVersionParamSchema = z.object({
  meterKey: z.string().trim().min(1).max(64),
  version: z.coerce.number().int().min(1),
});

/** 平台管理端双轨计量计价与毛利试算路由（挂载于 /api/v1/admin，强校验 admin.pricing.manage） */
export function registerAdminPricingRoutes(
  app: FastifyInstance,
  deps: { readonly pricingService: PricingService; readonly guards: AuthGuards },
): void {
  const guard = [deps.guards.requireAdminAuth({ permission: 'admin.pricing.manage' })];

  app.get('/pricing/meters', { preHandler: guard }, async (req) => {
    const query = ListAdminMetersQuerySchema.parse(req.query);
    return ApiResult.ok(await deps.pricingService.listMetersAdmin(query), req.traceId);
  });

  app.post('/pricing/meters', { preHandler: guard }, async (req) => {
    const body = CreatePricingMeterInputSchema.parse(req.body);
    const created = await deps.pricingService.createMeterAdmin(
      { traceId: req.traceId, actorId: req.tenantContext!.userId, clientIp: req.ip },
      body,
    );
    return ApiResult.ok(created, req.traceId);
  });

  app.get('/pricing/meters/:meterKey', { preHandler: guard }, async (req) => {
    const { meterKey } = MeterKeyParamSchema.parse(req.params);
    return ApiResult.ok(await deps.pricingService.getMeterAdmin(meterKey), req.traceId);
  });

  app.put('/pricing/meters/:meterKey', { preHandler: guard }, async (req) => {
    const { meterKey } = MeterKeyParamSchema.parse(req.params);
    const body = UpdatePricingMeterInputSchema.parse(req.body);
    const updated = await deps.pricingService.updateMeterAdmin(
      { traceId: req.traceId, actorId: req.tenantContext!.userId, clientIp: req.ip },
      meterKey,
      body,
    );
    return ApiResult.ok(updated, req.traceId);
  });

  app.patch('/pricing/meters/:meterKey/status', { preHandler: guard }, async (req) => {
    const { meterKey } = MeterKeyParamSchema.parse(req.params);
    const body = UpdatePricingMeterStatusInputSchema.parse(req.body);
    const updated = await deps.pricingService.updateMeterStatusAdmin(
      { traceId: req.traceId, actorId: req.tenantContext!.userId, clientIp: req.ip },
      meterKey,
      body,
    );
    return ApiResult.ok(updated, req.traceId);
  });

  app.get('/pricing/meters/:meterKey/versions', { preHandler: guard }, async (req) => {
    const { meterKey } = MeterKeyParamSchema.parse(req.params);
    const query = PageQuerySchema.parse(req.query);
    return ApiResult.ok(
      await deps.pricingService.listMeterVersionsAdmin(meterKey, query.page, query.pageSize),
      req.traceId,
    );
  });

  app.get('/pricing/meters/:meterKey/versions/:version', { preHandler: guard }, async (req) => {
    const { meterKey, version } = MeterVersionParamSchema.parse(req.params);
    return ApiResult.ok(await deps.pricingService.getMeterVersionSnapshot(meterKey, version), req.traceId);
  });

  app.post('/pricing/simulate-margin', { preHandler: guard }, async (req) => {
    const body = SimulateMarginInputSchema.parse(req.body);
    return ApiResult.ok(await deps.pricingService.simulateMarginAdmin(body), req.traceId);
  });
}
