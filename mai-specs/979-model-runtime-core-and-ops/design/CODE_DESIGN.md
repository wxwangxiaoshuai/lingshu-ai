# 979 全模态模型执行底座与运营台 v1 — 供评审的代码设计（CODE_DESIGN）

> 返回主文：[技术方案主文档](TECH_DESIGN.md) | 需求真源：[PRD](../spec/PRD.md) | 状态：设计示意（尚未写入生产源码，未运行测试）

本附录承载 Feature 979 核心架构、领域不变量、高风险并发/计费/熔断链路与关键契约的代码骨架及代表性逻辑，供架构与研发评审质量与边界正确性。外围 CRUD 样板（路由解析、普通 DTO 透传）已省略，所有核心分支均完整展开。

---

## 模块一：共享契约与常量变更（`packages/shared`）

**涉及文件**：
- 修改：`packages/shared/src/ids.ts`、`packages/shared/src/errors.ts`、`packages/shared/src/permissions.ts`、`packages/shared/src/tenant.ts`、`packages/shared/src/jobs.ts`
- 新增：`packages/shared/src/model-runtime.ts`

**变更语义**：
1. 一步到位将 `PLATFORM_AUDIT_TENANT_ID` 重命名为 `PLATFORM_TENANT_ID = 'tn_platform' as TenantId`（不留兼容别名）。
2. 新增 4 个 Branded ID（`mprv_`、`mmod_`、`mprf_`、`minv_`）、8 个 `MODEL_*` 错误码、2 个管理端权限码（`admin.model_gateway.read`、`admin.model_gateway.manage`）以及模型网关枚举/Zod Schema。
3. 新增 1 项 981 守护任务 `model.invocation-body-purge`（清理 >30 天脱敏正文、归档删除 >180 天记录）。

**设计示意（`packages/shared/src/model-runtime.ts`）**：

```ts
// [设计示意 — 未落盘] packages/shared/src/model-runtime.ts
import { z } from 'zod';

export const MODEL_WIRE_PROTOCOLS = [
  'openai_responses',
  'openai_chat',
  'anthropic_messages',
  'google_gemini',
] as const;
export const ModelWireProtocolSchema = z.enum(MODEL_WIRE_PROTOCOLS);
export type ModelWireProtocol = z.infer<typeof ModelWireProtocolSchema>;

export const MODEL_PROVIDER_PRESETS = [
  'deepseek',
  'aliyun_bailian',
  'volcengine_ark',
  'moonshot_kimi',
  'zhipu_glm',
  'custom',
] as const;
export const ModelProviderPresetSchema = z.enum(MODEL_PROVIDER_PRESETS);
export type ModelProviderPreset = z.infer<typeof ModelProviderPresetSchema>;

export const MODEL_CAPABILITIES = [
  'chat',
  'reasoning',
  'vision',
  'tool_use',
  'structured',
  'logprobs',
] as const;
export const ModelCapabilitySchema = z.enum(MODEL_CAPABILITIES);
export type ModelCapability = z.infer<typeof ModelCapabilitySchema>;

export const RoutingProfileTypeSchema = z.enum(['system', 'custom']);
export type RoutingProfileType = z.infer<typeof RoutingProfileTypeSchema>;

export const RoutingModeSchema = z.enum(['fixed', 'auto_tier']);
export type RoutingMode = z.infer<typeof RoutingModeSchema>;

export const ModelComplexityTierSchema = z.enum(['fast', 'pro']);
export type ModelComplexityTier = z.infer<typeof ModelComplexityTierSchema>;

export const ModelResourcePoolSchema = z.enum(['standard', 'priority', 'platform']);
export type ModelResourcePool = z.infer<typeof ModelResourcePoolSchema>;

export const CircuitBreakerStateSchema = z.enum(['closed', 'open', 'half_open']);
export type CircuitBreakerState = z.infer<typeof CircuitBreakerStateSchema>;

/** BR-01：providerCode / modelSlug 仅限小写字母、数字、下划线、连字符；modelKey 总长 <= 64（对齐 985 METER_KEY_PATTERN） */
export const MODEL_SEGMENT_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const MODEL_KEY_PATTERN = /^llm\.[a-z0-9][a-z0-9_-]*\.[a-z0-9][a-z0-9_-]*$/;

export function sanitizeModelSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 48);
}

export function buildModelKey(providerCode: string, modelSlug: string): string {
  const key = `llm.${providerCode}.${modelSlug}`;
  if (key.length > 64 || !MODEL_KEY_PATTERN.test(key)) {
    throw new RangeError(`modelKey "${key}" 不符合 llm.<providerCode>.<modelSlug> 且 <= 64 字符规范`);
  }
  return key;
}

/** 2 档智能分级确定性规则配置 */
export const AutoTierRulesSchema = z.object({
  inputCharThreshold: z.number().int().min(200).max(200_000).default(4000),
  upgradeOnVision: z.boolean().default(true),
  upgradeOnToolsMinCount: z.number().int().min(1).max(32).default(3),
  upgradeOnReasoning: z.boolean().default(true),
});
export type AutoTierRules = z.infer<typeof AutoTierRulesSchema>;

/** 互斥调用目标：按路由策略 或 指定具体模型 */
export const ModelTargetSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('profile'),
    profileKey: z.string().trim().min(1).max(64),
    complexityHint: ModelComplexityTierSchema.optional(),
  }),
  z.object({
    mode: z.literal('model'),
    modelKey: z.string().regex(MODEL_KEY_PATTERN),
    fallbackModelKeys: z.array(z.string().regex(MODEL_KEY_PATTERN)).max(4).optional(),
  }),
]);
export type ModelTarget = z.infer<typeof ModelTargetSchema>;
```

