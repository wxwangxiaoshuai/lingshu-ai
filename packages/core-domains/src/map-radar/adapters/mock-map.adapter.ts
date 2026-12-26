import type { MapProviderPort, NormalizedPoiRecord } from '../ports.js';

/**
 * 开发/测试确定性模拟地图适配器（生产环境严禁启用，由工厂 Fail-Fast 拦截）
 * 输出稳定可控的实体门店样本（包含有公开电话、无公开电话与强连锁样本，便于本地联调与自动化测试）
 */
export function createMockMapProviderAdapter(): MapProviderPort {
  return {
    providerCode: 'AMAP',

    async geocode(input) {
      if (input.city?.includes('上海') || input.address.includes('上海')) {
        return { lat: 31.2304, lng: 121.4737 };
      }
      return { lat: 39.9342, lng: 116.4551 };
    },

    async searchAround(input) {
      const kw = input.keyword.trim() || '门店';
      const city = input.city.trim() || '北京';
      const baseLat = input.lat;
      const baseLng = input.lng;

      const samples: NormalizedPoiRecord[] = [
        {
          providerCode: 'AMAP',
          providerPoiId: `mock_poi_1_${kw}`,
          name: `悦美${kw}诊所（旗舰店）`,
          city,
          district: '核心商圈',
          address: `${city}核心商圈兴盛路 18 号`,
          lat: Number((baseLat + 0.0021).toFixed(6)),
          lng: Number((baseLng + 0.0018).toFixed(6)),
          publicPhone: '010-85231001',
          category: kw,
          rating: 4.8,
          businessHours: '09:00-20:00',
        },
        {
          providerCode: 'AMAP',
          providerPoiId: `mock_poi_2_${kw}`,
          name: `康健${kw}工作室`,
          city,
          district: '核心商圈',
          address: `${city}核心商圈工体北路 66 号`,
          lat: Number((baseLat + 0.0042).toFixed(6)),
          lng: Number((baseLng - 0.0022).toFixed(6)),
          publicPhone: '010-85231002',
          category: kw,
          rating: 4.5,
          businessHours: '09:30-19:30',
        },
        {
          providerCode: 'AMAP',
          providerPoiId: `mock_poi_3_${kw}`,
          name: `明德${kw}中心`,
          city,
          district: '核心商圈',
          address: `${city}核心商圈幸福二村 9 号楼底商`,
          lat: Number((baseLat - 0.0031).toFixed(6)),
          lng: Number((baseLng + 0.0035).toFixed(6)),
          publicPhone: null, // 无公开电话 · 适合顺路登门
          category: kw,
          rating: 4.3,
          businessHours: '10:00-21:00',
        },
        {
          providerCode: 'AMAP',
          providerPoiId: `mock_poi_4_${kw}`,
          name: `星辰${kw}生活馆`,
          city,
          district: '核心商圈',
          address: `${city}核心商圈东大桥路 12 号`,
          lat: Number((baseLat + 0.0065).toFixed(6)),
          lng: Number((baseLng + 0.0041).toFixed(6)),
          publicPhone: '010-85231004',
          category: kw,
          rating: 4.6,
          businessHours: '09:00-21:00',
        },
        {
          providerCode: 'AMAP',
          providerPoiId: `mock_poi_5_${kw}`,
          name: `瑞尔齿科（三里屯分院）`,
          city,
          district: '核心商圈',
          address: `${city}核心商圈太古里南区 S6`,
          lat: Number((baseLat + 0.0012).toFixed(6)),
          lng: Number((baseLng - 0.0011).toFixed(6)),
          publicPhone: '010-85231005',
          category: kw,
          rating: 4.9,
          businessHours: '09:00-18:00',
        },
      ];

      return samples.slice(0, input.limit);
    },

    async searchText(input) {
      return this.searchAround({
        city: input.city,
        lat: 39.9342,
        lng: 116.4551,
        radiusMeters: 3000,
        keyword: input.keyword,
        limit: input.limit,
      });
    },
  };
}
