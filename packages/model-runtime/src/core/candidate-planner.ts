import {
  AppError,
  DEFAULT_AUTO_TIER_RULES,
  DEFAULT_KB_INGEST_PLAN_CONCURRENCY,
  DEFAULT_MEDIA_ASYNC_PLAN_CONCURRENCY,
  PLATFORM_TENANT_ID,
  type EmbeddingModelConfig,
  type LlmModelConfig,
  type ModelCapability,
  type ModelComplexityTier,
  type ModelResourcePool,
  type ModelTarget,
  type ModelTrafficLane,
  type PlanCode,
  type TenantContext,
  type TierDecisionSource,
} from '@lingshu/shared';
import type { ModelAssetRow, ModelRoutingProfileRow } from '@lingshu/db';
import type {
  CandidateResolutionPlan,
  ChatMessage,
  ChatToolDefinition,
  RateLimitConfig,
  ResolvedModelCandidate,
} from '../types.js';
import type { ModelRuntimeSnapshot } from '../infra/config-cache.js';
import type { ModelCircuitBreaker } from '../infra/redis-circuit-breaker.js';
import type { ModelStickyStore } from '../infra/redis-sticky-store.js';
import { decideCanaryLane } from '../domain/canary-router.js';
import {
  resolveComplexityTier,
  type ComplexityRouterPort,
} from '../domain/tier-router.js';
import {
  mergeAndPruneParams,
} from '../domain/param-merger.js';
import {
  resolveEffectiveThinkingIntent,
  type EffectiveThinkingIntent,
} from '../domain/thinking-params.js';
import { resolveEffectiveProviderEndpoint } from '../protocols/presets.js';

/** 估算输入字符数与多模态内容信号（图像/音频/视频/文档），供智能分级与预冻结使用 */
export function extractInputSignals(
  messages: readonly ChatMessage[],
  tools?: readonly ChatToolDefinition[],
  reasoningEffort?: 'low' | 'medium' | 'high',
): {
  readonly totalInputChars: number;
  readonly hasVisionContent: boolean;
  readonly hasAudioContent: boolean;
  readonly hasVideoContent: boolean;
  readonly hasFileContent: boolean;
  readonly toolCount: number;
  readonly hasReasoningEffort: boolean;
  readonly estimatedInputTokens: number;
  /** 955 最新用户消息文本摘要（最多 600 字），供 JEV 语义复杂度分流使用 */
  readonly latestUserPromptSnippet: string;
} {
  let totalInputChars = 0;
  let hasVisionContent = false;
  let hasAudioContent = false;
  let hasVideoContent = false;
  let hasFileContent = false;
  let latestUserPromptSnippet = '';
  for (const m of messages) {
    let msgText = '';
    if (typeof m.content === 'string') {
      totalInputChars += m.content.length;
      msgText = m.content;
    } else {
      for (const p of m.content) {
        if (p.type === 'text') {
          totalInputChars += p.text.length;
          msgText += (msgText ? ' ' : '') + p.text;
        } else if (p.type === 'image') {
          hasVisionContent = true;
          totalInputChars += 512;
        } else if (p.type === 'audio') {
          hasAudioContent = true;
          totalInputChars += 1024;
        } else if (p.type === 'video') {
          hasVideoContent = true;
          totalInputChars += 2048;
        } else if (p.type === 'file') {
          hasFileContent = true;
          totalInputChars += 1024;
        }
      }
    }
    if (m.role === 'user' && msgText.trim()) {
      latestUserPromptSnippet = msgText.trim().slice(0, 600);
    }
  }
  const toolCount = tools?.length ?? 0;
  // 保守按每 2 字符 1 Token 估算输入，防止极短输入估出 0
  const estimatedInputTokens = Math.max(16, Math.ceil(totalInputChars / 2) + toolCount * 80);
  return {
    totalInputChars,
    hasVisionContent,
    hasAudioContent,
    hasVideoContent,
    hasFileContent,
    toolCount,
    hasReasoningEffort: reasoningEffort !== undefined,
    estimatedInputTokens,
    latestUserPromptSnippet,
  };
}

