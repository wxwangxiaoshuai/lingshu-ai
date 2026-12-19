import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createPgCreditStore, type CreditStorePort } from '@lingshu/core-domains/credit';
import { type PgTimestamptz, type TenantId } from '@lingshu/shared';
import { BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS } from '../../../test/helpers/batch-walk-serial-lock.js';
import { createCreditBatchWalkSuite } from '../../../test/helpers/credit-batch-walk-suite.js';
import {
  driftRedisAvailable,
  listAccountSnapshot,
  withPlatformSql,
} from '../../../test/helpers/credit-batch-walk-fixture.js';

describe('积分全量对账分批走完真机验收', () => {
  const suite = createCreditBatchWalkSuite('credit-batch-walk-it');
  beforeEach(suite.ensureReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);
  afterAll(suite.cleanup, 120_000);

  it('AC-01/02/17：201 户末户漂移可修复，199/200 与 batchSize=10 均全量覆盖', async () => {
    const before = await listAccountSnapshot(suite.dbHandle);
    const ids201 = await suite.openMany(201);
    const ordered = await suite.orderedCreated(ids201);
    const last = ordered[ordered.length - 1]!;
    const sameMs = ordered.filter((row) => row.createdAtText.slice(0, 20) === last.createdAtText.slice(0, 20));
    if (sameMs.length < 2) {
      const peer = ordered[ordered.length - 2]!;
      await withPlatformSql(suite.dbHandle, (query) =>
        query(`UPDATE credit_accounts SET created_at = $1::timestamptz WHERE tenant_id = $2`, [
          `${last.createdAtText.slice(0, 20)}111111+00`,
          peer.tenantId,
        ]),
      );
      await withPlatformSql(suite.dbHandle, (query) =>
        query(`UPDATE credit_accounts SET created_at = $1::timestamptz WHERE tenant_id = $2`, [
          `${last.createdAtText.slice(0, 20)}222222+00`,
          last.tenantId,
        ]),
      );
    }
    await driftRedisAvailable(suite.app.creditCenter.creditGate, last.tenantId);

    let freezeAt = '' as PgTimestamptz;
    const visited: TenantId[] = [];
    const realStore = createPgCreditStore(suite.dbHandle.db);
    const store: CreditStorePort = {
      ...realStore,
      async readPlatformNowText(tx) {
        freezeAt = await realStore.readPlatformNowText(tx);
        return freezeAt;
      },
    };
    const jobs = suite.jobsWith({ store, visited });
    const recon = await jobs.reconciliationJob.runOnce({ batchSize: 50 });
    expect(recon.completed).toBe(true);
    expect(recon.unfinished).toBe(0);

    const expected = await withPlatformSql(suite.dbHandle, async (query) => {
      const res = await query(
        `SELECT tenant_id FROM credit_accounts WHERE created_at <= $1::timestamptz ORDER BY created_at, tenant_id`,
        [freezeAt],
      );
      return res.rows.map((r) => String(r.tenant_id) as TenantId);
    });
    expect(new Set(visited)).toEqual(new Set(expected));
    for (const row of before) expect(visited).toContain(row.tenantId);
    for (const id of ids201) expect(visited).toContain(id);
    expect((await suite.app.creditCenter.creditGate.getSnapshot(last.tenantId))?.available).toBe(20);

    const before199 = await listAccountSnapshot(suite.dbHandle);
    const ids199 = await suite.openMany(199);
    const last199 = (await suite.orderedCreated(ids199)).at(-1)!;
    await driftRedisAvailable(suite.app.creditCenter.creditGate, last199.tenantId);
    const visited199: TenantId[] = [];
    const recon199 = await suite.jobsWith({ visited: visited199 }).reconciliationJob.runOnce({ batchSize: 80 });
    expect(recon199.unfinished).toBe(0);
    for (const row of before199) expect(visited199).toContain(row.tenantId);
    for (const id of ids199) expect(visited199).toContain(id);
    expect((await suite.app.creditCenter.creditGate.getSnapshot(last199.tenantId))?.available).toBe(20);

    const before200 = await listAccountSnapshot(suite.dbHandle);
    const ids200 = await suite.openMany(200);
    const last200 = (await suite.orderedCreated(ids200)).at(-1)!;
    await driftRedisAvailable(suite.app.creditCenter.creditGate, last200.tenantId);
    const visited200: TenantId[] = [];
    const recon200 = await suite.jobsWith({ visited: visited200 }).reconciliationJob.runOnce();
    expect(recon200.unfinished).toBe(0);
    for (const row of before200) expect(visited200).toContain(row.tenantId);
    for (const id of ids200) expect(visited200).toContain(id);
    expect((await suite.app.creditCenter.creditGate.getSnapshot(last200.tenantId))?.available).toBe(20);

    await suite.openMany(21);
    const expected21 = await listAccountSnapshot(suite.dbHandle);
    const visited21: TenantId[] = [];
    const recon21 = await suite.jobsWith({ visited: visited21 }).reconciliationJob.runOnce({ batchSize: 10 });
    expect(recon21.unfinished).toBe(0);
    expect(visited21).toEqual(expected21.map((row) => row.tenantId));
  }, 180_000);

  it('AC-03/04/05/14：同微秒不漏扫，首户失败不挡末户，重跑幂等', async () => {
    const ids = await suite.openMany(3);
    const stamp = (await listAccountSnapshot(suite.dbHandle)).find((r) => r.tenantId === ids[0])!.createdAtText;
    await withPlatformSql(suite.dbHandle, async (query) => {
      for (const id of ids) {
        await query(`UPDATE credit_accounts SET created_at = $1::timestamptz WHERE tenant_id = $2`, [stamp, id]);
      }
    });
    const ordered = await suite.orderedCreated(ids);
    await driftRedisAvailable(suite.app.creditCenter.creditGate, ordered[2]!.tenantId);
    const visited: TenantId[] = [];
    const recon = await suite.jobsWith({ visited }).reconciliationJob.runOnce({ batchSize: 2 });
    expect(recon.unfinished).toBe(0);
    for (const id of ids) expect(visited).toContain(id);
    expect((await suite.app.creditCenter.creditGate.getSnapshot(ordered[2]!.tenantId))?.available).toBe(20);

    const failIds = await suite.openMany(201);
    const failOrdered = await suite.orderedCreated(failIds);
    const first = failOrdered[0]!.tenantId;
    const last = failOrdered[failOrdered.length - 1]!.tenantId;
    await driftRedisAvailable(suite.app.creditCenter.creditGate, last);
    const visitedFail: TenantId[] = [];
    let failOnce = true;
    const failJobs = suite.jobsWith({
      visited: visitedFail,
      reconcile: async (...args) => {
        if (failOnce && args[1] === first) {
          failOnce = false;
          throw new Error('inject first account failure');
        }
        return suite.app.creditCenter.creditService.reconcileAccount(...args);
      },
    });
    const failRes = await failJobs.reconciliationJob.runOnce({ batchSize: 50 });
    expect(failRes.failed).toBe(1);
    expect(failRes.unfinished).toBe(0);
    expect(visitedFail).toContain(last);
    expect((await suite.app.creditCenter.creditGate.getSnapshot(last))?.available).toBe(20);

    const aligned = failOrdered[1]!.tenantId;
    const beforeLedger = await withPlatformSql(suite.dbHandle, (query) =>
      query(
        `SELECT
           (SELECT total_remaining_points FROM credit_accounts WHERE tenant_id = $1) AS account_points,
           (SELECT COALESCE(SUM(remaining_points),0) FROM credit_buckets WHERE tenant_id = $1) AS bucket_points,
           (SELECT COUNT(*)::int FROM credit_ledger WHERE tenant_id = $1) AS ledger_n`,
        [aligned],
      ),
    );
    const beforeAvail = (await suite.app.creditCenter.creditGate.getSnapshot(aligned))?.available;
    const rerun = await suite.jobsWith().reconciliationJob.runOnce({ batchSize: 50 });
    expect(rerun.unfinished).toBe(0);
    const afterLedger = await withPlatformSql(suite.dbHandle, (query) =>
      query(
        `SELECT
           (SELECT total_remaining_points FROM credit_accounts WHERE tenant_id = $1) AS account_points,
           (SELECT COALESCE(SUM(remaining_points),0) FROM credit_buckets WHERE tenant_id = $1) AS bucket_points,
           (SELECT COUNT(*)::int FROM credit_ledger WHERE tenant_id = $1) AS ledger_n`,
        [aligned],
      ),
    );
    expect(afterLedger.rows[0]).toEqual(beforeLedger.rows[0]);
    expect((await suite.app.creditCenter.creditGate.getSnapshot(aligned))?.available).toBe(beforeAvail);

    const retryVisited: TenantId[] = [];
    const retry = await suite.jobsWith({ visited: retryVisited }).reconciliationJob.runOnce({ batchSize: 50 });
    expect(retry.failed).toBe(0);
    expect(retryVisited).toContain(first);
  }, 180_000);
});
