import { withRedisTimeout, type RedisHandle } from '@lingshu/redis';
import {
  DEFAULT_CACHE_POLICIES,
  RedisKeys,
  assertValidCacheLifecyclePolicy,
  removeOrgPlanLimits,
  type CacheLifecycleStats,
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

export interface RedisCatalogPricingCacheOptions {
  readonly redisTimeoutMs?: number;
}

/**
 * 985 / 936 平台级 BILLING 敏感度 Redis Cache-Aside 热缓存适配器：
 * - 强制声明 DEFAULT_CACHE_POLICIES.BILLING（maxEntries=0、maxStaleMs=0），严禁任何进程内陈旧计价兜底；
 * - 统一前缀 ls:sys:catalog:* / ls:sys:pricing:*，TTL 300s 兜底；
 * - 全部 Redis 读/写/删操作包裹 withRedisTimeout（默认 500ms），超时直接回源 PG 防阻塞下单与扣费链路；
 * - 写操作在 PG 事务提交后调用 invalidate* 主动删除；删除失败记录结构化 error 日志与 invalidationFailures 计数，绝不回滚已提交 PG 事务。
 */
export function createRedisCatalogPricingCache(
  redis: RedisHandle['client'],
  logger: Logger,
  opts?: RedisCatalogPricingCacheOptions,
): CatalogPricingCachePort {
  const policy = {
    ...DEFAULT_CACHE_POLICIES.BILLING,
    ...(opts?.redisTimeoutMs !== undefined ? { redisTimeoutMs: opts.redisTimeoutMs } : {}),
  };
  assertValidCacheLifecyclePolicy(policy);

  const counters = {
    hits: 0,
    misses: 0,
    forcedRefreshes: 0,
    invalidationFailures: 0,
  };

  async function getJson<T>(key: string): Promise<T | null> {
    try {
      const raw = await withRedisTimeout(
        redis.get(key),
        policy.redisTimeoutMs,
        'catalog-pricing:get',
      );
      if (!raw) {
        counters.misses++;
        return null;
      }
      counters.hits++;
      return JSON.parse(raw) as T;
    } catch (err) {
      counters.forcedRefreshes++;
      logger.warn(
        { err, key, cacheName: policy.name, sensitivity: policy.sensitivity },
        '读取平台目录/计价 Redis 缓存失败或超时，自动回源 PG（零进程内陈旧兜底）',
      );
      return null;
    }
  }

/** 899 D-007：带版本单调校验的缓存回填 Lua（仅当 Key 不存在或新版本 >= 现存版本时写入，防并发改价旧值回填） */
const LUA_SET_VERSIONED_JSON = `
local key = KEYS[1]
local payload = ARGV[1]
local newVer = tonumber(ARGV[2])
local ttl = tonumber(ARGV[3])
local existing = redis.call('GET', key)
if existing then
  local ok, decoded = pcall(cjson.decode, existing)
  if ok and type(decoded) == 'table' and tonumber(decoded.version or '0') > newVer then
    return 0
  end
end
redis.call('SET', key, payload, 'EX', ttl)
return 1
`;

  async function setVersionedJson(key: string, value: { readonly version: number }): Promise<void> {
    try {
      if (typeof redis.eval === 'function') {
        await withRedisTimeout(
          redis.eval(
            LUA_SET_VERSIONED_JSON,
            1,
            key,
            JSON.stringify(value),
            String(value.version),
            String(CATALOG_PRICING_CACHE_TTL_SECONDS),
          ),
          policy.redisTimeoutMs,
          'catalog-pricing:set-versioned',
        );
        return;
      }
      await withRedisTimeout(
        redis.set(key, JSON.stringify(value), 'EX', CATALOG_PRICING_CACHE_TTL_SECONDS),
        policy.redisTimeoutMs,
        'catalog-pricing:set',
      );
    } catch (err) {
      logger.warn(
        { err, key, cacheName: policy.name, sensitivity: policy.sensitivity },
        '回填平台目录/计价 Redis 缓存失败或超时，忽略并继续',
      );
    }
  }

  async function setJson(key: string, value: unknown): Promise<void> {
    try {
      await withRedisTimeout(
        redis.set(key, JSON.stringify(value), 'EX', CATALOG_PRICING_CACHE_TTL_SECONDS),
        policy.redisTimeoutMs,
        'catalog-pricing:set',
      );
    } catch (err) {
      logger.warn(
        { err, key, cacheName: policy.name, sensitivity: policy.sensitivity },
        '回填平台目录/计价 Redis 缓存失败或超时，忽略并继续',
      );
    }
  }

  async function delKeys(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return;
    try {
      await withRedisTimeout(
        redis.del(...keys),
        policy.redisTimeoutMs,
        'catalog-pricing:del',
      );
    } catch (err) {
      counters.invalidationFailures++;
      logger.error(
        { err, keys, cacheName: policy.name, sensitivity: policy.sensitivity },
        '主动失效平台目录/计价 Redis 缓存失败或超时，依赖 5 分钟 TTL 收敛（需关注告警）',
      );
    }
  }

const LUA_SET_VERSIONED_LIST = `
local listKey = KEYS[1]
local verKey = KEYS[2]
local payload = ARGV[1]
local ttlSec = tonumber(ARGV[2])
local expectedVer = tonumber(ARGV[3])
local curVer = tonumber(redis.call('GET', verKey) or '0')
if curVer ~= expectedVer then
  return 0
end
redis.call('SET', listKey, payload, 'EX', ttlSec)
return 1
`;

const LUA_INVALIDATE_WITH_LIST_VERSION = `
local entityKey = KEYS[1]
local listKey = KEYS[2]
local verKey = KEYS[3]
redis.call('INCR', verKey)
redis.call('DEL', entityKey, listKey)
return 1
`;

  async function readListVersion(verKey: string): Promise<number> {
    try {
      const raw = await withRedisTimeout(redis.get(verKey), policy.redisTimeoutMs, 'catalog-pricing:getVer');
      const n = raw ? Number.parseInt(raw, 10) : 0;
      return Number.isFinite(n) ? n : 0;
    } catch {
      return 0;
    }
  }

  async function setVersionedList(
    listKey: string,
    verKey: string,
    value: unknown,
    expectedVersion?: number,
  ): Promise<void> {
    try {
      if (expectedVersion === undefined) {
        await setJson(listKey, value);
        return;
      }
      await withRedisTimeout(
        redis.eval(
          LUA_SET_VERSIONED_LIST,
          2,
          listKey,
          verKey,
          JSON.stringify(value),
          String(CATALOG_PRICING_CACHE_TTL_SECONDS),
          String(expectedVersion),
        ),
        policy.redisTimeoutMs,
        'catalog-pricing:setVersionedList',
      );
    } catch (err) {
      logger.warn({ err, listKey, cacheName: policy.name }, '写入活跃列表版本化 Redis 缓存失败，已降级忽略');
    }
  }

  async function invalidateEntityAndList(entityKey: string, listKey: string, verKey: string): Promise<void> {
    try {
      await withRedisTimeout(
        redis.eval(LUA_INVALIDATE_WITH_LIST_VERSION, 3, entityKey, listKey, verKey),
        policy.redisTimeoutMs,
        'catalog-pricing:invalidateVersioned',
      );
    } catch (err) {
      counters.invalidationFailures++;
      logger.error(
        { err, entityKey, listKey, verKey, cacheName: policy.name, sensitivity: policy.sensitivity },
        '主动失效平台目录/计价 Redis 缓存失败或超时，依赖 5 分钟 TTL 收敛（需关注告警）',
      );
    }
  }

  return {
    async getSku(skuCode) {
      const hit = await getJson<CatalogSkuEntity>(RedisKeys.catalogSku(skuCode));
      return hit ? hydrateSku(hit) : null;
    },
    setSku: (skuCode, entity) => setVersionedJson(RedisKeys.catalogSku(skuCode), entity),
    async getActiveSkus() {
      const hit = await getJson<CatalogSkuEntity[]>(RedisKeys.catalogActiveList());
      return hit ? hit.map(hydrateSku) : null;
    },
    getActiveSkusVersion: () => readListVersion(RedisKeys.catalogActiveListVersion()),
    setActiveSkus: (list, expectedVersion) =>
      setVersionedList(RedisKeys.catalogActiveList(), RedisKeys.catalogActiveListVersion(), list, expectedVersion),
    invalidateSku: (skuCode) =>
      invalidateEntityAndList(
        RedisKeys.catalogSku(skuCode),
        RedisKeys.catalogActiveList(),
        RedisKeys.catalogActiveListVersion(),
      ),

    async getMeter(meterKey) {
      const hit = await getJson<PricingMeterEntity>(RedisKeys.pricingMeter(meterKey));
      return hit ? hydrateMeter(hit) : null;
    },
    setMeter: (meterKey, entity) => setVersionedJson(RedisKeys.pricingMeter(meterKey), entity),
    async getActiveMeters() {
      const hit = await getJson<PricingMeterEntity[]>(RedisKeys.pricingActiveList());
      return hit ? hit.map(hydrateMeter) : null;
    },
    getActiveMetersVersion: () => readListVersion(RedisKeys.pricingActiveListVersion()),
    setActiveMeters: (list, expectedVersion) =>
      setVersionedList(RedisKeys.pricingActiveList(), RedisKeys.pricingActiveListVersion(), list, expectedVersion),
    invalidateMeter: (meterKey) =>
      invalidateEntityAndList(
        RedisKeys.pricingMeter(meterKey),
        RedisKeys.pricingActiveList(),
        RedisKeys.pricingActiveListVersion(),
      ),

    getStats(): CacheLifecycleStats {
      return {
        name: policy.name,
        sensitivity: policy.sensitivity,
        currentSize: 0,
        maxEntries: 0,
        hits: counters.hits,
        misses: counters.misses,
        evictions: 0,
        staleHits: 0,
        forcedRefreshes: counters.forcedRefreshes,
        failClosedCount: 0,
        invalidationFailures: counters.invalidationFailures,
      };
    },
  };
}
