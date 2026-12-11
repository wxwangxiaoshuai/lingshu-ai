# PRD：计价规则大基数单价与平台承担策略

> 状态：已确认 | 负责人：wangxing | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md`

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. 敏感词检测、内容安全护栏等高频超低单价云接口常以“大基数包价”报价（例如 **10 元 / 15 万次**，折合单次仅 `66.67` 微元，约 `¥0.000067`），远低于平台 1 能量点标价（`¥0.01 = 10,000` 微元，1 积分相当于 150 次原始成本）。
  2. 现有 `FLAT_UNIT` 计价规则仅有“起算步长 `unitStep` + 单价 `unitCostMicros`”，缺少“计价基数分母”，无法按供应商报价单无损录入 `10 元 / 15 万次`（设 `unitStep=150000` 配 `CEIL` 会把 1 次调用算成 10 元，配 `FLOOR` 则成本记为 0）。
  3. 现有计量引擎强约束“任一正向物理用量最低扣 1 积分”，且 `model-runtime` 仅对 `PLATFORM_TENANT_ID` 走 `COST_ONLY`，普通租户调用敏感词等平台强制合规能力时既会承受 150 倍溢价与频繁账单噪音，也无法在规则层声明“由平台承担、仅精确核算租户 COGS”。
- **目标**：
  1. 让 `FLAT_UNIT` 支持大基数计价分母（`priceBasisUnits`，默认 `1`），运营可直接按供应商报价单录入“每 N 单位进价 X 元”，底层全 BigInt 精确核算微元成本，100% 兼容存量规则。
  2. 在计价引擎与模型执行底座引入一等策略 `PLATFORM_ABSORBED`（平台承担），使敏感词审核等平台强制风控能力对商家 **0 扣分、跳过 Redis Hold 与积分账本**，同时将真实 `cost_cny_micros` 精确归属至实际租户，支撑单租户毛利分析与异常刷量监控。
  3. 升级管理端共享配价抽屉、计价规则列表、毛利试算面板及新建渠道快捷配价向导，使大基数包价与平台承担策略可直观配置、可读展示、准确试算。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 平台定价运营 | 接入敏感词/内容安全等超低单价云接口 | 作为平台定价运营，我希望直接按供应商报价单填写“每 150,000 次进价 10 元”并选择“平台承担（不扣分）”，以便无需手动换算小数且不对商家乱扣积分 | FR-01, FR-02, FR-05 |
| US-02 | 平台财务/风控运营 | 核算单租户毛利与监控接口刷量 | 作为平台财务运营，我希望商家触发“平台承担”能力的调用虽不扣积分，但在调用观测日志中仍按真实租户记录精确 `cost_cny_micros`，以便核算真实租户毛利率与识别异常消耗 | FR-02, FR-03, FR-04 |
| US-03 | 平台定价运营 | 改价前验证规则毛利与成本 | 作为平台定价运营，我希望在毛利试算面板中试算大基数单价与平台承担规则时，清晰看到预估平台成本与“平台承担项”提示，不被误导为亏损阻断告警 | FR-04, FR-05 |
| US-04 | 平台接入运维 | 通过模型网关向导挂载新审核模型并快捷配价 | 作为平台接入运维，我希望在新建渠道第 3 步快捷配价中，也能对按量计费模型直接选择“平台承担”或填写计价基数，保存即生效 | FR-05 |

## 3. 总体业务流程

### BF-01：大基数单价 + 平台承担规则配置与运行时执行

**参与者与起止**：平台运营在管理端创建/编辑计量计价规则 → 生效入库并刷新缓存 → 商家触发 `model-runtime` 调用 → 跳过积分冻结并按真实租户记录 COGS 结束。

```mermaid
flowchart LR
    A[管理端配置计量规则] --> B[填写大基数进价<br/>如 10 元 / 150,000 次]
    B --> C{选择对外扣分策略}
    C -->|成本加价 / 固定积分| D[正常毛利试算与保存生效]
    C -->|平台承担 PLATFORM_ABSORBED| E[试算展示 0 扣分与平台承担成本<br/>保存生效]
    E --> F[商家运行期触发模型/审核调用]
    F --> G[model-runtime 查询生效规则]
    G --> H[跳过 Redis Hold 与积分账本<br/>billingMode = COST_ONLY]
    H --> I[按 BigInt 精确计算 costCnyMicros<br/>归属真实 tenantId 写入调用日志]
