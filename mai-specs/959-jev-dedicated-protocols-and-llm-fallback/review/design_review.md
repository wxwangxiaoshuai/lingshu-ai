# 959 技术方案评审报告

> Feature：`959-jev-dedicated-protocols-and-llm-fallback` | 评审对象：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) & [design/CODE_DESIGN.md](../design/CODE_DESIGN.md) | 需求真源：[spec/PRD.md](../spec/PRD.md)（2026-12-13 二次复评收口版） | 首评日期：2026-12-13 | 复评日期：2026-12-13

## 总体结论：**通过（二次复评，建议进入实施）**

- **复评结论依据（2026-12-13）**：首轮评审指出的 **2 项 P0 阻断缺陷**、**2 项 P1 重要缺陷**以及 **2 项 P2 建议与 1 项删减项** 已全部在 [TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md) 与 [TECH_DESIGN.html](../design/TECH_DESIGN.html) 中准确修订并对齐真实源码（已补充核验 `packages/model-runtime/src/protocols/presets.ts#L218-L281` 与 `packages/model-runtime/src/adapters/model-billing.adapter.ts#L83-L95`）。当前方案无残留 P0/P1 阻断项，满足 MVP 原则、全部业务规则（`BR-01` ~ `BR-09`）、项目铁律与 `lingshu-ui-ux` 视觉红线，建议通过并进入编码实现。
- **首轮评审结论摘要（历史留档）**：首轮结论为「需要修改」，原因在于发现 `ResolvedModelCandidate.thinkingMode` 缺失、`executeSyncWithGovernance` 平台试跑/聚合/失败兜底分支硬编码 `LLM_TOKEN`、全链超限跳过返回 503 及 `inputGuard` 免 Hold 漏检、内置厂商覆写 `jev` 域自动发现跳过等 4 项 P0/P1 缺陷。
- **审查范围与未覆盖说明**：已核验 `PRD.md`、修订后的 `TECH_DESIGN.md`、`CODE_DESIGN.md`、`TECH_DESIGN.html`、`lingshu-ui-ux` 规范，以及 `packages/db/migrations/`、`packages/model-runtime`（`runtime-pipeline.ts`、`candidate-planner.ts`、`capabilities/jev.ts`、`types.ts`、`presets.ts`、`adapters/model-billing.adapter.ts`、`unified-discovery.ts`、`discovery.ts`、`heuristics.ts`、`error-classifier.ts`）、`packages/shared/src/model-policy-contract.ts`、`packages/db/src/seeds/model-runtime.seed.ts`、`apps/api/src/modules/model-gateway/`、`apps/web-admin/src/pages/llm-gateway/` 真实源码。静态原型与审阅版 HTML 未在浏览器渲染核验，拟议代码尚未进入生产源码编译与真机测试。

---

## 二次复评核验清单（首轮发现闭环）

