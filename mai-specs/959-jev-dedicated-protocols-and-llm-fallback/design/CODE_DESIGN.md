# 959 供评审的代码设计附录（CODE_DESIGN）

> 返回主方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 需求来源：[spec/PRD.md](../spec/PRD.md) | 状态：设计示意（已按首轮评审修订；尚未写入生产源码、未执行编译/测试）

本附录按模块给出决定架构正确性、状态不变量与并发/计费/契约边界的关键类型签名、核心逻辑骨架与审查问题，外围 CRUD 样板与重复样式已省略。

---

## 模块一：共享契约与策略校验（`packages/shared`）

### 1.1 `packages/shared/src/model-runtime.ts`（拟议增量修改）

```ts
// [拟议变更] 1. 新增模型主类型、前缀、能力标签与双协议枚举
export const MODEL_WIRE_PROTOCOLS = [
  // ...既有 23 项保持不变
  // 959 轻量裁决专用协议
  'jev_vllm_score',
  'jev_jina_classify',
] as const;

export const MODEL_CAPABILITIES = [
  // ...既有 19 项保持不变
  // 959 轻量裁决能力（jev 模型必带，llm 模型可选作为兜底）
  'jev',
] as const;

export const MODEL_TYPES = [
  // ...既有 10 项保持不变
  'jev',
] as const;

export const MODEL_KEY_PREFIXES = [
  // ...既有 10 项保持不变
  'jev',
] as const;

export const MODEL_TYPE_TO_KEY_PREFIX: Record<ModelType, ModelKeyPrefix> = {
  // ...既有映射
  jev: 'jev',
};

export const MODEL_KEY_PATTERN =
  /^(?:llm|emb|rerank|ocr|mod|img|vid|asr|tts|rtv|jev)\.[a-z0-9][a-z0-9_-]*\.[a-z0-9][a-z0-9_-]*$/;

// [拟议新增] 裁决引擎层级与归一化枚举
export const JEV_ENGINE_TIERS = [
  'dedicated_model',
  'llm_logprobs',
  'llm_structured_fallback',
] as const;
export const JevEngineTierSchema = z.enum(JEV_ENGINE_TIERS);
export type JevEngineTier = z.infer<typeof JevEngineTierSchema>;

export const JEV_ENGINE_TIER_LABELS: Record<JevEngineTier, string> = {
  dedicated_model: '专用模型校准',
  llm_logprobs: '大模型概率校准',
  llm_structured_fallback: '大模型结构化降级',
};

export const JEV_SCORE_NORMALIZATIONS = ['auto', 'sigmoid', 'probability'] as const;
export const JevScoreNormalizationSchema = z.enum(JEV_SCORE_NORMALIZATIONS);
export type JevScoreNormalization = z.infer<typeof JevScoreNormalizationSchema>;

// [拟议新增] JEV 专用模型配置 Schema（存入 model_assets.config_json）
export const JevModelConfigSchema = z
  .object({
    maxInputTokens: z.number().int().min(128).max(131_072).default(8_192),
    maxLabelsPerCall: z.number().int().min(2).max(64).default(26),
    calibrationTemperatureBps: z.number().int().min(1_000).max(50_000).default(10_000),
    scoreNormalization: JevScoreNormalizationSchema.default('auto'),
  })
  .strict();
export type JevModelConfig = z.infer<typeof JevModelConfigSchema>;

// [拟议变更] inferModelTypeFromCapabilities：jev 必须置于 chat/vision/reasoning 之后，避免带 jev 兜底的 llm 被误判
export function inferModelTypeFromCapabilities(capabilities: readonly ModelCapability[]): ModelType {
  if (capabilities.includes('chat') || capabilities.includes('vision') || capabilities.includes('reasoning')) {
    return 'llm';
  }
  if (capabilities.includes('jev')) return 'jev';
  // ...其余既有分支
  return 'llm';
}

// [拟议变更] ModelAttemptTrace.status 扩展 SKIPPED_CAPABILITY_LIMIT（BR-05：超 maxLabelsPerCall 顺延不计熔断）
export interface ModelAttemptTrace {
  readonly attempt: number;
  readonly modelKey: string;
  readonly protocol?: ModelWireProtocol;
  readonly status:
    | 'SUCCEEDED'
    | 'FAILED'
    | 'SKIPPED_UNPRICED'
    | 'SKIPPED_CIRCUIT_OPEN'
    | 'SKIPPED_CAPABILITY_LIMIT';
  readonly latencyMs?: number;
  readonly errorCode?: string;
  readonly reason?: string;
}

// [拟议新增] SYSTEM_ROUTING_PROFILE_KEYS.JEV_DEFAULT = 'jev.default'
// [拟议新增] MODEL_TYPE_MANIFEST.jev & MODEL_TYPE_MANIFEST.llm.allowedCapabilities 追加 'jev'
// [拟议新增] MODEL_PROTOCOL_MANIFEST.jev_vllm_score (allowEmptyApiKey: true, supportsDiscovery: true)
// [拟议新增] MODEL_PROTOCOL_MANIFEST.jev_jina_classify (allowEmptyApiKey: false, supportsDiscovery: false)
```

