import { randomInt, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createDbPool, withPlatformAdminTransaction } from '../client.js';
import { stores, tenants, users } from '../schema/tenant.js';
import { tenantRepository } from './tenant.repository.js';
import { requireTestEnv, assertTestPing } from '@lingshu/shared/test-env';

const url = process.env.TEST_RLS_DATABASE_URL || process.env.TEST_DATABASE_URL;

it('租户目录反查去重、剔除删除门店并隔离普通检索', async () => {
    requireTestEnv({ database: true });
  const handle = createDbPool(url!);
  const token = randomUUID();
  const tenantId = 'tn_' + token;
  const mobile = '19' + randomInt(100000000, 999999999);
  const rollback = new Error('回滚临时目录');
  try {
    await assertTestPing(await handle.ping(), 'PostgreSQL');
    await expect(withPlatformAdminTransaction(handle.db, async (tx) => {
      await tx.insert(tenants).values({ id: tenantId, name: '企业' + token });
      await tx.insert(stores).values(['分店', '分店', '撤销'].map((prefix, i) => ({
        id: 'st_' + token + i, tenantId, name: prefix + token + i, deletedAt: i === 2 ? new Date() : null,
      })));
      await tx.insert(users).values({
        id: 'usr_' + token, tenantId, mobile, displayName: '店长', role: 'store_manager', passwordHash: '!',
      });
      const search = (keyword: string, searchDirectory = true) =>
        tenantRepository.listPagedFiltered(tx, { page: 1, pageSize: 1, keyword, searchDirectory });
      expect(await search('分店' + token)).toMatchObject({ total: 1, items: [{ id: tenantId }] });
      expect((await search('撤销' + token)).total).toBe(0);
      expect((await search('分店' + token, false)).total).toBe(0);
      expect((await search(mobile)).items[0]?.id === tenantId).toBe(true);
      expect((await search(mobile, false)).total).toBe(0);
      throw rollback;
    })).rejects.toBe(rollback);
  } finally {
    await handle.close();
  }
});
