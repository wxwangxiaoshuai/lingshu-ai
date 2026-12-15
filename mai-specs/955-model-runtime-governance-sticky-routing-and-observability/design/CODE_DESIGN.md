# 955 供评审的代码设计（Code Design Appendix）

> 关联主方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 状态：**设计示意（尚未写入生产源码，未编译/未运行测试）** | 代码基线：`main` @ `fd3c249`

本文档按模块展开 Feature 955 的关键类型、接口签名、状态不变量与核心分支逻辑，供技术方案评审与实现对齐使用；外围样板代码已省略，所有决定正确性的边界条件、并发/锁、幂等与降级处理均完整呈现。

---

## 1. 共享契约与反向依赖保护（`packages/shared`）

**目标文件**：`packages/shared/src/model-runtime.ts`（修改）、`packages/shared/src/model-policy-impact.ts`（修改）

### 1.1 拟新增契约与校验逻辑（设计示意）

```ts
// packages/shared/src/model-runtime.ts（增量扩展）

export const MODEL_TRAFFIC_LANES = ['primary', 'canary'] as const;
export const ModelTrafficLaneSchema = z.enum(MODEL_TRAFFIC_LANES);
export type ModelTrafficLane = z.infer<typeof ModelTrafficLaneSchema>;

export const MODEL_DRIFT_STATUSES = ['NORMAL', 'UPSTREAM_MISSING', 'CAPABILITY_DRIFT'] as const;
export const ModelDriftStatusSchema = z.enum(MODEL_DRIFT_STATUSES);
export type ModelDriftStatus = z.infer<typeof ModelDriftStatusSchema>;

export const MODEL_DRIFT_CHECK_STATUSES = [
  'OK',
  'SKIPPED_UNSUPPORTED',
  'FAILED_TIMEOUT',
  'FAILED_ERROR',
] as const;
export type ModelDriftCheckStatus = (typeof MODEL_DRIFT_CHECK_STATUSES)[number];

// 扩展 TierDecisionSourceSchema：追加 'custom_router_fallback' 用于大盘量化 JEV 降级率
export const TIER_DECISION_SOURCES = [
  'fixed',
  'direct_model',
  'explicit_hint',
  'rule_engine',
  'custom_router',
  'custom_router_fallback',
  'tier_escalation',
] as const;

export const AutoTierRulesSchema = z.object({
  inputCharThreshold: z.number().int().min(200).max(200_000).default(4000),
  upgradeOnVision: z.boolean().default(true),
  // 变更：允许 0，表示关闭工具数硬升档（配合 JEV 语义分流使用）
  upgradeOnToolsMinCount: z.number().int().min(0).max(50).default(3),
  upgradeOnReasoning: z.boolean().default(true),
  // 新增：默认关闭，超时范围 300..2000ms，默认 800ms
  enableJevRouter: z.boolean().default(false),
  jevTimeoutMs: z.number().int().min(300).max(2000).default(800),
});

export const StickyTtlSecondsSchema = z
  .number()
  .int()
  .refine((v) => v === 0 || (v >= 60 && v <= 7200), {
    message: '会话粘滞热窗必须为 0（关闭）或 60～7200 秒',
  });

export const CanaryConfigSchema = z.object({
  enabled: z.boolean().default(false),
  percent: z.number().int().min(0).max(50).default(0),
  whitelistTenantIds: z.array(z.string().min(1)).max(20).default([]),
  fixedModelKey: z.string().min(1).nullable().optional(),
  fastModelKey: z.string().min(1).nullable().optional(),
  proModelKey: z.string().min(1).nullable().optional(),
  /** 本轮灰度开启或变更灰度目标模型的时间（ISO-8601），大盘对比据此隔离历史脏数据 */
  startedAt: z.string().datetime().nullable().optional(),
});
export type CanaryConfig = z.infer<typeof CanaryConfigSchema>;

/** BR-03 灰度配置业务校验（供 API 与前端表单共用） */
export function validateCanaryBusinessRules(input: {
  readonly routingMode: 'fixed' | 'auto_tier';
  readonly fixedChain: readonly string[];
  readonly fastChain: readonly string[];
  readonly proChain: readonly string[];
  readonly canaryConfig: CanaryConfig | null;
  readonly pricedModelKeys: ReadonlySet<string>;
}): string | null {
  const c = input.canaryConfig;
  if (!c || !c.enabled) return null;

  if (c.percent === 0 && c.whitelistTenantIds.length === 0) {
    return '请至少设置灰度流量占比或选择 1 家测试商家';
  }

  const targetKeys: string[] = [];
  if (input.routingMode === 'fixed') {
    if (!c.fixedModelKey) return '请至少选择 1 个灰度目标模型';
    if (c.fixedModelKey === input.fixedChain[0]) return '灰度模型不能与当前主模型相同';
    targetKeys.push(c.fixedModelKey);
  } else {
    if (!c.fastModelKey && !c.proModelKey) return '请至少选择 1 个灰度目标模型';
    if (c.fastModelKey && c.fastModelKey === input.fastChain[0]) {
      return '灰度模型不能与当前主模型相同';
    }
    if (c.proModelKey && c.proModelKey === input.proChain[0]) {
      return '灰度模型不能与当前主模型相同';
    }
    if (c.fastModelKey) targetKeys.push(c.fastModelKey);
    if (c.proModelKey) targetKeys.push(c.proModelKey);
  }

  // P0-3 方案 A（已确认）：启用灰度时所有选定的灰度目标模型（含纯白名单灰度）均须已完成配价，
  // 与运行期 runtime-pipeline / stream-pipeline 的 SKIPPED_UNPRICED 保护完全一致
  const unpriced = targetKeys.find((k) => !input.pricedModelKeys.has(k));
  if (unpriced) {
    return '启用灰度前请先完成灰度模型配价';
  }
  return null;
}
```