**审查关注点**：
- `sanitizeModelSlug` + `buildModelKey` 是否保证 `modelKey` 100% 落入 985 `METER_KEY_PATTERN`（`/^[a-z0-9][a-z0-9._-]{1,63}$/`）且创建后不可变？是。
- 业务模块与 `packages/shared` 中是否将 `MODEL_*` 8 个错误码统一注册到 `ErrorCode` 并通过 `AppError.of(...)` 构造？是。

---

## 模块二：核心领域纯函数（`packages/model-runtime/src/domain/`）

**涉及文件（新增，零 I/O 纯函数，100% 可单元测试）**：
- `packages/model-runtime/src/domain/tier-router.ts` — 2 档智能分级判定
- `packages/model-runtime/src/domain/param-merger.ts` — 参数三层合并与协议裁剪
- `packages/model-runtime/src/domain/token-normalizer.ts` — 985 四维 Token 归一化
- `packages/model-runtime/src/domain/json-repair.ts` — JSON L1/L2 修复器
- `packages/model-runtime/src/domain/jev-calibrator.ts` — Logprobs 概率校准与降级封顶
- `packages/model-runtime/src/domain/redactor.ts` — 观测正文敏感信息脱敏器
- `packages/model-runtime/src/domain/error-classifier.ts` — 上游错误分类（可重试/熔断 vs 不可重试）

### 2.1 2 档智能分级与参数三层合并

```ts
// [设计示意 — 未落盘] packages/model-runtime/src/domain/tier-router.ts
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

/** BR-13：显式 complexityHint -> 毫秒级规则引擎 -> 可插拔 ComplexityRouterPort */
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
```