/** 根据租户身份、套餐权益与策略覆写决定限流隔离池 */
export function resolveResourcePool(
  ctx: TenantContext,
  poolOverride?: ModelResourcePool | null,
): ModelResourcePool {
  if (ctx.tenantId === PLATFORM_TENANT_ID) return 'platform';
  if (poolOverride) return poolOverride;
  const plan = ctx.entitlements?.planCode;
  if (plan === 'PRO' || plan === 'ENTERPRISE') return 'priority';
  return 'standard';
}

/**
 * BR-13：先定模型后 Hold；支持 fixed / auto_tier，fast 全熔断自动单向升档 pro，pro 全熔断直接抛 MODEL_CIRCUIT_OPEN
 */
export async function resolveCandidatePlan(input: {
  readonly ctx: TenantContext;
  readonly target: ModelTarget;
  readonly messages: readonly ChatMessage[];
  readonly tools?: readonly ChatToolDefinition[];
  readonly callerOverrides?: {
    readonly maxOutputTokens?: number;
    readonly timeoutMs?: number;
    readonly temperature?: number;
    readonly topP?: number;
    readonly enableThinking?: boolean;
    readonly reasoningEffort?: 'low' | 'medium' | 'high';
  };
  readonly hasOutputSchema?: boolean;
  /** 955 会话亲和键（上游 agent-runtime 传入 sessionId，供粘滞路由与灰度分桶使用） */
  readonly affinityKey?: string;
  readonly snapshot: ModelRuntimeSnapshot;
  readonly circuitBreaker: ModelCircuitBreaker;
  readonly stickyStore?: ModelStickyStore;
  readonly customRouter?: ComplexityRouterPort;
}): Promise<CandidateResolutionPlan> {
  const sig = extractInputSignals(
    input.messages,
    input.tools,
    input.callerOverrides?.reasoningEffort,
  );

  // 模式 A：指定具体模型调用（深度思考模型单次默认放宽至 90s，总预算 150s，仍受底座硬顶约束）
  if (input.target.mode === 'model') {
    const rawKeys = [input.target.modelKey, ...(input.target.fallbackModelKeys ?? [])];
    const defaults = { maxOutputTokens: 4096, attemptTimeoutMs: 90_000, totalTimeoutMs: 150_000 };
    const effectiveThinking = resolveEffectiveThinkingIntent({
      enableThinking: input.callerOverrides?.enableThinking,
      reasoningEffort: input.callerOverrides?.reasoningEffort,
    });
    const candidates = await buildAvailableCandidates({
      modelKeys: rawKeys,
      snapshot: input.snapshot,
      circuitBreaker: input.circuitBreaker,
      cooldownSeconds: 60,
      profileDefaults: defaults,
      callerOverrides: input.callerOverrides,
      effectiveThinking,
    });
    if (candidates.length === 0) {
      const existsAny = rawKeys.some((k) => input.snapshot.assetsByKey.has(k));
      throw AppError.of({
        code: existsAny ? 'MODEL_CIRCUIT_OPEN' : 'MODEL_NOT_FOUND',
        httpStatus: existsAny ? 503 : 404,
        message: existsAny ? '目标模型通道当前处于熔断保护期，请稍后重试' : `未找到可用模型 ${input.target.modelKey}`,
        retryable: existsAny,
      });
    }
    return {
      callMode: 'model',
      profileKey: null,
      routingMode: null,
      resolvedTier: null,
      tierDecisionSource: 'direct_model',
      pool: resolveResourcePool(input.ctx, null),
      totalTimeoutMs: candidates[0]!.mergedParams.totalTimeoutMs,
      estimatedInputTokens: sig.estimatedInputTokens,
      rateLimits: { maxConcurrency: 5, rpmLimit: 60, tpmLimit: 200_000 },
      circuitPolicy: { failureThreshold: 5, cooldownSeconds: 60 },
      trafficLane: 'primary',
      stickyHit: null,
      stickyConfig: null,
      canaryModelKey: null,
      tierDecisionLatencyMs: null,
      candidates,
    };
  }

  // 模式 B：按路由策略调用
  const profile = input.snapshot.profilesByKey.get(input.target.profileKey);
  if (!profile) {
    throw AppError.of({
      code: 'MODEL_PROFILE_NOT_FOUND',
      httpStatus: 404,
      message: `未找到生效的路由策略：${input.target.profileKey}`,
    });
  }

  const profileDefaults = {
    maxOutputTokens: profile.defaultMaxOutputTokens,
    attemptTimeoutMs: profile.attemptTimeoutMs,
    totalTimeoutMs: profile.totalTimeoutMs,
  };
  const cooldownSeconds = profile.circuitCooldownSeconds;
  const pool = resolveResourcePool(input.ctx, profile.poolOverride);

  let resolvedTier: ModelComplexityTier | null = null;
  let tierDecisionSource: TierDecisionSource = 'fixed';
  let tierDecisionLatencyMs: number | null = null;
  let candidates: ResolvedModelCandidate[] = [];

  const effectiveThinking = resolveEffectiveThinkingIntent({
    thinkingPolicy: profile.thinkingPolicy,
    enableThinking: input.callerOverrides?.enableThinking,
    reasoningEffort: input.callerOverrides?.reasoningEffort,
  });

  if (profile.routingMode === 'fixed') {
    candidates = await buildAvailableCandidates({
      modelKeys: profile.fixedChainJson,
      snapshot: input.snapshot,
      circuitBreaker: input.circuitBreaker,
      cooldownSeconds,
      profileDefaults,
      callerOverrides: input.callerOverrides,
      effectiveThinking,
    });
  } else {
    // auto_tier 2 档智能分级 + 963 proRequiredCapabilities & 思考分档强一致硬触发
    const proHardCaps = new Set<ModelCapability>(profile.proRequiredCapabilities ?? []);
    const needsProByCapability =
      (input.hasOutputSchema && proHardCaps.has('structured')) ||
      (sig.toolCount > 0 && proHardCaps.has('tool_use')) ||
      (sig.hasVisionContent && proHardCaps.has('vision')) ||
      (sig.hasAudioContent && proHardCaps.has('audio_in')) ||
      (sig.hasVideoContent && proHardCaps.has('video_in')) ||
      (sig.hasFileContent && proHardCaps.has('file_in')) ||
      (effectiveThinking === 'on' && proHardCaps.has('reasoning'));

    const fastHasNonThinking = profile.fastChainJson.some(
      (k) => input.snapshot.assetsByKey.get(k)?.thinkingMode === 'none',
    );
    const needsProByThinking =
      profile.thinkingPolicy === 'user_controlled' && effectiveThinking === 'on' && fastHasNonThinking;

    if (needsProByCapability || needsProByThinking) {
      resolvedTier = 'pro';
      tierDecisionSource = 'rule_engine';
    } else {
      const tierRes = await resolveComplexityTier(
        {
          explicitHint: input.target.complexityHint,
          totalInputChars: sig.totalInputChars,
          hasVisionContent: sig.hasVisionContent,
          toolCount: sig.toolCount,
          hasReasoningEffort: sig.hasReasoningEffort || effectiveThinking === 'on',
          latestUserPromptSnippet: sig.latestUserPromptSnippet,
          profileKey: profile.profileKey,
          isInternalCostOnly: input.ctx.tenantId === PLATFORM_TENANT_ID,
          traceId: input.ctx.traceId,
        },
        profile.autoTierRulesJson ?? DEFAULT_AUTO_TIER_RULES,
        input.customRouter,
      );
      resolvedTier = tierRes.tier;
      tierDecisionSource = tierRes.source;
      tierDecisionLatencyMs = tierRes.tierDecisionLatencyMs ?? null;
    }

    if (resolvedTier === 'fast') {
      candidates = await buildAvailableCandidates({
        modelKeys: profile.fastChainJson,
        snapshot: input.snapshot,
        circuitBreaker: input.circuitBreaker,
        cooldownSeconds,
        profileDefaults,
        callerOverrides: input.callerOverrides,
        effectiveThinking,
      });
      // BR-13 / 963：fast 档全部熔断时，仅当 pro 链不违反当前 effectiveThinking='off'（无 always_on）才允许单向升档
      const proViolatesOffThinking =
        effectiveThinking === 'off' &&
        profile.proChainJson.some((k) => input.snapshot.assetsByKey.get(k)?.thinkingMode === 'always_on');
      if (candidates.length === 0 && profile.proChainJson.length > 0 && !proViolatesOffThinking) {
        candidates = await buildAvailableCandidates({
          modelKeys: profile.proChainJson,
          snapshot: input.snapshot,
          circuitBreaker: input.circuitBreaker,
          cooldownSeconds,
          profileDefaults,
          callerOverrides: input.callerOverrides,
          effectiveThinking,
        });
        if (candidates.length > 0) {
          resolvedTier = 'pro';
          tierDecisionSource = 'tier_escalation';
        }
      }
    } else {
      // BR-13 / 963：pro 档全部不可用时严禁静默降档至 fast
      candidates = await buildAvailableCandidates({
        modelKeys: profile.proChainJson,
        snapshot: input.snapshot,
        circuitBreaker: input.circuitBreaker,
        cooldownSeconds,
        profileDefaults,
        callerOverrides: input.callerOverrides,
        effectiveThinking,
      });
    }
  }

  // 955 FR-01 & FR-02：先判定 Canary 灰度分流（灰度优先于粘滞），未命中灰度再走主链会话粘滞
  const effectiveTier: 'fixed' | 'fast' | 'pro' =
    profile.routingMode === 'fixed' ? 'fixed' : (resolvedTier ?? 'fast');

  const canaryDecision = decideCanaryLane({
    tenantId: input.ctx.tenantId,
    profileKey: profile.profileKey,
    tier: effectiveTier,
    affinityKey: input.affinityKey,
    canaryConfig: profile.canaryConfigJson,
  });

  let finalCandidates = candidates;
  let trafficLane: ModelTrafficLane = 'primary';
  let stickyHit: boolean | null = null;
  let canaryModelKey: string | null = null;
  let stickyConfig: CandidateResolutionPlan['stickyConfig'] = null;

  if (canaryDecision.lane === 'canary' && canaryDecision.canaryModelKey) {
    trafficLane = 'canary';
    canaryModelKey = canaryDecision.canaryModelKey;
    const canaryCandidates = await buildAvailableCandidates({
      modelKeys: [canaryDecision.canaryModelKey],
      snapshot: input.snapshot,
      circuitBreaker: input.circuitBreaker,
      cooldownSeconds,
      profileDefaults,
      callerOverrides: input.callerOverrides,
      effectiveThinking,
    });
    const dedupedPrimary = candidates.filter((c) => c.modelKey !== canaryDecision.canaryModelKey);
    finalCandidates = [...canaryCandidates, ...dedupedPrimary];
    // 灰度泳道不参与粘滞（stickyHit 恒为 null）
  } else if (profile.stickyTtlSeconds > 0 && input.affinityKey && input.stickyStore) {
    stickyConfig = {
      tenantId: input.ctx.tenantId,
      profileKey: profile.profileKey,
      tier: effectiveTier,
      affinityKey: input.affinityKey,
      ttlSeconds: profile.stickyTtlSeconds,
    };
    const stickyKey = await input.stickyStore.getStickyModel({
      tenantId: input.ctx.tenantId,
      profileKey: profile.profileKey,
      tier: effectiveTier,
      affinityKey: input.affinityKey,
    });
    const hitIndex = stickyKey ? candidates.findIndex((c) => c.modelKey === stickyKey) : -1;
    if (hitIndex >= 0) {
      stickyHit = true;
      finalCandidates = [
        candidates[hitIndex]!,
        ...candidates.slice(0, hitIndex),
        ...candidates.slice(hitIndex + 1),
      ];
    } else {
      stickyHit = false;
    }
  }

  if (finalCandidates.length === 0) {
    throw AppError.of({
      code: 'MODEL_CIRCUIT_OPEN',
      httpStatus: 503,
      message: `路由策略 ${profile.displayName} 当前无可用模型通道（全部熔断或未配置可用模型）`,
      retryable: true,
    });
  }

  return {
    callMode: 'profile',
    profileKey: profile.profileKey,
    routingMode: profile.routingMode,
    resolvedTier,
    tierDecisionSource,
    pool,
    totalTimeoutMs: finalCandidates[0]!.mergedParams.totalTimeoutMs,
    estimatedInputTokens: sig.estimatedInputTokens,
    rateLimits: {
      maxConcurrency: profile.tenantMaxConcurrency,
      rpmLimit: profile.tenantRpmLimit,
      tpmLimit: profile.tenantTpmLimit,
    },
    circuitPolicy: {
      failureThreshold: profile.circuitFailureThreshold,
      cooldownSeconds,
    },
    trafficLane,
    stickyHit,
    stickyConfig,
    canaryModelKey,
    tierDecisionLatencyMs,
    candidates: finalCandidates,
  };
}

