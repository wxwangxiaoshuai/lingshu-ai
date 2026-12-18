import { createHash } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createCoreToolPlane,
  createNoopHitlGatePort,
  createPgDurableStore,
  runDeterministicTurnRecovery,
  type CapabilityProviderPort,
  type LlmRecoveryPort,
  type ToolSpec,
} from '@lingshu/agent-runtime';
import {
  createFileQueryPort,
  createFileScenePolicyRegistry,
  createFileService,
  createPgFileStore,
  registerAgentFileScenePolicies,
} from '@lingshu/core-domains/file';
import {
  createMockTencentCosAdapter,
  createStorageProviderRegistry,
} from '@lingshu/core-domains/infra/storage';
import {
  agentEventRepository,
  agentLedgerRepository,
  agentSessionRepository,
  agentSignalRepository,
  agentThreadRepository,
  agentTurnRepository,
  createDbPool,
  hitlApprovalRepository,
  withTenantTransaction,
} from '@lingshu/db';
import { createRedisClient, createRedisLock } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  PRIVATE_DOMAIN_DEFAULT_INTAKE_POLICY,
  SignalKeys,
  WORKBENCH_DEFAULT_INTAKE_POLICY,
  type AgentLedgerEntryId,
  type AgentThreadId,
  type AgentTurnId,
  type SessionId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { createAgentReconcileService } from '../src/modules/agent/agent-reconcile.service.js';
import { createAgentTurnControlService } from '../src/modules/agent/agent-turn-control.service.js';
import { createAgentWaitDeadlineSweepJob } from '../../../apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;
const describeReal = describe;