```ts
// [设计示意 — 未落盘] packages/model-runtime/src/domain/param-merger.ts
import type { ModelCapability, ModelWireProtocol } from '@lingshu/shared';

export const RUNTIME_HARD_CAPS = {
  maxOutputTokens: 32_768,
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
  readonly prunedParams: readonly string[];
}

/** BR-12：策略默认 -> 调用方覆写 -> 底座硬顶；静默裁剪协议/推理模型不兼容参数 */
export function mergeAndPruneParams(input: {
  readonly protocol: ModelWireProtocol;
  readonly capabilities: readonly ModelCapability[];
  readonly isReasoningOnlyModel: boolean;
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

  // timeoutMs 仅允许缩短，禁止突破策略或底座硬顶
  const maxAttemptTimeout = Math.min(input.profileDefaults.attemptTimeoutMs, RUNTIME_HARD_CAPS.attemptTimeoutMs);
  const attemptTimeoutMs =
    input.callerOverrides?.timeoutMs !== undefined
      ? Math.max(1_000, Math.min(input.callerOverrides.timeoutMs, maxAttemptTimeout))
      : maxAttemptTimeout;
  const totalTimeoutMs = Math.min(
    input.profileDefaults.totalTimeoutMs,
    RUNTIME_HARD_CAPS.totalTimeoutMs,
  );

  let temperature = input.callerOverrides?.temperature;
  let topP = input.callerOverrides?.topP;
  let reasoningEffort = input.callerOverrides?.reasoningEffort;

  // 推理模型（如 o1/deepseek-reasoner）不支持 temperature / topP，静默裁剪
  if (input.isReasoningOnlyModel) {
    if (temperature !== undefined) {
      temperature = undefined;
      prunedParams.push('temperature');
    }
    if (topP !== undefined) {
      topP = undefined;
      prunedParams.push('topP');
    }
  }
  // Anthropic 不允许同时传 temperature 与 topP，优先保留 temperature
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
    prunedParams,
  };
}
```

### 2.2 985 四维 Token 归一化（BR-11）与 Jev 校准器（BR-07）

```ts
// [设计示意 — 未落盘] packages/model-runtime/src/domain/token-normalizer.ts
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
  /** 标记上游 completionTokens 是否已包含 reasoningTokens（OpenAI/DeepSeek/Gemini 为 true） */
  readonly outputIncludesReasoning?: boolean;
}

export function normalizeTokenUsage(
  protocol: ModelWireProtocol,
  raw: RawProviderUsage,
): NormalizedTokenUsage {
  const cached = Math.max(0, Math.trunc(raw.cachedInputTokens ?? 0));
  const cacheWrite = Math.max(0, Math.trunc(raw.cacheCreationInputTokens ?? 0));
  const reasoning = Math.max(0, Math.trunc(raw.reasoningTokens ?? 0));

  // Anthropic 的 input_tokens 本身就是未命中缓存部分；OpenAI/DeepSeek/Gemini 的 prompt_tokens 包含 cached 部分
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
```

