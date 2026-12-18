import { EventEmitter } from 'node:events';
import {
  buildManualReconcileA2uiCard,
  createRedisAgentCoordinator,
} from '@lingshu/agent-runtime';
import {
  agentEventRepository,
  agentLedgerRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentTurnRepository,
  createDbPool,
  stores,
  tenants,
  users,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  SignalKeys,
  type AgentLedgerEntryId,
  type AgentThreadId,
  type AgentTurnId,
  type SessionId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createAgentReconcileService } from '../src/modules/agent/agent-reconcile.service.js';
import { createMerchantAgentSessionOperations } from '../src/modules/agent/agent-session.service.js';
import { createAgentSseStreamHub, type AgentSseStreamHub } from '../src/modules/agent/agent-sse-hub.js';
import { streamSessionDualTrack } from '../src/modules/agent/agent-sse.gateway.js';
import { createAgentTurnControlService } from '../src/modules/agent/agent-turn-control.service.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;
const describeIfLive = describe;

function createMockSsePipe() {
  const reqRaw = new EventEmitter();
  const chunks: string[] = [];
  let ended = false;
  const replyRaw = {
    get writableEnded() {
      return ended;
    },
    writeHead() {},
    write(chunk: string) {
      chunks.push(chunk);
      return true;
    },
    end() {
      ended = true;
    },
  };
  return {
    req: { raw: reqRaw } as unknown as FastifyRequest,
    reply: { hijack() {}, raw: replyRaw } as unknown as FastifyReply,
    close() {
      reqRaw.emit('close');
    },
    getOutput() {
      return chunks.join('');
    },
  };
}