### 1.2 958 反向依赖保护扩展灰度引用（CHG-03）

```ts
// packages/shared/src/model-policy-impact.ts（增量片段）
export type AffectedChainSlot =
  | 'fixed' | 'fast' | 'pro'
  | 'canary_fixed' | 'canary_fast' | 'canary_pro';

// 在 evaluateModelsRemovalImpact 中：
// 除检查 fixedChainJson / fastChainJson / proChainJson 外，检查 canaryConfig?.enabled 下的目标模型：
// 若仅命中 canary_*（主备链裁剪后仍满足 958 契约），返回 removableAsBackup: true，
// verdict 为 CONFIRM_REMOVE_BACKUP，并在 executeModelRemovalInTx 确认后同步置空对应 canary_*ModelKey
// （若该策略所有 canary_*ModelKey 均为空，则同时置 canaryConfig.enabled = false）。
```

**需 Review 问题**：
- 当灰度配置处于 `enabled=false`（已停用但保留历史草稿字段）时，停用模型是否需要拦截？**设计结论**：为防止重新开启灰度时引用已删除模型，`executeModelRemovalInTx` 在删除/停用模型时一并静默清空已关闭灰度配置中的悬空引用，仅对 `enabled=true` 的活跃灰度弹出 `CONFIRM_REMOVE_BACKUP` 提示。

---

## 2. 会话粘滞与 Canary 灰度路由（`packages/model-runtime`）

**目标文件**：
- 新增：`packages/model-runtime/src/infra/redis-sticky-store.ts`
- 新增：`packages/model-runtime/src/domain/canary-router.ts`
- 修改：`packages/model-runtime/src/core/candidate-planner.ts`、`runtime-pipeline.ts`、`stream-pipeline.ts`、`chat.ts`

### 2.1 Redis 会话粘滞存储（50ms 硬保护 + Fail-Open）

```ts
// packages/model-runtime/src/infra/redis-sticky-store.ts（设计示意）
import { RedisKeys, type Logger, type TenantId } from '@lingshu/shared';
import type { Redis } from 'ioredis';

const STICKY_READ_TIMEOUT_MS = 50;

export interface ModelStickyStore {
  getStickyModel(input: {
    readonly tenantId: TenantId;
    readonly profileKey: string;
    readonly tier: 'fixed' | 'fast' | 'pro';
    readonly affinityKey: string;
  }): Promise<string | null>;

  setStickyModel(input: {
    readonly tenantId: TenantId;
    readonly profileKey: string;
    readonly tier: 'fixed' | 'fast' | 'pro';
    readonly affinityKey: string;
    readonly modelKey: string;
    readonly ttlSeconds: number;
  }): Promise<void>;
}

export function createRedisStickyStore(redis: Redis, logger: Logger): ModelStickyStore {
  return {
    async getStickyModel(input) {
      const key = RedisKeys.modelRuntimeSticky(
        input.tenantId,
        input.profileKey,
        input.tier,
        input.affinityKey,
      );
      let timer: NodeJS.Timeout | undefined;
      try {
        const result = await Promise.race([
          redis.get(key),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), STICKY_READ_TIMEOUT_MS);
          }),
        ]);
        return result ?? null;
      } catch (err) {
        logger.warn({ err, key, tenantId: input.tenantId }, 'model_sticky_read_failed_fail_open');
        return null;
      } finally {
        if (timer) clearTimeout(timer);
      }
    },

    async setStickyModel(input) {
      if (input.ttlSeconds <= 0) return;
      const key = RedisKeys.modelRuntimeSticky(
        input.tenantId,
        input.profileKey,
        input.tier,
        input.affinityKey,
      );
      try {
        await redis.set(key, input.modelKey, 'EX', input.ttlSeconds);
      } catch (err) {
        logger.warn({ err, key, tenantId: input.tenantId }, 'model_sticky_write_failed_ignored');
      }
    },
  };
}
```

### 2.2 Canary 确定性分桶纯函数

