import { randomUUID } from 'node:crypto';
import {
  PLATFORM_TENANT_ID,
  SYSTEM_ROUTING_PROFILE_KEYS,
  type Logger,
  type TenantContext,
  type TraceId,
} from '@lingshu/shared';
import type { JevChoiceRequest, JevChoiceResult } from '../types.js';
import type { ComplexityRouterPort } from './tier-router.js';

type ComplexityOptionKey = 'fast' | 'pro';

const COMPLEXITY_CHOICE_OPTIONS = [
  { key: 'fast', label: '极速模型', description: '简单问答、常规改写、单步明确工具查询' },
  { key: 'pro', label: '旗舰模型', description: '复杂推理、多步规划、深度分析或复杂代码与策略创作' },
] as const;

/**
 * 955 基于 959 jev.default 的可选语义复杂度分流器（FR-04 / BR-05）：
 * - 强制以 PLATFORM_TENANT_ID 发起调用，触发 COST_ONLY 结算，绝不扣商家积分；
 * - 硬超时受 AbortSignal.timeout(timeoutMs) 控制（默认 800ms）；
 * - 未绑定、熔断、超时或异常一律静默降级至 fast 并标记 custom_router_fallback。
 */
export function createJevComplexityRouter(deps: {
  readonly logger: Logger;
  readonly isJevProfileBound: () => Promise<boolean>;
  readonly invokeJevChoice: (
    ctx: TenantContext,
    req: JevChoiceRequest<ComplexityOptionKey>,
  ) => Promise<Pick<JevChoiceResult<ComplexityOptionKey>, 'winnerKey'>>;
}): ComplexityRouterPort {
  return {
    async classify(signals, timeoutMs) {
      try {
        if (!(await deps.isJevProfileBound())) {
          return {
            tier: 'fast',
            source: 'custom_router_fallback',
            reason: 'jev.default 策略未绑定可用模型，静默降级至极速档',
          };
        }
      } catch (err) {
        deps.logger.warn({ err, profileKey: signals.profileKey }, 'jev_complexity_router_check_bound_failed');
        return {
          tier: 'fast',
          source: 'custom_router_fallback',
          reason: '检查 jev.default 绑定状态失败，静默降级至极速档',
        };
      }

      const snippet = (signals.latestUserPromptSnippet ?? '').trim().slice(0, 600);
      if (!snippet) {
        return { tier: 'fast', source: 'custom_router', reason: '无文本摘要，默认极速档' };
      }

      const traceId = (signals.traceId ?? `jev-tier-${randomUUID()}`) as TraceId;
      const platformCtx: TenantContext = {
        tenantId: PLATFORM_TENANT_ID,
        userId: 'system:jev-router' as TenantContext['userId'],
        role: 'platform_admin',
        traceId,
      };
      const prompt =
        `判断以下商家对话请求是否需要旗舰推理模型（pro），还是极速模型（fast）即可胜任。\n` +
        `参考信息：工具数=${signals.toolCount}，输入字数=${signals.totalInputChars}。\n` +
        `用户输入：${snippet}`;

      try {
        const res = await deps.invokeJevChoice(platformCtx, {
          target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.JEV_DEFAULT },
          idempotencyKey: `jev-tier:${traceId}:${randomUUID()}`,
          prompt,
          options: COMPLEXITY_CHOICE_OPTIONS,
          signal: AbortSignal.timeout(timeoutMs),
        });
        const tier = res.winnerKey === 'pro' ? 'pro' : 'fast';
        return { tier, source: 'custom_router', reason: `JEV 语义分流判定 ${tier}` };
      } catch (err) {
        deps.logger.warn(
          { err, timeoutMs, profileKey: signals.profileKey, traceId },
          'jev_complexity_router_fallback_to_fast',
        );
        return {
          tier: 'fast',
          source: 'custom_router_fallback',
          reason: 'JEV 语义分流超时或异常，静默降级至极速档',
        };
      }
    },
  };
}