/** 978 V4-04 兼容：从 asset.configJson 安全提取 maxOutputTokens（llm 缺省兜底 8192，非 llm 为 0） */
export function extractAssetMaxOutputTokens(asset: ModelAssetRow): number {
  if (asset.modelType !== 'llm') return 0;
  const cfg = asset.configJson as Partial<LlmModelConfig> | null | undefined;
  return typeof cfg?.maxOutputTokens === 'number' && cfg.maxOutputTokens > 0 ? cfg.maxOutputTokens : 8_192;
}

/**
 * BR-07：按资源池与订阅套餐分档计算有效限流配置
 * 优先级（kb_ingest 池）：企业版定制权益覆写 > 路由策略 planConcurrencyJson[planCode] > 默认分档表
 */
export function resolveEffectiveRateLimits(
  ctx: TenantContext,
  profile: ModelRoutingProfileRow | null,
  pool: ModelResourcePool,
): RateLimitConfig {
  const baseConcurrency = profile?.tenantMaxConcurrency ?? 5;
  const rpmLimit = profile?.tenantRpmLimit ?? 60;
  const tpmLimit = profile?.tenantTpmLimit ?? 200_000;

  if (pool !== 'kb_ingest' && pool !== 'media_async') {
    return { maxConcurrency: baseConcurrency, rpmLimit, tpmLimit };
  }

  const planCode: PlanCode = ctx.entitlements?.planCode ?? 'TRIAL';
  const rawEnterpriseCap =
    pool === 'kb_ingest'
      ? ctx.entitlements?.kbIngestConcurrency
      : ctx.entitlements?.mediaAsyncConcurrency;
  const customEnterpriseCap =
    planCode === 'ENTERPRISE' && typeof rawEnterpriseCap === 'number' && rawEnterpriseCap >= 1
      ? rawEnterpriseCap
      : undefined;

  const profilePlanCap = profile?.planConcurrencyJson?.[planCode];
  const defaultMap =
    pool === 'kb_ingest' ? DEFAULT_KB_INGEST_PLAN_CONCURRENCY : DEFAULT_MEDIA_ASYNC_PLAN_CONCURRENCY;
  const maxConcurrency =
    customEnterpriseCap ??
    profilePlanCap ??
    defaultMap[planCode] ??
    baseConcurrency;

  return { maxConcurrency, rpmLimit, tpmLimit };
}