```ts
// packages/model-runtime/src/domain/canary-router.ts（设计示意）
import type { CanaryConfig, ModelTrafficLane } from '@lingshu/shared';

/** FNV-1a 32-bit 哈希，保证同一 (profileKey, affinityKey) 跨进程稳定落在同一分桶 */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export interface CanaryDecision {
  readonly lane: ModelTrafficLane;
  readonly canaryModelKey: string | null;
  readonly matchedBy: 'whitelist' | 'hash_bucket' | 'random_bucket' | 'none';
}

export function decideCanaryLane(input: {
  readonly tenantId: string;
  readonly profileKey: string;
  readonly tier: 'fixed' | 'fast' | 'pro';
  readonly affinityKey?: string;
  readonly canaryConfig: CanaryConfig | null | undefined;
  /** 可注入随机数发生器便于单测确定性断言 */
  readonly randomInt100?: () => number;
}): CanaryDecision {
  const cfg = input.canaryConfig;
  if (!cfg || !cfg.enabled) {
    return { lane: 'primary', canaryModelKey: null, matchedBy: 'none' };
  }

  const canaryModelKey =
    input.tier === 'fixed'
      ? (cfg.fixedModelKey ?? null)
      : input.tier === 'fast'
        ? (cfg.fastModelKey ?? null)
        : (cfg.proModelKey ?? null);

  if (!canaryModelKey) {
    return { lane: 'primary', canaryModelKey: null, matchedBy: 'none' };
  }

  // 规则 1：测试租户白名单 100% 优先命中
  if (cfg.whitelistTenantIds.includes(input.tenantId)) {
    return { lane: 'canary', canaryModelKey, matchedBy: 'whitelist' };
  }

  // 规则 2：百分比分流（有 affinityKey 时确定性分桶，无则随机分桶）
  if (cfg.percent > 0) {
    const bucket = input.affinityKey
      ? fnv1a32(`${input.profileKey}:${input.affinityKey}`) % 100
      : (input.randomInt100 ? input.randomInt100() : Math.floor(Math.random() * 100));
    if (bucket < cfg.percent) {
      return {
        lane: 'canary',
        canaryModelKey,
        matchedBy: input.affinityKey ? 'hash_bucket' : 'random_bucket',
      };
    }
  }

  return { lane: 'primary', canaryModelKey: null, matchedBy: 'none' };
}
```

### 2.3 `candidate-planner` 与管线集成（灰度优先于粘滞 + 无缝回退）

```ts
// packages/model-runtime/src/core/candidate-planner.ts（关键分支示意）
// 1. 确定 resolvedTier（fixed 记为 'fixed'，auto_tier 经硬能力 -> 规则 -> 可选 JEV 判定为 'fast'|'pro'）
// 2. 构建有效主链候选列表 primaryCandidates（已过滤熔断态与能力不符模型）
//    （沿用现有逻辑：若 auto_tier fast 链全熔断，自动单向升档 pro 链并设 effectiveTier = 'pro'）
// 3. 判定灰度泳道：
const canaryDecision = decideCanaryLane({
  tenantId: input.ctx.tenantId,
  profileKey: profile.profileKey,
  tier: effectiveTier,
  affinityKey: input.affinityKey,
  canaryConfig: profile.canaryConfigJson,
});

let finalCandidates = primaryCandidates;
let trafficLane: ModelTrafficLane = 'primary';
let stickyHit: boolean | null = null;
let canaryModelKey: string | null = null;

if (canaryDecision.lane === 'canary' && canaryDecision.canaryModelKey) {
  trafficLane = 'canary';
  canaryModelKey = canaryDecision.canaryModelKey;
  // 灰度候选单独过熔断与能力过滤；若灰度模型熔断则列表自动退化为主链，执行成功即标记 canaryFallback=true
  const canaryCandidates = await buildAvailableCandidates({
    modelKeys: [canaryDecision.canaryModelKey],
    /* 复用同套 snapshot/circuitBreaker/effectiveThinking */
  });
  // 去重拼接：灰度模型置首 + 原主链候选依次在后作无缝回退（使用 ResolvedModelCandidate.modelKey）
  const dedupedPrimary = primaryCandidates.filter((c) => c.modelKey !== canaryDecision.canaryModelKey);
  finalCandidates = [...canaryCandidates, ...dedupedPrimary];
  // 灰度泳道不参与粘滞（stickyHit 恒为 null）
} else if (profile.stickyTtlSeconds > 0 && input.affinityKey && input.stickyStore) {
  const stickyKey = await input.stickyStore.getStickyModel({
    tenantId: input.ctx.tenantId,
    profileKey: profile.profileKey,
    tier: effectiveTier,
    affinityKey: input.affinityKey,
  });
  const hitIndex = stickyKey
    ? primaryCandidates.findIndex((c) => c.modelKey === stickyKey)
    : -1;
  if (hitIndex >= 0) {
    stickyHit = true;
    // 将粘滞模型提至候选队首，其余保持原主备顺序作容灾兜底
    finalCandidates = [
      primaryCandidates[hitIndex]!,
      ...primaryCandidates.slice(0, hitIndex),
      ...primaryCandidates.slice(hitIndex + 1),
    ];
  } else {
    stickyHit = false;
  }
}

// 在 runtime-pipeline.ts / stream-pipeline.ts 最终某候选执行成功后：
// const canaryFallback = plan.trafficLane === 'canary' && succeededModelKey !== plan.canaryModelKey;
// if (plan.trafficLane === 'primary' && plan.stickyConfig) {
//   void deps.stickyStore?.setStickyModel({ ...plan.stickyConfig, modelKey: succeededModelKey });
// }
// 写入 model_invocation_logs 时一并持久化：
// trafficLane: plan.trafficLane,
// stickyHit: plan.stickyHit,
// canaryFallback,
// tierDecisionLatencyMs: plan.tierDecisionLatencyMs ?? null,
```

**需 Review 问题**：
- 当灰度模型处于熔断期（`canaryCandidates` 为空），请求直接落入 `primaryCandidates` 的首位并成功时，`canaryFallback` 应为 `true`（因为 `succeededModelKey !== plan.canaryModelKey`），这样大盘能准确观测到灰度熔断引起的回退次数。上述代码天然满足此不变量。

---

## 3. JEV 语义复杂度分流与静默降级（`packages/model-runtime`）

