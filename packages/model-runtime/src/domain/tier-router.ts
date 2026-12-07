import type { AutoTierRules, ModelComplexityTier } from '@lingshu/shared';

export interface ComplexitySignals {
  readonly explicitHint?: ModelComplexityTier;
  readonly totalInputChars: number;
  readonly hasVisionContent: boolean;
  readonly toolCount: number;
  readonly hasReasoningEffort: boolean;
}

export interface ComplexityRouterPort {
  classify(signals: ComplexitySignals): Promise<ModelComplexityTier | null>;
}

export interface TierResolution {
  readonly tier: ModelComplexityTier;
  readonly source: 'explicit_hint' | 'rule_engine' | 'custom_router';
  readonly reason: string;
}

/**
 * BR-13：2 档智能分级判定
 * 优先级：调用方显式 complexityHint -> 毫秒级确定性规则引擎 -> 可插拔 ComplexityRouterPort -> 默认 fast
 */
export async function resolveComplexityTier(
  signals: ComplexitySignals,
  rules: AutoTierRules,
  customRouter?: ComplexityRouterPort,
): Promise<TierResolution> {
  if (signals.explicitHint) {
    return { tier: signals.explicitHint, source: 'explicit_hint', reason: '调用方显式指定档位' };
  }
  if (rules.upgradeOnVision && signals.hasVisionContent) {
    return { tier: 'pro', source: 'rule_engine', reason: '请求包含视觉图像内容' };
  }
  if (rules.upgradeOnReasoning && signals.hasReasoningEffort) {
    return { tier: 'pro', source: 'rule_engine', reason: '请求启用深度思考模式' };
  }
  if (signals.toolCount >= rules.upgradeOnToolsMinCount) {
    return { tier: 'pro', source: 'rule_engine', reason: `工具数量(${signals.toolCount})达到旗舰档阈值` };
  }
  if (signals.totalInputChars >= rules.inputCharThreshold) {
    return { tier: 'pro', source: 'rule_engine', reason: `输入长度(${signals.totalInputChars})超过极速档阈值` };
  }
  if (customRouter) {
    const custom = await customRouter.classify(signals);
    if (custom) {
      return { tier: custom, source: 'custom_router', reason: '扩展路由器判定' };
    }
  }
  return { tier: 'fast', source: 'rule_engine', reason: '轻量请求命中极速省钱档' };
}
