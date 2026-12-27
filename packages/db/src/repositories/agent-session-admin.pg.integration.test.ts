import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { IdFactory, WORKBENCH_DEFAULT_INTAKE_POLICY, createLogger } from '@lingshu/shared';
import { assertTestPing, requireTestEnv, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { eq } from 'drizzle-orm';
import { createDbPool, withPlatformAdminTransaction } from '../client.js';
import { agentRuns, agentSessions } from '../schema/agent.js';
import { agentLedgerEntries, agentThreads, agentTurns } from '../schema/agent-durable.js';
import { tenants, users } from '../schema/tenant.js';
import { agentSessionAdminRepository } from './agent-session-admin.repo.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;

describe('agentSessionAdminRepository PG integration (toolName / hasError / hasActiveRun)', () => {
  const logger = createLogger('test-agent-session-admin');
  let handle: ReturnType<typeof createDbPool>;
  const tenantId = IdFactory.tenant();
  const userId = IdFactory.user();
  const sessToolFailed = IdFactory.session();
  const sessToolReconcile = IdFactory.session();
  const sessToolOkOtherFailed = IdFactory.session();
  const sessActive = IdFactory.session();
  const uniqueTool = `test_tool_obs_${Date.now()}`;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true });
    handle = createDbPool({ connectionString: TEST_DB_URL!, logger });
    await assertTestPing(await handle.ping(), 'PostgreSQL');

    const now = new Date();
    await withPlatformAdminTransaction(handle.db, async (tx) => {
      await tx.insert(tenants).values({
        id: tenantId,
        name: '观测集成测试商户',
        industry: '餐饮',
        status: 'ACTIVE',
      });
      await tx.insert(users).values({
        id: userId,
        tenantId,
        mobile: `138${String(Date.now()).slice(-8)}`,
        passwordHash: 'test_hash_unused',
        displayName: '观测测试员',
        role: 'tenant_owner',
      });

      const makeSession = async (
        sessionId: typeof sessToolFailed,
        title: string,
        turnStatus: 'COMPLETED' | 'RUNNING',
        runStatus: 'COMPLETED' | 'FAILED',
        toolErrorCount: number,
        ledger?: { readonly toolName: string; readonly status: 'COMPLETED' | 'FAILED' | 'NEEDS_RECONCILE' },
      ) => {
        const threadId = IdFactory.agentThread();
        const turnId = IdFactory.agentTurn();
        const runId = IdFactory.agentRun();
        const traceId = IdFactory.trace();
        await tx.insert(agentSessions).values({
          id: sessionId,
          tenantId,
          createdBy: userId,
          agentCode: 'orchestrator',
          title,
          status: 'ACTIVE',
          lastActiveAt: now,
        });
        await tx.insert(agentThreads).values({
          id: threadId,
          tenantId,
          sessionId,
          agentCode: 'orchestrator',
          intakePolicyJson: WORKBENCH_DEFAULT_INTAKE_POLICY,
          status: turnStatus === 'RUNNING' ? 'ACTIVE' : 'COMPLETED',
        });
        await tx.insert(agentTurns).values({
          id: turnId,
          tenantId,
          sessionId,
          threadId,
          triggeredBy: userId,
          actorRole: 'tenant_owner',
          traceId,
          clientRequestId: `req_${sessionId}`,
          queueOrder: 1,
          status: turnStatus,
        });
        await tx.insert(agentRuns).values({
          id: runId,
          tenantId,
          sessionId,
          threadId,
          turnId,
          idempotencyKey: `idem_run_${sessionId}`,
          triggeredBy: userId,
          agentCode: 'orchestrator',
          status: runStatus,
          turnEndReason: runStatus === 'COMPLETED' ? 'COMPLETED' : 'MODEL_ERROR',
          maxSteps: 10,
          maxRunCredits: 100,
          toolCallCount: ledger ? 1 : 0,
          toolSuccessCount: ledger?.status === 'COMPLETED' ? 1 : 0,
          toolErrorCount,
          traceId,
        });
        if (ledger) {
          await tx.insert(agentLedgerEntries).values({
            id: IdFactory.agentLedgerEntry(),
            tenantId,
            sessionId,
            threadId,
            turnId,
            originRunId: runId,
            stepSeq: 1,
            entryKind: 'TOOL_CALL',
            idempotencyKey: `idem_${sessionId}_1`,
            toolName: ledger.toolName,
            toolCallId: `tc_${sessionId}`,
            status: ledger.status,
          });
        }
      };

      // 1. 工具失败但 Run 兜底 COMPLETED（tool_error_count = 1）
      await makeSession(sessToolFailed, '工具失败兜底完成', 'COMPLETED', 'COMPLETED', 1, {
        toolName: uniqueTool,
        status: 'FAILED',
      });
      // 2. 工具进入 NEEDS_RECONCILE
      await makeSession(sessToolReconcile, '工具待核实异常', 'COMPLETED', 'FAILED', 1, {
        toolName: uniqueTool,
        status: 'NEEDS_RECONCILE',
      });
      // 3. 目标工具成功但同会话 Run 失败（不应被 toolName + hasError 误命中）
      await makeSession(sessToolOkOtherFailed, '工具成功但其他失败', 'COMPLETED', 'FAILED', 0, {
        toolName: uniqueTool,
        status: 'COMPLETED',
      });
      // 4. 在途运行中会话
      await makeSession(sessActive, '在途运行中会话', 'RUNNING', 'COMPLETED', 0);
    });
  });

  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    if (!handle) return;
    await withPlatformAdminTransaction(handle.db, async (tx) => {
      await tx.delete(agentLedgerEntries).where(eq(agentLedgerEntries.tenantId, tenantId));
      await tx.delete(agentRuns).where(eq(agentRuns.tenantId, tenantId));
      await tx.delete(agentTurns).where(eq(agentTurns.tenantId, tenantId));
      await tx.delete(agentThreads).where(eq(agentThreads.tenantId, tenantId));
      await tx.delete(agentSessions).where(eq(agentSessions.tenantId, tenantId));
      await tx.delete(users).where(eq(users.tenantId, tenantId));
      await tx.delete(tenants).where(eq(tenants.id, tenantId));
    });
    await handle.close();
  });

  it('toolName + hasError accurately hits FAILED & NEEDS_RECONCILE and keeps hasError badge consistent', async () => {
    const to = new Date(Date.now() + 60_000);
    const from = new Date(Date.now() - 24 * 60 * 60 * 1_000);

    const res = await withPlatformAdminTransaction(handle.db, (tx) =>
      agentSessionAdminRepository.listAdminSessionsPlatform(tx, {
        tenantId,
        toolName: uniqueTool,
        hasError: true,
        from,
        to,
        page: 1,
        pageSize: 20,
      }),
    );

    const ids = res.items.map((i) => i.sessionId).sort();
    expect(ids).toEqual([sessToolFailed, sessToolReconcile].sort());
    // 工具失败但 Run 兜底 COMPLETED 的会话，列表徽章仍应标记 hasError = true
    const fallbackItem = res.items.find((i) => i.sessionId === sessToolFailed);
    expect(fallbackItem?.hasError).toBe(true);
  });

  it('hasActiveRun accurately filters sessions with in-flight turns', async () => {
    const to = new Date(Date.now() + 60_000);
    const from = new Date(Date.now() - 24 * 60 * 60 * 1_000);

    const res = await withPlatformAdminTransaction(handle.db, (tx) =>
      agentSessionAdminRepository.listAdminSessionsPlatform(tx, {
        tenantId,
        hasActiveRun: true,
        from,
        to,
        page: 1,
        pageSize: 20,
      }),
    );

    expect(res.items.map((i) => i.sessionId)).toEqual([sessActive]);
    expect(res.items[0]?.hasActiveRun).toBe(true);
  });
});
