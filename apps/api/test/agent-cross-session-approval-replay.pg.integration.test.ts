import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  agentEventRepository,
  agentSessionRepository,
  agentThreadRepository,
  createDbPool,
  hitlApprovalRepository,
  withTenantTransaction,
  type AgentSessionRow,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  IdFactory,
  createLogger,
  type HitlApprovalId,
  type SessionId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import { createAgentSessionSnapshotService } from '../src/modules/agent/agent-session-snapshot.service.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const describePg = describe;

describePg('跨会话审批卡刷新回放水合真机 PG 验证（V-03）', () => {
  let dbHandle: DbPoolHandle;
  const tenantId = IdFactory.tenant() as TenantId;
  const storeId = IdFactory.store() as StoreId;
  const ownerId = IdFactory.user() as UserId;
  const sourceSessionId = IdFactory.session() as SessionId;
  const orchestratorSessionId = IdFactory.session() as SessionId;
  const approvalId = IdFactory.hitlApproval() as HitlApprovalId;
  let orchestratorSessionRow: AgentSessionRow;

  const ownerCtx: TenantContext = {
    tenantId,
    storeId,
    userId: ownerId,
    role: 'tenant_owner',
    traceId: IdFactory.trace() as TraceId,
  };

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true });
    dbHandle = createDbPool({
      connectionString: TEST_DB_URL!,
      logger: createLogger('test-cross-session-replay'),
    });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      // 1. 来源会话（专项员工发起审批）
      await agentSessionRepository.create(tx, tenantId, {
        id: sourceSessionId,
        storeId,
        agentCode: 'acquisition',
        title: '获客专员会话',
        createdBy: ownerId,
        visibilityScope: 'STORE_SHARED',
      });
      // 2. 总管家会话（通过 sys_approval_list 跨会话渲染该审批卡）
      orchestratorSessionRow = await agentSessionRepository.create(tx, tenantId, {
        id: orchestratorSessionId,
        storeId,
        agentCode: 'orchestrator',
        title: 'AI 总管家会话',
        createdBy: ownerId,
        visibilityScope: 'STORE_SHARED',
      });
      const primaryThread = await agentThreadRepository.createPrimaryIfAbsent(tx, tenantId, {
        id: IdFactory.agentThread(),
        sessionId: orchestratorSessionId,
        agentCode: 'orchestrator',
      });

      // 3. 在来源会话创建审批单并裁决为 APPROVED
      await hitlApprovalRepository.replacePendingAndCreate(tx, tenantId, {
        id: approvalId,
        storeId,
        sessionId: sourceSessionId,
        runId: IdFactory.agentRun(),
        agentCode: 'acquisition',
        actionType: 'social.publish_post',
        toolName: 'publish_post',
        toolCallId: 'tc_cross_1',
        level: 'L2_INLINE_CONFIRM',
        requiredPermission: 'workspace.chat',
        title: '跨会话审批测试单',
        summary: '发布周末活动推文',
        originalArgs: { title: '周末活动' },
        checkpointRef: { authScope: 'TENANT_SHARED' },
        requestedBy: ownerId,
        expiresAt: new Date(Date.now() + 3600_000),
      });
      await hitlApprovalRepository.transitionFromPending(tx, tenantId, approvalId, {
        status: 'APPROVED',
        decidedBy: ownerId,
        decidedByRole: 'tenant_owner',
        decisionReason: null,
        decisionIdempotencyKey: `idem_v03_${approvalId}`,
        editedArgs: null,
        editDiff: null,
        editDistanceBps: null,
      });

      // 4. 在总管家会话事件流落盘引用该审批单的 a2ui/surface（初始无 resolvedState）
      await agentEventRepository.appendEventsAtomic(tx, tenantId, {
        sessionId: orchestratorSessionId,
        threadId: primaryThread.id as import('@lingshu/shared').AgentThreadId,
        events: [
          {
            eventType: 'user/message',
            payloadJson: { text: '帮我看看待处理审批' },
          },
          {
            eventType: 'assistant/message',
            payloadJson: { text: '已为您拉取当前待审批事项：' },
          },
          {
            eventType: 'a2ui/surface',
            payloadJson: {
              message: {
                version: '1.0',
                updateComponents: {
                  surfaceId: IdFactory.surface(),
                  components: [
                    {
                      id: `hitl_${approvalId}`,
                      component: 'hitl_approval',
                      props: {
                        approvalId,
                        level: 'L2_INLINE_CONFIRM',
                        title: '跨会话审批测试单',
                        summary: '发布周末活动推文',
                        canDecide: true,
                      },
                    },
                  ],
                },
              },
            },
          },
        ],
      });
    });
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    if (!dbHandle) return;
    await dbHandle.pool.query('DELETE FROM agent_events WHERE tenant_id = $1', [tenantId]).catch(() => {});
    await dbHandle.pool.query('DELETE FROM hitl_approvals WHERE tenant_id = $1', [tenantId]).catch(() => {});
    await dbHandle.pool.query('DELETE FROM agent_threads WHERE tenant_id = $1', [tenantId]).catch(() => {});
    await dbHandle.pool.query('DELETE FROM agent_sessions WHERE tenant_id = $1', [tenantId]).catch(() => {});
    await dbHandle.close();
  });

  it('总管家会话刷新回放时按 hitlApprovalRepository.findByIds 水合跨会话审批终态，不复活操作按钮', async () => {
    const snapshotService = createAgentSessionSnapshotService({
      db: dbHandle.db,
      fileQueryPort: {} as never,
    });
    const { snapshot } = await snapshotService.buildSessionSnapshot(ownerCtx, orchestratorSessionRow);

    const assistantMsg = snapshot.messages.find((m) => m.role === 'assistant');
    expect(assistantMsg?.a2uiSurfaces?.length).toBe(1);
    const surface = assistantMsg!.a2uiSurfaces![0]!;
    expect('updateComponents' in surface).toBe(true);
    if ('updateComponents' in surface) {
      const comp = surface.updateComponents.components[0]!;
      expect(comp.component).toBe('hitl_approval');
      expect(comp.props.approvalId).toBe(approvalId);
      expect(comp.props.resolvedState).toMatchObject({ status: 'APPROVED' });
    }
  });
});