### 1.2 `packages/shared/src/model-policy-contract.ts`（拟议增量修改）

```ts
// [拟议变更] BR-03：轻量裁决策略禁止挂载 thinkingMode === 'always_on' 的大模型
function checkJevThinkingViolation(
  required: readonly ModelCapability[],
  node: PolicyContractAssetRef,
): string | null {
  if (!required.includes('jev')) return null;
  if (node.thinkingMode === 'always_on') {
    return `轻量裁决策略不允许挂载始终开启深度思考的模型「${node.displayName}」`;
  }
  return null;
}

// 在 evaluateRoutingProfileContract 中（不限于 isLlmProfile，对所有包含 jev 的策略生效）：
// for (const node of nodes) {
//   const jevErr = checkJevThinkingViolation(required, node);
//   if (jevErr) {
//     violations.push({ code: 'THINKING_POLICY_MISMATCH', chain, modelKey: node.modelKey, message: jevErr });
//   }
// }
//
// 在 filterCandidateModelsForChain 中同步调用 checkJevThinkingViolation(required, model)，
// 将 always_on 模型归入 ineligible 并提示中文原因。
```

**Review 关注点**：
- `inferModelTypeFromMeterKey` 同步增加 `if (prefix === 'jev') return 'jev'`，确保计价抽屉从 `/billing` 入口反推类型正确。
- `MODEL_TYPE_MANIFEST.jev` 的 `allowedMeterModes: ['FLAT_UNIT', 'LLM_TOKEN']`、`recommendedMeterMode: 'FLAT_UNIT'`、`hasOutputTokens: false`、`supportsPromptCache: false` 与 FR-05 对齐。

---

## 模块二：数据库迁移与种子（`packages/db`）

### 2.1 `packages/db/migrations/0022_model_runtime_jev_dedicated_protocols.sql`（拟议新增）

```sql
-- 959：JEV 轻量裁决专用协议与双层兜底观测列及存量策略平滑兼容迁移（幂等、零物理外键）

ALTER TABLE model_invocation_logs
  ADD COLUMN IF NOT EXISTS jev_engine_tier text;

COMMENT ON COLUMN model_invocation_logs.jev_engine_tier IS
  '轻量裁决实际命中的引擎层级：dedicated_model / llm_logprobs / llm_structured_fallback';

-- BR-07：若存量环境 compliance.candidate_scorer 已绑定 LLM 模型，先幂等为这些已绑定 LLM 补齐 jev 能力标签
UPDATE model_assets AS a
SET capabilities = a.capabilities || '["jev"]'::jsonb,
    updated_at = NOW()
WHERE a.deleted_at IS NULL
  AND a.model_type = 'llm'
  AND a.thinking_mode <> 'always_on'
  AND NOT (a.capabilities ? 'jev')
  AND a.model_key IN (
    SELECT jsonb_array_elements_text(p.fixed_chain_json)
    FROM model_routing_profiles AS p
    WHERE p.profile_key = 'compliance.candidate_scorer'
      AND p.deleted_at IS NULL
  );

-- 将存量 compliance.candidate_scorer 策略契约升级为 ['jev']（保留其既有 fixed_chain_json 绑定）
UPDATE model_routing_profiles
SET required_capabilities = '["jev"]'::jsonb,
    modality_policy_json = NULL,
    updated_at = NOW()
WHERE profile_key = 'compliance.candidate_scorer'
  AND deleted_at IS NULL
  AND required_capabilities <> '["jev"]'::jsonb;
```

**Review 关注点**：
- `UPDATE model_assets` 中加了 `AND a.thinking_mode <> 'always_on'`，防止异常历史数据把始终思考模型错误标上 `jev`；同时整个脚本可重复执行多次，完全幂等。
- `packages/db/src/seeds/model-runtime.seed.ts` 新增 `SYSTEM_ROUTING_PROFILE_KEYS.JEV_DEFAULT`（`attemptTimeoutMs: 10_000`, `totalTimeoutMs: 25_000`, `requiredCapabilities: ['jev']`, `routingMode: 'fixed'`），并将 `compliance.candidate_scorer` 的 Seed 定义同步为 `requiredCapabilities: ['jev']`。

---

## 模块三：双协议原生 HTTP 驱动与校准纯函数（`packages/model-runtime`）

### 3.1 `packages/model-runtime/src/protocols/jev-driver.ts`（拟议新增）

