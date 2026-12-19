import { createHash } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createCoreToolPlane,
  createNoopHitlGatePort,
  createPgDurableStore,
  runDeterministicTurnRecovery,
  type HandsDispatchPort,
} from '@lingshu/agent-runtime';
import { createRedisCreditGateAdapter } from '@lingshu/billing';
import {
  createCreditQueryPort,
  createCreditService,
  createPgCreditStore,
} from '@lingshu/core-domains/credit';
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
  capabilityAuthRequestRepository,
  createDbPool,
  hitlApprovalRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
} from '@lingshu/db';
import { createRedisClient, createRedisLock } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  PRIVATE_DOMAIN_DEFAULT_INTAKE_POLICY,
  RedisKeys,
  SignalKeys,
  WORKBENCH_DEFAULT_INTAKE_POLICY,
  type AgentLedgerEntryId,
  type AgentThreadId,
  type AgentTurnId,
  type ConnectorId,
  type HoldId,
  type ModelAsyncJobId,
  type SessionId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { buildApp } from '../src/app.js';
import { createAgentReconcileService } from '../src/modules/agent/agent-reconcile.service.js';
import { createAgentTurnControlService } from '../src/modules/agent/agent-turn-control.service.js';
import { createAgentHandsCompletionHandler } from '../../../apps/job-worker/src/handlers/agent-hands-completion.handler.js';
import { createAgentWaitDeadlineSweepJob } from '../../../apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { acquireBatchWalkSerialLock, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS, type BatchWalkSerialLock } from './helpers/batch-walk-serial-lock.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;
const describeReal = describe;

