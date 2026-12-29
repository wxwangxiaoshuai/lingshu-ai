import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AppError, createLogger, IdFactory, type TenantContext } from '@lingshu/shared';
import {
  AgentToolGovernanceRegistry,
  createCoreToolPlane,
  createSystemCapabilityPackRegistry,
  ensureDynamicToolLoaded,
  registerSystemPackGovernanceSpecs,
  type SystemCapabilityPack,
  type ToolA2uiResultMarker,
  type ToolSpec,
} from '../index.js';

const ownerCtx: TenantContext = {
  tenantId: 'ten_test' as TenantContext['tenantId'],
  userId: 'usr_owner' as TenantContext['userId'],
  role: 'tenant_owner',
  traceId: 'trc_test' as TenantContext['traceId'],
};

const operatorCtx: TenantContext = {
  ...ownerCtx,
  userId: 'usr_op' as TenantContext['userId'],
  role: 'store_operator',
};

describe('SystemCapabilityPack 底座与防双重扣费', () => {
  it('按操作人权限与套餐前置剪枝并自动打标 systemPackCode', () => {
    const readTool: ToolSpec = {
      name: 'sys_kb_list',
      description: '列出知识库',
      parameters: z.object({}),
      requiredPermission: 'workspace.chat',
      execute: async () => ({ ok: true }),
    };
    const writeTool: ToolSpec = {
      name: 'sys_kb_add_qa',
      description: '写入 QA',
      parameters: z.object({}),
      requiredPermission: 'kb.manage',
      execute: async () => ({ ok: true }),
    };
    const kbPack: SystemCapabilityPack = {
      packCode: 'sys_kb',
      displayName: '知识库治理',
      description: '检索与维护知识库',
      executionMode: 'sync',
      preload: false,
      requiredPermissions: ['workspace.chat'],
      minPlanCode: 'LITE',
      usageGuide: '指南',
      tools: [readTool, writeTool],
    };

    const registry = createSystemCapabilityPackRegistry([kbPack]);

    const ownerView = registry.pruneForContext(ownerCtx, 'PRO');
    expect(ownerView.onDemandPacks.get('sys_kb')?.tools.map((t) => t.name)).toEqual([
      'sys_kb_list',
      'sys_kb_add_qa',
    ]);
    expect(ownerView.onDemandPacks.get('sys_kb')?.tools[0]?.systemPackCode).toBe('sys_kb');

    const opView = registry.pruneForContext(operatorCtx, 'PRO');
    expect(opView.onDemandPacks.get('sys_kb')?.tools.map((t) => t.name)).toEqual(['sys_kb_list']);
  });

  it('async_hands 能力包强制要求工具声明 executionMode=ASYNC_HANDS', () => {
    const badPack: SystemCapabilityPack = {
      packCode: 'sys_overview',
      displayName: '测试异步包',
      description: '测试',
      executionMode: 'async_hands',
      preload: false,
      requiredPermissions: [],
      minPlanCode: 'LITE',
      usageGuide: '',
      tools: [
        {
          name: 'bad_async_tool',
          description: '缺少 ASYNC_HANDS',
          parameters: z.object({}),
          execute: async () => ({ ok: true }),
        },
      ],
    };
    expect(() => createSystemCapabilityPackRegistry([badPack])).toThrow(/ASYNC_HANDS/);
  });

  it('billingOwnership=DOWNSTREAM_SERVICE 保留 Step 1 只读预检但跳过 Step 8 Hold 与 Step 10 Commit（F-01）', async () => {
    const preCheckQuota = vi.fn().mockResolvedValue({ allowed: true });
    const holdCredits = vi.fn().mockResolvedValue({ ok: true, holdId: 'hld_should_not_call' });
    const commitHold = vi.fn().mockResolvedValue({ chargedPoints: 5 });

    const surfaceCard = {
      version: '1.0' as const,
      updateComponents: {
        surfaceId: IdFactory.surface(),
        components: [
          {
            id: 'nav_1',
            component: 'deep_link_nav',
            props: {
              pageKey: 'knowledge_list',
              pageTitle: '知识库',
              reason: '查看入库结果',
              ctaLabel: '前往查看',
              routePath: '/knowledge',
            },
          },
        ],
      },
    };

    const tool: ToolSpec = {
      name: 'sys_kb_ingest_attachment',
      description: '附件入库',
      parameters: z.object({}),
      requiredPermission: 'kb.manage',
      meterKey: 'kb.ingest',
      billingOwnership: 'DOWNSTREAM_SERVICE',
      execute: async (): Promise<ToolA2uiResultMarker> => ({
        __a2uiSurfaces: [surfaceCard],
        data: { ok: true, docId: 'doc_1' },
      }),
    };

    const toolPlane = createCoreToolPlane({
      tools: [tool],
      hitlGate: { evaluateBeforeTool: async () => ({ decision: 'ALLOW' }) },
      toolBillingGate: {
        preCheckQuota,
        holdCredits,
        commitHold,
        releaseHold: vi.fn().mockResolvedValue(undefined),
      },
      logger: createLogger('test-tool-plane'),
    });

    const outcome = await toolPlane.executeTool({
      ctx: ownerCtx,
      sessionId: IdFactory.session(),
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      toolCallId: 'tc_1',
      toolName: 'sys_kb_ingest_attachment',
      rawArgs: {},
      runSignal: new AbortController().signal,
    });

    expect(outcome.ok).toBe(true);
    expect(preCheckQuota).toHaveBeenCalledTimes(1);
    expect(holdCredits).not.toHaveBeenCalled();
    expect(commitHold).not.toHaveBeenCalled();
    expect(outcome.emittedA2uiCards).toHaveLength(1);
    expect(JSON.parse(outcome.output)).toEqual({ ok: true, docId: 'doc_1' });
  });

  it('跨 Worker 恢复通过 evidenceRefsJson.systemPackCode 重装按需 Pack 工具（F-03）', async () => {
    const recovered = new Map<string, ToolSpec>();
    const tool: ToolSpec = {
      name: 'sys_kb_update_chunk',
      description: '更新切片',
      parameters: z.object({}),
      systemPackCode: 'sys_kb',
      execute: async () => ({ ok: true }),
    };
    const resolveSystemPackTool = vi.fn().mockResolvedValue(tool);

    await ensureDynamicToolLoaded(
      {
        ctx: ownerCtx,
        turn: {} as never,
        runId: 'run_1' as never,
        agentCode: 'private_skill',
        presetVersion: 3,
        fencingToken: 1,
        durableStore: {} as never,
        llmRecovery: {} as never,
        toolPlane: { hasStaticTool: () => false } as never,
        resolveSystemPackTool,
        signal: new AbortController().signal,
        logger: createLogger('test-recovery'),
      },
      'sys_kb_update_chunk',
      { systemPackCode: 'sys_kb', rawToolName: 'sys_kb_update_chunk' },
      recovered,
    );

    expect(resolveSystemPackTool).toHaveBeenCalledWith(ownerCtx, 'sys_kb', 'sys_kb_update_chunk', 'private_skill', 3);
    expect(recovered.has('sys_kb_update_chunk')).toBe(true);
  });

  it('907 专项员工按 packBindings 硬剪枝（FULL / READ_ONLY / TOOL_ALLOWLIST）与跨 Worker 双桶合并恢复', () => {
    const wecomRead: ToolSpec = {
      name: 'sys_wecom_daily_brief',
      description: '企微只读战报',
      parameters: z.object({}),
      isReadOnly: true,
      execute: async () => ({ ok: true }),
    };
    const wecomWrite: ToolSpec = {
      name: 'sys_wecom_prepare_wakeup',
      description: '企微写工具',
      parameters: z.object({}),
      isReadOnly: false,
      execute: async () => ({ ok: true }),
    };
    const agentOpsWrite: ToolSpec = {
      name: 'sys_agent_upsert_private_skill',
      description: '沉淀私有技能',
      parameters: z.object({}),
      requiredPermission: 'agent.config.manage',
      isReadOnly: false,
      execute: async () => ({ ok: true }),
    };
    const desktopScan: ToolSpec = {
      name: 'desktop_comments_scan',
      description: '扫描评论区',
      parameters: z.object({}),
      executionMode: 'ASYNC_HANDS',
      execute: async () => ({ ok: true }),
    };
    const desktopZhihu: ToolSpec = {
      name: 'desktop_zhihu_article',
      description: '发知乎图文',
      parameters: z.object({}),
      executionMode: 'ASYNC_HANDS',
      execute: async () => ({ ok: true }),
    };

    const registry = createSystemCapabilityPackRegistry([
      {
        packCode: 'sys_wecom',
        displayName: '企微私域',
        description: '企微能力',
        executionMode: 'sync',
        preload: false,
        requiredPermissions: ['lead.view'],
        minPlanCode: 'TRIAL',
        usageGuide: '',
        tools: [wecomRead, wecomWrite],
      },
      {
        packCode: 'sys_agent_ops',
        displayName: '私有技能管理',
        description: '技能资产沉淀',
        executionMode: 'sync',
        preload: false,
        requiredPermissions: ['agent.config.manage'],
        minPlanCode: 'TRIAL',
        usageGuide: '',
        tools: [agentOpsWrite],
      },
      {
        packCode: 'open_desktop',
        displayName: '桌面端执行',
        description: '桌面执行',
        executionMode: 'async_hands',
        preload: false,
        requiredPermissions: ['workspace.chat'],
        minPlanCode: 'TRIAL',
        usageGuide: '',
        tools: [desktopScan, desktopZhihu],
      },
    ]);

    const privateSkillBindings = [
      { packCode: 'sys_wecom' as const, access: 'READ_ONLY' as const, preload: true },
      { packCode: 'sys_agent_ops' as const, access: 'FULL' as const, preload: true },
    ];
    // 1) 老板侧：sys_wecom 只留只读工具；sys_agent_ops（pack.preload=false 被 binding.preload=true 覆写）进预载池；未绑定的 open_desktop 不可见
    const ownerPruned = registry.pruneForContext(ownerCtx, 'TRIAL', { packBindings: privateSkillBindings });
    expect(ownerPruned.preloadedTools.map((t) => t.name)).toEqual([
      'sys_wecom_daily_brief',
      'sys_agent_upsert_private_skill',
    ]);
    expect(ownerPruned.preloadedPackCodes.has('sys_wecom')).toBe(true);
    expect(ownerPruned.preloadedPackCodes.has('sys_agent_ops')).toBe(true);
    expect(ownerPruned.onDemandPacks.size).toBe(0);

    // 2) 运营专员无 agent.config.manage：sys_agent_ops 写工具被剪枝不可见
    const opPruned = registry.pruneForContext(operatorCtx, 'TRIAL', { packBindings: privateSkillBindings });
    expect(opPruned.preloadedTools.map((t) => t.name)).toEqual(['sys_wecom_daily_brief']);

    // 3) TOOL_ALLOWLIST 严格白名单（radar 仅拿 desktop_comments_scan，拿不到 desktop_zhihu_article）
    const radarBindings = [
      {
        packCode: 'open_desktop' as const,
        access: 'TOOL_ALLOWLIST' as const,
        allowedToolNames: ['desktop_comments_scan'],
        preload: true,
      },
    ];
    const radarPruned = registry.pruneForContext(ownerCtx, 'TRIAL', { packBindings: radarBindings });
    expect(radarPruned.preloadedTools.map((t) => t.name)).toEqual(['desktop_comments_scan']);

    // 4) 跨 Worker 恢复双桶合并查找：pack.preload=false + binding.preload=true 恢复成功，READ_ONLY 写工具恢复返回 null
    const recoveredWrite = registry.resolveToolForContext(
      ownerCtx,
      'TRIAL',
      'sys_agent_ops',
      'sys_agent_upsert_private_skill',
      { packBindings: privateSkillBindings },
    );
    expect(recoveredWrite?.name).toBe('sys_agent_upsert_private_skill');

    const blockedReadOnlyWrite = registry.resolveToolForContext(
      ownerCtx,
      'TRIAL',
      'sys_wecom',
      'sys_wecom_prepare_wakeup',
      { packBindings: privateSkillBindings },
    );
    expect(blockedReadOnlyWrite).toBeNull();

    // 5) 空 packBindings 专项员工零挂载
    const emptyPruned = registry.pruneForContext(ownerCtx, 'PRO', { packBindings: [] });
    expect(emptyPruned.preloadedTools).toHaveLength(0);
    expect(emptyPruned.onDemandPacks.size).toBe(0);
  });

  it('SYS_KB_GOVERNANCE_SPECS 正确注册且破坏性操作标记 isHardRedline=true（F-08）', () => {
    const registry = new AgentToolGovernanceRegistry();
    registerSystemPackGovernanceSpecs(registry);

    expect(registry.getSpec('sys_kb_update_chunk')?.editableFieldDefs?.[0]?.key).toBe('content');
    expect(registry.getSpec('sys_kb_delete_document')?.isHardRedline).toBe(true);
    expect(registry.getSpec('sys_kb_unmount_platform')?.isHardRedline).toBe(true);
  });

  it('allowedRoles 剪枝仅老板可用工具，且 beforeHitlGuard 在 HITL 挂起前拦截越权（CR-02）', async () => {
    const managerCtx: TenantContext = {
      ...ownerCtx,
      userId: 'usr_mgr' as TenantContext['userId'],
      role: 'store_manager',
    };
    const ownerOnlyTool: ToolSpec = {
      name: 'sys_kb_unmount_platform',
      description: '卸载官方库',
      parameters: z.object({}),
      requiredPermission: 'kb.manage',
      allowedRoles: ['tenant_owner'],
      execute: async () => ({ ok: true }),
    };
    const guardedL2Tool: ToolSpec = {
      name: 'sys_kb_update_chunk',
      description: '更新切片',
      parameters: z.object({ kbId: z.string() }),
      requiredPermission: 'kb.manage',
      hitlLevel: 'L2_INLINE_CONFIRM',
      beforeHitlGuard: async () => {
        throw AppError.forbidden('当前账号无权修改该知识库');
      },
      execute: async () => ({ ok: true }),
    };
    const kbPack: SystemCapabilityPack = {
      packCode: 'sys_kb',
      displayName: '知识库治理',
      description: '检索与维护知识库',
      executionMode: 'sync',
      preload: false,
      requiredPermissions: ['workspace.chat'],
      minPlanCode: 'TRIAL',
      usageGuide: '指南',
      tools: [ownerOnlyTool, guardedL2Tool],
    };

    const registry = createSystemCapabilityPackRegistry([kbPack]);
    expect(registry.pruneForContext(ownerCtx, 'PRO').onDemandPacks.get('sys_kb')?.tools.map((t) => t.name)).toEqual([
      'sys_kb_unmount_platform',
      'sys_kb_update_chunk',
    ]);
    expect(registry.pruneForContext(managerCtx, 'PRO').onDemandPacks.get('sys_kb')?.tools.map((t) => t.name)).toEqual([
      'sys_kb_update_chunk',
    ]);

    const evaluateBeforeTool = vi.fn().mockResolvedValue({ decision: 'SUSPEND_HITL', approvalId: 'hitl_should_not_create' });
    const toolPlane = createCoreToolPlane({
      tools: [guardedL2Tool],
      hitlGate: { evaluateBeforeTool },
      logger: createLogger('test-pre-hitl-guard'),
    });

    const outcome = await toolPlane.executeTool({
      ctx: managerCtx,
      sessionId: IdFactory.session(),
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      toolCallId: 'tc_guard_1',
      toolName: 'sys_kb_update_chunk',
      rawArgs: { kbId: 'kb_global' },
      runSignal: new AbortController().signal,
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.errorCode).toBe('AUTH_FORBIDDEN');
    expect(evaluateBeforeTool).not.toHaveBeenCalled();
  });
});
