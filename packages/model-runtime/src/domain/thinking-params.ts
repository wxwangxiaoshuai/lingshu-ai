import type { ModelProviderPreset, ModelWireProtocol, ThinkingMode, ThinkingPolicy } from '@lingshu/shared';

export type EffectiveThinkingIntent = 'on' | 'off' | 'inherit';

/**
 * 解析最终深度思考意图：
 * - off 策略强制关闭
 * - always_on 策略强制开启
 * - user_controlled 按请求 enableThinking 或 reasoningEffort 决定 on/off（缺省 off）
 */
export function resolveEffectiveThinkingIntent(input: {
  readonly thinkingPolicy?: ThinkingPolicy;
  readonly enableThinking?: boolean;
  readonly reasoningEffort?: 'low' | 'medium' | 'high';
}): EffectiveThinkingIntent {
  if (input.thinkingPolicy === 'off') return 'off';
  if (input.thinkingPolicy === 'always_on') return 'on';
  if (input.thinkingPolicy === 'user_controlled') {
    if (input.enableThinking === true || (input.enableThinking === undefined && input.reasoningEffort !== undefined)) {
      return 'on';
    }
    return 'off';
  }
  if (input.enableThinking === true) return 'on';
  if (input.enableThinking === false) return 'off';
  if (input.reasoningEffort !== undefined) return 'on';
  return 'inherit';
}

/**
 * BR-04：按厂商与协议生成精确透传的深度思考控制参数（供 openai-compat-driver 注入请求体）
 */
export function buildOpenAiCompatThinkingBodyFields(input: {
  readonly preset: ModelProviderPreset;
  readonly thinkingMode: ThinkingMode;
  readonly effectiveThinking: EffectiveThinkingIntent;
  readonly reasoningEffort?: 'low' | 'medium' | 'high';
}): Record<string, unknown> {
  if (input.thinkingMode !== 'toggleable' || input.effectiveThinking === 'inherit') {
    if (input.thinkingMode === 'always_on' && input.reasoningEffort) {
      return { reasoning_effort: input.reasoningEffort };
    }
    return {};
  }

  // 智谱 GLM 与火山方舟采用 { thinking: { type: 'enabled' | 'disabled' } }
  if (input.preset === 'zhipu_glm' || input.preset === 'volcengine_ark') {
    return {
      thinking: { type: input.effectiveThinking === 'on' ? 'enabled' : 'disabled' },
      ...(input.effectiveThinking === 'on' && input.reasoningEffort
        ? { reasoning_effort: input.reasoningEffort }
        : {}),
    };
  }

  // 千问 / DeepSeek / 月之暗面 / 通用 OpenAI 兼容采用 enable_thinking
  return {
    enable_thinking: input.effectiveThinking === 'on',
    ...(input.effectiveThinking === 'on' && input.reasoningEffort
      ? { reasoning_effort: input.reasoningEffort }
      : {}),
  };
}

/**
 * BR-04：Vercel AI SDK v4 驱动（openai_responses / anthropic_messages / google_gemini）思考透传映射
 */
export function buildVercelThinkingProviderOptions(input: {
  readonly protocol: ModelWireProtocol;
  readonly thinkingMode: ThinkingMode;
  readonly effectiveThinking: EffectiveThinkingIntent;
  readonly reasoningEffort?: 'low' | 'medium' | 'high';
}): Record<string, Record<string, unknown>> | undefined {
  if (input.thinkingMode === 'none' || input.effectiveThinking === 'inherit') return undefined;
  // BR-05：PRO_NATIVE 升档命中 always_on 强链模型且用户关思考时，严禁下发关闭思考参数
  if (input.thinkingMode === 'always_on' && input.effectiveThinking === 'off') return undefined;

  if (input.protocol === 'openai_responses') {
    const effort = input.effectiveThinking === 'off' ? 'low' : (input.reasoningEffort ?? 'medium');
    return { openai: { reasoningEffort: effort } };
  }
  if (input.protocol === 'anthropic_messages') {
    if (input.effectiveThinking === 'off') {
      return { anthropic: { thinking: { type: 'disabled' } } };
    }
    const budgetTokens = input.reasoningEffort === 'high' ? 8192 : input.reasoningEffort === 'low' ? 2048 : 4096;
    return { anthropic: { thinking: { type: 'enabled', budgetTokens } } };
  }
  if (input.protocol === 'google_gemini') {
    if (input.effectiveThinking === 'off') {
      return { google: { thinkingConfig: { thinkingBudget: 0 } } };
    }
    const thinkingBudget = input.reasoningEffort === 'high' ? 8192 : input.reasoningEffort === 'low' ? 1024 : 4096;
    return { google: { thinkingConfig: { thinkingBudget } } };
  }
  return undefined;
}
