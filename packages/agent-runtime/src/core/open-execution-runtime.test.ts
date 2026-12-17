import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  A2UI_PROTOCOL_VERSION,
  AppError,
  IdFactory,
  SurfaceIdSchema,
  createLogger,
  type A2UIV1Message,
  type FileId,
  type TenantContext,
} from '@lingshu/shared';
import { projectDisplayMessages } from './session-format.js';
import { createCoreToolPlane } from './tool-plane.js';
import type { LingshuSessionEvent, ToolSpec } from './types.js';

describe('open-execution runtime 投影回放与去重', () => {
  it('projectDisplayMessages 对同 surfaceId 的 web_sources 原位覆盖去重，并回放 card/state_updated 原地合并 mediaPatch', () => {
    const webSurfaceId = SurfaceIdSchema.parse('sfc_websources_turn_1');
    const mediaSurfaceId = SurfaceIdSchema.parse('sfc_media_hitl_1');
    const fileId = 'file_01hqabc12345' as FileId;

    const webCard1: A2UIV1Message = {
      version: A2UI_PROTOCOL_VERSION,
      updateComponents: {
        surfaceId: webSurfaceId,
        rootComponentId: 'web_sources_root',
        components: [
          {
            id: 'web_sources_root',
            component: 'web_sources',
            props: {
              items: [
                {
                  title: '来源一',
                  url: 'https://a.example.com',
                  siteName: '站点A',
                  snippet: '摘要A',
                },
              ],
              defaultExpanded: false,
            },
          },
        ],
      },
    };
    const webCard2: A2UIV1Message = {
      version: A2UI_PROTOCOL_VERSION,
      updateComponents: {
        surfaceId: webSurfaceId,
        rootComponentId: 'web_sources_root',
        components: [
          {
            id: 'web_sources_root',
            component: 'web_sources',
            props: {
              items: [
                {
                  title: '来源一',
                  url: 'https://a.example.com',
                  siteName: '站点A',
                  snippet: '摘要A',
                },
                {
                  title: '来源二',
                  url: 'https://b.example.com',
                  siteName: '站点B',
                  snippet: '摘要B',
                },
              ],
              defaultExpanded: false,
            },
          },
        ],
      },
    };
    const mediaConfirmCard: A2UIV1Message = {
      version: A2UI_PROTOCOL_VERSION,
      updateComponents: {
        surfaceId: mediaSurfaceId,
        rootComponentId: 'media_hitl_1',
        components: [
          {
            id: 'media_hitl_1',
            component: 'media_generation',
            props: {
              mediaKind: 'video',
              status: 'AWAITING_CONFIRM',
              approvalId: 'hitl_1',
              promptSummary: '探店短视频',
              canDecide: true,
              compliancePassed: true,
            },
          },
        ],
      },
    };

    const execId = IdFactory.agentLedgerEntry();
    const events: LingshuSessionEvent[] = [
      { type: 'user/message', seq: 1, time: 1000, data: { text: '查趋势并生成视频' } },
      { type: 'assistant/message', seq: 2, time: 1100, data: { text: '已检索并准备生成' } },
      { type: 'a2ui/surface', seq: 3, time: 1200, data: { message: webCard1 } },
      { type: 'a2ui/surface', seq: 4, time: 1300, data: { message: webCard2 } },
      { type: 'plugin:lingshu/hitl-suspended', seq: 5, time: 1400, data: { a2uiCard: mediaConfirmCard } },
      // L2 审批通过后回填 executionId 并切 GENERATING
      {
        type: 'card/state_updated',
        seq: 6,
        time: 1500,
        data: {
          cardKind: 'media_generation',
          refId: 'hitl_1',
          status: 'GENERATING',
          mediaPatch: { status: 'GENERATING', executionId: execId },
        },
      },
      // 终态回调按 executionId 原地切 COMPLETED
      {
        type: 'card/state_updated',
        seq: 7,
        time: 1600,
        data: {
          cardKind: 'media_generation',
          refId: execId,
          status: 'COMPLETED',
          mediaPatch: {
            status: 'COMPLETED',
            executionId: execId,
            chargedPoints: 80,
            outputAssets: [{ fileId, mimeType: 'video/mp4', durationSeconds: 5 }],
          },
        },
      },
    ];

    const projected = projectDisplayMessages(events);
    const assistantMsg = projected.find((m) => m.role === 'assistant')!;
    // web_sources 仅保留 1 张且包含合并后的 2 条来源
    const webSurfaces = (assistantMsg.a2uiSurfaces ?? []).filter(
      (s) => 'updateComponents' in s && s.updateComponents.components.some((c) => c.component === 'web_sources'),
    );
    expect(webSurfaces).toHaveLength(1);
    const webProps = (webSurfaces[0] as Extract<A2UIV1Message, { updateComponents: unknown }>).updateComponents
      .components[0]!.props as { items: unknown[] };
    expect(webProps.items).toHaveLength(2);

    // media_generation 原地收敛至 COMPLETED、保留 executionId 且 canDecide=false
    const mediaSurface = (assistantMsg.a2uiSurfaces ?? []).find(
      (s) => 'updateComponents' in s && s.updateComponents.components.some((c) => c.component === 'media_generation'),
    ) as Extract<A2UIV1Message, { updateComponents: unknown }>;
    const mediaProps = mediaSurface.updateComponents.components[0]!.props as Record<string, unknown>;
    expect(mediaProps['status']).toBe('COMPLETED');
    expect(mediaProps['executionId']).toBe(execId);
    expect(mediaProps['chargedPoints']).toBe(80);
    expect(mediaProps['canDecide']).toBe(false);
  });
});

