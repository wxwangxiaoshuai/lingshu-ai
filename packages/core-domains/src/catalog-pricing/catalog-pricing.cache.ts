import type { RedisHandle } from '@lingshu/redis';
import {
  RedisKeys,
  removeOrgPlanLimits,
  type CatalogSkuEntity,
  type Logger,
  type PricingMeterEntity,
} from '@lingshu/shared';
import type { CatalogPricingCachePort } from './domain/catalog-pricing.types.js';

/** 平台级目录/计价缓存兜底 TTL（5 分钟，NFR-02） */
export const CATALOG_PRICING_CACHE_TTL_SECONDS = 300;

function hydrateSku(raw: CatalogSkuEntity): CatalogSkuEntity {
  return {
    ...raw,
    payload: removeOrgPlanLimits(raw.payload ?? {}),
    createdAt: new Date(raw.createdAt),
    updatedAt: new Date(raw.updatedAt),
  };
}

function hydrateMeter(raw: PricingMeterEntity): PricingMeterEntity {
  return {
    ...raw,
    createdAt: new Date(raw.createdAt),
    updatedAt: new Date(raw.updatedAt),
  };
}

/**
 * 985 平台级 Redis Cache-Aside 热缓存适配器：
 * - 统一前缀 ls:sys:catalog:* / ls:sys:pricing:*，TTL 300s 兜底；
 * - 写操作在 PG 事务提交后调用 invalidate* 主动删除；Redis 异常仅记 warn 日志，绝不阻断或回滚 PG 事务。
 */
export function createRedisCatalogPricingCache(
  redis: RedisHandle['client'],
  logger: Logger,
): CatalogPricingCachePort {
  async function getJson<T>(key: string): Promise<T | null> {
    try {
      const raw = await redis.get(key);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch (err) {
      logger.warn({ err, key }, '读取平台目录/计价 Redis 缓存失败，自动回源 PG');
      return null;
    }
  }

  async function setJson(key: string, value: unknown): Promise<void> {
    try {
      await redis.set(key, JSON.stringify(value), 'EX', CATALOG_PRICING_CACHE_TTL_SECONDS);
    } catch (err) {
      logger.warn({ err, key }, '回填平台目录/计价 Redis 缓存失败，忽略并继续');
    }
  }

  async function delKeys(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return;
    try {
      await redis.del(...keys);
    } catch (err) {
      logger.warn({ err, keys }, '主动失效平台目录/计价 Redis 缓存失败，依赖 5 分钟 TTL 自动收敛');
    }
  }

  return {
    async getSku(skuCode) {
      const hit = await getJson<CatalogSkuEntity>(RedisKeys.catalogSku(skuCode));
      return hit ? hydrateSku(hit) : null;
    },
    setSku: (skuCode, entity) => setJson(RedisKeys.catalogSku(skuCode), entity),
    async getActiveSkus() {
      const hit = await getJson<CatalogSkuEntity[]>(RedisKeys.catalogActiveList());
      return hit ? hit.map(hydrateSku) : null;
    },
    setActiveSkus: (list) => setJson(RedisKeys.catalogActiveList(), list),
    invalidateSku: (skuCode) => delKeys([RedisKeys.catalogSku(skuCode), RedisKeys.catalogActiveList()]),

    async getMeter(meterKey) {
      const hit = await getJson<PricingMeterEntity>(RedisKeys.pricingMeter(meterKey));
      return hit ? hydrateMeter(hit) : null;
    },
    setMeter: (meterKey, entity) => setJson(RedisKeys.pricingMeter(meterKey), entity),
    async getActiveMeters() {
      const hit = await getJson<PricingMeterEntity[]>(RedisKeys.pricingActiveList());
      return hit ? hit.map(hydrateMeter) : null;
    },
    setActiveMeters: (list) => setJson(RedisKeys.pricingActiveList(), list),
    invalidateMeter: (meterKey) =>
      delKeys([RedisKeys.pricingMeter(meterKey), RedisKeys.pricingActiveList()]),
  };
}