```ts
// [拟议新增] 零第三方依赖双协议 HTTP 驱动（vLLM/SGLang /score & Jina /classify）
import { AppError } from '@lingshu/shared';
import type { DecryptedProviderConfig } from '../types.js';
import { assertSafeUpstreamUrl, type SsrfGuardOptions } from '../domain/ssrf-guard.js';

export interface JevDriverRequest {
  readonly provider: DecryptedProviderConfig;
  readonly providerModelId: string;
  readonly queryText: string;
  readonly candidateLabels: readonly string[];
  readonly signal: AbortSignal;
}

export interface JevDriverResult {
  /** 与 candidateLabels 一一对应的原始分值（概率或 Logits） */
  readonly scores: readonly number[];
  readonly inputTokens: number;
  /** 若为 Jina Top-1 兼容模式构造的分布，标记以便观测 */
  readonly top1Synthetic?: boolean;
}

export interface JevProtocolDriver {
  scoreCandidates(input: JevDriverRequest): Promise<JevDriverResult>;
}

export function createHttpJevDriver(options?: {
  readonly ssrfOptions?: SsrfGuardOptions;
}): JevProtocolDriver {
  return {
    async scoreCandidates(input) {
      const base = input.provider.baseUrl.replace(/\/+$/, '');
      const headers = buildHeaders(input.provider);

      if (input.provider.protocol === 'jev_vllm_score') {
        const url = base.endsWith('/score') ? base : `${base}/score`;
        await assertSafeUpstreamUrl(url, options?.ssrfOptions);

        const res = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: input.providerModelId,
            text_1: input.queryText,
            text_2: [...input.candidateLabels],
          }),
          signal: input.signal,
        });
        assertOkOrThrow(res, 'vLLM/SGLang 裁决接口');

        const json = (await res.json()) as {
          data?: Array<{ index?: number; score?: number }>;
          usage?: { prompt_tokens?: number; total_tokens?: number };
        };
        const items = json.data;
        if (!Array.isArray(items) || items.length !== input.candidateLabels.length) {
          throw retryableProtocolError('vLLM/SGLang /score 返回条目数与候选数量不匹配');
        }
        // 显式按 index 对齐，杜绝上游乱序返回导致概率错位
        const ordered = new Array<number>(input.candidateLabels.length);
        for (let i = 0; i < items.length; i++) {
          const item = items[i]!;
          const idx = typeof item.index === 'number' ? item.index : i;
          if (idx < 0 || idx >= ordered.length || typeof item.score !== 'number' || !Number.isFinite(item.score)) {
            throw retryableProtocolError('vLLM/SGLang /score 返回非法分值或索引');
          }
          ordered[idx] = item.score;
        }
        const inputTokens =
          json.usage?.prompt_tokens ??
          json.usage?.total_tokens ??
          estimateTokensFallback(input.queryText, input.candidateLabels);
        return { scores: ordered, inputTokens };
      }

      if (input.provider.protocol === 'jev_jina_classify') {
        const url = base.endsWith('/classify') ? base : `${base}/classify`;
        await assertSafeUpstreamUrl(url, options?.ssrfOptions);

        const res = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: input.providerModelId,
            input: [input.queryText],
            labels: [...input.candidateLabels],
          }),
          signal: input.signal,
        });
        assertOkOrThrow(res, 'Jina Classify 裁决接口');

        const json = (await res.json()) as {
          data?: Array<{
            prediction?: string;
            score?: number;
            predictions?: Array<{ label?: string; score?: number }>;
          }>;
          usage?: { total_tokens?: number; prompt_tokens?: number };
        };
        const first = json.data?.[0];
        if (!first) throw retryableProtocolError('Jina /classify 返回空 data 数组');

        const inputTokens =
          json.usage?.total_tokens ??
          json.usage?.prompt_tokens ??
          estimateTokensFallback(input.queryText, input.candidateLabels);

        // 优先解析完整 predictions[] 分布
        if (Array.isArray(first.predictions) && first.predictions.length > 0) {
          const byLabel = new Map<string, number>();
          for (const p of first.predictions) {
            if (typeof p.label === 'string' && typeof p.score === 'number' && Number.isFinite(p.score)) {
              byLabel.set(p.label, p.score);
            }
          }
          if (byLabel.size === 0) throw retryableProtocolError('Jina /classify predictions 缺少有效分值');
          const ordered = input.candidateLabels.map((lbl) => byLabel.get(lbl) ?? 0);
          return { scores: ordered, inputTokens };
        }

        // 兼容仅返回 Top-1 (prediction + score) 的网关（FR-02）
        if (typeof first.prediction === 'string' && typeof first.score === 'number' && Number.isFinite(first.score)) {
          const winnerIdx = input.candidateLabels.indexOf(first.prediction);
          if (winnerIdx < 0) throw retryableProtocolError('Jina /classify Top-1 prediction 未命中候选标签');
          const winProb = Math.max(0, Math.min(1, first.score));
          const otherCount = input.candidateLabels.length - 1;
          const otherProb = otherCount > 0 ? Math.max(0, 1 - winProb) / otherCount : 0;
          const ordered = input.candidateLabels.map((_, idx) => (idx === winnerIdx ? winProb : otherProb));
          return { scores: ordered, inputTokens, top1Synthetic: true };
        }

        throw retryableProtocolError('Jina /classify 响应缺少 predictions 或 prediction 字段');
      }

      throw AppError.of({
        code: 'PROVIDER_MISCONFIGURED',
        httpStatus: 422,
        message: `不支持的轻量裁决协议：${input.provider.protocol}`,
      });
    },
  };
}

function assertOkOrThrow(res: Response, label: string): void {
  if (res.ok) return;
  const retryable = res.status >= 500 || res.status === 429 || res.status === 401 || res.status === 403;
  throw AppError.of({
    code: retryable ? 'MODEL_PROVIDER_UNAVAILABLE' : 'VALIDATION_FAILED',
    httpStatus: retryable ? 503 : 422,
    message: `${label}调用失败（HTTP ${res.status}）`,
    retryable,
  });
}
```