```

**流程说明**：
- 配置阶段（FR-01、FR-05）：运营录入 `unitStep`（默认 1）、`priceBasisUnits`（计价基数，默认 1，如 `150000`）与 `unitCostMicros`（每基数进价微元，如 `10_000_000`），并选择 `PLATFORM_ABSORBED` 策略。
- 运行阶段（FR-02、FR-03）：`model-runtime` 四条执行管线识别 `chargeStrategy === 'PLATFORM_ABSORBED'` 后，对普通租户直接跳过积分预冻结与账本扣减，仅在成功或有真实部分进度时核算 `costCnyMicros` 并写入 `model_invocation_logs`（`billingMode = 'COST_ONLY'`、`chargedPoints = 0`、`tenantId = 真实租户 ID`）。
- 复合聚合阶段（FR-03）：若平台承担能力作为 `AGGREGATED_SUB_CALL` 子调用（如 `kb.ingest` 内部触发 `moderation.check`），子调用返回 `points = 0` 与精确 `costCnyMicros`，自然并入父业务总成本而不虚增商家积分消耗。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 创建/更新/校验 `FLAT_UNIT` 计量规则，或执行用量计量计算 | `costConfig.priceBasisUnits`（可选正整数，范围 `1..10_000_000`，默认 `1`），配合 `unitStep`、`roundingMode`、`unitCostMicros` | COGS 成本计算升级为 `costCnyMicros = ceilDivBigInt(billableUnits * unitCostMicros, priceBasisUnits)`；当 `chargeConfig.strategy === 'COST_MARKUP'` 时，对外扣分基于未除缩放分子单次 `ceilDivBigInt(billableUnits * unitCostMicros * markupBps * planDiscountBps, priceBasisUnits * pointFaceValueMicros * BPS^2)`，消除中间取整误差；未填 `priceBasisUnits` 时默认 `1`，与存量规则结果 100% 一致 | 精确的 `costCnyMicros`、`points` 及 `breakdown`（附带 `priceBasisUnits`） | BR-01, BR-02 |
| FR-02 | 创建/更新计量规则选择 `PLATFORM_ABSORBED` 策略，或对该规则执行计量计算 | `chargeConfig: { strategy: 'PLATFORM_ABSORBED' }`（支持 `FLAT_UNIT` 与 `LLM_TOKEN` 两种 mode） | 计量纯函数 `calculateUsageMetering` 正常核算真实 `costCnyMicros`（全零用量仍为 0），对外扣分固定返回 `points = 0`（不受“最低扣 1 积分”兜底约束） | `UsageMeteringResult { points: 0, costCnyMicros, ... }` | BR-03, BR-04 |
| FR-03 | 普通租户通过 `model-runtime`（同步对话/流式对话/多模态管线/异步作业引擎）调用已绑定 `PLATFORM_ABSORBED` 生效规则的模型 | 正常 `TenantContext`（非 `PLATFORM_TENANT_ID`）与模型调用参数 | 1. 独立调用时：跳过 `estimateAndHold`、`settleCommit`、`releaseHold` 与 `renewHold`，不扣减商家积分、不写入 `credit_ledger`；调用成功（或失败但产生真实部分用量）时，按规则精确计算 `costCnyMicros`，以 `billingMode = 'COST_ONLY'`、`chargedPoints = 0`、`tenantId = ctx.tenantId` 写入 `model_invocation_logs`。<br>2. 复合聚合子调用（`AGGREGATED_SUB_CALL`）时：正常走 `calculateSubCallMetering`，返回 `points = 0` 与精确 `costCnyMicros`，汇入父业务总成本 | 商家 0 扣分、零 Redis Hold 开销、租户级 COGS 精确入账 | FR-02, BR-04, BR-05 |
| FR-04 | 管理端对 `PLATFORM_ABSORBED` 或带 `priceBasisUnits` 规则运行毛利试算（`simulatePricingMargin`） | `draftRule` + `sampleUsage` + `minGrossMarginBps` | 1. 试算报告新增 `isPlatformAbsorbed: boolean` 字段（依据 `rule.chargeConfig.strategy === 'PLATFORM_ABSORBED'`）。<br>2. 当 `isPlatformAbsorbed === true` 时：`points = 0`、`estimatedRevenueMicros = 0`、`costCnyMicros` 精确展示、`belowThreshold = false`，并在 `warnings` 中不输出“毛利率低于红线”误报，前端以信息态提示“平台承担项：不向商家扣分，成本计入租户综合 COGS” | 准确、无误导的毛利/成本试算结果 | FR-01, FR-02, FR-05 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-05 | 运营在管理端 `/billing` 或 `/llm-gateway` 查看/新建/编辑计量规则，或在渠道接入向导第 3 步快捷配价 | 表单填写进价、计价基数、扣分策略 | 原行为：仅支持“单次进价（元）”与“成本加价倍率 / 固定积分单价”两种策略 → 本次行为：<br>1. `PricingMeterFormDrawer`：按量计费模式下新增“计价基数”输入（默认 `1`，提供快捷填入提示如 `10 元 / 150,000 次`），并实时展示折合单次进价；扣分策略新增「平台承担（不扣分）」，选中时隐藏加价倍率/固定点数/套餐折扣区并展示清晰说明。<br>2. `AdminPricingMeterTab`：规则列表与版本对比可读展示“每 N 单位 ¥X”与「平台承担（不扣分）」标签。<br>3. `AdminMarginSimulatorPanel`：识别 `isPlatformAbsorbed` 展示平台承担成本提示态，不误报亏损红线。<br>4. `WizardStepPricing`：按量模型快捷配价支持切换「平台承担（不扣分）」与填写计价基数。 | 管理端全链路支持配置、展示与试算大基数单价及平台承担规则 | FR-01, FR-02, FR-04 |
| FR-06 | 业务代码误对 `PLATFORM_ABSORBED` 规则直接调用 `MeteringService.estimateAndHold` | `meterKey` 指向 `PLATFORM_ABSORBED` 规则 | 原行为：算出 `points = 0` 后抛出含糊的“预估物理用量不能为零” → 本次行为：明确拦截并抛出语义清晰的结构化校验错误（`平台承担计价规则无需积分预冻结，请走仅记成本通道`），避免静默误用或误导排查 | 明确的防御性错误提示 | FR-02, BR-05 |

## 5. UI 视觉与交互（按需）

### UI-01：管理端计量计价抽屉、规则列表、毛利试算与快捷配价向导

**设计依据与原型**：
- 严格遵循 [灵枢 AI 视觉与体验规范 v4](../../../.agents/skills/lingshu-ui-ux/SKILL.md) 与权威设计稿真源 [`docs/design/lingshu-design-v4.html`](../../../docs/design/lingshu-design-v4.html)。
- 本次为现有管理端成熟组件（`PricingMeterFormDrawer`、`AdminPricingMeterTab`、`AdminMarginSimulatorPanel`、`WizardStepPricing`）的增量字段与状态扩展，不改变页面壳层与整体布局结构，全部复用 `@lingshu/ui` 原语（零原生控件、零紫粉系色值、遵守 U1–U5 门禁）。

| 页面区域/控件 | 新增/变更 | 功能与交互说明 | 关联需求 |
|---|---|---|---|
| `PricingMeterFormDrawer` — 按量进价区 | 变更 | 将原单一「单次进价（元）」拆分为同组「进价（元）」+「计价基数（默认 1，如 150000）」；当基数 `> 1` 时，在下方以辅助小字展示人话预览（如「按每 150,000 次 ¥10.00 计价，折合每次约 ¥0.000067」） | FR-01, FR-05 |
| `PricingMeterFormDrawer` — 扣分策略选择器 | 变更 | `SelectInput` 新增第 3 项「平台承担（不扣分）」；选中后隐藏倍率/固定点数/套餐折扣配置，并展示 `InlineCallout(tone="info")` 说明「商家调用不扣能量点，系统仍按真实租户记录采购成本用于毛利与风控监控」 | FR-02, FR-05 |
| `AdminPricingMeterTab` — 规则列表与版本对比 | 变更 | 成本列当 `priceBasisUnits > 1` 时展示 `¥10.00 / 150,000 次`（基数为 1 时保持 `¥0.05 / 次`）；扣分列当策略为 `PLATFORM_ABSORBED` 时展示 `Tag(tone="wathet")`「平台承担 · 0 积分」；版本 Diff 同步可读渲染 `priceBasisUnits` 与 `PLATFORM_ABSORBED` | FR-05 |
| `AdminMarginSimulatorPanel` — 试算结果区 | 变更 | 当返回 `isPlatformAbsorbed === true` 时，展示 `InlineCallout(tone="info")`「平台承担项：本次样本对商家扣 0 积分，平台承担成本 ¥X，不触发单品毛利红线告警」，不展示红色亏损告警条 | FR-04, FR-05 |
| `WizardStepPricing` — 按量快捷配价行 | 变更 | 按量行支持选择扣分方式（「固定点数」/「平台承担」），并支持可选计价基数（默认 1）；选「平台承担」时自动收起点数输入并展示轻提示 | FR-05 |

**状态与反馈**：
- 默认态：`priceBasisUnits` 默认 `'1'`，老规则回显缺省时自动显示 `'1'`，不破坏存量编辑体验。
- 校验态：`priceBasisUnits` 必须为 `1 ~ 10,000,000` 的正整数，非法输入阻止提交并在对应 `FormField` 下方给出简洁错误提示。
- 保存态：沿用现有主按钮 `variant="primary"` loading 态与保存成功 `toast`，不改变热缓存失效语义。

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | `priceBasisUnits` 为 `FLAT_UNIT` 成本配置的可选正整数（`1 <= priceBasisUnits <= 10_000_000`），缺省等价于 `1`；存量 PG `pricing_meters.cost_config` JSONB 记录无需数据迁移即可 100% 向后兼容 | FR-01 |
| BR-02 | COGS 成本与 `COST_MARKUP` 扣分严禁出现浮点运算，全部使用 BigInt 单次向上取整 `ceilDivBigInt`；全零物理用量（`quantity === 0` 或四维 Token 之和为 0）时 `points = 0` 且 `costCnyMicros = 0` | FR-01 |
| BR-03 | `PLATFORM_ABSORBED` 策略下：正向物理用量固定返回 `points = 0`，`costCnyMicros` 照常按真实规则计算；非 `PLATFORM_ABSORBED` 策略继续维持 BR-07「任一正向物理用量最低扣 1 积分」不变量 | FR-02 |
| BR-04 | 租户调用 `PLATFORM_ABSORBED` 模型时，`model_invocation_logs.tenant_id` 必须保留真实商家租户 ID（严禁改写为 `PLATFORM_TENANT_ID`），`billing_mode = 'COST_ONLY'`、`charged_points = 0`、`cost_cny_micros = 实际核算成本`，且不产生任何 Redis Hold 或 `credit_ledger` 流水 | FR-03 |
| BR-05 | 仅管理端定价管理员权限可创建/修改 `PLATFORM_ABSORBED` 规则；普通租户仍受套餐限流池与熔断治理约束（跳过积分扣减绝不等于跳过限流、鉴权或合规门禁） | FR-03, FR-05 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | 零 DB Schema 迁移：依托现有 `pricing_meters.cost_config` / `charge_config` JSONB 字段扩展，无停机迁移风险 | `packages/db` 无新增表结构迁移，存量数据反序列化 100% 通过 |
| NFR-02 | 全仓工程与双 UI 门禁 0 报错：`pnpm check:constraints`（含 U1–U5/T1/T2）、受影响包 `typecheck`、单测、本地真机 PG + Redis 集成测试全绿，以及 `web-design-guidelines` 离线逐行审计 P0/P1 清零 | 实施后自动化命令与逐行审计报告 |

## 7. 范围与边界（Scope）

- **包含**：
  - `@lingshu/shared`：`PricingCostConfigSchema`（`FLAT_UNIT.priceBasisUnits`）、`PricingChargeConfigSchema` / `ChargingStrategySchema`（`PLATFORM_ABSORBED`）、相关 DTO/Schema 导出（FR-01, FR-02）。
  - `@lingshu/billing`：`calculateUsageMetering` 与 `simulatePricingMargin` 纯函数升级及完整单测（FR-01, FR-02, FR-04）。
  - `@lingshu/core-domains`：`MeteringService.estimateAndHold` 对 `PLATFORM_ABSORBED` 的防御性校验、`pricing.service` 兼容透传（FR-06）。
  - `@lingshu/model-runtime`：`ModelBillingPort.getActiveMeterPolicy` 返回 `chargeStrategy`，四大管线（`modality-pipeline`、`runtime-pipeline`、`stream-pipeline`、`async-job-engine`）及 `createModelBillingAdapter` 支持 `PLATFORM_ABSORBED` 走租户级 `COST_ONLY`（FR-03）。
  - `apps/web-admin`：`PricingMeterFormDrawer`、`AdminPricingMeterTab`、`AdminMarginSimulatorPanel`、`WizardStepPricing`、`billing-labels`、`pricing-units` 升级（FR-05）。
- **不包含**：
  - 不实现亚积分跨调用累加器/定时汇总扣分（方案 B 已由用户明确排除）。
  - 不修改独立通讯余额账本（`telecom_ledger`）或套餐 SKU 订阅定价逻辑。
  - 不在本次为特定云厂商硬编码默认 Seed 规则（由运营在管理端按需配置）。
- **依赖**：
  - 依赖既有 985 计价引擎（`packages/billing`、`packages/core-domains`）、979/978/977 模型执行底座（`packages/model-runtime`）及 967 管理端模型网关/计费 UI。

## 8. 研发资源（按需）

### 最终文案（按需）

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | 扣分策略下拉项 / 列表标签 | `平台承担（不扣分）` / `平台承担 · 0 积分` | 固定标签 |
| COPY-02 | `PricingMeterFormDrawer` 选中平台承担提示 | `商家调用不扣能量点，系统仍按真实租户记录采购成本，用于毛利核算与异常用量监控。` | `InlineCallout(tone="info")` |
| COPY-03 | `PricingMeterFormDrawer` 大基数预览 | `按每 {basis} {unit} ¥{yuan} 计价，折合每{unit}约 ¥{perUnit}` | `basis` 千分位整数；`perUnit` 保留有效小数（最多 6 位） |
| COPY-04 | `AdminMarginSimulatorPanel` 平台承担试算提示 | `平台承担项：本次样本对商家扣 0 积分，平台承担成本 ¥{cost}，计入租户综合 COGS，不触发单品毛利红线告警。` | `cost` 由 `microsToYuanString` 格式化 |
| COPY-05 | `MeteringService.estimateAndHold` 防御报错 | `平台承担计价规则无需积分预冻结，请走仅记成本通道` | 422 校验错误 |

### 业务枚举与预置数据（按需）

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `ChargingStrategy` | `COST_MARKUP` | 成本加价倍率 | 原有 |
| `ChargingStrategy` | `FIXED_POINTS` | 固定积分单价 | 原有 |
| `ChargingStrategy` | `PLATFORM_ABSORBED` | 平台承担（不扣分） | 新增；支持 `FLAT_UNIT` 与 `LLM_TOKEN` |
| `FLAT_UNIT.priceBasisUnits` | `1..10_000_000` | 进价计价基数（每多少个计费单位对应 `unitCostMicros`） | 可选，缺省默认为 `1` |

## 9. 验收标准（Acceptance Criteria）

### AC-01：`FLAT_UNIT` 大基数单价精确计算与向后兼容

**关联**：FR-01, BR-01, BR-02

- **Given**：一条 `FLAT_UNIT` 规则配置为 `unitStep = 1, roundingMode = 'CEIL', priceBasisUnits = 150_000, unitCostMicros = 10_000_000`（10 元 / 15 万次）
- **When**：分别以 `quantity = 1`、`quantity = 150_000`、`quantity = 0` 调用 `calculateUsageMetering`；同时对一条不传 `priceBasisUnits` 的旧规则调用 `calculateUsageMetering`
- **Then**：`quantity = 1` 核算 `costCnyMicros = 67`；`quantity = 150_000` 核算 `costCnyMicros = 10_000_000`；`quantity = 0` 核算 `costCnyMicros = 0, points = 0`；旧规则与改动前结果完全一致
- **验证方式**：`@lingshu/billing` 单元测试（含 `COST_MARKUP` 单次 BigInt 取整验证）

### AC-02：`PLATFORM_ABSORBED` 策略 0 扣分且精确核算 COGS

**关联**：FR-02, BR-03

- **Given**：分别配置 `FLAT_UNIT`（10 元 / 15 万次）与 `LLM_TOKEN` 两条规则，其 `chargeConfig = { strategy: 'PLATFORM_ABSORBED' }`
- **When**：以正向物理用量调用 `calculateUsageMetering`
- **Then**：两条规则均返回 `points = 0`，且 `costCnyMicros` 等于按进价配置算出的真实采购成本；非 `PLATFORM_ABSORBED` 规则正向用量仍保持最低扣 1 积分
- **验证方式**：`@lingshu/billing` 单元测试

### AC-03：`model-runtime` 四条管线对 `PLATFORM_ABSORBED` 跳过 Hold 并按真实租户记 COGS

**关联**：FR-03, BR-04, BR-05

- **Given**：普通商家租户调用绑定了 `PLATFORM_ABSORBED` 规则的模型（分别覆盖多模态管线如 `moderation.check`、同步 `chat.invoke`、流式 `chat.stream`、异步作业 `async-job-engine`）
- **When**：发起正常调用，或复合业务 `AGGREGATED_SUB_CALL` 发起子调用
- **Then**：
  1. 独立调用全程不调用 `estimateAndHold` / `settleCommit` / `releaseHold`，返回 `billingSummary = { billingMode: 'COST_ONLY', points: 0, costCnyMicros > 0 }`，调用观测记录保留真实商家 `tenantId`；
  2. `AGGREGATED_SUB_CALL` 返回 `points = 0` 与精确 `costCnyMicros`，不增加父业务扣分但正确累加父业务总成本
- **验证方式**：`@lingshu/model-runtime` 单元测试 + 本地真机 PG + Redis 集成测试

### AC-04：毛利试算与 `MeteringService` 防御校验

**关联**：FR-04, FR-06

- **Given**：管理端提交 `PLATFORM_ABSORBED` 规则草稿进行毛利试算；以及某调用方误对该规则直接调用 `MeteringService.estimateAndHold`
- **When**：执行 `simulatePricingMargin` 与 `estimateAndHold`
- **Then**：`simulatePricingMargin` 返回 `isPlatformAbsorbed: true, belowThreshold: false, warnings: []`，且 `costCnyMicros` 准确；`estimateAndHold` 抛出明确的 422 业务校验错误（COPY-05）
- **验证方式**：`@lingshu/billing` 与 `@lingshu/core-domains` 测试（含真机 PG + Redis 集成验证）

### AC-05：管理端全链路 UI 配置、展示、试算与工程/UI 门禁

**关联**：FR-05, NFR-01, NFR-02

- **Given**：管理端 `/billing` 与 `/llm-gateway` 页面
- **When**：在 `PricingMeterFormDrawer` 配置「每 150,000 次 ¥10.00 + 平台承担（不扣分）」、运行试算并保存，查看规则列表与版本对比，以及在渠道向导第 3 步配置平台承担规则
- **Then**：表单、预览、试算提示、列表展示与版本 Diff 均准确呈现；`pnpm check:constraints`、`typecheck`、前端单测、生产构建及 `web-design-guidelines` 离线逐行审计全部通过
- **验证方式**：前端单测 + 静态门禁 + 构建 + 离线可访问性审计

## 待确认事项

无（方案 A 已由用户确认）。
