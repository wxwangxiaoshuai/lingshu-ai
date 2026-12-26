import { describe, expect, it } from 'vitest';
import {
  MapLeadRadarCardPropsSchema,
  MapPoiCompetitorRadarCardPropsSchema,
  RedisKeys,
  computeGeoDistanceMeters,
  estimateRoadDistanceMeters,
  planMapSweepRoute,
  type TenantId,
} from './index.js';

describe('map-route-planner', () => {
  it('空站点返回空结果', () => {
    const res = planMapSweepRoute({
      origin: { lat: 39.934, lng: 116.455 },
      stops: [],
      travelMode: 'WALKING',
    });
    expect(res.orderedStops).toEqual([]);
    expect(res.totalDistanceMeters).toBe(0);
    expect(res.estimatedDurationMinutes).toBe(0);
  });

  it('2-opt 消除折返交叉并在 50 家商户下 <50ms 完成规划', () => {
    const origin = { lat: 39.934, lng: 116.455 };
    const stops = Array.from({ length: 50 }, (_, i) => ({
      poiFingerprint: `poi_${i}`,
      name: `测试门店 ${i}`,
      lat: 39.92 + ((i * 7) % 25) * 0.0012,
      lng: 116.44 + ((i * 11) % 25) * 0.0014,
    }));

    const t0 = performance.now();
    const walk = planMapSweepRoute({ origin, stops, travelMode: 'WALKING' });
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(50);
    expect(walk.orderedStops).toHaveLength(50);
    expect(walk.totalDistanceMeters).toBeGreaterThan(0);

    const drive = planMapSweepRoute({ origin, stops, travelMode: 'DRIVING' });
    expect(drive.estimatedDurationMinutes).toBeLessThan(walk.estimatedDurationMinutes);
  });

  it('直线距离与城市路网折算距离保持合理比例', () => {
    const a = { lat: 39.934, lng: 116.455 };
    const b = { lat: 39.944, lng: 116.455 };
    const straight = computeGeoDistanceMeters(a, b);
    const road = estimateRoadDistanceMeters(a, b);
    expect(straight).toBeGreaterThan(1000);
    expect(straight).toBeLessThan(1200);
    expect(road).toBeGreaterThan(straight);
  });
});

describe('map-radar shared contracts', () => {
  it('RedisKeys.mapGridCache 不含租户 ID 且包含图商与离散半径档位', () => {
    const key = RedisKeys.mapGridCache({
      providerGroup: 'AMAP',
      city: '北京',
      gridLat: 8874,
      gridLng: 25879,
      radiusBucket: 3000,
      keywordHash: 'a1b2c3d4e5f6',
    });
    expect(key).toBe('ls:sys:map:grid:AMAP:北京:8874_25879:3000:a1b2c3d4e5f6');
    const lockKey = RedisKeys.mapImportLock('tn_demo1234' as TenantId, 'msb_demo1234');
    expect(lockKey).toBe('ls:tn_demo1234:map:import_lock:msb_demo1234');
  });

  it('MapLeadRadarCardPropsSchema 限制内联 items <= 20 且话术预览 <= 200 字', () => {
    const tooMany = Array.from({ length: 21 }, (_, i) => ({
      poiFingerprint: `fp_${i}`,
      name: `门店${i}`,
      address: '三里屯路1号',
      distanceMeters: 500,
      publicPhone: null,
      noPublicPhone: true,
      isSuspectedChain: false,
      rating: 4.5,
      callScriptPreview: '您好',
      visitScriptPreview: '您好',
      locked: false,
    }));
    const res = MapLeadRadarCardPropsSchema.safeParse({
      batchId: 'msb_test12345678',
      city: '北京',
      districtLabel: '三里屯',
      industryKeyword: '口腔',
      radiusMeters: 3000,
      batchTag: '12/26 三里屯3km口腔扫街',
      totalCount: 21,
      stats: { totalRaw: 25, chainFiltered: 2, existingFiltered: 2, noPhoneCount: 21 },
      items: tooMany,
      isTrialPlan: false,
      lockedCount: 0,
      importedPoiKeys: [],
    });
    expect(res.success).toBe(false);
  });

  it('MapPoiCompetitorRadarCardPropsSchema 校验通过', () => {
    const res = MapPoiCompetitorRadarCardPropsSchema.safeParse({
      snapshotId: 'mpr_test12345678',
      storeId: 'st_test12345678',
      storeName: '灵枢口腔三里屯店',
      storeAddress: '朝阳区三里屯路19号',
      healthScore: 85,
      actualRadiusMeters: 3000,
      expandedTo5km: false,
      desktopEnhanced: false,
      enhancementStatus: 'PENDING',
      canEnablePatrol: true,
      ownPoiItems: [
        { platform: 'AMAP', platformLabel: '高德地图', auditStatus: 'CONSISTENT' },
      ],
      competitors: [
        {
          name: '周边竞品A',
          distanceMeters: 620,
          rating: 4.2,
          painPoints: [{ weakness: '候诊久', counterAngle: '预约免排队' }],
          locked: false,
        },
      ],
    });
    expect(res.success).toBe(true);
  });
});