### 3.2 `packages/model-runtime/src/domain/jev-calibrator.ts`（拟议增量新增纯函数）

```ts
// [拟议新增] 专用小模型原始分值归一化与温度校准（BR-02 & BR-05）
export function calibrateFromRawScores<K extends string>(
  keys: readonly K[],
  rawScores: readonly number[],
  options?: {
    readonly normalization?: JevScoreNormalization;
    readonly temperatureBps?: number;
  },
): CalibratedDistribution {
  if (keys.length === 0 || keys.length !== rawScores.length) {
    throw new RangeError('候选键与原始分值数组长度必须一致且非空');
  }
  const mode = options?.normalization ?? 'auto';
  const temp = Math.max(0.1, (options?.temperatureBps ?? 10_000) / 10_000);

  // BR-05：auto 模式判定所有分值是否均在 [0, 1]
  const allInUnitInterval = rawScores.every((v) => Number.isFinite(v) && v >= 0 && v <= 1);
  const effectiveMode: 'sigmoid' | 'probability' =
    mode === 'auto' ? (allInUnitInterval ? 'probability' : 'sigmoid') : mode;

  // 转换为正权重向量（保证无 NaN / 溢出）
  let weights: number[];
  if (effectiveMode === 'probability') {
    const clamped = rawScores.map((v) => Math.max(0, v));
    const sum = clamped.reduce((a, b) => a + b, 0);
    if (sum <= 0) {
      weights = keys.map(() => 1);
    } else if (Math.abs(temp - 1.0) < 1e-6) {
      weights = clamped;
    } else {
      const logScaled = clamped.map((p) => Math.log(Math.max(p / sum, 1e-12)) / temp);
      const maxL = Math.max(...logScaled);
      weights = logScaled.map((v) => Math.exp(v - maxL));
    }
  } else {
    // sigmoid 映射后按温度做 Softmax 归一化
    const probs = rawScores.map((x) => 1 / (1 + Math.exp(-Math.max(-40, Math.min(40, x)))));
    if (Math.abs(temp - 1.0) < 1e-6) {
      weights = probs;
    } else {
      const logScaled = probs.map((p) => Math.log(Math.max(p, 1e-12)) / temp);
      const maxL = Math.max(...logScaled);
      weights = logScaled.map((v) => Math.exp(v - maxL));
    }
  }

  // 整数万分比守恒分配（非负整数，总和严格等于 10000，余数补至最大项）
  const weightSum = weights.reduce((a, b) => a + b, 0);
  const bpsList = weights.map((w) => Math.max(0, Math.floor((w / weightSum) * 10_000)));
  let assigned = bpsList.reduce((a, b) => a + b, 0);
  let winnerIdx = 0;
  for (let i = 1; i < weights.length; i++) {
    if (weights[i]! > weights[winnerIdx]!) winnerIdx = i;
  }
  bpsList[winnerIdx] = bpsList[winnerIdx]! + (10_000 - assigned);

  const probabilities = {} as Record<string, number>;
  keys.forEach((k, idx) => {
    probabilities[k] = bpsList[idx]!;
  });

  return {
    probabilities,
    winnerKey: keys[winnerIdx]!,
    confidenceBps: Math.min(10_000, Math.max(0, bpsList[winnerIdx]!)),
    calibrated: true,
  };
}
```

**Review 关注点**：
- 采用 `Math.floor` 向下取整再把余数 `(10_000 - assigned)` 补在最大权重项 `winnerIdx`，彻底杜绝 `Math.round` 累加超 `10000` 导致末项被夹断为 `0` 或总和溢出。
- 极端输入（如全 0 概率、极大正/负 Logits）均做防溢出保护，不产生 `NaN`。

---

## 模块四：同步治理管线扩展与双层 JEV 引擎（`packages/model-runtime`）

### 4.0 `packages/model-runtime/src/types.ts` & `core/candidate-planner.ts`（拟议增量修改）

