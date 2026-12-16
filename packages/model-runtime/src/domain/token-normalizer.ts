import type { ModelWireProtocol } from '@lingshu/shared';

export interface NormalizedTokenUsage {
  /** 严格对齐 985 MeteringUsageInput (mode='LLM_TOKEN') 四维字段 */
  readonly inputUncachedTokens: number;
  readonly inputCachedTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  /** 独立观测子项：绝不二次加总到 outputTokens */
  readonly reasoningTokens: number;
}

export interface RawProviderUsage {
  readonly promptTokens?: number;
  readonly inputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly cacheCreationInputTokens?: number;
  readonly completionTokens?: number;
  readonly outputTokens?: number;
  readonly reasoningTokens?: number;
  /** 标记上游 completionTokens/outputTokens 是否已包含 reasoningTokens（OpenAI/DeepSeek/Gemini 为 true） */
  readonly outputIncludesReasoning?: boolean;
}

export const ZERO_TOKEN_USAGE: NormalizedTokenUsage = {
  inputUncachedTokens: 0,
  inputCachedTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
};

/**
 * BR-11：将 4 大协议原始 Token 用量无双算归一化为 985 四维字段 + 独立 reasoningTokens
 */
export function normalizeTokenUsage(
  protocol: ModelWireProtocol,
  raw: RawProviderUsage,
): NormalizedTokenUsage {
  const cached = Math.max(0, Math.trunc(raw.cachedInputTokens ?? 0));
  const cacheWrite = Math.max(0, Math.trunc(raw.cacheCreationInputTokens ?? 0));
  const reasoning = Math.max(0, Math.trunc(raw.reasoningTokens ?? 0));

  // Anthropic 的 input_tokens 本身是未命中缓存部分；OpenAI/DeepSeek/Gemini 的 prompt_tokens 包含 cached 部分
  const rawInput = Math.max(0, Math.trunc(raw.inputTokens ?? raw.promptTokens ?? 0));
  const inputUncachedTokens =
    protocol === 'anthropic_messages' ? rawInput : Math.max(0, rawInput - cached);

  const rawOutput = Math.max(0, Math.trunc(raw.outputTokens ?? raw.completionTokens ?? 0));
  const includesReasoning = raw.outputIncludesReasoning ?? true;
  const outputTokens = includesReasoning ? rawOutput : rawOutput + reasoning;

  return {
    inputUncachedTokens,
    inputCachedTokens: cached,
    cacheWriteTokens: cacheWrite,
    outputTokens,
    reasoningTokens: reasoning,
  };
}

/** 累加两次调用（如首次 + JSON L3 纠错）的四维 Token 用量 */
export function addTokenUsage(a: NormalizedTokenUsage, b: NormalizedTokenUsage): NormalizedTokenUsage {
  return {
    inputUncachedTokens: a.inputUncachedTokens + b.inputUncachedTokens,
    inputCachedTokens: a.inputCachedTokens + b.inputCachedTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    reasoningTokens: a.reasoningTokens + b.reasoningTokens,
  };
}

/** 流式中断错误上附带的可信用量字段名（仅内部约定，不序列化给外部） */
const ATTACHED_USAGE_KEY = 'providerUsage';

/** 是否为供应方已返回的可信用量（任一维度 > 0；全零视为未返回，不可据此扣费） */
export function isTrustedTokenUsage(usage: NormalizedTokenUsage): boolean {
  return (
    usage.inputUncachedTokens > 0 ||
    usage.inputCachedTokens > 0 ||
    usage.cacheWriteTokens > 0 ||
    usage.outputTokens > 0
  );
}

/**
 * 流式中断/截断/工具参数残缺抛错前，把供应方已回传的可信用量挂到错误上，
 * 供上层管线捕获后按实扣一次（BR-13：中断原因不改变价格）。
 */
export function attachStreamUsage(err: unknown, usage: NormalizedTokenUsage): unknown {
  if (!isTrustedTokenUsage(usage) || typeof err !== 'object' || err === null) return err;
  (err as Record<string, unknown>)[ATTACHED_USAGE_KEY] = usage;
  return err;
}

/** 读取错误上附带的可信用量；无则返回 null */
export function readAttachedStreamUsage(err: unknown): NormalizedTokenUsage | null {
  if (typeof err !== 'object' || err === null) return null;
  const v = (err as Record<string, unknown>)[ATTACHED_USAGE_KEY];
  if (typeof v !== 'object' || v === null) return null;
  const u = v as NormalizedTokenUsage;
  return typeof u.outputTokens === 'number' && isTrustedTokenUsage(u) ? u : null;
}
