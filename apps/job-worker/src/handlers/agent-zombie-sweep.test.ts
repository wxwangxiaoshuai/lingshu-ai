import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agentRunRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentTurnRepository,
  createDbPool,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createLogger, IdFactory } from '@lingshu/shared';
import { createAgentZombieRunSweepJob } from './agent-zombie-sweep.js';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const logger = createLogger('test-agent-zombie-sweep');

describe.skipIf(!testDbUrl)('CHG-03 orphan RUNNING agent_run sweep (PG integration)', () => {
  let dbHandle: DbPoolHandle;
  const tenantId = IdFactory.tenant();
  const userId = IdFactory.user();
  const sessionId = IdFactory.session();

  beforeAll(async () => {
    dbHandle = createDbPool({ connectionString: testDbUrl!, logger });
  });

  afterAll(async () => {
    await dbHandle.pool.query('DELETE FROM agent_runs WHERE tenant_id = $1', [tenantId]);
    await dbHandle.pool.query('DELETE FROM agent_turns WHERE tenant_id = $1', [tenantId]);
    await dbHandle.pool.query('DELETE FROM agent_threads WHERE tenant_id = $1', [tenantId]);
    await dbHandle.pool.query('DELETE FROM agent_sessions WHERE tenant_id = $1', [tenantId]);
    await dbHandle.close();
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
      await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
        turnId: finishedTurn.turnId,
        fencingToken: 0,
        targetStatus: 'COMPLETED',
      });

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

    // 模拟 runningTurn 处于 RUNNING 租约态
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await agentTurnRepository.claimNextRunnableTurnPlatform(tx, {
        workerId: 'worker_alive',
        leaseTtlMs: 30_000,
        capabilities: [{ agentCode: '*', minStateSchemaVersion: 1, maxStateSchemaVersion: 1 }],
      });
    });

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
