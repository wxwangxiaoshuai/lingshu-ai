import { describe, expect, it, vi } from 'vitest';
import {
  IdFactory,
  createLogger,
  type AgentConnectorPolicy,
  type TenantContext,
} from '@lingshu/shared';
import type { KbSearchPort } from '@lingshu/kb';
import { z } from 'zod';
import {
  createScopedKbSearchTool,
  resolveEffectiveKbSearchScope,
} from '../adapters/builtin-tools.js';
import {
  createScopedSkillLoadTool,
  filterSkillsForAgent,
  type EffectiveAgentSkill,
} from '../adapters/db-skill-catalog.js';
import { createAgentRuntimeEngine } from './engine.js';
import { createCoreToolPlane } from './tool-plane.js';
import {
  createNoopHitlGatePort,
  type CapabilityProviderPort,
  type SkillCatalogPort,
  type SkillResolveOptions,
} from '../ports/extension-ports.js';
import type { LlmStreamPort, OutputPipelineFactory, StreamSinkPort } from './types.js';

const logger = createLogger('capability-closure-p0-test');

function makeNoopSink(): StreamSinkPort {
  return {
    async emitStepUpdate() {},
    async emitThinking() {},
    async emitText() {},
    async emitA2ui() {},
    async emitComplianceAnnotate() {},
  };
}

function makeOutputPipelineFactory(): OutputPipelineFactory {
  return () => {
    let text = '';
    return {
      async pushModelText(delta: string) {
        text += delta;
      },
      getAccumulatedPlainText: () => text,
      getCollectedA2uiSurfaces: () => [],
      async drainStepSnapshot() {
        return { plainText: text, a2uiSurfaces: [] };
      },
      async finalize() {
        return {
          finalPlainText: text,
          a2uiSurfaces: [],
          annotations: [],
          complianceFallbackApplied: false,
        };
      },
    };
  };
}

function makeCtx(): TenantContext {
  return {
    traceId: IdFactory.trace(),
    tenantId: IdFactory.tenant(),
    userId: IdFactory.user(),
    role: 'tenant_owner',
  };
}

