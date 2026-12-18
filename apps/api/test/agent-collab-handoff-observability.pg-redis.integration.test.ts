import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  containsUnredactedSensitivePattern,
  createSessionDatasetExportAdapter,
  deliverChildOutcomeInTx,
  drainAsyncInboxOnParentTurnFinishInTx,
  projectMerchantTaskGraph,
} from '@lingshu/agent-runtime';
import {
  agentEventRepository,
  agentHandoffRepository,
  agentLedgerRepository,
  agentObservabilityRepository,
  agentSessionAdminRepository,
  agentSessionRepository,
  agentTaskGraphRepository,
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
  type AgentThreadId,
  type AgentTurnId,
  type HandoffId,
  type SessionId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { createAgentHandoffService } from '../src/modules/agent/agent-handoff.service.js';
import { createMerchantAgentSessionOperations } from '../src/modules/agent/agent-session.service.js';
import { createAgentTurnControlService } from '../src/modules/agent/agent-turn-control.service.js';
import { requireTestEnv, requiredDatabaseUrl, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

describe('L5 Multi-Agent Handoff, TaskGraph, Observability & Dataset Export (real PG + Redis)', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const tenantId: TenantId = IdFactory.tenant();
  const userId: UserId = IdFactory.user();
  const sessionId: SessionId = IdFactory.session();
  let primaryThreadId: AgentThreadId;
  let primaryTurnId: AgentTurnId;
  const createdSessionIds: SessionId[] = [sessionId];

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
    redisHandle = createRedisClient({
      url: live.redisUrl!,
      purpose: 'general',
      logger: createLogger('l5-integration-test'),
    });
    await assertTestPing(await redisHandle.ping(), 'Redis');

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await tenantRepository.create(tx, {
        id: tenantId,
        name: `L5 集成测试企业_${tenantId.slice(-6)}`,
        industry: 'retail',
      });
      await agentSessionRepository.create(tx, tenantId, {
        id: sessionId,
        createdBy: userId,
        agentCode: 'orchestrator',
        title: 'L5 协同与交接测试会话（含 13812345678）',
      });
      const thread = await agentThreadRepository.createPrimaryIfAbsent(tx, tenantId, {
        sessionId,
        agentCode: 'orchestrator',
        intakePolicy: WORKBENCH_DEFAULT_INTAKE_POLICY,
      });
      primaryThreadId = thread.id as AgentThreadId;
      const receipt = await agentTurnRepository.intakeMessage(tx, tenantId, {
        sessionId,
        thread,
        triggeredBy: userId,
        actorRole: 'tenant_owner',
        traceId: ownerCtx.traceId,
        clientRequestId: `init_${sessionId}`,
        content: '帮我跟进客户 13812345678 的高意向线索',
        fileIds: [],
      });
      primaryTurnId = receipt.turnId;

      await agentEventRepository.appendEventsAtomic(tx, tenantId, {
        sessionId,
        threadId: primaryThreadId,
        turnId: primaryTurnId,
        events: [
          {
            eventType: 'user/message',
            payloadJson: { text: '客户手机号 13812345678，身份证 11010119900101123X，密钥 sk-secret1234567890' },
          },
        ],
      });

      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: IdFactory.agentLedgerEntry(),
        sessionId,
        threadId: primaryThreadId,
        turnId: primaryTurnId,
        originRunId: IdFactory.agentRun(),
        stepSeq: 1,
        entryKind: 'DELEGATION',
        idempotencyKey: `test_dlg_${sessionId}`,
        status: 'COMPLETED',
        toolName: 'delegate_to_agent',
        inputJson: {
          delegationId: 'dlg_pg_test_1',
          mode: 'SYNC_WAIT',
          toAgentCode: 'acquisition',
          goal: '生成活动方案',
        },
        resultJson: { summary: '已完成活动方案草稿' },
      });
    });
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.execute(`DELETE FROM agent_handoffs WHERE tenant_id = '${tenantId}'`);
      await tx.execute(`DELETE FROM hitl_approvals WHERE tenant_id = '${tenantId}'`);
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

  it('executes 9-state Handoff dispatch, loop detection, and PENDING_GATE -> approval dispatch on real PG + Redis', async () => {
    const handoffService = createAgentHandoffService({
      db: dbHandle.db,
      redis: redisHandle.client,
    });

    // 1. tenant_owner 具备 lead.handoff -> 直接派发目标会话
    const dispatched = await handoffService.initiateHandoff(ownerCtx, {
      sourceSessionId: sessionId,
      sourceThreadId: primaryThreadId,
      sourceTurnId: primaryTurnId,
      rootSessionId: sessionId,
      fromAgentCode: 'orchestrator',
      toAgentCode: 'acquisition_specialist',
      handoffType: 'LEAD_TRANSFER',
      goal: '跟进高意向客户',
      factsSummary: '客户咨询门店体验卡',
      expectedDeliverable: '产出跟进话术与邀约方案',
      idempotencyKey: `hnd_ok_${sessionId}`,
    });
    expect(dispatched.ok).toBe(true);
    expect(dispatched.status).toBe('DISPATCHED');
    expect(dispatched.targetSessionId).toBeTruthy();
    if (dispatched.targetSessionId) createdSessionIds.push(dispatched.targetSessionId);

    // 2. 再次交接回 orchestrator -> 命中防环拦截 REJECTED
    const looped = await handoffService.initiateHandoff(ownerCtx, {
      sourceSessionId: sessionId,
      sourceThreadId: primaryThreadId,
      sourceTurnId: primaryTurnId,
      rootSessionId: sessionId,
      parentHandoffId: dispatched.handoffId,
      fromAgentCode: 'acquisition_specialist',
      toAgentCode: 'orchestrator',
      handoffType: 'LEAD_TRANSFER',
      goal: '再次移交回总管家',
      factsSummary: '环路测试',
      expectedDeliverable: '应当被防环拦截',
      idempotencyKey: `hnd_loop_${sessionId}`,
    });
    expect(looped.status).toBe('REJECTED');
    expect(looped.degradedToManual).toBe(true);

    // 3. store_operator 无 lead.handoff 权限 -> 落 PENDING_GATE 并创建 hitl_approvals
    const operatorCtx: TenantContext = {
      ...ownerCtx,
      role: 'store_operator',
    };
    const gated = await handoffService.initiateHandoff(operatorCtx, {
      sourceSessionId: sessionId,
      sourceThreadId: primaryThreadId,
      sourceTurnId: primaryTurnId,
      rootSessionId: sessionId,
      fromAgentCode: 'orchestrator',
      toAgentCode: 'content_creator',
      handoffType: 'LEAD_TRANSFER',
      goal: '需店长确认的交接',
      factsSummary: '待审核交接',
      expectedDeliverable: '确认后派发',
      idempotencyKey: `hnd_gate_${sessionId}`,
    });
    expect(gated.status).toBe('PENDING_GATE');
    expect(gated.approvalId).toBeTruthy();

    // 4. 审批通过同事务推进 PENDING_GATE -> DISPATCHED
    const approved = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      handoffService.dispatchApprovedHandoffInTx(tx, ownerCtx, gated.handoffId as HandoffId),
    );
    expect(approved.targetSessionId).toBeTruthy();

    // 5. 校验 HandoffViewDto 可读名称与时间线
    const view = await handoffService.getHandoffView(ownerCtx, dispatched.handoffId as HandoffId);
    expect(view.fromAgentName).toBe('AI 经营总管家');
    expect(view.statusLabel).toBe('已派发交接');
  });

  it('projects TaskGraph, lists admin sessions with readable names, and exports 100% redacted JSONL', async () => {
    const bundle = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTaskGraphRepository.queryTurnTaskGraph(tx, tenantId, sessionId, primaryTurnId),
    );
    const merchantGraph = projectMerchantTaskGraph(bundle, { sessionId, turnId: primaryTurnId });
    expect(merchantGraph.totalCount).toBe(1);
    expect(merchantGraph.steps[0]?.agentName).toBe('获客官');

    const now = new Date();
    const from = new Date(now.getTime() - 24 * 60 * 60 * 1_000);
    const to = new Date(now.getTime() + 60_000);
    const adminList = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      agentSessionAdminRepository.listAdminSessionsPlatform(tx, {
        tenantId,
        from,
        to,
        page: 1,
        pageSize: 20,
      }),
    );
    expect(adminList.total).toBeGreaterThanOrEqual(1);
    expect(adminList.items[0]?.tenantName).toContain('L5 集成测试企业');

    const obs = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      agentObservabilityRepository.queryObservabilityPlatform(tx, {
        tenantId,
        from,
        to,
        granularity: 'day',
      }),
    );
    expect(obs.topAnomalies).toBeDefined();

    const exporter = createSessionDatasetExportAdapter({ db: dbHandle.db });
    const exported = await exporter.exportSessionJsonl({ tenantId, sessionId });
    expect(exported.lineCount).toBeGreaterThanOrEqual(1);
    expect(containsUnredactedSensitivePattern(exported.ndjson)).toBe(false);
    expect(exported.ndjson).not.toContain('13812345678');
    expect(exported.ndjson).not.toContain('11010119900101123X');
    expect(exported.ndjson).not.toContain('sk-secret1234567890');
  });

  it('AC-02 & BR-12: buffers two ASYNC_DELEGATE outcomes while parent waits, exposes via detail+snapshot, drains once on finish, and cascades SYNC_WAIT cancel only', async () => {
    const logger = createLogger('l5-inbox-cancel-test');
    const inboxSessionId = IdFactory.session();
    const now = new Date();

    const { parentThreadId, parentTurnId, asyncChild1, asyncChild2, syncChild } = await withTenantTransaction(
      dbHandle.db,
      tenantId,
      async (tx) => {
        await agentSessionRepository.create(tx, tenantId, {
          id: inboxSessionId,
          createdBy: userId,
          agentCode: 'orchestrator',
          title: '异步收件箱与级联取消验证会话',
        });
        const parentThread = await agentThreadRepository.createPrimaryIfAbsent(tx, tenantId, {
          sessionId: inboxSessionId,
          agentCode: 'orchestrator',
          intakePolicy: WORKBENCH_DEFAULT_INTAKE_POLICY,
        });
        const pTurn = await agentTurnRepository.intakeMessage(tx, tenantId, {
          sessionId: inboxSessionId,
          thread: parentThread,
          triggeredBy: userId,
          actorRole: 'tenant_owner',
          traceId: ownerCtx.traceId,
          clientRequestId: `parent_wait_${inboxSessionId}`,
          content: '启动异步与同步协同任务',
          fileIds: [],
          now,
        });
        // 保持 activeTurnId，事务外用 PlatformTx 将测试 Turn 设为 WAITING 模拟审批挂起
        await agentThreadRepository.updateActiveTurn(tx, tenantId, parentThread.id as AgentThreadId, pTurn.turnId);

        const spawnChild = async (mode: 'ASYNC_DELEGATE' | 'SYNC_WAIT', agentCode: string, idx: number) => {
          const dlgId = IdFactory.agentDelegation();
          const cThreadId = IdFactory.agentThread();
          const cTurnId = IdFactory.agentTurn();
          const cThread = await agentThreadRepository.createChild(tx, tenantId, {
            id: cThreadId,
            sessionId: inboxSessionId,
            parentThreadId: parentThread.id as AgentThreadId,
            delegationId: dlgId,
            depth: 1,
            agentCode,
            presetVersion: 1,
            intakePolicy: WORKBENCH_DEFAULT_INTAKE_POLICY,
          });
          await agentTurnRepository.intakeMessage(tx, tenantId, {
            sessionId: inboxSessionId,
            allocatedTurnId: cTurnId,
            thread: cThread,
            triggeredBy: userId,
            actorRole: 'tenant_owner',
            traceId: ownerCtx.traceId,
            clientRequestId: `child_${dlgId}`,
            content: `子任务 ${idx}`,
            fileIds: [],
            now,
          });
          const entry = await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
            id: IdFactory.agentLedgerEntry(),
            sessionId: inboxSessionId,
            threadId: parentThread.id as AgentThreadId,
            turnId: pTurn.turnId,
            originRunId: IdFactory.agentRun(),
            stepSeq: 1,
            entryKind: 'DELEGATION',
            idempotencyKey: `dlg_test:${pTurn.turnId}:${idx}`,
            status: mode === 'SYNC_WAIT' ? 'WAITING' : 'DISPATCHED',
            toolName: 'delegate_to_agent',
            waitKind: mode === 'SYNC_WAIT' ? 'SUBAGENT' : null,
            inputJson: {
              delegationId: dlgId,
              mode,
              toAgentCode: agentCode,
              goal: `子目标 ${idx}`,
              childThreadId: cThreadId,
              childTurnId: cTurnId,
            },
            now,
          });
          return { dlgId, entryId: entry.id, threadId: cThreadId, turnId: cTurnId };
        };

        const c1 = await spawnChild('ASYNC_DELEGATE', 'ops_analyst', 1);
        const c2 = await spawnChild('ASYNC_DELEGATE', 'content_creator', 2);
        const c3 = await spawnChild('SYNC_WAIT', 'acquisition_specialist', 3);

        return {
          parentThreadId: parentThread.id as AgentThreadId,
          parentTurnId: pTurn.turnId,
          asyncChild1: c1,
          asyncChild2: c2,
          syncChild: c3,
        };
      },
    );

    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.execute(
        `UPDATE agent_turns SET status = 'WAITING', lease_fencing_token = 1 WHERE tenant_id = '${tenantId}' AND id IN ('${parentTurnId}', '${syncChild.turnId}')`,
      );
    });

    // 1. 父 WAITING 期间两项 ASYNC_DELEGATE 子任务先后完成 -> 入箱 2 项
    const out1 = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      deliverChildOutcomeInTx(tx, ownerCtx, {
        childThreadId: asyncChild1.threadId,
        childTurnId: asyncChild1.turnId,
        status: 'COMPLETED',
        summary: '异步结果一：客流分析完成',
      }),
    );
    const out2 = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      deliverChildOutcomeInTx(tx, ownerCtx, {
        childThreadId: asyncChild2.threadId,
        childTurnId: asyncChild2.turnId,
        status: 'COMPLETED',
        summary: '异步结果二：活动文案完成',
      }),
    );
    expect(out1.bufferedToInbox).toBe(true);
    expect(out2.bufferedToInbox).toBe(true);

    // 2. 通过 getSessionDetail 与 getSessionSnapshot 两条路径读取，均完整返回 2 项
    const sessionService = createMerchantAgentSessionOperations({
      db: dbHandle.db,
      redis: redisHandle.client,
      fileQueryPort: {} as never,
    });
    const detailBefore = await sessionService.getSessionDetail(ownerCtx, inboxSessionId);
    const snapBefore = await sessionService.getSessionSnapshot(ownerCtx, inboxSessionId);
    expect(detailBefore.asyncInboxCount).toBe(2);
    expect(detailBefore.asyncInboxItems).toHaveLength(2);
    expect(snapBefore.asyncInboxCount).toBe(2);
    expect(snapBefore.asyncInboxItems).toHaveLength(2);

    // 3. 父 Turn 终态同事务 drain 汇总一次 -> 收件箱清零并产生 1 条汇总 Turn
    const drained = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      drainAsyncInboxOnParentTurnFinishInTx(tx, ownerCtx, inboxSessionId, parentThreadId, parentTurnId),
    );
    expect(drained.wakeTurnId).toBeTruthy();

    const detailAfter = await sessionService.getSessionDetail(ownerCtx, inboxSessionId);
    expect(detailAfter.asyncInboxCount).toBe(0);
    expect(detailAfter.asyncInboxItems).toEqual([]);

    // 4. 取消父 Turn：级联取消 SYNC_WAIT 子任务并收敛账本，跳过仍在运行的 ASYNC_DELEGATE 子任务
    // 再挂一个运行中的 ASYNC_DELEGATE 子任务以验证 skippedAsyncDelegations
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: IdFactory.agentLedgerEntry(),
        sessionId: inboxSessionId,
        threadId: parentThreadId,
        turnId: parentTurnId,
        originRunId: IdFactory.agentRun(),
        stepSeq: 2,
        entryKind: 'DELEGATION',
        idempotencyKey: `dlg_async_keep:${parentTurnId}`,
        status: 'DISPATCHED',
        toolName: 'delegate_to_agent',
        inputJson: {
          delegationId: IdFactory.agentDelegation(),
          mode: 'ASYNC_DELEGATE',
          toAgentCode: 'ops_analyst',
          goal: '后台继续执行',
        },
        now,
      });
    });

    const turnControlService = createAgentTurnControlService({
      db: dbHandle.db,
      redis: redisHandle.client,
      logger,
    });
    const cancelRes = await turnControlService.cancelTurn(ownerCtx, parentTurnId, 'USER_CANCELLED');
    expect(cancelRes.turnStatus).toBe('CANCELLED');
    expect(cancelRes.skippedAsyncDelegations).toBe(1);

    const [syncChildTurn, syncLedger] = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => [
      await agentTurnRepository.findById(tx, tenantId, syncChild.turnId),
      await agentLedgerRepository.findById(tx, tenantId, syncChild.entryId as never),
    ]);
    expect(syncChildTurn?.status).toBe('CANCELLED');
    expect(syncLedger?.status).toBe('CANCELLED');
  });
});
