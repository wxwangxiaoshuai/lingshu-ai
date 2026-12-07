import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkNonDbFileIsolation,
  checkRepositorySourceIsolation,
} from './tenant-isolation-rules.mjs';

const TENANT_TABLES = new Set(['stores', 'orders', 'storageFiles']);

test('T1：禁止在 apps/* 直接引入 drizzle-orm 或裸调用 db.transaction', () => {
  const err1 = checkNonDbFileIsolation(
    'apps/api/src/modules/store/store.store.ts',
    "import { eq } from 'drizzle-orm';",
  );
  assert.equal(err1.length, 1);

  const err2 = checkNonDbFileIsolation(
    'apps/api/src/modules/store/store.store.ts',
    'export async function save(db) { return db.transaction(async (tx) => tx); }',
  );
  assert.equal(err2.length, 1);

  const ok = checkNonDbFileIsolation(
    'apps/api/src/modules/store/store.store.ts',
    "import { withTenantTransaction } from '@lingshu/db';",
  );
  assert.equal(ok.length, 0);
});

test('T2：拦截 *Platform 方法误用 TenantTx 参数类型', () => {
  const code = `
    export const orderRepository = {
      async findByIdPlatform(tx: TenantTx, orderId: OrderId) {
        return tx.select().from(orders).where(eq(orders.id, orderId));
      },
    };
  `;
  const errs = checkRepositorySourceIsolation('packages/db/src/repositories/order.repository.ts', code, TENANT_TABLES);
  assert.equal(errs.length, 1);
  assert.match(errs[0], /PlatformTx/);
});

test('T2：拦截租户方法访问租户表但漏写 tenantId 过滤条件', () => {
  const bad = `
    export const storeRepository = {
      async findById(tx: TenantTx, tenantId: TenantId, storeId: StoreId) {
        return tx.select().from(stores).where(eq(stores.id, storeId));
      },
    };
  `;
  const errs = checkRepositorySourceIsolation('packages/db/src/repositories/store.repository.ts', bad, TENANT_TABLES);
  assert.equal(errs.length, 1);
  assert.match(errs[0], /未检测到 tenantId 过滤条件/);
});

test('T2：放行使用 tenantWhere / createTenantScope 或显式 eq(table.tenantId, tenantId) 的写法', () => {
  const goodExplicit = `
    export const storeRepository = {
      async findById(tx: TenantTx, tenantId: TenantId, storeId: StoreId) {
        return tx.select().from(stores).where(and(eq(stores.tenantId, tenantId), eq(stores.id, storeId)));
      },
    };
  `;
  assert.equal(
    checkRepositorySourceIsolation('packages/db/src/repositories/store.repository.ts', goodExplicit, TENANT_TABLES).length,
    0,
  );

  const goodScope = `
    export const storeRepository = {
      async findById(tx: TenantTx, tenantId: TenantId, storeId: StoreId) {
        const scope = createTenantScope(tx, tenantId);
        return scope.selectFrom(stores, eq(stores.id, storeId));
      },
    };
  `;
  assert.equal(
    checkRepositorySourceIsolation('packages/db/src/repositories/store.repository.ts', goodScope, TENANT_TABLES).length,
    0,
  );

  // INSERT 租户表 + UPDATE tenants 主表不应误报
  const goodInsertAndSyncTenant = `
    export const kybRepository = {
      async createAndSync(tx: TenantTx, input: { tenantId: TenantId }) {
        await tx.insert(stores).values({ tenantId: input.tenantId });
        await tx.update(tenants).set({ status: 'ACTIVE' }).where(eq(tenants.id, input.tenantId));
      },
    };
  `;
  assert.equal(
    checkRepositorySourceIsolation('packages/db/src/repositories/kyb.repository.ts', goodInsertAndSyncTenant, TENANT_TABLES).length,
    0,
  );
});

test('T2：拦截将 tenantId 参数声明为可选（tenantId?:）', () => {
  const badOptional = `
    export const storeRepository = {
      async list(tx: TenantTx, tenantId?: TenantId) {
        return tx.select().from(stores).where(eq(stores.tenantId, tenantId!));
      },
    };
  `;
  const errs = checkRepositorySourceIsolation('packages/db/src/repositories/store.repository.ts', badOptional, TENANT_TABLES);
  assert.equal(errs.length, 1);
  assert.match(errs[0], /严禁设为可选/);
});

test('T2：拦截箭头函数属性、独立导出函数及多表 JOIN 漏写副表 tenantId', () => {
  const badArrowProp = `
    export const storeRepository = {
      findById: async (tx: TenantTx, storeId: StoreId) => {
        return tx.select().from(stores).where(eq(stores.id, storeId));
      },
    };
  `;
  assert.equal(
    checkRepositorySourceIsolation('packages/db/src/repositories/store.repository.ts', badArrowProp, TENANT_TABLES).length,
    1,
  );

  const badStandaloneFn = `
    export async function listAllOrders(tx: TenantTx) {
      return tx.select().from(orders);
    }
  `;
  assert.equal(
    checkRepositorySourceIsolation('packages/db/src/repositories/order.repository.ts', badStandaloneFn, TENANT_TABLES).length,
    1,
  );

  const badJoinMissingSecondTable = `
    export const orderRepository = {
      async listWithFiles(tx: TenantTx, tenantId: TenantId) {
        return tx
          .select()
          .from(orders)
          .innerJoin(storageFiles, eq(orders.id, storageFiles.id))
          .where(eq(orders.tenantId, tenantId));
      },
    };
  `;
  const joinErrs = checkRepositorySourceIsolation(
    'packages/db/src/repositories/order.repository.ts',
    badJoinMissingSecondTable,
    TENANT_TABLES,
  );
  assert.equal(joinErrs.length, 1);
  assert.match(joinErrs[0], /storageFiles/);
});