**目标文件**：
- 新增：`packages/model-runtime/src/domain/jev-complexity-router.ts`
- 修改：`packages/model-runtime/src/domain/tier-router.ts`、`packages/model-runtime/src/index.ts`

```ts
// packages/model-runtime/src/domain/tier-router.ts（关键变更示意）
export interface ComplexitySignals {
  readonly explicitHint?: ModelComplexityTier;
  readonly totalInputChars: number;
  readonly hasVisionContent: boolean;
  readonly toolCount: number;
  readonly hasReasoningEffort: boolean;
  /** 新增：最新用户消息摘要（最多 600 字符），供可选 JEV 语义分流使用 */
  readonly latestUserPromptSnippet?: string;
  /** 新增：当前策略 Key、计费模式与父链路 traceId，用于自循环防护与全链路追踪 */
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
  classify(signals: ComplexitySignals, timeoutMs: number): Promise<ComplexityRouterResult | null>;
}

// resolveComplexityTier 关键分支（返回增加 tierDecisionLatencyMs?: number）：
// 1. explicitHint -> 返回 'explicit_hint'
// 2. vision / reasoning 规则 -> 返回 'rule_engine'
// 3. 工具数硬升档：仅当 rules.upgradeOnToolsMinCount > 0 且 signals.toolCount >= rules.upgradeOnToolsMinCount 时升 pro
//    （填 0 时跳过此规则！）
// 4. 输入字符阈值：signals.totalInputChars >= rules.inputCharThreshold -> 升 pro
// 5. JEV 可选语义分流：
//    仅当 rules.enableJevRouter === true && customRouter 存在
//    且 signals.profileKey !== SYSTEM_ROUTING_PROFILE_KEYS.JEV_DEFAULT
//    且 !signals.isInternalCostOnly 时：
//      const startedAt = Date.now();
//      const decision = await customRouter.classify(signals, rules.jevTimeoutMs);
//      const tierDecisionLatencyMs = Date.now() - startedAt;
//      if (decision) return { ...decision, tierDecisionLatencyMs };
// 6. 否则默认返回 { tier: 'fast', source: 'rule_engine', reason: '轻量请求命中极速省钱档' }
```

```ts
// packages/model-runtime/src/domain/jev-complexity-router.ts（设计示意，对齐 capabilities/jev.ts 真实签名）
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
  { key: 'pro', label: '旗舰模型', description: '复杂推理、多步规划、深度分析或复杂代码/策略创作' },
] as const;

export function createJevComplexityRouter(deps: {
  readonly logger: Logger;
  /** 异步读取 configCache.getSnapshot() 判定 jev.default 是否已绑定可用模型链 */
  readonly isJevProfileBound: () => Promise<boolean>;
  readonly invokeJevChoice: (
    ctx: TenantContext,
    req: JevChoiceRequest<ComplexityOptionKey>,
  ) => Promise<Pick<JevChoiceResult<ComplexityOptionKey>, 'winnerKey'>>;
}): ComplexityRouterPort {
  return {
    async classify(signals, timeoutMs) {
      if (!(await deps.isJevProfileBound())) {
        return {
          tier: 'fast',
          source: 'custom_router_fallback',
          reason: 'jev.default 策略未绑定可用模型，静默降级至极速档',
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
```

```ts
// packages/model-runtime/src/index.ts（createModelRuntime 默认装配示意，覆盖 api / agent-worker / job-worker）
const stickyStore = createRedisStickyStore(deps.redis, logger);
const basePipelineDeps = {
  db: deps.db,
  configCache,
  rateLimiter,
  circuitBreaker,
  stickyStore,
  billingPort: deps.billingPort,
  fileResolver: deps.fileResolver,
  inputGuard: deps.inputGuard,
};
// jevCap 使用不含 customRouter 的 basePipelineDeps，从装配层杜绝递归
const jevCap = createJevCapability(basePipelineDeps, executor, jevDriver);
const defaultCustomRouter = createJevComplexityRouter({
  logger,
  isJevProfileBound: async () => {
    const snapshot = await configCache.getSnapshot();
    const p = snapshot.profilesByKey.get(SYSTEM_ROUTING_PROFILE_KEYS.JEV_DEFAULT);
    return Boolean(p && (p.fixedChainJson.length > 0 || p.fastChainJson.length > 0));
  },
  invokeJevChoice: (ctx, req) => jevCap.choice(ctx, req),
});
const chatPipelineDeps = {
  ...basePipelineDeps,
  customRouter: deps.customRouter ?? defaultCustomRouter,
};
// chat: createChatCapability(chatPipelineDeps, executor)
```

**需 Review 问题**：
- `invokeJevChoice` 内部传入 `PLATFORM_TENANT_ID`，触发 `model-runtime` 走 `COST_ONLY` 结算，**绝不触发商家积分 Hold/Commit**（严格满足 BR-05）。
- 若 `profile.proRequiredCapabilities` 已勾选 `tool_use` 且本次带工具，958 的能力强一致前置检查会在调用 `resolveComplexityTier` 之前直接将本次调用判定为 `pro`（满足 BR-05 优先级）。

---

## 4. PG SQL 精细聚合与缓存净节省精算（`packages/db` + `apps/api`）

**目标文件**：
- `packages/db/src/repositories/model-runtime.repository.ts`（修改）
- `apps/api/src/modules/model-gateway/model-gateway-observability.helpers.ts`（修改）

