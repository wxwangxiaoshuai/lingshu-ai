import { RedisKeys, type GeoAnchorPageId } from '@lingshu/shared';
import type { GeoPublicCachePort } from '@lingshu/core-domains/geo';
import type { RedisHandle } from '@lingshu/redis';

type RedisClient = RedisHandle['client'];

const CRAWLER_BUCKET_TTL_SEC = 35 * 24 * 60 * 60;

/**
 * GEO 公开托管名片页 Redis 缓存适配器（严禁进程内缓存，≤ 3s 主动失效）
 */
export function createGeoPublicCacheAdapter(redis: RedisClient): GeoPublicCachePort {
  return {
    async invalidateAnchorSlug(tenantSlug: string, storeSlug?: string | null): Promise<void> {
      await redis.del(
        RedisKeys.geoSsrPage(tenantSlug, storeSlug),
        RedisKeys.geoLlmsTxt(tenantSlug, storeSlug),
      );
    },

    async bumpIndexVersion(): Promise<number> {
      return redis.incr(RedisKeys.geoIndexVersion());
    },

    async recordCrawlerHit(anchorPageId: GeoAnchorPageId, dayKey: string): Promise<void> {
      const bucketKey = RedisKeys.geoCrawlerHitsDay(dayKey);
      await redis.hincrby(bucketKey, anchorPageId, 1);
      await redis.expire(bucketKey, CRAWLER_BUCKET_TTL_SEC);
    },
  };
}
