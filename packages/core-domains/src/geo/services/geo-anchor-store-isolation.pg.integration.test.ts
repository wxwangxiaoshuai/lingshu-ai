import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  IdFactory,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import { assertTestPing, requireTestEnv } from '@lingshu/shared/test-env';
import {
  createDbPool,
  stores,
  tenants,
  withPlatformAdminTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createGeoAnchorService } from './geo-anchor.service.js';

describe('geo-anchor.service upsertAnchorPage 多店作用域与冻结/跨租户门店拦截（真机 PG）', () => {
  const env = requireTestEnv({ database: true });
  let dbHandle: DbPoolHandle;
  const tenantA = IdFactory.tenant() as TenantId;
  const tenantB = IdFactory.tenant() as TenantId;
  const storeA1 = IdFactory.store() as StoreId;
  const storeA2 = IdFactory.store() as StoreId;
  const storeAFrozen = IdFactory.store() as StoreId;
  const storeB1 = IdFactory.store() as StoreId;
  const uniqueSuffix = Date.now().toString(36);

  function buildCtx(overrides: Partial<TenantContext>): TenantContext {
    return {
      tenantId: tenantA,
      userId: IdFactory.user() as UserId,
      role: 'store_operator',
      storeId: storeA1,
      traceId: IdFactory.trace() as TraceId,
      ...overrides,
    };
  }

  beforeAll(async () => {
    dbHandle = createDbPool({ connectionString: env.databaseUrl! });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');

    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(tenants).values([
        { id: tenantA, name: `GEO隔离测试A_${uniqueSuffix}` },
        { id: tenantB, name: `GEO隔离测试B_${uniqueSuffix}` },
      ]);
      await tx.insert(stores).values([
        { id: storeA1, tenantId: tenantA, name: '门店A1', status: 'ACTIVE' },
        { id: storeA2, tenantId: tenantA, name: '门店A2', status: 'ACTIVE' },
        { id: storeAFrozen, tenantId: tenantA, name: '冻结门店A3', status: 'FROZEN' },
        { id: storeB1, tenantId: tenantB, name: '他租户门店B1', status: 'ACTIVE' },
      ]);
    });
  });

  afterAll(async () => {
    if (!dbHandle) return;
    const ids = [tenantA, tenantB];
    await dbHandle.pool.query('DELETE FROM geo_anchor_pages WHERE tenant_id = ANY($1::text[])', [ids]);
    await dbHandle.pool.query('DELETE FROM stores WHERE tenant_id = ANY($1::text[])', [ids]);
    await dbHandle.pool.query('DELETE FROM tenants WHERE id = ANY($1::text[])', [ids]);

    const leftPages = await dbHandle.pool.query('SELECT id FROM geo_anchor_pages WHERE tenant_id = ANY($1::text[])', [ids]);
    const leftStores = await dbHandle.pool.query('SELECT id FROM stores WHERE tenant_id = ANY($1::text[])', [ids]);
    const leftTenants = await dbHandle.pool.query('SELECT id FROM tenants WHERE id = ANY($1::text[])', [ids]);
    expect(leftPages.rowCount).toBe(0);
    expect(leftStores.rowCount).toBe(0);
    expect(leftTenants.rowCount).toBe(0);
    await dbHandle.close();
  });

  function createService() {
    return createGeoAnchorService({
      db: dbHandle.db,
      subscriptionReader: {
        async getTenantSubscriptionSnapshot() {
          return { planCode: 'PRO', status: 'ACTIVE', currentPeriodEnd: new Date(Date.now() + 86_400_000) } as never;
        },
      },
      complianceCheck: {
        async checkFields() {
          return { passed: true, blockCount: 0, reasons: [] };
        },
      },
    });
  }

  const baseDraft = {
    tenantSlug: `t-geo-${uniqueSuffix}`,
    storeSlug: `s-geo-${uniqueSuffix}`,
    templateCode: 'GENERAL' as const,
    draftSnapshot: {
      storeName: '门店名片草稿测试',
      mainBusiness: '本地生活服务',
      address: '杭州市西湖区文三路 1 号',
      businessHours: '09:00-21:00',
    },
  };

  it('门店 A 的运营专员/店长跨店传门店 B storeId 或 null 时必须被 403 拒绝且零落库', async () => {
    const svc = createService();

    for (const role of ['store_operator', 'store_manager'] as const) {
      await expect(
        svc.upsertAnchorPage(buildCtx({ role, storeId: storeA1 }), {
          ...baseDraft,
          storeId: storeA2,
        }),
      ).rejects.toMatchObject({ httpStatus: 403 });

      await expect(
        svc.upsertAnchorPage(buildCtx({ role, storeId: storeA1 }), {
          ...baseDraft,
          storeId: null,
        }),
      ).rejects.toMatchObject({ httpStatus: 403 });
    }

    const rows = await dbHandle.pool.query('SELECT id FROM geo_anchor_pages WHERE tenant_id = $1', [tenantA]);
    expect(rows.rowCount).toBe(0);
  });

  it('传入已冻结门店（422 STORE_FROZEN）或他租户门店（404）均被拦截；老板全局视角写活跃门店仅落草稿不公开', async () => {
    const svc = createService();
    const ownerGlobalCtx = buildCtx({ role: 'tenant_owner', storeId: undefined });

    await expect(
      svc.upsertAnchorPage(ownerGlobalCtx, {
        ...baseDraft,
        storeId: storeAFrozen,
      }),
    ).rejects.toMatchObject({ code: 'STORE_FROZEN', httpStatus: 422 });

    await expect(
      svc.upsertAnchorPage(ownerGlobalCtx, {
        ...baseDraft,
        storeId: storeB1,
      }),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND', httpStatus: 404 });

    const saved = await svc.upsertAnchorPage(ownerGlobalCtx, {
      ...baseDraft,
      storeId: storeA2,
    });
    expect(saved.storeId).toBe(storeA2);
    expect(saved.indexState).toBe('PREVIEW_NOINDEX');
    expect(saved.approvedForPublish).toBe(false);
    expect(saved.publishedSnapshotJson).toBeNull();
  });
});