### 4.1 大盘核心与体验/治理 SQL 聚合（设计示意）

```sql
-- 1) 总览 + 体验护航 + 路由治理与软故障（单次扫描完成，绝不拉明细行进 Node 内存）
SELECT
  COUNT(*)::int AS total_calls,
  COUNT(*) FILTER (WHERE status = 'SUCCEEDED')::int AS succeeded_calls,
  COALESCE(SUM(cost_cny_micros), 0)::bigint AS total_cost_micros,
  COALESCE(SUM(charged_points), 0)::bigint AS total_direct_points,
  COALESCE(SUM(COALESCE(computed_points, 0)), 0)::bigint AS total_aggregated_points,
  percentile_cont(0.95) WITHIN GROUP (ORDER BY total_latency_ms) AS p95_latency_ms,

  -- BR-08 ① TTFT P50 / P95（仅流式成功调用且 ttft_ms > 0）
  percentile_cont(0.50) WITHIN GROUP (ORDER BY ttft_ms)
    FILTER (WHERE status = 'SUCCEEDED' AND ttft_ms IS NOT NULL AND ttft_ms > 0) AS ttft_p50_ms,
  percentile_cont(0.95) WITHIN GROUP (ORDER BY ttft_ms)
    FILTER (WHERE status = 'SUCCEEDED' AND ttft_ms IS NOT NULL AND ttft_ms > 0) AS ttft_p95_ms,

  -- BR-08 ② 输出吞吐中位数（含思考 Token，排除极短单字/极短时间样本）
  percentile_cont(0.50) WITHIN GROUP (
    ORDER BY ((output_tokens + COALESCE(reasoning_tokens, 0))::double precision
              / ((total_latency_ms - ttft_ms)::double precision / 1000.0))
  ) FILTER (
    WHERE status = 'SUCCEEDED'
      AND ttft_ms IS NOT NULL AND ttft_ms > 0
      AND (output_tokens + COALESCE(reasoning_tokens, 0)) >= 2
      AND (total_latency_ms - ttft_ms) >= 50
  ) AS tpot_p50,

  -- BR-08 ③ 提示词缓存命中率分母与分子
  COALESCE(SUM(input_cached_tokens), 0)::bigint AS total_cached_tokens,
  COALESCE(SUM(input_uncached_tokens + input_cached_tokens), 0)::bigint AS total_input_tokens,

  -- 会话粘滞命中率（仅计启用了粘滞且主链的调用）
  COUNT(*) FILTER (WHERE sticky_hit IS TRUE)::int AS sticky_hit_calls,
  COUNT(*) FILTER (WHERE sticky_hit IS NOT NULL)::int AS sticky_eligible_calls,

  -- 智能分级与 JEV 专项观测
  COUNT(*) FILTER (WHERE routing_mode = 'auto_tier')::int AS auto_tier_calls,
  COUNT(*) FILTER (WHERE routing_mode = 'auto_tier' AND resolved_tier = 'fast')::int AS fast_calls,
  COUNT(*) FILTER (WHERE routing_mode = 'auto_tier' AND resolved_tier = 'pro')::int AS pro_calls,
  COUNT(*) FILTER (WHERE tier_decision_source IN ('custom_router', 'custom_router_fallback'))::int AS jev_total_calls,
  COUNT(*) FILTER (WHERE tier_decision_source = 'custom_router' AND resolved_tier = 'fast')::int AS jev_fast_calls,
  COUNT(*) FILTER (WHERE tier_decision_source = 'custom_router' AND resolved_tier = 'pro')::int AS jev_pro_calls,
  COUNT(*) FILTER (WHERE tier_decision_source = 'custom_router_fallback')::int AS jev_fallback_calls,
  -- P1-1：JEV 裁决 P95 耗时（独立列，与主对话 total_latency_ms 隔离且天然随策略/流量来源联动）
  percentile_cont(0.95) WITHIN GROUP (ORDER BY tier_decision_latency_ms)
    FILTER (WHERE tier_decision_latency_ms IS NOT NULL) AS jev_p95_latency_ms,

  -- 容灾切备与灰度回退
  COUNT(*) FILTER (WHERE traffic_lane = 'primary' AND jsonb_array_length(COALESCE(fallback_trace_json, '[]'::jsonb)) > 1)::int AS primary_fallback_calls,
  COUNT(*) FILTER (WHERE traffic_lane = 'canary')::int AS canary_total_calls,
  COUNT(*) FILTER (WHERE canary_fallback IS TRUE)::int AS canary_fallback_calls,

  -- BR-08 ⑤ JSON 修复率 L1/L2/L3
  COUNT(*) FILTER (WHERE json_repair_level IS NOT NULL)::int AS json_eligible_calls,
  COUNT(*) FILTER (WHERE json_repair_level IN ('L1', 'L2', 'L3'))::int AS json_repaired_calls,
  COUNT(*) FILTER (WHERE json_repair_level = 'L1')::int AS json_l1_calls,
  COUNT(*) FILTER (WHERE json_repair_level = 'L2')::int AS json_l2_calls,
  COUNT(*) FILTER (WHERE json_repair_level = 'L3')::int AS json_l3_calls
FROM model_invocation_logs
WHERE created_at >= $since
  -- 可选条件：trafficSource / profileKey / modelKey
;
```

### 4.2 缓存净节省微元精算（全 `BigInt`，零浮点）

