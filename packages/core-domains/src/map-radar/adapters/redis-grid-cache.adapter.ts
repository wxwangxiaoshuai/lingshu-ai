import type { RedisHandle } from '@lingshu/redis';
import type { MapGridCachePort, NormalizedPoiRecord } from '../ports.js';

type RedisLike = RedisHandle['client'];

/**
 * 平台级 24h 脱敏地图网格共享缓存适配器
 * 硬约束：写入前经白名单剥离，严禁混入 tenantId、944 线索态或定制话术
 */
function sanitizeRecordForSharedCache(rec: NormalizedPoiRecord): NormalizedPoiRecord {
  return {
    providerCode: rec.providerCode,
    providerPoiId: rec.providerPoiId,
    name: rec.name,
    city: rec.city,
    district: rec.district,
    address: rec.address,
    lat: rec.lat,
    lng: rec.lng,
    publicPhone: rec.publicPhone,
    category: rec.category,
    rating: rec.rating,
    businessHours: rec.businessHours,
  };
}

export function createRedisMapGridCacheAdapter(redis: RedisLike): MapGridCachePort {
  return {
    async get(key) {
      const raw = await redis.get(key);
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed)) return null;
        return parsed as NormalizedPoiRecord[];
      } catch {
        return null;
      }
    },

    async set(key, records, ttlSeconds) {
      const sanitized = records.map(sanitizeRecordForSharedCache);
      await redis.set(key, JSON.stringify(sanitized), 'EX', Math.max(60, ttlSeconds));
    },
  };
}
