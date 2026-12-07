import {
  AppError,
  DEFAULT_AUTO_TIER_RULES,
  PLATFORM_TENANT_ID,
  type ModelComplexityTier,
  type ModelResourcePool,
  type ModelTarget,
  type TenantContext,
  type TierDecisionSource,
} from '@lingshu/shared';
import type {
  CandidateResolutionPlan,
  ChatMessage,
  ChatToolDefinition,
  ResolvedModelCandidate,
} from '../types.js';
import type { ModelRuntimeSnapshot } from '../infra/config-cache.js';
import type { ModelCircuitBreaker } from '../infra/redis-circuit-breaker.js';
import {
  resolveComplexityTier,
  type ComplexityRouterPort,
} from '../domain/tier-router.js';
import {
  detectReasoningOnlyModel,
  mergeAndPruneParams,
} from '../domain/param-merger.js';

/** 估算输入字符数与是否包含视觉图像，供智能分级与预冻结使用 */
export function extractInputSignals(
  messages: readonly ChatMessage[],
  tools?: readonly ChatToolDefinition[],
  reasoningEffort?: 'low' | 'medium' | 'high',
): {
  readonly totalInputChars: number;
  readonly hasVisionContent: boolean;
  readonly toolCount: number;
  readonly hasReasoningEffort: boolean;
  readonly estimatedInputTokens: number;
} {
  let totalInputChars = 0;
  let hasVisionContent = false;
  for (const m of messages) {
    if (typeof m.content === 'string') {
      totalInputChars += m.content.length;
    } else {
      for (const p of m.content) {
        if (p.type === 'text') totalInputChars += p.text.length;
        else if (p.type === 'image') {
          hasVisionContent = true;
          totalInputChars += 512;
        }
      }
    }
  }
  const toolCount = tools?.length ?? 0;
  // 保守按每 2 字符 1 Token 估算输入，防止极短输入估出 0
  const estimatedInputTokens = Math.max(16, Math.ceil(totalInputChars / 2) + toolCount * 80);
  return {
    totalInputChars,
    hasVisionContent,
    toolCount,
    hasReasoningEffort: reasoningEffort !== undefined,
    estimatedInputTokens,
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
    readonly reasoningEffort?: 'low' | 'medium' | 'high';
  };
  readonly snapshot: ModelRuntimeSnapshot;
  readonly circuitBreaker: ModelCircuitBreaker;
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
    const candidates = await buildAvailableCandidates({
      modelKeys: rawKeys,
      snapshot: input.snapshot,
      circuitBreaker: input.circuitBreaker,
      cooldownSeconds: 60,
      profileDefaults: defaults,
      callerOverrides: input.callerOverrides,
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
  let candidates: ResolvedModelCandidate[] = [];

  if (profile.routingMode === 'fixed') {
    candidates = await buildAvailableCandidates({
      modelKeys: profile.fixedChainJson,
      snapshot: input.snapshot,
      circuitBreaker: input.circuitBreaker,
      cooldownSeconds,
      profileDefaults,
      callerOverrides: input.callerOverrides,
    });
  } else {
    // auto_tier 2 档智能分级
    const tierRes = await resolveComplexityTier(
      {
        explicitHint: input.target.complexityHint,
        totalInputChars: sig.totalInputChars,
        hasVisionContent: sig.hasVisionContent,
        toolCount: sig.toolCount,
        hasReasoningEffort: sig.hasReasoningEffort,
      },
      profile.autoTierRulesJson ?? DEFAULT_AUTO_TIER_RULES,
      input.customRouter,
    );
    resolvedTier = tierRes.tier;
    tierDecisionSource = tierRes.source;

    if (resolvedTier === 'fast') {
      candidates = await buildAvailableCandidates({
        modelKeys: profile.fastChainJson,
        snapshot: input.snapshot,
        circuitBreaker: input.circuitBreaker,
        cooldownSeconds,
        profileDefaults,
        callerOverrides: input.callerOverrides,
      });
      // BR-13：fast 档全部熔断时允许自动单向升档拼接 pro 档
      if (candidates.length === 0 && profile.proChainJson.length > 0) {
        candidates = await buildAvailableCandidates({
          modelKeys: profile.proChainJson,
          snapshot: input.snapshot,
          circuitBreaker: input.circuitBreaker,
          cooldownSeconds,
          profileDefaults,
          callerOverrides: input.callerOverrides,
        });
        if (candidates.length > 0) {
          resolvedTier = 'pro';
          tierDecisionSource = 'tier_escalation';
        }
      }
    } else {
      // BR-13：pro 档全部不可用时严禁静默降档至 fast
      candidates = await buildAvailableCandidates({
        modelKeys: profile.proChainJson,
        snapshot: input.snapshot,
        circuitBreaker: input.circuitBreaker,
        cooldownSeconds,
        profileDefaults,
        callerOverrides: input.callerOverrides,
      });
    }
  }

  if (candidates.length === 0) {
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
    totalTimeoutMs: candidates[0]!.mergedParams.totalTimeoutMs,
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
    candidates,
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
    readonly reasoningEffort?: 'low' | 'medium' | 'high';
  };
}): Promise<ResolvedModelCandidate[]> {
  const result: ResolvedModelCandidate[] = [];
  for (const modelKey of input.modelKeys) {
    const asset = input.snapshot.assetsByKey.get(modelKey);
    if (!asset) continue;
    const provider = input.snapshot.providersById.get(asset.providerId);
    if (!provider) continue;

    const allowed = await input.circuitBreaker.isAllowingTraffic(modelKey, input.cooldownSeconds);
    if (!allowed) continue;

    const mergedParams = mergeAndPruneParams({
      protocol: provider.protocol,
      capabilities: asset.capabilities,
      isReasoningOnlyModel: detectReasoningOnlyModel(asset.providerModelId),
      profileDefaults: input.profileDefaults,
      callerOverrides: input.callerOverrides,
      modelMaxOutputTokens: asset.maxOutputTokens,
    });

    result.push({
      modelKey: asset.modelKey,
      providerModelId: asset.providerModelId,
      capabilities: asset.capabilities,
      maxOutputTokens: asset.maxOutputTokens,
      provider,
      mergedParams,
    });
  }
  return result;
}
