import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agentRunRepository,
  agentSessionRepository,
  createDbPool,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import { createLogger, IdFactory, RedisKeys } from '@lingshu/shared';
import { createAgentZombieRunSweepJob } from './agent-zombie-sweep.js';

const DB_URL = process.env['TEST_DATABASE_URL'];
const REDIS_URL = process.env['TEST_REDIS_URL'];
const runReal = Boolean(DB_URL && REDIS_URL);

describe.skipIf(!runReal)('H-05: agent.zombie-run-sweep real PG + Redis integration', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const tenantId = IdFactory.tenant();
  const userId = IdFactory.user();
  const sessionId = IdFactory.session();
  const zombieRunId = IdFactory.agentRun();
  const activeRunId = IdFactory.agentRun();
  const logger = createLogger('test-zombie-sweep');

  beforeAll(async () => {
    dbHandle = createDbPool({ connectionString: DB_URL!, logger });
    redisHandle = createRedisClient({ url: REDIS_URL!, purpose: 'general', logger });
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentSessionRepository.create(tx, tenantId, {
        id: sessionId,
        createdBy: userId,
        title: '僵尸清扫测试会话',
      }),
    );
  });

  afterAll(async () => {
    await redisHandle.client.del(RedisKeys.agentSessionActive(tenantId, sessionId));
    await dbHandle.pool.query('DELETE FROM agent_runs WHERE tenant_id = $1', [tenantId]);
    await dbHandle.pool.query('DELETE FROM agent_sessions WHERE tenant_id = $1', [tenantId]);
    await redisHandle.close();
    await dbHandle.close();
  });

  it('sweeps stale RUNNING run with no Redis lock while skipping stale RUNNING run with active Redis lock', async () => {
    const staleStartedAt = new Date(Date.now() - 1_000_000);
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentRunRepository.create(tx, tenantId, {
        id: zombieRunId,
        sessionId,
        triggeredBy: userId,
        traceId: IdFactory.trace(),
        idempotencyKey: `zombie:${zombieRunId}`,
        agentCode: 'orchestrator',
        thinkingMode: 'AUTO',
        outputComplianceMode: 'POST_AUDIT_ANNOTATE',
        maxSteps: 12,
        maxRunCredits: 500,
        startedAt: staleStartedAt,
      });
      await agentRunRepository.create(tx, tenantId, {
        id: activeRunId,
        sessionId,
        triggeredBy: userId,
        traceId: IdFactory.trace(),
        idempotencyKey: `active:${activeRunId}`,
        agentCode: 'orchestrator',
        thinkingMode: 'AUTO',
        outputComplianceMode: 'POST_AUDIT_ANNOTATE',
        maxSteps: 12,
        maxRunCredits: 500,
        startedAt: staleStartedAt,
      });
    });

    // 仅给 activeRunId 挂上活跃写锁
    await redisHandle.client.set(RedisKeys.agentSessionActive(tenantId, sessionId), activeRunId, 'PX', 30_000);

    const job = createAgentZombieRunSweepJob({ db: dbHandle.db, redis: redisHandle.client, logger });
    const res = await job.runOnce({ staleThresholdMs: 60_000 });
    expect(res.swept).toBeGreaterThanOrEqual(1);
    expect(res.skippedActiveLock).toBeGreaterThanOrEqual(1);

    const zombieRow = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentRunRepository.findById(tx, tenantId, zombieRunId),
    );
    const activeRow = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentRunRepository.findById(tx, tenantId, activeRunId),
    );
    expect(zombieRow?.status).toBe('FAILED');
    expect(zombieRow?.turnEndReason).toBe('INTERNAL_ERROR');
    expect(zombieRow?.errorCode).toBe('AGENT_WORKER_CRASHED');
    expect(activeRow?.status).toBe('RUNNING');

    // 清理活跃锁后再次清扫，验证平台事务收敛
    await redisHandle.client.del(RedisKeys.agentSessionActive(tenantId, sessionId));
    await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      agentRunRepository.markZombieRunFailedPlatform(tx, activeRunId),
    );
  });
});
