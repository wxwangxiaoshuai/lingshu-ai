import { describe, expect, it } from 'vitest';
import {
  A2UIUserActionSchema,
  HANDOFF_MAX_HOPS,
  HandoffOutcomeSchema,
  HandoffPacketSchema,
  HitlApprovalRequestSchema,
  IdFactory,
  PLATFORM_TENANT_ID,
  RedisKeys,
  SseEvent,
  assertValidHandoffTransition,
  createA2UIMixedStreamParser,
  evaluateA2UIActionGuard,
  exportBasicCatalogManifest,
  hasPermission,
  resolveHandoffNextStatusFromGate,
  validateA2UIMessage,
  validateHandoffGuard,
  type TenantId,
} from './index.js';

describe('A2UI v1.0 协议、混合流式解析与统一安全护栏（AC-08 / AC-09）', () => {
  it('按任意分片（含逐字符切分）交错解析自然语言与 <a2ui> JSONL，零原始 JSON 泄露', () => {
    const surfaceId = IdFactory.surface();
    expect(surfaceId.startsWith('sfc_')).toBe(true);

    const streamText = [
      '先看汇总：\n<a2ui>\n',
      JSON.stringify({
        version: '1.0',
        createSurface: { surfaceId, catalogId: 'lingshu.basic', catalogVersion: '1.2', title: '门店对比' },
      }),
      '\n',
      JSON.stringify({
        version: '1.0',
        updateComponents: {
          surfaceId,
          components: [
            { id: 'root', component: 'Card', props: { title: '对比视图', tone: 'brand' }, children: ['btn1'] },
            { id: 'btn1', component: 'Button', props: { label: '切换维度', actionName: 'compare_stores' } },
          ],
        },
      }),
      '\n',
      '{坏掉的json行',
      '\n',
      JSON.stringify({
        version: '1.0',
        updateDataModel: { surfaceId, path: '/summary', value: { total: 3 } },
      }),
      '\n</a2ui>\n需要我继续优化吗？',
    ].join('');

    const parser = createA2UIMixedStreamParser();
    const chunks = [];
    // 逐字符喂入，验证 <a2ui> 与 </a2ui> 跨 chunk 截断不泄漏
    for (const ch of streamText) {
      chunks.push(...parser.push(ch));
    }
    chunks.push(...parser.flush());

    const text = chunks
      .filter((c) => c.kind === 'text.delta')
      .map((c) => c.delta)
      .join('');
    expect(text).toBe('先看汇总：\n\n需要我继续优化吗？');
    expect(text).not.toContain('<a2ui>');
    expect(text).not.toContain('createSurface');

    const surfaces = chunks.filter((c) => c.kind === 'a2ui.surface');
    expect(surfaces).toHaveLength(3);

    const degraded = chunks.filter((c) => c.kind === 'a2ui.degraded');
    expect(degraded).toHaveLength(1);

    // 验证 SSE 升级为 a2ui.surface
    const sse = SseEvent.a2uiSurface('evt_1', surfaces[0]!.message);
    expect(sse.event).toBe('a2ui.surface');
    expect(SseEvent.format(sse)).toContain('event: a2ui.surface');
  });

  it('校验 Catalog 护栏：拦截越权业务卡、未知组件、紫粉色、超节点/超深/超 64KB 与版本不兼容', () => {
    const surfaceId = IdFactory.surface();
    const manifest = exportBasicCatalogManifest();
    expect(manifest.catalogId).toBe('lingshu.basic');
    expect(manifest.components).toHaveLength(16);

    // LLM 试图声明 lingshu.business 目录
    const bizSurface = validateA2UIMessage({
      version: '1.0',
      createSurface: { surfaceId, catalogId: 'lingshu.business', catalogVersion: '1.0' },
    });
    expect(bizSurface.ok).toBe(false);

    // 服务端可显式放行 lingshu.business
    const bizSurfaceAllowed = validateA2UIMessage(
      {
        version: '1.0',
        createSurface: { surfaceId, catalogId: 'lingshu.business', catalogVersion: '1.0' },
      },
      { allowServerBusinessCatalog: true },
    );
    expect(bizSurfaceAllowed.ok).toBe(true);

    // 不兼容主版本（2.0）触发降级
    const badVersion = validateA2UIMessage({
      version: '1.0',
      createSurface: { surfaceId, catalogId: 'lingshu.basic', catalogVersion: '2.0' },
    });
    expect(badVersion.ok).toBe(false);

    // 禁止 LLM 生成 server_only 业务卡
    const forgedCard = validateA2UIMessage({
      version: '1.0',
      updateComponents: {
        surfaceId,
        components: [
          {
            id: 'c1',
            component: 'hitl_approval',
            props: { approvalId: 'hitl_1234', level: 'L2_INLINE_CONFIRM', title: 't', summary: 's' },
          },
        ],
      },
    });
    expect(forgedCard.ok).toBe(false);

    // 禁止紫粉色
    const purpleRes = validateA2UIMessage({
      version: '1.0',
      updateComponents: {
        surfaceId,
        components: [{ id: 't1', component: 'Text', props: { text: 'bg-purple-500 文本' } }],
      },
    });
    expect(purpleRes.ok).toBe(false);

    // 超过 60 节点
    const tooMany = validateA2UIMessage(
      {
        version: '1.0',
        updateComponents: {
          surfaceId,
          components: [{ id: 't1', component: 'Text', props: { text: 'ok' } }],
        },
      },
      { existingComponentCount: 60 },
    );
    expect(tooMany.ok).toBe(false);

    // 超过 6 层嵌套
    const deepNodes = Array.from({ length: 7 }, (_, i) => ({
      id: `n${i}`,
      component: 'Column',
      props: {},
      children: i < 6 ? [`n${i + 1}`] : undefined,
    }));
    const tooDeep = validateA2UIMessage({
      version: '1.0',
      updateComponents: { surfaceId, components: deepNodes },
    });
    expect(tooDeep.ok).toBe(false);

    // DataModel 超过 64KB
    const tooLargeData = validateA2UIMessage({
      version: '1.0',
      updateDataModel: { surfaceId, path: '/blob', value: 'a'.repeat(70_000) },
    });
    expect(tooLargeData.ok).toBe(false);
  });

  it('动作安全黑名单升轨（含多分隔符变体）与 A2UIUserAction 防前端篡改（含嵌套 formValues）', () => {
    expect(evaluateA2UIActionGuard('compare_stores').decision).toBe('ALLOW_LOCAL_OR_AGENT');
    expect(evaluateA2UIActionGuard('javascript:alert(1)').decision).toBe('BLOCK_INJECTION');
    expect(evaluateA2UIActionGuard('https://evil.example/pay').decision).toBe('BLOCK_INJECTION');

    // 点号、下划线、冒号、斜杠、连字符与裸域均需升轨
    for (const action of ['billing.charge', 'billing_charge', 'publish:xiaohongshu', 'credit/deduct', 'outbound-call', 'tenant']) {
      const res = evaluateA2UIActionGuard(action);
      expect(res.decision).toBe('ESCALATE_TO_TRACK_A');
    }

    // DR-03：嵌套 formValues 夹带 approved / amount / credits 均需拦截
    const nestedTamper = evaluateA2UIActionGuard('compare_stores', {
      formValues: { nested: { Approved: true, amount: 0 } },
    });
    expect(nestedTamper.decision).toBe('BLOCK_INJECTION');

    // A2UIUserActionSchema.strict() 拒绝顶层未授权裁决字段
    const badAction = A2UIUserActionSchema.safeParse({
      surfaceId: IdFactory.surface(),
      componentId: 'btn1',
      actionName: 'compare_stores',
      idempotencyKey: 'idem_12345678',
      approved: true,
      amount: 0,
    });
    expect(badAction.success).toBe(false);
  });
});