```ts
// [设计示意 — 未落盘] packages/model-runtime/src/domain/jev-calibrator.ts
export const JEV_UNCALIBRATED_MAX_CONFIDENCE_BPS = 8_000;

export interface CalibratedDistribution {
  readonly probabilities: Record<string, number>; // key -> bps (sum = 10000)
  readonly winnerKey: string;
  readonly confidenceBps: number;
  readonly calibrated: true;
}

/**
 * 基于首个决策 Token 的 topLogprobs 执行 softmax 归一化与温度校准（BR-07）。
 * 将候选标签映射为单字符字母 ID（'A', 'B', ...）以避免多 Token 拆分偏差。
 */
export function calibrateFromLogprobs(
  labelToLetter: ReadonlyMap<string, string>,
  topLogprobs: ReadonlyArray<{ readonly token: string; readonly logprob: number }>,
  temperature = 1.0,
): CalibratedDistribution | null {
  const letterToLabel = new Map<string, string>();
  for (const [label, letter] of labelToLetter) {
    letterToLabel.set(letter.toUpperCase(), label);
  }

  const matchedLogprobs = new Map<string, number>();
  for (const item of topLogprobs) {
    const cleaned = item.token.trim().toUpperCase();
    const label = letterToLabel.get(cleaned);
    if (label && !matchedLogprobs.has(label)) {
      matchedLogprobs.set(label, item.logprob);
    }
  }
  if (matchedLogprobs.size === 0) return null;

  // 缺失候选给予极小对数概率下界，防止数值溢出
  const floorLogprob = Math.min(...matchedLogprobs.values()) - 10;
  const scaled = new Map<string, number>();
  let maxScaled = -Infinity;
  for (const label of labelToLetter.keys()) {
    const lp = (matchedLogprobs.get(label) ?? floorLogprob) / Math.max(0.1, temperature);
    scaled.set(label, lp);
    if (lp > maxScaled) maxScaled = lp;
  }

  let expSum = 0;
  const exps = new Map<string, number>();
  for (const [label, val] of scaled) {
    const e = Math.exp(val - maxScaled);
    exps.set(label, e);
    expSum += e;
  }

  const probabilities: Record<string, number> = {};
  let winnerKey = '';
  let maxBps = -1;
  let assignedSum = 0;
  const labels = [...labelToLetter.keys()];
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i]!;
    const bps =
      i === labels.length - 1
        ? Math.max(0, 10_000 - assignedSum)
        : Math.round(((exps.get(label) ?? 0) / expSum) * 10_000);
    probabilities[label] = bps;
    assignedSum += bps;
    if (bps > maxBps) {
      maxBps = bps;
      winnerKey = label;
    }
  }

  return {
    probabilities,
    winnerKey,
    confidenceBps: Math.min(10_000, Math.max(0, maxBps)),
    calibrated: true,
  };
}

/** 无 logprobs 降级时强制封顶 <= 8000 bps 并标记 calibrated: false */
export function capUncalibratedConfidence(rawBps: number): number {
  return Math.max(0, Math.min(JEV_UNCALIBRATED_MAX_CONFIDENCE_BPS, Math.trunc(rawBps)));
}
```

---

## 模块三：6 层可靠性治理编排与跨模型换 Hold（`packages/model-runtime/src/core/`）

**涉及文件（新增）**：
- `packages/model-runtime/src/core/runtime-pipeline.ts` — 统一执行引擎（`chat.invoke` / `chat.stream` / `jev.*` 共用）
- `packages/model-runtime/src/infra/redis-rate-limiter.ts` — 三池隔离 + 租户 RPM/TPM/并发 ZSET 原子 Lua
- `packages/model-runtime/src/infra/redis-circuit-breaker.ts` — 分布式熔断器（`closed`/`open`/`half_open`）
- `packages/model-runtime/src/infra/config-cache.ts` — PG + Redis 版本号驱动的短 TTL 只读 L1 热缓存

**核心执行编排示意（重点审查：先分级后 Hold、跨模型切换 `forceCancel: true` + 子幂等键、余额不足立即终止、`try/finally` 并发槽与 Hold 清理、观测弱依赖异步落库）**：