```ts
// [拟议变更] types.ts：ResolvedModelCandidate 补充 thinkingMode，供运行时 beforeCandidate 执行 BR-03 兜底拦截
export interface ResolvedModelCandidate {
  readonly modelKey: string;
  readonly providerModelId: string;
  readonly modelType: ModelType;
  readonly thinkingMode: ThinkingMode; // 新增
  readonly capabilities: readonly ModelCapability[];
  readonly configJson: ModelConfigJson;
  readonly maxOutputTokens: number;
  readonly provider: DecryptedProviderConfig;
  readonly mergedParams: MergedParams;
}

// [拟议变更] core/candidate-planner.ts -> buildAvailableCandidates 透传 asset.thinkingMode
result.push({
  modelKey: asset.modelKey,
  providerModelId: asset.providerModelId,
  modelType: asset.modelType,
  thinkingMode: asset.thinkingMode, // 新增透传
  capabilities: asset.capabilities,
  configJson: asset.configJson,
  maxOutputTokens: modelMaxOutputTokens,
  provider,
  mergedParams,
});
```

### 4.1 `packages/model-runtime/src/core/runtime-pipeline.ts`（拟议增量扩展）

```ts
// [拟议扩展] SyncAttemptOutcome 新增 jevEngineTier 与 flatUnits（可选，对 chat.invoke 零影响）
export interface SyncAttemptOutcome<T> {
  readonly data: T;
  readonly usage: NormalizedTokenUsage;
  readonly flatUnits?: number;
  readonly outputChars: number;
  readonly responseSummary: string;
  readonly jsonRepairLevel?: JsonRepairLevel;
  readonly jevCalibrated?: boolean;
  readonly jevEngineTier?: JevEngineTier;
}

interface ActiveHoldState {
  readonly holdId: string;
  readonly modelKey: string;
  readonly meterMode: PricingMeterMode; // 新增：供 cleanupUnsettledHold 与 settleCommit 按模式精确结算
  readonly freeOnFailure: boolean;
}

// [拟议重构] 统一按 MeteringUsageInput 核算平台/免扣成本，消除 LLM_TOKEN 硬编码
async function settlePlatformCostOnly(
  billingPort: ModelBillingPort,
  modelKey: string,
  actualUsage: MeteringUsageInput,
): Promise<{ readonly ledgerId?: string; readonly actualPoints: number; readonly costCnyMicros: number; readonly costUnpriced: boolean }> {
  const res = await billingPort.calculatePlatformCost({ meterKey: modelKey, actualUsage });
  if (!res) return { actualPoints: 0, costCnyMicros: 0, costUnpriced: true };
  return { actualPoints: 0, costCnyMicros: res.costCnyMicros, costUnpriced: false };
}

function toDefaultLlmUsage(usage: NormalizedTokenUsage): MeteringUsageInput {
  return {
    mode: 'LLM_TOKEN',
    inputUncachedTokens: usage.inputUncachedTokens,
    inputCachedTokens: usage.inputCachedTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    outputTokens: usage.outputTokens,
  };
}

// [拟议重构] cleanupUnsettledHold：按 meterMode 统一构造 actualUsage，覆盖 isCostOnly 及分支 ②/③
export async function cleanupUnsettledHold(input: {
  readonly billingPort: ModelBillingPort;
  readonly ctx: TenantContext;
  readonly activeHold: ActiveHoldState | null;
  readonly producedOutputChars: number;
  readonly producedUsage: NormalizedTokenUsage | null;
  readonly estimatedInputTokens: number;
  readonly aborted: boolean;
  readonly modelKey?: string;
  readonly meterMode?: PricingMeterMode;
  readonly isCostOnly?: boolean;
}): Promise<FallbackSettlementResult> {
  const mode = input.activeHold?.meterMode ?? input.meterMode ?? 'LLM_TOKEN';
  const buildActual = (usage: NormalizedTokenUsage): MeteringUsageInput =>
    mode === 'FLAT_UNIT' ? { mode: 'FLAT_UNIT', quantity: 1 } : toDefaultLlmUsage(usage);

  if (!input.activeHold) {
    if ((input.isCostOnly || input.ctx.tenantId === PLATFORM_TENANT_ID) && input.producedUsage && input.modelKey) {
      const costRes = await settlePlatformCostOnly(input.billingPort, input.modelKey, buildActual(input.producedUsage)).catch(() => null);
      if (costRes) return { ledgerId: null, actualPoints: 0, costCnyMicros: costRes.costCnyMicros, costUnpriced: costRes.costUnpriced };
    }
    return ZERO_SETTLEMENT;
  }
  // 分支 ①：无输出且无用量 -> forceCancel 释放（不变）
  // 分支 ②：有 producedUsage -> 若需实扣，settleCommit 使用 buildActual(input.producedUsage)
  // 分支 ③：有输出无 usage -> 若需实扣，FLAT_UNIT 传 { mode: 'FLAT_UNIT', quantity: 1 }，否则按字符估算 LLM_TOKEN
  // ...（其余逻辑沿用现有三分支）
}

// [拟议扩展] executeSyncWithGovernance 核心循环骨架（向后兼容 chat.invoke）
// 新增可选参数：
//   beforeCandidate?: (candidate: ResolvedModelCandidate) => { readonly skip: true; readonly status: 'SKIPPED_CAPABILITY_LIMIT'; readonly reason: string } | null
//   resolveBillingUsage?: (input: {
//     readonly meterMode: PricingMeterMode;
//     readonly candidate: ResolvedModelCandidate;
//     readonly phase: 'estimate' | 'actual';
//     readonly outcome?: SyncAttemptOutcome<T>;
//   }) => MeteringUsageInput
//
// 循环核心顺序（兼顾铁律 8 余额预检最前置、BR-05 全链跳过返回 422、BR-09 免 Hold 场景不漏检 inputGuard）：
let inputGuardChecked = false;
let lastCandidateMeterMode: PricingMeterMode = 'LLM_TOKEN';
let lastError: AppError | null = null;

for (let idx = 0; idx < plan.candidates.length; idx++) {
  const candidate = plan.candidates[idx]!;
  lastCandidate = candidate;
  // 1. 检查 abort 与总超时预算（既有逻辑）

  // 2. 候选前置校验（在查计价/建 Hold 之前，避免无意义 Redis/PG 往返）
  const skipDecision = params.beforeCandidate?.(candidate) ?? null;
  if (skipDecision?.skip) {
    attempts.push({
      attempt: idx + 1,
      modelKey: candidate.modelKey,
      protocol: candidate.provider.protocol,
      status: skipDecision.status,
      reason: skipDecision.reason,
    });
    // BR-05：仅在尚无前序通道错误时记录 422，保证全链跳过时稳定返回 422 且不覆盖真实 503
    if (!lastError) {
      lastError = AppError.of({
        code: 'VALIDATION_FAILED',
        httpStatus: 422,
        message: skipDecision.reason,
      });
      lastErrorCode = 'VALIDATION_FAILED';
    }
    continue;
  }

  // 3. 统一获取当前候选 meterPolicy（含 PLATFORM_TENANT_ID，用于准确识别 FLAT_UNIT 成本核算）
  const meterPolicy = await deps.billingPort.getActiveMeterPolicy(candidate.modelKey);
  const candidateMeterMode: PricingMeterMode = meterPolicy.mode ?? 'LLM_TOKEN';
  lastCandidateMeterMode = candidateMeterMode;

  let isCandidateCostOnly = isPlatform;
  if (!isPlatform) {
    if (!meterPolicy.active) {
      // 既有 SKIPPED_UNPRICED 分支（不变）
      continue;
    }
    isCandidateCostOnly = meterPolicy.chargeStrategy === 'PLATFORM_ABSORBED';
    lastAttemptCostOnly = isCandidateCostOnly;

    if (isCandidateCostOnly && !isAggregated) {
      if (activeHold) { /* forceCancel 旧 Hold */ activeHold = null; }
    } else if (!isAggregated) {
      if (activeHold && activeHold.modelKey !== candidate.modelKey) { /* forceCancel 旧 Hold */ activeHold = null; }
      if (!activeHold) {
        const estimatedUsage: MeteringUsageInput = params.resolveBillingUsage
          ? params.resolveBillingUsage({ meterMode: candidateMeterMode, candidate, phase: 'estimate' })
          : {
              mode: 'LLM_TOKEN',
              inputUncachedTokens: plan.estimatedInputTokens,
              inputCachedTokens: 0,
              cacheWriteTokens: 0,
              outputTokens: Math.max(RUNTIME_HARD_CAPS.minOutputTokensForHoldFloor, candidate.mergedParams.maxOutputTokens),
            };
        const held = await deps.billingPort.estimateAndHold(params.ctx, {
          meterKey: candidate.modelKey,
          idempotencyKey: `${params.idempotencyKey}:a${idx + 1}:${candidate.modelKey}`,
          estimatedUsage,
          bizRefId: invocationId,
        });
        activeHold = {
          holdId: held.holdId,
          modelKey: candidate.modelKey,
          meterMode: candidateMeterMode,
          freeOnFailure: meterPolicy.freeOnFailure,
        };
      }
    }
  }

  // 4. 独立标志保证 inputGuard 在余额预检后、首次外调前恰好执行一次（覆盖 PLATFORM_ABSORBED 与 AGGREGATED_SUB_CALL）
  if (!inputGuardChecked && params.guardMode !== 'bypass_for_compliance' && deps.inputGuard) {
    inputGuardChecked = true;
    await deps.inputGuard.checkInput(params.ctx, extractPlainText(params.messages));
  }

  // 5. executeAttempt 成功后统一通过 resolveBillingUsage（缺省回落 LLM_TOKEN）结算：
  //    const actualUsage = params.resolveBillingUsage
  //      ? params.resolveBillingUsage({ meterMode: candidateMeterMode, candidate, phase: 'actual', outcome })
  //      : toDefaultLlmUsage(outcome.usage);
  //    - COST_ONLY（含 PLATFORM_TENANT_ID 与 PLATFORM_ABSORBED）-> settlePlatformCostOnly(..., actualUsage)
  //    - AGGREGATED_SUB_CALL -> calculateSubCallMetering(..., { meterKey, actualUsage })
  //    - CREDIT_HOLD_COMMIT  -> settleCommit(..., { holdId, actualUsage })
  //    - 观测落盘与返回 meta 同步透传 outcome.jevEngineTier
}
```

