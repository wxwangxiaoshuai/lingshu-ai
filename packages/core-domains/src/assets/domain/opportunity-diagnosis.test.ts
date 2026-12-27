import { describe, expect, it } from 'vitest';
import { IdFactory } from '@lingshu/shared';
import { diagnoseAssetGrowthOpportunities } from './opportunity-diagnosis.js';

describe('922 商业机会确定性诊断引擎（纯函数）', () => {
  it('严格过滤 BLOCKED 与 UNCHECKED 素材，绝不推荐违规项', () => {
    const blockedId = IdFactory.asset();
    const uncheckedId = IdFactory.asset();
    const res = diagnoseAssetGrowthOpportunities(
      [
        { assetId: blockedId, mediaType: 'VIDEO', shotRole: 'HOOK', light: 'BLOCKED', semanticTags: ['门头'], tags: [] },
        { assetId: uncheckedId, mediaType: 'IMAGE', shotRole: 'DEMO', light: 'UNCHECKED', semanticTags: ['招牌'], tags: [] },
      ],
      { missingAnchorSlots: ['STORE_ENV'], geoEnabled: true, viralEnabled: true, wecomBound: true },
    );
    expect(res).toEqual([]);
  });

  it('同时满足三种机会时按优先级仅输出 Top 2（GEO 锚点 > 同城追爆 > 企微朋友圈）', () => {
    const a1 = IdFactory.asset();
    const a2 = IdFactory.asset();
    const res = diagnoseAssetGrowthOpportunities(
      [
        { assetId: a1, mediaType: 'IMAGE', shotRole: 'GENERAL', light: 'PASS', semanticTags: ['门店环境'], tags: [] },
        { assetId: a2, mediaType: 'VIDEO', shotRole: 'HOOK', light: 'PASS', semanticTags: ['出餐演示'], tags: [] },
      ],
      { missingAnchorSlots: ['STORE_ENV'], geoEnabled: true, viralEnabled: true, wecomBound: true },
    );
    expect(res).toHaveLength(2);
    expect(res[0]!.type).toBe('GEO_ANCHOR_GAP');
    expect(res[0]!.matchedAssetIds).toEqual([a1]);
    expect(res[1]!.type).toBe('VIRAL_CONTENT_READY');
    expect(res[1]!.matchedAssetIds).toEqual([a2]);
  });

  it('无 GEO 缺口且非视频/高潜镜头时，若已绑企微则命中 WECOM_MOMENTS_READY', () => {
    const a1 = IdFactory.asset();
    const res = diagnoseAssetGrowthOpportunities(
      [{ assetId: a1, mediaType: 'IMAGE', shotRole: 'GENERAL', light: 'PASS', semanticTags: ['日常'], tags: ['新品'] }],
      { missingAnchorSlots: [], geoEnabled: true, viralEnabled: true, wecomBound: true },
    );
    expect(res).toHaveLength(1);
    expect(res[0]!.type).toBe('WECOM_MOMENTS_READY');
    expect(res[0]!.draftPrompt).toContain(a1);
  });
});
