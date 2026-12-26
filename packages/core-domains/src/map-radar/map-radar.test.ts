import { afterAll, describe, expect, it, vi } from 'vitest';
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
  withPlatformAdminTransaction,
  withTenantTransaction,
} from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import {
  MapProviderHttpError,
  bd09ToGcj02,
  buildMapGridCacheKey,
  buildPoiFingerprint,
  cleanProspectPois,
  createMapLeadProspectService,
  createMapPoiRadarService,
  createMapProviderRouter,
  createMockMapProviderAdapter,
  createRedisMapGridCacheAdapter,
  resolveMapRadiusBucket,
  type MapProviderPort,
  type NormalizedPoiRecord,
} from './index.js';

describe('map-radar pure domain', () => {
  it('resolveMapRadiusBucket 与 buildMapGridCacheKey 严格隔离半径档位且不含租户 ID', () => {
    expect(resolveMapRadiusBucket(800)).toBe(1000);
    expect(resolveMapRadiusBucket(1800)).toBe(2000);
    expect(resolveMapRadiusBucket(3000)).toBe(3000);
    expect(resolveMapRadiusBucket(4500)).toBe(5000);

    const k1 = buildMapGridCacheKey({
      providerGroup: 'AMAP',
      city: '北京',
      centerLat: 39.934,
      centerLng: 116.455,
      radiusMeters: 1000,
      industryKeyword: '口腔诊所',
    });
    const k3 = buildMapGridCacheKey({
      providerGroup: 'AMAP',
      city: '北京',
      centerLat: 39.934,
      centerLng: 116.455,
      radiusMeters: 3000,
      industryKeyword: '口腔诊所',
    });
    expect(k1).not.toBe(k3);
    expect(k1).toContain(':1000:');
    expect(k3).toContain(':3000:');
  });

  it('cleanProspectPois 过滤强连锁、944 防撞单并保留无公开电话商户', () => {
    const rawPois: NormalizedPoiRecord[] = [
      {
        providerCode: 'AMAP',
        providerPoiId: 'p1',
        name: '瑞尔齿科（国贸店）',
        city: '北京',
        district: '朝阳',
        address: '建国门外大街1号',
        lat: 39.91,
        lng: 116.46,
        publicPhone: '010-88880001',
        category: '口腔',
        rating: 4.9,
        businessHours: null,
      },
      {
        providerCode: 'AMAP',
        providerPoiId: 'p2',
        name: '老客户口腔',
        city: '北京',
        district: '朝阳',
        address: '三里屯路2号',
        lat: 39.93,
        lng: 116.45,
        publicPhone: '13800138000',
        category: '口腔',
        rating: 4.6,
        businessHours: null,
      },
      {
        providerCode: 'AMAP',
        providerPoiId: 'p3',
        name: '新目标口腔',
        city: '北京',
        district: '朝阳',
        address: '三里屯路9号',
        lat: 39.935,
        lng: 116.455,
        publicPhone: null,
        category: '口腔',
        rating: 4.5,
        businessHours: null,
      },
    ];

    const res = cleanProspectPois({
      rawPois,
      dedupeMatches: {
        matchedNormalizedPhones: new Set(['13800138000']),
        matchedNormalizedNames: new Set(),
      },
      includeChains: false,
      includeNoPhone: true,
      maxItems: 30,
    });

    expect(res.stats.chainFiltered).toBe(1);
    expect(res.stats.existingFiltered).toBe(1);
    expect(res.stats.noPhoneCount).toBe(1);
    expect(res.candidates).toHaveLength(1);
    expect(res.candidates[0]!.poi.name).toBe('新目标口腔');
    expect(res.candidates[0]!.noPublicPhone).toBe(true);
  });

  it('createMapProviderRouter 对 4xx 立即抛出，对 5xx 单次退避后切备源', async () => {
    const primary4xx: MapProviderPort = {
      providerCode: 'AMAP',
      geocode: vi.fn().mockRejectedValue(new MapProviderHttpError('AMAP', 400, 'bad param')),
      searchAround: vi.fn(),
      searchText: vi.fn(),
    };
    const fallback: MapProviderPort = {
      providerCode: 'BAIDU_MAP',
      geocode: vi.fn().mockResolvedValue({ lat: 39.9, lng: 116.4 }),
      searchAround: vi.fn(),
      searchText: vi.fn(),
    };
    const router4xx = createMapProviderRouter({ primary: primary4xx, fallback, retryBackoffMs: 1 });
    await expect(router4xx.geocode({ address: 'test' })).rejects.toThrow('bad param');
    expect(fallback.geocode).not.toHaveBeenCalled();

    const primary5xx: MapProviderPort = {
      providerCode: 'AMAP',
      geocode: vi.fn().mockRejectedValue(new MapProviderHttpError('AMAP', 503, 'upstream down')),
      searchAround: vi.fn(),
      searchText: vi.fn(),
    };
    const router5xx = createMapProviderRouter({ primary: primary5xx, fallback, retryBackoffMs: 1 });
    const loc = await router5xx.geocode({ address: 'test' });
    expect(loc).toEqual({ lat: 39.9, lng: 116.4 });
    expect(primary5xx.geocode).toHaveBeenCalledTimes(2);
    expect(fallback.geocode).toHaveBeenCalledTimes(1);
  });

  it('bd09ToGcj02 将百度坐标平滑转换为 GCJ-02', () => {
    const gcj = bd09ToGcj02(39.915, 116.404);
    expect(Math.abs(gcj.lat - 39.909)).toBeLessThan(0.01);
    expect(Math.abs(gcj.lng - 116.3975)).toBeLessThan(0.01);
  });
});

