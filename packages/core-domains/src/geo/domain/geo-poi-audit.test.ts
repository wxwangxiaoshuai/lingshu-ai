import { describe, expect, it } from 'vitest';
import { buildPoiSearchQuery, decidePoiAudit, pickBestPoiHit } from './geo-poi-audit.js';

const facts = {
  storeName: '飞扬美发有限责任公司（总店）',
  city: '成都',
  address: '锦江区春熙路88号',
  contactPhone: '028-88886666',
  businessHours: '10:00-22:00',
};

describe('GEO 地图公开信息比对', () => {
  it('检索词带上城市、店名和平台', () => {
    expect(buildPoiSearchQuery('AMAP', facts)).toContain('成都');
    expect(buildPoiSearchQuery('AMAP', facts)).toContain('高德地图');
  });

  it('优先选用对应平台且地址接近的结果', () => {
    const hit = pickBestPoiHit('DIANPING', [
      { title: '其他美发店', url: 'https://www.dianping.com/shop/1', siteName: '大众点评', snippet: '成都' },
      { title: '飞扬美发有限责任公司（总店）', url: 'https://www.dianping.com/shop/2', siteName: '大众点评', snippet: '成都锦江区春熙路88号 028-88886666' },
    ], facts);
    expect(hit?.url).toContain('/shop/2');
  });

  it('公开结果找不到店名时记为未找到', () => {
    const decision = decidePoiAudit(facts, null);
    expect(decision.auditStatus).toBe('NOT_FOUND');
    expect(decision.fixCopyPack).toContain('锦江区春熙路88号');
  });

  it('地址或电话不一致时列出差异', () => {
    const decision = decidePoiAudit(facts, {
      title: '飞扬美发有限责任公司（总店）',
      url: 'https://www.amap.com/place/1',
      siteName: '高德地图',
      snippet: '成都市武侯区人民南路1号 028-11112222 10:00-22:00',
    });
    expect(decision.auditStatus).toBe('MISMATCH');
    expect(decision.diffItemsJson.map((item) => item.field)).toEqual(expect.arrayContaining(['详细地址', '联系电话']));
  });

  it('摘要含完整门牌号时不因地址抽取截断误判冲突', () => {
    const decision = decidePoiAudit(
      { ...facts, storeName: '春熙总院', address: '锦江区春熙路 18 号' },
      {
        title: '春熙总院',
        url: 'https://www.amap.com/place/1',
        siteName: '高德地图',
        snippet: '成都锦江区春熙路 18 号',
      },
    );
    expect(decision.auditStatus).toBe('CONSISTENT');
  });

  it('公开摘要与本店资料一致时记为已一致', () => {
    const decision = decidePoiAudit(facts, {
      title: '飞扬美发',
      url: 'https://www.amap.com/place/1',
      siteName: '高德地图',
      snippet: '成都锦江区春熙路88号 028-88886666 10:00-22:00',
    });
    expect(decision.auditStatus).toBe('CONSISTENT');
    expect(decision.diffItemsJson).toEqual([]);
  });
});