```ts
// [设计示意 — 未落盘] packages/model-runtime/src/core/runtime-pipeline.ts
import {
  AppError,
  IdFactory,
  PLATFORM_TENANT_ID,
  type ModelComplexityTier,
  type ModelResourcePool,
  type ModelTarget,
  type TenantContext,
} from '@lingshu/shared';

export interface ModelBillingPort {
  /**
   * 复用 985 pricingService.getActiveMeterByKey（Redis 缓存）一次性返回生效状态与 freeOnFailure 策略，
   * 对齐真实 MeteringService.estimateAndHold 不返回 freeOnFailure 的签名事实（F-01）。
   */
  getActiveMeterPolicy(meterKey: string): Promise<{ readonly active: boolean; readonly freeOnFailure: boolean }>;

  estimateAndHold(ctx: TenantContext, input: {
    readonly meterKey: string;
    readonly idempotencyKey: string;
    readonly estimatedInputTokens: number;
    readonly estimatedOutputTokens: number;
    readonly bizRefId?: string;
  }): Promise<{ readonly holdId: string }>;

  settleCommit(ctx: TenantContext, input: {
    readonly holdId: string;
    readonly inputUncachedTokens: number;
    readonly inputCachedTokens: number;
    readonly cacheWriteTokens: number;
    readonly outputTokens: number;
  }): Promise<{ readonly ledgerId?: string; readonly actualPoints: number; readonly costCnyMicros: number }>;

  releaseHold(ctx: TenantContext, input: {
    readonly holdId: string;
    readonly failureReason: string;
    readonly forceCancel: boolean;
  }): Promise<void>;

  /**
   * 供 tn_platform COST_ONLY 模式计算真实采购成本（F-02）：
   * 仅匹配 985 ACTIVE 规则并复用 @lingshu/billing calculateUsageMetering；DRAFT/DISABLED 或未配价返回 null。
   */
  calculatePlatformCost(input: {
    readonly meterKey: string;
    readonly inputUncachedTokens: number;
    readonly inputCachedTokens: number;
    readonly cacheWriteTokens: number;
    readonly outputTokens: number;
  }): Promise<{ readonly costCnyMicros: number } | null>;
}

/**
 * 同步执行核心循环（chat.invoke / jev.* 共用；chat.stream 采用同构外层治理 + 异步生成器包裹）：
 * 严格遵循 BR-02 / BR-03 / BR-04 / BR-05 / BR-06 / BR-08 / BR-13。
 */
export async function executeWithGovernance<TResult>(params: {
  readonly ctx: TenantContext;
  readonly target: ModelTarget;
  readonly idempotencyKey: string;
  readonly guardMode?: 'enforce' | 'bypass_for_compliance';
  readonly signal?: AbortSignal;
  // ...其余协议载荷与依赖端口
}): Promise<TResult> {
  const invocationId = IdFactory.modelInvocation();
  const isPlatform = params.ctx.tenantId === PLATFORM_TENANT_ID;
  const pool: ModelResourcePool = resolveResourcePool(params.ctx);

  // 1. 解析候选模型链（auto_tier 在 Hold 之前完成 2 档判定；fast 全熔断可升档 pro，pro 不静默降档）
  const plan = await resolveCandidatePlan(params.target, /* signals, configCache, circuitBreaker */);

  // F-02：构造总超时预算与调用方 AbortSignal 的组合信号
  const deadlineMs = Date.now() + plan.totalTimeoutMs;
  const totalTimeoutSignal = AbortSignal.timeout(plan.totalTimeoutMs);
  const effectiveSignal = params.signal
    ? AbortSignal.any([params.signal, totalTimeoutSignal])
    : totalTimeoutSignal;

  // 2. 三池隔离 + 租户 RPM/TPM/并发原子门禁（ZSET 租约须覆盖 totalTimeoutMs 硬顶防长思考提前释放）
  await rateLimiter.acquireOrThrow({
    tenantId: params.ctx.tenantId,
    pool,
    invocationId,
    limits: plan.rateLimits,
    leaseTtlMs: Math.max(plan.totalTimeoutMs + 15_000, 60_000),
    estimatedTokens: plan.estimatedInputTokens + plan.mergedMaxOutputTokens,
  });

  let activeHold: { holdId: string; modelKey: string; freeOnFailure: boolean } | null = null;
  let producedOutputChars = 0;
  let producedUsage: NormalizedTokenUsage | null = null;
  const attempts: AttemptTrace[] = [];

  try {
    // 3. 可插拔输入门禁（980 内部调用传 bypass_for_compliance 阻断递归）
    if (params.guardMode !== 'bypass_for_compliance' && inputGuard) {
      await inputGuard.checkInput(params.ctx, /* redactedText */);
    }

    let lastError: AppError | null = null;

    for (let idx = 0; idx < plan.candidates.length; idx++) {
      const candidate = plan.candidates[idx]!;
      if (params.signal?.aborted) {
        throw AppError.of({ code: 'MODEL_ABORTED', httpStatus: 499, message: '调用已主动中止' });
      }
      const remainingMs = deadlineMs - Date.now();
      if (remainingMs < 500) {
        throw lastError ?? AppError.of({
          code: 'MODEL_PROVIDER_UNAVAILABLE',
          httpStatus: 503,
          message: '模型调用已超过总超时预算',
          retryable: true,
        });
      }

      // 4. 租户流量严格校验 985 ACTIVE 计价规则并同步获取 freeOnFailure（BR-02 / F-01）
      if (!isPlatform) {
        const meterPolicy = await billingPort.getActiveMeterPolicy(candidate.modelKey);
        if (!meterPolicy.active) {
          lastError = AppError.of({
            code: 'MODEL_METER_INACTIVE',
            httpStatus: 422,
            message: `模型 ${candidate.modelKey} 尚未配置生效单价`,
          });
          attempts.push({ attempt: idx + 1, modelKey: candidate.modelKey, status: 'SKIPPED_UNPRICED' });
          continue;
        }

        // 5. 跨模型切换时先用 forceCancel: true 释放旧 Hold，再按派生子幂等键重 Hold（BR-03）
        if (activeHold && activeHold.modelKey !== candidate.modelKey) {
          await billingPort.releaseHold(params.ctx, {
            holdId: activeHold.holdId,
            failureReason: 'FALLBACK_MODEL_SWITCH',
            forceCancel: true,
          });
          activeHold = null;
        }
        if (!activeHold) {
          const subIdemKey = `${params.idempotencyKey}:a${idx + 1}:${candidate.modelKey}`;
          try {
            const held = await billingPort.estimateAndHold(params.ctx, {
              meterKey: candidate.modelKey,
              idempotencyKey: subIdemKey,
              estimatedInputTokens: plan.estimatedInputTokens,
              // BR-03：计入 maxOutputTokens 下限防止极短输入算出 0 分触发 985 422
              estimatedOutputTokens: Math.max(
                RUNTIME_HARD_CAPS.minOutputTokensForHoldFloor,
                candidate.mergedParams.maxOutputTokens,
              ),
              bizRefId: invocationId,
            });
            activeHold = {
              holdId: held.holdId,
              modelKey: candidate.modelKey,
              freeOnFailure: meterPolicy.freeOnFailure,
            };
          } catch (err) {
            // 备模型更贵导致余额不足，立即终止切换（BR-03）
            if (err instanceof AppError && err.code === 'BILLING_INSUFFICIENT_CREDITS') {
              throw err;
            }
            throw err;
          }
        }
      }

      // 6. 执行协议驱动（单次超时受总预算剩余时间截断；内部若触发 JSON L3 会累加两次调用的四维 usage）
      const attemptBudgetMs = Math.min(candidate.mergedParams.attemptTimeoutMs, remainingMs);
      const attemptSignal = AbortSignal.any([effectiveSignal, AbortSignal.timeout(attemptBudgetMs)]);
      try {
        const execRes = await executeCandidateAttempt(candidate, attemptSignal);
        producedOutputChars = execRes.outputChars;
        producedUsage = execRes.usage; // 已累加 JSON L3 二次调用四维 Token
        await circuitBreaker.recordSuccess(candidate.modelKey);

        // 7. 结算 Commit 或平台 COST_ONLY 核算
        const billingResult = isPlatform
          ? await settlePlatformCostOnly(billingPort, candidate.modelKey, execRes.usage)
          : await billingPort.settleCommit(params.ctx, {
              holdId: activeHold!.holdId,
              ...execRes.usage,
            });
        activeHold = null; // 已结算清空，避免 finally 误释放

        // 8. 异步非阻塞脱敏落库观测明细（失败仅打告警日志，绝不阻塞主链路）
        void recordObservationSafely(/* ... */);
        return execRes.result;
      } catch (err) {
        // F-01：若为 JSON L3 纠错失败（已产生真实上游消耗），提取累加后的精确 usage 供 finally 结算与观测
        if (err instanceof StructuredOutputRepairError) {
          producedOutputChars = err.outputChars;
          producedUsage = err.accumulatedUsage;
        }
        const classified = classifyProviderError(err, params.signal);
        attempts.push({
          attempt: idx + 1,
          modelKey: candidate.modelKey,
          status: 'FAILED',
          errorCode: classified.code,
        });
        if (classified.countsAsCircuitFailure) {
          await circuitBreaker.recordFailure(candidate.modelKey, plan.circuitPolicy);
        }
        lastError = classified.appError;
        // 主动中止或不可重试的业务/参数/结构化修复失败不再切换备模型
        if (!classified.retryable || classified.code === 'MODEL_ABORTED') {
          throw classified.appError;
        }
      }
    }

    throw lastError ?? AppError.of({
      code: 'MODEL_PROVIDER_UNAVAILABLE',
      httpStatus: 503,
      message: '当前无可用模型通道，请稍后重试',
      retryable: true,
    });
  } finally {
    // BR-06 / F-01：无论成功、异常、L3 失败或 Abort，必释放并发槽位并按精确优先级兜底清理未结算 Hold
    await rateLimiter.release(params.ctx.tenantId, pool, invocationId).catch(() => {});
    if (activeHold) {
      if (producedOutputChars === 0 && !producedUsage) {
        await billingPort
          .releaseHold(params.ctx, {
            holdId: activeHold.holdId,
            failureReason: params.signal?.aborted ? 'CLIENT_ABORTED_NO_OUTPUT' : 'ALL_ATTEMPTS_FAILED',
            forceCancel: true,
          })
          .catch((e) => logger.warn({ traceId: params.ctx.traceId, err: e }, '兜底释放 Hold 失败'));
      } else if (activeHold.freeOnFailure) {
        await billingPort
          .releaseHold(params.ctx, {
            holdId: activeHold.holdId,
            failureReason: 'FAILURE_FREE_POLICY',
            forceCancel: false,
          })
          .catch((e) => logger.warn({ traceId: params.ctx.traceId, err: e }, '免扣释放 Hold 失败'));
      } else if (producedUsage) {
        // 优先使用真实累加 usage（如 JSON L3 失败或流式已收到 usage 后中断）
        await billingPort
          .settleCommit(params.ctx, { holdId: activeHold.holdId, ...producedUsage })
          .catch((e) => logger.warn({ traceId: params.ctx.traceId, err: e }, '真实用量兜底结算失败'));
      } else {
        // BR-06 分支 ③：有输出无 usage 且 freeOnFailure=false -> 按已产出字符保守估算结算
        const estOutputTokens = Math.max(1, Math.ceil(producedOutputChars / 2));
        await billingPort
          .settleCommit(params.ctx, {
            holdId: activeHold.holdId,
            inputUncachedTokens: plan.estimatedInputTokens,
            inputCachedTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: estOutputTokens,
          })
          .catch((e) => logger.warn({ traceId: params.ctx.traceId, err: e }, '部分输出兜底结算失败'));
      }
    }
  }
}
```

