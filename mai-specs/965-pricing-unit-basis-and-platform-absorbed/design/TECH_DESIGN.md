# 计价规则大基数单价与平台承担策略 技术方案

> Feature：965 | 有效需求来源：[PRD](../spec/PRD.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`HEAD` | 状态：已确认（架构评审 P0/P1/P2 已闭环）

[返回需求简报](../BRIEF.md)

## 需求依据与验收

- **有效需求来源**：[产品需求规格（PRD）](../spec/PRD.md)（FR-01 ~ FR-06、BR-01 ~ BR-05、NFR-01 ~ NFR-02、AC-01 ~ AC-05）。
- **核心约束**：零 DB 表结构迁移（依托既有 JSONB 字段向后兼容）、全 BigInt 整数运算无浮点漂移、多租户 COGS 归属保留真实 `tenantId`、`apps/web-admin` 严格复用 `@lingshu/ui` 原语并遵守 `lingshu-ui-ux` v4 与 `web-design-guidelines`。

## 1. 方案概述

### 1.1 设计目标和设计原则

- **最小可行闭环（MVP）**：在现有 985 计价引擎与 979/978/977 `model-runtime` 底座上做最小正交扩展：
  1. **COGS 轨道**：`FLAT_UNIT` 增加可选正整数分母 `priceBasisUnits`（默认 `1`，上限 `10_000_000`），让“10 元 / 15 万次”无需手动换算即可精确入账。
  2. **Charge 轨道**：`PricingChargeConfig` 增加第三策略 `PLATFORM_ABSORBED`（平台承担，支持 `FLAT_UNIT` 与 `LLM_TOKEN`），对商家返回 `points = 0` 且不影响真实 `costCnyMicros` 核算。
  3. **执行底座**：`model-runtime` 四条管线在候选级识别 `chargeStrategy === 'PLATFORM_ABSORBED'`，跳过 Redis Hold / 积分账本扣减，以真实商家 `tenantId` 走 `COST_ONLY` 写入 `model_invocation_logs`。
  4. **管理端体验**：增量扩展共享 `PricingMeterFormDrawer`、`AdminPricingMeterTab`、`AdminMarginSimulatorPanel`、`WizardStepPricing`，零新增 `@lingshu/ui` 导出。
- **明确不做**：不做亚积分延迟凑整扣分（方案 B）；不修改独立通讯余额账本（`telecom_ledger`）；不改动 PG 表结构 DDL。

### 1.2 整体架构

```mermaid
flowchart TB
    Shared["@lingshu/shared<br/>FLAT_UNIT.priceBasisUnits<br/>ChargingStrategy: PLATFORM_ABSORBED"]
    Billing["@lingshu/billing<br/>calculateUsageMetering (BigInt)<br/>simulatePricingMargin (isPlatformAbsorbed)"]
    Core["@lingshu/core-domains<br/>MeteringService.estimateAndHold 防御校验"]
    Runtime["@lingshu/model-runtime<br/>getActiveMeterPolicy.chargeStrategy<br/>4 管线候选级 PLATFORM_ABSORBED -> 租户级 COST_ONLY"]
    Admin["apps/web-admin<br/>PricingMeterFormDrawer / AdminPricingMeterTab<br/>AdminMarginSimulatorPanel / WizardStepPricing"]

    Shared --> Billing
    Shared --> Core
    Shared --> Runtime
    Shared --> Admin
    Billing --> Core
    Billing --> Runtime
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| ---- | ---------- | ---------- | ------------------- | ---- |
| D1：`priceBasisUnits` 位置与默认值 | 作为 `FLAT_UNIT` `costConfig` 的可选字段（缺省 `1`），不新建第三种 `mode`；存量 JSONB 零迁移 100% 兼容 | 若新建 `BATCH_UNIT` mode，会污染所有 `mode === 'FLAT_UNIT'` 分支与协议映射 | 已确认 | §2.1.1 / §2.3.1 |
| D2：`PLATFORM_ABSORBED` 建模方式 | 作为 `PricingChargeConfig.strategy` 的第三枚举值，与 `COST_MARKUP`、`FIXED_POINTS` 互斥，语义清晰且无需额外布尔开关防冲突 | 若在 `FIXED_POINTS` 中允许 `pointsPerUnit = 0` 表示免扣，会与 BR-07 最低 1 积分兜底及运营误填 `0` 混淆 | 已确认 | §2.1.1 / §2.3.2 |
| D3：`model-runtime` 候选级吸收判定 | 由 `getActiveMeterPolicy` 返回 `chargeStrategy`，在 4 条管线按当前候选动态判定是否跳过 Hold；若从收费主候选切到平台承担备候选，先 `forceCancel` 释放旧 Hold | 仅在入口一次性判定无法覆盖主备策略不同的容灾切换 | 已确认 | §2.3.3 |
| D4：`async-job-engine` 异步提交落库 | 当异步任务选中 `PLATFORM_ABSORBED` 候选时，`transitionStatusPlatform` 同步把 `billingMode` 更新为 `'COST_ONLY'` 且 `holdId = null`，下游轮询终态无需特殊分支即可精确记成本 | 若不更新 `billingMode`，Worker 终态结算会因缺 `holdId` 异常 | 已确认 | §2.3.3 |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计（零 DB 迁移）

仅扩展 `@lingshu/shared` 的 JSONB 契约 Schema（对应 `pricing_meters.cost_config` 与 `pricing_meters.charge_config`）：

1. **`ChargingStrategySchema`**（位于 `packages/shared/src/enums.ts`）：新增 `'PLATFORM_ABSORBED'`。
2. **`PricingCostConfigSchema`**（位于 `packages/shared/src/catalog-pricing.ts` `FLAT_UNIT` 分支）：
   - 新增 `priceBasisUnits: z.number().int().min(1).max(10_000_000).optional()`（语义：每 `priceBasisUnits` 个计费步长块对应 `unitCostMicros` 微元；缺省按 `1` 处理，反序列化旧数据无损）。
3. **`PricingChargeConfigSchema`**（位于 `packages/shared/src/catalog-pricing.ts`）：
   - 新增联合分支 `z.object({ strategy: z.literal('PLATFORM_ABSORBED') })`。
4. **`MarginSimulationReport`**（位于 `packages/billing/src/domain/usage-metering.ts`）：
   - 新增 `readonly isPlatformAbsorbed: boolean`（由后端 `simulatePricingMargin` 返回，前端据此渲染信息态而非红色亏损告警）。
5. **`ModelBillingPort.getActiveMeterPolicy` 返回类型**（位于 `packages/model-runtime/src/types.ts`）：
   - 新增可选字段 `readonly chargeStrategy?: ChargingStrategy`（`createModelBillingAdapter` 返回 `meter.chargeConfig.strategy`）。

#### 2.1.2 数据流设计

1. **普通租户调用 `PLATFORM_ABSORBED` 模型（如 `moderation.check`）**：
   - 正常执行路由解析、套餐并发/TPM 限流池（`rateLimiter.acquireOrThrow`）、熔断器检查；
   - `getActiveMeterPolicy(candidate.modelKey)` 返回 `{ active: true, mode: 'FLAT_UNIT', chargeStrategy: 'PLATFORM_ABSORBED', freeOnFailure }`；
   - `isCostOnlyCandidate = isPlatform || policy.chargeStrategy === 'PLATFORM_ABSORBED'`；
   - 当 `isCostOnlyCandidate && !isAggregated` 时：不调 `estimateAndHold`（若前序候选有 `activeHold` 则先 `forceCancel` 释放），调用成功后调 `calculatePlatformCost` 核算 `costCnyMicros`，写入 `model_invocation_logs`（`tenantId = ctx.tenantId`、`billingMode = 'COST_ONLY'`、`chargedPoints = 0`、`costCnyMicros = 实算值`）；
   - 若为 `AGGREGATED_SUB_CALL`（如 `kb.ingest` 内部触发 `moderation.check`）：正常调 `calculateSubCallMetering`，返回 `{ points: 0, costCnyMicros: 67 }`，父业务 `settleAggregatedCommit` 自然将其成本加总而不增加积分扣减。
2. **失败与部分进度路径**：
   - 当 `isCostOnlyCandidate` 失败但产生真实部分进度（`hasPositiveProgress`）时，同样按 `calculatePlatformCost` 核算部分 `costCnyMicros` 并写入 `model_invocation_logs`，绝不漏记平台真实支出。

#### 2.1.3 接口设计

- 既有管理端 REST 路径（`POST /api/v1/admin/pricing/meters`、`PATCH /api/v1/admin/pricing/meters/:id`、`POST /api/v1/admin/pricing/meters/simulate-margin`）路径与权限不变，自动复用 `@lingshu/shared` 的 `CreatePricingMeterInputSchema` / `UpdatePricingMeterInputSchema` / `SimulatePricingMarginInputSchema`。
- `apps/web-admin/src/api/billing-api.ts` 的 `MarginSimulationReportDto` 同步新增 `readonly isPlatformAbsorbed?: boolean`。

### 2.3 分模块详细设计

#### 2.3.1 `@lingshu/shared` 与 `@lingshu/billing`

- **`packages/shared/src/catalog-pricing.ts`**：
  - `ChargingStrategySchema = z.enum(['COST_MARKUP', 'FIXED_POINTS', 'PLATFORM_ABSORBED'])`。
  - `PricingCostConfigSchema` 的 `FLAT_UNIT` 增加 `priceBasisUnits: z.number().int().min(1).max(10_000_000).optional()`。
  - `PricingChargeConfigSchema` 增加 `z.object({ strategy: z.literal('PLATFORM_ABSORBED') })`。
  - 核对 `CreatePricingMeterInputSchema` / `UpdatePricingMeterInputSchema` 的 `.superRefine()` 校验：确保 `strategy === 'PLATFORM_ABSORBED'` 时对 `LLM_TOKEN` 和 `FLAT_UNIT` 均合法放行（不要求 `pointsPerUnit` 或 `markupBps`）。
- **`packages/billing/src/domain/usage-metering.ts`**：
  - `calculateLlmTokenMetering`：当 `rule.chargeConfig.strategy === 'PLATFORM_ABSORBED'` 时，保留完整 COGS 计算（含峰谷折扣），跳过扣分公式直接返回 `points: 0`。
  - `calculateUsageMetering`（`FLAT_UNIT`）：
    - `basis = BigInt(Math.max(1, flatCost.priceBasisUnits ?? 1))`；
    - `costCnyMicros = ceilDivBigInt(billableUnits * BigInt(flatCost.unitCostMicros), basis)`；
    - 若 `strategy === 'PLATFORM_ABSORBED'`：`points = 0`；
    - 若 `strategy === 'FIXED_POINTS'`：保持原公式并兜底 `>= 1`；
    - 若 `strategy === 'COST_MARKUP'`：在未除缩放分子上单次向上取整 `ceilDivBigInt(billableUnits * BigInt(flatCost.unitCostMicros) * BigInt(markupBps) * planDiscountBps, basis * BigInt(pointFaceValueMicros) * BPS_BIGINT * BPS_BIGINT)`，兜底 `>= 1`；
    - `breakdown` 附带 `priceBasisUnits: Number(basis)`。
  - `simulatePricingMargin`：
    - `isPlatformAbsorbed = params.rule.chargeConfig.strategy === 'PLATFORM_ABSORBED'`；
    - 当 `isPlatformAbsorbed` 为 `true` 时，场景报告 `belowThreshold = false`，顶层 `belowThreshold = false`，`warnings = []`，并输出 `isPlatformAbsorbed: true`。

#### 2.3.2 `@lingshu/core-domains` 与 `@lingshu/capability-hub`

- **`packages/core-domains/src/catalog-pricing/metering.service.ts`**：
  - `estimateAndHold` 与 `meterAndConsume`：在计算 `calc` 前显式检查 `if (rule.chargeConfig.strategy === 'PLATFORM_ABSORBED')`，统一抛出 `AppError.validation({ meterKey: ['平台承担计价规则无需积分预冻结，请走仅记成本通道'] }, '平台承担计价规则无需积分预冻结，请走仅记成本通道')`，杜绝静默无观测黑洞（P1-3）。
  - `settleCommit`：零分释放分支返回 `costCnyMicros: calc.costCnyMicros`（而非硬编码 `0`）（P1-3）。
  - `settleAggregatedCommit`（P0-1）：当 `input.actualPoints === 0 && input.costCnyMicros > 0` 且 `input.breakdown.length > 0`（已通过明细加总一致性校验）时，允许按零分释放父 Hold（不抛 422 卡死父 Hold），且返回结果保留真实 `costCnyMicros: input.costCnyMicros`。
- **`packages/capability-hub/src/services/runtime-bridge.service.ts`（P1-1）**：
  - `toolBillingGate` 的 `preCheckQuota` 与 `holdCredits`：当 `deps.pricingService` 查得 `rule.chargeConfig.strategy === 'PLATFORM_ABSORBED'` 时，前者直接放行 `{ allowed: true, requiredPoints: 0, availablePoints: Number.MAX_SAFE_INTEGER }`，后者直接短路返回 `{ ok: true, holdId: '', estimatedPoints: 0 }`，防止误弹“积分不足”强事务卡。

#### 2.3.3 `@lingshu/model-runtime`

- **`packages/model-runtime/src/types.ts`** 与 **`packages/model-runtime/src/adapters/model-billing.adapter.ts`**：
  - `ModelBillingPort.getActiveMeterPolicy` 返回对象新增 `readonly chargeStrategy?: ChargingStrategy`；适配器透传 `meter.chargeConfig.strategy`。
- **四条执行管线统一支持候选级 `isCostOnly`（P0-2 / P0-3 / P1-2）**：
  1. `modality-pipeline.ts`：循环内维护 `let lastAttemptCostOnly = isPlatform`；每轮候选判定 `const isCostOnly = isPlatform || policy.chargeStrategy === 'PLATFORM_ABSORBED'`；若 `isCostOnly && !isAggregated` 且存在 `activeHold` 则先 `forceCancel` 释放并置 `null`；成功结算、失败 `settlePartialOrReleaseOnFailure` 与两处观测日志均依据 `lastAttemptCostOnly` 写入 `billingMode = 'COST_ONLY'`；聚合失败附带 `partialBillingSummary` 的条件放宽为 `(failureSettlement.points > 0 || failureSettlement.costCnyMicros > 0)`（P1-2）。
  2. `runtime-pipeline.ts`：`cleanupUnsettledHold` 入参新增 `readonly isCostOnly?: boolean`，在 `!activeHold` 且 `(input.isCostOnly || input.ctx.tenantId === PLATFORM_TENANT_ID) && input.producedUsage && input.modelKey` 时核算并记录部分用量 COGS；循环内维护 `let lastAttemptCostOnly = isPlatform`，成功结算、失败清理与观测日志均按 `lastAttemptCostOnly` 决定 `billingMode`（P0-2）。
  3. `stream-pipeline.ts`：循环内维护 `let lastAttemptCostOnly = isPlatform`，跳过 Hold，成功/失败结算与观测日志均按 `lastAttemptCostOnly` 决定 `billingMode` 并传给 `cleanupUnsettledHold`（P0-2）。
  4. `async-job-engine.ts`：
     - `submitAsyncModelJob`：使用循环局部变量 `candidateBillingMode`（不覆写外层 `billingMode`），避免“主候选 `PLATFORM_ABSORBED` 失败 → 切回收费备候选”时误跳过 Hold；选中 `PLATFORM_ABSORBED` 时先释放旧 Hold 并在 `transitionStatusPlatform` 写入 `billingMode: 'COST_ONLY'`、`holdId: null`；
     - `executeSyncImageWithPlanAFailover`（P0-3）：切备候选前调用 `getActiveMeterPolicy(backup.modelKey)`，按 `isBackupCostOnly` 判定是否释放旧 Hold / 新建备 Hold，并在 `transitionStatusPlatform` 同步写入 `billingMode`、`holdId`、`freeOnFailure`。

#### 2.3.4 `apps/web-admin`

- **`billing-labels.ts`**：`CHARGING_STRATEGY_LABELS` 新增 `PLATFORM_ABSORBED: '平台承担（不扣分）'`。
- **`pricing-units.ts`**：新增格式化辅助函数 `formatUnitBasisCostPreview(yuanText, basisText, unitName)`，纯整数/安全格式化输出如 `按每 150,000 次 ¥10.00 计价，折合每次约 ¥0.000067`。
- **`PricingMeterFormDrawer.tsx`**：
  - `STRATEGY_OPTIONS` 增加 `PLATFORM_ABSORBED`；
  - `FLAT_UNIT` 表单增加 `priceBasisUnits`（计价基数）输入与预览文案；
  - 选中 `PLATFORM_ABSORBED` 时隐藏加价倍率/固定点数/套餐折扣配置，展示 `InlineCallout(tone="info")` 说明；提交时构造 `{ strategy: 'PLATFORM_ABSORBED' }`。
- **`AdminPricingMeterTab.tsx`**：列表成本列支持 `priceBasisUnits > 1` 展示（如 `¥10.00 / 150,000 次`），扣分列展示 `Tag(tone="wathet")`「平台承担 · 0 积分」，版本 Diff 同步可读展示 `priceBasisUnits` 与 `PLATFORM_ABSORBED`。
- **`AdminMarginSimulatorPanel.tsx`**：识别 `simReport.isPlatformAbsorbed` 展示平台承担信息态，不误报亏损红线。
- **`WizardStepPricing.tsx`**（及外层向导构建 payload 处）：按量行支持切换「平台承担（不扣分）」与可选计价基数输入。

### 2.4 供评审的代码设计（for review check）

> 以下为设计示意片段（未写入生产源码），展示关键类型、纯函数核心算式与管线分支，供架构评审核对正确性。

```ts
// 1. packages/billing/src/domain/usage-metering.ts（FLAT_UNIT 核心分支示意）
const step = BigInt(Math.max(1, flatCost.unitStep));
const basis = BigInt(Math.max(1, flatCost.priceBasisUnits ?? 1));
const billableUnits = flatCost.roundingMode === 'CEIL' ? ceilDivBigInt(rawQty, step) : rawQty / step;
const rawCostNumerator = billableUnits * BigInt(flatCost.unitCostMicros);
const costCnyMicros = ceilDivBigInt(rawCostNumerator, basis);

if (rule.chargeConfig.strategy === 'PLATFORM_ABSORBED') {
  return {
    points: 0,
    costCnyMicros: toSafeInteger(costCnyMicros, '采购成本'),
    isOffPeak: false,
    breakdown: {
      mode: 'FLAT_UNIT',
      unitName: flatCost.unitName,
      rawQuantity: Number(rawQty),
      billableUnits: Number(billableUnits),
      priceBasisUnits: Number(basis),
      planDiscountBps: Number(planDiscountBps),
      platformAbsorbed: true,
    },
  };
}

const computedPoints =
  rule.chargeConfig.strategy === 'FIXED_POINTS'
    ? ceilDivBigInt(billableUnits * BigInt(rule.chargeConfig.pointsPerUnit ?? 0) * planDiscountBps, BPS_BIGINT)
    : ceilDivBigInt(
        rawCostNumerator * BigInt(rule.chargeConfig.markupBps) * planDiscountBps,
        basis * BigInt(rule.chargeConfig.pointFaceValueMicros) * BPS_BIGINT * BPS_BIGINT,
      );
```

```ts
// 2. packages/model-runtime/src/core/modality-pipeline.ts（候选级判定示意）
const isCandidateCostOnly = isPlatform || policy.chargeStrategy === 'PLATFORM_ABSORBED';
if (isCandidateCostOnly && !isAggregated) {
  if (activeHold) {
    stopRenewWatchdog();
    await deps.billingPort.releaseHold(params.ctx, {
      holdId: activeHold.holdId,
      failureReason: 'FALLBACK_MODEL_SWITCH',
      forceCancel: true,
    });
    activeHold = null;
  }
} else if (!isAggregated) {
  // 原有 Hold / 切换释放逻辑保持不变
}
```

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| -------------- | ---- | -------- | -------- |
| R1：主候选为收费模型已建 Hold，失败切换至 `PLATFORM_ABSORBED` 备候选时忘记释放旧 Hold | 商家冻结额度未释放，直到 15 分钟超时回收 | 4 条管线在进入 `isCandidateCostOnly` 分支前统一检查并 `forceCancel` 释放 `activeHold` | `@lingshu/model-runtime` 切换容灾单测 |
| R2：异步任务 `async-job-engine` 提交选中 `PLATFORM_ABSORBED` 候选但 `model_async_jobs.billing_mode` 仍为 `CREDIT_HOLD_COMMIT` | Worker 终态结算找不到 `holdId` 报错 | `transitionStatusPlatform` 同步写入 `billingMode: 'COST_ONLY'` 与 `holdId: null` | `async-job-engine` 单测 + 代码核查 |
| R3：超低单价 `FLAT_UNIT` 在 `COST_MARKUP` 下先除 `basis` 再算分导致中间取整误差放大 | 1 次调用 `cost=67` 再乘倍率后取整偏大 | 使用 `rawCostNumerator` 在未除 `basis` 上单次 `ceilDivBigInt` | `@lingshu/billing` 边界单测 |
| R4：普通租户恶意高频刷 `PLATFORM_ABSORBED` 审核接口 | 平台 COGS 异常飙升 | 保留完整 `rateLimiter` 限流池与熔断治理，且 `model_invocation_logs` 保留真实 `tenantId` 精确记录 `cost_cny_micros` 供毛利监控预警 | 管线单测验证 `rateLimiter.acquireOrThrow` 与 `tenantId` 落库 |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| ----------------- | -------------- | -------------------------- | ------------------------ |
| 存量 `pricing_meters` JSONB 数据 | 100% 兼容：`priceBasisUnits` 可选缺省为 `1`，既有 `COST_MARKUP`/`FIXED_POINTS` 结构不变 | 无 breaking change | 零 DB 迁移，后端先于或同步于管理端发布即可 |
| 既有 `ModelBillingPort` Mock / 测试桩 | 100% 兼容：`chargeStrategy` 为可选字段，缺省时按非平台承担走既有逻辑 | 无 breaking change | 无需改动无关测试桩 |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| ---- | ------------- | -------------------------- | -------- | ---------------- |
| T1 | `@lingshu/shared`（D1/D2） | 修改 `packages/shared/src/enums.ts`、`packages/shared/src/catalog-pricing.ts` | 无 | `priceBasisUnits` 与 `PLATFORM_ABSORBED` Zod Schema + 类型 + 校验通过 |
| T2 | `@lingshu/billing`（D1/D2） | 修改 `packages/billing/src/domain/usage-metering.ts`、`usage-metering.test.ts` | T1 | 大基数 BigInt 计价（`Math.trunc` 安全转 `BigInt`）、`PLATFORM_ABSORBED` 0 扣分（含 `platformAbsorbed: true`）、`simulatePricingMargin` `isPlatformAbsorbed` 与单测全绿（AC-01/AC-02/AC-04） |
| T3 | `@lingshu/core-domains` & `@lingshu/capability-hub`（FR-06/P0-1/P1-1/P1-3） | 修改 `packages/core-domains/src/catalog-pricing/metering.service.ts`、`packages/capability-hub/src/services/runtime-bridge.service.ts` | T1, T2 | `estimateAndHold`/`meterAndConsume` 对 `PLATFORM_ABSORBED` 抛 422、`settleAggregatedCommit` 放行全平台承担 0 分正成本并保真 COGS、`capability-hub` 工具门禁放行（AC-04） |
| T4 | `@lingshu/model-runtime`（D3/D4） | 修改 `types.ts`、`adapters/model-billing.adapter.ts`、`core/modality-pipeline.ts`、`core/runtime-pipeline.ts`、`core/stream-pipeline.ts`、`core/async-job-engine.ts` 及对应单测 | T1, T2 | 4 管线候选级跳过 Hold、主备切换释放旧 Hold、保留真实 `tenantId` 记 `COST_ONLY`（AC-03） |
| T5 | `apps/web-admin`（FR-05） | 修改 `api/billing-api.ts`、`pages/billing/billing-labels.ts`、`components/pricing/pricing-units.ts`、`components/pricing/PricingMeterFormDrawer.tsx`、`pages/billing/AdminPricingMeterTab.tsx`、`pages/billing/AdminMarginSimulatorPanel.tsx`、`pages/llm-gateway/wizard/WizardStepPricing.tsx`（及向导宿主）与前端单测 | T1, T2 | 管理端大基数与平台承担全链路配置/展示/试算，单测 + 构建 + `web-design-guidelines` 逐行审计通过（AC-05） |
| T6 | 集成验证与工程门禁 | 真机 PG + Redis 集成测试、`pnpm check:constraints`、`typecheck`、构建 | T1–T5 | 全量门禁与真机集成验收通过，零测试数据残留（NFR-01/NFR-02） |
