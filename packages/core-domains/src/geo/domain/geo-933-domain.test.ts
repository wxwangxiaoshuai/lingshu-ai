import { describe, expect, it } from 'vitest';
import { TENANT_INDUSTRIES } from '@lingshu/shared';
import {
  assertUrlMatchesSyndicateChannel,
  extractCanonicalContentKey,
  getGeoIndustryPlaybook,
  listGeoIndustryPlaybookCatalog,
  normalizeAnchorPublicUrlKey,
  renderPublicAnchorHtml,
  renderPublicDirectoryHtml,
  resolveEffectiveChannelWeights,
  toPublicPlaybookSummary,
} from '../index.js';

describe('933 T3: 声明式两级行业方案、SSR @type 打通与全平台内容 ID 等价归一化', () => {
  it('覆盖全部 8 大行业与 19 细分赛道，toPublicPlaybookSummary 严格剥离 schemaOrgType', () => {
    const catalog = listGeoIndustryPlaybookCatalog();
    expect(catalog).toHaveLength(TENANT_INDUSTRIES.length);

    const dental = getGeoIndustryPlaybook('beauty_health', 'dental');
    expect(dental.schemaOrgType).toBe('Dentist');
    expect(dental.templateCode).toBe('DENTAL_CLINIC');

    const summary = toPublicPlaybookSummary(dental);
    expect('schemaOrgType' in summary).toBe(false);
    expect(JSON.stringify(summary)).not.toContain('Dentist');
    expect(summary.industryLabel).toBe('美业丽人');
    expect(summary.subIndustryLabel).toBe('口腔医疗');

    // 未精调的 12 个细分赛道自动回退一级大类方案
    const hotpot = getGeoIndustryPlaybook('local_food', 'hotpot_bbq');
    expect(hotpot.templateCode).toBe('LOCAL_FOOD');
    expect(hotpot.schemaOrgType).toBe('Restaurant');
    expect(hotpot.subIndustry).toBe('hotpot_bbq');
  });

  it('三级信源回退链：细分样本≥20 → SUB_REALTIME；大类样本≥20 → INDUSTRY_REALTIME；否则 PRIOR_FALLBACK', () => {
    const playbook = getGeoIndustryPlaybook('beauty_health', 'dental');

    const r1 = resolveEffectiveChannelWeights({
      playbook,
      subRealtimeRows: [{ channel: 'XIAOHONGSHU', citationCount: 22, weightedRankScore: 2200 }],
      industryRealtimeRows: [{ channel: 'ZHIHU', citationCount: 50, weightedRankScore: 5000 }],
    });
    expect(r1.effectiveTier).toBe('SUB_REALTIME');
    expect(r1.weights.XIAOHONGSHU).toBe(1);

    const r2 = resolveEffectiveChannelWeights({
      playbook,
      subRealtimeRows: [{ channel: 'XIAOHONGSHU', citationCount: 5, weightedRankScore: 500 }],
      industryRealtimeRows: [{ channel: 'ZHIHU', citationCount: 25, weightedRankScore: 2500 }],
    });
    expect(r2.effectiveTier).toBe('INDUSTRY_REALTIME');
    expect(r2.weights.ZHIHU).toBe(1);

    const r3 = resolveEffectiveChannelWeights({
      playbook,
      subRealtimeRows: [],
      industryRealtimeRows: [{ channel: 'ZHIHU', citationCount: 10, weightedRankScore: 1000 }],
    });
    expect(r3.effectiveTier).toBe('PRIOR_FALLBACK');
    expect(r3.weights).toEqual(playbook.channelPriors);
  });

  it('SSR 渲染打通 Playbook.schemaOrgType 且 /directory 零英文裸枚举', () => {
    const html = renderPublicAnchorHtml({
      anchorPageId: 'gap_1234',
      publicBaseUrl: 'https://p.lingshu.ai',
      tenantSlug: 'dental-demo',
      storeSlug: null,
      templateCode: 'LOCAL_STORE',
      industryCode: 'beauty_health',
      subIndustryCode: 'dental',
      robotsMeta: 'index,follow',
      snapshot: { storeName: '春熙口腔诊所', city: '成都', mainBusiness: '种植牙与隐形矫正' },
      leadApiUrl: 'https://p.lingshu.ai/api/v1/public/geo/leads',
    });
    expect(html).toContain('"@type":"Dentist"');

    const dirHtml = renderPublicDirectoryHtml(
      'https://p.lingshu.ai',
      [
        {
          tenantSlug: 'dental-demo',
          storeSlug: null,
          city: '成都',
          industryCode: 'beauty_health',
          subIndustryCode: 'dental',
          displayName: '春熙口腔诊所',
        },
      ],
      { industryCode: 'beauty_health', subIndustryCode: 'dental' },
    );
    expect(dirHtml).toContain('美业丽人 · 口腔医疗');
    expect(dirHtml).not.toContain('认证服务商');
  });

  it('TC-08: 全 7 平台内容 ID 等价归一化与防碰撞、人工补填域名校验', () => {
    // 小红书 explore 与 discovery/item 等价
    expect(extractCanonicalContentKey('https://www.xiaohongshu.com/explore/66a1b2c3d4e5f60718293a4b')).toBe(
      'xhs:66a1b2c3d4e5f60718293a4b',
    );
    expect(
      extractCanonicalContentKey('https://www.xiaohongshu.com/discovery/item/66a1b2c3d4e5f60718293a4b?xsec_token=xyz'),
    ).toBe('xhs:66a1b2c3d4e5f60718293a4b');

    // 头条 article 与移动端短链 m.toutiao.com/is/ 等价
    expect(extractCanonicalContentKey('https://www.toutiao.com/article/7389123456789012345/')).toBe(
      'toutiao:7389123456789012345',
    );
    expect(extractCanonicalContentKey('https://m.toutiao.com/is/7389123456789012345/')).toBe(
      'toutiao:7389123456789012345',
    );

    // 抖音 note 与 iesdouyin share/note 等价
    expect(extractCanonicalContentKey('https://www.douyin.com/note/7390123456789012345')).toBe(
      'douyin:7390123456789012345',
    );
    expect(extractCanonicalContentKey('https://www.iesdouyin.com/share/note/7390123456789012345')).toBe(
      'douyin:7390123456789012345',
    );

    // 百家号精准提取 ?id= 且首页返回 null 防碰撞
    expect(extractCanonicalContentKey('https://baijiahao.baidu.com/s?id=1801234567890123456&wfr=spider')).toBe(
      'baijiahao:1801234567890123456',
    );
    expect(extractCanonicalContentKey('https://baijiahao.baidu.com/s?id=9999999999999999999')).toBe(
      'baijiahao:9999999999999999999',
    );
    expect(extractCanonicalContentKey('https://baijiahao.baidu.com/s')).toBeNull();

    // 微信公众号区分长链与短链，首页返回 null
    expect(
      extractCanonicalContentKey('https://mp.weixin.qq.com/s?__biz=MzA1NTY2&mid=2650123456&idx=1&sn=abc'),
    ).toBe('wxmp:MzA1NTY2:2650123456:1');
    expect(extractCanonicalContentKey('https://mp.weixin.qq.com/s/AbCdEfGhIjKlMnOpQr')).toBe(
      'wxmp:s:AbCdEfGhIjKlMnOpQr',
    );
    expect(extractCanonicalContentKey('https://mp.weixin.qq.com/s')).toBeNull();

    // 搜狐与知乎
    expect(extractCanonicalContentKey('https://www.sohu.com/a/812345678_123456')).toBe('sohu:812345678_123456');
    expect(extractCanonicalContentKey('https://zhuanlan.zhihu.com/p/678901234')).toBe('zhihu:p:678901234');

    // 人工补填域名校验
    expect(assertUrlMatchesSyndicateChannel('DOUYIN_IMAGETEXT', 'https://www.iesdouyin.com/share/note/7390123456789012345')).toBe(
      'douyin:7390123456789012345',
    );
    expect(() => assertUrlMatchesSyndicateChannel('DOUYIN_IMAGETEXT', 'https://zhuanlan.zhihu.com/p/678901234')).toThrow();
    expect(() => assertUrlMatchesSyndicateChannel('DOUYIN_IMAGETEXT', 'https://www.douyin.com/')).toThrow();

    // 名片页公开 URL 归一化
    expect(normalizeAnchorPublicUrlKey('https://p.lingshu.ai/dental-a?from=doubao')).toBe('p.lingshu.ai/dental-a');
  });
});
