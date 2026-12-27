import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  CatalogSkuTypeSchema,
  CatalogStatusSchema,
  CreateCatalogSkuInputSchema,
  PageQuerySchema,
  UpdateCatalogSkuInputSchema,
  UpdateCatalogStatusInputSchema,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { CatalogService } from './catalog.service.js';

const ListAdminSkusQuerySchema = PageQuerySchema.extend({
  skuType: z.preprocess((v) => (v === '' || v === 'all' ? undefined : v), CatalogSkuTypeSchema.optional()),
  status: z.preprocess((v) => (v === '' || v === 'all' ? undefined : v), CatalogStatusSchema.optional()),
  keyword: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().trim().max(64).optional(),
  ),
});

const SkuCodeParamSchema = z.object({
  skuCode: z.string().trim().min(1).max(64),
});

const SkuVersionParamSchema = z.object({
  skuCode: z.string().trim().min(1).max(64),
  version: z.coerce.number().int().min(1),
});

/** 平台管理端商品目录路由（挂载于 /api/v1/admin，强校验 admin.pricing.manage） */
export function registerAdminCatalogRoutes(
  app: FastifyInstance,
  deps: { readonly catalogService: CatalogService; readonly guards: AuthGuards },
): void {
  const guard = [deps.guards.requireAdminAuth({ permission: 'admin.pricing.manage' })];

  app.get('/catalog/skus', { preHandler: guard }, async (req) => {
    const query = ListAdminSkusQuerySchema.parse(req.query);
    return ApiResult.ok(await deps.catalogService.listSkusAdmin(query), req.traceId);
  });

  app.post('/catalog/skus', { preHandler: guard }, async (req) => {
    const body = CreateCatalogSkuInputSchema.parse(req.body);
    const created = await deps.catalogService.createSkuAdmin(
      { traceId: req.traceId, actorId: req.tenantContext!.userId, clientIp: req.ip },
      body,
    );
    return ApiResult.ok(created, req.traceId);
  });

  app.get('/catalog/skus/:skuCode', { preHandler: guard }, async (req) => {
    const { skuCode } = SkuCodeParamSchema.parse(req.params);
    return ApiResult.ok(await deps.catalogService.getSkuAdmin(skuCode), req.traceId);
  });

  app.put('/catalog/skus/:skuCode', { preHandler: guard }, async (req) => {
    const { skuCode } = SkuCodeParamSchema.parse(req.params);
    const body = UpdateCatalogSkuInputSchema.parse(req.body);
    const updated = await deps.catalogService.updateSkuAdmin(
      { traceId: req.traceId, actorId: req.tenantContext!.userId, clientIp: req.ip },
      skuCode,
      body,
    );
    return ApiResult.ok(updated, req.traceId);
  });

  app.patch('/catalog/skus/:skuCode/status', { preHandler: guard }, async (req) => {
    const { skuCode } = SkuCodeParamSchema.parse(req.params);
    const body = UpdateCatalogStatusInputSchema.parse(req.body);
    const updated = await deps.catalogService.updateSkuStatusAdmin(
      { traceId: req.traceId, actorId: req.tenantContext!.userId, clientIp: req.ip },
      skuCode,
      body,
    );
    return ApiResult.ok(updated, req.traceId);
  });

  app.get('/catalog/skus/:skuCode/versions', { preHandler: guard }, async (req) => {
    const { skuCode } = SkuCodeParamSchema.parse(req.params);
    const query = PageQuerySchema.parse(req.query);
    return ApiResult.ok(
      await deps.catalogService.listSkuVersionsAdmin(skuCode, query.page, query.pageSize),
      req.traceId,
    );
  });

  app.get('/catalog/skus/:skuCode/versions/:version', { preHandler: guard }, async (req) => {
    const { skuCode, version } = SkuVersionParamSchema.parse(req.params);
    return ApiResult.ok(await deps.catalogService.getSkuVersionSnapshot(skuCode, version), req.traceId);
  });
}
