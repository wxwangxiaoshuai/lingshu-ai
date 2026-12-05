import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  CatalogSkuTypeSchema,
  MerchantCatalogQuoteInputSchema,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { CatalogService } from './catalog.service.js';

const ListMerchantSkusQuerySchema = z.object({
  skuType: z.preprocess((v) => (v === '' || v === 'all' ? undefined : v), CatalogSkuTypeSchema.optional()),
});

const SkuCodeParamSchema = z.object({
  skuCode: z.string().trim().min(1).max(64),
});

/**
 * 商家端商品目录与动态试算路由（挂载于 /api/v1/merchant）：
 * - 强制校验 billing.view 权限且仅返回 ACTIVE 脱敏公开 DTO（BR-10）；
 * - 全部接口（含 POST /catalog/quote）均不设 isWriteAction: true，允许欠费只读租户正常试算续费（F-04）。
 */
export function registerMerchantCatalogRoutes(
  app: FastifyInstance,
  deps: { readonly catalogService: CatalogService; readonly guards: AuthGuards },
): void {
  const readGuard = [deps.guards.requireMerchantAuth({ permission: 'billing.view' })];

  app.get('/catalog/skus', { preHandler: readGuard }, async (req) => {
    const query = ListMerchantSkusQuerySchema.parse(req.query);
    return ApiResult.ok(await deps.catalogService.listPublicActiveSkus(query.skuType), req.traceId);
  });

  app.get('/catalog/skus/:skuCode', { preHandler: readGuard }, async (req) => {
    const { skuCode } = SkuCodeParamSchema.parse(req.params);
    return ApiResult.ok(await deps.catalogService.getPublicActiveSkuByCode(skuCode), req.traceId);
  });

  app.post('/catalog/quote', { preHandler: readGuard }, async (req) => {
    const body = MerchantCatalogQuoteInputSchema.parse(req.body);
    return ApiResult.ok(await deps.catalogService.quotePrice(body), req.traceId);
  });
}
