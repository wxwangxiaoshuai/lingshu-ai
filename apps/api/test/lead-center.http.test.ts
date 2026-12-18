import { describe, expect, it } from 'vitest';
import { hasLeadTestServices, useLeadCenterFixture } from './fixtures/lead-center.js';
import { verifyLeadAccess } from './fixtures/lead-access.js';
import { createAgentHandoffService, projectDisplayMessages, type LingshuSessionEvent } from '@lingshu/agent-runtime';
import { expireHandoff, type LeadExpiryHandler } from '@lingshu/core-domains/agent-ops';
import { createLeadHandoffBusService } from '@lingshu/core-domains/lead';
import {
  agentEventRepository,
  agentHandoffRepository,
  agentSessionRepository,
  agentThreadRepository,
  leadRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
} from '@lingshu/db';
import {
  IdFactory,
  WORKBENCH_DEFAULT_INTAKE_POLICY,
  type AgentThreadId,
  type HandoffId,
  type LeadId,
} from '@lingshu/shared';

describe.runIf(hasLeadTestServices)('线索中心 HTTP 与真实 AgentHandoffService 集成', () => {
  const fixture = useLeadCenterFixture();

  it('AC-04：多店隔离、权限、明文审计与预约跟进', () => verifyLeadAccess(fixture()));

  it('AC-02 / AC-05 ④ / P1-1 回归：真实 AgentHandoffService 无源会话交接、listVisible 隔离、工作台重派终态回放与 EXPIRED 同步降级', async () => {
    const { app, tenantId, store1Id, ownerUserId, dbHandle, redisHandle, seedSuffix,
      manager1Cookie, manager2Cookie, ownerCookie } = fixture();
    // 1. 在 S1 创建线索并触发无源会话交接（sourceSessionId = null）
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/leads',
      headers: { cookie: ownerCookie },
      payload: {
        storeId: store1Id,
        customerName: '真实交接测试客',
        phone: `13933${seedSuffix}`,
        sourceChannel: 'GEO_PAGE',
        intentLevel: 'A',
        autoHandoff: false,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const leadId = createRes.json().data.leadId as LeadId;

    const bgDispatch = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/leads/${leadId}/handoff`,
      headers: { cookie: manager1Cookie },
      payload: { targetAgentCode: 'wecom_basic' },
    });
    expect(bgDispatch.statusCode).toBe(200);
    expect(bgDispatch.json().data).toMatchObject({ handoffState: 'DISPATCHED', degradedCode: null, degradedReasonZh: null });
    const bgHandoffId = bgDispatch.json().data.handoffId as HandoffId;
    expect(bgHandoffId).toBeTruthy();

    // 验证 agent_handoffs 真实落库：biz_entity_type='LEAD' 且 source_session_id 为 NULL
    const bgRow = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentHandoffRepository.findById(tx, tenantId, bgHandoffId),
    );
    expect(bgRow?.bizEntityType).toBe('LEAD');
    expect(bgRow?.bizEntityId).toBe(leadId);
    expect(bgRow?.sourceSessionId).toBeNull();
    expect(bgRow?.targetSessionId).toBeTruthy();

    // 验证 getHandoffView：S1 店长可查看无源会话交接单，S2 店长越权返回 403
    const viewOk = await app.inject({
      method: 'GET',
      url: `/api/v1/merchant/agent/handoffs/${bgHandoffId}`,
      headers: { cookie: manager1Cookie },
    });
    expect(viewOk.statusCode).toBe(200);
    expect(viewOk.json().data.handoffId).toBe(bgHandoffId);

    const viewForbidden = await app.inject({
      method: 'GET',
      url: `/api/v1/merchant/agent/handoffs/${bgHandoffId}`,
      headers: { cookie: manager2Cookie },
    });
    expect(viewForbidden.statusCode).toBe(403);

    // 验证 listVisible 白名单隔离：工作台会话列表不泄露 HANDOFF 子会话
    const sessionsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/agent/sessions',
      headers: { cookie: ownerCookie },
    });
    expect(sessionsRes.statusCode).toBe(200);
    const visibleSessionIds = (sessionsRes.json().data.items as Array<{ id: string }>).map((s) => s.id);
    expect(visibleSessionIds).not.toContain(bgRow?.targetSessionId);

    // 2. P1-1 核心回归：工作台降级卡片点击「重试交接」（仅传 sourceSessionId + cardRefId）→ 目标会话 COMPLETED → 回放终态一致
    const wbSessionId = IdFactory.session();
    const cardRefId = `lead_handoff:${leadId}:${IdFactory.surface()}`;
    let wbThreadId!: AgentThreadId;

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentSessionRepository.create(tx, tenantId, {
        id: wbSessionId,
        createdBy: ownerUserId,
        agentCode: 'orchestrator',
        title: '944 重派回放测试会话',
      });
      const th = await agentThreadRepository.createPrimaryIfAbsent(tx, tenantId, {
        sessionId: wbSessionId,
        agentCode: 'orchestrator',
        intakePolicy: WORKBENCH_DEFAULT_INTAKE_POLICY,
      });
      wbThreadId = th.id as AgentThreadId;

      await agentEventRepository.appendEventsAtomic(tx, tenantId, {
        sessionId: wbSessionId,
        threadId: wbThreadId,
        events: [
          {
            eventType: 'a2ui/surface',
            payloadJson: {
              a2uiMessage: {
                updateComponents: {
                  surfaceId: IdFactory.surface(),
                  components: [
                    {
                      id: `lead_handoff_${leadId}`,
                      component: 'lead_handoff',
                      props: {
                        cardRefId,
                        handoffId: null,
                        leadId,
                        customerName: '真实交接测试客',
                        fromAgentCode: 'orchestrator',
                        fromAgentName: 'AI 总管家',
                        toAgentCode: 'wecom_basic',
                        toAgentName: '企微基础客服',
                        status: 'DEGRADED',
                        summary: '积分不足暂未唤醒',
                        canRetry: true,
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

    const denied = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/leads/${leadId}/handoff`,
      headers: { cookie: manager1Cookie },
      payload: { targetAgentCode: 'wecom_basic', sourceSessionId: wbSessionId, cardRefId },
    });
    expect(denied.statusCode).toBe(403);

    const retryRes = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/leads/${leadId}/handoff`,
      headers: { cookie: ownerCookie },
      payload: {
        targetAgentCode: 'wecom_basic',
        sourceSessionId: wbSessionId,
        cardRefId,
      },
    });
    expect(retryRes.statusCode).toBe(200);
    const retryHandoffId = retryRes.json().data.handoffId as HandoffId;
    expect(retryHandoffId).toBeTruthy();

    // 验证 agent_handoffs.source_session_id 与 source_thread_id 已落库（修复 P1-1 断链）
    const retryRow = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentHandoffRepository.findById(tx, tenantId, retryHandoffId),
    );
    expect(retryRow?.sourceSessionId).toBe(wbSessionId);
    expect(retryRow?.sourceThreadId).toBe(wbThreadId);

    // 模拟目标数字员工执行完成，触发 onHandoffSettledInTx 写入终态 card/state_updated
    const handoffDeps = {
      db: dbHandle.db,
      redis: redisHandle.client,
      creditQueryPort: app.creditCenter.creditQueryPort,
    };
    const handoffBus = createLeadHandoffBusService({
      ...handoffDeps,
      handoffExecutor: createAgentHandoffService(handoffDeps),
    });
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentHandoffRepository.transitionStatus(tx, tenantId, { handoffId: retryHandoffId, status: 'COMPLETED' });
      await handoffBus.onHandoffSettledInTx(tx, tenantId, {
        handoffId: retryHandoffId,
        leadId,
        toAgentCode: 'wecom_basic',
        toAgentName: '企微基础客服',
        sourceSessionId: retryRow!.sourceSessionId,
        sourceThreadId: retryRow!.sourceThreadId,
        sourceTurnId: retryRow!.sourceTurnId,
        outcome: 'COMPLETED',
        finalText: JSON.stringify({
          openingScript: '您好，这边为您安排隐形矫正免费口扫评估。',
          sellingPoints: ['免费口扫', '专家面诊'],
          cautions: ['避免绝对化承诺'],
          suggestedNextAction: '预约周末到店',
        }),
      });
    });

    // 读取事件流并用 projectDisplayMessages 回放，断言卡片终态收敛为 COMPLETED 且 canRetry=false
    const events = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentEventRepository.listBySessionAfterSeq(tx, tenantId, wbSessionId, 0),
    );
    const sessionEvents: LingshuSessionEvent[] = events.map((e) => ({
      seq: e.seq,
      time: e.createdAt.getTime(),
      type: e.eventType as LingshuSessionEvent['type'],
      data: (e.payloadJson ?? {}) as Record<string, unknown>,
    }));
    const projected = projectDisplayMessages(sessionEvents);
    const cardComp = projected
      .flatMap((m) => m.a2uiSurfaces ?? [])
      .flatMap((s) => ('updateComponents' in s ? s.updateComponents.components : []))
      .find((c) => c.component === 'lead_handoff');
    expect(cardComp?.props).toMatchObject({
      status: 'COMPLETED',
      handoffId: retryHandoffId,
      canRetry: false,
    });

    // 使用真实扫描条件和生产过期处理器，只处理本测试的交接单。
    const now = new Date(Date.now() + 25 * 3600_000);
    const scan = async (id: HandoffId) => {
      const rows = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
        agentHandoffRepository.listExpiredHandoffsPlatform(tx, now, 500),
      );
      const row = rows.find((item) => item.tenantId === tenantId && item.id === id);
      expect(row).toBeDefined();
      return row!;
    };
    const settle: LeadExpiryHandler = (tx, tenant, input) =>
      handoffBus.onHandoffSettledInTx(tx, tenant, {
        ...input, outcome: 'EXPIRED', finalText: '', errorCode: 'HANDOFF_EXPIRED',
      });
    const readLead = () => withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      leadRepository.findById(tx, tenantId, leadId),
    );
    await expireHandoff(dbHandle.db, await scan(bgHandoffId), now, settle);
    expect(await readLead()).toMatchObject({ handoffState: 'COMPLETED', latestHandoffId: retryHandoffId });

    const current = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/leads/${leadId}/handoff`,
      headers: { cookie: manager1Cookie },
      payload: { targetAgentCode: 'wecom_basic' },
    });
    expect(current.json().data.handoffState).toBe('DISPATCHED');
    const id = current.json().data.handoffId as HandoffId;
    const row = await scan(id);
    await expect(expireHandoff(dbHandle.db, row, now, async () => {
      throw new Error('模拟降级写入失败');
    })).rejects.toThrow('模拟降级写入失败');
    expect((await readLead())?.handoffState).toBe('DISPATCHED');
    await expireHandoff(dbHandle.db, await scan(id), now, settle);
    expect(await readLead()).toMatchObject({ handoffState: 'DEGRADED', latestHandoffId: id });
    expect(await expireHandoff(dbHandle.db, row, now, settle)).toBeNull();

    // 首次工具派发由工具负责生成卡片，不能提前写重试补丁。
    const firstDispatch = await handoffBus.dispatchLeadHandoff(
      { tenantId, userId: ownerUserId, role: 'tenant_owner', traceId: IdFactory.trace() },
      {
        leadId, targetAgentCode: 'wecom_basic', triggerSource: 'AGENT_TOOL',
        sourceSessionId: wbSessionId, sourceThreadId: wbThreadId, cardRefId: IdFactory.surface(),
      },
    );
    expect(firstDispatch.handoffState).toBe('DISPATCHED');
    const updates = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentEventRepository.listBySessionAfterSeq(tx, tenantId, wbSessionId, 0),
    );
    expect(updates.filter((e) => e.eventType === 'card/state_updated')
      .map((e) => (e.payloadJson as { status: string }).status)).toEqual(['DISPATCHED', 'COMPLETED']);
  });
});