### 4.2 `packages/model-runtime/src/capabilities/jev.ts`（拟议重构核心逻辑）

```ts
// [拟议重构] createJevCapability(deps: PipelineDeps, executor: ProtocolExecutor, jevDriver: JevProtocolDriver)
// 在 choice<K> 内部：
// 1. 入口校验：req.options.length < 2 || req.options.length > 26 -> 422 VALIDATION_FAILED
// 2. 构造统一 queryText = req.systemPrompt ? `${req.systemPrompt}\n\n${req.prompt}` : req.prompt
//    candidateLabels = req.options.map((o) => o.description ? `${o.label}：${o.description}` : o.label)
// 3. 调用 executeSyncWithGovernance：
//    - callerOverrides: { maxOutputTokens: 256, temperature: req.temperature ?? 0, enableThinking: false } // BR-03 强制关思考
//    - beforeCandidate(candidate):
//        if (candidate.modelType === 'llm' && candidate.thinkingMode === 'always_on') {
//          throw AppError.validation({ target: ['始终开启深度思考的模型不可用于轻量裁决'] });
//        }
//        if (candidate.modelType === 'jev') {
//          const maxLabels = (candidate.configJson as Partial<JevModelConfig>)?.maxLabelsPerCall ?? 26;
//          if (req.options.length > maxLabels) {
//            return {
//              skip: true,
//              status: 'SKIPPED_CAPABILITY_LIMIT',
//              reason: `候选选项数（${req.options.length}）超过模型上限（${maxLabels}），已顺延至下一候选`,
//            };
//          }
//        }
//        return null;
//    - resolveBillingUsage({ meterMode, phase, outcome }):
//        if (meterMode === 'FLAT_UNIT') return { mode: 'FLAT_UNIT', quantity: 1 };
//        // LLM_TOKEN 模式按估算或实际用量结算（jev 专用模型 outputTokens = 0）
//    - executeAttempt(candidate, attemptSignal):
//        if (candidate.modelType === 'jev') {
//          const cfg = candidate.configJson as Partial<JevModelConfig>;
//          const out = await jevDriver.scoreCandidates({
//            provider: candidate.provider,
//            providerModelId: candidate.providerModelId,
//            queryText,
//            candidateLabels,
//            signal: attemptSignal,
//          });
//          const calibrated = calibrateFromRawScores(
//            req.options.map((o) => o.key),
//            out.scores,
//            { normalization: cfg.scoreNormalization ?? 'auto', temperatureBps: cfg.calibrationTemperatureBps ?? 10_000 },
//          );
//          return {
//            data: {
//              winnerKey: calibrated.winnerKey as K,
//              confidenceBps: calibrated.confidenceBps,
//              probabilities: calibrated.probabilities as Record<K, number>,
//              calibrated: true,
//              engineTier: 'dedicated_model',
//              reason: `基于专用轻量裁决模型概率校准（命中 ${calibrated.winnerKey}）`,
//            },
//            usage: { inputUncachedTokens: out.inputTokens, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 },
//            flatUnits: 1,
//            outputChars: 0,
//            responseSummary: JSON.stringify(calibrated),
//            jevCalibrated: true,
//            jevEngineTier: 'dedicated_model',
//          };
//        }
//        // candidate.modelType === 'llm'：
//        // 1) 优先 logprobs 校准 -> engineTier: 'llm_logprobs', calibrated: true
//        // 2) 节点内降级结构化自评 -> engineTier: 'llm_structured_fallback', calibrated: false, confidenceBps <= 8000
//
// 在 score(ctx, req) 内部：
// - criteria = req.criteria && req.criteria.length > 0 ? req.criteria : DEFAULT_SCORE_CRITERIA (S1..S5)
// - 若 criteria.length < 2 || criteria.length > 26 -> 422 VALIDATION_FAILED
// - 调用 choice(ctx, { ...req, options: criteria })
// - 计算加权期望：sum(probabilities[c.key] * Math.round((idx / (N - 1)) * 10_000)) / 10_000
// - 返回 { scoreBps, confidenceBps, calibrated, engineTier, degradedReason?, reason, meta }
```