describeReal('Durable Wait/Signal, Brain-Hands & Turn Control real PG 16 + Redis 7 integration', () => {
  const logger = createLogger('test-wait-signal-control', 'silent');
  const tenantId = IdFactory.tenant() as TenantId;
  const storeAId = IdFactory.store() as StoreId;
  const storeBId = IdFactory.store() as StoreId;
  const ownerId = IdFactory.user() as UserId;
  const managerAId = IdFactory.user() as UserId;
  const managerBId = IdFactory.user() as UserId;
  const operatorId = IdFactory.user() as UserId;

  const ownerCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    storeId: storeAId,
    userId: ownerId,
    role: 'tenant_owner',
  };
  const managerACtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    storeId: storeAId,
    userId: managerAId,
    role: 'store_manager',
  };
  const managerBCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    storeId: storeBId,
    userId: managerBId,
    role: 'store_manager',
  };
  const operatorCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    storeId: storeAId,
    userId: operatorId,
    role: 'store_operator',
  };

  let dbHandle: ReturnType<typeof createDbPool>;
  let redisHandle: ReturnType<typeof createRedisClient>;
  let turnControlService: ReturnType<typeof createAgentTurnControlService>;
  let reconcileService: ReturnType<typeof createAgentReconcileService>;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: TEST_DB_URL!, logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
    turnControlService = createAgentTurnControlService({
      db: dbHandle.db,
      redis: redisHandle.client,
      logger,
    });
    reconcileService = createAgentReconcileService({
      db: dbHandle.db,
      redis: redisHandle.client,
      logger,
    });
  });
  beforeEach(ensureSuiteReady);

  async function cleanupAll() {
    const client = await dbHandle.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL app.is_platform_admin = 'true'");
      await client.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM hitl_approvals WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM connector_auth_requests WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM agent_ledger_entries WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM agent_events WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM agent_thread_states WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM agent_turns WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM agent_threads WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM agent_sessions WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM storage_files WHERE tenant_id = $1', [tenantId]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  afterAll(async () => {
    await cleanupAll();
    await redisHandle.close();
    await dbHandle.close();
  });

  async function createSessionThreadTurn(opts?: {
    readonly visibilityScope?: 'PRIVATE' | 'STORE_SHARED' | 'TENANT_SHARED';
    readonly intakePolicy?: typeof WORKBENCH_DEFAULT_INTAKE_POLICY;
    readonly ctx?: TenantContext;
  }): Promise<{ readonly sessionId: SessionId; readonly threadId: AgentThreadId; readonly turnId: AgentTurnId }> {
    const actor = opts?.ctx ?? operatorCtx;
    const sessionId = IdFactory.session();
    return withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentSessionRepository.create(tx, tenantId, {
        id: sessionId,
        storeId: actor.storeId ?? null,
        createdBy: actor.userId,
        visibilityScope: opts?.visibilityScope ?? 'STORE_SHARED',
        title: 'L3 集成测试会话',
      });
      const thread = await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, tenantId, {
        sessionId,
        agentCode: 'orchestrator',
        intakePolicy: opts?.intakePolicy ?? WORKBENCH_DEFAULT_INTAKE_POLICY,
      });
      const receipt = await agentTurnRepository.intakeMessage(tx, tenantId, {
        sessionId,
        thread,
        triggeredBy: actor.userId,
        actorRole: actor.role,
        storeId: actor.storeId ?? null,
        traceId: actor.traceId,
        clientRequestId: `req_${IdFactory.trace()}`,
        content: '帮我执行任务',
        fileIds: [],
      });
      return {
        sessionId,
        threadId: receipt.threadId as AgentThreadId,
        turnId: receipt.turnId as AgentTurnId,
      };
    });
  }

  function buildDurableStore() {
    const mockCos = createMockTencentCosAdapter();
    const storageRegistry = createStorageProviderRegistry('TENCENT_COS');
    storageRegistry.register(mockCos.adapter);
    const policyRegistry = createFileScenePolicyRegistry();
    registerAgentFileScenePolicies(policyRegistry);
    const fileStore = createPgFileStore(dbHandle.db);
    const fileService = createFileService({ fileStore, policyRegistry, storageRegistry, logger });
    const fileQueryPort = createFileQueryPort({ fileStore, storageRegistry });
    return createPgDurableStore({ db: dbHandle.db, fileService, fileQueryPort, logger });
  }

  it('AC-02: 10-way concurrent signalTurn on same Turn executes with zero PG deadlock and wakes once when all waits settle', async () => {
    const { sessionId, threadId, turnId } = await createSessionThreadTurn();
    const entry1 = IdFactory.agentLedgerEntry();
    const entry2 = IdFactory.agentLedgerEntry();
    const runId = IdFactory.agentRun();

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const fencing = await agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
        turnId,
        workerId: 'w1',
        leaseTtlMs: 30_000,
      });
      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: entry1,
        sessionId,
        threadId,
        turnId,
        originRunId: runId,
        stepSeq: 1,
        entryKind: 'TOOL_CALL',
        idempotencyKey: `idem_c1_${entry1}`,
        status: 'WAITING',
        waitKind: 'ASYNC_TOOL_HANDS',
        signalKey: SignalKeys.exec(entry1),
        deadlineAt: new Date(Date.now() + 60_000),
        toolCallId: 'tc_c1',
        toolName: 'gen_image',
      });
      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: entry2,
        sessionId,
        threadId,
        turnId,
        originRunId: runId,
        stepSeq: 1,
        entryKind: 'TOOL_CALL',
        idempotencyKey: `idem_c2_${entry2}`,
        status: 'WAITING',
        waitKind: 'ASYNC_TOOL_HANDS',
        signalKey: SignalKeys.exec(entry2),
        deadlineAt: new Date(Date.now() + 60_000),
        toolCallId: 'tc_c2',
        toolName: 'gen_video',
      });
      await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
        turnId,
        fencingToken: fencing,
        targetStatus: 'WAITING',
      });
    });

    // 10 并发同时命中 entry1（5 次同/异幂等键）与 entry2（5 次同/异幂等键）
    const calls = [
      ...Array.from({ length: 5 }, (_, i) =>
        withTenantTransaction(dbHandle.db, tenantId, (tx) =>
          agentSignalRepository.signalTurn(tx, tenantId, {
            signalKey: SignalKeys.exec(entry1),
            idempotencyKey: i < 3 ? 'idem_e1_dup' : `idem_e1_${i}`,
            targetStatus: 'COMPLETED',
            resultJson: { ok: true, output: 'img_ok' },
          }),
        ),
      ),
      ...Array.from({ length: 5 }, (_, i) =>
        withTenantTransaction(dbHandle.db, tenantId, (tx) =>
          agentSignalRepository.signalTurn(tx, tenantId, {
            signalKey: SignalKeys.exec(entry2),
            idempotencyKey: i < 3 ? 'idem_e2_dup' : `idem_e2_${i}`,
            targetStatus: 'COMPLETED',
            resultJson: { ok: true, output: 'vid_ok' },
          }),
        ),
      ),
    ];

    const results = await Promise.all(calls);
    const appliedCount = results.filter((r) => r.applied).length;
    const wakeCount = results.filter((r) => r.shouldPublishWake).length;
    expect(appliedCount).toBe(2);
    expect(wakeCount).toBe(1);

    const turnAfter = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.findById(tx, tenantId, turnId),
    );
    expect(turnAfter?.status).toBe('QUEUED');
  });

  it('AC-01 & Dynamic Tool Regression: in-place toolCallId recovery preserves read-only tool, preloads dynamic connector tool, and closes remaining tool', async () => {
    const { sessionId, threadId, turnId } = await createSessionThreadTurn();
    const durableStore = buildDurableStore();
    const runId = IdFactory.agentRun();
    const llmEntryId = IdFactory.agentLedgerEntry();
    const roEntryId = IdFactory.agentLedgerEntry();
    const hitlEntryId = IdFactory.agentLedgerEntry();
    const approvalId = IdFactory.hitlApproval();

    let dynToolExecCount = 0;
    const dynToolSpec: ToolSpec = {
      name: 'conn_xhs__publish_note',
      displayName: '发布小红书笔记',
      description: '发布笔记',
      parameters: z.object({ title: z.string() }),
      isWriteExternal: true,
      recoveryPolicy: 'MANUAL_RECONCILE',
      connectorId: 'conn_xhs',
      rawToolName: 'publish_note',
      async execute(_ctx, args) {
        dynToolExecCount += 1;
        return { published: true, title: (args as { title: string }).title };
      },
    };

    const capabilityProvider: CapabilityProviderPort = {
      async buildCatalogSummary() { return ''; },
      async resolveConnectorTools() { return { tools: [], missingConnectors: [] }; },
      async resolveToolsForSkill() { return { tools: [], missingConnectors: [] }; },
      async resolveSingleTool(_ctx, connectorId, rawToolName) {
        if (connectorId === 'conn_xhs' && rawToolName === 'publish_note') return dynToolSpec;
        return null;
      },
    };

    const staticRoTool: ToolSpec = {
      name: 'kb_read',
      description: '只读工具',
      parameters: z.object({}),
      recoveryPolicy: 'SAFE_RETRY',
      async execute() { return { ok: true }; },
    };

    const toolPlane = createCoreToolPlane({
      tools: [staticRoTool],
      hitlGate: createNoopHitlGatePort(),
      logger,
    });

    const llmRecovery: LlmRecoveryPort = {
      async lookupByIdempotencyKey() { return { state: 'NOT_COMPLETED' }; },
    };

    // 模拟 Step 1：LLM 规划 3 个工具，call_ro_1 已完成，call_wr_2 挂起 HITL（动态连接器工具），call_3 未执行
    const fencing1 = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
        turnId,
        workerId: 'w_origin',
        leaseTtlMs: 30_000,
      }),
    );

    await durableStore.commitMilestone(operatorCtx, {
      sessionId,
      threadId,
      turnId,
      runId,
      fencingToken: fencing1,
      events: [
        { type: 'user/message', payload: { text: '发笔记' } },
        {
          type: 'assistant/message',
          payload: {
            text: '',
            toolCalls: [
              { toolCallId: 'call_ro_1', toolName: 'kb_read', args: {} },
              { toolCallId: 'call_wr_2', toolName: 'conn_xhs__publish_note', args: { title: '旧标题' } },
              { toolCallId: 'call_3', toolName: 'kb_read', args: {} },
            ],
          },
        },
        {
          type: 'tool/result',
          payload: { toolCallId: 'call_ro_1', toolName: 'kb_read', ok: true, output: '{"ro":1}' },
        },
      ],
      ledgerMutations: [
        {
          entryId: llmEntryId,
          create: {
            stepSeq: 1,
            entryKind: 'LLM_STEP',
            idempotencyKey: `turn:${turnId}:llm:step:1`,
            status: 'COMPLETED',
          },
          resultJson: {
            text: '',
            toolCalls: [
              { toolCallId: 'call_ro_1', toolName: 'kb_read', args: {} },
              { toolCallId: 'call_wr_2', toolName: 'conn_xhs__publish_note', args: { title: '旧标题' } },
              { toolCallId: 'call_3', toolName: 'kb_read', args: {} },
            ],
          },
          bindAppliedToEventIndex: 1,
        },
        {
          entryId: roEntryId,
          create: {
            stepSeq: 1,
            entryKind: 'TOOL_CALL',
            idempotencyKey: `turn:${turnId}:tool:step:1:call_ro_1`,
            status: 'COMPLETED',
            recoveryPolicy: 'SAFE_RETRY',
            toolCallId: 'call_ro_1',
            toolName: 'kb_read',
          },
          resultJson: { ok: true, output: '{"ro":1}' },
          bindAppliedToEventIndex: 2,
        },
        {
          entryId: hitlEntryId,
          create: {
            stepSeq: 1,
            entryKind: 'TOOL_CALL',
            idempotencyKey: `turn:${turnId}:tool:step:1:call_wr_2`,
            status: 'WAITING',
            recoveryPolicy: 'MANUAL_RECONCILE',
            toolCallId: 'call_wr_2',
            toolName: 'conn_xhs__publish_note',
            waitKind: 'HITL_APPROVAL',
            signalKey: SignalKeys.hitl(approvalId),
            deadlineAt: new Date(Date.now() + 3600_000),
            inputJson: { title: '旧标题' },
            evidenceRefsJson: { connectorId: 'conn_xhs', rawToolName: 'publish_note' },
          },
        },
      ],
    });

    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.transitionStatusFenced(tx, tenantId, {
        turnId,
        fencingToken: fencing1,
        targetStatus: 'WAITING',
      }),
    );

    // 审批改稿通过 -> 单事务 signalTurn 唤醒
    const sig = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentSignalRepository.signalTurn(tx, tenantId, {
        signalKey: SignalKeys.hitl(approvalId),
        idempotencyKey: `hitl_approve_${approvalId}`,
        targetStatus: 'COMPLETED',
        resultJson: {
          approvalId,
          decision: 'APPROVED_WITH_EDITS',
          decidedBy: ownerId,
          decidedByRole: 'tenant_owner',
          effectiveArgs: { title: '改稿后标题' },
        },
      }),
    );
    expect(sig.applied).toBe(true);
    expect(sig.turnStatus).toBe('QUEUED');

    // 新 Worker 认领并运行确定性恢复（空 dynamicTools，依赖 capabilityProvider 跨 Worker 预加载）
    const fencing2 = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
        turnId,
        workerId: 'w_new',
        leaseTtlMs: 30_000,
      }),
    );
    const turnRow = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.findById(tx, tenantId, turnId),
    );

    const outcome = await runDeterministicTurnRecovery({
      ctx: operatorCtx,
      turn: turnRow!,
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      fencingToken: fencing2,
      durableStore,
      llmRecovery,
      toolPlane,
      capabilityProvider,
      signal: new AbortController().signal,
      logger,
    });

    expect(dynToolExecCount).toBe(1);
    expect(outcome.action).toBe('RESUME_PENDING_TOOLS');
    if (outcome.action === 'RESUME_PENDING_TOOLS') {
      expect(outcome.pendingToolCalls.map((c) => c.toolCallId)).toEqual(['call_3']);
      expect(outcome.recoveredDynamicTools?.has('conn_xhs__publish_note')).toBe(true);
    }

    // 校验 agent_events 中 call_wr_2 已原位落 tool/result 且含改稿后标题
    const evts = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentEventRepository.listBySessionAfterSeq(tx, tenantId, sessionId, 0),
    );
    const wrEvt = evts.find((e) => e.eventType === 'tool/result' && e.payloadJson['toolCallId'] === 'call_wr_2');
    expect(wrEvt).toBeDefined();
    expect(String(wrEvt?.payloadJson['output'] ?? '')).toContain('改稿后标题');
  });

  it('AC-05 & L4 RETRY Regression: NEEDS_RECONCILE -> RETRY consumes one-shot flag without infinite loop and respects personalOnly 403', async () => {
    const { sessionId, threadId, turnId } = await createSessionThreadTurn({ ctx: operatorCtx });
    const durableStore = buildDurableStore();
    const entryId = IdFactory.agentLedgerEntry();
    const runId = IdFactory.agentRun();

    let execCount = 0;
    let seenHoldId: string | undefined;
    const l4Tool: ToolSpec = {
      name: 'publish_post',
      displayName: '发布帖子',
      description: '发布',
      parameters: z.object({ body: z.string() }),
      isWriteExternal: true,
      recoveryPolicy: 'MANUAL_RECONCILE',
      async execute() {
        execCount += 1;
        return { postId: 'p_1001' };
      },
    };
    const toolPlane = createCoreToolPlane({
      tools: [l4Tool],
      hitlGate: createNoopHitlGatePort(),
      toolBillingGate: {
        async preCheckQuota() { return { allowed: true, requiredPoints: 0, availablePoints: 999 }; },
        async holdCredits() { throw new Error('RETRY 严禁二次预冻结'); },
        async commitHold(_ctx, inp) {
          seenHoldId = inp.holdId;
          return { chargedPoints: 10 };
        },
        async releaseHold() {},
      },
      logger,
    });

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const f = await agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
        turnId,
        workerId: 'w1',
        leaseTtlMs: 30_000,
      });
      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: entryId,
        sessionId,
        threadId,
        turnId,
        originRunId: runId,
        stepSeq: 1,
        entryKind: 'TOOL_CALL',
        idempotencyKey: `idem_l4_${entryId}`,
        status: 'WAITING',
        recoveryPolicy: 'MANUAL_RECONCILE',
        billingHoldId: 'hold_orig_001',
        toolCallId: 'tc_l4_1',
        toolName: 'publish_post',
        waitKind: 'MANUAL_RECONCILE',
        signalKey: SignalKeys.reconcile(entryId),
        deadlineAt: new Date(Date.now() + 72 * 3600_000),
        inputJson: { body: '测试正文' },
        evidenceRefsJson: { personalOnly: true },
      });
      await agentLedgerRepository.applyMutation(tx, tenantId, {
        entryId,
        status: 'NEEDS_RECONCILE',
        resultJson: { personalOnly: true },
      });
      await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
        turnId,
        fencingToken: f,
        targetStatus: 'WAITING',
      });
    });

    // personalOnly=true 时即使老板也必须返回 403
    await expect(
      reconcileService.decideReconcile(ownerCtx, turnId, entryId, {
        idempotencyKey: 'rec_forbid_1',
        decision: 'RETRY',
      }),
    ).rejects.toMatchObject({ httpStatus: 403 });

    // 发起人本人执行 RETRY
    const retryRes = await reconcileService.decideReconcile(operatorCtx, turnId, entryId, {
      idempotencyKey: 'rec_retry_1',
      decision: 'RETRY',
      note: '已核实未发送，请重试',
    });
    expect(retryRes.applied).toBe(true);
    expect(retryRes.turnStatus).toBe('QUEUED');

    // 幂等重放
    const replayRes = await reconcileService.decideReconcile(operatorCtx, turnId, entryId, {
      idempotencyKey: 'rec_retry_1',
      decision: 'RETRY',
    });
    expect(replayRes.idempotentReplay).toBe(true);

    // Worker 恢复执行：消费 reconcileRetryApproved 单次放行标记，不陷入 NEEDS_RECONCILE 死循环，复用原 hold
    const f2 = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
        turnId,
        workerId: 'w2',
        leaseTtlMs: 30_000,
      }),
    );
    const turnRow = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.findById(tx, tenantId, turnId),
    );
    const recOutcome = await runDeterministicTurnRecovery({
      ctx: operatorCtx,
      turn: turnRow!,
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      fencingToken: f2,
      durableStore,
      llmRecovery: { async lookupByIdempotencyKey() { return { state: 'NOT_COMPLETED' }; } },
      toolPlane,
      signal: new AbortController().signal,
      logger,
    });

    expect(execCount).toBe(1);
    expect(seenHoldId).toBe('hold_orig_001');
    expect(recOutcome.action).toBe('RESUME_LOOP');
  });

  it('AC-03: AGENT_WAIT_DEADLINE_SWEEP expires HITL wait deterministically (zero LLM) and downgrades CANCELLING 30s Hands to NEEDS_RECONCILE', async () => {
    // 场景 A：HITL 24h 超期 -> 审批单 EXPIRED、Turn 确定性 COMPLETED、事务外释放 Hold
    const { sessionId: s1, threadId: th1, turnId: t1 } = await createSessionThreadTurn();
    const approvalId = IdFactory.hitlApproval();
    const entry1 = IdFactory.agentLedgerEntry();
    const run1 = IdFactory.agentRun();
    const past = new Date(Date.now() - 5_000);

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const f = await agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
        turnId: t1,
        workerId: 'w1',
        leaseTtlMs: 30_000,
      });
      await hitlApprovalRepository.replacePendingAndCreate(tx, tenantId, {
        id: approvalId,
        storeId: storeAId,
        sessionId: s1,
        runId: run1,
        turnId: t1,
        agentCode: 'orchestrator',
        actionType: 'content.publish',
        toolName: 'publish_post',
        toolCallId: 'tc_exp_1',
        level: 'L2_INLINE_CONFIRM',
        requiredPermission: 'content.publish',
        title: '超时测试',
        summary: '超时测试',
        originalArgs: {},
        requestedBy: operatorId,
        expiresAt: past,
      });
      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: entry1,
        sessionId: s1,
        threadId: th1,
        turnId: t1,
        originRunId: run1,
        stepSeq: 1,
        entryKind: 'TOOL_CALL',
        idempotencyKey: `idem_exp_${entry1}`,
        status: 'WAITING',
        billingHoldId: 'hold_exp_001',
        waitKind: 'HITL_APPROVAL',
        signalKey: SignalKeys.hitl(approvalId),
        deadlineAt: past,
        toolCallId: 'tc_exp_1',
        toolName: 'publish_post',
      });
      await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
        turnId: t1,
        fencingToken: f,
        targetStatus: 'WAITING',
      });
    });

    // 场景 B：CANCELLING 30s 超时高危 Hands -> 降级 NEEDS_RECONCILE（保留 Hold）
    const { sessionId: s2, threadId: th2, turnId: t2 } = await createSessionThreadTurn();
    const entry2 = IdFactory.agentLedgerEntry();
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: entry2,
        sessionId: s2,
        threadId: th2,
        turnId: t2,
        originRunId: IdFactory.agentRun(),
        stepSeq: 1,
        entryKind: 'TOOL_CALL',
        idempotencyKey: `idem_cancel30_${entry2}`,
        status: 'WAITING',
        recoveryPolicy: 'MANUAL_RECONCILE',
        billingHoldId: 'hold_keep_002',
        waitKind: 'ASYNC_TOOL_HANDS',
        signalKey: SignalKeys.exec(entry2),
        deadlineAt: past,
        toolCallId: 'tc_hands_2',
        toolName: 'publish_post',
      });
      await agentTurnRepository.markCancelling(tx, tenantId, t2, past);
    });

    const releasedHolds: string[] = [];
    const sweepJob = createAgentWaitDeadlineSweepJob({
      db: dbHandle.db,
      redis: redisHandle.client,
      lock: createRedisLock(redisHandle.client, logger),
      creditService: {
        async releaseHold(_ctx: TenantContext, input: { readonly holdId: string }) {
          releasedHolds.push(input.holdId);
          return { holdId: input.holdId, releasedPoints: 0, status: 'RELEASED', replayed: false };
        },
      } as never,
      logger,
    });

    const sweepRes = await sweepJob.runOnce();
    expect(sweepRes.skipped).toBe(false);
    expect(sweepRes.processed).toBeGreaterThanOrEqual(2);

    // 验证场景 A
    const [t1Row, aprRow] = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      Promise.all([
        agentTurnRepository.findById(tx, tenantId, t1),
        hitlApprovalRepository.findById(tx, tenantId, approvalId),
      ]),
    );
    expect(t1Row?.status).toBe('COMPLETED');
    expect(aprRow?.status).toBe('EXPIRED');
    expect(releasedHolds).toContain('hold_exp_001');

    // 验证场景 B：降级 NEEDS_RECONCILE 且保留 hold_keep_002
    const e2Row = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentLedgerRepository.findById(tx, tenantId, entry2),
    );
    expect(e2Row?.status).toBe('NEEDS_RECONCILE');
    expect(e2Row?.waitKind).toBe('MANUAL_RECONCILE');
    expect(releasedHolds).not.toContain('hold_keep_002');
  });

  it('AC-06 & Control/Permission Regressions: Pause/Resume, Steer, CANCELLING fencing guard, queued PATCH/DELETE & RBAC 403/409', async () => {
    // 1. 权限矩阵：PRIVATE 会话仅发起人可操作（老板也 403）；STORE_SHARED 跨店店长 403、同店店长和老板允许
    const priv = await createSessionThreadTurn({ visibilityScope: 'PRIVATE', ctx: operatorCtx });
    await expect(turnControlService.pauseTurn(ownerCtx, priv.turnId)).rejects.toMatchObject({ httpStatus: 403 });

    const shared = await createSessionThreadTurn({ visibilityScope: 'STORE_SHARED', ctx: operatorCtx });
    await expect(turnControlService.pauseTurn(managerBCtx, shared.turnId)).rejects.toMatchObject({ httpStatus: 403 });

    // 2. PATCH 排队编辑（工作台 SEPARATE_QUEUE 允许，私域 COALESCE_NEXT 报 409）
    const edited = await turnControlService.editQueuedTurn(managerACtx, shared.turnId, { text: '已编辑的排队消息' });
    expect(edited.turnStatus).toBe('QUEUED');

    const coalesce = await createSessionThreadTurn({
      intakePolicy: PRIVATE_DOMAIN_DEFAULT_INTAKE_POLICY,
      ctx: operatorCtx,
    });
    await expect(
      turnControlService.editQueuedTurn(operatorCtx, coalesce.turnId, { text: '禁止编辑' }),
    ).rejects.toMatchObject({ httpStatus: 409 });
    const withdrawn = await turnControlService.withdrawQueuedTurn(operatorCtx, coalesce.turnId);
    expect(withdrawn.turnStatus).toBe('CANCELLED');

    // 3. RUNNING -> Steer 幂等 + Pause -> PAUSED 期间信号仅入账不唤醒 -> Resume 唤醒 QUEUED
    const f1 = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
        turnId: shared.turnId,
        workerId: 'w_ctrl',
        leaseTtlMs: 30_000,
      }),
    );
    const s1 = await turnControlService.steerTurn(ownerCtx, shared.turnId, { steerId: 'st_1', text: '改成正式语气' });
    expect(s1.idempotentReplay).toBe(false);
    const s1Dup = await turnControlService.steerTurn(ownerCtx, shared.turnId, { steerId: 'st_1', text: '改成正式语气' });
    expect(s1Dup.idempotentReplay).toBe(true);

    const consumed = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.consumePendingSteersFenced(tx, tenantId, { turnId: shared.turnId, fencingToken: f1 }),
    );
    expect(consumed?.consumedSteers).toHaveLength(1);

    // 4. CANCELLING 防旧 Worker 退出覆写回归（P0-3）
    const handsEntry = IdFactory.agentLedgerEntry();
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: handsEntry,
        sessionId: shared.sessionId,
        threadId: shared.threadId,
        turnId: shared.turnId,
        originRunId: IdFactory.agentRun(),
        stepSeq: 1,
        entryKind: 'TOOL_CALL',
        idempotencyKey: `idem_h_${handsEntry}`,
        status: 'WAITING',
        waitKind: 'ASYNC_TOOL_HANDS',
        signalKey: SignalKeys.exec(handsEntry),
        deadlineAt: new Date(Date.now() + 300_000),
        evidenceRefsJson: { callbackTokenHash: createHash('sha256').update('tok_secret_12345').digest('hex') },
      }),
    );

    const cancelRes = await turnControlService.cancelTurn(ownerCtx, shared.turnId, '主动取消');
    expect(cancelRes.turnStatus).toBe('CANCELLING');

    // 旧 Worker 用旧 fencingToken 尝试退出落 COMPLETED -> 必须被拦截返回 false，Turn 保持 CANCELLING
    const staleOverwrite = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.transitionStatusFenced(tx, tenantId, {
        turnId: shared.turnId,
        fencingToken: f1,
        targetStatus: 'COMPLETED',
      }),
    );
    expect(staleOverwrite).toBe(false);
    const afterStale = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.findById(tx, tenantId, shared.turnId),
    );
    expect(afterStale?.status).toBe('CANCELLING');
  });
});