```ts
// apps/api/src/modules/model-gateway/model-gateway-observability.helpers.ts（设计示意）
export function computeCacheNetSavingsMicros(
  modelAggs: readonly {
    readonly modelKey: string;
    readonly cachedTokens: bigint;
    readonly cacheWriteTokens: bigint;
    readonly callsWithCache: number;
  }[],
  metersByModelKey: ReadonlyMap<string, {
    readonly inputUncachedPricePerMillionMicros: number | null;
    readonly inputCachedPricePerMillionMicros: number | null;
    readonly cacheWritePricePerMillionMicros: number | null;
  }>,
): { readonly netSavingsMicros: number | null; readonly pricedCalls: number } {
  let totalMicros = 0n;
  let pricedCalls = 0;

  for (const row of modelAggs) {
    if (row.cachedTokens <= 0n && row.cacheWriteTokens <= 0n) continue;
    const meter = metersByModelKey.get(row.modelKey);
    if (
      !meter ||
      meter.inputUncachedPricePerMillionMicros === null ||
      meter.inputCachedPricePerMillionMicros === null
    ) {
      // 未配置进价的模型不计入净节省估算（避免误导性 0）
      continue;
    }
    const uncachedRate = BigInt(meter.inputUncachedPricePerMillionMicros);
    const cachedRate = BigInt(meter.inputCachedPricePerMillionMicros);
    const writeRate = BigInt(
      meter.cacheWritePricePerMillionMicros ?? meter.inputUncachedPricePerMillionMicros,
    );

    const readSaved = (row.cachedTokens * (uncachedRate - cachedRate)) / 1_000_000n;
    const writePremiumRate = writeRate > uncachedRate ? writeRate - uncachedRate : 0n;
    const writePenalty = (row.cacheWriteTokens * writePremiumRate) / 1_000_000n;

    totalMicros += readSaved - writePenalty;
    pricedCalls += row.callsWithCache;
  }

  return {
    netSavingsMicros: pricedCalls > 0 ? Number(totalMicros) : null,
    pricedCalls,
  };
}
```

---

## 5. 上游模型漂移比对纯函数与按域隔离巡检执行器

**目标文件**：
- 修改：`packages/model-runtime/src/protocols/unified-discovery.ts`、`packages/model-runtime/src/index.ts`、`packages/model-runtime/src/types.ts`
- 新增：`packages/model-runtime/src/domain/drift-detector.ts`、`packages/model-runtime/src/core/drift-sweep.ts`
- 薄封装调用：`apps/api/src/modules/model-gateway/model-gateway.service.ts`、`apps/job-worker/src/jobs/model-drift-sweep.job.ts`（零跨 `apps/*` 引用）

### 5.1 `unified-discovery.ts` 结构化状态与上下文窗口扩展（P0-2）

```ts
// packages/model-runtime/src/protocols/unified-discovery.ts（关键扩展示意）
type FetchRawItemsResult =
  | { readonly status: 'OK'; readonly items: RawVendorItem[] }
  | { readonly status: 'SKIPPED_UNSUPPORTED' | 'FAILED_TIMEOUT' | 'FAILED_ERROR'; readonly message: string };

async function fetchRawItems(
  provider: DecryptedProviderConfig,
  timeoutMs: number = DISCOVERY_TIMEOUT_MS,
): Promise<FetchRawItemsResult> {
  const { url, headers } = buildProbeEndpoint(provider);
  const modelsUrl = url.endsWith('/models') ? url : `${provider.baseUrl.replace(/\/+$/, '')}/models`;
  try {
    const res = await fetch(modelsUrl, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 404 || res.status === 405 || res.status === 501) {
      return { status: 'SKIPPED_UNSUPPORTED', message: `上游返回 HTTP ${res.status}，不支持 /models 清单` };
    }
    if (!res.ok) {
      return { status: 'FAILED_ERROR', message: `上游 /models 返回 HTTP ${res.status}` };
    }
    const body = (await res.json()) as Record<string, unknown>;
    const items = parseVendorRawList(body); // 复用原解析逻辑
    return { status: 'OK', items };
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      return { status: 'FAILED_TIMEOUT', message: `探测超时（>${timeoutMs}ms）` };
    }
    return { status: 'FAILED_ERROR', message: err instanceof Error ? err.message : '拉取 /models 异常' };
  }
}

// 1) discoverUnifiedProviderModels options 新增可选 timeoutMs?: number（巡检传入 8000）
// 2) DiscoveredUnifiedDomainStatus 新增 checkStatus: ModelDriftCheckStatus（保留 ok / modelCount / message 向后兼容）
// 3) parseNativeMetadata 提取原生 context_length / input_token_limit / max_context_length，
//    与 lookupOpenCatalog(...).contextWindowTokens 合并后写入 DiscoveredUnifiedModel.contextWindowTokens
```

### 5.2 按 `modelType` 域隔离比对纯函数与共享执行器（P0-1 + P0-2）

