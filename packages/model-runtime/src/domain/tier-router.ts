import {
  SYSTEM_ROUTING_PROFILE_KEYS,
  type AutoTierRules,
  type ModelComplexityTier,
  type TraceId,
} from '@lingshu/shared';

export interface ComplexitySignals {
  readonly explicitHint?: ModelComplexityTier;
  /** 仅统计本轮最新用户消息正文字符数（剔除 System Prompt、工具定义与历史消息） */
  readonly latestUserMessageChars: number;
  /** 955 最新用户消息摘要（最多 600 字符），供可选 JEV 语义分流使用 */
  readonly latestUserPromptSnippet?: string;
  /** 955 当前策略 Key、是否内部仅成本调用与父链路 traceId，用于自循环防护与追踪 */
  readonly profileKey?: string;
  readonly isInternalCostOnly?: boolean;
  readonly traceId?: TraceId;
}

export interface ComplexityRouterResult {
  readonly tier: ModelComplexityTier;
  readonly source: 'custom_router' | 'custom_router_fallback';
  readonly reason: string;
}

export interface ComplexityRouterPort {
  classify(
    signals: ComplexitySignals,
    timeoutMs: number,
  ): Promise<ComplexityRouterResult | ModelComplexityTier | null>;
}

export interface TierResolution {
  readonly tier: ModelComplexityTier;
  readonly source: 'explicit_hint' | 'rule_engine' | 'custom_router' | 'custom_router_fallback';
  readonly reason: string;
  readonly tierDecisionLatencyMs?: number;
}

/**
 * 双档智能分级判定（方案 A）：
 * 优先级：显式 complexityHint -> 本轮用户正文长度阈值 -> 可选 JEV 语义分流 -> 默认 fast
 * （PRO_NATIVE 模态升档与快链不支持思考时的深度思考硬升档由 candidate-planner 在此前统一判定）
 */
export async function resolveComplexityTier(
  signals: ComplexitySignals,
  rules: AutoTierRules,
  customRouter?: ComplexityRouterPort,
): Promise<TierResolution> {
  if (signals.explicitHint) {
    return { tier: signals.explicitHint, source: 'explicit_hint', reason: '调用方显式指定档位' };
  }
  if (signals.latestUserMessageChars >= rules.inputCharThreshold) {
    return {
      tier: 'pro',
      source: 'rule_engine',
      reason: `本轮用户正文长度(${signals.latestUserMessageChars})超过极速档阈值`,
    };
  }

  // 955 BR-05：仅当策略显式开启 enableJevRouter 且非 jev.default / 内部 COST_ONLY 调用时执行语义分流
  const canInvokeJevRouter =
    Boolean(rules.enableJevRouter) &&
    Boolean(customRouter) &&
    signals.profileKey !== SYSTEM_ROUTING_PROFILE_KEYS.JEV_DEFAULT &&
    !signals.isInternalCostOnly;

  if (canInvokeJevRouter && customRouter) {
    const timeoutMs = rules.jevTimeoutMs ?? 800;
    const startedAt = Date.now();
    try {
      const custom = await customRouter.classify(signals, timeoutMs);
      const tierDecisionLatencyMs = Date.now() - startedAt;
      if (typeof custom === 'string') {
        return {
          tier: custom,
          source: 'custom_router',
          reason: '扩展路由器判定',
          tierDecisionLatencyMs,
        };
      }
      if (custom) {
        return {
          tier: custom.tier,
          source: custom.source,
          reason: custom.reason,
          tierDecisionLatencyMs,
        };
      }
    } catch {
      return {
        tier: 'fast',
        source: 'custom_router_fallback',
        reason: '语义分流路由器执行异常，静默降级至极速档',
        tierDecisionLatencyMs: Date.now() - startedAt,
      };
    }
  }

  return { tier: 'fast', source: 'rule_engine', reason: '轻量请求命中极速省钱档' };
}