describe('950 T3: P0-1 / P0-2 / P0-3 运行时安全与委派闭环', () => {
  it('P0-2: filterSkillsForAgent 严格隔离 system_ops 并放行官方白名单 ∪ 租户归属私有技能', () => {
    const skills: EffectiveAgentSkill[] = [
      {
        id: 'askl_1',
        skillCode: 'acq_promo_copy',
        scope: 'PLATFORM',
        category: 'content_growth',
        title: '推广文案',
        summary: 's1',
        content: 'c1',
        requiredConnectors: [],
        requiredTools: [],
        locked: false,
      },
      {
        id: 'askl_2',
        skillCode: 'sys_internal_ops',
        scope: 'PLATFORM',
        category: 'system_ops',
        title: '系统操作',
        summary: 's2',
        content: 'c2',
        requiredConnectors: [],
        requiredTools: [],
        locked: true,
      },
      {
        id: 'askl_3',
        skillCode: 'tenant_vip_script',
        scope: 'TENANT',
        category: 'sales_conversion',
        title: '门店私域话术',
        summary: 's3',
        content: 'c3',
        requiredConnectors: [],
        requiredTools: [],
        locked: false,
      },
      {
        id: 'askl_4',
        skillCode: 'other_platform_skill',
        scope: 'PLATFORM',
        category: 'general',
        title: '其他技能',
        summary: 's4',
        content: 'c4',
        requiredConnectors: [],
        requiredTools: [],
        locked: false,
      },
    ];

    // 总管家：可发现全部技能（含 system_ops）
    const orch = filterSkillsForAgent(skills, { boundSkillCodes: null, isOrchestrator: true });
    expect(orch.map((s) => s.skillCode)).toEqual([
      'acq_promo_copy',
      'sys_internal_ops',
      'tenant_vip_script',
      'other_platform_skill',
    ]);

    // 专项员工：屏蔽 system_ops，仅放行官方白名单 ∪ 门店归属私有技能
    const specialist = filterSkillsForAgent(skills, {
      boundSkillCodes: ['acq_promo_copy'],
      tenantAssignedSkillCodes: ['tenant_vip_script'],
      isOrchestrator: false,
    });
    expect(specialist.map((s) => s.skillCode)).toEqual(['acq_promo_copy', 'tenant_vip_script']);
  });

  it('P0-1 & P0-2: connectorPolicy=NONE 阻断 skill_load 挂载外部连接器且白名单约束生效', async () => {
    const sessionId = IdFactory.session();
    const resolveToolsForSkill = vi.fn(async () => ({
      tools: [],
      missingConnectors: [],
      blockedByPolicyConnectors: ['conn_social'],
    }));
    const capabilityProvider: CapabilityProviderPort = {
      buildCatalogSummary: vi.fn(async () => ''),
      resolveConnectorTools: vi.fn(async () => ({
        tools: [],
        missingConnectors: [],
        blockedByPolicyConnectors: [],
      })),
      resolveToolsForSkill,
      resolveSingleTool: vi.fn(async () => null),
    };

    const allSkills: EffectiveAgentSkill[] = [
      {
        id: 'askl_allowed',
        skillCode: 'legal_copy_audit',
        scope: 'PLATFORM',
        category: 'compliance_risk',
        title: '文案审校',
        summary: '审校文案',
        content: '逐句核查违禁词',
        requiredConnectors: ['conn_social'],
        requiredTools: [],
        locked: false,
      },
      {
        id: 'askl_forbidden',
        skillCode: 'sys_ops_secret',
        scope: 'PLATFORM',
        category: 'system_ops',
        title: '系统操作',
        summary: '仅总管家',
        content: 'secret',
        requiredConnectors: [],
        requiredTools: [],
        locked: true,
      },
    ];

    const skillCatalog: SkillCatalogPort = {
      async buildCatalogSummary(_ctx, _agentCode, opts?: SkillResolveOptions) {
        const list = filterSkillsForAgent(allSkills, opts);
        return list.map((s) => s.skillCode).join(',');
      },
      async loadSkillContent(_ctx, skillCode, opts?: SkillResolveOptions) {
        const list = filterSkillsForAgent(allSkills, opts);
        return list.find((s) => s.skillCode === skillCode) ?? null;
      },
    };

    const toolPlane = createCoreToolPlane({
      tools: [createScopedSkillLoadTool(skillCatalog)],
      hitlGate: createNoopHitlGatePort(),
      logger,
    });

    let step = 0;
    const seenToolOutputs: string[] = [];
    const llmPort: LlmStreamPort = {
      async *stream(_ctx, req) {
        step += 1;
        if (step === 1) {
          // 第 1 步：法务官依次尝试加载白名单内带连接器技能 + 越权加载 system_ops 技能
          yield {
            type: 'tool-call',
            toolCall: { toolCallId: 'tc_1', toolName: 'skill_load', args: { skillCode: 'legal_copy_audit' } },
          };
          yield {
            type: 'tool-call',
            toolCall: { toolCallId: 'tc_2', toolName: 'skill_load', args: { skillCode: 'sys_ops_secret' } },
          };
          yield { type: 'finish', usage: { inputTokens: 10, outputTokens: 10, cacheHitTokens: 0, chargedPoints: 0 } };
          return;
        }
        for (const msg of req.messages) {
          if (msg.role === 'tool' && typeof msg.content === 'string') {
            seenToolOutputs.push(msg.content);
          }
        }
        yield { type: 'text-delta', delta: '已按合规草稿降级输出' };
        yield { type: 'finish', usage: { inputTokens: 10, outputTokens: 10, cacheHitTokens: 0, chargedPoints: 0 } };
      },
    };

    const engine = createAgentRuntimeEngine({
      llmPort,
      archiveStore: {
        async loadSessionArchive() {
          return {
            header: { version: 4, id: sessionId, createdAt: Date.now(), isSeeded: false },
            inheritedEventCount: 0,
            events: [],
            archiveVersion: 0,
            archiveFileId: null,
          };
        },
        async saveSessionCheckpoint() {
          return { saved: true, nextVersion: 1 };
        },
      },
      toolPlane,
      capabilityProvider,
      skillCatalog,
      outputPipelineFactory: makeOutputPipelineFactory(),
      attachmentResolver: { async resolve() { return { userImages: [], documentAttachments: [] }; } },
      coordination: {
        async isCancelled() { return false; },
        async renewLockAndSlot() { return true; },
      },
      metricsRecorder: { async completeRun() {} },
      createStreamSink: makeNoopSink,
      presetResolver: {
        async resolve() {
          const policy: AgentConnectorPolicy = { mode: 'NONE', allowedCategories: [], allowedConnectorIds: [] };
          return {
            agentCode: 'legal',
            presetVersion: 1,
            interactionMode: 'orchestrator_delegated',
            prompt: '你是法务官',
            allowedTools: ['skill_load'],
            boundSkillCodes: ['legal_copy_audit'],
            connectorPolicy: policy,
            kbPolicy: { mode: 'NONE', recommendedBizScopes: [], recommendedPlatformKbIds: [] },
          };
        },
      },
      logger,
    });

    const res = await engine.executeRun({
      ctx: makeCtx(),
      sessionId,
      runId: IdFactory.agentRun(),
      agentCode: 'legal',
      userText: '帮我审校文案',
    });

    expect(res.turnEndReason).toBe('COMPLETED');
    // connectorPolicy=NONE 直接短路阻断，未调用 resolveToolsForSkill
    expect(resolveToolsForSkill).not.toHaveBeenCalled();
    const out1 = JSON.parse(seenToolOutputs[0]!) as Record<string, unknown>;
    expect(out1.mountedTools).toEqual([]);
    expect(out1.blockedByPolicyConnectors).toEqual(['conn_social']);
    expect(String(out1.degradedMessage)).toContain('禁止接入外部系统');

    const out2 = JSON.parse(seenToolOutputs[1]!) as Record<string, unknown>;
    expect(out2.ok).toBe(false);
    expect(out2.errorCode).toBe('AGENT_SKILL_NOT_FOUND');
  });

  it('P0-2 & P0-3: 总管家点选 selectedSkillCodes 不收窄自动发现，且委派透传上下文与分岗 kb_search 生效', async () => {
    const sessionId = IdFactory.session();
    const receivedCatalogOpts: SkillResolveOptions[] = [];
    const kbSearchSpy = vi.fn(async () => ({
      hits: [],
      highConfidenceQaMatch: false,
      latencyMs: 5,
    }));
    const kbSearchPort: KbSearchPort = { search: kbSearchSpy };

    const skillCatalog: SkillCatalogPort = {
      async buildCatalogSummary(_ctx, _agentCode, opts) {
        receivedCatalogOpts.push(opts ?? {});
        return '- skill_a | 招式A | s\n- skill_b | 招式B | s';
      },
      async loadSkillContent(_ctx, skillCode) {
        if (skillCode === 'skill_a') {
          return {
            skillCode: 'skill_a',
            scope: 'PLATFORM',
            category: 'general',
            title: '招式A',
            content: '完整招式 A 正文',
            requiredConnectors: [],
            requiredTools: [],
          };
        }
        return null;
      },
    };

    const toolPlane = createCoreToolPlane({
      tools: [
        createScopedKbSearchTool(kbSearchPort, { mode: 'ALL' }),
        createScopedSkillLoadTool(skillCatalog),
        {
          name: 'compliance_rewrite',
          description: '合规改写',
          parameters: z.object({ text: z.string() }),
          async execute() {
            return { ok: true };
          },
        },
      ],
      hitlGate: createNoopHitlGatePort(),
      logger,
    });

    let capturedSystemText = '';
    let capturedToolNames: string[] = [];
    const dispatchBatch = vi.fn(async () => ({
      ok: true as const,
      mode: 'ASYNC_DELEGATE' as const,
      spawned: [],
    }));

    let step = 0;
    const llmPort: LlmStreamPort = {
      async *stream(_ctx, req) {
        step += 1;
        if (step === 1) {
          capturedSystemText = req.messages
            .filter((m) => m.role === 'system')
            .map((m) => (typeof m.content === 'string' ? m.content : ''))
            .join('\n');
          capturedToolNames = req.tools.map((t) => t.name);
          yield {
            type: 'tool-call',
            toolCall: {
              toolCallId: 'tc_del',
              toolName: 'delegate_to_agent',
              args: {
                mode: 'ASYNC_DELEGATE',
                tasks: [{ toAgentCode: 'legal', goal: '审校', contextSummary: '文案' }],
              },
            },
          };
          yield { type: 'finish', usage: { inputTokens: 10, outputTokens: 10, cacheHitTokens: 0, chargedPoints: 0 } };
          return;
        }
        yield { type: 'text-delta', delta: '已委派处理' };
        yield { type: 'finish', usage: { inputTokens: 10, outputTokens: 10, cacheHitTokens: 0, chargedPoints: 0 } };
      },
    };

    const engine = createAgentRuntimeEngine({
      llmPort,
      archiveStore: {
        async loadSessionArchive() {
          return {
            header: { version: 4, id: sessionId, createdAt: Date.now(), isSeeded: false },
            inheritedEventCount: 0,
            events: [],
            archiveVersion: 0,
            archiveFileId: null,
          };
        },
        async saveSessionCheckpoint() {
          return { saved: true, nextVersion: 1 };
        },
      },
      toolPlane,
      skillCatalog,
      kbSearchPort,
      outputPipelineFactory: makeOutputPipelineFactory(),
      attachmentResolver: { async resolve() { return { userImages: [], documentAttachments: [] }; } },
      coordination: {
        async isCancelled() { return false; },
        async renewLockAndSlot() { return true; },
      },
      metricsRecorder: { async completeRun() {} },
      createStreamSink: makeNoopSink,
      presetResolver: {
        async resolve() {
          return {
            agentCode: 'orchestrator',
            presetVersion: 1,
            interactionMode: 'orchestrator_hub',
            prompt: '你是总管家',
            allowedTools: ['kb_search', 'skill_load', 'delegate_to_agent'],
            boundSkillCodes: null,
            connectorPolicy: { mode: 'ALL', allowedCategories: [], allowedConnectorIds: [] },
            kbPolicy: { mode: 'ALL', recommendedBizScopes: [], recommendedPlatformKbIds: [] },
          };
        },
      },
      logger,
    });

    await engine.executeRun({
      ctx: makeCtx(),
      sessionId,
      threadId: IdFactory.agentThread(),
      turnId: IdFactory.agentTurn(),
      fencingToken: 1,
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      userText: '用招式A处理',
      selectedSkillCodes: ['skill_a'],
      selectedConnectorIds: ['conn_1'],
      collaboration: {
        delegation: {
          dispatchBatch,
          extendParentDelegationDeadline: vi.fn(),
          deliverChildOutcome: vi.fn(),
        },
        handoff: { initiateHandoff: vi.fn() },
        parentThreadId: null,
        depth: 0,
      },
    });

    // P0-2：总管家 boundSkillCodes 保持 null 不被 selectedSkillCodes 收窄，且首轮预载正文
    expect(receivedCatalogOpts[0]?.boundSkillCodes).toBeNull();
    expect(receivedCatalogOpts[0]?.isOrchestrator).toBe(true);
    expect(capturedSystemText).toContain('完整招式 A 正文');
    expect(capturedToolNames).toContain('delegate_to_agent');

    // P0-3：delegate_to_agent 透传 selectedSkillCodes 与 selectedConnectorIds
    expect(dispatchBatch).toHaveBeenCalledTimes(1);
    const dispatchArg = (dispatchBatch.mock.calls[0] as unknown[])[1] as Record<string, unknown>;
    expect(dispatchArg.selectedSkillCodes).toEqual(['skill_a']);
    expect(dispatchArg.selectedConnectorIds).toEqual(['conn_1']);
  });

  it('P0-3: resolveEffectiveKbSearchScope 与分岗 kb_search 边界正确（总管家恒 ALL、精准绑定优先、NONE 移除工具）', async () => {
    expect(
      resolveEffectiveKbSearchScope(
        { mode: 'NONE', recommendedBizScopes: [], recommendedPlatformKbIds: [] },
        ['kb_1'],
        true,
      ),
    ).toEqual({ mode: 'ALL' });

    expect(
      resolveEffectiveKbSearchScope(
        { mode: 'SCOPED', recommendedBizScopes: ['brand_product'], recommendedPlatformKbIds: [] },
        ['kb_explicit_1'],
        false,
      ),
    ).toEqual({ mode: 'EXPLICIT_IDS', kbIds: ['kb_explicit_1'] });

    expect(
      resolveEffectiveKbSearchScope(
        { mode: 'SCOPED', recommendedBizScopes: ['compliance_legal'], recommendedPlatformKbIds: ['kb_plat_1'] },
        [],
        false,
      ),
    ).toEqual({
      mode: 'SCOPED',
      bizScopes: ['compliance_legal'],
      platformKbIds: ['kb_plat_1'],
    });

    // 验证 NONE 模式下 engine-prepare 从 availableTools 直接移除 kb_search
    const sessionId = IdFactory.session();
    const kbSearchSpy = vi.fn(async () => ({ hits: [], highConfidenceQaMatch: false, latencyMs: 1 }));
    const kbSearchPort: KbSearchPort = { search: kbSearchSpy };
    const toolPlane = createCoreToolPlane({
      tools: [createScopedKbSearchTool(kbSearchPort, { mode: 'ALL' })],
      hitlGate: createNoopHitlGatePort(),
      logger,
    });

    let seenTools: string[] = [];
    const llmPort: LlmStreamPort = {
      async *stream(_ctx, req) {
        seenTools = req.tools.map((t) => t.name);
        yield { type: 'text-delta', delta: 'ok' };
        yield { type: 'finish', usage: { inputTokens: 5, outputTokens: 5, cacheHitTokens: 0, chargedPoints: 0 } };
      },
    };

    const engine = createAgentRuntimeEngine({
      llmPort,
      archiveStore: {
        async loadSessionArchive() {
          return {
            header: { version: 4, id: sessionId, createdAt: Date.now(), isSeeded: false },
            inheritedEventCount: 0,
            events: [],
            archiveVersion: 0,
            archiveFileId: null,
          };
        },
        async saveSessionCheckpoint() {
          return { saved: true, nextVersion: 1 };
        },
      },
      toolPlane,
      kbSearchPort,
      outputPipelineFactory: makeOutputPipelineFactory(),
      attachmentResolver: { async resolve() { return { userImages: [], documentAttachments: [] }; } },
      coordination: {
        async isCancelled() { return false; },
        async renewLockAndSlot() { return true; },
      },
      metricsRecorder: { async completeRun() {} },
      createStreamSink: makeNoopSink,
      presetResolver: {
        async resolve() {
          return {
            agentCode: 'pure_tool_agent',
            presetVersion: 1,
            interactionMode: 'orchestrator_delegated',
            prompt: '纯工具员工',
            allowedTools: ['kb_search'],
            connectorPolicy: { mode: 'NONE', allowedCategories: [], allowedConnectorIds: [] },
            kbPolicy: { mode: 'NONE', recommendedBizScopes: [], recommendedPlatformKbIds: [] },
          };
        },
      },
      logger,
    });

    await engine.executeRun({
      ctx: makeCtx(),
      sessionId,
      runId: IdFactory.agentRun(),
      agentCode: 'pure_tool_agent',
      userText: '测试',
    });

    expect(seenTools).not.toContain('kb_search');
  });
});
