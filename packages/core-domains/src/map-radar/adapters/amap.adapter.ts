import { MapProviderHttpError, type MapProviderPort, type NormalizedPoiRecord } from '../ports.js';

interface AmapPoiRaw {
  readonly id?: string;
  readonly name?: string;
  readonly cityname?: string;
  readonly adname?: string;
  readonly address?: string | string[];
  readonly location?: string;
  readonly tel?: string | string[];
  readonly type?: string;
  readonly biz_ext?: { readonly rating?: string | string[]; readonly open_time?: string };
}

function normalizeAmapField(val: string | string[] | undefined): string {
  if (typeof val === 'string') return val.trim();
  if (Array.isArray(val) && typeof val[0] === 'string') return val[0].trim();
  return '';
}

function parseAmapLocation(loc: string | undefined): { lat: number; lng: number } | null {
  if (!loc) return null;
  const [lngStr, latStr] = loc.split(',');
  const lng = Number(lngStr);
  const lat = Number(latStr);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng };
}

function toNormalizedRecord(raw: AmapPoiRaw, fallbackCity: string): NormalizedPoiRecord | null {
  const loc = parseAmapLocation(raw.location);
  const name = raw.name?.trim();
  if (!loc || !name) return null;
  const telRaw = normalizeAmapField(raw.tel).split(';')[0]?.trim() || null;
  const ratingStr = normalizeAmapField(raw.biz_ext?.rating);
  const ratingNum = ratingStr ? Number(ratingStr) : NaN;
  return {
    providerCode: 'AMAP',
    providerPoiId: raw.id?.trim() || `${name}_${loc.lat}_${loc.lng}`,
    name,
    city: raw.cityname?.trim() || fallbackCity,
    district: raw.adname?.trim() || '',
    address: normalizeAmapField(raw.address),
    lat: loc.lat,
    lng: loc.lng,
    publicPhone: telRaw,
    category: raw.type?.trim() || '',
    rating: Number.isFinite(ratingNum) ? ratingNum : null,
    businessHours: raw.biz_ext?.open_time?.trim() || null,
  };
}

/** 高德开放平台 Web API 适配器（坐标系原生 GCJ-02） */
export function createAmapProviderAdapter(config: {
  readonly apiKey: string;
  readonly baseUrl?: string;
}): MapProviderPort {
  const baseUrl = (config.baseUrl ?? 'https://restapi.amap.com').replace(/\/+$/, '');

  async function requestJson<T>(path: string, params: Record<string, string>, signal?: AbortSignal): Promise<T> {
    const qs = new URLSearchParams({ ...params, key: config.apiKey, output: 'JSON' });
    const res = await fetch(`${baseUrl}${path}?${qs.toString()}`, { signal });
    if (!res.ok) {
      throw new MapProviderHttpError('AMAP', res.status, `高德地图接口返回 HTTP ${res.status}`);
    }
    const data = (await res.json()) as { status?: string; info?: string; infocode?: string } & T;
    if (data.status !== '1') {
      const status = data.infocode === '10003' || data.infocode === '10021' ? 429 : 502;
      throw new MapProviderHttpError('AMAP', status, `高德地图业务错误：${data.info ?? 'unknown'}`);
    }
    return data;
  }

  return {
    providerCode: 'AMAP',

    async geocode(input, signal) {
      const data = await requestJson<{ geocodes?: Array<{ location?: string }> }>(
        '/v3/geocode/geo',
        { address: input.address, ...(input.city ? { city: input.city } : {}) },
        signal,
      );
      return parseAmapLocation(data.geocodes?.[0]?.location);
    },

    async searchAround(input, signal) {
      const data = await requestJson<{ pois?: AmapPoiRaw[] }>(
        '/v3/place/around',
        {
          location: `${input.lng},${input.lat}`,
          keywords: input.keyword,
          radius: String(Math.min(50_000, Math.max(100, input.radiusMeters))),
          city: input.city,
          offset: String(Math.min(50, Math.max(1, input.limit))),
          page: '1',
          extensions: 'all',
        },
        signal,
      );
      return (data.pois ?? [])
        .map((p) => toNormalizedRecord(p, input.city))
        .filter((r): r is NormalizedPoiRecord => r !== null);
    },

    async searchText(input, signal) {
      const data = await requestJson<{ pois?: AmapPoiRaw[] }>(
        '/v3/place/text',
        {
          keywords: input.keyword,
          city: input.city,
          citylimit: 'true',
          offset: String(Math.min(50, Math.max(1, input.limit))),
          page: '1',
          extensions: 'all',
        },
        signal,
      );
      return (data.pois ?? [])
        .map((p) => toNormalizedRecord(p, input.city))
        .filter((r): r is NormalizedPoiRecord => r !== null);
    },
  };
}