function createMockTenantCtx(): TenantContext {
  return {
    tenantId: IdFactory.tenant(),
    userId: IdFactory.user(),
    role: 'OWNER',
    traceId: IdFactory.trace(),
    entitlements: {
      planCode: 'PRO',
      maxStores: 10,
      maxMembers: 20,
      maxMonthlyCredits: 5000,
    },
  } as unknown as TenantContext;
}

describe('createCoreToolPlane: 动态余额最前置预检、单轮频控与合规前置', () => {
  const logger = createLogger('test-open-exec-tool-plane', 'silent');

  it('Step ① resolveDynamicQuotaEstimate 余额不足时早于 Step ④ beforeHitlGuard 与 Step ⑥ HITL 拦截', async () => {
    const beforeHitlGuard = vi.fn(async () => {});
    const hitlEvaluate = vi.fn(async () => ({ decision: 'ALLOW' as const }));
    const executeFn = vi.fn(async () => ({ ok: true }));
    const preCheckQuota = vi.fn(async () => ({ allowed: true }));

    const videoSpec: ToolSpec = {
      name: 'media_generate_video',
      displayName: '生成视频',
      description: '测试视频生成',
      hitlLevel: 'L2_INLINE_CONFIRM',
      isWriteExternal: true,
      recoveryPolicy: 'IDEMPOTENT_REPLAY',
      parameters: z.object({ prompt: z.string() }),
      resolveDynamicQuotaEstimate: async () => ({
        available: true,
        estimatedPoints: 80,
        quotaBlocked: {
          blockReason: 'INSUFFICIENT_BALANCE',
          requiredPoints: 80,
          availablePoints: 10,
          message: '可用积分不足，本次预计需 80 点',
        },
      }),
      beforeHitlGuard,
      execute: executeFn,
    };

    const plane = createCoreToolPlane({
      tools: [videoSpec],
      hitlGate: { evaluateBeforeTool: hitlEvaluate },
      toolBillingGate: {
        preCheckQuota,
        holdCredits: vi.fn(),
        commitHold: vi.fn(),
        releaseHold: vi.fn(),
      },
      logger,
    });

    const outcome = await plane.executeTool({
      ctx: createMockTenantCtx(),
      sessionId: IdFactory.session(),
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      toolCallId: 'tc_video_1',
      toolName: 'media_generate_video',
      rawArgs: { prompt: '门店探店视频' },
      remainingRunCredits: 10,
      runSignal: new AbortController().signal,
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.errorCode).toBe('BILLING_INSUFFICIENT_CREDITS');
    expect(outcome.quotaBlocked?.requiredPoints).toBe(80);
    expect(beforeHitlGuard).not.toHaveBeenCalled();
    expect(hitlEvaluate).not.toHaveBeenCalled();
    expect(executeFn).not.toHaveBeenCalled();
  });

  it('Step ④ maxCallsPerTurn 达到单轮上限时直接拦截，不触发 HITL 与执行', async () => {
    const hitlEvaluate = vi.fn(async () => ({ decision: 'ALLOW' as const }));
    const executeFn = vi.fn(async () => ({ ok: true }));

    const webSpec: ToolSpec = {
      name: 'web_search',
      displayName: '联网搜索',
      description: '测试联网搜索',
      hitlLevel: 'L1_AUTO',
      isReadOnly: true,
      maxCallsPerTurn: 3,
      parameters: z.object({ query: z.string() }),
      execute: executeFn,
    };

    const plane = createCoreToolPlane({
      tools: [webSpec],
      hitlGate: { evaluateBeforeTool: hitlEvaluate },
      logger,
    });

    const outcome = await plane.executeTool({
      ctx: createMockTenantCtx(),
      sessionId: IdFactory.session(),
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      toolCallId: 'tc_web_4',
      toolName: 'web_search',
      rawArgs: { query: '第四次搜索' },
      turnToolCallCounts: new Map([['web_search', 3]]),
      runSignal: new AbortController().signal,
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.errorCode).toBe('TOOL_TURN_RATE_LIMITED');
    expect(outcome.output).toContain('3 次');
    expect(hitlEvaluate).not.toHaveBeenCalled();
    expect(executeFn).not.toHaveBeenCalled();
  });

  it('Step ④ beforeHitlGuard 合规阻断早于 Step ⑥ HITL 审批弹窗', async () => {
    const hitlEvaluate = vi.fn(async () => ({ decision: 'ALLOW' as const }));
    const executeFn = vi.fn(async () => ({ ok: true }));

    const videoSpec: ToolSpec = {
      name: 'media_generate_video',
      displayName: '生成视频',
      description: '测试合规前置',
      hitlLevel: 'L2_INLINE_CONFIRM',
      isWriteExternal: true,
      recoveryPolicy: 'IDEMPOTENT_REPLAY',
      parameters: z.object({ prompt: z.string() }),
      resolveDynamicQuotaEstimate: async () => ({ available: true, estimatedPoints: 50 }),
      beforeHitlGuard: async () => {
        throw AppError.of({
          code: 'COMPLIANCE_BLOCKED',
          httpStatus: 422,
          message: '提示词包含极限违禁词，已拦截',
        });
      },
      execute: executeFn,
    };

    const plane = createCoreToolPlane({
      tools: [videoSpec],
      hitlGate: { evaluateBeforeTool: hitlEvaluate },
      logger,
    });

    const outcome = await plane.executeTool({
      ctx: createMockTenantCtx(),
      sessionId: IdFactory.session(),
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      toolCallId: 'tc_video_compliance',
      toolName: 'media_generate_video',
      rawArgs: { prompt: '全网第一包治百病' },
      remainingRunCredits: 200,
      runSignal: new AbortController().signal,
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.errorCode).toBe('COMPLIANCE_BLOCKED');
    expect(hitlEvaluate).not.toHaveBeenCalled();
    expect(executeFn).not.toHaveBeenCalled();
  });
});
