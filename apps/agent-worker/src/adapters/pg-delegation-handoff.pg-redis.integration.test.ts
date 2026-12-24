import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createPgDurableStore,
  createToolPlane,
  runDeterministicTurnRecovery,
  type LlmRecoveryPort,
} from '@lingshu/agent-runtime';
import {
  agentEventRepository,
  agentLedgerRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentTurnRepository,
  createDbPool,
  tenantRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  IdFactory,
  WORKBENCH_DEFAULT_INTAKE_POLICY,
  createLogger,
  type AgentRunId,
  type AgentThreadId,
  type AgentTurnId,
  type SessionId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { createPgDelegationDispatchAdapter } from './pg-delegation-handoff.adapter.js';
import { requireTestEnv, requiredDatabaseUrl, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

describe('PgDelegationDispatchAdapter & SYNC_WAIT recovery (real PG + Redis)', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const tenantId: TenantId = IdFactory.tenant();
  const userId: UserId = IdFactory.user();
  const sessionId: SessionId = IdFactory.session();
  let parentThreadId: AgentThreadId;
  let parentTurnId: AgentTurnId;
  const parentRunId: AgentRunId = IdFactory.agentRun();
  const logger = createLogger('worker-delegation-test');

  const ownerCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId,
    role: 'tenant_owner',
  };

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    const live = requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: requiredDatabaseUrl(live) });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: live.redisUrl!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await tenantRepository.create(tx, {
        id: tenantId,
        name: `Worker委派集成测试_${tenantId.slice(-6)}`,
        industry: 'retail',
      });
      await agentSessionRepository.create(tx, tenantId, {
        id: sessionId,
        createdBy: userId,
        agentCode: 'orchestrator',
        title: 'Worker 真实委派与恢复测试会话',
      });
      const thread = await agentThreadRepository.createPrimaryIfAbsent(tx, tenantId, {
        sessionId,
        agentCode: 'orchestrator',
        intakePolicy: WORKBENCH_DEFAULT_INTAKE_POLICY,
      });
      parentThreadId = thread.id as AgentThreadId;
      const receipt = await agentTurnRepository.intakeMessage(tx, tenantId, {
        sessionId,
        thread,
        triggeredBy: userId,
        actorRole: 'tenant_owner',
        traceId: ownerCtx.traceId,
        clientRequestId: `parent_init_${sessionId}`,
        content: '并行委派两位数字员工并等待汇总',
        fileIds: [],
      });
      parentTurnId = receipt.turnId;

      const evts = await agentEventRepository.appendEventsAtomic(tx, tenantId, {
        sessionId,
        threadId: parentThreadId,
        turnId: parentTurnId,
        runId: parentRunId,
        events: [
          {
            eventType: 'assistant/message',
            payloadJson: {
              text: '',
              toolCalls: [
                {
                  toolCallId: 'tc_batch_sync_1',
                  toolName: 'delegate_to_agent',
                  args: { mode: 'SYNC_WAIT', tasks: [] },
                },
              ],
            },
          },
        ],
      });
      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: IdFactory.agentLedgerEntry(),
        sessionId,
        threadId: parentThreadId,
        turnId: parentTurnId,
        originRunId: parentRunId,
        stepSeq: 1,
        entryKind: 'LLM_STEP',
        idempotencyKey: `llm:${parentTurnId}:step:1`,
        status: 'COMPLETED',
        resultJson: {
          text: '',
          toolCalls: [
            {
              toolCallId: 'tc_batch_sync_1',
              toolName: 'delegate_to_agent',
              args: { mode: 'SYNC_WAIT', tasks: [] },
            },
          ],
        },
        appliedAtEventSeq: evts[0],
      });
    });

    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.execute(
        `UPDATE agent_turns SET status = 'RUNNING', lease_fencing_token = 1, lease_owner = 'test_worker', lease_expires_at = NOW() + INTERVAL '5 minutes' WHERE tenant_id = '${tenantId}' AND id = '${parentTurnId}'`,
      );
    });
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.execute(`DELETE FROM agent_ledger_entries WHERE tenant_id = '${tenantId}'`);
      await tx.execute(`DELETE FROM agent_events WHERE tenant_id = '${tenantId}'`);
      await tx.execute(`DELETE FROM agent_thread_states WHERE tenant_id = '${tenantId}'`);
      await tx.execute(`DELETE FROM agent_turns WHERE tenant_id = '${tenantId}'`);
      await tx.execute(`DELETE FROM agent_threads WHERE tenant_id = '${tenantId}'`);
      await tx.execute(`DELETE FROM agent_sessions WHERE tenant_id = '${tenantId}'`);
      await tx.execute(`DELETE FROM tenants WHERE id = '${tenantId}'`);
    });
    await redisHandle.close();
    await dbHandle.close();
  });

  it('spawns real child threads, stays idempotent on replay, extends parent deadline on child HITL, and aggregates tool/result on recovery', async () => {
    const adapter = createPgDelegationDispatchAdapter({
      db: dbHandle.db,
      redis: redisHandle.client,
    });

    const batchInput = {
      sessionId,
      parentThreadId,
      parentTurnId,
      parentRunId,
      parentStepSeq: 1,
      toolCallId: 'tc_batch_sync_1',
      parentFencingToken: 1,
      parentDepth: 0,
      parentAllowedTools: ['kb_search', 'delegate_to_agent', 'handoff_to_agent'],
      remainingParentCredits: 200,
      mode: 'SYNC_WAIT' as const,
      tasks: [
        { toAgentCode: 'ops_analyst', goal: '分析近7天客流', contextSummary: '静安店客流下降' },
        { toAgentCode: 'content_creator', goal: '生成复购活动文案', contextSummary: '面向老客复购' },
      ],
    };

    // 1. 首次派发：真实创建 2 个子线程与子 Turn
    const first = await adapter.dispatchBatch(ownerCtx, batchInput);
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error('expected ok');
    expect(first.spawned).toHaveLength(2);

    const eventsAfterFirst = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentEventRepository.listBySessionAfterSeq(tx, tenantId, sessionId, 0, 50),
    );
    const cardCountAfterFirst = eventsAfterFirst.filter((e) => e.eventType === 'a2ui/surface').length;
    expect(cardCountAfterFirst).toBe(1);

    // 2. 相同 toolCallId 幂等重放：返回同一批 spawned，不报错、不重复发卡
    const replayed = await adapter.dispatchBatch(ownerCtx, batchInput);
    expect(replayed.ok).toBe(true);
    if (!replayed.ok) throw new Error('expected ok');
    expect(replayed.spawned.map((s) => s.delegationId)).toEqual(first.spawned.map((s) => s.delegationId));

    const eventsAfterReplay = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentEventRepository.listBySessionAfterSeq(tx, tenantId, sessionId, 0, 50),
    );
    expect(eventsAfterReplay.filter((e) => e.eventType === 'a2ui/surface')).toHaveLength(1);

    // 3. 子任务触发审批时顺延父 DELEGATION 账本 deadlineAt
    const extendedDeadline = new Date(Date.now() + 24 * 60 * 60 * 1_000);
    await adapter.extendParentDelegationDeadline(ownerCtx, {
      childThreadId: first.spawned[0]!.childThreadId,
      newDeadlineAt: extendedDeadline,
    });
    const entryAfterExtend = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentLedgerRepository.findDelegationByDelegationId(tx, tenantId, first.spawned[0]!.delegationId),
    );
    expect(entryAfterExtend?.deadlineAt?.getTime()).toBeGreaterThanOrEqual(extendedDeadline.getTime() - 1000);

    // 4. 父 Turn 进入 WAITING，两个子任务依次回报完成 -> 第一个不唤醒，第二个唤醒父 Turn
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.transitionStatusFenced(tx, tenantId, {
        turnId: parentTurnId,
        fencingToken: 1,
        targetStatus: 'WAITING',
      }),
    );

    const deliver1 = await adapter.deliverChildOutcome(ownerCtx, {
      childThreadId: first.spawned[0]!.childThreadId,
      childTurnId: first.spawned[0]!.childTurnId,
      status: 'COMPLETED',
      summary: '客流分析完成',
    });
    expect(deliver1.wakeTurnId).toBeUndefined();

    const deliver2 = await adapter.deliverChildOutcome(ownerCtx, {
      childThreadId: first.spawned[1]!.childThreadId,
      childTurnId: first.spawned[1]!.childTurnId,
      status: 'FAILED',
      summary: '文案生成失败',
    });
    expect(deliver2.wakeTurnId).toBe(parentTurnId);

    // 5. 父 Turn 唤醒后模拟 Worker 认领（设高 fencingToken 防止本机常驻 dev worker 竞争）并走 runDeterministicTurnRecovery
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.execute(
        `UPDATE agent_turns SET status = 'RUNNING', lease_fencing_token = 999, lease_owner = 'test_worker', lease_expires_at = NOW() + INTERVAL '5 minutes' WHERE tenant_id = '${tenantId}' AND id = '${parentTurnId}'`,
      );
    });
    const parentTurnRow = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.findById(tx, tenantId, parentTurnId),
    );
    const durableStore = createPgDurableStore({
      db: dbHandle.db,
      fileService: {} as never,
      fileQueryPort: {} as never,
      logger,
    });
    const llmRecovery: LlmRecoveryPort = {
      async lookupByIdempotencyKey() {
        return { state: 'NOT_COMPLETED' };
      },
    };
    const toolPlane = createToolPlane({
      tools: [],
      hitlGate: { async evaluateBeforeTool() { return { decision: 'ALLOW' as const }; } },
      logger,
    });

    const recovered = await runDeterministicTurnRecovery({
      ctx: ownerCtx,
      turn: parentTurnRow!,
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      fencingToken: Number(parentTurnRow!.leaseFencingToken),
      durableStore,
      llmRecovery,
      toolPlane,
      signal: new AbortController().signal,
      logger,
    });
    expect(recovered.action).toBe('RESUME_LOOP');
    const toolMsgs = recovered.loopMessages.filter((m) => m.role === 'tool');
    expect(toolMsgs).toHaveLength(1);
    const parsedBatch = JSON.parse(String(toolMsgs[0]?.content)) as Array<{ status: string }>;
    expect(parsedBatch.map((x) => x.status).sort()).toEqual(['COMPLETED', 'FAILED']);
  });
});