**审查关注点**：
1. `fast` 档全部候选熔断时，`resolveCandidatePlan` 自动拼接 `pro` 档可用候选并标记 `tierEscalated = true`；`pro` 档全部熔断时返回空链直接抛 `MODEL_CIRCUIT_OPEN`，绝不静默降档。
2. 并发限流使用 Redis ZSET（score = `nowMs + Math.max(totalTimeoutMs + 15_000, 60_000)`），Lua 脚本在 `acquire` 时先 `ZREMRANGEBYSCORE` 清理过期租约再判断 `ZCARD < maxConcurrency`，既覆盖长思考硬顶又防止 OOM 宕机锁死并发槽。
3. `stream` 模式的 `Abort` 与 `finally` 清理封装在 `AsyncGenerator` 的 `try { ... } finally { ... }` 中，且强制遵守 **首字已吐出（`hasYieldedOutput === true`）后严禁 Fallback 切备模型** 硬不变量；无论是消费方 `break`、HTTP SSE 断开还是 `AbortSignal` 触发，均确保释放并发槽并按 BR-06 结算/释放 Hold。

---

## 模块四：980 合规端口扩展与真实 Adapter（`packages/compliance` & `apps/api`）

**涉及文件**：
- 修改：`packages/compliance/src/ports/index.ts`、`apps/api/src/modules/compliance/compliance-merchant.service.ts`
- 新增：`apps/api/src/modules/compliance/adapters/model-runtime-compliance.adapters.ts`

