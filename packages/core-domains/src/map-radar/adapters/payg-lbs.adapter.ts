import { MapProviderHttpError, type MapProviderPort, type NormalizedPoiRecord } from '../ports.js';

interface PaygPoiItem {
  readonly id?: string;
  readonly name?: string;
  readonly city?: string;
  readonly district?: string;
  readonly address?: string;
  readonly lat?: number;
  readonly lng?: number;
  readonly phone?: string | null;
  readonly category?: string;
  readonly rating?: number | null;
  readonly businessHours?: string | null;
}

/** 合规按量第三方 LBS 网关适配器（冷启动期零固定年费门槛） */
export function createPaygLbsProviderAdapter(config: {
  readonly endpoint: string;
  readonly appCode: string;
}): MapProviderPort {
  const endpoint = config.endpoint.replace(/\/+$/, '');

  async function postJson<T>(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    const res = await fetch(`${endpoint}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `APPCODE ${config.appCode}`,
      },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      throw new MapProviderHttpError('PAYG_LBS', res.status, `按量 LBS 网关返回 HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  }

  function mapItems(items: readonly PaygPoiItem[], fallbackCity: string): NormalizedPoiRecord[] {
    const out: NormalizedPoiRecord[] = [];
    for (const item of items) {
      if (!item.name || typeof item.lat !== 'number' || typeof item.lng !== 'number') continue;
      out.push({
        providerCode: 'PAYG_LBS',
        providerPoiId: item.id || `${item.name}_${item.lat}_${item.lng}`,
        name: item.name.trim(),
        city: item.city?.trim() || fallbackCity,
        district: item.district?.trim() || '',
        address: item.address?.trim() || '',
        lat: item.lat,
        lng: item.lng,
        publicPhone: item.phone?.trim() || null,
        category: item.category?.trim() || '',
        rating: typeof item.rating === 'number' ? item.rating : null,
        businessHours: item.businessHours?.trim() || null,
      });
    }
    return out;
  }

  return {
    providerCode: 'PAYG_LBS',

    async geocode(input, signal) {
      const res = await postJson<{ lat?: number; lng?: number }>('/geocode', input, signal);
      if (typeof res.lat !== 'number' || typeof res.lng !== 'number') return null;
      return { lat: res.lat, lng: res.lng };
    },

    async searchAround(input, signal) {
      const res = await postJson<{ items?: PaygPoiItem[] }>('/place/around', input, signal);
      return mapItems(res.items ?? [], input.city);
    },

    async searchText(input, signal) {
      const res = await postJson<{ items?: PaygPoiItem[] }>('/place/text', input, signal);
      return mapItems(res.items ?? [], input.city);
    },
  };
}
