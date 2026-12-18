import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDbPool, tenantRepository, tenants, withPlatformAdminTransaction, type DbPoolHandle } from '@lingshu/db';
import { deleteKbPilotTenantChildren, deleteMarkedKbPilotUserChildren, reclaimMarkedRows } from '@lingshu/db/test-run';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import { createTestRun, testRunRedisKeys, type TestRun, type TestRunReclaimInput } from '@lingshu/redis/test-run';
import { createLogger, IdFactory } from '@lingshu/shared';
import { assertTestPing, requireTestEnv, requiredDatabaseUrl, testRunMarker, TEST_RUN_STALE_MS, runSuiteSetupOnce } from '@lingshu/shared/test-env';

describe('知识库夹具 PostgreSQL 与 Redis 中断回收', () => {
  let db: DbPoolHandle;
  let redis: RedisHandle;
  const runs: TestRun[] = [];

  const reclaim = (input: TestRunReclaimInput) => withPlatformAdminTransaction(db.db, tx =>
    reclaimMarkedRows(tx, { ...input, deleteTenantChildren: deleteKbPilotTenantChildren,
      deleteUserChildren: (userTx, userId) => deleteMarkedKbPilotUserChildren(userTx, userId, input.runId) }),
  );

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    const live = requireTestEnv({ database: true, redis: true });
    const logger = createLogger('kb-test-run-recovery', 'silent');
    db = createDbPool({ connectionString: requiredDatabaseUrl(live), logger });
    redis = createRedisClient({ url: live.redisUrl!, purpose: 'general', logger });
    await assertTestPing(await db.ping(), 'PostgreSQL');
    await assertTestPing(await redis.ping(), 'Redis');
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    try {
      for (const run of runs.reverse()) await run.finish();
    } finally {
      await db?.close();
      await redis?.close();
    }
  });

  async function seed(run: TestRun) {
    const tenantId = IdFactory.tenant();
    const key = `ls:${tenantId}:test:${run.runId}`;
    await run.trackTenant(tenantId);
    await run.trackRedisKey(key);
    await withPlatformAdminTransaction(db.db, tx =>
      tx.insert(tenants).values({ id: tenantId, name: `${testRunMarker(run.runId)}中断回收` }),
    );
    await redis.client.set(key, '1');
    return { tenantId, key };
  }

  it('无 PG 回收器时保留凭据，下一次具备回收器的运行只清理超时数据', async () => {
    const active = await createTestRun(redis.client, { reclaimMarkedPg: reclaim });
    runs.push(active);
    const activeData = await seed(active);
    const stale = await createTestRun(redis.client, {
      now: () => Date.now() - TEST_RUN_STALE_MS - 5_000,
      reclaimMarkedPg: reclaim,
    });
    runs.push(stale);
    const staleData = await seed(stale);
    const redisOnly = await createTestRun(redis.client);
    runs.push(redisOnly);
    await redisOnly.finish();
    expect(await redis.client.sismember(testRunRedisKeys(stale.runId).index, stale.runId)).toBe(1);
    expect(await redis.client.get(staleData.key)).toBe('1');

    await expect.poll(async () => {
      const sweep = await createTestRun(redis.client, { reclaimMarkedPg: reclaim });
      runs.push(sweep);
      await sweep.finish();
      return redis.client.get(staleData.key);
    }, { timeout: 5_000 }).toBeNull();
    const readTenant = (tenantId: typeof activeData.tenantId) =>
      withPlatformAdminTransaction(db.db, tx => tenantRepository.findById(tx, tenantId));
    expect(await readTenant(staleData.tenantId)).toBeNull();
    expect(await readTenant(activeData.tenantId)).not.toBeNull();
    expect(await redis.client.get(activeData.key)).toBe('1');
    await active.finish();
    expect(await readTenant(activeData.tenantId)).toBeNull();
    expect(await redis.client.get(activeData.key)).toBeNull();
  });
});
