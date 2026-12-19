import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createPgCreditStore, type CreditStorePort } from '@lingshu/core-domains/credit';
import { createRedisLock } from '@lingshu/redis';
import { createLogger, IdFactory, type PgTimestamptz, type TenantId } from '@lingshu/shared';
import { BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS } from '../../../test/helpers/batch-walk-serial-lock.js';
import { createCreditBatchWalkSuite } from '../../../test/helpers/credit-batch-walk-suite.js';
import {
  driftRedisAvailable,
  listAccountSnapshot,
  openCreditAccount,
  withPlatformSql,
} from '../../../test/helpers/credit-batch-walk-fixture.js';

describe('积分全量对账中断、冻结与指定租户真机验收', () => {
  const suite = createCreditBatchWalkSuite('credit-batch-walk-resume-it');
  const logger = createLogger('credit-batch-walk-resume-it', 'silent');
  beforeEach(suite.ensureReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);
  afterAll(suite.cleanup, 120_000);

  it('AC-06/07/12/13/16：中断未完成、冻结后新户、指定租户、删户跳过、游标停滞', async () => {
    const ids = await suite.openMany(6);
    const realStore = createPgCreditStore(suite.dbHandle.db);
    let pages = 0;
    const throwingStore: CreditStorePort = {
      ...realStore,
      async listAccountCursorsPlatform(tx, input) {
        const page = await realStore.listAccountCursorsPlatform(tx, input);
        pages += 1;
        if (pages === 2) throw new Error('inject list failure after first page');
        return page;
      },
    };
    const interrupted = await suite.jobsWith({ store: throwingStore }).reconciliationJob.runOnce({ batchSize: 2 });
    expect(interrupted.completed).toBe(false);
    expect(interrupted.unfinished).toBeGreaterThan(0);
    expect(interrupted.scanned).toBe(2);
    expect(interrupted.success + interrupted.failed).toBe(interrupted.scanned);
    const expected = await listAccountSnapshot(suite.dbHandle);
    const visited: TenantId[] = [];
    const resumed = await suite.jobsWith({ visited }).reconciliationJob.runOnce({ batchSize: 2 });
    expect(visited).toEqual(expected.map((row) => row.tenantId));
    expect(resumed.unfinished).toBe(0);

    let freezeAt = '' as PgTimestamptz;
    const lateTenant = IdFactory.tenant();
    suite.created.push(lateTenant);
    const freezeStore: CreditStorePort = {
      ...realStore,
      async readPlatformNowText(tx) {
        freezeAt = await realStore.readPlatformNowText(tx);
        await openCreditAccount(suite.app.creditCenter.creditService, lateTenant);
        return freezeAt;
      },
    };
    const visitedRound1: TenantId[] = [];
    await suite.jobsWith({ store: freezeStore, visited: visitedRound1 }).reconciliationJob.runOnce({ batchSize: 50 });
    expect(visitedRound1).not.toContain(lateTenant);
    const visitedRound2: TenantId[] = [];
    await suite.jobsWith({ visited: visitedRound2 }).reconciliationJob.runOnce({ batchSize: 50 });
    expect(visitedRound2).toContain(lateTenant);

    const tenantA = ids[0]!;
    const tenantB = ids[1]!;
    await driftRedisAvailable(suite.app.creditCenter.creditGate, tenantB);
    const visitedA: TenantId[] = [];
    const scoped = await suite.jobsWith({ visited: visitedA }).reconciliationJob.runOnce({ tenantId: tenantA });
    expect(scoped.scanned).toBe(1);
    expect(visitedA).toEqual([tenantA]);
    expect(visitedA).not.toContain(tenantB);
    expect((await suite.app.creditCenter.creditGate.getSnapshot(tenantB))?.available).toBe(999_999);

    const missing = IdFactory.tenant();
    const missingRes = await suite.jobsWith().reconciliationJob.runOnce({ tenantId: missing });
    expect(missingRes.scanned).toBe(0);
    expect(missingRes.completed).toBe(true);

    const lock = createRedisLock(suite.redisHandle.client, logger);
    const held = await lock.acquire({
      target: { scope: 'system', resource: 'credit:job:reconciliation' },
      ttlMs: 30_000,
      waitTimeoutMs: 0,
    });
    expect(held).toBeTruthy();
    const skipped = await suite.jobsWith().reconciliationJob.runOnce();
    expect(skipped.skipped).toBe(true);
    expect(skipped.scanned).toBe(0);
    expect(skipped.completed).toBe(false);
    await held!.release();

    const deleted = ids[2]!;
    const deleteStore: CreditStorePort = {
      ...realStore,
      async findAccount(tx, tenantId) {
        if (tenantId === deleted) {
          await withPlatformSql(suite.dbHandle, (query) =>
            query(`DELETE FROM credit_accounts WHERE tenant_id = $1`, [deleted]),
          );
        }
        return realStore.findAccount(tx, tenantId);
      },
    };
    const beforeDel = await listAccountSnapshot(suite.dbHandle);
    const visitedDel: TenantId[] = [];
    const delRes = await suite.jobsWith({ store: deleteStore, visited: visitedDel }).reconciliationJob.runOnce({ batchSize: 2 });
    expect(delRes.failed).toBe(0);
    expect(delRes.unfinished).toBe(0);
    expect(visitedDel).not.toContain(deleted);
    for (const row of beforeDel) {
      if (row.tenantId !== deleted) expect(visitedDel).toContain(row.tenantId);
    }
    const stillGone = await withPlatformSql(suite.dbHandle, (query) =>
      query(`SELECT 1 FROM credit_accounts WHERE tenant_id = $1`, [deleted]),
    );
    expect(stillGone.rows).toHaveLength(0);

    let stallPages = 0;
    let firstPage: Awaited<ReturnType<CreditStorePort['listAccountCursorsPlatform']>> = [];
    const stallStore: CreditStorePort = {
      ...realStore,
      async listAccountCursorsPlatform(tx, input) {
        stallPages += 1;
        if (stallPages === 1) {
          firstPage = await realStore.listAccountCursorsPlatform(tx, { ...input, limit: 2 });
          return firstPage;
        }
        return firstPage;
      },
    };
    const stalled = await suite.jobsWith({ store: stallStore }).reconciliationJob.runOnce({ batchSize: 2 });
    expect(stalled.stalled).toBe(true);
    expect(stalled.completed).toBe(false);
    expect(stalled.unfinished).toBeGreaterThan(0);
    expect(stallPages).toBe(2);
  }, 180_000);
});
