import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createPgCreditStore } from '@lingshu/core-domains/credit';
import { createRedisLock } from '@lingshu/redis';
import { RedisKeys } from '@lingshu/shared';
import { BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS } from '../../../test/helpers/batch-walk-serial-lock.js';
import { createCreditBatchWalkSuite } from '../../../test/helpers/credit-batch-walk-suite.js';
import { driftRedisAvailable, listAccountSnapshot, withPlatformSql } from '../../../test/helpers/credit-batch-walk-fixture.js';

describe('积分全量对账锁续期与失锁停止真机验收', () => {
  const suite = createCreditBatchWalkSuite('credit-batch-walk-lock-it');
  beforeEach(suite.ensureReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);
  afterAll(suite.cleanup, 120_000);

  it('AC-11/15：超过 60 秒后第二份仍跳过，失锁后停止后续副作用', async () => {
    const ids = await suite.openMany(3);
    const ordered = await suite.orderedCreated(ids);
    await driftRedisAvailable(suite.app.creditCenter.creditGate, ordered[2]!.tenantId);
    let delayed = false;
    const lock = createRedisLock(suite.redisHandle.client);
    const slowJobs = suite.jobsWith({
      lock: {
        ...lock,
        acquire: (opts) => {
          // 缩短固定上限以复现旧实现；生产选择的持续续租模式原样交给 Redis。
          const options = 'maxDurationMs' in opts && opts.maxDurationMs !== 'until-release'
            ? { ...opts, maxDurationMs: 1_200 }
            : opts;
          return lock.acquire(options);
        },
      },
      reconcile: async (...args) => {
        // 全量对账会先扫共享库旧账户，必须从第一户就开始放慢，否则 61 秒时任务可能已经结束
        if (!delayed) {
          delayed = true;
          await new Promise((r) => setTimeout(r, 65_000));
        }
        return suite.app.creditCenter.creditService.reconcileAccount(...args);
      },
    });
    const firstRun = slowJobs.reconciliationJob.runOnce({ batchSize: 1 });
    await new Promise((r) => setTimeout(r, 61_000));
    const second = await suite.jobsWith().reconciliationJob.runOnce({ batchSize: 1 });
    expect(second.skipped).toBe(true);
    const firstRes = await firstRun;
    expect(firstRes.unfinished).toBe(0);
    expect((await suite.app.creditCenter.creditGate.getSnapshot(ordered[2]!.tenantId))?.available).toBe(20);

    const lockIds = await suite.openMany(3);
    const lockOrdered = await suite.orderedCreated(lockIds);
    await driftRedisAvailable(suite.app.creditCenter.creditGate, lockOrdered[2]!.tenantId);
    const beforeLedger = await withPlatformSql(suite.dbHandle, (query) =>
      query(`SELECT COUNT(*)::int AS n FROM credit_ledger WHERE tenant_id = $1`, [lockOrdered[2]!.tenantId]),
    );
    let processed = 0;
    const lostJobs = suite.jobsWith({
      reconcile: async (...args) => {
        const res = await suite.app.creditCenter.creditService.reconcileAccount(...args);
        processed += 1;
        if (processed === 1) {
          await suite.redisHandle.client.del(RedisKeys.system('lock', 'credit:job:reconciliation'));
        }
        return res;
      },
    });
    const lost = await lostJobs.reconciliationJob.runOnce({ batchSize: 1 });
    expect(lost.lostLock).toBe(true);
    expect(lost.completed).toBe(false);
    expect(lost.unfinished).toBeGreaterThan(0);
    expect((await suite.app.creditCenter.creditGate.getSnapshot(lockOrdered[2]!.tenantId))?.available).toBe(999_999);
    const afterLedger = await withPlatformSql(suite.dbHandle, (query) =>
      query(`SELECT COUNT(*)::int AS n FROM credit_ledger WHERE tenant_id = $1`, [lockOrdered[2]!.tenantId]),
    );
    expect(afterLedger.rows[0]?.n).toBe(beforeLedger.rows[0]?.n);
    expect(await suite.redisHandle.client.exists(RedisKeys.system('lock', 'credit:job:reconciliation'))).toBe(0);
  }, 420_000);

  it.each(['specified', 'full'] as const)('AC-15：%s 在查询账户期间失锁，保留当前户待处理', async (mode) => {
    const [tenantId] = await suite.openMany(1);
    const id = tenantId!;
    await driftRedisAvailable(suite.app.creditCenter.creditGate, id);
    await withPlatformSql(suite.dbHandle, (query) =>
      query("UPDATE credit_buckets SET expires_at = now() - interval '1 day' WHERE tenant_id = $1", [id]),
    );
    const realStore = createPgCreditStore(suite.dbHandle.db);
    const store: typeof realStore = {
      ...realStore,
      async findAccount(tx, candidateId) {
        const account = await realStore.findAccount(tx, candidateId);
        if (candidateId === id) {
          await suite.redisHandle.client.del(RedisKeys.system('lock', 'credit:job:reconciliation'));
        }
        return account;
      },
    };
    const snapshot = await listAccountSnapshot(suite.dbHandle);
    const preceding = snapshot.findIndex((row) => row.tenantId === id);
    const result = await suite.jobsWith({ store }).reconciliationJob.runOnce(
      mode === 'specified' ? { tenantId: id } : { batchSize: 1 },
    );
    expect(result).toMatchObject({ completed: false, lostLock: true, failed: 0 });
    expect(result.scanned).toBe(mode === 'specified' ? 0 : preceding);
    expect(result.unfinished).toBe(mode === 'specified' ? 1 : snapshot.length - preceding);
    expect((await suite.app.creditCenter.creditGate.getSnapshot(id))?.available).toBe(999_999);
    const expirations = await withPlatformSql(suite.dbHandle, (query) =>
      query("SELECT 1 FROM credit_ledger WHERE tenant_id = $1 AND entry_type = 'EXPIRE'", [id]),
    );
    expect(expirations.rows).toHaveLength(0);
  });

});