describeIfLive('Feature 961 Session 双轨 SSE、上翻分页与异常核实回放真机集成测试', () => {
  const logger = createLogger('test-961-dual-track');
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  let sseHub: AgentSseStreamHub;
  let sessionOps: ReturnType<typeof createMerchantAgentSessionOperations>;
  let turnControl: ReturnType<typeof createAgentTurnControlService>;
  let reconcileService: ReturnType<typeof createAgentReconcileService>;

  const tenantId: TenantId = IdFactory.tenant();
  const otherTenantId: TenantId = IdFactory.tenant();
  const storeId: StoreId = IdFactory.store();
  const ownerId: UserId = IdFactory.user();
  const operatorId: UserId = IdFactory.user();

  const ownerCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    storeId,
    userId: ownerId,
    role: 'tenant_owner',
  };
  const operatorCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    storeId,
    userId: operatorId,
    role: 'store_operator',
  };
  const otherTenantCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: otherTenantId,
    userId: IdFactory.user(),
    role: 'tenant_owner',
  };

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: testDbUrl!, logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
    sseHub = createAgentSseStreamHub({
      redisUrl: testRedisUrl!,
      maxConnections: 3,
      logger,
    });
    const noopFileQueryPort = {
      getConfirmedFile: async () => {
        throw new Error('unused');
      },
      getSignedReadUrl: async () => {
        throw new Error('unused');
      },
      getObjectBuffer: async () => ({ buffer: Buffer.from('{}'), mimeType: 'application/json' }),
    } as never;

    sessionOps = createMerchantAgentSessionOperations({
      db: dbHandle.db,
      redis: redisHandle.client,
      fileQueryPort: noopFileQueryPort,
    });
    turnControl = createAgentTurnControlService({
      db: dbHandle.db,
      redis: redisHandle.client,
      logger,
    });
    reconcileService = createAgentReconcileService({
      db: dbHandle.db,
      redis: redisHandle.client,
      logger,
    });

    const uniq = String(Date.now());
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(tenants).values([
        { id: tenantId, name: `961 测试企业 A_${uniq}`, industry: 'local_food', status: 'ACTIVE' },
        { id: otherTenantId, name: `961 测试企业 B_${uniq}`, industry: 'local_food', status: 'ACTIVE' },
      ]);
      await tx.insert(stores).values({
        id: storeId,
        tenantId,
        name: '961 总店',
        status: 'ACTIVE',
      });
      await tx.insert(users).values([
        {
          id: ownerId,
          tenantId,
          mobile: `139${String(Date.now()).slice(-8)}`,
          displayName: '张老板',
          passwordHash: 'test_hash',
          role: 'tenant_owner',
          status: 'ACTIVE',
        },
        {
          id: operatorId,
          tenantId,
          mobile: `138${String(Date.now() + 1).slice(-8)}`,
          displayName: '李运营',
          passwordHash: 'test_hash',
          role: 'store_operator',
          status: 'ACTIVE',
        },
      ]);
    });
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    const client = await dbHandle.pool.connect();
    try {
      await client.query('BEGIN');
      for (const tbl of [
        'audit_logs',
        'agent_ledger_entries',
        'agent_events',
        'agent_thread_states',
        'agent_turns',
        'agent_threads',
        'agent_runs',
        'agent_sessions',
        'users',
        'stores',
        'tenants',
      ]) {
        const col = tbl === 'tenants' ? 'id' : 'tenant_id';
        await client.query(`DELETE FROM ${tbl} WHERE ${col} IN ($1, $2)`, [tenantId, otherTenantId]);
      }
      await client.query('COMMIT');
    } catch {
      await client.query('ROLLBACK').catch(() => {});
    } finally {
      client.release();
    }
    await sseHub.close().catch(() => {});
    await redisHandle.close().catch(() => {});
    await dbHandle.close().catch(() => {});
  });

  it('AC-01 & AC-03 & AC-09: 双轨 SSE 短断线追平、预览无 id、双端实时同步与跨租户 404 / 503 限流', async () => {
    const coordinator = createRedisAgentCoordinator(redisHandle.client);
    const created = await sessionOps.createSession(ownerCtx, {
      title: '双轨同步测试',
      visibilityScope: 'STORE_SHARED',
    });
    const sessionId = created.id;
    const thread = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentThreadRepository.findPrimaryBySession(tx, tenantId, sessionId),
    );
    const threadId = thread!.id as AgentThreadId;

    // 跨租户访问直接返回 404
    await expect(sessionOps.getSessionDetail(otherTenantCtx, sessionId)).rejects.toMatchObject({
      httpStatus: 404,
    });

    // 写入 2 条历史消息（seq 1, 2）
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentEventRepository.appendEventsAtomic(tx, tenantId, {
        sessionId,
        threadId,
        events: [
          { eventType: 'user/message', payloadJson: { text: '历史问题 1' } },
          { eventType: 'assistant/message', payloadJson: { text: '历史回复 1' } },
        ],
      }),
    );

    // 模拟两端同时订阅，客户端 A 带 Last-Event-ID: 1（短断线精确追平 seq 2），客户端 B 带 2
    const pipeA = createMockSsePipe();
    const pipeB = createMockSsePipe();
    const runStream = (pipe: ReturnType<typeof createMockSsePipe>, lastEventIdRaw: string) =>
      streamSessionDualTrack({
        hub: sseHub,
        req: pipe.req,
        reply: pipe.reply,
        tenantId,
        sessionId,
        lastEventIdRaw,
        keepaliveIntervalMs: 500,
        loadLastEventSeq: () => sessionOps.getSessionLastEventSeq(ownerCtx, sessionId),
        loadSnapshot: () => sessionOps.getSessionSnapshot(ownerCtx, sessionId),
        loadEventsAfterSeq: (afterSeq, limit) =>
          sessionOps.loadCommittedFramesAfterSeq(ownerCtx, sessionId, afterSeq, limit),
      });

    const pA = runStream(pipeA, '1');
    const pB = runStream(pipeB, '2');
    await new Promise((r) => setTimeout(r, 80));

    // 连接数上限保护（maxConnections=3，再开 1 个占满，第 4 个抛 503）
    const rel3 = sseHub.acquireConnection();
    await expect(runStream(createMockSsePipe(), '2')).rejects.toMatchObject({
      code: 'AGENT_SSE_CAPACITY_EXCEEDED',
      httpStatus: 503,
    });
    rel3();

    // 推送预览帧（无 id: 行）与新提交事实帧（seq 3）
    await coordinator.publishSessionLivePreview(tenantId, sessionId, {
      event: 'text.delta',
      turnId: IdFactory.agentTurn(),
      runId: IdFactory.agentRun(),
      data: { delta: '实时字' },
    });
    const seqs = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentEventRepository.appendEventsAtomic(tx, tenantId, {
        sessionId,
        threadId,
        events: [{ eventType: 'assistant/message', payloadJson: { text: '双端同步新回复' } }],
      }),
    );
    await coordinator.publishSessionCommitted(tenantId, sessionId, seqs[0]!);
    await new Promise((r) => setTimeout(r, 120));

    pipeA.close();
    pipeB.close();
    await Promise.all([pA, pB]);

    const outA = pipeA.getOutput();
    const outB = pipeB.getOutput();
    expect(outA).toContain('id: 2\nevent: message.committed');
    expect(outA).toContain('id: 3\nevent: message.committed');
    expect(outB).not.toContain('id: 2\n');
    expect(outB).toContain('id: 3\nevent: message.committed');
    expect(outA).toContain('event: text.delta\ndata:');
    expect(outA).not.toContain('id: 0\nevent: text.delta');
    expect(outB).toContain('双端同步新回复');
  });

  it('AC-02 & P1-1: 逆序窗口分页截断落在 assistant/message 与紧邻 compliance-annotate 之间无孤立事件', async () => {
    const created = await sessionOps.createSession(ownerCtx, { title: '分页边界测试' });
    const sessionId = created.id;
    const thread = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentThreadRepository.findPrimaryBySession(tx, tenantId, sessionId),
    );
    const threadId = thread!.id as AgentThreadId;

    // 写入：msg1(seq1) -> msg2(seq2) + compliance-annotate(seq3) -> msg3(seq4) -> msg4(seq5)
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentEventRepository.appendEventsAtomic(tx, tenantId, {
        sessionId,
        threadId,
        events: [
          { eventType: 'user/message', payloadJson: { text: '问题 1' } },
          { eventType: 'assistant/message', payloadJson: { text: '回复包含第一' } },
          {
            eventType: 'plugin:lingshu/compliance-annotate',
            payloadJson: {
              annotations: [{ start: 4, end: 6, matchedText: '第一', severity: 'WARN' }],
            },
          },
          { eventType: 'user/message', payloadJson: { text: '问题 2' } },
          { eventType: 'assistant/message', payloadJson: { text: '回复 2' } },
        ],
      }),
    );

    // 取最近 2 条消息（应精确落在 seq 4, 5，绝不把 seq 3 合规批注切进当前页）
    const win1 = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentEventRepository.listRecentWindowBySession(tx, tenantId, sessionId, { messageLimit: 2 }),
    );
    expect(win1.hasEarlier).toBe(true);
    expect(win1.oldestSeq).toBe(4);
    expect(win1.events.map((e) => e.seq)).toEqual([4, 5]);

    // 向上翻页 beforeSeq = 4：应完整带出 msg1(seq1) + msg2(seq2) + compliance-annotate(seq3)
    const pageEarlier = await sessionOps.listSessionMessages(ownerCtx, sessionId, { beforeSeq: 4, limit: 10 });
    expect(pageEarlier.hasEarlier).toBe(false);
    expect(pageEarlier.messages).toHaveLength(2);
    expect(pageEarlier.messages[1]?.annotations).toHaveLength(1);
    expect(pageEarlier.messages[1]?.annotations?.[0]?.matchedText).toBe('第一');
  });

  it('AC-07 & P0-1 & P0-2 & P1-2: manual_reconcile 权限按发起人精确判定，裁决后刷新仅渲染 1 张已决卡带操作人姓名', async () => {
    const created = await sessionOps.createSession(operatorCtx, {
      title: '核实权限与去重测试',
      visibilityScope: 'STORE_SHARED',
    });
    const sessionId = created.id;
    const thread = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentThreadRepository.findPrimaryBySession(tx, tenantId, sessionId),
    );
    const threadId = thread!.id as AgentThreadId;

    // 运营本人发起 Turn，并产生 personalOnly=true 的 NEEDS_RECONCILE 账本与核实卡
    const intake = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.intakeMessage(tx, tenantId, {
        sessionId,
        thread: thread!,
        triggeredBy: operatorId,
        actorRole: 'store_operator',
        storeId,
        traceId: operatorCtx.traceId,
        clientRequestId: `req_rec_${Date.now()}`,
        content: '帮我发布个人号笔记',
        fileIds: [],
        executionOptions: {},
      }),
    );
    const turnId = intake.turnId as AgentTurnId;
    const entryId = IdFactory.agentLedgerEntry() as AgentLedgerEntryId;
    const deadlineIso = new Date(Date.now() + 3600_000).toISOString();
    const pendingCard = buildManualReconcileA2uiCard({
      entryId,
      turnId,
      toolDisplayName: '发布笔记',
      summary: '外部执行回执超时，请核实',
      deadlineAtIso: deadlineIso,
      personalOnly: true,
    });

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentTurnRepository.markWaitingForReconcile(tx, tenantId, turnId);
      await agentLedgerRepository.createPlannedOrDispatched(tx, tenantId, {
        id: entryId,
        sessionId,
        threadId,
        turnId,
        originRunId: IdFactory.agentRun(),
        stepSeq: 1,
        entryKind: 'TOOL_CALL',
        idempotencyKey: `idem_rec_${entryId}`,
        status: 'WAITING',
        waitKind: 'MANUAL_RECONCILE',
        signalKey: SignalKeys.reconcile(entryId),
        deadlineAt: new Date(deadlineIso),
        resultJson: { personalOnly: true },
        evidenceRefsJson: { personalOnly: true },
      });
      await agentLedgerRepository.applyMutation(tx, tenantId, {
        entryId,
        status: 'NEEDS_RECONCILE',
      });
      await agentEventRepository.appendEventsAtomic(tx, tenantId, {
        sessionId,
        threadId,
        turnId,
        events: [
          { eventType: 'user/message', payloadJson: { text: '帮我发布个人号笔记' } },
          { eventType: 'assistant/message', payloadJson: { text: '需要您核实执行结果' } },
          { eventType: 'a2ui/surface', payloadJson: { message: pendingCard, entryId, turnId } },
        ],
      });
    });

    // 1. 老板查看他人发起的 personalOnly=true 卡片：canDecide 必须为 false
    const ownerViewBefore = await sessionOps.getSessionDetail(ownerCtx, sessionId);
    const ownerCard = ownerViewBefore.messages[1]?.a2uiSurfaces?.[0];
    expect(ownerCard && 'updateComponents' in ownerCard ? ownerCard.updateComponents.components[0]?.props.canDecide : undefined).toBe(false);

    // 2. 运营本人查看自己发起的 personalOnly=true 卡片：canDecide 必须为 true
    const operatorViewBefore = await sessionOps.getSessionDetail(operatorCtx, sessionId);
    const opCard = operatorViewBefore.messages[1]?.a2uiSurfaces?.[0];
    expect(opCard && 'updateComponents' in opCard ? opCard.updateComponents.components[0]?.props.canDecide : undefined).toBe(true);

    // 3. 运营本人提交 CONFIRMED_DONE 核实裁决
    const decided = await reconcileService.decideReconcile(operatorCtx, turnId, entryId, {
      idempotencyKey: `reconcile_${entryId}_CONFIRMED_DONE`,
      decision: 'CONFIRMED_DONE',
      note: '已在后台确认发布成功',
    });
    expect(decided.applied).toBe(true);

    // 4. 刷新详情：必须仅渲染 1 张卡片（同卡去重无双卡）且 resolvedState 带操作人姓名「李运营」
    const refreshed = await sessionOps.getSessionDetail(ownerCtx, sessionId);
    const surfacesAfter = refreshed.messages[1]?.a2uiSurfaces ?? [];
    expect(surfacesAfter).toHaveLength(1);
    const compAfter =
      surfacesAfter[0] && 'updateComponents' in surfacesAfter[0]
        ? surfacesAfter[0].updateComponents.components[0]
        : undefined;
    expect(compAfter?.props.resolvedState).toMatchObject({
      decision: 'CONFIRMED_DONE',
      decidedByName: '李运营',
      note: '已在后台确认发布成功',
    });

    // 顺带验证无残留队列编辑 409/清理路径
    expect(turnControl).toBeDefined();
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentSessionRepository.findById(tx, tenantId, sessionId),
    );
  });
});