```ts
// packages/model-runtime/src/domain/drift-detector.ts（设计示意）
import { createHash } from 'node:crypto';
import type { ModelCapability, ModelDriftStatus, ModelLockedField, ModelType } from '@lingshu/shared';

export interface DriftDiffItem {
  readonly field: string;
  readonly label: string;
  readonly localValue: string;
  readonly upstreamValue: string;
  readonly lockedByManual: boolean;
}

export interface EvaluatedAssetDrift {
  readonly assetId: string;
  readonly modelKey: string;
  readonly driftStatus: ModelDriftStatus;
  readonly driftFingerprint: string | null;
  readonly diffs: readonly DriftDiffItem[];
  /** 是否应清除旧的 ignoredDriftFingerprint（恢复正常时清除） */
  readonly shouldClearIgnore: boolean;
}

/**
 * 仅针对单个能力域（modelType）执行漂移比对：
 * 调用方须保证该 domain 的 checkStatus === 'OK' 且上游模型映射非空，失败/跳过域严禁进入本函数。
 */
export function evaluateDomainAssetDrifts(input: {
  readonly modelType: ModelType;
  readonly localAssets: readonly {
    readonly id: string;
    readonly modelKey: string;
    readonly providerModelId: string;
    readonly capabilities: readonly ModelCapability[];
    readonly contextWindowTokens: number | null;
    readonly lockedFields: readonly ModelLockedField[];
  }[];
  readonly upstreamByProviderModelId: ReadonlyMap<
    string,
    {
      readonly capabilities: readonly ModelCapability[];
      readonly contextWindowTokens: number | null;
    }
  >;
}): readonly EvaluatedAssetDrift[] {
  // BR-06 防误报底线：该能力域上游返回空集合时绝不判定任何模型下线
  if (input.upstreamByProviderModelId.size === 0) return [];

  return input.localAssets.map((asset) => {
    const upstream = input.upstreamByProviderModelId.get(asset.providerModelId);
    if (!upstream) {
      return {
        assetId: asset.id,
        modelKey: asset.modelKey,
        driftStatus: 'UPSTREAM_MISSING',
        driftFingerprint: `missing:${asset.providerModelId}`,
        diffs: [],
        shouldClearIgnore: false,
      };
    }

    const diffs: DriftDiffItem[] = [];
    if (
      upstream.contextWindowTokens !== null &&
      asset.contextWindowTokens !== null &&
      upstream.contextWindowTokens !== asset.contextWindowTokens
    ) {
      diffs.push({
        field: 'contextWindowTokens',
        label: '上下文窗口',
        localValue: `${asset.contextWindowTokens}`,
        upstreamValue: `${upstream.contextWindowTokens}`,
        lockedByManual: asset.lockedFields.includes('configJson'),
      });
    }

    const localCaps = [...asset.capabilities].sort().join(',');
    const upCaps = [...upstream.capabilities].sort().join(',');
    if (upCaps && localCaps !== upCaps) {
      diffs.push({
        field: 'capabilities',
        label: '模型能力标签',
        localValue: localCaps || '无',
        upstreamValue: upCaps,
        lockedByManual: asset.lockedFields.includes('capabilities'),
      });
    }

    if (diffs.length === 0) {
      return {
        assetId: asset.id,
        modelKey: asset.modelKey,
        driftStatus: 'NORMAL',
        driftFingerprint: null,
        diffs: [],
        shouldClearIgnore: true,
      };
    }

    const raw = diffs.map((d) => `${d.field}:${d.localValue}->${d.upstreamValue}`).sort().join('|');
    const hash = createHash('sha256').update(raw).digest('hex').slice(0, 16);
    return {
      assetId: asset.id,
      modelKey: asset.modelKey,
      driftStatus: 'CAPABILITY_DRIFT',
      driftFingerprint: `cap:${hash}`,
      diffs,
      shouldClearIgnore: false,
    };
  });
}

// packages/model-runtime/src/core/drift-sweep.ts（核心编排示意，暴露为 modelRuntime.adminOps.sweepModelDrifts）
// 1. 抢占 RedisKeys.modelRuntimeDriftSweepLock()（TTL 120s），未抢到抛 AppError.conflict('巡检正在进行中，请稍候')
// 2. 加载 ACTIVE 渠道与 ACTIVE 资产，拉取 getOpenCatalog(redis, opts)
// 3. 有界并发 4 逐渠道调用 discoverUnifiedProviderModels(account, { catalog, timeoutMs: 8_000 })：
//    - 对每个 domainStatus：仅当 domainStatus.checkStatus === 'OK' && domainStatus.modelCount > 0 时，
//      筛选该渠道下 modelType === domainStatus.domain 的本地资产与该域上游模型映射，调用 evaluateDomainAssetDrifts(...)
//    - 失败/超时/跳过的域：绝不产出任何资产漂移更新（保留原 drift_status）
//    - 渠道级 last_drift_check_status 汇总：若存在 FAILED_TIMEOUT/FAILED_ERROR 则记对应失败态；
//      否则若全部非内置域均为 SKIPPED_UNSUPPORTED 则记 SKIPPED_UNSUPPORTED；否则记 OK
// 4. 在 withPlatformAdminTransaction 中批量更新 model_providers 巡检状态与受评估 model_assets 的漂移字段
```

---

## 6. Canary 全量切主事务与审计（`apps/api`）

**目标文件**：`apps/api/src/modules/model-gateway/model-gateway-observability.helpers.ts`（或拆分至 `model-gateway-canary.helpers.ts`）

