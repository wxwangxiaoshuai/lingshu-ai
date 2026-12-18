import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  agentRunRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentTurnRepository,
  createDbPool,
  withTenantTransaction,
  withPlatformAdminTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { deleteTestAgentTenantRows } from '@lingshu/db/test-run';
import { createLogger, IdFactory } from '@lingshu/shared';
import { createAgentZombieRunSweepJob } from './agent-zombie-sweep.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const logger = createLogger('test-agent-zombie-sweep');

describe('CHG-03 orphan RUNNING agent_run sweep (PG integration)', () => {
  let dbHandle: DbPoolHandle;
  const tenantId = IdFactory.tenant();
  const userId = IdFactory.user();
  const sessionId = IdFactory.session();
  const threadIdRef = { value: '' };
  const finishedTurnIdRef = { value: '' };
  const runningTurnIdRef = { value: '' };

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true });
    dbHandle = createDbPool({ connectionString: testDbUrl!, logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    if (!dbHandle) return;
    try {
      await withPlatformAdminTransaction(dbHandle.db, tx => deleteTestAgentTenantRows(tx, tenantId));
    } finally {
      await dbHandle.close();
    }
  });

  it('sweeps orphan RUNNING run whose turn is no longer RUNNING, and leaves active RUNNING turn untouched', async () => {
    const staleStartedAt = new Date(Date.now() - 20 * 60 * 1000);
    const orphanRunId = IdFactory.agentRun();
    const activeRunId = IdFactory.agentRun();

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentSessionRepository.create(tx, tenantId, {
        id: sessionId,
        createdBy: userId,
        title: '孤立 Run 收口测试',
      });
      const thread = await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, tenantId, {
        sessionId,
        agentCode: 'orchestrator',
      });

      const finishedTurn = await agentTurnRepository.intakeMessage(tx, tenantId, {
        sessionId,
        thread,
        triggeredBy: userId,
        actorRole: 'tenant_owner',
        traceId: IdFactory.trace(),
        clientRequestId: `orphan_req_${orphanRunId}`,
        content: '已完成的 Turn',
        fileIds: [],
      });
      threadIdRef.value = finishedTurn.threadId;
      finishedTurnIdRef.value = finishedTurn.turnId;
      const runningTurn = await agentTurnRepository.intakeMessage(tx, tenantId, {
        sessionId,
        thread,
        triggeredBy: userId,
        actorRole: 'tenant_owner',
        traceId: IdFactory.trace(),
        clientRequestId: `active_req_${activeRunId}`,
        content: '正在运行的 Turn',
        fileIds: [],
      });

      runningTurnIdRef.value = runningTurn.turnId;
      await agentRunRepository.create(tx, tenantId, {
        id: orphanRunId,
        sessionId,
        threadId: finishedTurn.threadId,
        turnId: finishedTurn.turnId,
        triggeredBy: userId,
        traceId: IdFactory.trace(),
        idempotencyKey: `${finishedTurn.turnId}:fencing:1`,
        agentCode: 'orchestrator',
        thinkingMode: 'AUTO',
        outputComplianceMode: 'POST_AUDIT_ANNOTATE',
        maxSteps: 6,
        maxRunCredits: 100,
        startedAt: staleStartedAt,
      });

      await agentRunRepository.create(tx, tenantId, {
        id: activeRunId,
        sessionId,
        threadId: runningTurn.threadId,
        turnId: runningTurn.turnId,
        triggeredBy: userId,
        traceId: IdFactory.trace(),
        idempotencyKey: `${runningTurn.turnId}:fencing:1`,
        agentCode: 'orchestrator',
        thinkingMode: 'AUTO',
        outputComplianceMode: 'POST_AUDIT_ANNOTATE',
        maxSteps: 6,
        maxRunCredits: 100,
        startedAt: staleStartedAt,
      });
    });

    // 确定性构造 Turn 状态（不依赖全局 claim，避免共享库中其他排队 Turn 干扰）：
    // finishedTurn -> COMPLETED，runningTurn -> 持有有效租约的 RUNNING
    const turns = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.listByThread(tx, tenantId, threadIdRef.value as never),
    );
    expect(turns.length).toBe(2);
    const client = await dbHandle.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.is_platform_admin', 'true', true)");
      await client.query("UPDATE agent_turns SET status = 'COMPLETED', finished_at = now() WHERE tenant_id = $1 AND id = $2", [tenantId, finishedTurnIdRef.value]);
      await client.query(
        "UPDATE agent_turns SET status = 'RUNNING', lease_owner = 'worker_alive', lease_expires_at = now() + interval '30 seconds', lease_fencing_token = 1 WHERE tenant_id = $1 AND id = $2",
        [tenantId, runningTurnIdRef.value],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    const job = createAgentZombieRunSweepJob({ db: dbHandle.db, logger });
    const res = await job.runOnce({ staleThresholdMs: 5 * 60 * 1000 });
    expect(res.swept).toBeGreaterThanOrEqual(1);

    const [orphanAfter, activeAfter] = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      Promise.all([
        agentRunRepository.findById(tx, tenantId, orphanRunId),
        agentRunRepository.findById(tx, tenantId, activeRunId),
      ]),
    );
    expect(orphanAfter?.status).toBe('ABORTED');
    expect(orphanAfter?.errorCode).toBe('AGENT_WORKER_CRASHED');
    expect(activeAfter?.status).toBe('RUNNING');
  });
});
