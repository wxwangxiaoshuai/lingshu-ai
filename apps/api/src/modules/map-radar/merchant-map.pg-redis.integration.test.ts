import { afterAll, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import {
  IdFactory,
  createLogger,
  type SessionId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  createDbPool,
  mapRadarRepository,
  stores,
  tenants,
  withPlatformAdminTransaction,
} from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import {
  buildMapGridCacheKey,
  createMockMapProviderAdapter,
} from '@lingshu/core-domains/map-radar';
import { createMapRadarModule } from './map-radar.module.js';
import { registerMerchantMapRoutes } from './merchant-map.routes.js';
import { registerMerchantGeoRoutes } from '../geo/merchant-geo.routes.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

describe.skipIf(!TEST_DB_URL || !TEST_REDIS_URL)('merchant-map routes PG + Redis integration', () => {
  const pool = TEST_DB_URL ? createDbPool({ connectionString: TEST_DB_URL }) : null;
  const redisHandle = TEST_REDIS_URL
    ? createRedisClient({ url: TEST_REDIS_URL, purpose: 'general', logger: createLogger('map-api-test') })
    : null;
  const createdTenantIds: TenantId[] = [];
  const createdCacheKeys: string[] = [];

  afterAll(async () => {
    if (pool && createdTenantIds.length > 0) {
      await withPlatformAdminTransaction(pool.db, async (tx) => {
        for (const tid of createdTenantIds) {
          await mapRadarRepository.cleanupTenantDataPlatform(tx, tid);
        }
      });
      for (const tid of createdTenantIds) {
        await pool.pool.query('DELETE FROM stores WHERE tenant_id = $1', [tid]);
        await pool.pool.query('DELETE FROM tenants WHERE id = $1', [tid]);
      }
    }
    if (redisHandle && createdCacheKeys.length > 0) {
      await redisHandle.client.del(...createdCacheKeys);
    }
    await redisHandle?.close();
    await pool?.close();
  });

  async function seedTenantWithStores(tenantId: TenantId, storeList: ReadonlyArray<{ id: StoreId; name: string; address: string }>) {
    await withPlatformAdminTransaction(pool!.db, async (tx) => {
      await tx.insert(tenants).values({
        id: tenantId,
        name: `923集成测试企业_${tenantId}`,
        industry: '口腔医疗',
        status: 'ACTIVE',
      });
      for (const s of storeList) {
        await tx.insert(stores).values({
          id: s.id,
          tenantId,
          name: s.name,
          city: '北京',
          address: s.address,
          status: 'ACTIVE',
        });
      }
    });
  }

  it('全链路：找客落盘 -> GET 批次详情 -> POST 幂等批量入 944 -> 门店 POI 雷达运行与查询', async () => {
    const tenantId = IdFactory.tenant();
    const storeId = IdFactory.store();
    const userId = IdFactory.user();
    createdTenantIds.push(tenantId);
    await seedTenantWithStores(tenantId, [
      { id: storeId, name: '灵枢测试口腔', address: '北京市朝阳区三里屯路19号' },
    ]);

    const ctx: TenantContext = {
      traceId: IdFactory.trace() as TraceId,
      tenantId,
      storeId,
      userId,
      role: 'tenant_owner',
    };

    const ingestLead = vi.fn().mockResolvedValue({
      leadId: IdFactory.lead(),
      isMerged: false,
      isIdempotentReplay: false,
      matchedRuleId: null,
      handoffState: 'NONE',
      handoffId: null,
    });

    const mapModule = createMapRadarModule({
      db: pool!.db,
      redis: redisHandle!.client,
      logger: createLogger('map-api-test'),
      mapProvider: createMockMapProviderAdapter(),
      leadDedupePort: {
        findExistingMatches: async () => ({
          matchedNormalizedPhones: new Set(),
          matchedNormalizedNames: new Set(),
        }),
      },
      leadIngestPort: {
        ingestLead,
        importLeadsCsv: vi.fn(),
      } as never,
      compliancePort: { checkText: async () => ({ passed: true }) },
      creditQueryPort: {
        getAccountSummaryByTenantId: async () => ({ availablePoints: 1000 }),
      },
    });

    // 1. 先跑找客落盘
    const cacheKey = buildMapGridCacheKey({
      providerGroup: 'AMAP',
      city: '北京',
      centerLat: 39.9342,
      centerLng: 116.4551,
      radiusMeters: 3000,
      industryKeyword: 'API集成口腔',
    });
    createdCacheKeys.push(cacheKey);

    const searchRes = await mapModule.prospectService.searchProspects(ctx, {
      city: '北京',
      district: '三里屯',
      industryKeyword: 'API集成口腔',
      radiusMeters: 3000,
    });
    expect(searchRes.kind).toBe('READY');
    if (searchRes.kind !== 'READY') return;

    // 2. 启动轻量 Fastify 测试路由（注册 AppError 映射器模拟生产全局错误处理）
    const app = Fastify();
    app.setErrorHandler((err, _req, reply) => {
      const httpStatus = (err as { httpStatus?: number }).httpStatus ?? 500;
      const code = (err as { code?: string }).code ?? 'INTERNAL_ERROR';
      void reply.status(httpStatus).send({ ok: false, code, message: (err as Error).message });
    });
    app.addHook('preHandler', async (req) => {
      req.tenantContext = ctx;
    });
    registerMerchantMapRoutes(app, mapModule);

    const detailRes = await app.inject({
      method: 'GET',
      url: `/map/batches/${searchRes.batchId}`,
    });
    expect(detailRes.statusCode).toBe(200);
    const detailJson = detailRes.json() as {
      data: { batchId: string; items: Array<{ poiFingerprint: string }> };
    };
    expect(detailJson.data.batchId).toBe(searchRes.batchId);
    expect(detailJson.data.items.length).toBeGreaterThan(0);

    // 3. 体验版默认被禁止批量入 944（403 MAP_TRIAL_IMPORT_LOCKED）
    const trialImportRes = await app.inject({
      method: 'POST',
      url: `/map/batches/${searchRes.batchId}/import-leads`,
      payload: {
        poiFingerprints: [detailJson.data.items[0]!.poiFingerprint],
        idempotencyKey: 'idem_api_test_123456',
      },
    });
    expect(trialImportRes.statusCode).toBe(403);

    // 4. 门店 POI 雷达运行（传地址直接快返）与 latest 查询
    const radarRunRes = await app.inject({
      method: 'POST',
      url: `/map/stores/${storeId}/radar/run`,
      payload: {
        storeName: '灵枢测试口腔',
        address: '北京市朝阳区三里屯路19号',
        radiusMeters: 3000,
      },
    });
    expect(radarRunRes.statusCode).toBe(200);
    const latestRes = await app.inject({
      method: 'GET',
      url: `/map/stores/${storeId}/radar/latest`,
    });
    expect(latestRes.statusCode).toBe(200);
    const latestJson = latestRes.json() as { data: { latestSnapshot: { healthScore: number } | null } };
    expect(latestJson.data.latestSnapshot).not.toBeNull();

    // 5. 传入不存在的 storeId 返回 404，严禁静默回退首店（P0-1）
    const missingStoreId = IdFactory.store();
    const missingRes = await app.inject({
      method: 'GET',
      url: `/map/stores/${missingStoreId}/radar/latest`,
    });
    expect(missingRes.statusCode).toBe(404);

    await app.close();
    expect(typeof (IdFactory.session() as SessionId)).toBe('string');
  });

  it('多门店属地越权拦截（P0-1）与 934 /geo/poi-audits/run 委托 TRIAL 2 次封顶（P0-2）', async () => {
    const tenantId = IdFactory.tenant();
    const storeA = IdFactory.store();
    const storeB = IdFactory.store();
    const managerUserId = IdFactory.user();
    createdTenantIds.push(tenantId);
    await seedTenantWithStores(tenantId, [
      { id: storeA, name: '灵枢口腔国贸店', address: '北京市朝阳区建国门外大街1号' },
      { id: storeB, name: '灵枢口腔三里屯店', address: '北京市朝阳区三里屯路19号' },
    ]);

    const managerCtx: TenantContext = {
      traceId: IdFactory.trace() as TraceId,
      tenantId,
      storeId: storeA,
      userId: managerUserId,
      role: 'store_manager',
    };

    const mapModule = createMapRadarModule({
      db: pool!.db,
      redis: redisHandle!.client,
      logger: createLogger('map-api-test'),
      mapProvider: createMockMapProviderAdapter(),
      leadDedupePort: {
        findExistingMatches: async () => ({
          matchedNormalizedPhones: new Set(),
          matchedNormalizedNames: new Set(),
        }),
      },
      leadIngestPort: { ingestLead: vi.fn(), importLeadsCsv: vi.fn() } as never,
      compliancePort: { checkText: async () => ({ passed: true }) },
      creditQueryPort: {
        getAccountSummaryByTenantId: async () => ({ availablePoints: 1000 }),
      },
    });

    // 1. store_manager 越权调 B2B searchProspects(storeB) 必须 403
    await expect(
      mapModule.prospectService.searchProspects(managerCtx, {
        storeId: storeB,
        city: '北京',
        district: '三里屯',
        industryKeyword: '口腔',
        radiusMeters: 3000,
      }),
    ).rejects.toThrow('无权访问其他门店');

    const app = Fastify();
    app.setErrorHandler((err, _req, reply) => {
      const httpStatus = (err as { httpStatus?: number }).httpStatus ?? 500;
      const code = (err as { code?: string }).code ?? 'INTERNAL_ERROR';
      void reply.status(httpStatus).send({ ok: false, code, message: (err as Error).message });
    });
    app.addHook('preHandler', async (req) => {
      req.tenantContext = managerCtx;
      req.traceId = managerCtx.traceId;
    });
    registerMerchantMapRoutes(app, mapModule);
    registerMerchantGeoRoutes(app, {
      guards: {
        requireMerchantAuth: () => async () => {},
        requirePlatformAdminAuth: () => async () => {},
      } as never,
      redis: redisHandle!.client,
      probeService: {} as never,
      anchorService: {} as never,
      syndicateService: {
        runPoiAudits: vi.fn().mockRejectedValue(new Error('SHOULD_NOT_CALL_LEGACY_BLIND_SEARCH')),
      } as never,
      mapPoiRadarService: mapModule.poiRadarService,
      profileReader: {
        readStoreProfile: async (_tid, sid) => ({
          storeId: sid ?? storeA,
          storeName: '灵枢口腔国贸店',
          address: '北京市朝阳区建国门外大街1号',
          city: '北京',
          mainBusiness: '口腔医疗',
        }),
      } as never,
    });

    // 2. store_manager 越权读写 storeB 的雷达接口必须 403
    const forbiddenRun = await app.inject({
      method: 'POST',
      url: `/map/stores/${storeB}/radar/run`,
      payload: { radiusMeters: 3000 },
    });
    expect(forbiddenRun.statusCode).toBe(403);

    const forbiddenLatest = await app.inject({
      method: 'GET',
      url: `/map/stores/${storeB}/radar/latest`,
    });
    expect(forbiddenLatest.statusCode).toBe(403);

    // 3. 934 /geo/poi-audits/run 委托至 923 真实底座：TRIAL 前 2 次成功，第 3 次返回 403 MAP_QUOTA_EXHAUSTED
    const geoRun1 = await app.inject({
      method: 'POST',
      url: '/geo/poi-audits/run',
      payload: { storeId: storeA },
    });
    expect(geoRun1.statusCode).toBe(200);
    const geoRun1Json = geoRun1.json() as { data: { data: unknown[]; snapshot: { healthScore: number } } };
    expect(geoRun1Json.data.data.length).toBe(4);
    expect(geoRun1Json.data.snapshot).toBeTruthy();

    const geoRun2 = await app.inject({
      method: 'POST',
      url: '/geo/poi-audits/run',
      payload: { storeId: storeA },
    });
    expect(geoRun2.statusCode).toBe(200);

    const geoRun3 = await app.inject({
      method: 'POST',
      url: '/geo/poi-audits/run',
      payload: { storeId: storeA },
    });
    expect(geoRun3.statusCode).toBe(403);
    expect((geoRun3.json() as { code: string }).code).toBe('MAP_QUOTA_EXHAUSTED');

    await app.close();
  });
});
