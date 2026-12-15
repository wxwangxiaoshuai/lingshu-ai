import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_AUTO_TIER_RULES,
  PLATFORM_TENANT_ID,
  SYSTEM_ROUTING_PROFILE_KEYS,
  createLogger,
  type TraceId,
} from '@lingshu/shared';
import { createJevComplexityRouter } from './jev-complexity-router.js';
import { resolveComplexityTier } from './tier-router.js';

describe('jev-complexity-router & tier-router (AC-04)', () => {
  const logger = createLogger('test:jev-router');

  it('upgradeOnToolsMinCount=0 关闭工具数硬升档并交由 JEV 语义分流判定 fast/pro', async () => {
    const invokeJevChoice = vi.fn(async (ctx, req) => {
      expect(ctx.tenantId).toBe(PLATFORM_TENANT_ID);
      expect(ctx.traceId).toBe('trace-parent-1');
      expect(req.target).toEqual({ mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.JEV_DEFAULT });
      return { winnerKey: 'fast' as const };
    });
    const router = createJevComplexityRouter({
      logger,
      isJevProfileBound: async () => true,
      invokeJevChoice,
    });

    const res = await resolveComplexityTier(
      {
        totalInputChars: 120,
        hasVisionContent: false,
        toolCount: 5,
        hasReasoningEffort: false,
        latestUserPromptSnippet: '你好，帮我查一下今天天气',
        profileKey: 'chat.default',
        traceId: 'trace-parent-1' as TraceId,
      },
      { ...DEFAULT_AUTO_TIER_RULES, upgradeOnToolsMinCount: 0, enableJevRouter: true, jevTimeoutMs: 800 },
      router,
    );

    expect(res.tier).toBe('fast');
    expect(res.source).toBe('custom_router');
    expect(typeof res.tierDecisionLatencyMs).toBe('number');
    expect(invokeJevChoice).toHaveBeenCalledTimes(1);
  });

  it('jev.default 未绑定或超时异常时静默降级至 fast 并标记 custom_router_fallback', async () => {
    const unboundRouter = createJevComplexityRouter({
      logger,
      isJevProfileBound: async () => false,
      invokeJevChoice: vi.fn(),
    });
    const r1 = await resolveComplexityTier(
      {
        totalInputChars: 50,
        hasVisionContent: false,
        toolCount: 0,
        hasReasoningEffort: false,
        latestUserPromptSnippet: '简单问候',
        profileKey: 'chat.default',
      },
      { ...DEFAULT_AUTO_TIER_RULES, enableJevRouter: true },
      unboundRouter,
    );
    expect(r1.tier).toBe('fast');
    expect(r1.source).toBe('custom_router_fallback');

    const timeoutRouter = createJevComplexityRouter({
      logger,
      isJevProfileBound: async () => true,
      invokeJevChoice: async (_ctx, req) => {
        await new Promise((_res, rej) => {
          req.signal?.addEventListener('abort', () => rej(new DOMException('timeout', 'TimeoutError')));
        });
        return { winnerKey: 'pro' };
      },
    });
    const r2 = await resolveComplexityTier(
      {
        totalInputChars: 50,
        hasVisionContent: false,
        toolCount: 0,
        hasReasoningEffort: false,
        latestUserPromptSnippet: '需要深度分析',
        profileKey: 'chat.default',
      },
      { ...DEFAULT_AUTO_TIER_RULES, enableJevRouter: true, jevTimeoutMs: 50 },
      timeoutRouter,
    );
    expect(r2.tier).toBe('fast');
    expect(r2.source).toBe('custom_router_fallback');
    expect((r2.tierDecisionLatencyMs ?? 0) >= 40).toBe(true);
  });

  it('jev.default 自身或 isInternalCostOnly 调用严禁递归触发 JEV 语义分流', async () => {
    const classify = vi.fn();
    const r1 = await resolveComplexityTier(
      {
        totalInputChars: 50,
        hasVisionContent: false,
        toolCount: 0,
        hasReasoningEffort: false,
        profileKey: SYSTEM_ROUTING_PROFILE_KEYS.JEV_DEFAULT,
      },
      { ...DEFAULT_AUTO_TIER_RULES, enableJevRouter: true },
      { classify },
    );
    expect(r1.source).toBe('rule_engine');
    expect(classify).not.toHaveBeenCalled();

    const r2 = await resolveComplexityTier(
      {
        totalInputChars: 50,
        hasVisionContent: false,
        toolCount: 0,
        hasReasoningEffort: false,
        profileKey: 'chat.default',
        isInternalCostOnly: true,
      },
      { ...DEFAULT_AUTO_TIER_RULES, enableJevRouter: true },
      { classify },
    );
    expect(r2.source).toBe('rule_engine');
    expect(classify).not.toHaveBeenCalled();
  });
});