| 编号 | 首轮发现 | 复评状态 | 复核依据 |
| --- | --- | --- | --- |
| **P0-1** | `ResolvedModelCandidate` 缺 `thinkingMode` 且遗漏 `candidate-planner.ts` | **已解决** | [TECH_DESIGN.md](../design/TECH_DESIGN.md) 1.2/2.1.3/2.3.3/T4 与 [CODE_DESIGN.md](../design/CODE_DESIGN.md) 4.0 已补齐 `ResolvedModelCandidate.thinkingMode` 及 `buildAvailableCandidates` 透传 `asset.thinkingMode` |
| **P0-2** | 平台试跑（`COST_ONLY`）、聚合子调用与 `cleanupUnsettledHold` 硬编码 `LLM_TOKEN` | **已解决** | [TECH_DESIGN.md](../design/TECH_DESIGN.md) 2.1.2/2.3.3/T4/T5 与 [CODE_DESIGN.md](../design/CODE_DESIGN.md) 4.1 已重构四处分支统一使用 `MeteringUsageInput` 与 `activeHold.meterMode`；已核实 `model-billing.adapter.ts#L83-L95` 中 `getActiveMeterPolicy` 未配价时安全返回 `{ active: false, freeOnFailure: true }`，不阻断平台试跑 |
| **P1-1** | 全链 `beforeCandidate` 跳过落回 503 + `inputGuard` 免 Hold 场景漏检 | **已解决** | [TECH_DESIGN.md](../design/TECH_DESIGN.md) 2.1.2/2.3.3/T4/T5 与 [CODE_DESIGN.md](../design/CODE_DESIGN.md) 4.1 已明确 `beforeCandidate` 跳过在 `!lastError` 时记 `422 VALIDATION_FAILED`，并引入独立 `inputGuardChecked` 标志在首次 `executeAttempt` 前统一执行 `inputGuard`（兼顾铁律 8 与 `BR-09`） |
| **P1-2** | 内置厂商 `capabilityOverrides` 覆写 `jev` 域时自动发现静默跳过 | **已解决** | [TECH_DESIGN.md](../design/TECH_DESIGN.md) 2.3.3/T4 与 [CODE_DESIGN.md](../design/CODE_DESIGN.md) 4.3 已合并 `capabilityOverrides` 覆写域、优先读覆写协议 `supportsDiscovery` 并改用 `provider.protocol`；已核实 `presets.ts#L244-L275` 原生支持 `!domainDefault && domainOverride?.protocol` |
| **P2-1 / P2-2 / 删减项** | 权限码与 401/403 语义说明、协议下拉文案与节点卡去重、移除 `model-gateway-observability.helpers.ts` 冗余变更 | **已吸收** | 均已在 [TECH_DESIGN.md](../design/TECH_DESIGN.md) 1.2/2.1.3/2.3.5 与 [TECH_DESIGN.html](../design/TECH_DESIGN.html) 同步收口 |

---

## 首轮关键发现（历史留档，均已闭环）

### [P0-1] `ResolvedModelCandidate` 缺少 `thinkingMode` 字段且 `candidate-planner.ts` 未纳入变更，导致运行时 `always_on` 拦截无法编译/生效

