import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IdFactory, type StoreId, type TenantId } from '@lingshu/shared';
import {
  authRepository,
  createDbPool,
  stores,
  tenants,
  users,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from './index.js';

const rlsDbUrl = process.env.TEST_RLS_DATABASE_URL;

describe.skipIf(!rlsDbUrl)('PG16 多租户 RLS 硬隔离真库集成测试 (AC-12)', () => {
  let handle: DbPoolHandle;
  let tenantA: TenantId;
  let tenantB: TenantId;
  let storeB: StoreId;
  const mobileA = `139${String(Date.now()).slice(-8)}`;
  const mobileB = `138${String(Date.now()).slice(-8)}`;

  beforeAll(async () => {
    handle = createDbPool(rlsDbUrl!);
    const resA = await authRepository.registerMerchantAtomic(handle.db, {
      mobile: mobileA,
      passwordHash: 'scrypt$16384$8$1$00$00',
      companyName: 'RLS 隔离测试企业 A',
      displayName: '主理人 A',
      industry: 'retail',
    });
    const resB = await authRepository.registerMerchantAtomic(handle.db, {
      mobile: mobileB,
      passwordHash: 'scrypt$16384$8$1$00$00',
      companyName: 'RLS 隔离测试企业 B',
      displayName: '主理人 B',
      industry: 'local_food',
    });
    tenantA = resA.tenant.id as TenantId;
    tenantB = resB.tenant.id as TenantId;
    storeB = resB.store.id as StoreId;
  });

  afterAll(async () => {
    if (!handle) return;
    await withPlatformAdminTransaction(handle.db, async (tx) => {
      await tx.delete(users).where(eq(users.tenantId, tenantA));
      await tx.delete(users).where(eq(users.tenantId, tenantB));
      await tx.delete(stores).where(eq(stores.tenantId, tenantA));
      await tx.delete(stores).where(eq(stores.tenantId, tenantB));
      await tx.delete(tenants).where(eq(tenants.id, tenantA));
      await tx.delete(tenants).where(eq(tenants.id, tenantB));
    });
    await handle.close();
  });

  it('当前数据库连接角色必须为 NOBYPASSRLS 非超级用户', async () => {
    const res = await handle.pool.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
      'SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
    );
    expect(res.rows[0]?.rolsuper).toBe(false);
    expect(res.rows[0]?.rolbypassrls).toBe(false);
  });

  it('租户 A 事务中不带 WHERE 裸查 tenants/stores/users 仅返回租户 A 数据', async () => {
    await withTenantTransaction(handle.db, tenantA, async (tx) => {
      const visibleTenants = await tx.select().from(tenants);
      const visibleStores = await tx.select().from(stores);
      const visibleUsers = await tx.select().from(users);

      expect(visibleTenants.every((t) => t.id === tenantA)).toBe(true);
      expect(visibleStores.every((s) => s.tenantId === tenantA)).toBe(true);
      expect(visibleUsers.every((u) => u.tenantId === tenantA)).toBe(true);
      expect(visibleTenants.some((t) => t.id === tenantB)).toBe(false);
    });
  });

  it('租户 A 事务中对租户 B 记录执行 UPDATE / DELETE 影响行数必须为 0', async () => {
    await withTenantTransaction(handle.db, tenantA, async (tx) => {
      const updated = await tx
        .update(stores)
        .set({ name: '非法篡改门店' })
        .where(eq(stores.id, storeB))
        .returning();
      expect(updated).toHaveLength(0);

      const deleted = await tx.delete(stores).where(eq(stores.id, storeB)).returning();
      expect(deleted).toHaveLength(0);
    });

    // 验证租户 B 门店完好无损
    await withTenantTransaction(handle.db, tenantB, async (tx) => {
      const row = await tx.select().from(stores).where(eq(stores.id, storeB));
      expect(row).toHaveLength(1);
      expect(row[0]?.name).toBe('RLS 隔离测试企业 B（总店）');
    });
  });

  it('租户 A 事务中尝试跨租户 INSERT 租户 B 的门店必须被 RLS WITH CHECK 拒绝', async () => {
    await expect(
      withTenantTransaction(handle.db, tenantA, async (tx) => {
        await tx.insert(stores).values({
          id: IdFactory.store(),
          tenantId: tenantB,
          name: '非法跨租户写入',
          status: 'ACTIVE',
        });
      }),
    ).rejects.toThrow();

    // 确认无残留脏行
    await withPlatformAdminTransaction(handle.db, async (tx) => {
      const check = await tx.execute(
        sql`SELECT count(*)::int AS cnt FROM stores WHERE tenant_id = ${tenantB} AND name = '非法跨租户写入'`,
      );
      expect(Number((check.rows[0] as { cnt?: number })?.cnt ?? 0)).toBe(0);
    });
  });
});
