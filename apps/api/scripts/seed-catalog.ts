import { createDbPool } from '@lingshu/db';
import { createLogger } from '@lingshu/shared';
import { seedCatalogAndPricing } from '../src/modules/catalog-pricing/catalog-pricing.seed.js';

const logger = createLogger('seed-catalog');
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  logger.error('缺少环境变量 DATABASE_URL，无法执行商品目录与计价规则 Seed');
  process.exit(1);
}

const pool = createDbPool({ connectionString: databaseUrl, applicationName: 'lingshu-seed-catalog', logger });
try {
  await seedCatalogAndPricing(pool.db, logger);
} finally {
  await pool.close();
}
