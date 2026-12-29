import { createRedisCatalogPricingCache } from '@lingshu/core-domains/catalog-pricing';
import { createDbPool } from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import { createLogger } from '@lingshu/shared';
import { seedCatalogAndPricing } from '../src/modules/catalog-pricing/catalog-pricing.seed.js';

const logger = createLogger('seed-catalog');
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  logger.error('缺少环境变量 DATABASE_URL，无法执行商品目录与计价规则 Seed');
  process.exit(1);
}

const pool = createDbPool({ connectionString: databaseUrl, applicationName: 'lingshu-seed-catalog', logger });
const redisUrl = process.env.REDIS_URL;
const redisHandle = redisUrl
  ? createRedisClient({ url: redisUrl, purpose: 'general', logger })
  : null;
const cache = redisHandle ? createRedisCatalogPricingCache(redisHandle.client, logger) : undefined;

if (!redisUrl) {
  logger.info('未配置 REDIS_URL，将仅更新 PostgreSQL 目录表（不主动失效 Redis 缓存）');
}

try {
  await seedCatalogAndPricing(pool.db, logger, cache);
} finally {
  await Promise.allSettled([pool.close(), redisHandle?.close()]);
}