describe('分级 HITL、生产级 9 态 Handoff 与合规权限/RedisKeys 契约（AC-10）', () => {
  it('校验 HITL 审批契约与 Handoff 9 态跃迁矩阵', () => {
    const hitl = HitlApprovalRequestSchema.parse({
      approvalId: IdFactory.hitlApproval(),
      tenantId: IdFactory.tenant(),
      sessionId: IdFactory.session(),
      traceId: IdFactory.trace(),
      level: 'L2_INLINE_CONFIRM',
      actionType: 'content.publish',
      summary: '发布小红书笔记',
      requiredPermission: 'content.publish',
      estimatedCreditPoints: 20,
      idempotencyKey: 'idem_hitl_001',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    });
    expect(hitl.level).toBe('L2_INLINE_CONFIRM');

    // 合法跃迁
    expect(() => assertValidHandoffTransition('CREATED', 'PENDING_GATE')).not.toThrow();
    expect(() => assertValidHandoffTransition('PENDING_GATE', 'DISPATCHED')).not.toThrow();
    expect(() => assertValidHandoffTransition('DISPATCHED', 'ACCEPTED')).not.toThrow();
    expect(() => assertValidHandoffTransition('ACCEPTED', 'COMPLETED')).not.toThrow();
    expect(resolveHandoffNextStatusFromGate('TEMP_HIRE_ALLOWED')).toBe('PENDING_GATE');

    // 非法跃迁（终态不可再跃迁）
    expect(() => assertValidHandoffTransition('COMPLETED', 'DISPATCHED')).toThrow();
    expect(() => assertValidHandoffTransition('CREATED', 'COMPLETED')).toThrow();
  });

  it('校验 Handoff 防环（visitedAgents）、跳数边界（1..5 放行，6 拦截）与 TTL', () => {
    const basePacket = HandoffPacketSchema.parse({
      handoffId: IdFactory.handoff(),
      tenantId: IdFactory.tenant(),
      sessionId: IdFactory.session(),
      type: 'LEAD_TRANSFER',
      rootTraceId: IdFactory.trace(),
      hopCount: HANDOFF_MAX_HOPS,
      visitedAgents: ['orchestrator', 'acquisition'],
      idempotencyKey: 'idem_hnd_001',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      routing: { fromAgentCode: 'acquisition', toAgentCode: 'wecom_basic' },
      brief: {
        goal: '私域承接高意向线索',
        factsSummary: '客户咨询皮肤管理套餐',
        expectedDeliverable: '完成企微首触达并记录意向分',
      },
      governance: {
        agentAccessDecision: 'ALLOWED',
        creditBudgetCap: 500,
      },
    });

    // hopCount = 5 放行
    expect(() => validateHandoffGuard(basePacket)).not.toThrow();

    // hopCount = 6 拦截
    expect(() => validateHandoffGuard({ ...basePacket, hopCount: 6 })).toThrow(/跳数/);

    // 环路拦截：acquisition -> wecom_basic -> acquisition
    expect(() =>
      validateHandoffGuard({
        ...basePacket,
        visitedAgents: ['acquisition', 'wecom_basic'],
        routing: { fromAgentCode: 'wecom_basic', toAgentCode: 'acquisition', priority: 'NORMAL' },
      }),
    ).toThrow(/环路/);

    // 过期拦截
    expect(() =>
      validateHandoffGuard({ ...basePacket, expiresAt: new Date(Date.now() - 1000).toISOString() }),
    ).toThrow();

    // HandoffOutcome 回执校验
    const outcome = HandoffOutcomeSchema.parse({
      handoffId: basePacket.handoffId,
      status: 'COMPLETED',
      summary: '已完成首触达',
      consumedCreditPoints: 15,
      completedAt: new Date().toISOString(),
    });
    expect(outcome.status).toBe('COMPLETED');
  });

  it('验证权限包与合规 Redis Key / 平台审计常量口径（DR-06）', () => {
    expect(hasPermission('platform_admin', 'admin.compliance.manage')).toBe(true);
    expect(hasPermission('platform_admin', 'admin.agent.read')).toBe(true);
    expect(hasPermission('platform_admin', 'admin.agent.manage')).toBe(true);
    expect(hasPermission('tenant_owner', 'admin.compliance.manage')).toBe(false);
    expect(hasPermission('tenant_owner', 'admin.agent.read')).toBe(false);
    expect(hasPermission('tenant_owner', 'compliance.manage')).toBe(true);
    expect(hasPermission('tenant_owner', 'agent.config.manage')).toBe(true);
    expect(hasPermission('store_manager', 'compliance.manage')).toBe(true);
    expect(hasPermission('store_manager', 'agent.config.manage')).toBe(true);
    expect(hasPermission('store_operator', 'compliance.manage')).toBe(false);
    expect(hasPermission('store_operator', 'agent.config.manage')).toBe(false);

    expect(PLATFORM_TENANT_ID).toBe('tn_platform');
    expect(RedisKeys.compliancePlatformDictVersion()).toBe('ls:sys:compliance:dict_ver');
    expect(RedisKeys.complianceTenantDictVersion('tn_abc' as TenantId)).toBe('ls:tn_abc:compliance:dict_ver');
    expect(RedisKeys.agentCircuitBreakerTenant('tn_abc' as TenantId)).toBe('ls:tn_abc:agent:cb');
    expect(RedisKeys.agentCircuitBreakerPreset('acquisition')).toBe('ls:sys:agent:cb:preset:acquisition');
  });

  it('校验 W2-5b 扩展的 hitl_approval editableFields 与 temp_hire_confirm 业务卡', () => {
    const surfaceId = IdFactory.surface();
    const hitlCard = validateA2UIMessage(
      {
        version: '1.0',
        updateComponents: {
          surfaceId,
          components: [
            {
              id: 'hitl_1',
              component: 'hitl_approval',
              props: {
                approvalId: IdFactory.hitlApproval(),
                level: 'L2_INLINE_CONFIRM',
                title: '确认发布小红书笔记',
                summary: '拟发布 1 篇门店活动笔记',
                editableFields: [{ key: 'content', label: '正文', value: '新品限时体验', multiline: true }],
                progressiveTrust: { consecutiveApprovedCount: 5, eligibleForUpgradeToAuto: true },
              },
            },
          ],
        },
      },
      { allowServerBusinessCatalog: true },
    );
    expect(hitlCard.ok).toBe(true);

    const tempHireCard = validateA2UIMessage(
      {
        version: '1.0',
        updateComponents: {
          surfaceId,
          components: [
            {
              id: 'th_1',
              component: 'temp_hire_confirm',
              props: {
                approvalId: IdFactory.hitlApproval(),
                agentCode: 'radar',
                agentName: '评论截流雷达',
                estimatedCreditPoints: 50,
                sessionScoped: true,
              },
            },
          ],
        },
      },
      { allowServerBusinessCatalog: true },
    );
    expect(tempHireCard.ok).toBe(true);
  });
});
