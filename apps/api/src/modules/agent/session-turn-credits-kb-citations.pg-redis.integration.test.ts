import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  agentEventRepository,
  agentRunRepository,
  agentSessionRepository,
  agentThreadRepository,
  createDbPool,
  hitlApprovalRepository,
  kbDocumentRepository,
  kbRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  A2UI_PROTOCOL_VERSION,
  createLogger,
  IdFactory,
  SurfaceIdSchema,
  validateA2UIMessage,
  type A2UIV1Message,
  type AgentRunId,
  type AgentThreadId,
  type AgentTurnId,
  type KbDocumentId,
  type KbId,
  type KbParentChunkId,
  type SessionId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { assertTestPing, requireTestEnv, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { createAgentSessionSnapshotService } from './agent-session-snapshot.service.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

describe('会话单轮 turnId、费用账本聚合与 kb_citations 读者权限重校验（真机 PG+Redis）', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const logger = createLogger('test:session-b2-pg', 'silent');
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const tenantId = `tn_b2pg_${suffix}` as TenantId;
  const otherTenantId = `tn_b2other_${suffix}` as TenantId;
  const ownerId = `usr_b2own_${suffix}` as UserId;
  const operatorId = `usr_b2op_${suffix}` as UserId;
  const store1Id = `st_b2one_${suffix}` as StoreId;
  const store2Id = `st_b2two_${suffix}` as StoreId;

  const ownerCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId: ownerId,
    role: 'tenant_owner',
    storeId: store1Id,
    entitlements: { planCode: 'PRO', cloudConcurrencyLimit: 5 },
  };
  const operatorStore1Ctx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId: operatorId,
    role: 'store_operator',
    storeId: store1Id,
    entitlements: { planCode: 'PRO', cloudConcurrencyLimit: 5 },
  };

  const noopFileQueryPort: FileQueryPort = {
    async getConfirmedFile() {
      throw new Error('此场景不应读取文件');
    },
    async getSignedReadUrl() { throw new Error('意外读取文件地址'); },
    async getObjectBuffer() { throw new Error('意外读取文件内容'); },
    async getSignedReadUrlPlatform() { throw new Error('意外读取平台文件'); },
    async markFileDeleted() { throw new Error('意外删除文件'); },
    async getConfirmedFilesBatch() {
      return [];
    },
  };

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: TEST_DB_URL!, applicationName: 'session-b2-pg-test' });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');

    const client = await dbHandle.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      await client.query(
        `INSERT INTO tenants (id, name, status) VALUES ($1, $2, 'ACTIVE'), ($3, $4, 'ACTIVE')`,
        [tenantId, `929B2测试租户_${suffix}`, otherTenantId, `929B2他租户_${suffix}`],
      );
      await client.query(
        `INSERT INTO stores (id, tenant_id, name, status) VALUES ($1, $2, '一店', 'ACTIVE'), ($3, $2, '二店', 'ACTIVE')`,
        [store1Id, tenantId, store2Id],
      );
      await client.query(
        `INSERT INTO users (id, tenant_id, mobile, display_name, password_hash, role, status) VALUES ($1, $2, $3, '王老板', 'hash_test', 'tenant_owner', 'ACTIVE'), ($4, $2, $5, '一店运营', 'hash_test', 'store_operator', 'ACTIVE')`,
        [ownerId, tenantId, `1380101${suffix.slice(0, 4)}`, operatorId, `1380102${suffix.slice(0, 4)}`],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    try {
      if (dbHandle) {
        await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
          for (const tid of [tenantId, otherTenantId]) {
            await tx.execute(`DELETE FROM model_invocation_logs WHERE tenant_id = '${tid}'`);
            await tx.execute(`DELETE FROM credit_holds WHERE tenant_id = '${tid}'`);
            await tx.execute(`DELETE FROM agent_events WHERE tenant_id = '${tid}'`);
            await tx.execute(`DELETE FROM hitl_approvals WHERE tenant_id = '${tid}'`);
            await tx.execute(`DELETE FROM agent_runs WHERE tenant_id = '${tid}'`);
            await tx.execute(`DELETE FROM agent_turns WHERE tenant_id = '${tid}'`);
            await tx.execute(`DELETE FROM agent_threads WHERE tenant_id = '${tid}'`);
            await tx.execute(`DELETE FROM agent_sessions WHERE tenant_id = '${tid}'`);
            await tx.execute(`DELETE FROM kb_parent_chunks WHERE tenant_id = '${tid}'`);
            await tx.execute(`DELETE FROM kb_documents WHERE tenant_id = '${tid}'`);
            await tx.execute(`DELETE FROM knowledge_bases WHERE tenant_id = '${tid}'`);
            await tx.execute(`DELETE FROM users WHERE tenant_id = '${tid}'`);
            await tx.execute(`DELETE FROM stores WHERE tenant_id = '${tid}'`);
            await tx.execute(`DELETE FROM tenants WHERE id = '${tid}'`);
          }
        });
        // 断言临时测试数据在关键主表与子表均归零
        await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
          for (const sqlText of [
            `SELECT count(*)::int AS cnt FROM tenants WHERE id IN ('${tenantId}', '${otherTenantId}')`,
            `SELECT count(*)::int AS cnt FROM agent_runs WHERE tenant_id IN ('${tenantId}', '${otherTenantId}')`,
            `SELECT count(*)::int AS cnt FROM agent_events WHERE tenant_id IN ('${tenantId}', '${otherTenantId}')`,
            `SELECT count(*)::int AS cnt FROM kb_documents WHERE tenant_id IN ('${tenantId}', '${otherTenantId}')`,
          ]) {
            const check = await tx.execute(sqlText);
            const rows = (check as unknown as { rows?: Array<{ cnt: number }> }).rows ?? [];
            expect(Number(rows[0]?.cnt ?? 0)).toBe(0);
          }
        });
      }
      if (redisHandle) {
        for (const tid of [tenantId, otherTenantId]) {
          const keys = await redisHandle.client.keys(`ls:${tid}:*`);
          if (keys.length > 0) await redisHandle.client.del(...keys);
        }
      }
    } finally {
      await redisHandle?.close();
      await dbHandle?.close();
    }
  });

  it('AC-06/AC-07：快照、历史分页与实时 SSE 3 条 a2ui.surface 分支透传 turnId，且费用与 agent_runs 账本一致并按租户隔离', async () => {
    const sessionId = IdFactory.session();
    const threadId = IdFactory.agentThread();
    const turn1Id = IdFactory.agentTurn();
    const turn2Id = IdFactory.agentTurn();
    const approvalId = IdFactory.hitlApproval();
    const now = new Date();

    const { sessionRow, actualThreadId } = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const sess = await agentSessionRepository.create(tx, tenantId, {
        id: sessionId,
        storeId: store1Id,
        createdBy: ownerId,
        agentCode: 'orchestrator',
        title: 'B2 真机测试会话',
        visibilityScope: 'TENANT_SHARED',
      });
      const threadRow = await agentThreadRepository.createPrimaryIfAbsent(tx, tenantId, { agentCode: 'orchestrator',
        id: threadId,
        sessionId,
      });
      return { sessionRow: sess, actualThreadId: threadRow.id as AgentThreadId };
    });

    await withPlatformAdminTransaction(dbHandle.db, async (ptx) => {
      await ptx.execute(
        `INSERT INTO agent_turns (id, tenant_id, session_id, thread_id, store_id, triggered_by, actor_role, trace_id, client_request_id, status, queue_order)
         VALUES ('${turn1Id}', '${tenantId}', '${sessionId}', '${actualThreadId}', '${store1Id}', '${ownerId}', 'tenant_owner', 'trc_${turn1Id}', 'req_${turn1Id}', 'COMPLETED', 1),
                ('${turn2Id}', '${tenantId}', '${sessionId}', '${actualThreadId}', '${store1Id}', '${ownerId}', 'tenant_owner', 'trc_${turn2Id}', 'req_${turn2Id}', 'COMPLETED', 2)`,
      );
    });

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      // turn1 有两条 run：9 + 6 = 15 积分，均 COMPLETED
      const run1a = IdFactory.agentRun();
      const run1b = IdFactory.agentRun();
      const run2 = IdFactory.agentRun();
      await agentRunRepository.create(tx, tenantId, {
        id: run1a,
        sessionId,
        threadId: actualThreadId,
        turnId: turn1Id,
        storeId: store1Id,
        triggeredBy: ownerId,
        traceId: IdFactory.trace(),
        idempotencyKey: `run_${run1a}`,
        agentCode: 'orchestrator',
        thinkingMode: 'AUTO',
        outputComplianceMode: 'POST_AUDIT_ANNOTATE',
        maxSteps: 10,
        maxRunCredits: 1000,
      });
      await agentRunRepository.addConsumedCredits(tx, tenantId, run1a, 9);
      await agentRunRepository.completeRun(tx, tenantId, run1a, {
        status: 'COMPLETED',
        turnEndReason: 'COMPLETED',
        stepCount: 1,
        totalDurationMs: 1000,
        toolCallCount: 0,
        toolSuccessCount: 0,
        toolErrorCount: 0,
        toolTotalMs: 0,
        inputTokens: 100,
        outputTokens: 50,
        cacheHitTokens: 0,
        cacheHitRateBps: 0,
        consumedCredits: 9,
        wastedCredits: 0,
        wastedCreditRatioBps: 0,
      });
      await agentRunRepository.create(tx, tenantId, {
        id: run1b,
        sessionId,
        threadId: actualThreadId,
        turnId: turn1Id,
        storeId: store1Id,
        triggeredBy: ownerId,
        traceId: IdFactory.trace(),
        idempotencyKey: `run_${run1b}`,
        agentCode: 'orchestrator',
        thinkingMode: 'AUTO',
        outputComplianceMode: 'POST_AUDIT_ANNOTATE',
        maxSteps: 10,
        maxRunCredits: 1000,
      });
      await agentRunRepository.addConsumedCredits(tx, tenantId, run1b, 6);
      await agentRunRepository.completeRun(tx, tenantId, run1b, {
        status: 'COMPLETED',
        turnEndReason: 'COMPLETED',
        stepCount: 1,
        totalDurationMs: 800,
        toolCallCount: 0,
        toolSuccessCount: 0,
        toolErrorCount: 0,
        toolTotalMs: 0,
        inputTokens: 50,
        outputTokens: 40,
        cacheHitTokens: 0,
        cacheHitRateBps: 0,
        consumedCredits: 6,
        wastedCredits: 0,
        wastedCreditRatioBps: 0,
      });
      // turn2 仍有 RUNNING run（模拟费用结算中…）
      await agentRunRepository.create(tx, tenantId, {
        id: run2,
        sessionId,
        threadId: actualThreadId,
        turnId: turn2Id,
        storeId: store1Id,
        triggeredBy: ownerId,
        traceId: IdFactory.trace(),
        idempotencyKey: `run_${run2}`,
        agentCode: 'orchestrator',
        thinkingMode: 'AUTO',
        outputComplianceMode: 'POST_AUDIT_ANNOTATE',
        maxSteps: 10,
        maxRunCredits: 1000,
      });
      await agentRunRepository.addConsumedCredits(tx, tenantId, run2, 4);

      await hitlApprovalRepository.replacePendingAndCreate(tx, tenantId, {
        id: approvalId,
        sessionId,
        runId: run1a,
        turnId: turn1Id,
        storeId: store1Id,
        agentCode: 'orchestrator',
        actionType: 'team.create_invite',
        toolName: 'sys_team_create_invite',
        toolCallId: 'tc_hitl_1',
        level: 'L2_INLINE_CONFIRM',
        requiredPermission: 'team.manage',
        title: '创建成员邀请',
        summary: '邀请一名运营',
        originalArgs: { role: 'store_operator' },
        requestedBy: ownerId,
        expiresAt: new Date(now.getTime() + 600_000),
      });

      const hitlCard: A2UIV1Message = {
        version: A2UI_PROTOCOL_VERSION,
        updateComponents: {
          surfaceId: SurfaceIdSchema.parse(`sfc_hitl_${approvalId}`),
          rootComponentId: 'root',
          components: [
            {
              id: 'root',
              component: 'system_op_confirm',
              props: {
                mode: 'APPROVAL',
                approvalId,
                title: '创建成员邀请',
                summary: '邀请一名运营',
                canDecide: true,
              },
            },
          ],
        },
      };
      const authCard: A2UIV1Message = {
        version: A2UI_PROTOCOL_VERSION,
        updateComponents: {
          surfaceId: SurfaceIdSchema.parse('sfc_auth_test_1'),
          rootComponentId: 'root',
          components: [
            {
              id: 'root',
              component: 'oauth_connect_card',
              props: {
                authRequestId: 'car_test_1',
                connectorName: '企微',
                providerKey: 'wecom',
                status: 'PENDING',
              },
            },
          ],
        },
      };
      const plainCard: A2UIV1Message = {
        version: A2UI_PROTOCOL_VERSION,
        updateComponents: {
          surfaceId: SurfaceIdSchema.parse('sfc_web_test_1'),
          rootComponentId: 'root',
          components: [{ id: 'root', component: 'web_sources', props: { sources: [] } }],
        },
      };

      await agentEventRepository.appendEventsAtomic(tx, tenantId, {
        sessionId,
        threadId: actualThreadId,
        turnId: turn1Id,
        events: [
          { eventType: 'user/message', payloadJson: { text: '查一下库存与费用' } },
          { eventType: 'assistant/message', payloadJson: { text: '已核对完成。' } },
          { eventType: 'a2ui/surface', payloadJson: { message: plainCard } },
          { eventType: 'plugin:lingshu/hitl-suspended', payloadJson: { approvalId, a2uiCard: hitlCard } },
          { eventType: 'plugin:lingshu/auth-suspended', payloadJson: { a2uiCard: authCard } },
          { eventType: 'turn/state_changed', payloadJson: { turnId: turn1Id, threadId: actualThreadId, status: 'COMPLETED' } },
        ],
      });
      await agentEventRepository.appendEventsAtomic(tx, tenantId, {
        sessionId,
        threadId: actualThreadId,
        turnId: turn2Id,
        events: [
          { eventType: 'user/message', payloadJson: { text: '第二轮结算中' } },
          { eventType: 'assistant/message', payloadJson: { text: '正在结算。' } },
          { eventType: 'turn/state_changed', payloadJson: { turnId: turn2Id, threadId: actualThreadId, status: 'COMPLETED' } },
        ],
      });
    });

    // 跨租户隔离校验：在 otherTenantId 查 turn1Id 必须返回空 Map
    const crossTenantCredits = await withTenantTransaction(dbHandle.db, otherTenantId, (tx) =>
      agentRunRepository.sumConsumedCreditsByTurnIds(tx, otherTenantId, [turn1Id]),
    );
    expect(crossTenantCredits.size).toBe(0);

    const snapshotService = createAgentSessionSnapshotService({
      db: dbHandle.db,
      fileQueryPort: noopFileQueryPort,
    });

    // 1. 快照校验
    const { snapshot } = await snapshotService.buildSessionSnapshot(ownerCtx, sessionRow);
    const turn1Assistant = snapshot.messages.find((m) => m.role === 'assistant' && m.turnId === turn1Id);
    expect(turn1Assistant?.turnId).toBe(turn1Id);
    expect(turn1Assistant?.turnConsumedCredits).toBe(15);
    expect(turn1Assistant?.turnCreditSettling).toBeUndefined();

    const turn2Assistant = snapshot.messages.find((m) => m.role === 'assistant' && m.turnId === turn2Id);
    expect(turn2Assistant?.turnConsumedCredits).toBe(4);
    expect(turn2Assistant?.turnCreditSettling).toBe(true);

    // 2. 历史分页校验
    const page = await snapshotService.listSessionHistoryPage(ownerCtx, sessionRow, {
      beforeSeq: snapshot.snapshotSeq + 1,
      limit: 20,
    });
    expect(page.messages.some((m) => m.turnId === turn1Id && m.turnConsumedCredits === 15)).toBe(true);

    // 3. 实时 SSE 3 条 a2ui.surface 分支 + turn.state 权威费用 + hitl-suspended 实时读者重算 canDecide
    const liveForOperator = await snapshotService.loadCommittedFramesAfterSeq(operatorStore1Ctx, sessionRow, 0, 50);
    const a2uiFrames = liveForOperator.frames.filter((f) => f.event === 'a2ui.surface');
    expect(a2uiFrames).toHaveLength(3);
    for (const f of a2uiFrames) {
      const env = f.data as { readonly message: A2UIV1Message; readonly turnId: string | null };
      expect(env.turnId).toBe(turn1Id);
      expect(env.message).toBeDefined();
    }
    // 运营无 team.manage，hitl-suspended 实时帧必须重算 canDecide === false
    const hitlFrameData = (a2uiFrames[1]!.data as { readonly message: Extract<A2UIV1Message, { updateComponents: unknown }> }).message;
    expect(hitlFrameData.updateComponents.components[0]?.props['canDecide']).toBe(false);

    const turnStateFrames = liveForOperator.frames.filter((f) => f.event === 'turn.state');
    const t1State = turnStateFrames.find((f) => (f.data as { turnId?: string }).turnId === turn1Id)?.data as {
      consumedCredits?: number;
      creditSettling?: boolean;
    };
    const t2State = turnStateFrames.find((f) => (f.data as { turnId?: string }).turnId === turn2Id)?.data as {
      consumedCredits?: number;
      creditSettling?: boolean;
    };
    expect(t1State?.consumedCredits).toBe(15);
    expect(t1State?.creditSettling).toBe(false);
    expect(t2State?.consumedCredits).toBe(4);
    expect(t2State?.creditSettling).toBe(true);

    // 已结束的多段执行仍可能有未释放的冻结，关联日志不能放大已扣金额。
    await withPlatformAdminTransaction(dbHandle.db, async tx => {
      await tx.execute(`INSERT INTO credit_holds
        (id,tenant_id,idempotency_key,request_fingerprint,meter_key,estimated_points,expires_at)
        VALUES ('hld_${suffix}','${tenantId}','hold_${suffix}','test','test',9,NOW()+INTERVAL '1 hour')`);
      await tx.execute(`INSERT INTO model_invocation_logs
        (id,trace_id,idempotency_key,tenant_id,user_id,call_mode,capability_family,resource_pool,
         model_key,protocol,status,billing_mode,hold_id)
        SELECT 'minv_${suffix}',trace_id,'turn:${turn1Id}:llm:step:2',tenant_id,'${ownerId}','PROFILE','chat.stream',
          'STANDARD','test','TEST','ABORTED','CREDIT_HOLD_COMMIT','hld_${suffix}'
        FROM agent_runs WHERE tenant_id='${tenantId}' AND turn_id='${turn1Id}' LIMIT 1`);
    });
    const readCredits = async () => (await withTenantTransaction(dbHandle.db, tenantId, tx =>
      agentRunRepository.summarizeCreditsByTurnIds(tx, tenantId, [turn1Id]))).get(turn1Id);
    expect(await readCredits()).toEqual({ consumedCredits: 15, hasUnsettledRun: true });
    await withPlatformAdminTransaction(dbHandle.db, tx => tx.execute(
      `UPDATE credit_holds SET status='RELEASED' WHERE tenant_id='${tenantId}' AND id='hld_${suffix}'`));
    expect(await readCredits()).toEqual({ consumedCredits: 15, hasUnsettledRun: false });
    await withPlatformAdminTransaction(dbHandle.db, tx => tx.execute(
      `UPDATE credit_holds SET status='COMMITTED',actual_points=3 WHERE tenant_id='${tenantId}' AND id='hld_${suffix}'`));
    expect(await readCredits()).toEqual({ consumedCredits: 18, hasUnsettledRun: false });
  });

  it('AC-10：kb_citations 读路径按读者门店权限与文档软删重校验原文，同轮多次检索合并去重，且区分 HIT_UNUSED', async () => {
    const kbStore2Id = `kb_st2_${suffix}` as KbId;
    const kbGlobalId = `kb_glb_${suffix}` as KbId;
    const docStore2Id = `kdoc_st2_${suffix}` as KbDocumentId;
    const docDeletedId = `kdoc_del_${suffix}` as KbDocumentId;
    const chunkStore2Id = `kpc_st2_${suffix}` as KbParentChunkId;
    const chunkDeletedId = `kpc_del_${suffix}` as KbParentChunkId;

    const sessionId = IdFactory.session();
    const threadId = IdFactory.agentThread();
    const turnCitedId = IdFactory.agentTurn();
    const turnUnusedId = IdFactory.agentTurn();

    const { sessionRow, kbThreadId } = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      // 使用仓储插入二店专属知识库（store_id = store2Id）和企业全局知识库（文档已软删）
      await kbRepository.create(tx, tenantId, {
        id: kbStore2Id,
        storeId: store2Id,
        name: '二店机密手册',
        scope: 'STORE_SCOPED',
        bizScope: 'general',
        status: 'ACTIVE', embeddingModelKey: 'emb.aliyun.text-embedding-v3', embeddingDimensions: 1024,
        createdBy: ownerId,
      });
      await kbRepository.create(tx, tenantId, {
        id: kbGlobalId,
        storeId: null,
        name: '全局手册',
        scope: 'TENANT_GLOBAL',
        bizScope: 'general',
        status: 'ACTIVE', embeddingModelKey: 'emb.aliyun.text-embedding-v3', embeddingDimensions: 1024,
        createdBy: ownerId,
      });
      await kbDocumentRepository.createDocument(tx, tenantId, {
        id: docStore2Id,
        kbId: kbStore2Id,
        title: '二店报价底线',
        sourceType: 'QA_SET',
        sourceChannel: 'manual_upload',
        createdBy: ownerId,
      });
      await kbDocumentRepository.updateDocument(tx, tenantId, docStore2Id, { status: 'READY', activeVersion: 1 });
      await kbDocumentRepository.createDocument(tx, tenantId, {
        id: docDeletedId,
        kbId: kbGlobalId,
        title: '旧版售后条款',
        sourceType: 'QA_SET',
        sourceChannel: 'manual_upload',
        createdBy: ownerId,
      });
      await kbDocumentRepository.updateDocument(tx, tenantId, docDeletedId, { status: 'READY', activeVersion: 1 });
      await kbDocumentRepository.insertParentChunks(tx, tenantId, [
        {
          id: chunkStore2Id,
          kbId: kbStore2Id,
          documentId: docStore2Id,
          docVersion: 1,
          chunkIndex: 0,
          chunkType: 'TEXT',
          sectionPath: [],
          content: '二店底价不低于八折',
        },
        {
          id: chunkDeletedId,
          kbId: kbGlobalId,
          documentId: docDeletedId,
          docVersion: 1,
          chunkIndex: 0,
          chunkType: 'TEXT',
          sectionPath: [],
          content: '旧版退货条款原文',
        },
      ]);
      await kbDocumentRepository.softDeleteDocument(tx, tenantId, docDeletedId);

      const sess = await agentSessionRepository.create(tx, tenantId, {
        id: sessionId,
        storeId: store1Id,
        createdBy: ownerId,
        agentCode: 'orchestrator',
        title: 'KB 引用权限测试',
        visibilityScope: 'TENANT_SHARED',
      });
      const kbThread = await agentThreadRepository.createPrimaryIfAbsent(tx, tenantId, { agentCode: 'orchestrator', id: threadId, sessionId });
      return { sessionRow: sess, kbThreadId: kbThread.id as AgentThreadId };
    });

    await withPlatformAdminTransaction(dbHandle.db, async (ptx) => {
      await ptx.execute(
        `INSERT INTO agent_turns (id, tenant_id, session_id, thread_id, store_id, triggered_by, actor_role, trace_id, client_request_id, status, queue_order)
         VALUES ('${turnCitedId}', '${tenantId}', '${sessionId}', '${kbThreadId}', '${store1Id}', '${ownerId}', 'tenant_owner', 'trc_${turnCitedId}', 'req_${turnCitedId}', 'COMPLETED', 1),
                ('${turnUnusedId}', '${tenantId}', '${sessionId}', '${kbThreadId}', '${store1Id}', '${ownerId}', 'tenant_owner', 'trc_${turnUnusedId}', 'req_${turnUnusedId}', 'COMPLETED', 2)`,
      );
    });

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {

      const kbc1: A2UIV1Message = {
        version: A2UI_PROTOCOL_VERSION,
        updateComponents: {
          surfaceId: SurfaceIdSchema.parse('sfc_kbc_exec_1'),
          rootComponentId: 'kb_citations_root',
          components: [
            {
              id: 'kb_citations_root',
              component: 'kb_citations',
              props: {
                status: 'CITED',
                querySummary: '报价底线',
                items: [
                  { citationKey: 'cite_exec1_0', documentTitle: '二店报价底线', snippet: '二店底价不低于八折' },
                  { citationKey: 'cite_exec1_1', documentTitle: '旧版售后条款', snippet: '旧版退货条款原文' },
                ],
              },
            },
          ],
        },
      };
      // 同轮第二次 kb_search 零命中，不得覆盖前次有效命中
      const kbc2ZeroHit: A2UIV1Message = {
        version: A2UI_PROTOCOL_VERSION,
        updateComponents: {
          surfaceId: SurfaceIdSchema.parse('sfc_kbc_exec_2'),
          rootComponentId: 'kb_citations_root',
          components: [
            {
              id: 'kb_citations_root',
              component: 'kb_citations',
              props: { status: 'ZERO_HIT', querySummary: '无匹配词', statusMessage: '未找到可引用的企业资料', items: [] },
            },
          ],
        },
      };
      const kbcUnused: A2UIV1Message = {
        version: A2UI_PROTOCOL_VERSION,
        updateComponents: {
          surfaceId: SurfaceIdSchema.parse('sfc_kbc_exec_3'),
          rootComponentId: 'kb_citations_root',
          components: [
            {
              id: 'kb_citations_root',
              component: 'kb_citations',
              props: {
                status: 'CITED',
                querySummary: '天气',
                items: [{ citationKey: 'cite_exec3_0', documentTitle: '二店报价底线', snippet: '二店底价不低于八折' }],
              },
            },
          ],
        },
      };

      await agentEventRepository.appendEventsAtomic(tx, tenantId, {
        sessionId,
        threadId: kbThreadId,
        turnId: turnCitedId,
        events: [
          { eventType: 'user/message', payloadJson: { text: '查二店报价底线和旧版售后' } },
          {
            eventType: 'tool/result',
            payloadJson: {
              toolCallId: 'tc_kb_1',
              toolName: 'kb_search',
              output: JSON.stringify({
                ok: true,
                hitCount: 2,
                hits: [
                  { citationKey: 'cite_exec1_0', documentId: docStore2Id, chunkId: chunkStore2Id, documentTitle: '二店报价底线' },
                  { citationKey: 'cite_exec1_1', documentId: docDeletedId, chunkId: chunkDeletedId, documentTitle: '旧版售后条款' },
                ],
              }),
            },
          },
          { eventType: 'a2ui/surface', payloadJson: { message: kbc1 } },
          { eventType: 'a2ui/surface', payloadJson: { message: kbc2ZeroHit } },
          { eventType: 'assistant/message', payloadJson: { text: '参考《二店报价底线》，二店底价不低于八折。' } },
        ],
      });
      await agentEventRepository.appendEventsAtomic(tx, tenantId, {
        sessionId,
        threadId: kbThreadId,
        turnId: turnUnusedId,
        events: [
          { eventType: 'user/message', payloadJson: { text: '今天天气如何' } },
          {
            eventType: 'tool/result',
            payloadJson: {
              toolCallId: 'tc_kb_3',
              toolName: 'kb_search',
              output: JSON.stringify({
                ok: true,
                hitCount: 1,
                hits: [{ citationKey: 'cite_exec3_0', documentId: docStore2Id, chunkId: chunkStore2Id, documentTitle: '二店报价底线' }],
              }),
            },
          },
          { eventType: 'a2ui/surface', payloadJson: { message: kbcUnused } },
          { eventType: 'assistant/message', payloadJson: { text: '抱歉，我无法查询实时天气预报。' } },
        ],
      });
    });

    const snapshotService = createAgentSessionSnapshotService({
      db: dbHandle.db,
      fileQueryPort: noopFileQueryPort,
    });

    // 1. 一店运营读取共享会话：二店专属资料被拦截（无 snippet），软删文档被拦截（无 snippet）
    const opSnap = await snapshotService.buildSessionSnapshot(operatorStore1Ctx, sessionRow);
    expect(opSnap.snapshot.messages.some(m => m.role === 'tool')).toBe(false);
    expect(JSON.stringify(opSnap.snapshot)).not.toContain(chunkStore2Id);
    const opCitedMsg = opSnap.snapshot.messages.find((m) => m.role === 'assistant' && m.turnId === turnCitedId);
    expect(opCitedMsg?.a2uiSurfaces).toHaveLength(1);
    const opSurface = opCitedMsg!.a2uiSurfaces![0]!;
    expect(validateA2UIMessage(opSurface, { allowServerBusinessCatalog: true }).ok).toBe(true);
    const opSerialized = JSON.stringify(opSurface);
    expect(opSerialized).not.toContain(docStore2Id);
    expect(opSerialized).not.toContain(chunkStore2Id);
    expect(opSerialized).not.toContain('二店底价不低于八折');
    expect(opSerialized).not.toContain('旧版退货条款原文');
    const opProps = (opSurface as Extract<A2UIV1Message, { updateComponents: unknown }>).updateComponents.components[0]!.props as {
      status: string;
      items: Array<{ snippet?: string; excerptUnavailableReason?: string }>;
    };
    expect(opProps.status).toBe('CITED');
    expect(opProps.items).toHaveLength(2);
    expect(opProps.items[0]?.snippet).toBeUndefined();
    expect(opProps.items[0]?.excerptUnavailableReason).toContain('无权');
    expect(opProps.items[1]?.snippet).toBeUndefined();
    expect(opProps.items[1]?.excerptUnavailableReason).toContain('已删除');

    // 2. 老板读取同一会话：二店专属资料可见 snippet，但已软删文档仍不可见 snippet
    const ownSnap = await snapshotService.buildSessionSnapshot(ownerCtx, sessionRow);
    const ownCitedMsg = ownSnap.snapshot.messages.find((m) => m.role === 'assistant' && m.turnId === turnCitedId);
    const ownProps = (ownCitedMsg!.a2uiSurfaces![0] as Extract<A2UIV1Message, { updateComponents: unknown }>).updateComponents.components[0]!.props as {
      status: string;
      items: Array<{ snippet?: string; excerptUnavailableReason?: string }>;
    };
    expect(ownProps.items[0]?.snippet).toBe('二店底价不低于八折');
    expect(ownProps.items[0]?.excerptUnavailableReason).toBeUndefined();
    expect(ownProps.items[1]?.snippet).toBeUndefined();
    expect(ownProps.items[1]?.excerptUnavailableReason).toContain('已删除');

    // 3. HIT_UNUSED：助手正文未引用命中资料时，状态自动降级为 HIT_UNUSED
    const ownUnusedMsg = ownSnap.snapshot.messages.find((m) => m.role === 'assistant' && m.turnId === turnUnusedId);
    const unusedProps = (ownUnusedMsg!.a2uiSurfaces![0] as Extract<A2UIV1Message, { updateComponents: unknown }>).updateComponents.components[0]!.props as {
      status: string;
    };
    expect(unusedProps.status).toBe('HIT_UNUSED');

    // 4. 实时 SSE 路径（含跨分页截断 tool/result 场景）：同样按读者门店权限与软删状态剥离 snippet
    const liveOpFrames = await snapshotService.loadCommittedFramesAfterSeq(operatorStore1Ctx, sessionRow, 2, 10);
    expect(JSON.stringify(liveOpFrames.frames)).not.toContain(chunkStore2Id);
    const liveKbcFrame = liveOpFrames.frames.find((f) => {
      if (f.event !== 'a2ui.surface') return false;
      const msg = (f.data as { message?: A2UIV1Message }).message;
      return msg && 'updateComponents' in msg && msg.updateComponents.surfaceId === 'sfc_kbc_exec_1';
    });
    expect(liveKbcFrame).toBeDefined();
    const liveSerialized = JSON.stringify(liveKbcFrame!.data);
    expect(liveSerialized).not.toContain('二店底价不低于八折');
    expect(liveSerialized).not.toContain('旧版退货条款原文');

    // 文档换版后旧切片仍在库中，按标题或仅按切片存活判断都会错误地保留旧摘要。
    await withTenantTransaction(dbHandle.db, tenantId, tx =>
      kbDocumentRepository.updateDocument(tx, tenantId, docStore2Id, { activeVersion: 2 }));
    const next = await snapshotService.buildSessionSnapshot(ownerCtx, sessionRow);
    const history = await snapshotService.listSessionHistoryPage(ownerCtx, sessionRow, {
      beforeSeq: next.snapshot.snapshotSeq + 1, limit: 20,
    });
    for (const messages of [next.snapshot.messages, history.messages]) {
      expect(messages.some(m => m.role === 'tool')).toBe(false);
      const cards = JSON.stringify(messages.flatMap(m => m.a2uiSurfaces ?? []));
      expect(cards).not.toContain('二店底价不低于八折');
      expect(cards).toContain('不可用');
    }
  });
});
