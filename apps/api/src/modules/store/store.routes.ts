import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiResult, StoreIdSchema } from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { StoreService } from './store.service.js';

const StoreFormBodySchema = z.object({
  name: z.string().trim().min(2, '门店名称需为 2~40 字').max(40, '门店名称需为 2~40 字'),
  city: z.string().trim().max(30, '城市不超过 30 字').optional(),
  address: z.string().trim().max(120, '详细地址不超过 120 字').optional(),
});

/** 商家端门店管理路由（挂入 prefix: /api/v1/merchant） */
export function registerMerchantStoreRoutes(
  app: FastifyInstance,
  deps: { storeService: StoreService; guards: AuthGuards },
): void {
  app.get(
    '/stores',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'store.manage' })] },
    async (req) => {
      const res = await deps.storeService.listStores(req.tenantContext!);
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/stores',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'store.manage', isWriteAction: true })] },
    async (req, reply) => {
      const body = StoreFormBodySchema.parse(req.body);
      const res = await deps.storeService.createStore(req.tenantContext!, body);
      return reply.status(201).send(ApiResult.ok(res, req.traceId));
    },
  );

  app.patch(
    '/stores/:storeId',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'store.manage', isWriteAction: true })] },
    async (req) => {
      const params = req.params as { storeId: string };
      const storeId = StoreIdSchema.parse(params.storeId);
      const body = StoreFormBodySchema.parse(req.body);
      const res = await deps.storeService.updateStore(req.tenantContext!, storeId, body);
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/stores/:storeId/freeze',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'store.manage', isWriteAction: true })] },
    async (req) => {
      const params = req.params as { storeId: string };
      const storeId = StoreIdSchema.parse(params.storeId);
      const res = await deps.storeService.freezeStore(req.tenantContext!, storeId);
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/stores/:storeId/restore',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'store.manage', isWriteAction: true })] },
    async (req) => {
      const params = req.params as { storeId: string };
      const storeId = StoreIdSchema.parse(params.storeId);
      const res = await deps.storeService.restoreStore(req.tenantContext!, storeId);
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.delete(
    '/stores/:storeId',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'store.manage', isWriteAction: true })] },
    async (req) => {
      const params = req.params as { storeId: string };
      const storeId = StoreIdSchema.parse(params.storeId);
      const res = await deps.storeService.deleteStore(req.tenantContext!, storeId);
      return ApiResult.ok(res, req.traceId);
    },
  );
}