const TEST_DB_URL = process.env.TEST_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

describe.skipIf(!TEST_DB_URL || !TEST_REDIS_URL)('map-radar PG + Redis integration', () => {
  const pool = TEST_DB_URL ? createDbPool({ connectionString: TEST_DB_URL }) : null;
  const redisHandle = TEST_REDIS_URL
    ? createRedisClient({ url: TEST_REDIS_URL, purpose: 'general', logger: createLogger('map-radar-test') })
    : null;
  const redis = redisHandle?.client ?? null;
  const createdTenantIds: TenantId[] = [];
  const createdCacheKeys: string[] = [];

  afterAll(async () => {
    if (pool && createdTenantIds.length > 0) {
      await withPlatformAdminTransaction(pool.db, async (tx) => {
        for (const tid of createdTenantIds) {
          await mapRadarRepository.cleanupTenantDataPlatform(tx, tid);
        }
      });
    }
    if (redis && createdCacheKeys.length > 0) {
      await redis.del(...createdCacheKeys);
    }
    await redisHandle?.close();
    await pool?.close();
  });

  it('原子预占封死并发穿透，且上游失败自动释放预占（零白扣）', async () => {
    const tenantId = IdFactory.tenant();
    createdTenantIds.push(tenantId);
    const ctx: TenantContext = {
      traceId: IdFactory.trace() as TraceId,
      tenantId,
      storeId: IdFactory.store() as StoreId,
      userId: IdFactory.user() as UserId,
      role: 'tenant_owner',
    };

    const failingProvider: MapProviderPort = {
      providerCode: 'AMAP',
      geocode: async () => ({ lat: 39.9342, lng: 116.4551 }),
      searchAround: async () => {
        throw new MapProviderHttpError('AMAP', 503, '模拟图商故障');
      },
      searchText: async () => [],
    };

    const svcFail = createMapLeadProspectService({
      db: pool!.db,
      redis: redis!,
      mapProvider: failingProvider,
      gridCache: createRedisMapGridCacheAdapter(redis!),
      entitlementPort: { getActivePlanCode: async () => 'TRIAL' },
      creditPrecheck: { assertSufficientPoints: async () => {} },
      leadDedupePort: {
        findExistingMatches: async () => ({
          matchedNormalizedPhones: new Set(),
          matchedNormalizedNames: new Set(),
        }),
      },
      leadIngestPort: {
        ingestLead: vi.fn(),
        importLeadsCsv: vi.fn(),
      } as never,
      compliancePort: { checkText: async () => ({ passed: true }) },
      businessProfilePort: {
        getTenantProfileSummary: async () => ({
          industry: '口腔',
          defaultCity: '北京',
          defaultDistrict: '三里屯',
          businessSummary: '本地口腔服务商',
        }),
        getStoreInfo: async () => ({
          id: ctx.storeId!,
          name: '测试门店',
          city: '北京',
          address: '朝阳区三里屯路19号',
          latitude: 39.9342,
          longitude: 116.4551,
        }),
      },
    });

    await expect(
      svcFail.searchProspects(ctx, { city: '北京', district: '三里屯', industryKeyword: '口腔', radiusMeters: 3000 }),
    ).rejects.toThrow('未消耗配额与积分');

    // 验证失败后 reserved_count 与 used_count 均为 0（零白扣）
    const ledger = await withTenantTransaction(pool!.db, tenantId, async (tx) => {
      const { mapRadarRepository } = await import('@lingshu/db');
      return mapRadarRepository.lockOrCreateQuotaLedger(tx, tenantId, 'TRIAL_LIFETIME');
    });
    expect(ledger.usedCount).toBe(0);
    expect(ledger.reservedCount).toBe(0);

    // 正常执行 2 次后第 3 次被 TRIAL 配额拦截
    const cacheKey = buildMapGridCacheKey({
      providerGroup: 'AMAP',
      city: '北京',
      centerLat: 39.9342,
      centerLng: 116.4551,
      radiusMeters: 3000,
      industryKeyword: '口腔测试923',
    });
    createdCacheKeys.push(cacheKey);

    const svcOk = createMapLeadProspectService({
      db: pool!.db,
      redis: redis!,
      mapProvider: createMockMapProviderAdapter(),
      gridCache: createRedisMapGridCacheAdapter(redis!),
      entitlementPort: { getActivePlanCode: async () => 'TRIAL' },
      creditPrecheck: { assertSufficientPoints: async () => {} },
      leadDedupePort: {
        findExistingMatches: async () => ({
          matchedNormalizedPhones: new Set(),
          matchedNormalizedNames: new Set(),
        }),
      },
      leadIngestPort: { ingestLead: vi.fn(), importLeadsCsv: vi.fn() } as never,
      compliancePort: { checkText: async () => ({ passed: true }) },
      businessProfilePort: {
        getTenantProfileSummary: async () => ({
          industry: '口腔测试923',
          defaultCity: '北京',
          defaultDistrict: '三里屯',
          businessSummary: '本地口腔服务商',
        }),
        getStoreInfo: async () => ({
          id: ctx.storeId!,
          name: '测试门店',
          city: '北京',
          address: '朝阳区三里屯路19号',
          latitude: 39.9342,
          longitude: 116.4551,
        }),
      },
    });

    const r1 = await svcOk.searchProspects(ctx, { city: '北京', district: '三里屯', industryKeyword: '口腔测试923', radiusMeters: 3000 });
    expect(r1.kind).toBe('READY');
    const r2 = await svcOk.searchProspects(ctx, { city: '北京', district: '三里屯', industryKeyword: '口腔测试923', radiusMeters: 3000 });
    expect(r2.kind).toBe('READY');
    await expect(
      svcOk.searchProspects(ctx, { city: '北京', district: '三里屯', industryKeyword: '口腔测试923', radiusMeters: 3000 }),
    ).rejects.toThrow('体验版 2 次免费商圈首探已用完');
  });

  it('settleDesktopPoiReviews 异步回执结算幂等且推送 card/state_updated', async () => {
    const tenantId = IdFactory.tenant();
    createdTenantIds.push(tenantId);
    const storeId = IdFactory.store();
    const sessionId = IdFactory.session() as SessionId;
    const ctx: TenantContext = {
      traceId: IdFactory.trace() as TraceId,
      tenantId,
      storeId,
      userId: IdFactory.user() as UserId,
      role: 'tenant_owner',
    };
    const publishPoiRadarUpdated = vi.fn().mockResolvedValue(undefined);
    const radarSvc = createMapPoiRadarService({
      db: pool!.db,
      mapProvider: createMockMapProviderAdapter(),
      entitlementPort: { getActivePlanCode: async () => 'PRO' },
      creditPrecheck: { assertSufficientPoints: async () => {} },
      compliancePort: { checkText: async () => ({ passed: true }) },
      businessProfilePort: {
        getTenantProfileSummary: async () => ({
          industry: '口腔',
          defaultCity: '北京',
          defaultDistrict: '三里屯',
          businessSummary: '本地口腔诊所',
        }),
        getStoreInfo: async () => ({
          id: storeId,
          name: '灵枢口腔三里屯店',
          city: '北京',
          address: '朝阳区三里屯路19号',
          latitude: 39.9342,
          longitude: 116.4551,
        }),
      },
      desktopPoiScanPort: {
        dispatchReviewsScanIfEligible: async () => ({ dispatched: true, executionId: 'dexec_mock_923' }),
      },
      cardStateSyncPort: {
        publishLeadRadarImported: vi.fn(),
        publishPoiRadarUpdated,
      },
    });

    const runRes = await radarSvc.runStorePoiAuditAndRadar(ctx, {
      storeId,
      triggerSource: 'CHAT',
      sourceSessionId: sessionId,
    });
    expect(runRes.kind).toBe('READY');
    if (runRes.kind !== 'READY') return;
    expect(runRes.snapshot.enhancementStatus).toBe('PENDING');

    const compFp = runRes.snapshot.competitors[0]?.poiFingerprint ?? 'fp_1';
    const settle1 = await radarSvc.settleDesktopPoiReviews(ctx, {
      snapshotId: runRes.snapshot.id,
      status: 'COMPLETED',
      platform: 'dianping',
      result: {
        platform: 'dianping',
        items: [
          {
            poiFingerprint: compFp,
            found: true,
            rating: 4.1,
            reviewHighlights: ['环境不错'],
            negativeSnippets: ['周末排队时间太长，预约了还要等 40 分钟'],
          },
        ],
      },
    });
    expect(settle1).toEqual({ settled: true, enhancementStatus: 'COMPLETED' });
    expect(publishPoiRadarUpdated).toHaveBeenCalledTimes(1);

    // 重复投递幂等：不再重复推送
    const settle2 = await radarSvc.settleDesktopPoiReviews(ctx, {
      snapshotId: runRes.snapshot.id,
      status: 'COMPLETED',
      platform: 'dianping',
      result: { platform: 'dianping', items: [] },
    });
    expect(settle2).toEqual({ settled: true, enhancementStatus: 'COMPLETED' });
    expect(publishPoiRadarUpdated).toHaveBeenCalledTimes(1);

    // 验证：仅竞品 found=true、本店未命中时，自家 DIANPING 状态严禁被误判为 CONSISTENT（P0-3）
    const afterOnlyComp = await radarSvc.getLatestStoreRadar(ctx, storeId);
    const ownDianpingAfterComp = afterOnlyComp.latestSnapshot?.ownPoiItems.find((i) => i.platform === 'DIANPING');
    expect(ownDianpingAfterComp?.auditStatus).toBe('NOT_FOUND');
  });

  it('C 端雷达有缓存坐标时上游图商 503 绝不白扣配额（P0-3）', async () => {
    const tenantId = IdFactory.tenant();
    const storeId = IdFactory.store();
    createdTenantIds.push(tenantId);
    const ctx: TenantContext = {
      traceId: IdFactory.trace() as TraceId,
      tenantId,
      storeId,
      userId: IdFactory.user() as UserId,
      role: 'tenant_owner',
    };

    const failingProvider: MapProviderPort = {
      providerCode: 'AMAP',
      geocode: vi.fn().mockResolvedValue({ lat: 39.9342, lng: 116.4551 }),
      searchText: async () => {
        throw new MapProviderHttpError('AMAP', 503, 'upstream searchText 503');
      },
      searchAround: async () => {
        throw new MapProviderHttpError('AMAP', 503, 'upstream searchAround 503');
      },
    };

    const radarSvc = createMapPoiRadarService({
      db: pool!.db,
      mapProvider: failingProvider,
      entitlementPort: { getActivePlanCode: async () => 'TRIAL' },
      creditPrecheck: { assertSufficientPoints: async () => {} },
      compliancePort: { checkText: async () => ({ passed: true }) },
      businessProfilePort: {
        getTenantProfileSummary: async () => ({
          industry: '口腔',
          defaultCity: '北京',
          defaultDistrict: '三里屯',
          businessSummary: '本地口腔诊所',
        }),
        getStoreInfo: async () => ({
          id: storeId,
          name: '有缓存坐标门店',
          city: '北京',
          address: '朝阳区三里屯路19号',
          latitude: 39.9342,
          longitude: 116.4551,
        }),
      },
    });

    await expect(
      radarSvc.runStorePoiAuditAndRadar(ctx, { storeId, triggerSource: 'GEO_PANEL' }),
    ).rejects.toThrow('地图服务暂时不可用');

    // 验证 geocode 未调用且配额账本零白扣
    expect(failingProvider.geocode).not.toHaveBeenCalled();
    const ledger = await withTenantTransaction(pool!.db, tenantId, (tx) =>
      mapRadarRepository.lockOrCreateQuotaLedger(tx, tenantId, 'TRIAL_LIFETIME'),
    );
    expect(ledger.usedCount).toBe(0);
    expect(ledger.reservedCount).toBe(0);
  });

  it('settleDesktopPoiReviews 精准匹配本店 poiFingerprint 时才更新自家 DIANPING 为 CONSISTENT（P0-3）', async () => {
    const tenantId = IdFactory.tenant();
    const storeId = IdFactory.store();
    createdTenantIds.push(tenantId);
    const ctx: TenantContext = {
      traceId: IdFactory.trace() as TraceId,
      tenantId,
      storeId,
      userId: IdFactory.user() as UserId,
      role: 'tenant_owner',
    };
    const radarSvc = createMapPoiRadarService({
      db: pool!.db,
      mapProvider: createMockMapProviderAdapter(),
      entitlementPort: { getActivePlanCode: async () => 'PRO' },
      creditPrecheck: { assertSufficientPoints: async () => {} },
      compliancePort: { checkText: async () => ({ passed: true }) },
      businessProfilePort: {
        getTenantProfileSummary: async () => ({
          industry: '口腔',
          defaultCity: '北京',
          defaultDistrict: '三里屯',
          businessSummary: '本地口腔诊所',
        }),
        getStoreInfo: async () => ({
          id: storeId,
          name: '精准匹配口腔店',
          city: '北京',
          address: '朝阳区三里屯路88号',
          latitude: 39.9342,
          longitude: 116.4551,
        }),
      },
    });

    const runRes = await radarSvc.runStorePoiAuditAndRadar(ctx, {
      storeId,
      triggerSource: 'GEO_PANEL',
    });
    expect(runRes.kind).toBe('READY');
    if (runRes.kind !== 'READY') return;

    const ownFp = buildPoiFingerprint('北京', '精准匹配口腔店', '朝阳区三里屯路88号');
    await radarSvc.settleDesktopPoiReviews(ctx, {
      snapshotId: runRes.snapshot.id,
      status: 'COMPLETED',
      platform: 'dianping',
      result: {
        platform: 'dianping',
        items: [
          {
            poiFingerprint: ownFp,
            found: true,
            officialName: '精准匹配口腔店',
            address: '朝阳区三里屯路88号',
            rating: 4.8,
            reviewHighlights: ['服务细致'],
            negativeSnippets: [],
          },
        ],
      },
    });

    const afterOwnHit = await radarSvc.getLatestStoreRadar(ctx, storeId);
    const ownDianping = afterOwnHit.latestSnapshot?.ownPoiItems.find((i) => i.platform === 'DIANPING');
    expect(ownDianping?.auditStatus).toBe('CONSISTENT');
  });
});
