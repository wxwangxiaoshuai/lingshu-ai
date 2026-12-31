# 积分规则全业务收口、隐式前缀缓存精简与计价表单修复 技术方案

> Feature：900 | 有效需求来源：[PRD.md](../spec/PRD.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`HEAD` | 状态：待评审

[返回需求简报](../BRIEF.md)

## 需求依据与验收

完整需求与 AC-01 ~ AC-07 均以 [spec/PRD.md](../spec/PRD.md) 为唯一维护源。

## 1. 方案概述

### 1.1 设计目标和设计原则

- **最小闭环**：只修复已证实的写缓存冗余、工具断层、业务硬编码与表单缺陷，不扩张 Batch、5m/1h 多档缓存或阶梯定价。
- **向后兼容**：`pricing_meter_versions` 不可变快照与在途 `credit_holds.meta` 不做破坏性改写，Zod Schema 不加 `.strict()`。
- **复用优先**：GEO 与追爆分别在 `packages/core-domains` 提供统一 metering 适配器工厂，消除 `apps/api` 与 `apps/agent-worker` 重复手写适配代码；UI 全部复用 `@lingshu/ui`，遵守 `lingshu-ui-ux` 零原生控件/零硬编码色值约束与 `web-design-guidelines` 离线逐行审计。

### 1.2 整体架构

```mermaid
flowchart LR
  subgraph Admin["管理端 web-admin"]
    Form["PricingMeterFormModal (三维固定分/独立红利/步长)"]
    Sim["AdminMarginSimulatorPanel (含缓存命中)"]
  end
  subgraph Core["共享与核心领域"]
    Shared["@lingshu/shared (三维 Token 契约)"]
    Billing["@lingshu/billing (usage-metering + seed)"]
    MR["@lingshu/model-runtime (隐式缓存含 Gemini)"]
    AR["@lingshu/agent-runtime (5 层稳定前缀)"]
    Geo["core-domains/geo (createGeoMeteringCreditAdapter)"]
    Viral["core-domains/viral (createViralMeteringSettlementAdapter)"]
  end
  subgraph Workers["执行层"]
    Packs["sys-geo / sys-viral / sys-routine (DOWNSTREAM_SERVICE)"]
    API["apps/api + agent-worker"]
  end
  DB[("PostgreSQL 16 (0074 删列 + 清键)")]
  Form --> Billing --> DB
  Sim --> Billing
  Packs --> Geo
  Packs --> Viral
  Geo --> Billing
  Viral --> Billing
  API --> MR
  API --> AR
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 状态 |
|---|---|---|---|
| D-01 删列 + 清现行 JSONB，保留版本历史快照 | `0074` 删除 `model_invocation_logs.cache_write_tokens` 并清理 `pricing_meters` 现行 JSONB 写缓存键，不动不可变 `pricing_meter_versions` | 备选：全量改写历史快照（违反审计不可变性，拒绝） | 已确认 |
| D-02 5 个总管家工具改为 `meterKey: null, billingOwnership: 'DOWNSTREAM_SERVICE'` | 下游 `geo.probe` / `viral.*` / `model-runtime` 自身负责计费，工具层再配 `agent.llm_step` 会重复扣费或阻塞预检 | 备选：在 Seed 补 `agent.llm_step`（造成双扣，拒绝） | 已确认 |
| D-03 `viral.video_render` 作为聚合父计费项 | 保留现有 `settleAggregatedCommit` 结算 TTS 子调用机制，预冻结金额读 `pricing_meters`（默认 `1 积分/单位 × 估算点数` 或固定单价），`PLATFORM_ABSORBED` 时 0 分跳过 Hold | 备选：硬编码 30（管理端改价不生效，拒绝） | 已确认 |
| D-04 保留 `agent.temp_hire` 与 `storage.overage`，仅归档 `llm.vision-rpa` / `media.video-remix` | 前两者仍有既有单测与历史审批回放代码引用；后两者零生产调用 | 备选：全部删掉（破坏历史审批测试，拒绝） | 已确认 |
| D-05 追爆计费键统一使用点号命名（`viral.deconstruct` / `viral.draft_generate` / `viral.video_render`） | 对齐 `DEFAULT_PRICING_METERS` 全站规范（`kb.ingest` / `geo.probe` / `wecom.*`），原下划线键从未入库 Seed | 备选：继续用下划线（风格不一致，拒绝） | 已确认 |

## 2. 详细设计方案

### 2.1 数据结构与迁移设计

#### `packages/db/migrations/0074_drop_model_cache_write_tokens.sql`
```sql
-- ============================================================================
-- Migration 0074: 移除显式写缓存统计列与现行计价规则中的写缓存字段
-- 规则：全栈仅保留前缀匹配隐式缓存（input_cached_tokens），不再记录或计价显式写缓存。
-- ============================================================================

ALTER TABLE model_invocation_logs
  DROP COLUMN IF EXISTS cache_write_tokens;

UPDATE pricing_meters
SET cost_config = cost_config - 'cacheWritePricePerMillionMicros',
    charge_config = charge_config - 'cacheWritePointsPerMillion'
WHERE (cost_config ? 'cacheWritePricePerMillionMicros')
   OR (charge_config ? 'cacheWritePointsPerMillion');
```
- 零物理外键 DDL，仅做安全删列与 JSONB 键裁剪，可重复幂等执行。
- 同步更新 `packages/db/src/schema/model-runtime.ts`、`model-runtime.repository.ts`、`model-runtime-analytics.repository.ts`（`calls_with_cache` 改为仅判定 `input_cached_tokens > 0`）。

### 2.2 契约与计量引擎（`@lingshu/shared` + `@lingshu/billing`）

- `packages/shared/src/catalog-pricing.ts`：删除 `cacheWritePricePerMillionMicros`、`cacheWritePointsPerMillion`、`cacheWriteTokens`（不加 `.strict()`）；`UpdatePricingMeterInputSchema` 增加 `superRefine` 校验：当同时传 `costConfig` 与 `chargeConfig` 时复用 `getChargeConfigModeViolation(costConfig.mode, chargeConfig)`。
- `packages/shared/src/model-runtime.ts`：修正 `anthropic_messages` 与 `supportsPromptCache` 注释为隐式前缀缓存。
- `packages/billing/src/domain/usage-metering.ts`：精简 `calculateLlmTokenMetering` 为三维 BigInt 单次 `ceilDivBigInt`；保留 `cacheBenefitMode` 与 `offPeakBenefitMode` 独立语义。
- `packages/billing/src/domain/catalog-seed-data.ts`：删除两个预置 LLM 的 `cacheWritePricePerMillionMicros`；新增 `viral.deconstruct`（10 积分/次，成本 40,000 微元）、`viral.draft_generate`（15 积分/次，成本 60,000 微元）、`viral.video_render`（1 积分/积分，聚合父计费项）；移除 `llm.vision-rpa`、`media.video-remix`。
- `apps/api/src/modules/catalog-pricing/catalog-pricing.seed.ts`：将 `llm.vision-rpa`、`media.video-remix` 加入存量平滑归档清单（设为 `ARCHIVED` 并主动失效 Redis 缓存）。

### 2.3 模型与 Agent 运行时（`@lingshu/model-runtime` + `@lingshu/agent-runtime`）

- 移除 `types.ts` 中 `cacheable`；移除 `token-normalizer.ts` 中 `cacheWriteTokens` / `cacheCreationInputTokens`。
- `openai-compat-driver.ts` 移除 `prompt_cache_creation_tokens`，保留 `prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens ?? 0`。
- `vercel-driver.ts` 移除 `anthropic.cacheControl` 注入与 `cacheCreationInputTokens`；新增 Gemini `cachedContentTokenCount` 提取：
  ```ts
  const googleMeta = providerMetadata?.['google'] ?? {};
  const googleUsageMeta = (googleMeta['usageMetadata'] as Record<string, unknown> | undefined) ?? {};
  const cachedInputTokens =
    toNum(openaiMeta['cachedPromptTokens']) ||
    toNum(anthropicMeta['cacheReadInputTokens']) ||
    toNum(googleMeta['cachedContentTokenCount']) ||
    toNum(googleUsageMeta['cachedContentTokenCount']) ||
    0;
  ```
- 清理 `model-runtime` 全量 `capabilities/*`、`core/*`、`protocols/*` 中的 `cacheWriteTokens: 0`。
- `agent-runtime/src/core/{types,context}.ts` 移除 `cacheable`，保留 5 层字节级稳定前缀与工具字典序排序、`stablePrefixHash`。

### 2.4 系统能力包与业务域计费收口

- **工具层（P0）**：`sys-geo.pack.ts`（`geo_trigger_probe`, `geo_draft_syndicate_content`）、`sys-viral.pack.ts`（`viral_feed_and_deconstruct`, `viral_generate_drafts`）、`sys-routine.pack.ts`（`sys_routine_run_now`）全部改为 `meterKey: null, billingOwnership: 'DOWNSTREAM_SERVICE'`。
- **GEO（P1）**：`packages/core-domains/src/geo/adapters.ts` 新增 `createGeoMeteringCreditAdapter({ pricingService, meteringService })`：
  - `estimateCloudProbePoints(ctx, keywordCount)` → 读 `geo.probe` 生效规则 + `calculateUsageMetering`，`PLATFORM_ABSORBED` 返回 `0`。
  - `chargeCloudProbePoints(ctx, { keywordCount, idempotencyKey })` → 忽略入参硬编码 `points`（改可选），`PLATFORM_ABSORBED` 跳过，否则 `meteringService.meterAndConsume`。
  - `geo-probe.service.ts` 两处预检（`coldStartDiagnose` 与 `triggerProbe`）均使用动态 `estimateCloudProbePoints`（无注入时回退 `5 * keywordCount` 兼容纯单测），`requiredPoints > 0` 时传完整 `ctx` 调用 `creditPrecheck.assertSufficientPoints(ctx, requiredPoints)`（同步校验冻结与退款暂停桶）。
  - `apps/api/src/app.ts` 与 `apps/agent-worker/src/worker-app.ts` 优先装配 `createGeoMeteringCreditAdapter`（当 `pricingService` 与 `meteringService` 均就绪时）。
- **追爆（P1）**：`packages/core-domains/src/viral/adapters.ts` 新增 `createViralMeteringSettlementAdapter({ pricingService, meteringService })`：
  - `estimatePoints(ctx, { meterKey, quantity })` → 读 `pricing_meters` + `calculateUsageMetering`（`PLATFORM_ABSORBED` 返回 `0`）。
  - `reserveHold` 返回 `{ holdId: string | null }`：`PLATFORM_ABSORBED` 返回 `{ holdId: null }`；否则走 `meteringService.estimateAndHold`（`viral.video_render` 使用 `quantity: estimatedPoints` 基线，拆解/生稿使用 `quantity: 1`）。
  - `settleHold` → `meteringService.settleCommit`（`actualUsage: { mode: 'FLAT_UNIT', quantity: actualQuantity ?? 1 }`，自动带入锁定费率快照与真实 `costCnyMicros`）。
  - `releaseHold` → `meteringService.releaseHold(..., { forceCancel: true })`。
  - `viral-draft.service.ts` 切换计量键为 `viral.deconstruct`、`viral.draft_generate`、`viral.video_render`，预检优先调用 `estimatePoints`；`requiredPoints === 0` 时跳过余额拦截与 Hold；`prepareRenderJob` 无 Hold 时 `settlementStatus` 初始置 `SETTLED`。
  - `viral-video-render.handler.ts`（同步修复 P0-1）：支持 `holdId: string | null`（`PLATFORM_ABSORBED` 跳过 `!holdId` 断言）；无 Hold 时 `deps.speech.synthesize` 的 `billingContext` 切换为 `{ mode: 'PLATFORM_WAIVED', reason: 'VIRAL_VIDEO_RENDER_PLATFORM_ABSORBED' }`（仅记 COGS 不扣费），失败/取消分支无论有无 Hold 均更新终态（无 Hold 时 `settlementStatus: 'RELEASED'` 或 `'SETTLED'`，不滞留 `PENDING`）。
  - `apps/api/src/app.ts`（`sharedViralModule` 构造处与 `registerMerchantViralRoutes.reserveRenderHold`）以及 `apps/agent-worker/src/worker-app.ts`（`viralCoreDeps.creditSettlement`）三处统一复用 `createViralMeteringSettlementAdapter`，放宽 `viral.routes.ts` 的 `reserveRenderHold` 返回类型为 `{ readonly holdId: string | null }`。

### 2.5 管理端 UI 表单与观测清理

- `apps/api/src/modules/model-gateway/model-gateway-observability.helpers.ts`：`computeCacheNetSavingsMicros` 仅按 `(cachedTokens * (uncachedRate - cachedRate)) / 1_000_000n` 计算（`uncachedRate > cachedRate` 时累加）。
- `apps/api/src/modules/model-gateway/model-gateway.service.ts`、`apps/web-admin/src/api/model-gateway-api.ts`、`apps/web-admin/src/pages/llm-gateway/InvocationDetailModal.tsx`、`BatchQuickPricingPanel.tsx`：移除全部 `cacheWrite*` 字段与展示；「能量点」顺手统一为「积分」。
- `apps/web-admin/src/components/pricing/*`：
  - `pricing-meter-form.model.ts`（必要时拆出 options/types 子文件保 ≤ 300 行）：拆分 `cacheBenefitMode` 与 `offPeakBenefitMode`；新增 `inputUncachedPointsPerMillion`、`inputCachedPointsPerMillion`、`outputPointsPerMillion`、`unitStepText`、`roundingMode`；删除 `cacheWriteYuan`。
  - `PricingMeterBasicFields.tsx` / `PricingMeterAdvancedSection.tsx` / `pricing-meter-form.builders.ts` / `PricingMeterFormModal.tsx`：完整绑定新字段与校验，严格非负整数解析替代 `|| 200` / `|| 1`，补全 `hasCustomAdvanced` 判定，删除 `basePoints * 4` 与合并覆写逻辑，透传 `supportsPromptCache` 至 `AdminMarginSimulatorPanel`。
  - `AdminMarginSimulatorPanel.tsx`：新增 `supportsPromptCache?: boolean`，启用时展示「缓存命中 Tokens」（默认 0）并透传试算接口；「能量点」统一为「积分」。
  - `AdminPricingMeterTab.tsx`：优化 `LLM_TOKEN + FIXED_POINTS` 展示。
- `apps/web-merchant/src/pages/billing/credit-labels.ts`：补齐中文标签映射。

## 3. 风险评估与回滚

| 风险 | 影响 | 缓解措施 |
|---|---|---|
| 历史 `pricing_meter_versions` 或在途 `credit_holds` 含旧写缓存字段 | 结算或查版本抛校验错误 | Zod Schema 禁止 `.strict()`，自动忽略未知键 |
| `0074` 删列前旧进程仍在运行写入 `cache_write_tokens` | 短暂 INSERT 失败 | 先发布代码（停止读写该列），再执行 `0074` 删列 |
| 测试污染本地共享 `pricing_meters` | 后续测试拿到错价 | 集成测试在 `finally` 还原规则或删临时规则并失效 Redis 缓存 |
| 文件行数超 300 行触发门禁 | `pnpm check:constraints` 失败 | 编辑时严控行数，必要时拆分 helper 子模块 |

**回滚**：代码直接 `git revert`；若需回滚 `0074` 列，可执行 `ALTER TABLE model_invocation_logs ADD COLUMN cache_write_tokens INTEGER NOT NULL DEFAULT 0;`。

## 4. 兼容性考量

| 端/版本 | 兼容性 | 说明 |
|---|---|---|
| `pricing_meter_versions` 历史快照 | 兼容 | 不改写历史行，读取时 Zod 忽略旧键 |
| `model_invocation_logs` | 需先发代码再跑 `0074` | 消除过渡期 INSERT 报错 |
| `web-admin` 管理端 | 配套发版 | 与 API 移除 `cacheWritePricePerMillionMicros` / `cacheWriteTokens` 同步上线 |
| `web-merchant` 商家端 | 向后兼容 | 仅新增中文流水标签映射 |

## 5. 任务分解

1. `T1`：迁移 `0074` 与 `@lingshu/db` 删列清理（`schema/model-runtime.ts`, `model-runtime.repository.ts`, `model-runtime-analytics.repository.ts`）
2. `T2`：`@lingshu/shared` + `@lingshu/billing` 契约精简、三维计量、追爆 Seed 新增、废弃规则移除与单测更新
3. `T3`：`@lingshu/model-runtime` + `@lingshu/agent-runtime` 去显式写缓存 + Gemini 隐式缓存解析
4. `T4`：5 个总管家工具移除 `agent.llm_step` 并标 `DOWNSTREAM_SERVICE`
5. `T5`：GEO `geo.probe` 与追爆 `viral.*` 计费全量收口至 `pricing_meters` + `meteringService`；`catalog-pricing.seed.ts` 平滑归档旧规则；商家端 `credit-labels.ts` 补齐中文标签
6. `T6`：`apps/api` 模型网关观测清理 + `apps/web-admin` 计价表单/快速配价/毛利试算/调用详情修复 + 单测
7. `T7`：清理全仓测试中的 `cacheWrite*` 字段，执行 `pnpm check:constraints`、受影响包 build/typecheck、全量单测、`web-design-guidelines` 离线逐行审计
8. `T8`：本地真机 PG 16 + Redis 7 执行 `0074` 与受影响集成测试（含 GEO/追爆动态改价验收）
9. `T9`：独立 `code-review` 评审修复闭环，更新 `BRIEF.md`/`ROADMAP.md` 并本地 `git commit`（不 push）
