import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { assertTestPing, requireTestEnv, testRunMarker, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { createDbPool, withPlatformAdminTransaction, type DbPoolHandle } from './client.js';
import { knowledgeBases } from './schema/kb.js';
import { stores, tenants, users } from './schema/tenant.js';
import { reclaimMarkedRows } from './test-run-reclaim.js';

describe('带标记的行回收', () => {
  let dbHandle: DbPoolHandle;
  let connected = false;
  const runId = `reclaim${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const marker = testRunMarker(runId);
  const plainTenantId = `tn_plain_${runId}`;
  const markedTenantId = `tn_marked_${runId}`;
  const plainUserId = `usr_plain_${runId}`;
  const markedUserId = `usr_marked_${runId}`;
  const plainStoreId = `st_plain_${runId}`;
  const markedStoreId = `st_marked_${runId}`;
  const plainKbId = `kb_plain_${runId}`;
  const markedKbId = `kb_marked_${runId}`;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    const env = requireTestEnv({ database: true });
    dbHandle = createDbPool({
      connectionString: env.databaseUrl ?? env.rlsDatabaseUrl!,
      applicationName: 'test-run-reclaim',
    });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    connected = true;
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    if (!dbHandle) return;
    if (!connected) {
      await dbHandle.close();
      return;
    }
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      for (const tenantId of [plainTenantId, markedTenantId]) {
        await tx.delete(knowledgeBases).where(eq(knowledgeBases.tenantId, tenantId));
        await tx.delete(stores).where(eq(stores.tenantId, tenantId));
        await tx.delete(users).where(eq(users.tenantId, tenantId));
        await tx.delete(tenants).where(eq(tenants.id, tenantId));
      }
    });
    await dbHandle.close();
  });

  it('无标记租户即使被登记，知识库子表和门店仍在', async () => {
    const seen: string[] = [];
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(tenants).values([
        { id: plainTenantId, name: `开发租户${runId}` },
        { id: markedTenantId, name: `${marker}临时企业` },
      ]);
      await tx.insert(stores).values([
        { id: plainStoreId, tenantId: plainTenantId, name: '预先放入的门店' },
        { id: markedStoreId, tenantId: markedTenantId, name: '应删除的门店' },
      ]);
      await tx.insert(knowledgeBases).values([
        { id: plainKbId, tenantId: plainTenantId, name: '预先放入的知识', createdBy: plainUserId },
        { id: markedKbId, tenantId: markedTenantId, name: '应删除的知识', createdBy: markedUserId },
      ]);
      await tx.insert(users).values([
        {
          id: plainUserId,
          tenantId: plainTenantId,
          mobile: `13${runId.slice(-9)}`,
          displayName: '开发用户',
          passwordHash: 'test-hash',
        },
        {
          id: markedUserId,
          tenantId: markedTenantId,
          mobile: `15${runId.slice(-9)}`,
          displayName: `${marker}临时用户`,
          passwordHash: 'test-hash',
        },
      ]);
      await reclaimMarkedRows(tx, {
        runId,
        tenantIds: [plainTenantId, markedTenantId],
        userIds: [plainUserId, markedUserId],
        deleteTenantChildren: async (childTx, tenantId) => {
          seen.push(tenantId);
          await childTx.delete(knowledgeBases).where(eq(knowledgeBases.tenantId, tenantId));
          await childTx.delete(stores).where(eq(stores.tenantId, tenantId));
        },
      });
    });

    expect(seen).toEqual([markedTenantId]);
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      const plainTenant = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, plainTenantId));
      const plainStore = await tx.select({ id: stores.id }).from(stores).where(eq(stores.id, plainStoreId));
      const plainKb = await tx.select({ id: knowledgeBases.id }).from(knowledgeBases).where(eq(knowledgeBases.id, plainKbId));
      const plainUser = await tx.select({ id: users.id }).from(users).where(eq(users.id, plainUserId));
      const markedTenant = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, markedTenantId));
      const markedStore = await tx.select({ id: stores.id }).from(stores).where(eq(stores.id, markedStoreId));
      const markedKb = await tx.select({ id: knowledgeBases.id }).from(knowledgeBases).where(eq(knowledgeBases.id, markedKbId));
      const markedUser = await tx.select({ id: users.id }).from(users).where(eq(users.id, markedUserId));
      expect(plainTenant).toHaveLength(1);
      expect(plainStore).toHaveLength(1);
      expect(plainKb).toHaveLength(1);
      expect(plainUser).toHaveLength(1);
      expect(markedTenant).toHaveLength(0);
      expect(markedStore).toHaveLength(0);
      expect(markedKb).toHaveLength(0);
      expect(markedUser).toHaveLength(0);

      await reclaimMarkedRows(tx, {
        runId,
        tenantIds: [plainTenantId, markedTenantId],
        userIds: [plainUserId],
        deleteTenantChildren: async (_childTx, tenantId) => {
          seen.push(tenantId);
        },
      });
    });
    expect(seen).toEqual([markedTenantId]);
  });
});
