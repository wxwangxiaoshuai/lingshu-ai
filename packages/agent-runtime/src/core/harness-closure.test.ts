import { describe, expect, it, vi } from 'vitest';
import {
  createLogger,
  IdFactory,
  PLATFORM_TENANT_ID,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import { validateCollaborationTarget } from '../ports/delegation-handoff.port.js';
import { createAgentRuntimeEngine } from './engine.js';
import { createCoreToolPlane } from './tool-plane.js';
import type { LlmStreamPort, OutputPipelineFactory, StreamSinkPort } from './types.js';

const logger = createLogger('harness-closure-test', 'silent');

const makeNoopSink = (): StreamSinkPort => ({
  async emitStepUpdate() {},
  async emitThinking() {},
  async emitText() {},
  async emitA2ui() {},
  async emitComplianceAnnotate() {},
});

const makePassthroughPipeline: OutputPipelineFactory = () => {
  let buf = '';
  let acc = '';
  return {
    async pushModelText(delta: string) {
      buf += delta;
      acc += delta;
    },
    async drainStepSnapshot() {
      const plainText = buf;
      buf = '';
      return { plainText, a2uiSurfaces: [], annotations: [] };
    },
    async finalize() {
      return { finalPlainText: acc, a2uiSurfaces: [], annotations: [], complianceFallbackApplied: false };
    },
    getAccumulatedPlainText() {
      return acc;
    },
    getCollectedA2uiSurfaces() {
      return [];
    },
  };
};

describe('Feature 953 Runtime Harness 与协同闭环单测', () => {
  it('memoryEnabled=false 跳过 L3 记忆查询，未授权协同工具不挂载，关闭外部连接器剔除 connector_load', async () => {
    const buildMemorySummary = vi.fn().mockResolvedValue('SHOULD_NOT_LOAD');
    let seenTools: string[] = [];

    const llmPort: LlmStreamPort = {
      async *stream(_ctx, req) {
        seenTools = (req.tools ?? []).map((t) => t.name);
        yield { type: 'text-delta', delta: 'ok' };
        yield {
          type: 'finish',
          finishReason: 'stop',
          usage: { inputTokens: 10, outputTokens: 2, cacheHitTokens: 0, chargedPoints: 0 },
        };
      },
    };

    const sessionId = IdFactory.session();
    const engine = createAgentRuntimeEngine({
      llmPort,
      archiveStore: {
        async loadSessionArchive() {
          return {
            header: {
              version: 4 as const,
              id: sessionId,
              createdAt: Date.now(),
              isSeeded: false,
              agentPreset: 'test_agent',
            },
            inheritedEventCount: 0,
            events: [],
            archiveVersion: 0,
            archiveFileId: null,
          };
        },
        async saveSessionCheckpoint(_ctx, inp) {
          return { saved: true, nextVersion: inp.expectedVersion + 1 };
        },
      },
      toolPlane: createCoreToolPlane({
        tools: [],
        hitlGate: { async evaluateBeforeTool() { return { decision: 'ALLOW' as const }; } },
        logger,
      }),
      outputPipelineFactory: makePassthroughPipeline,
      attachmentResolver: { async resolve() { return { userImages: [], documentAttachments: [] }; } },
      coordination: {
        async isCancelled() { return false; },
        async renewLockAndSlot() { return true; },
      },
      metricsRecorder: { async completeRun() {} },
      createStreamSink: makeNoopSink,
      memorySlot: { buildMemorySummary },
      presetResolver: {
        async resolve() {
          return {
            agentCode: 'test_agent',
            presetVersion: 1,
            prompt: '测试人设',
            allowedTools: ['kb_search', 'connector_load'],
            connectorPolicy: { mode: 'NONE', allowedCategories: [], allowedConnectorIds: [] },
            harnessPolicy: { memoryEnabled: false, keepRecentMessages: 4 },
          };
        },
      },
      logger,
    });

    const ctx: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId: PLATFORM_TENANT_ID,
      userId: IdFactory.user(),
      role: 'platform_admin',
    };

    await engine.executeRun({
      ctx,
      sessionId,
      threadId: IdFactory.agentThread(),
      turnId: IdFactory.agentTurn(),
      fencingToken: 1,
      runId: IdFactory.agentRun(),
      agentCode: 'test_agent',
      userText: 'hello',
      collaboration: {
        delegation: {
          dispatchBatch: vi.fn(),
          extendParentDelegationDeadline: vi.fn(),
          deliverChildOutcome: vi.fn(),
        },
        handoff: { initiateHandoff: vi.fn() },
        depth: 0,
        parentThreadId: null,
      },
    });

    expect(buildMemorySummary).not.toHaveBeenCalled();
    expect(seenTools).not.toContain('delegate_to_agent');
    expect(seenTools).not.toContain('handoff_to_agent');
    expect(seenTools).not.toContain('connector_load');
  });

  it('validateCollaborationTarget 按 4 步顺序校验（防自调/白名单/启用发布/平台跳过商业套餐）', async () => {
    const platformCtx: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId: PLATFORM_TENANT_ID,
      userId: IdFactory.user(),
      role: 'platform_admin',
    };
    const commercialCtx: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId: IdFactory.tenant() as TenantId,
      userId: IdFactory.user(),
      role: 'tenant_owner',
    };
    const checkCommercialAccess = vi.fn().mockResolvedValue({ allowed: false, reason: '套餐未开通' });
    const presetResolver = {
      resolve: vi.fn(),
      exists: vi.fn(async (_ctx: TenantContext, code: string) => code !== 'disabled_agent'),
    };

    // 1. 防自调
    const selfRes = await validateCollaborationTarget({
      ctx: platformCtx,
      parentAgentCode: 'orchestrator',
      parentWhitelist: null,
      targetAgentCode: 'orchestrator',
      presetResolver,
      checkCommercialAccess,
    });
    expect(selfRes.allowed).toBe(false);

    // 2. 白名单拦截
    const wlRes = await validateCollaborationTarget({
      ctx: platformCtx,
      parentAgentCode: 'orchestrator',
      parentWhitelist: ['geo'],
      targetAgentCode: 'legal',
      presetResolver,
      checkCommercialAccess,
    });
    expect(wlRes.allowed).toBe(false);

    // 3. 目标已停用或无正式版
    const disabledRes = await validateCollaborationTarget({
      ctx: platformCtx,
      parentAgentCode: 'orchestrator',
      parentWhitelist: null,
      targetAgentCode: 'disabled_agent',
      presetResolver,
      checkCommercialAccess,
    });
    expect(disabledRes.allowed).toBe(false);

    // 4. 平台试跑跳过商业套餐检查
    const platformOk = await validateCollaborationTarget({
      ctx: platformCtx,
      parentAgentCode: 'orchestrator',
      parentWhitelist: ['geo'],
      targetAgentCode: 'geo',
      presetResolver,
      checkCommercialAccess,
    });
    expect(platformOk.allowed).toBe(true);
    expect(checkCommercialAccess).not.toHaveBeenCalled();

    // 5. 商业租户执行套餐检查
    const commercialDenied = await validateCollaborationTarget({
      ctx: commercialCtx,
      parentAgentCode: 'orchestrator',
      parentWhitelist: ['geo'],
      targetAgentCode: 'geo',
      presetResolver,
      checkCommercialAccess,
    });
    expect(commercialDenied).toEqual({ allowed: false, reason: '套餐未开通' });
  });
});
