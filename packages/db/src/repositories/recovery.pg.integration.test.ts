import { readFile } from 'node:fs/promises';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { IdFactory } from '@lingshu/shared';
import { createDbPool, withTenantTransaction } from '../client.js';
import { connectorDispatchRepository } from './connector-dispatch.repository.js';
import { recoveryRepository as repo } from './recovery.repository.js';
import { requireTestEnv, requiredDatabaseUrl, assertTestPing } from '@lingshu/shared/test-env';

it('案件动作按键回放、旧版本拒绝、复核与复发隔离', async () => {
  const handle = createDbPool(requiredDatabaseUrl(requireTestEnv({ database: true })));
  const tenant = IdFactory.tenant();
  const ownerId = IdFactory.user();
  const rollback = new Error('测试结束回滚');
  const ddl = await readFile(new URL('../../migrations/0030_recovery_cases.sql', import.meta.url), 'utf8');
  try {
    await assertTestPing(await handle.ping(), 'PostgreSQL');
    await expect(withTenantTransaction(handle.db, tenant, async tx => {
      // 使用本连接的临时表隔离共享库，不依赖开发库预先应用本次迁移。
      await tx.execute(sql.raw(ddl.replaceAll('CREATE TABLE ', 'CREATE TEMP TABLE ')));
      const input = { kind: 'TOOL', objectId: 'call', ownerId, evidenceRef: 'receipt-1', deadline: null };
      const first = await repo.discover(tx, tenant, input);
      const cmd = {
        caseId: first.caseId, tenantId: tenant, revision: 1, round: 1,
        idempotencyKey: 'assign', action: 'ASSIGN' as const, ownerId,
      };
      const assigned = await repo.command(tx, tenant, cmd, ownerId);
      expect(assigned.status).toBe('ASSIGNED');
      expect((await repo.command(tx, tenant, cmd, ownerId)).id).toBe(assigned.id);
      await expect(repo.command(tx, tenant, { ...cmd, ownerId: IdFactory.user() }, ownerId)).rejects.toThrow('不同请求');
      await expect(repo.command(tx, tenant, { ...cmd, idempotencyKey: 'other' }, ownerId)).rejects.toThrow('刷新');
      for (const revision of [2, 4]) {
        await repo.command(tx, tenant, {
          ...cmd, revision, action: 'REQUEST_REVIEW', evidenceRef: 'source', idempotencyKey: 'request-' + revision,
        }, ownerId);
        await expect(repo.command(tx, tenant, {
          ...cmd, revision: revision + 1, idempotencyKey: 'reassign-' + revision,
        }, ownerId)).rejects.toThrow('不可改派');
        const result = await repo.review(tx, tenant, {
          caseId: first.caseId, revision: revision + 1, round: 1, evidenceRef: 'check-' + revision,
          action: revision === 2 ? 'REJECTED' : 'VERIFIED', idempotencyKey: 'review-' + revision,
        });
        expect(result.status).toBe(revision === 2 ? 'ASSIGNED' : 'CLOSED');
      }
      expect((await repo.discover(tx, tenant, input)).id).toBe(first.id);
      const reopened = await repo.discover(tx, tenant, { ...input, evidenceRef: 'receipt-2' });
      expect(reopened.round).toBe(2);
      expect((await repo.command(tx, tenant, cmd, ownerId)).id).toBe(assigned.id);
      expect(await repo.history(tx, tenant, first.caseId)).toHaveLength(7);
      await expect(repo.command(tx, tenant, { ...cmd, tenantId: IdFactory.tenant() }, ownerId)).rejects.toThrow('租户');
      throw rollback;
    })).rejects.toBe(rollback);
  } finally {
    await handle.close();
  }
});

it('免费连接器写操作只领取一次派发权', async () => {
  const handle = createDbPool(requiredDatabaseUrl(requireTestEnv({ database: true })));
  const tenantId = IdFactory.tenant();
  const rolledBack = new Error('测试结束回滚');
  try {
    await assertTestPing(await handle.ping(), 'PostgreSQL');
    const ddl = await readFile(new URL('../../migrations/0031_connector_write_dispatch.sql', import.meta.url), 'utf8');
    await expect(withTenantTransaction(handle.db, tenantId, async tx => {
      await tx.execute(sql.raw(ddl.replace('CREATE TABLE ', 'CREATE TEMP TABLE ')));
      expect(await connectorDispatchRepository.claim(tx, tenantId, 'original-action', null)).toBe(true);
      expect(await connectorDispatchRepository.claim(tx, tenantId, 'original-action', null)).toBe(false);
      throw rolledBack;
    })).rejects.toBe(rolledBack);
  } finally {
    await handle.close();
  }
});