- **证据**：
  - [CODE_DESIGN.md](../design/CODE_DESIGN.md#L468-L471) 在 `capabilities/jev.ts` 的 `beforeCandidate(candidate)` 中读取 `candidate.thinkingMode === 'always_on'`；
  - 真实代码 [types.ts](../../../packages/model-runtime/src/types.ts#L922-L931) 中 `ResolvedModelCandidate` 仅含 `modelKey`、`providerModelId`、`modelType`、`capabilities`、`configJson`、`maxOutputTokens`、`provider`、`mergedParams`，**无 `thinkingMode` 字段**；
  - 真实代码 [candidate-planner.ts](../../../packages/model-runtime/src/core/candidate-planner.ts#L573-L582) 的 `buildAvailableCandidates` 未透传 `asset.thinkingMode`；
  - [TECH_DESIGN.md](../design/TECH_DESIGN.md#L70) 及任务 T4（[TECH_DESIGN.md](../design/TECH_DESIGN.md#L309)）均遗漏 `candidate-planner.ts`。
- **触发条件与影响**：按方案实施直接触发 TypeScript 编译错误；若跳过该字段，则 `BR-03` 运行时兜底拦截对历史/直连 `always_on` 模型失效。
- **可执行动作**：
  1. 在 `TECH_DESIGN.md`（2.1.3、2.3.3、T4）与 `CODE_DESIGN.md` 明确为 `ResolvedModelCandidate` 新增 `readonly thinkingMode: ThinkingMode`；
  2. 将 `packages/model-runtime/src/core/candidate-planner.ts` 加入 T4 变更清单，在 `buildAvailableCandidates` 透传 `thinkingMode: asset.thinkingMode`。

### [P0-2] `executeSyncWithGovernance` 仅覆盖收费 Hold/Commit，平台试跑（`COST_ONLY`）、聚合子调用与 `cleanupUnsettledHold` 仍硬编码 `LLM_TOKEN`

- **证据**：
  - [CODE_DESIGN.md](../design/CODE_DESIGN.md#L443-L455) 仅说明用 `resolveBillingUsage` 覆盖 Hold/Commit 并为 `ActiveHoldState` 增加 `meterMode`；
  - 真实代码 [runtime-pipeline.ts](../../../packages/model-runtime/src/core/runtime-pipeline.ts) 存在四处 `LLM_TOKEN` 硬编码：
    1. `isPlatform === true`（管理端 `JevPlayground` 试跑即走此路径）跳过 `getActiveMeterPolicy`（[runtime-pipeline.ts#L341](../../../packages/model-runtime/src/core/runtime-pipeline.ts#L341)），成功时调用 `settlePlatformCostOnly`（[runtime-pipeline.ts#L83-L102](../../../packages/model-runtime/src/core/runtime-pipeline.ts#L83-L102)、[#L443](../../../packages/model-runtime/src/core/runtime-pipeline.ts#L443)）并硬编码 `mode: 'LLM_TOKEN'`；
    2. `PLATFORM_ABSORBED` 候选同样走 `settlePlatformCostOnly`；
    3. `isAggregated` 聚合子调用在 [runtime-pipeline.ts#L446-L449](../../../packages/model-runtime/src/core/runtime-pipeline.ts#L446-L449) 硬编码传递 `actualLlmUsage`（`mode: 'LLM_TOKEN'`）；
    4. 失败兜底 `cleanupUnsettledHold` 在 [runtime-pipeline.ts#L135](../../../packages/model-runtime/src/core/runtime-pipeline.ts#L135)、[#L176](../../../packages/model-runtime/src/core/runtime-pipeline.ts#L176)、[#L214](../../../packages/model-runtime/src/core/runtime-pipeline.ts#L214) 均硬编码 `mode: 'LLM_TOKEN'`。
- **触发条件与影响**：`jev` 专用小模型推荐默认采用 `FLAT_UNIT`（按次计费）。在管理端 `JevPlayground` 试跑或 `PLATFORM_ABSORBED` / 聚合子调用命中按次计费 `jev` 模型时，会以 `LLM_TOKEN` 入参查询 `FLAT_UNIT` 计价规则，导致成本算为 0 / `costUnpriced: true` 或抛出模式不匹配异常，违反 `FR-05`、`AC-05` 与 `UI-03` 成本展示要求。
- **可执行动作**：
  1. 在 `executeSyncWithGovernance` 中，无论 `isPlatform` 与否，当需要核算成本或提供 `resolveBillingUsage` 时，均通过 `getActiveMeterPolicy(candidate.modelKey)` 获取当前候选的实际 `meterMode`（平台试跑若未配价则不阻断执行，仅在结算时标记 `costUnpriced: true`）；
  2. 重构 `settlePlatformCostOnly`、`calculateSubCallMetering`、`settleCommit` 与 `cleanupUnsettledHold`（含 `isCostOnly` 及分支 ②/③）统一接收 `MeteringUsageInput`（由 `resolveBillingUsage` 生成，缺省回落 `LLM_TOKEN`），彻底消除 `mode: 'LLM_TOKEN'` 硬编码。

### [P1-1] 全链候选被 `beforeCandidate` 跳过时落回 503（违反 `BR-05`），且 `inputGuard` 后置存在免 Hold 场景漏检风险

- **证据**：
  - `PRD.md` `BR-05` 与 [TECH_DESIGN.md](../design/TECH_DESIGN.md#L78)（决策 D2）要求：当候选数超 `maxLabelsPerCall` 跳过且**全链无节点可承接时返回 422**；
  - 真实代码 [runtime-pipeline.ts#L560-L565](../../../packages/model-runtime/src/core/runtime-pipeline.ts#L560-L565) 在循环结束后若 `lastError === null` 默认抛 `503 MODEL_PROVIDER_UNAVAILABLE`，而 [CODE_DESIGN.md](../design/CODE_DESIGN.md#L441-L442) 中 `beforeCandidate` 返回 `skip` 时仅 `continue`，未设置 `lastError`；
  - [CODE_DESIGN.md](../design/CODE_DESIGN.md#L452) 描述在「首次收费候选 `estimateAndHold` 成功后执行 `inputGuard`」，但若首个可执行候选为 `PLATFORM_ABSORBED` 或 `isAggregated`（不创建独立 Hold），将 `inputGuard` 绑定在 `estimateAndHold` 分支内会漏掉普通租户的输入合规门禁，违反 `BR-09`。
- **触发条件与影响**：① 仅配置单个 `jev` 模型且 `options.length > maxLabelsPerCall` 时返回 503 而非 422；② 普通租户调用 `PLATFORM_ABSORBED` 模型时可能绕过输入合规检查。
- **可执行动作**：
  1. `beforeCandidate` 跳过时：仅在 `lastError === null` 时记录 `422 VALIDATION_FAILED`（附带跳过原因）到 `lastError`，避免覆盖前序真实的 503 通道错误，同时保证全链因能力上限跳过时稳定返回 422；
  2. 引入 `let inputGuardChecked = false;` 独立标志，在每轮循环完成 `beforeCandidate` + 计价/Hold 检查后、调用 `executeAttempt` 之前统一执行一次 `inputGuard`（`guardMode === 'bypass_for_compliance'` 照常跳过），兼顾铁律 8（余额预检最前置）与 `BR-09`（全路径不漏检）。

### [P1-2] 内置厂商通过 `capabilityOverrides` 覆写 `jev` 域时，自动发现逻辑会静默跳过 `jev` 域

- **证据**：
  - `PRD.md` `FR-07` 与 [TECH_DESIGN.md](../design/TECH_DESIGN.md#L255) 要求内置厂商账号支持通过 `capabilityOverrides` 追加可选 `'jev'` 域；
  - 真实代码 [unified-discovery.ts#L140-L151](../../../packages/model-runtime/src/protocols/unified-discovery.ts#L140-L151) 仅从 `Object.keys(UNIFIED_VENDOR_CATALOG[account.preset].domains)` 构建 `vendorDomains` 并判断 `supportsDiscovery`；
  - [presets.ts#L30-L205](../../../packages/model-runtime/src/protocols/presets.ts#L30-L205) 中内置厂商目录默认不含 `jev` 域，故即使运营在内置厂商覆写了 `jev_vllm_score`，自动发现仍跳过 `jev` 域（[CODE_DESIGN.md](../design/CODE_DESIGN.md#L533-L543) 仅修改了循环体内的 `modelType` 锁定）。
- **触发条件与影响**：通过内置厂商「能力域覆写」接入 `jev_vllm_score` 时，「自动发现模型」按钮无法发现任何 `jev` 模型。
- **可执行动作**：在 `unified-discovery.ts`（T4）中将 `vendorDomains` 合并 `Object.keys(account.capabilityOverrides)` 中配置了 `protocol` 的能力域，且 `domainSupportsDiscovery` 优先以覆写协议的 `MODEL_PROTOCOL_MANIFEST[override.protocol].supportsDiscovery` 为准。

### [P2-1] 权限码文档笔误与 401/403 故障切换语义对齐说明

- **证据**：
  - `PRD.md` `BR-08` / `AC-07` 写作 `platform.model_gateway.manage`，而真实代码 [model-gateway.routes.ts#L419-L420](../../../apps/api/src/modules/model-gateway/model-gateway.routes.ts#L419-L420) 与 [TECH_DESIGN.md](../design/TECH_DESIGN.md#L181) 为 `admin.model_gateway.manage` / `admin.model_gateway.read`；
  - [CODE_DESIGN.md](../design/CODE_DESIGN.md#L334) `assertOkOrThrow` 将 HTTP `401/403` 归为 `retryable: true`（`MODEL_PROVIDER_UNAVAILABLE`），与现有 [error-classifier.ts#L107](../../../packages/model-runtime/src/domain/error-classifier.ts#L107) 一致（允许主渠道凭证失效时切备渠道），但与 `PRD.md` `FR-02`「4xx 鉴权/参数错误归类为明确异常」措辞存在微差。
- **可执行动作**：实施坚持沿用现有 `admin.model_gateway.*` 权限码；在 `TECH_DESIGN.md` 2.1.3 显式注明「401/403 沿用 `error-classifier.ts` 既有策略计入熔断并允许主备切换，400/422 不可重试」以消除歧义。

### [P2-2] 管理端 UI 规范核查通过，补充两处组件复用细节提示

- **UI 门禁核查结果（`lingshu-ui-ux`）**：
  - 零紫色/零硬编码 Hex、全量复用 `@lingshu/ui`、主行展示可读名称、抽离独立 `JevPlayground.tsx`、纳入 `pnpm check:constraints`（U1–U5）与 `web-design-guidelines` 离线逐行审计，均符合项目硬约束。
- **两处细节建议**：
  1. [UnifiedProviderFormDrawer.tsx#L49-L52](../../../apps/web-admin/src/pages/llm-gateway/UnifiedProviderFormDrawer.tsx#L49-L52) 现有协议下拉项拼接了原始枚举 `(${p})`，与 `PRD.md` `COPY-02`/`COPY-03` 要求的单行短名去研发化略有出入，建议在实现 UI-01 时顺手收口为纯可读名称 `MODEL_PROTOCOL_LABELS[p]`；
  2. [RoutingChainNodeCard.tsx#L52](../../../apps/web-admin/src/pages/llm-gateway/RoutingChainNodeCard.tsx#L52) 已有 `主模型` / `备选 N` 位次标签，叠加 `isJevProfile` 的 `主用 · 专用模型` / `兜底 · 大模型` 时注意对齐原型避免「主模型 + 主用 · 专用模型」双主标签重复。

---

## 事项分级清单（补齐 / 删减 / 保持）

| 分类 | 事项 | 依据与说明 |
| --- | --- | --- |
| **本次必须补齐** | `ResolvedModelCandidate.thinkingMode` 与 `candidate-planner.ts` 透传（P0-1） | 编译阻断 + 运行时 `BR-03` 强约束 |
| **本次必须补齐** | `executeSyncWithGovernance` 全计费分支（`COST_ONLY` / 聚合 / `cleanupUnsettledHold`）适配 `FLAT_UNIT`（P0-2） | 防止管理端试跑与按次计费 `jev` 模型成本错算（`FR-05`、`AC-05`） |
| **本次必须补齐** | 全链 `SKIPPED_CAPABILITY_LIMIT` 返回 422 + `inputGuardChecked` 独立标志防漏检（P1-1） | 对齐 `BR-05`、`BR-09` 与铁律 8 |
| **本次必须补齐** | `unified-discovery.ts` 合并 `capabilityOverrides` 中的 `jev` 域（P1-2） | 保障内置厂商覆写 `jev_vllm_score` 自动发现闭环（`FR-07`） |
| **可以删除 / 简化** | `TECH_DESIGN.md` 1.2 中 `model-gateway-observability.helpers.ts` 无需改动 | 真实代码 [model-gateway-observability.helpers.ts#L191](../../../apps/api/src/modules/model-gateway/model-gateway-observability.helpers.ts#L191)、[#L210](../../../apps/api/src/modules/model-gateway/model-gateway-observability.helpers.ts#L210) 已通过 `...r` / `...row` 自动透传 Drizzle 行字段，零代码变更即可透出 `jevEngineTier` |
| **保持现状（MVP 合理）** | 不增 `vllm`/`jina` 一级预设、不增 `jev_engine_tier` 独立索引、`score` 保持线性均匀权重、零新增第三方依赖 | 满足当前全部 `AC-01` ~ `AC-08` 且无架构债 |

---

## 验证与测试缺口说明

- 现有任务分解（T1–T7）已覆盖单测、真机 PG+Redis 集成测试及双 UI 门禁，建议在 T4/T5 测试用例中**显式补充**：
  1. 管理端平台试跑（`PLATFORM_TENANT_ID`）命中 `FLAT_UNIT` 计价 `jev` 模型时 `costCnyMicros` 正确核算；
  2. 全链仅含 `maxLabelsPerCall = 4` 的 `jev` 模型、入参 6 选项时稳定返回 422 且不计熔断；
  3. 仅挂载 `PLATFORM_ABSORBED` 模型时普通租户仍触发 `inputGuard`（`enforce`）。
- 管理端全链路交互验收（`AC-07`）在实现完成后可按需由编排者安排 `my-create-test-plan` 补齐 UI 验收用例，当前不阻塞设计修订。
