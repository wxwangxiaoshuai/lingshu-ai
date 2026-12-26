import { MapProviderHttpError, type MapProviderPort, type NormalizedPoiRecord } from '../ports.js';

const X_PI = (Math.PI * 3000.0) / 180.0;

/** 百度 BD-09 坐标转 GCJ-02，确保全系统经纬度坐标系唯一统一 */
export function bd09ToGcj02(bdLat: number, bdLng: number): { readonly lat: number; readonly lng: number } {
  const x = bdLng - 0.0065;
  const y = bdLat - 0.006;
  const z = Math.sqrt(x * x + y * y) - 0.00002 * Math.sin(y * X_PI);
  const theta = Math.atan2(y, x) - 0.000003 * Math.cos(x * X_PI);
  return {
    lng: Number((z * Math.cos(theta)).toFixed(6)),
    lat: Number((z * Math.sin(theta)).toFixed(6)),
  };
}

interface BaiduPoiRaw {
  readonly uid?: string;
  readonly name?: string;
  readonly city?: string;
  readonly area?: string;
  readonly address?: string;
  readonly location?: { readonly lat?: number; readonly lng?: number };
  readonly telephone?: string;
  readonly detail_info?: {
    readonly tag?: string;
    readonly overall_rating?: string;
    readonly shop_hours?: string;
  };
}

function toNormalizedRecord(raw: BaiduPoiRaw, fallbackCity: string): NormalizedPoiRecord | null {
  const lat = raw.location?.lat;
  const lng = raw.location?.lng;
  const name = raw.name?.trim();
  if (typeof lat !== 'number' || typeof lng !== 'number' || !name) return null;
  const gcj = bd09ToGcj02(lat, lng);
  const ratingNum = raw.detail_info?.overall_rating ? Number(raw.detail_info.overall_rating) : NaN;
  return {
    providerCode: 'BAIDU_MAP',
    providerPoiId: raw.uid?.trim() || `${name}_${gcj.lat}_${gcj.lng}`,
    name,
    city: raw.city?.trim() || fallbackCity,
    district: raw.area?.trim() || '',
    address: raw.address?.trim() || '',
    lat: gcj.lat,
    lng: gcj.lng,
    publicPhone: raw.telephone?.split(',')[0]?.trim() || null,
    category: raw.detail_info?.tag?.trim() || '',
    rating: Number.isFinite(ratingNum) ? ratingNum : null,
    businessHours: raw.detail_info?.shop_hours?.trim() || null,
  };
}

/** 百度地图服务端 Place API v2 适配器（自动将 BD-09 归一化为 GCJ-02） */
export function createBaiduMapProviderAdapter(config: {
  readonly ak: string;
  readonly baseUrl?: string;
}): MapProviderPort {
  const baseUrl = (config.baseUrl ?? 'https://api.map.baidu.com').replace(/\/+$/, '');

  async function requestJson<T>(path: string, params: Record<string, string>, signal?: AbortSignal): Promise<T> {
    const qs = new URLSearchParams({ ...params, ak: config.ak, output: 'json' });
    const res = await fetch(`${baseUrl}${path}?${qs.toString()}`, { signal });
    if (!res.ok) {
      throw new MapProviderHttpError('BAIDU_MAP', res.status, `百度地图接口返回 HTTP ${res.status}`);
    }
    const data = (await res.json()) as { status?: number; message?: string } & T;
    if (data.status !== 0) {
      const httpStatus = data.status === 302 || data.status === 401 ? 429 : 502;
      throw new MapProviderHttpError('BAIDU_MAP', httpStatus, `百度地图业务错误：${data.message ?? data.status}`);
    }
    return data;
  }

  return {
    providerCode: 'BAIDU_MAP',

    async geocode(input, signal) {
      const data = await requestJson<{ result?: { location?: { lat?: number; lng?: number } } }>(
        '/geocoding/v3/',
        { address: input.address, ...(input.city ? { city: input.city } : {}) },
        signal,
      );
      const loc = data.result?.location;
      if (typeof loc?.lat !== 'number' || typeof loc?.lng !== 'number') return null;
      return bd09ToGcj02(loc.lat, loc.lng);
    },

    async searchAround(input, signal) {
      const data = await requestJson<{ results?: BaiduPoiRaw[] }>(
        '/place/v2/search',
        {
          query: input.keyword,
          location: `${input.lat},${input.lng}`,
          radius: String(Math.min(50_000, Math.max(100, input.radiusMeters))),
          coord_type: '2', // GCJ-02 入参
          page_size: String(Math.min(20, Math.max(1, input.limit))),
          scope: '2',
        },
        signal,
      );
      return (data.results ?? [])
        .map((p) => toNormalizedRecord(p, input.city))
        .filter((r): r is NormalizedPoiRecord => r !== null);
    },

    async searchText(input, signal) {
      const data = await requestJson<{ results?: BaiduPoiRaw[] }>(
        '/place/v2/search',
        {
          query: input.keyword,
          region: input.city,
          city_limit: 'true',
          page_size: String(Math.min(20, Math.max(1, input.limit))),
          scope: '2',
        },
        signal,
      );
      return (data.results ?? [])
        .map((p) => toNormalizedRecord(p, input.city))
        .filter((r): r is NormalizedPoiRecord => r !== null);
    },
  };
}
