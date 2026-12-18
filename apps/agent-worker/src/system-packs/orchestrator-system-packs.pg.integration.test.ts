import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  agentThreadRepository,
  agentSessionRepository,
  createDbPool,
  hitlApprovalRepository,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  IdFactory,
  createLogger,
  type AgentThreadId,
  type HitlApprovalId,
  type SessionId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  createDbPlanBoardStore,
  createPlanBoardTools,
  isToolA2uiResultMarker,
} from '@lingshu/agent-runtime';
import { assembleWorkerSystemPacks } from './index.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const describePg = describe;

describePg('AI 总管家系统能力包与规划白板真机 PG 集成验证', () => {
  let dbHandle: DbPoolHandle;
  const tenantId = IdFactory.tenant() as TenantId;
  const storeAId = IdFactory.store() as StoreId;
  const ownerId = IdFactory.user() as UserId;
  const operatorId = IdFactory.user() as UserId;
  const sessionId = IdFactory.session() as SessionId;
  let threadId: AgentThreadId;
  const approvalId = IdFactory.hitlApproval() as HitlApprovalId;

  const ownerCtx: TenantContext = {
    tenantId,
    storeId: storeAId,
    userId: ownerId,
    role: 'tenant_owner',
    traceId: IdFactory.trace() as TraceId,
    entitlements: {
      planCode: 'PRO',
      canExecuteActiveAiTasks: true,
      allowTempHire: true,
      enabledAgents: ['orchestrator'],
    },
  };

  const operatorCtx: TenantContext = {
    ...ownerCtx,
    userId: operatorId,
    role: 'store_operator',
  };

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true });
    dbHandle = createDbPool({
      connectionString: TEST_DB_URL!,
      logger: createLogger('test-948-pg'),
    });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentSessionRepository.create(tx, tenantId, {
        id: sessionId,
        storeId: storeAId,
        agentCode: 'orchestrator',
        title: '948 真机测试会话',
        createdBy: ownerId,
        visibilityScope: 'STORE_SHARED',
      });
      const thread = await agentThreadRepository.createPrimaryIfAbsent(tx, tenantId, {
        id: IdFactory.agentThread(),
        sessionId,
        agentCode: 'orchestrator',
      });
      threadId = thread.id as AgentThreadId;

      await hitlApprovalRepository.replacePendingAndCreate(tx, tenantId, {
        id: approvalId,
        storeId: storeAId,
        sessionId,
        runId: IdFactory.agentRun(),
        agentCode: 'orchestrator',
        actionType: 'sys_kb.update_chunk',
        toolName: 'sys_kb_update_chunk',
        toolCallId: 'tc_test_1',
        level: 'L2_INLINE_CONFIRM',
        requiredPermission: 'kb.manage',
        title: '测试切片微调审批',
        summary: '更新退款政策切片',
        originalArgs: { kbId: 'kb_1', chunkId: 'chk_1', content: '新内容' },
        checkpointRef: { authScope: 'USER_PERSONAL' },
        requestedBy: ownerId,
        expiresAt: new Date(Date.now() + 3600_000),
      });
    });
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    if (!dbHandle) return;
    // 彻底清理测试租户产生的全部临时行，确保零残留
    await dbHandle.pool.query('DELETE FROM agent_thread_states WHERE tenant_id = $1', [tenantId]).catch(() => {});
    await dbHandle.pool.query('DELETE FROM hitl_approvals WHERE tenant_id = $1', [tenantId]).catch(() => {});
    await dbHandle.pool.query('DELETE FROM agent_threads WHERE tenant_id = $1', [tenantId]).catch(() => {});
    await dbHandle.pool.query('DELETE FROM agent_sessions WHERE tenant_id = $1', [tenantId]).catch(() => {});
    await dbHandle.close();
  });

  it('plan_write / plan_step_update 在真实 PG agent_thread_states 持久化并支持 CAS 更新', async () => {
    const store = createDbPlanBoardStore(dbHandle.db);
    const [planWrite, planStepUpdate] = createPlanBoardTools({ store, threadId });

    const writeRes = await planWrite!.execute(
      ownerCtx,
      {
        goal: '排查退款政策并更新切片',
        steps: [
          { stepId: 's1', title: '检索切片', ownerLabel: 'AI 总管家' },
          { stepId: 's2', title: 'L2 更新切片', ownerLabel: 'AI 总管家' },
        ],
      },
      new AbortController().signal,
    );
    expect(isToolA2uiResultMarker(writeRes)).toBe(true);
    const planId = (writeRes as { data: { planId: string } }).data.planId;

    await planStepUpdate!.execute(
      ownerCtx,
      { planId, stepId: 's1', status: 'completed', summary: '定位切片 chk_1' },
      new AbortController().signal,
    );

    const persisted = await store.getPlanBoard(ownerCtx, threadId);
    expect(persisted?.planId).toBe(planId);
    expect(persisted?.steps[0]?.status).toBe('completed');
    expect(persisted?.steps[1]?.status).toBe('pending');
  });

  it('hitlApprovalRepository.findByIds 与 sys_approval_list 角色分流、canDecide 精确生效', async () => {
    const rows = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      hitlApprovalRepository.findByIds(tx, tenantId, [approvalId]),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(approvalId);

    const { registry } = assembleWorkerSystemPacks({ db: dbHandle.db });
    const approvalPack = registry.getPack('sys_approval')!;
    const listTool = approvalPack.tools.find((t) => t.name === 'sys_approval_list')!;

    // 老板本人发起的 USER_PERSONAL 审批单：可查可见且 canDecide=true
    const ownerRes = await listTool.execute(ownerCtx, { status: 'PENDING', limit: 10 }, new AbortController().signal);
    expect(isToolA2uiResultMarker(ownerRes)).toBe(true);
    if (isToolA2uiResultMarker(ownerRes)) {
      expect(ownerRes.__a2uiSurfaces).toHaveLength(1);
      const data = ownerRes.data as { items: Array<{ approvalId: string; canDecide: boolean }> };
      expect(data.items[0]).toMatchObject({ approvalId, canDecide: true });
    }

    // 门店专员不可见他人发起的审批单，且本人发起的待审在 pendingCount（可裁决数）中为 0、myPendingRequestCount 为 1（CR-04）
    const opApprovalId = IdFactory.hitlApproval() as HitlApprovalId;
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      hitlApprovalRepository.replacePendingAndCreate(tx, tenantId, {
        id: opApprovalId,
        storeId: storeAId,
        sessionId,
        runId: IdFactory.agentRun(),
        agentCode: 'orchestrator',
        actionType: 'sys_kb.update_chunk',
        toolName: 'sys_kb_update_chunk',
        toolCallId: 'tc_op_self_1',
        level: 'L2_INLINE_CONFIRM',
        requiredPermission: 'kb.manage',
        title: '专员发起的测试审批',
        summary: '验证专员 pendingCount=0 口径',
        originalArgs: { kbId: 'kb_1', chunkId: 'chk_1', content: 'x' },
        checkpointRef: { authScope: 'USER_PERSONAL' },
        requestedBy: operatorId,
        expiresAt: new Date(Date.now() + 3600_000),
      }),
    );
    const opRes = await listTool.execute(operatorCtx, { status: 'PENDING', limit: 10 }, new AbortController().signal);
    if (isToolA2uiResultMarker(opRes)) {
      const data = opRes.data as {
        pendingCount: number;
        actionablePendingCount: number;
        myPendingRequestCount: number;
        items: Array<{ approvalId: string; canDecide: boolean }>;
      };
      expect(data.pendingCount).toBe(0);
      expect(data.actionablePendingCount).toBe(0);
      expect(data.myPendingRequestCount).toBe(1);
      expect(data.items).toHaveLength(1);
      expect(data.items[0]).toMatchObject({ approvalId: opApprovalId, canDecide: false });
    }
  });

  it('sys_nav_open 与 sys_overview_snapshot 严格按角色权限裁剪', async () => {
    const { registry } = assembleWorkerSystemPacks({ db: dbHandle.db });
    const navTool = registry.getPack('sys_nav')!.tools[0]!;
    const overviewTool = registry.getPack('sys_overview')!.tools[0]!;

    // 专员访问财务账单页：无权，不产出卡片
    const deniedNav = await navTool.execute(
      operatorCtx,
      { pageKey: 'settings_billing', reason: '查看积分余额' },
      new AbortController().signal,
    );
    expect(isToolA2uiResultMarker(deniedNav)).toBe(false);
    expect((deniedNav as { allowed: boolean }).allowed).toBe(false);

    // 老板访问知识库详情页：有权，产出 deep_link_nav 卡片
    const allowedNav = await navTool.execute(
      ownerCtx,
      { pageKey: 'knowledge_detail', query: { kbId: 'kb_1', subView: 'QA' }, reason: '查看 FAQ' },
      new AbortController().signal,
    );
    expect(isToolA2uiResultMarker(allowedNav)).toBe(true);

    // 专员查询 billing 维度：严禁泄露积分信息
    const opOverview = (await overviewTool.execute(
      operatorCtx,
      { dimensions: ['billing', 'org'] },
      new AbortController().signal,
    )) as { billing: { omitted: boolean }; org: { memberSummary?: string } };
    expect(opOverview.billing.omitted).toBe(true);
    expect(opOverview.org.memberSummary).toBeTruthy();
  });
});