/**
 * 多模态策略没有对话复杂度分档。
 * 固定主备只读主备链；智能分级按极速档、专业档、主备链的顺序去重拼接，
 * 避免向量化等策略把模型只配在极速档时被当成“未配置”。
 */
export function collectModalityProfileModelKeys(profile: {
  readonly routingMode: 'fixed' | 'auto_tier';
  readonly fixedChainJson: readonly string[];
  readonly fastChainJson: readonly string[];
  readonly proChainJson: readonly string[];
}): readonly string[] {
  if (profile.routingMode === 'fixed') return profile.fixedChainJson;
  const keys: string[] = [];
  for (const key of [...profile.fastChainJson, ...profile.proChainJson, ...profile.fixedChainJson]) {
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

/** 978/977 多模态能力候选规划（embedding / rerank / ocr / moderation / image_gen / video_gen / asr / tts 共用） */
export async function resolveModalityCandidatePlan(input: {
  readonly ctx: TenantContext;
  readonly target: ModelTarget;
  readonly requiredCapability:
    | 'embedding'
    | 'rerank'
    | 'ocr'
    | 'moderation'
    | 'image_gen'
    | 'image_edit'
    | 'video_gen'
    | 'asr'
    | 'tts';
  readonly expectedEmbeddingDimensions?: number;
  readonly forcePool?: ModelResourcePool;
  /** BR-10：同步短语音快捷入口自动将 media_async 降级映射至实时池（standard/priority），避免被长视频阻塞 */
  readonly preferRealtimePoolForSync?: boolean;
  readonly snapshot: ModelRuntimeSnapshot;
  readonly circuitBreaker: ModelCircuitBreaker;
}): Promise<CandidateResolutionPlan & { readonly resolvedEmbeddingDimensions?: number }> {
  let profile: ModelRoutingProfileRow | null = null;
  let rawKeys: readonly string[] = [];
  let pool: ModelResourcePool;
  let profileDefaults = { maxOutputTokens: 0, attemptTimeoutMs: 60_000, totalTimeoutMs: 120_000 };
  let cooldownSeconds = 60;
  let failureThreshold = 5;

  if (input.target.mode === 'model') {
    rawKeys = [input.target.modelKey, ...(input.target.fallbackModelKeys ?? [])];
    pool = resolveResourcePool(input.ctx, input.forcePool ?? null);
  } else {
    profile = input.snapshot.profilesByKey.get(input.target.profileKey) ?? null;
    if (!profile) {
      throw AppError.of({
        code: 'MODEL_PROFILE_NOT_FOUND',
        httpStatus: 404,
        message: `未找到生效的路由策略：${input.target.profileKey}`,
      });
    }
    rawKeys = collectModalityProfileModelKeys(profile);
    const rawPool = resolveResourcePool(input.ctx, input.forcePool ?? profile.poolOverride);
    pool =
      input.preferRealtimePoolForSync && rawPool === 'media_async'
        ? resolveResourcePool(input.ctx, null)
        : rawPool;
    profileDefaults = {
      maxOutputTokens: profile.defaultMaxOutputTokens,
      attemptTimeoutMs: profile.attemptTimeoutMs,
      totalTimeoutMs: profile.totalTimeoutMs,
    };
    cooldownSeconds = profile.circuitCooldownSeconds;
    failureThreshold = profile.circuitFailureThreshold;
  }

  const allCandidates = await buildAvailableCandidates({
    modelKeys: rawKeys,
    snapshot: input.snapshot,
    circuitBreaker: input.circuitBreaker,
    cooldownSeconds,
    profileDefaults,
    requiredCapability: input.requiredCapability,
  });

  if (allCandidates.length === 0) {
    const existsAny = rawKeys.some((k) => input.snapshot.assetsByKey.has(k));
    throw AppError.of({
      code: existsAny ? 'MODEL_CIRCUIT_OPEN' : 'MODEL_NOT_FOUND',
      httpStatus: existsAny ? 503 : 404,
      message: existsAny
        ? '当前无可用模型通道（处于熔断保护期或缺少所需能力）'
        : `未找到可用模型或路由策略未配置候选模型`,
      retryable: existsAny,
    });
  }

  let resolvedEmbeddingDimensions: number | undefined;
  let filteredCandidates = allCandidates;
  if (input.requiredCapability === 'embedding') {
    const firstCfg = allCandidates[0]!.configJson as Partial<EmbeddingModelConfig> | undefined;
    resolvedEmbeddingDimensions =
      input.expectedEmbeddingDimensions ??
      profile?.embeddingDimensions ??
      firstCfg?.defaultDimensions ??
      1024;

    if (
      profile?.embeddingDimensions &&
      input.expectedEmbeddingDimensions &&
      input.expectedEmbeddingDimensions !== profile.embeddingDimensions
    ) {
      throw AppError.of({
        code: 'MODEL_EMBEDDING_DIMENSION_MISMATCH',
        httpStatus: 422,
        message: `请求向量维度（${input.expectedEmbeddingDimensions}）与策略绑定固定维度（${profile.embeddingDimensions}）不一致`,
      });
    }

    filteredCandidates = allCandidates.filter((c) => {
      const cfg = c.configJson as Partial<EmbeddingModelConfig> | undefined;
      const supported = cfg?.supportedDimensions ?? (cfg?.defaultDimensions ? [cfg.defaultDimensions] : []);
      return supported.length === 0 || supported.includes(resolvedEmbeddingDimensions!);
    });
    if (filteredCandidates.length === 0) {
      throw AppError.of({
        code: 'MODEL_EMBEDDING_DIMENSION_MISMATCH',
        httpStatus: 422,
        message: `候选向量模型均不支持目标维度 ${resolvedEmbeddingDimensions}`,
      });
    }
  }

  const rateLimits = resolveEffectiveRateLimits(input.ctx, profile, pool);
  return {
    callMode: input.target.mode,
    profileKey: profile?.profileKey ?? null,
    routingMode: profile?.routingMode ?? null,
    resolvedTier: null,
    tierDecisionSource:
      input.target.mode === 'model' ? 'direct_model' : profile?.routingMode === 'auto_tier' ? 'rule_engine' : 'fixed',
    pool,
    totalTimeoutMs: filteredCandidates[0]!.mergedParams.totalTimeoutMs,
    estimatedInputTokens: 64,
    rateLimits,
    circuitPolicy: { failureThreshold, cooldownSeconds },
    enableOutputModeration: profile?.enableOutputModeration ?? false,
    allowVoiceFallback: profile?.allowVoiceFallback ?? false,
    trafficLane: 'primary',
    stickyHit: null,
    stickyConfig: null,
    canaryModelKey: null,
    tierDecisionLatencyMs: null,
    candidates: filteredCandidates,
    resolvedEmbeddingDimensions,
  };
}

async function buildAvailableCandidates(input: {
  readonly modelKeys: readonly string[];
  readonly snapshot: ModelRuntimeSnapshot;
  readonly circuitBreaker: ModelCircuitBreaker;
  readonly cooldownSeconds: number;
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
    readonly enableThinking?: boolean;
    readonly reasoningEffort?: 'low' | 'medium' | 'high';
  };
  readonly effectiveThinking?: EffectiveThinkingIntent;
  readonly requiredCapability?: ModelCapability;
}): Promise<ResolvedModelCandidate[]> {
  const result: ResolvedModelCandidate[] = [];
  for (const modelKey of input.modelKeys) {
    const asset = input.snapshot.assetsByKey.get(modelKey);
    if (!asset) continue;
    if (input.requiredCapability && !asset.capabilities.includes(input.requiredCapability)) continue;
    const account = input.snapshot.providersById.get(asset.providerId);
    if (!account) continue;

    let provider;
    try {
      provider = resolveEffectiveProviderEndpoint(account, asset.modelType, asset.protocolOverride);
    } catch {
      continue;
    }

    const allowed = await input.circuitBreaker.isAllowingTraffic(modelKey, input.cooldownSeconds);
    if (!allowed) continue;

    const modelMaxOutputTokens = extractAssetMaxOutputTokens(asset);
    const mergedParams = mergeAndPruneParams({
      protocol: provider.protocol,
      capabilities: asset.capabilities,
      thinkingMode: asset.thinkingMode,
      effectiveThinking: input.effectiveThinking,
      profileDefaults: input.profileDefaults,
      callerOverrides: input.callerOverrides,
      modelMaxOutputTokens: Math.max(1, modelMaxOutputTokens || 4_096),
    });

    result.push({
      modelKey: asset.modelKey,
      providerModelId: asset.providerModelId,
      modelType: asset.modelType,
      thinkingMode: asset.thinkingMode,
      capabilities: asset.capabilities,
      configJson: asset.configJson,
      maxOutputTokens: modelMaxOutputTokens,
      provider,
      mergedParams,
    });
  }
  return result;
}