describeReal('Reconcile Billing, Brain-Hands, Pause/Resume & HTTP Control real PG 16 + Redis 7 integration', () => {
  const logger = createLogger('test-reconcile-billing-hands', 'silent');
  const tenantId = IdFactory.tenant() as TenantId;
  const storeAId = IdFactory.store() as StoreId;
  const ownerId = IdFactory.user() as UserId;
  const operatorId = IdFactory.user() as UserId;

  const ownerCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    storeId: storeAId,
    userId: ownerId,
    role: 'tenant_owner',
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
  let serial: BatchWalkSerialLock;
  let creditService: ReturnType<typeof createCreditService>;
  let creditQueryPort: ReturnType<typeof createCreditQueryPort>;
  let reconcileService: ReturnType<typeof createAgentReconcileService>;

  const cleanupTenantIds = new Set<string>([tenantId]);

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    serial = await acquireBatchWalkSerialLock(TEST_REDIS_URL!);
    dbHandle = createDbPool({ connectionString: TEST_DB_URL!, logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
    const lock = createRedisLock(redisHandle.client, logger);
    const creditStore = createPgCreditStore(dbHandle.db);
    const creditGate = createRedisCreditGateAdapter(redisHandle.client);
    creditService = createCreditService({
      store: creditStore,
      gate: creditGate,
      lock,
      logger,
      config: {
        redisAvailTtlSeconds: 600,
        maxActiveHoldsPerTenant: 50,
        maxSingleHoldPoints: 100_000,
        lowBalanceThresholdPoints: 10,
      },
    });
    creditQueryPort = createCreditQueryPort(creditStore);
    reconcileService = createAgentReconcileService({
      db: dbHandle.db,
      redis: redisHandle.client,
      creditService,
      creditQueryPort,
      logger,
    });

    // 为测试租户预置 1000 真实积分
    await creditService.grantCredits(ownerCtx, {
      points: 1000,
      bucketCategory: 'TOPUP',
      priority: 20,
      sourceDomain: 'test_seed',
      sourceType: 'manual',
      sourceRefId: `seed_${tenantId}`,
      idempotencyKey: `seed_grant_${tenantId}`,
      expiresAt: null,
      unitValueMicros: 10_000,
      refundable: false,
    });
  });
  beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

  async function cleanupTenant(tid: string) {
    const client = await dbHandle.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL app.is_platform_admin = 'true'");
      await client.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tid]);
      await client.query('DELETE FROM hitl_approvals WHERE tenant_id = $1', [tid]);
      await client.query('DELETE FROM connector_auth_requests WHERE tenant_id = $1', [tid]);
      await client.query('DELETE FROM agent_ledger_entries WHERE tenant_id = $1', [tid]);
      await client.query('DELETE FROM agent_events WHERE tenant_id = $1', [tid]);
      await client.query('DELETE FROM agent_thread_states WHERE tenant_id = $1', [tid]);
      await client.query('DELETE FROM agent_runs WHERE tenant_id = $1', [tid]);
      await client.query('DELETE FROM agent_turns WHERE tenant_id = $1', [tid]);
      await client.query('DELETE FROM agent_threads WHERE tenant_id = $1', [tid]);
      await client.query('DELETE FROM agent_sessions WHERE tenant_id = $1', [tid]);
      await client.query('DELETE FROM storage_files WHERE tenant_id = $1', [tid]);
      await client.query('DELETE FROM credit_ledger_allocations WHERE tenant_id = $1', [tid]);
      await client.query('DELETE FROM credit_ledger WHERE tenant_id = $1', [tid]);
      await client.query('DELETE FROM credit_holds WHERE tenant_id = $1', [tid]);
      await client.query('DELETE FROM credit_buckets WHERE tenant_id = $1', [tid]);
      await client.query('DELETE FROM credit_accounts WHERE tenant_id = $1', [tid]);
      await client.query('DELETE FROM users WHERE tenant_id = $1', [tid]);
      await client.query('DELETE FROM stores WHERE tenant_id = $1', [tid]);
      await client.query('DELETE FROM tenants WHERE id = $1', [tid]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    const keys = await redisHandle.client.keys(`ls:${tid}:*`);
    if (keys.length > 0) {
      await redisHandle.client.del(...keys);
    }
  }

  afterAll(async () => {
    for (const tid of cleanupTenantIds) {
      await cleanupTenant(tid);
    }
    await serial?.release();
    await redisHandle.close();
    await dbHandle.close();
  });

  async function createSessionThreadTurn(opts?: {
    readonly intakePolicy?: typeof WORKBENCH_DEFAULT_INTAKE_POLICY;
    readonly ctx?: TenantContext;
  }) {
    const actor = opts?.ctx ?? operatorCtx;
    const sessionId = IdFactory.session();
    return withTenantTransaction(dbHandle.db, actor.tenantId, async (tx) => {
      await agentSessionRepository.create(tx, actor.tenantId, {
        id: sessionId,
        storeId: actor.storeId ?? null,
        createdBy: actor.userId,
        visibilityScope: 'STORE_SHARED',
        title: '962 补强验收会话',
      });
      const thread = await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, actor.tenantId, {
        sessionId,
        agentCode: 'orchestrator',
        intakePolicy: opts?.intakePolicy ?? WORKBENCH_DEFAULT_INTAKE_POLICY,
      });
      const receipt = await agentTurnRepository.intakeMessage(tx, actor.tenantId, {
        sessionId,
        thread,
        triggeredBy: actor.userId,
        actorRole: actor.role,
        storeId: actor.storeId ?? null,
        traceId: actor.traceId,
        clientRequestId: `req_${IdFactory.trace()}`,
        content: '执行付费写操作',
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

  it('P0-1 & P0-2: CONFIRMED_DONE deducts real held points, concurrent CONFIRMED_DONE vs ABORT has zero TOCTOU, and CANCELLING+RETRY returns 409', async () => {
    const beforeSummary = await creditQueryPort.getAccountSummary(ownerCtx);

    // 1. CONFIRMED_DONE 必须实扣 100 积分（绝非 0 扣费）
    const { sessionId, threadId, turnId } = await createSessionThreadTurn();
    const hold1 = await creditService.holdCredits(ownerCtx, {
      estimatedPoints: 100,
      meterKey: 'tool.publish_note',
      idempotencyKey: `hold_confirm_${turnId}`,
      ttlSeconds: 600,
    });
    const entry1 = IdFactory.agentLedgerEntry();
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const f = await agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
        turnId,
        workerId: 'w1',
        leaseTtlMs: 30_000,
      });
      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: entry1,
        sessionId,
        threadId,
        turnId,
        originRunId: IdFactory.agentRun(),
        stepSeq: 1,
        entryKind: 'TOOL_CALL',
        idempotencyKey: `idem_c_${entry1}`,
        status: 'WAITING',
        recoveryPolicy: 'MANUAL_RECONCILE',
        billingHoldId: hold1.holdId,
        toolCallId: 'tc_rec_1',
        toolName: 'publish_post',
        waitKind: 'MANUAL_RECONCILE',
        signalKey: SignalKeys.reconcile(entry1),
        deadlineAt: new Date(Date.now() + 3600_000),
      });
      await agentLedgerRepository.applyMutation(tx, tenantId, { entryId: entry1, status: 'NEEDS_RECONCILE' });
      await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
        turnId,
        fencingToken: f,
        targetStatus: 'WAITING',
      });
    });

    const confirmRes = await reconcileService.decideReconcile(ownerCtx, turnId, entry1, {
      idempotencyKey: `rec_confirm_${entry1}`,
      decision: 'CONFIRMED_DONE',
      externalRef: 'ext_note_999',
    });
    expect(confirmRes.applied).toBe(true);
    expect(confirmRes.turnStatus).toBe('QUEUED');

    const afterConfirm = await creditQueryPort.getAccountSummary(ownerCtx);
    expect(afterConfirm.heldPoints).toBe(0);
    expect(afterConfirm.availablePoints).toBe(beforeSummary.availablePoints - 100);

    // 2. 并发 CONFIRMED_DONE vs ABORT（不同幂等键）：仅 1 个抢占成功，资金与账本完全一致
    const s2 = await createSessionThreadTurn();
    const hold2 = await creditService.holdCredits(ownerCtx, {
      estimatedPoints: 80,
      meterKey: 'tool.publish_note',
      idempotencyKey: `hold_race_${s2.turnId}`,
      ttlSeconds: 600,
    });
    const entry2 = IdFactory.agentLedgerEntry();
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const f = await agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
        turnId: s2.turnId,
        workerId: 'w2',
        leaseTtlMs: 30_000,
      });
      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: entry2,
        sessionId: s2.sessionId,
        threadId: s2.threadId,
        turnId: s2.turnId,
        originRunId: IdFactory.agentRun(),
        stepSeq: 1,
        entryKind: 'TOOL_CALL',
        idempotencyKey: `idem_race_${entry2}`,
        status: 'WAITING',
        recoveryPolicy: 'MANUAL_RECONCILE',
        billingHoldId: hold2.holdId,
        toolCallId: 'tc_race_1',
        toolName: 'publish_post',
        waitKind: 'MANUAL_RECONCILE',
        signalKey: SignalKeys.reconcile(entry2),
        deadlineAt: new Date(Date.now() + 3600_000),
      });
      await agentLedgerRepository.applyMutation(tx, tenantId, { entryId: entry2, status: 'NEEDS_RECONCILE' });
      await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
        turnId: s2.turnId,
        fencingToken: f,
        targetStatus: 'WAITING',
      });
    });

    const settled = await Promise.allSettled([
      reconcileService.decideReconcile(ownerCtx, s2.turnId, entry2, {
        idempotencyKey: `race_confirm_${entry2}`,
        decision: 'CONFIRMED_DONE',
      }),
      reconcileService.decideReconcile(ownerCtx, s2.turnId, entry2, {
        idempotencyKey: `race_abort_${entry2}`,
        decision: 'ABORT',
      }),
    ]);
    const fulfilled = settled.filter((r) => r.status === 'fulfilled');
    const rejected = settled.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const entry2After = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentLedgerRepository.findById(tx, tenantId, entry2),
    );
    const afterRace = await creditQueryPort.getAccountSummary(ownerCtx);
    expect(afterRace.heldPoints).toBe(0);
    if (entry2After?.status === 'COMPLETED') {
      expect(afterRace.availablePoints).toBe(afterConfirm.availablePoints - 80);
    } else {
      expect(entry2After?.status).toBe('FAILED');
      expect(afterRace.availablePoints).toBe(afterConfirm.availablePoints);
    }

    // 3. CANCELLING + NEEDS_RECONCILE 下提交 RETRY 必须返 409（杜绝僵尸）
    const s3 = await createSessionThreadTurn();
    const entry3 = IdFactory.agentLedgerEntry();
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: entry3,
        sessionId: s3.sessionId,
        threadId: s3.threadId,
        turnId: s3.turnId,
        originRunId: IdFactory.agentRun(),
        stepSeq: 1,
        entryKind: 'TOOL_CALL',
        idempotencyKey: `idem_can_retry_${entry3}`,
        status: 'WAITING',
        recoveryPolicy: 'MANUAL_RECONCILE',
        toolCallId: 'tc_can_retry',
        toolName: 'publish_post',
        waitKind: 'MANUAL_RECONCILE',
        signalKey: SignalKeys.reconcile(entry3),
        deadlineAt: new Date(Date.now() + 3600_000),
      });
      await agentLedgerRepository.applyMutation(tx, tenantId, { entryId: entry3, status: 'NEEDS_RECONCILE' });
      await agentTurnRepository.markCancelling(tx, tenantId, s3.turnId);
    });

    await expect(
      reconcileService.decideReconcile(ownerCtx, s3.turnId, entry3, {
        idempotencyKey: `rec_cancelling_retry_${entry3}`,
        decision: 'RETRY',
      }),
    ).rejects.toMatchObject({ httpStatus: 409 });
  });

  it('P0-1 & AC-08: Cancel(ALREADY_COMPLETED) commits real held points and Cancel(WAITING HITL/OAuth) cascades approvals & auth requests', async () => {
    const beforeSummary = await creditQueryPort.getAccountSummary(ownerCtx);

    // 场景 A：Hands 同步回报 ALREADY_COMPLETED -> 实扣 60 积分并收敛 Turn 为 CANCELLED
    const s1 = await createSessionThreadTurn();
    const holdA = await creditService.holdCredits(ownerCtx, {
      estimatedPoints: 60,
      meterKey: 'tool.async_publish',
      idempotencyKey: `hold_cancel_done_${s1.turnId}`,
      ttlSeconds: 600,
    });
    const entryA = IdFactory.agentLedgerEntry();
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const f = await agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
        turnId: s1.turnId,
        workerId: 'w1',
        leaseTtlMs: 30_000,
      });
      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: entryA,
        sessionId: s1.sessionId,
        threadId: s1.threadId,
        turnId: s1.turnId,
        originRunId: IdFactory.agentRun(),
        stepSeq: 1,
        entryKind: 'TOOL_CALL',
        idempotencyKey: `idem_ca_${entryA}`,
        status: 'WAITING',
        billingHoldId: holdA.holdId,
        waitKind: 'ASYNC_TOOL_HANDS',
        signalKey: SignalKeys.exec(entryA),
        deadlineAt: new Date(Date.now() + 60_000),
        toolCallId: 'tc_hands_done',
        toolName: 'publish_post',
      });
      await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
        turnId: s1.turnId,
        fencingToken: f,
        targetStatus: 'WAITING',
      });
    });

    let cancelExecCalls = 0;
    const mockHands: HandsDispatchPort = {
      channel: 'MODEL_ASYNC',
      async dispatchExecution() { return { status: 'ACCEPTED' }; },
      async queryExecution() { return { status: 'COMPLETED' }; },
      async cancelExecution() {
        cancelExecCalls += 1;
        return { status: 'ALREADY_COMPLETED', output: '{"published":true}' };
      },
    };
    const ctrl = createAgentTurnControlService({
      db: dbHandle.db,
      redis: redisHandle.client,
      creditService,
      creditQueryPort,
      handsDispatcher: mockHands,
      logger,
    });

    const cancelRes = await ctrl.cancelTurn(ownerCtx, s1.turnId, '取消测试');
    expect(cancelRes.turnStatus).toBe('CANCELLING');
    expect(cancelExecCalls).toBe(1);

    // 等待异步 cancelExecution 回调收敛
    for (let i = 0; i < 30; i += 1) {
      const row = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        agentTurnRepository.findById(tx, tenantId, s1.turnId),
      );
      const sum = await creditQueryPort.getAccountSummary(ownerCtx);
      if (row?.status === 'CANCELLED' && sum.heldPoints === 0) break;
      await new Promise((r) => setTimeout(r, 30));
    }

    const afterA = await creditQueryPort.getAccountSummary(ownerCtx);
    const turnA = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.findById(tx, tenantId, s1.turnId),
    );
    expect(turnA?.status).toBe('CANCELLED');
    expect(afterA.heldPoints).toBe(0);
    expect(afterA.availablePoints).toBe(beforeSummary.availablePoints - 60);

    // 场景 B：取消 WAITING(HITL_APPROVAL + OAUTH_AUTH) 联动取消审批单与授权单并释放 Hold
    const s2 = await createSessionThreadTurn();
    const holdB = await creditService.holdCredits(ownerCtx, {
      estimatedPoints: 40,
      meterKey: 'tool.publish_note',
      idempotencyKey: `hold_cancel_hitl_${s2.turnId}`,
      ttlSeconds: 600,
    });
    const approvalId = IdFactory.hitlApproval();
    const authReqId = IdFactory.connectorAuthRequest();
    const runB = IdFactory.agentRun();
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const f = await agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
        turnId: s2.turnId,
        workerId: 'w2',
        leaseTtlMs: 30_000,
      });
      await hitlApprovalRepository.replacePendingAndCreate(tx, tenantId, {
        id: approvalId,
        storeId: storeAId,
        sessionId: s2.sessionId,
        runId: runB,
        turnId: s2.turnId,
        agentCode: 'orchestrator',
        actionType: 'content.publish',
        toolName: 'publish_post',
        toolCallId: 'tc_h1',
        level: 'L2_INLINE_CONFIRM',
        requiredPermission: 'content.publish',
        title: '联动取消测试',
        summary: '联动取消测试',
        originalArgs: {},
        requestedBy: operatorId,
        expiresAt: new Date(Date.now() + 3600_000),
      });
      await capabilityAuthRequestRepository.create(tx, tenantId, {
        id: authReqId,
        storeId: storeAId,
        userId: operatorId,
        sessionId: s2.sessionId,
        runId: runB,
        turnId: s2.turnId,
        agentCode: 'orchestrator',
        connectorId: IdFactory.connector() as ConnectorId,
        connectorName: '小红书连接器',
        toolCallId: 'tc_a1',
        toolName: 'conn_xhs__publish',
        rawToolName: 'publish',
        toolArgs: {},
        authMode: 'OAUTH_2_1',
        expiresAt: new Date(Date.now() + 3600_000),
      });
      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: IdFactory.agentLedgerEntry(),
        sessionId: s2.sessionId,
        threadId: s2.threadId,
        turnId: s2.turnId,
        originRunId: runB,
        stepSeq: 1,
        entryKind: 'TOOL_CALL',
        idempotencyKey: `idem_hb_${s2.turnId}`,
        status: 'WAITING',
        billingHoldId: holdB.holdId,
        waitKind: 'HITL_APPROVAL',
        signalKey: SignalKeys.hitl(approvalId),
        deadlineAt: new Date(Date.now() + 3600_000),
      });
      await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
        turnId: s2.turnId,
        fencingToken: f,
        targetStatus: 'WAITING',
      });
    });

    const cancelB = await ctrl.cancelTurn(ownerCtx, s2.turnId);
    expect(cancelB.turnStatus).toBe('CANCELLED');
    expect(cancelB.cancelledApprovals).toBe(1);
    expect(cancelB.expiredAuthRequests).toBe(1);

    const [aprAfter, authAfter, sumAfterB] = await Promise.all([
      withTenantTransaction(dbHandle.db, tenantId, (tx) => hitlApprovalRepository.findById(tx, tenantId, approvalId)),
      withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        capabilityAuthRequestRepository.findById(tx, tenantId, authReqId),
      ),
      creditQueryPort.getAccountSummary(ownerCtx),
    ]);
    expect(aprAfter?.status).toBe('CANCELLED');
    expect(authAfter?.status).toBe('EXPIRED');
    expect(sumAfterB.heldPoints).toBe(0);
    expect(sumAfterB.availablePoints).toBe(afterA.availablePoints);
  });

  it('P1-1 & AC-06 & AC-07: RUNNING->Pause->WAITING->Signal->Resume wakes cleanly, WAITING+Steer does not wake, COALESCE_NEXT head PAUSED blocks tail, and RUNNING PATCH/DELETE returns 409', async () => {
    const ctrl = createAgentTurnControlService({
      db: dbHandle.db,
      redis: redisHandle.client,
      logger,
    });

    // 1. P1-1: RUNNING -> pauseTurn -> transition(WAITING) -> signalTurn(不唤醒) -> resumeTurn(置 QUEUED 唤醒)
    const s1 = await createSessionThreadTurn();
    const entry1 = IdFactory.agentLedgerEntry();
    const f1 = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const f = await agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
        turnId: s1.turnId,
        workerId: 'w1',
        leaseTtlMs: 30_000,
      });
      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: entry1,
        sessionId: s1.sessionId,
        threadId: s1.threadId,
        turnId: s1.turnId,
        originRunId: IdFactory.agentRun(),
        stepSeq: 1,
        entryKind: 'TOOL_CALL',
        idempotencyKey: `idem_p11_${entry1}`,
        status: 'WAITING',
        waitKind: 'ASYNC_TOOL_HANDS',
        signalKey: SignalKeys.exec(entry1),
        deadlineAt: new Date(Date.now() + 60_000),
      });
      return f;
    });

    // AC-07: 已认领 RUNNING Turn 调用 PATCH / DELETE 必须返 409
    await expect(ctrl.editQueuedTurn(ownerCtx, s1.turnId, { text: '已认领不可编辑' })).rejects.toMatchObject({
      httpStatus: 409,
    });
    await expect(ctrl.withdrawQueuedTurn(ownerCtx, s1.turnId)).rejects.toMatchObject({ httpStatus: 409 });

    const paused = await ctrl.pauseTurn(ownerCtx, s1.turnId);
    expect(paused.turnStatus).toBe('RUNNING');

    // Worker 因工具挂起落 WAITING（此时 pausedAt 仍非空）
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.transitionStatusFenced(tx, tenantId, {
        turnId: s1.turnId,
        fencingToken: f1,
        targetStatus: 'WAITING',
      }),
    );

    // AC-06: WAITING 态 Steer 仅暂存不提前唤醒
    const steerRes = await ctrl.steerTurn(ownerCtx, s1.turnId, { steerId: 'st_wait_1', text: '补充要求' });
    expect(steerRes.turnStatus).toBe('WAITING');

    // 外部信号到达：因 pausedAt !== null，仅入账 COMPLETED，Turn 保持 WAITING 不唤醒
    const sigRes = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentSignalRepository.signalTurn(tx, tenantId, {
        signalKey: SignalKeys.exec(entry1),
        idempotencyKey: `sig_p11_${entry1}`,
        targetStatus: 'COMPLETED',
        resultJson: { ok: true, output: 'done' },
      }),
    );
    expect(sigRes.applied).toBe(true);
    expect(sigRes.shouldPublishWake).toBe(false);
    expect(sigRes.turnStatus).toBe('WAITING');

    // Resume 必须清除 pausedAt 并发现 pendingWaits=0 -> 置 QUEUED 唤醒
    const resumed = await ctrl.resumeTurn(ownerCtx, s1.turnId);
    expect(resumed.resumed).toBe(true);
    expect(resumed.turnStatus).toBe('QUEUED');

    // 2. AC-06 & AC-07 私域 COALESCE_NEXT：队首 PAUSED 阻塞队尾不抢跑；撤回后新消息开启新 Turn
    const priv = await createSessionThreadTurn({ intakePolicy: PRIVATE_DOMAIN_DEFAULT_INTAKE_POLICY });
    await ctrl.pauseTurn(ownerCtx, priv.turnId);

    // 客户新消息应排队成队尾 Turn（不写入队首 pending_steers_json）
    const tailReceipt = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const thread = await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, tenantId, {
        sessionId: priv.sessionId,
        agentCode: 'orchestrator',
        intakePolicy: PRIVATE_DOMAIN_DEFAULT_INTAKE_POLICY,
      });
      return agentTurnRepository.intakeMessage(tx, tenantId, {
        sessionId: priv.sessionId,
        thread,
        triggeredBy: operatorId,
        actorRole: 'store_operator',
        storeId: storeAId,
        traceId: IdFactory.trace(),
        clientRequestId: `priv_tail_${IdFactory.trace()}`,
        content: '客户补充消息',
        fileIds: [],
      });
    });
    expect(tailReceipt.turnId).not.toBe(priv.turnId);

    // 队首 PAUSED 期间，claimNextRunnableTurnPlatform 绝不能抢跑队尾 Turn
    const claimed = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      agentTurnRepository.claimNextRunnableTurnPlatform(tx, {
        workerId: 'w_check_block',
        leaseTtlMs: 30_000,
        capabilities: [{ agentCode: 'orchestrator', minStateSchemaVersion: 1, maxStateSchemaVersion: 99 }],
      }),
    );
    expect(claimed.outcome === 'CLAIMED' ? claimed.turn.id : null).not.toBe(tailReceipt.turnId);

    // 撤回队尾后，再来新消息必须开启新 Turn（不并入已取消 Turn）
    await ctrl.withdrawQueuedTurn(ownerCtx, tailReceipt.turnId as AgentTurnId);
    const afterWithdraw = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const thread = await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, tenantId, {
        sessionId: priv.sessionId,
        agentCode: 'orchestrator',
        intakePolicy: PRIVATE_DOMAIN_DEFAULT_INTAKE_POLICY,
      });
      return agentTurnRepository.intakeMessage(tx, tenantId, {
        sessionId: priv.sessionId,
        thread,
        triggeredBy: operatorId,
        actorRole: 'store_operator',
        storeId: storeAId,
        traceId: IdFactory.trace(),
        clientRequestId: `priv_after_w_${IdFactory.trace()}`,
        content: '撤回后的新消息',
        fileIds: [],
      });
    });
    expect(afterWithdraw.turnId).not.toBe(tailReceipt.turnId);
    expect(afterWithdraw.coalesced).toBe(false);
  });

  it('AC-01(temp_hire) & AC-03(model_async_jobs completionRegistry -> signalTurn) closed loop', async () => {
    const durableStore = buildDurableStore();
    const toolPlane = createCoreToolPlane({ tools: [], hitlGate: createNoopHitlGatePort(), logger });
    const llmRecovery = { async lookupByIdempotencyKey() { return { state: 'NOT_COMPLETED' as const }; } };

    // 1. AC-01: agent.temp_hire (stepSeq=0, 无 toolCallId) 批准后进入 RESUME_LOOP 且不写孤立 tool/result
    const sHire = await createSessionThreadTurn();
    const hireApprovalId = IdFactory.hitlApproval();
    const hireEntryId = IdFactory.agentLedgerEntry();
    const fHire1 = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const f = await agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
        turnId: sHire.turnId,
        workerId: 'w_hire_1',
        leaseTtlMs: 30_000,
      });
      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: hireEntryId,
        sessionId: sHire.sessionId,
        threadId: sHire.threadId,
        turnId: sHire.turnId,
        originRunId: IdFactory.agentRun(),
        stepSeq: 0,
        entryKind: 'WAIT_SIGNAL',
        idempotencyKey: `idem_hire_${hireEntryId}`,
        status: 'WAITING',
        waitKind: 'HITL_APPROVAL',
        signalKey: SignalKeys.hitl(hireApprovalId),
        deadlineAt: new Date(Date.now() + 3600_000),
        toolName: 'agent.temp_hire',
      });
      await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
        turnId: sHire.turnId,
        fencingToken: f,
        targetStatus: 'WAITING',
      });
      return f;
    });
    expect(fHire1).toBeGreaterThan(0);

    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentSignalRepository.signalTurn(tx, tenantId, {
        signalKey: SignalKeys.hitl(hireApprovalId),
        idempotencyKey: `hire_ok_${hireApprovalId}`,
        targetStatus: 'COMPLETED',
        resultJson: { decision: 'APPROVED', actionType: 'agent.temp_hire' },
      }),
    );

    const fHire2 = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
        turnId: sHire.turnId,
        workerId: 'w_hire_2',
        leaseTtlMs: 30_000,
      }),
    );
    const hireTurn = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.findById(tx, tenantId, sHire.turnId),
    );
    const hireOutcome = await runDeterministicTurnRecovery({
      ctx: operatorCtx,
      turn: hireTurn!,
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      fencingToken: fHire2,
      durableStore,
      llmRecovery,
      toolPlane,
      signal: new AbortController().signal,
      logger,
    });
    expect(hireOutcome.action).toBe('RESUME_LOOP');
    const hireEvents = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentEventRepository.listBySessionAfterSeq(tx, tenantId, sHire.sessionId, 0),
    );
    expect(hireEvents.some((e) => e.eventType === 'tool/result')).toBe(false);

    // 2. AC-03: model_async_jobs 终态回调经 createAgentHandsCompletionHandler -> signalTurn -> 跨 Worker 原位回填
    const sAsync = await createSessionThreadTurn();
    const execEntryId = IdFactory.agentLedgerEntry();
    const runAsync = IdFactory.agentRun();
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const f = await agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
        turnId: sAsync.turnId,
        workerId: 'w_brain_1',
        leaseTtlMs: 30_000,
      });
      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: execEntryId,
        sessionId: sAsync.sessionId,
        threadId: sAsync.threadId,
        turnId: sAsync.turnId,
        originRunId: runAsync,
        stepSeq: 1,
        entryKind: 'TOOL_CALL',
        idempotencyKey: `idem_async_${execEntryId}`,
        status: 'WAITING',
        waitKind: 'ASYNC_TOOL_HANDS',
        signalKey: SignalKeys.exec(execEntryId),
        deadlineAt: new Date(Date.now() + 60_000),
        toolCallId: 'tc_gen_img_1',
        toolName: 'generate_poster',
      });
      await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
        turnId: sAsync.turnId,
        fencingToken: f,
        targetStatus: 'WAITING',
      });
    });

    const completionHandler = createAgentHandsCompletionHandler({ db: dbHandle.db, redis: redisHandle.client });
    await completionHandler({
      jobId: 'maj_test_001' as ModelAsyncJobId,
      tenantId,
      traceId: IdFactory.trace(),
      capabilityFamily: 'media.image_gen',
      status: 'SUCCEEDED',
      bizType: 'AGENT_HANDS_EXECUTION',
      bizRefId: execEntryId,
      outputFiles: [{ fileId: 'file_img_01' as never, mimeType: 'image/png', sizeBytes: 1024 }],
      result: { url: 'https://cos.example/img.png' },
      errorCode: null,
      errorMessage: null,
      finishedAt: new Date().toISOString(),
    });

    const asyncTurnAfter = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.findById(tx, tenantId, sAsync.turnId),
    );
    expect(asyncTurnAfter?.status).toBe('QUEUED');

    const fAsync2 = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
        turnId: sAsync.turnId,
        workerId: 'w_brain_2',
        leaseTtlMs: 30_000,
      }),
    );
    const claimedAsyncTurn = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.findById(tx, tenantId, sAsync.turnId),
    );
    const asyncOutcome = await runDeterministicTurnRecovery({
      ctx: operatorCtx,
      turn: claimedAsyncTurn!,
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      fencingToken: fAsync2,
      durableStore,
      llmRecovery,
      toolPlane,
      signal: new AbortController().signal,
      logger,
    });
    expect(asyncOutcome.action).toBe('RESUME_LOOP');
    const asyncEvents = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentEventRepository.listBySessionAfterSeq(tx, tenantId, sAsync.sessionId, 0),
    );
    const imgToolResult = asyncEvents.find(
      (e) => e.eventType === 'tool/result' && e.payloadJson['toolCallId'] === 'tc_gen_img_1',
    );
    expect(imgToolResult).toBeDefined();
    expect(imgToolResult?.payloadJson['ok']).toBe(true);
  });

  it('AC-04 & P2-1 & P2-2: Deadline Sweep covers OAUTH_AUTH, MANUAL_RECONCILE(WAITING->COMPLETED & CANCELLING->CANCELLED), ASYNC_TOOL_HANDS, TIMER & PRD copy', async () => {
    const past = new Date(Date.now() - 5_000);
    const releasedHolds: string[] = [];

    // 1. OAUTH_AUTH 超期 -> authReq EXPIRED + Turn COMPLETED + PRD COPY-04
    const sOauth = await createSessionThreadTurn();
    const authId = IdFactory.connectorAuthRequest();
    const eOauth = IdFactory.agentLedgerEntry();
    const rOauth = IdFactory.agentRun();
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const f = await agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
        turnId: sOauth.turnId,
        workerId: 'w1',
        leaseTtlMs: 30_000,
      });
      await capabilityAuthRequestRepository.create(tx, tenantId, {
        id: authId,
        storeId: storeAId,
        userId: operatorId,
        sessionId: sOauth.sessionId,
        runId: rOauth,
        turnId: sOauth.turnId,
        agentCode: 'orchestrator',
        connectorId: IdFactory.connector() as ConnectorId,
        connectorName: '抖音',
        toolCallId: 'tc_oa',
        toolName: 'conn_dy__post',
        rawToolName: 'post',
        toolArgs: {},
        authMode: 'OAUTH_2_1',
        expiresAt: past,
      });
      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: eOauth,
        sessionId: sOauth.sessionId,
        threadId: sOauth.threadId,
        turnId: sOauth.turnId,
        originRunId: rOauth,
        stepSeq: 1,
        entryKind: 'TOOL_CALL',
        idempotencyKey: `idem_oa_${eOauth}`,
        status: 'WAITING',
        waitKind: 'OAUTH_AUTH',
        signalKey: SignalKeys.auth(authId),
        deadlineAt: past,
      });
      await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
        turnId: sOauth.turnId,
        fencingToken: f,
        targetStatus: 'WAITING',
      });
    });

    // 2. MANUAL_RECONCILE 72h 超期 (CANCELLING -> CANCELLED, P2-2 + COPY-05 + 释放 Hold)
    const sRecCan = await createSessionThreadTurn();
    const eRecCan = IdFactory.agentLedgerEntry();
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: eRecCan,
        sessionId: sRecCan.sessionId,
        threadId: sRecCan.threadId,
        turnId: sRecCan.turnId,
        originRunId: IdFactory.agentRun(),
        stepSeq: 1,
        entryKind: 'TOOL_CALL',
        idempotencyKey: `idem_rc_${eRecCan}`,
        status: 'WAITING',
        billingHoldId: 'hold_rec_72h',
        waitKind: 'MANUAL_RECONCILE',
        signalKey: SignalKeys.reconcile(eRecCan),
        deadlineAt: past,
        toolName: 'publish_post',
      });
      await agentLedgerRepository.applyMutation(tx, tenantId, { entryId: eRecCan, status: 'NEEDS_RECONCILE' });
      await agentTurnRepository.markCancelling(tx, tenantId, sRecCan.turnId, past);
    });

    // 3. ASYNC_TOOL_HANDS 15m 超期 -> FAILED + 唤醒 QUEUED
    const sHands = await createSessionThreadTurn();
    const eHands = IdFactory.agentLedgerEntry();
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const f = await agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
        turnId: sHands.turnId,
        workerId: 'w1',
        leaseTtlMs: 30_000,
      });
      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: eHands,
        sessionId: sHands.sessionId,
        threadId: sHands.threadId,
        turnId: sHands.turnId,
        originRunId: IdFactory.agentRun(),
        stepSeq: 1,
        entryKind: 'TOOL_CALL',
        idempotencyKey: `idem_ht_${eHands}`,
        status: 'WAITING',
        billingHoldId: 'hold_hands_15m',
        waitKind: 'ASYNC_TOOL_HANDS',
        signalKey: SignalKeys.exec(eHands),
        deadlineAt: past,
      });
      await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
        turnId: sHands.turnId,
        fencingToken: f,
        targetStatus: 'WAITING',
      });
    });

    // 4. TIMER 到期 -> COMPLETED + 唤醒 QUEUED
    const sTimer = await createSessionThreadTurn();
    const eTimer = IdFactory.agentLedgerEntry();
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const f = await agentTurnRepository.claimForHeadlessExecution(tx, tenantId, {
        turnId: sTimer.turnId,
        workerId: 'w1',
        leaseTtlMs: 30_000,
      });
      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: eTimer,
        sessionId: sTimer.sessionId,
        threadId: sTimer.threadId,
        turnId: sTimer.turnId,
        originRunId: IdFactory.agentRun(),
        stepSeq: 1,
        entryKind: 'WAIT_SIGNAL',
        idempotencyKey: `idem_tm_${eTimer}`,
        status: 'WAITING',
        waitKind: 'TIMER',
        signalKey: SignalKeys.timer(eTimer),
        deadlineAt: past,
      });
      await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
        turnId: sTimer.turnId,
        fencingToken: f,
        targetStatus: 'WAITING',
      });
    });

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

    const res = await sweepJob.runOnce();
    expect(res.skipped).toBe(false);
    expect(res.processed).toBeGreaterThanOrEqual(4);

    const [tOauth, aOauth, evOauth, tRecCan, evRecCan, tHands, tTimer] = await withTenantTransaction(
      dbHandle.db,
      tenantId,
      (tx) =>
        Promise.all([
          agentTurnRepository.findById(tx, tenantId, sOauth.turnId),
          capabilityAuthRequestRepository.findById(tx, tenantId, authId),
          agentEventRepository.listBySessionAfterSeq(tx, tenantId, sOauth.sessionId, 0),
          agentTurnRepository.findById(tx, tenantId, sRecCan.turnId),
          agentEventRepository.listBySessionAfterSeq(tx, tenantId, sRecCan.sessionId, 0),
          agentTurnRepository.findById(tx, tenantId, sHands.turnId),
          agentTurnRepository.findById(tx, tenantId, sTimer.turnId),
        ]),
    );

    expect(tOauth?.status).toBe('COMPLETED');
    expect(aOauth?.status).toBe('EXPIRED');
    expect(evOauth.some((e) => e.payloadJson['text'] === '等待确认已超过 24 小时，本次任务已自动结束，未产生的积分冻结已退回。')).toBe(true);

    expect(tRecCan?.status).toBe('CANCELLED');
    expect(evRecCan.some((e) => e.payloadJson['text'] === '异常核实已超过 72 小时未处理，系统已自动放弃该操作并退回暂扣积分。')).toBe(true);
    expect(releasedHolds).toContain('hold_rec_72h');

    expect(tHands?.status).toBe('QUEUED');
    expect(releasedHolds).toContain('hold_hands_15m');
    expect(tTimer?.status).toBe('QUEUED');
  });

  it('P1-2 & AC-08 HTTP: buildApp wires handsDispatcher on POST /turns/:turnId/cancel and verifies SHA-256 token on Hands Webhook', async () => {
    let cancelCalls = 0;
    const mockHands: HandsDispatchPort = {
      channel: 'MODEL_ASYNC',
      async dispatchExecution() { return { status: 'ACCEPTED' }; },
      async queryExecution() { return { status: 'RUNNING' }; },
      async cancelExecution() {
        cancelCalls += 1;
        return { status: 'CANCELLED' };
      },
    };

    const app = await buildApp({
      db: dbHandle,
      redis: redisHandle,
      handsDispatcher: mockHands,
      bullmqPrefix: `ls:bullmq:test962:${Date.now()}`,
    });

    try {
      // 注册商家账号获取真实会话 Cookie
      const mobile = `139${String(Date.now()).slice(-8)}`;
      await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/sms/send',
        payload: { mobile, scene: 'register' },
      });
      const regRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/register',
        payload: {
          mobile,
          code: '123456',
          password: 'Password123',
          companyName: `962 HTTP 验收店_${Date.now().toString(36).slice(-4)}`,
          displayName: '测试老板',
          industry: 'retail',
        },
      });
      expect(regRes.statusCode).toBe(201);
      const setCookie = regRes.headers['set-cookie'];
      const cookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie)!.split(';')[0]!;
      const regBody = regRes.json() as {
        data: { tenant: { id: TenantId }; user: { id: UserId }; store?: { id: StoreId } };
      };
      const httpTenantId = regBody.data.tenant.id;
      cleanupTenantIds.add(httpTenantId);

      // 构造 1 条 WAITING(ASYNC_TOOL_HANDS) 账本用于 HTTP Cancel 测试
      const httpCtx: TenantContext = {
        traceId: IdFactory.trace(),
        tenantId: httpTenantId,
        storeId: regBody.data.store?.id,
        userId: regBody.data.user.id,
        role: 'tenant_owner',
      };
      const tCancel = await createSessionThreadTurn({ ctx: httpCtx });
      const execCancelId = IdFactory.agentLedgerEntry();
      await withTenantTransaction(dbHandle.db, httpTenantId, async (tx) => {
        const f = await agentTurnRepository.claimForHeadlessExecution(tx, httpTenantId, {
          turnId: tCancel.turnId,
          workerId: 'w_http',
          leaseTtlMs: 30_000,
        });
        await agentLedgerRepository.createPlannedOrDispatched(tx, httpTenantId, {
          id: execCancelId,
          sessionId: tCancel.sessionId,
          threadId: tCancel.threadId,
          turnId: tCancel.turnId,
          originRunId: IdFactory.agentRun(),
          stepSeq: 1,
          entryKind: 'TOOL_CALL',
          idempotencyKey: `idem_hc_${execCancelId}`,
          status: 'WAITING',
          waitKind: 'ASYNC_TOOL_HANDS',
          signalKey: SignalKeys.exec(execCancelId),
          deadlineAt: new Date(Date.now() + 60_000),
        });
        await agentTurnRepository.transitionStatusFenced(tx, httpTenantId, {
          turnId: tCancel.turnId,
          fencingToken: f,
          targetStatus: 'WAITING',
        });
      });

      const cancelHttp = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/agent/turns/${tCancel.turnId}/cancel`,
        headers: { cookie },
        payload: { reason: 'HTTP 取消测试' },
      });
      expect(cancelHttp.statusCode).toBe(200);
      expect((cancelHttp.json() as { data: { turnStatus: string } }).data.turnStatus).toBe('CANCELLING');
      expect(cancelCalls).toBe(1);

      // 等待异步回调收敛为 CANCELLED
      for (let i = 0; i < 30; i += 1) {
        const row = await withTenantTransaction(dbHandle.db, httpTenantId, (tx) =>
          agentTurnRepository.findById(tx, httpTenantId, tCancel.turnId),
        );
        if (row?.status === 'CANCELLED') break;
        await new Promise((r) => setTimeout(r, 30));
      }
      const cancelledTurn = await withTenantTransaction(dbHandle.db, httpTenantId, (tx) =>
        agentTurnRepository.findById(tx, httpTenantId, tCancel.turnId),
      );
      expect(cancelledTurn?.status).toBe('CANCELLED');

      // 构造 1 条带 SHA-256 callbackTokenHash 的 Hands 账本验证 Webhook 验签（错 Token 401 / 对 Token 200 唤醒）
      const tHook = await createSessionThreadTurn({ ctx: httpCtx });
      const execHookId = IdFactory.agentLedgerEntry();
      const rawToken = 'tok_valid_962_secret_abc';
      await withTenantTransaction(dbHandle.db, httpTenantId, async (tx) => {
        const f = await agentTurnRepository.claimForHeadlessExecution(tx, httpTenantId, {
          turnId: tHook.turnId,
          workerId: 'w_hook',
          leaseTtlMs: 30_000,
        });
        await agentLedgerRepository.createPlannedOrDispatched(tx, httpTenantId, {
          id: execHookId,
          sessionId: tHook.sessionId,
          threadId: tHook.threadId,
          turnId: tHook.turnId,
          originRunId: IdFactory.agentRun(),
          stepSeq: 1,
          entryKind: 'TOOL_CALL',
          idempotencyKey: `idem_wh_${execHookId}`,
          status: 'WAITING',
          waitKind: 'ASYNC_TOOL_HANDS',
          signalKey: SignalKeys.exec(execHookId),
          deadlineAt: new Date(Date.now() + 60_000),
          evidenceRefsJson: { callbackTokenHash: createHash('sha256').update(rawToken).digest('hex') },
        });
        await agentTurnRepository.transitionStatusFenced(tx, httpTenantId, {
          turnId: tHook.turnId,
          fencingToken: f,
          targetStatus: 'WAITING',
        });
      });

      const badHook = await app.inject({
        method: 'POST',
        url: `/api/v1/webhooks/agent-hands/${execHookId}?token=wrong_token_0000`,
        payload: { idempotencyKey: 'wh_1', status: 'COMPLETED', output: 'ok' },
      });
      expect(badHook.statusCode).toBe(401);

      const okHook = await app.inject({
        method: 'POST',
        url: `/api/v1/webhooks/agent-hands/${execHookId}?token=${rawToken}`,
        payload: { idempotencyKey: 'wh_1', status: 'COMPLETED', output: 'ok' },
      });
      expect(okHook.statusCode).toBe(200);
      expect((okHook.json() as { data: { applied: boolean } }).data).toMatchObject({
        applied: true,
      });
      const wokeHookTurn = await withTenantTransaction(dbHandle.db, httpTenantId, (tx) =>
        agentTurnRepository.findById(tx, httpTenantId, tHook.turnId),
      );
      expect(wokeHookTurn?.status).toBe('QUEUED');
    } finally {
      await app.close();
    }
  });
});
