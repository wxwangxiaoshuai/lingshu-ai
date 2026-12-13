import type { ModelCapability, ModelWireProtocol, ThinkingMode } from '@lingshu/shared';
import type { EffectiveThinkingIntent } from './thinking-params.js';

export const RUNTIME_HARD_CAPS = {
  maxOutputTokens: 1_000_000,
  minOutputTokensForHoldFloor: 128,
  attemptTimeoutMs: 120_000,
  totalTimeoutMs: 180_000,
} as const;

export interface MergedParams {
  readonly maxOutputTokens: number;
  readonly attemptTimeoutMs: number;
  readonly totalTimeoutMs: number;
  readonly temperature?: number;
  readonly topP?: number;
  readonly reasoningEffort?: 'low' | 'medium' | 'high';
  readonly thinkingMode: ThinkingMode;
  readonly effectiveThinking: EffectiveThinkingIntent;
  readonly prunedParams: readonly string[];
}

/**
 * BR-12：参数三层合并（策略默认 -> 调用方覆写 -> 底座硬顶）与协议不兼容参数自动静默裁剪
 * 963：以资产真实 thinkingMode === 'always_on' 替代旧正则猜测函数 detectReasoningOnlyModel
 */
export function mergeAndPruneParams(input: {
  readonly protocol: ModelWireProtocol;
  readonly capabilities: readonly ModelCapability[];
  readonly thinkingMode: ThinkingMode;
  readonly effectiveThinking?: EffectiveThinkingIntent;
  readonly profileDefaults: {
    readonly maxOutputTokens: number;
    readonly attemptTimeoutMs: number;
    readonly totalTimeoutMs: number;
  };
  readonly callerOverrides?: {
    readonly maxOutputTokens?: number;
    readonly timeoutMs?: number;
    readonly temperature?: number;
    readonly topP?: number;
    readonly reasoningEffort?: 'low' | 'medium' | 'high';
  };
  readonly modelMaxOutputTokens: number;
}): MergedParams {
  const prunedParams: string[] = [];
  const hardMaxOut = Math.min(RUNTIME_HARD_CAPS.maxOutputTokens, input.modelMaxOutputTokens);
  const requestedOut = input.callerOverrides?.maxOutputTokens ?? input.profileDefaults.maxOutputTokens;
  const maxOutputTokens = Math.max(1, Math.min(requestedOut, hardMaxOut));

  // timeoutMs 仅允许缩短，禁止突破策略默认或底座硬顶
  const maxAttemptTimeout = Math.min(input.profileDefaults.attemptTimeoutMs, RUNTIME_HARD_CAPS.attemptTimeoutMs);
  const attemptTimeoutMs =
    input.callerOverrides?.timeoutMs !== undefined
      ? Math.max(1_000, Math.min(input.callerOverrides.timeoutMs, maxAttemptTimeout))
      : maxAttemptTimeout;
  const totalTimeoutMs = Math.min(
    Math.max(attemptTimeoutMs, input.profileDefaults.totalTimeoutMs),
    RUNTIME_HARD_CAPS.totalTimeoutMs,
  );

  let temperature = input.callerOverrides?.temperature;
  let topP = input.callerOverrides?.topP;
  let reasoningEffort = input.callerOverrides?.reasoningEffort;

  // 始终开启思考的纯推理模型不支持 temperature / topP，静默裁剪防止上游 400
  if (input.thinkingMode === 'always_on') {
    if (temperature !== undefined) {
      temperature = undefined;
      prunedParams.push('temperature');
    }
    if (topP !== undefined) {
      topP = undefined;
      prunedParams.push('topP');
    }
  }
  // Anthropic Messages 协议不允许同时传入 temperature 与 topP，优先保留 temperature
  if (input.protocol === 'anthropic_messages' && temperature !== undefined && topP !== undefined) {
    topP = undefined;
    prunedParams.push('topP');
  }
  if (!input.capabilities.includes('reasoning') && reasoningEffort !== undefined) {
    reasoningEffort = undefined;
    prunedParams.push('reasoningEffort');
  }

  return {
    maxOutputTokens,
    attemptTimeoutMs,
    totalTimeoutMs,
    temperature,
    topP,
    reasoningEffort,
    thinkingMode: input.thinkingMode,
    effectiveThinking: input.effectiveThinking ?? 'inherit',
    prunedParams,
  };
}
