import { describe, expect, it, vi } from 'vitest';
import { IdFactory, type StoreId, type TenantContext, type TraceId, type UserId } from '@lingshu/shared';
import { createSysMapPack } from './sys-map.pack.js';

describe('sys-map capability pack', () => {
  const ctx: TenantContext = {
    traceId: IdFactory.trace() as TraceId,
    tenantId: IdFactory.tenant(),
    storeId: IdFactory.store() as StoreId,
    userId: IdFactory.user() as UserId,
    role: 'tenant_owner',
  };

  it('注册 3 个原子工具且 map_prospect_inspect_store 严格拒绝批量数组入参', () => {
    const pack = createSysMapPack({});
    expect(pack.packCode).toBe('sys_map');
    const names = pack.tools.map((t) => t.name);
    expect(names).toEqual(['map_prospect_search', 'map_prospect_inspect_store', 'map_poi_competitor_radar']);

    const inspectTool = pack.tools.find((t) => t.name === 'map_prospect_inspect_store')!;
    const badBatch = inspectTool.parameters.safeParse({
      batchId: 'msb_demo123456',
      poiFingerprints: ['fp1', 'fp2'],
    });
    expect(badBatch.success).toBe(false);
  });

  it('map_prospect_search 成功时吐出 map_lead_radar A2UI 卡片', async () => {
    const batchId = IdFactory.mapSearchBatch();
    const pack = createSysMapPack({
      prospectService: {
        searchProspects: vi.fn().mockResolvedValue({
          kind: 'READY',
          quotaConsumed: true,
          batchId,
          cardProps: {
            batchId,
            city: '北京',
            districtLabel: '三里屯',
            industryKeyword: '口腔',
            radiusMeters: 3000,
            batchTag: '12/26 三里屯3km口腔扫街',
            totalCount: 2,
            stats: { totalRaw: 4, chainFiltered: 1, existingFiltered: 1, noPhoneCount: 1 },
            items: [],
            isTrialPlan: false,
            lockedCount: 0,
            importedPoiKeys: [],
          },
        }),
      } as never,
    });

    const tool = pack.tools.find((t) => t.name === 'map_prospect_search')!;
    const res = (await tool.execute(
      ctx,
      { city: '北京', district: '三里屯', industryKeyword: '口腔' },
      new AbortController().signal,
    )) as {
      data: { ok: boolean; batchId: string; summary: string };
      __a2uiSurfaces?: unknown[];
    };
    expect(res.data.ok).toBe(true);
    expect(res.__a2uiSurfaces).toHaveLength(1);
  });
});
