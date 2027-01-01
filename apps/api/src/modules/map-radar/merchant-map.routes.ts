import type { FastifyInstance } from 'fastify';
import {
  ApiResult,
  assertPermission,
  BatchImportMapLeadsBodySchema,
  MapSearchBatchIdSchema,
  RunMapStoreRadarBodySchema,
  StoreIdSchema,
} from '@lingshu/shared';
import type {
  createMapLeadProspectService,
  createMapPoiRadarService,
} from '@lingshu/core-domains/map-radar';
import type { AuthGuards } from '../../plugins/auth-guard.js';

export interface MerchantMapRoutesDeps {
  readonly guards: AuthGuards;
  readonly prospectService: ReturnType<typeof createMapLeadProspectService>;
  readonly poiRadarService: ReturnType<typeof createMapPoiRadarService>;
}

/**
 * Feature 923 商家端地图拓客与门店 POI 竞品雷达路由（物理隔离 /api/v1/merchant/map/*）
 */
export function registerMerchantMapRoutes(
  app: FastifyInstance,
  deps: MerchantMapRoutesDeps,
): void {
  const viewAuth = deps.guards.requireMerchantAuth({ permission: 'lead.view' });
  const followWriteAuth = deps.guards.requireMerchantAuth({ permission: 'lead.follow', isWriteAction: true });
  const radarWriteAuth = deps.guards.requireMerchantAuth({ permission: 'content.generate', isWriteAction: true });

  // 1. 获取 B2B 扫街批次完整详情（供 MapRoutePlannerModal 按需加载全量 ≤50 家与完整双话术）
  app.get('/map/batches/:batchId', { preHandler: [viewAuth] }, async (req) => {
    const ctx = req.tenantContext!;
    assertPermission(ctx, 'lead.view');
    const batchId = MapSearchBatchIdSchema.parse((req.params as { batchId?: string }).batchId);
    const data = await deps.prospectService.getBatchDetail(ctx, batchId);
    return ApiResult.ok(data, ctx.traceId);
  });

  // 2. 一键幂等批量入 944 线索池（同步写 card/state_updated 防刷新复活）
  app.post('/map/batches/:batchId/import-leads', { preHandler: [followWriteAuth] }, async (req) => {
    const ctx = req.tenantContext!;
    assertPermission(ctx, 'lead.follow');
    const batchId = MapSearchBatchIdSchema.parse((req.params as { batchId?: string }).batchId);
    const body = BatchImportMapLeadsBodySchema.parse(req.body ?? {});
    const data = await deps.prospectService.batchImportLeads(ctx, batchId, body);
    return ApiResult.ok(data, ctx.traceId);
  });

  // 3. 获取指定门店最新 POI 一致性体检与 3km/5km 竞品雷达快照（供 /geo GeoPoiPanel）
  app.get('/map/stores/:storeId/radar/latest', { preHandler: [viewAuth] }, async (req) => {
    const ctx = req.tenantContext!;
    assertPermission(ctx, 'lead.view');
    const storeId = StoreIdSchema.parse((req.params as { storeId?: string }).storeId);
    const data = await deps.poiRadarService.getLatestStoreRadar(ctx, storeId);
    return ApiResult.ok(data, ctx.traceId);
  });

  // 4. 触发指定门店 POI 一致性体检与 3km/5km 竞品雷达（同步快返首版 + 桌面端异步增强）
  app.post('/map/stores/:storeId/radar/run', { preHandler: [radarWriteAuth] }, async (req) => {
    const ctx = req.tenantContext!;
    assertPermission(ctx, 'content.generate');
    const storeId = StoreIdSchema.parse((req.params as { storeId?: string }).storeId);
    const body = RunMapStoreRadarBodySchema.parse(req.body ?? {});
    const data = await deps.poiRadarService.runStorePoiAuditAndRadar(ctx, {
      storeId,
      storeName: body.storeName,
      address: body.address,
      radiusMeters: body.radiusMeters,
      triggerSource: 'GEO_PANEL',
      sourceSessionId: body.sourceSessionId ?? null,
      sourceSurfaceId: body.surfaceId ?? null,
    });
    return ApiResult.ok(data, ctx.traceId);
  });
}