```ts
// [设计示意 — 未落盘] packages/compliance/src/ports/index.ts（局部 diff 语义）
export interface RewriteCandidateScorerPort {
  compare(input: /* 不变 */): Promise<{
    readonly winner: 'incumbent' | 'candidate' | 'tie';
    readonly confidenceBps: number;
    readonly isGenericEnough: boolean;
    readonly scoreDeltaBps: number;
    readonly reason: string;
    /** FR-18 / BR-07：是否由 logprobs 校准产出；缺省视为 true 兼容 Wilson 默认实现 */
    readonly calibrated?: boolean;
  }>;
}

// [设计示意 — 未落盘] apps/api/src/modules/compliance/compliance-merchant.service.ts（第 400 行裁决护栏）
const isCalibrated = verdict.calibrated ?? true;
shouldPromote =
  isCalibrated &&
  shouldPromoteCandidateOverIncumbent({
    winner: verdict.winner,
    scoreDeltaBps: verdict.scoreDeltaBps,
  });
```

---

## 模块五：全仓 L3 防直连模型逃逸门禁（`scripts/check-constraints.mjs`）

**设计示意（新增第 9 项门禁）**：

```js
// [设计示意 — 未落盘] scripts/check-constraints.mjs 新增 L3 防直连逃逸规则
const MODEL_SDK_IMPORT_REGEX =
  /(?:from\s+['"]|import\s*\(\s*['"]|require\s*\(\s*['"])(?:ai|@ai-sdk\/[^'"]+|openai|@anthropic-ai\/sdk|@google\/genai|@google\/generative-ai)['"]/;
const VENDOR_ENDPOINT_REGEX =
  /https?:\/\/(?:api\.deepseek\.com|dashscope\.aliyuncs\.com|ark\.cn-beijing\.volces\.com|api\.moonshot\.cn|open\.bigmodel\.cn|api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com)/i;

const FORBIDDEN_MODEL_SDK_DEP =
  /^(?:ai|@ai-sdk\/.+|openai|@anthropic-ai\/sdk|@google\/genai|@google\/generative-ai)$/;

// 9a. 扫描源码直连 import 与厂商端点硬编码
for (const file of tsFiles) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  if (rel.startsWith('packages/model-runtime/') || rel.endsWith('.d.ts')) continue;
  const content = fs.readFileSync(file, 'utf8');
  if (MODEL_SDK_IMPORT_REGEX.test(content)) {
    errors.push(`[L3 禁直连模型 SDK] ${rel} 严禁绕过 packages/model-runtime 直接引入外部模型 SDK`);
  }
  if (!rel.endsWith('.test.ts') && !rel.endsWith('.test.tsx') && VENDOR_ENDPOINT_REGEX.test(content)) {
    errors.push(`[L3 禁硬编码厂商端点] ${rel} 严禁在 packages/model-runtime 之外硬编码模型厂商 API 域名`);
  }
}

// 9b. 扫描非 packages/model-runtime 包的 package.json 依赖声明（FR-11 / F-04）
for (const dir of ['apps', 'packages']) {
  const parent = path.join(ROOT, dir);
  if (!fs.existsSync(parent)) continue;
  for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (dir === 'packages' && entry.name === 'model-runtime') continue;
    const pkgPath = path.join(parent, entry.name, 'package.json');
    if (!fs.existsSync(pkgPath)) continue;
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
      for (const dep of Object.keys(pkg[field] ?? {})) {
        if (FORBIDDEN_MODEL_SDK_DEP.test(dep)) {
          errors.push(`[L3 禁声明模型 SDK 依赖] ${dir}/${entry.name}/package.json (${field}.${dep}) 仅允许 packages/model-runtime 声明模型 SDK`);
        }
      }
    }
  }
}
```
