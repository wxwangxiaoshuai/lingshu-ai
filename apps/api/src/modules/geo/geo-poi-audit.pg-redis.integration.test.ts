import { describe, expect, it } from 'vitest';
import { createDbPool } from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import {
  createGeoBusinessProfileReader,
  createGeoSyndicateService,
  type GeoComplianceCheckPort,
  type GeoSubscriptionReaderPort,
  type WebSearchProviderPort,
} from '@lingshu/core-domains/geo';
import {
  createLogger,
  IdFactory,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { requireTestEnv, requiredDatabaseUrl } from '@lingshu/shared/test-env';

const logger = createLogger('geo-poi-audit-integration-test');

describe('GEO 地图公开信息体检（真机 PG + Redis）', () => {
  it('按公开检索结果写出一致、不一致和未找到，并在结束后清掉测试数据', async () => {
    const env = requireTestEnv({ database: true, redis: true });
    const dbHandle = createDbPool({ connectionString: requiredDatabaseUrl(env), max: 4 });
    const redisHandle = createRedisClient({ url: env.redisUrl!, purpose: 'general', logger });
    const tenantId = IdFactory.tenant() as TenantId;
    const storeId = IdFactory.store() as StoreId;
    const ownerId = IdFactory.user() as UserId;
    const suffix = tenantId.slice(-8).toLowerCase();
    const ctx: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId,
      storeId,
      userId: ownerId,
      role: 'tenant_owner',
    };
    const complianceCheck: GeoComplianceCheckPort = {
      async checkFields() {
        return { passed: true, blockCount: 0, reasons: [] };
      },
    };
    const subscriptionReader: GeoSubscriptionReaderPort = {
      async getTenantSubscriptionSnapshot() {
        return { planCode: 'LITE', status: 'ACTIVE', gracePeriodEnd: null };
      },
    };
    const poiSearch: WebSearchProviderPort = {
      providerName: 'mock',
      async search({ query }) {
        if (query.includes('大众点评')) {
          return { items: [] };
        }
        if (query.includes('百度地图')) {
          return {
            items: [{
              title: '春熙总院',
              url: 'https://map.baidu.com/poi/1',
              siteName: '百度地图',
              snippet: '成都市武侯区人民南路1号 028-11112222',
            }],
          };
        }
        return {
          items: [{
            title: '春熙总院',
            url: query.includes('抖音') ? 'https://www.douyin.com/poi/1' : 'https://www.amap.com/place/1',
            siteName: query.includes('抖音') ? '抖音' : '高德地图',
            snippet: '成都锦江区春熙路 18 号 028-88886666 10:00-22:00',
          }],
        };
      },
    };

    const setup = await dbHandle.pool.connect();
    try {
      await setup.query('BEGIN');
      await setup.query("SET LOCAL app.is_platform_admin = 'true'");
      await setup.query(
        `INSERT INTO tenants (id, name, industry, status, entitlements_snapshot) VALUES ($1, $2, 'dental', 'ACTIVE', '{}'::jsonb)`,
        [tenantId, `地图体检店-${suffix}`],
      );
      await setup.query(
        `INSERT INTO stores (id, tenant_id, name, city, address, status) VALUES ($1, $2, '春熙总院', '成都', '锦江区春熙路 18 号', 'ACTIVE')`,
        [storeId, tenantId],
      );
      await setup.query(
        `INSERT INTO users (id, tenant_id, store_id, mobile, display_name, password_hash, role, status) VALUES ($1, $2, $3, $4, '张院长', 'hash_test', 'tenant_owner', 'ACTIVE')`,
        [ownerId, tenantId, storeId, `139${suffix.replace(/[^0-9]/g, '3').padEnd(8, '4').slice(0, 8)}`],
      );
      await setup.query('COMMIT');
    } catch (error) {
      await setup.query('ROLLBACK');
      throw error;
    } finally {
      setup.release();
    }

    try {
      const syndicate = createGeoSyndicateService({
        db: dbHandle.db,
        subscriptionReader,
        complianceCheck,
        profileReader: createGeoBusinessProfileReader(dbHandle.db),
        poiSearch,
      });
      const rows = await syndicate.runPoiAudits(ctx, { storeId, storeName: '春熙总院', address: '锦江区春熙路 18 号' });
      const byPlatform = Object.fromEntries(rows.map((row) => [row.platform, row.auditStatus]));
      expect(byPlatform.AMAP).toBe('CONSISTENT');
      expect(byPlatform.BAIDU_MAP).toBe('MISMATCH');
      expect(byPlatform.DIANPING).toBe('NOT_FOUND');
      expect(byPlatform.DOUYIN_POI).toBe('CONSISTENT');
      const listed = await syndicate.listPoiAudits(ctx, storeId);
      expect(listed).toHaveLength(4);
    } finally {
      const cleanup = await dbHandle.pool.connect();
      try {
        await cleanup.query('BEGIN');
        await cleanup.query("SET LOCAL app.is_platform_admin = 'true'");
        for (const table of ['geo_poi_audits', 'users', 'stores']) {
          await cleanup.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
        }
        await cleanup.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
        await cleanup.query('COMMIT');
      } catch (error) {
        await cleanup.query('ROLLBACK');
        throw error;
      } finally {
        cleanup.release();
      }
      await redisHandle.close();
      await dbHandle.close();
    }
  });
});