### 4.3 `packages/model-runtime/src/protocols/unified-discovery.ts`（拟议定点修复）

```ts
// [拟议变更] 1. 内置厂商合并 capabilityOverrides 中显式配置了 protocol 的能力域（如覆写 jev_vllm_score）
const overrideDomains = account.preset !== 'custom' && account.capabilityOverrides
  ? (Object.entries(account.capabilityOverrides)
      .filter(([, cfg]) => Boolean(cfg?.protocol))
      .map(([d]) => d) as ModelType[])
  : [];

const vendorDomains: ModelType[] = account.preset === 'custom'
  ? customSpec && customSpec.supportsDiscovery
    ? [...customSpec.allowedModelTypes]
    : []
  : Array.from(
      new Set<ModelType>([
        ...(Object.keys(UNIFIED_VENDOR_CATALOG[account.preset].domains) as ModelType[]),
        ...overrideDomains,
      ]),
    );

// [拟议变更] 2. 判定 domainSupportsDiscovery 时，优先以 capabilityOverrides[domain].protocol 的 Manifest 为准
for (const domain of domains) {
  const overrideProto = account.capabilityOverrides?.[domain]?.protocol;
  const domainSupportsDiscovery = account.preset === 'custom'
    ? Boolean(customSpec?.supportsDiscovery)
    : overrideProto
      ? Boolean(MODEL_PROTOCOL_MANIFEST[overrideProto].supportsDiscovery)
      : Boolean(UNIFIED_VENDOR_CATALOG[account.preset].domains[domain]?.supportsDiscovery);
  if (!domainSupportsDiscovery) continue;

  // ...resolveEffectiveProviderEndpoint(account, domain) 得到 provider（已生效覆写协议）...

  // [拟议变更] 3. BR-03：jev 专用协议强制按协议归属锁定主类型为 'jev'，不走 classifyModelTypeById 启发式；
  //              协议优先取 provider.protocol，确保内置厂商覆写 jev 域时不被 defaultProtocol 为空跳过
  const protocolServiceType = MODEL_PROTOCOL_MANIFEST[provider.protocol].serviceType;
  for (const item of items) {
    const native = parseNativeMetadata(item.raw);
    const modelType =
      protocolServiceType === 'jev'
        ? 'jev'
        : (native.typeHint ?? classifyModelTypeById(item.id));
    if (modelType !== domain) continue;
    const protocol = provider.protocol;
    const merged = mergeModelMetadata({
      providerModelId: item.id,
      modelType,
      protocol,
      native,
      catalog: lookupOpenCatalog(options.catalog.snapshot, item.id),
    });
    // ...后续 models.set 不变
  }
}
```