```ts
// Canary 全量切主核心事务（设计示意）
export async function promoteCanaryInTx(
  tx: PlatformTx,
  ctx: TenantContext,
  input: { readonly profileKey: string; readonly tier: 'fixed' | 'fast' | 'pro' },
) {
  // 1. 获取全局网关配置写锁，防止与策略编辑/模型删除并发冲突
  await modelRoutingProfileRepository.acquireConfigWriteLockPlatform(tx);

  const profile = await modelRoutingProfileRepository.findByKeyPlatform(tx, input.profileKey);
  if (!profile) throw AppError.notFound('路由策略不存在');

  const canary = profile.canaryConfigJson;
  const fieldKey =
    input.tier === 'fixed'
      ? 'fixedModelKey'
      : input.tier === 'fast'
        ? 'fastModelKey'
        : 'proModelKey';
  const canaryModelKey = canary?.enabled ? canary[fieldKey] : null;
  if (!canaryModelKey) {
    throw AppError.badRequest('当前档位未配置启用中的灰度模型');
  }

  // 2. 将灰度模型提至目标链首位，原主模型自然顺延为第一备选（去重保留其余备选）
  const promoteChain = (chain: readonly string[], promoted: string): string[] => [
    promoted,
    ...chain.filter((k) => k !== promoted),
  ];

  const nextFixed = input.tier === 'fixed' ? promoteChain(profile.fixedChainJson, canaryModelKey) : profile.fixedChainJson;
  const nextFast = input.tier === 'fast' ? promoteChain(profile.fastChainJson, canaryModelKey) : profile.fastChainJson;
  const nextPro = input.tier === 'pro' ? promoteChain(profile.proChainJson, canaryModelKey) : profile.proChainJson;

  // 3. 关闭当前档位灰度；若策略已无其他档位灰度，则整体关闭 canary.enabled
  const nextCanary: CanaryConfig = {
    ...canary!,
    [fieldKey]: null,
  };
  const hasRemainingTarget = Boolean(
    nextCanary.fixedModelKey || nextCanary.fastModelKey || nextCanary.proModelKey,
  );
  const finalCanary: CanaryConfig = {
    ...nextCanary,
    enabled: hasRemainingTarget,
    startedAt: hasRemainingTarget ? nextCanary.startedAt : null,
  };

  // 4. 校验 958 策略能力强一致契约（防止切主后违背契约）
  // evaluateRoutingProfileContract(...) -> 不合法抛 409

  await modelRoutingProfileRepository.updateCanaryAndChainsPlatform(tx, profile.id, {
    fixedChainJson: nextFixed,
    fastChainJson: nextFast,
    proChainJson: nextPro,
    canaryConfigJson: finalCanary,
    updatedBy: ctx.userId,
  });

  // 5. 写入审计日志（含操作前后快照）
  await auditRepository.append(tx, {
    tenantId: PLATFORM_TENANT_ID,
    actorUserId: ctx.userId,
    action: 'model_gateway.canary.promote',
    targetType: 'model_routing_profile',
    targetId: profile.profileKey,
    traceId: ctx.traceId,
    beforeSnapshot: {
      fixedChainJson: profile.fixedChainJson,
      fastChainJson: profile.fastChainJson,
      proChainJson: profile.proChainJson,
      canaryConfigJson: profile.canaryConfigJson,
    },
    afterSnapshot: {
      tier: input.tier,
      promotedModelKey: canaryModelKey,
      fixedChainJson: nextFixed,
      fastChainJson: nextFast,
      proChainJson: nextPro,
      canaryConfigJson: finalCanary,
    },
  });

  // 事务提交后外部调用 configCache.bumpVersion() 刷新全实例 L1 缓存
}
```

---

## 7. 公共 `Combobox` 远程搜索与双行渲染增强（`packages/ui`，P1-3）

**目标文件**：`packages/ui/src/select.tsx`（修改）、`packages/ui/src/combobox.tsx`（修改）、`packages/ui/src/gallery/registry.ts`（修改）

```ts
// packages/ui/src/select.tsx（增量扩展）
export interface SelectOption {
  readonly value: string;
  readonly label: string;
  /** 可选次行描述（如等宽业务 ID），在 Combobox 双行模式下弱化展示 */
  readonly description?: string;
  readonly disabled?: boolean;
}

// packages/ui/src/combobox.tsx（增量扩展）
export interface ComboboxProps {
  readonly id?: string;
  readonly options: readonly SelectOption[];
  readonly value?: string;
  readonly onValueChange: (value: string) => void;
  /** 可选：受控搜索词变更回调，用于远程检索（如白名单租户选择器） */
  readonly onSearchChange?: (query: string) => void;
  /** 可选：设为 false 时禁用 cmdk 本地过滤，由远端结果直接驱动选项列表（默认 true） */
  readonly shouldFilter?: boolean;
  readonly placeholder?: string;
  readonly searchPlaceholder?: string;
  readonly emptyText?: string;
  readonly disabled?: boolean;
  readonly controlSize?: ControlSize;
  readonly className?: string;
  readonly 'aria-label'?: string;
  readonly 'aria-invalid'?: boolean;
}

// 渲染要点：
// - <Cmdk shouldFilter={shouldFilter ?? true}>
// - <Cmdk.Input onValueChange={onSearchChange} ... />
// - 当 opt.description 存在时，Cmdk.Item 改用 min-h-11 py-1.5 双行布局：
//   主行渲染 opt.label，次行渲染 <span className="truncate font-mono text-caption text-content-muted">{opt.description}</span>
// - 业务表单（RoutingProfileFormModal.tsx）采用「Combobox 选中即追加至已选 Tag 列表」组合模式，
//   遵守门禁 U4/U5，业务层零原生表单控件、零手写搜索浮层。
```