---

## 模块五：控制面校验与管理端 UI 接口（`apps/api` & `apps/web-admin`）

### 5.1 控制面 `always_on` 拦截（`apps/api/src/modules/model-gateway/model-gateway.service.ts`）

```ts
// [拟议新增] 统一在 createModel / updateModel / importModels 调用（BR-03）
function assertLlmJevThinkingCompatibility(
  modelType: ModelType,
  thinkingMode: ThinkingMode,
  capabilities: readonly ModelCapability[],
): void {
  if (modelType === 'llm' && thinkingMode === 'always_on' && capabilities.includes('jev')) {
    throw AppError.validation({
      capabilities: ['始终开启深度思考的模型不可勾选轻量裁决（jev）能力'],
    });
  }
}
```

### 5.2 三原语试跑接口入参（`apps/api/src/modules/model-gateway/model-gateway.routes.ts`）

```ts
// [拟议变更] PlaygroundJevBodySchema 扩展
const JevOptionItemSchema = z.object({
  key: z.string().trim().min(1).max(32),
  label: z.string().trim().min(1).max(64),
  description: z.string().trim().max(200).optional(),
});

const PlaygroundJevBodySchema = z.object({
  target: ModelTargetSchema,
  primitive: z.enum(['choice', 'noul', 'score']).default('noul'),
  prompt: z.string().trim().min(1).max(10_000),
  systemPrompt: z.string().trim().max(2_000).optional(),
  options: z.array(JevOptionItemSchema).min(2).max(26).optional(),
  criteria: z.array(JevOptionItemSchema).min(2).max(26).optional(),
});
```

### 5.3 管理端三原语试跑组件 Props（`apps/web-admin/src/pages/llm-gateway/playground/JevPlayground.tsx`）

```ts
// [拟议新增] 独立组件契约（全部内部交互复用 @lingshu/ui，零原生表单控件，零紫色）
export interface JevPlaygroundProps {
  readonly target: ModelTarget | null;
  readonly modelsByKey?: ReadonlyMap<string, AdminModelAssetDto>;
  readonly profilesByKey?: ReadonlyMap<string, AdminRoutingProfileDto>;
}

// 内部状态：
// - primitive: 'noul' | 'choice' | 'score'（SegmentedControl 切换，联动快捷样例）
// - prompt: string（Textarea）
// - options: Array<{ key: string; label: string; description: string }>（2..26 行内增删，<= 2 禁用删）
// - running: boolean（按钮 loading 禁用防抖动，结果区 aria-live="polite"）
// - result: AdminJevPlaygroundResponse | null（展示主结论/scoreBps、置信度 Progress、engineTier 三态 Tag、各选项概率分布条、PlaygroundExecutionSummaryBar 与故障切换/降级 InlineCallout）
```
