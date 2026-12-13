# JEV 轻量裁决模型标准协议与 LLM 兜底引擎 技术方案

> Feature：959-jev-dedicated-protocols-and-llm-fallback | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（2026-12-13 复评收口版） | Profile：`standard` | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@862b415` | 状态：待复评（已按首轮评审修订）

[返回需求简报](../BRIEF.md) · [查看代码设计附录](CODE_DESIGN.md)

## 需求依据与验收

本方案严格基于 [spec/PRD.md](../spec/PRD.md)（含 2026-12-13 已确认的 4 项产品决策与二次复评收口结论）编写，覆盖全部功能需求 `FR-01` ~ `FR-11`、UI 规格 `UI-01` ~ `UI-04`、业务规则 `BR-01` ~ `BR-09`、非功能约束 `NFR-01` ~ `NFR-05` 与验收标准 `AC-01` ~ `AC-08`：

- **必做范围**：`packages/shared`（`jev` 主类型/协议/配置 Schema/引擎层级/契约校验）、`packages/db`（`jev_engine_tier` 观测列、0022 迁移与 `compliance.candidate_scorer` 存量兼容、`jev.default` 系统策略 Seed）、`packages/model-runtime`（零依赖 `jev_vllm_score` / `jev_jina_classify` 双协议驱动、通用校准函数、`jev` 双层执行与双模式计费适配、自动发现主类型锁定）、`apps/api`（控制面 `always_on` 思考模型拦截、`/model-gateway/playground/jev` 三原语增强与观测透出）、`apps/web-admin`（UI-01 ~ UI-04 抽屉改造与独立 `JevPlayground` 组件）。
- **不做范围**：不新增 `vllm` / `jina` 一级厂商预设；不含 GPU 部署/模型微调/离线评测平台；不破坏现有业务模块调用 `runtime.jev.{choice,noul,score}` 的签名；不涉及商家端与桌面端界面。
- **验收追溯**：详见第 5 节任务分解中与 `AC-01` ~ `AC-08` 的逐项映射。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **MVP 与最大化复用**：沿用系统既有统一厂商账号（`capabilityOverrides`）、声明式 Manifest（`MODEL_TYPE_MANIFEST` / `MODEL_PROTOCOL_MANIFEST`）、同步治理管线（`executeSyncWithGovernance`）与 Redis 熔断/限流组件，仅做最小增量扩展，不另起平行管线或新基础设施。
2. **零新增第三方依赖（`NFR-04`）**：`jev_vllm_score` 与 `jev_jina_classify` 驱动基于 Node 24 原生 `fetch` + 既有 `assertSafeUpstreamUrl` SSRF 校验实现。
3. **三层无缝同构与绝对不变量（`BR-02` ~ `BR-06`）**：
   - `dedicated_model`（专用小模型）与 `llm_logprobs` 均输出 `calibrated: true`；`llm_structured_fallback` 为节点内降级，强制 `calibrated: false` 且 `confidenceBps <= 8000`；所有概率分布为非负整数且总和严格等于 `10000`。
   - 逾额预校验/预冻结最前置（0 次外部调用即拦截余额不足）；支持同链内 `FLAT_UNIT`（按次）与 `LLM_TOKEN`（按词元）跨模式准确结算。
   - 保留 `guardMode: 'enforce' | 'bypass_for_compliance'` 防递归契约，双重拦截 `thinkingMode === 'always_on'` 模型，并对 `toggleable` 思考模型在 JEV 兜底时强制关闭思考。
4. **UI 规范与双 Skill 门禁（`NFR-05`）**：严格遵循 `.agents/skills/lingshu-ui-ux/SKILL.md` 与 `docs/design/lingshu-design-v4.html`、静态原型 [spec/prototype/index.html](../spec/prototype/index.html)，业务层零原生表单控件、零紫色、零硬编码 Hex、主行展示人类可读名称；任务分解中强制包含 `pnpm check:constraints`（U1–U5）与 `web-design-guidelines` 离线逐行审计。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Admin["apps/web-admin（管理端模型网关）"]
        UI1["UI-01: UnifiedProviderFormDrawer\nModelAssetFormDrawer"]
        UI2["UI-02: RoutingProfileFormDrawer\nRoutingChainNodeCard"]
        UI3["UI-03: ModelPlaygroundDrawer\n-> playground/JevPlayground"]
        UI4["UI-04: InvocationDetailDrawer"]
    end

    subgraph Api["apps/api（控制面 & BFF）"]
        Routes["model-gateway.routes.ts\n/playground/jev 三原语增强"]
        Svc["model-gateway.service.ts\nalways_on 思考模型拦截"]
    end

    subgraph Runtime["packages/model-runtime（执行底座）"]
        JevCap["capabilities/jev.ts\nchoice / noul / score 双层调度"]
        Planner["core/candidate-planner.ts\n透传 thinkingMode"]
        Pipe["core/runtime-pipeline.ts\n全路径双模式计费 + beforeCandidate + inputGuard"]
        Driver["protocols/jev-driver.ts（新增）\njev_vllm_score & jev_jina_classify"]
        Calib["domain/jev-calibrator.ts\ncalibrateFromRawScores + logprobs"]
        Disc["protocols/unified-discovery.ts\n合并覆写域 + jev 主类型锁定"]
    end

    subgraph Foundation["packages/shared & packages/db"]
        Shared["model-runtime.ts & model-policy-contract.ts\nSSOT 类型/协议/契约校验"]
        DB["schema/model-runtime.ts & 0022 迁移\njev_engine_tier + jev.default Seed"]
    end

    Admin --> Api
    Api --> Runtime
    JevCap --> Pipe
    Pipe --> Planner
    JevCap --> Driver
    JevCap --> Calib
    Runtime --> Foundation
    Api --> Foundation
```

**新增 / 修改 / 复用边界**：
- **新增**：`packages/model-runtime/src/protocols/jev-driver.ts`（双协议原生 HTTP 驱动）、`packages/db/migrations/0022_model_runtime_jev_dedicated_protocols.sql`（观测列 + 存量平滑迁移）、`apps/web-admin/src/pages/llm-gateway/playground/JevPlayground.tsx`（三原语独立试跑视图）。
- **增量修改**：`packages/shared`（`model-runtime.ts`、`model-policy-contract.ts`）、`packages/db`（`schema/model-runtime.ts`、`repositories/model-runtime.repository.ts`、`seeds/model-runtime.seed.ts`）、`packages/model-runtime`（`types.ts`、`domain/jev-calibrator.ts`、`core/candidate-planner.ts`、`core/runtime-pipeline.ts`、`capabilities/jev.ts`、`protocols/discovery.ts`、`protocols/unified-discovery.ts`、`index.ts`）、`apps/api`（`model-gateway.service.ts`、`model-gateway.routes.ts`；注：`model-gateway-observability.helpers.ts` 已自动透传 Drizzle 行字段，零改动即可透出 `jevEngineTier`）、`apps/web-admin`（`model-gateway-api.ts`、`UnifiedProviderFormDrawer.tsx`、`ModelAssetFormDrawer.tsx`、`RoutingProfileFormDrawer.tsx`、`RoutingChainNodeCard.tsx`、`ModelPlaygroundDrawer.tsx`、`InvocationDetailDrawer.tsx`）。
- **直接复用**：`createRedisCircuitBreaker`、`createRedisRateLimiter`、`createModelBillingAdapter`、`assertSafeUpstreamUrl`、`resolveEffectiveProviderEndpoint`、`buildOpenAiCompatThinkingBodyFields` / `buildVercelThinkingProviderOptions`、`@lingshu/ui` 全量组件（`Drawer` / `SegmentedControl` / `SelectInput` / `InlineCallout` / `StepRail` / `Tag` / `Progress` 等）。

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| --- | --- | --- | --- | --- |
| D1：双模式计费与候选跳过落地位置 | 增量扩展 `executeSyncWithGovernance`（新增可选 `resolveBillingUsage`、`beforeCandidate` 钩子与 `jevEngineTier` 字段），复用既有 `guardMode`、限流、熔断与 `ModelExecutionMeta` 契约 | 备选：让 JEV 切去 `modality-pipeline.ts`，但需重复搬运 `guardMode`、`jevCalibrated`、`ModelExecutionMeta` 并破坏与 `chat` 的元信息一致性；增量扩展对 `chat.invoke` 零回归 | 已确认（向后兼容默认回落 `LLM_TOKEN`） | [2.3.3](#233-执行底座packagesmodel-runtime) / [CODE_DESIGN.md](CODE_DESIGN.md#模块四同步治理管线扩展与双层-jev-引擎packagesmodel-runtime) |
| D2：候选数超 `maxLabelsPerCall` 处理 | 在 `beforeCandidate` 阶段（落地 Hold 之前）检查 `options.length > jevConfig.maxLabelsPerCall`，记 `status: 'SKIPPED_CAPABILITY_LIMIT'` 跳过且不计熔断，顺延交由链内兜底 LLM；全链跳过则抛 422 | 备选：进入 `executeAttempt` 抛特殊异常再识别，但会徒增一次无意义的 `estimateAndHold` + `releaseHold` Redis/PG 往返 | 已确认（严格满足 BR-05） | [2.1.2](#212-数据流设计) / [CODE_DESIGN.md](CODE_DESIGN.md#模块四同步治理管线扩展与双层-jev-引擎packagesmodel-runtime) |
| D3：`score` 原语自定义有序标尺权重映射 | `JevScoreRequest` 新增可选 `criteria?: readonly JevChoiceOption[]`（2~26 档），第 `i` 档权重确定性映射为 `Math.round((i / (N - 1)) * 10_000)`；缺省 5 档 `S1~S5` 精确为 `0 / 2500 / 5000 / 7500 / 10000` | 备选：允许自定义每档权重，但超出 PRD 需求且增加表单与校验复杂度；线性均匀映射足够满足当前验收且向后兼容 | 已确认（对齐 FR-03） | [2.3.3](#233-执行底座packagesmodel-runtime) |
| D4：自动发现主类型锁定策略 | 在 `unified-discovery.ts` 与 `discovery.ts` 中，凡 `MODEL_PROTOCOL_MANIFEST[protocol].serviceType === 'jev'` 时直接锁定 `modelType = 'jev'`，跳过 `classifyModelTypeById` 启发式 | 备选：修改 `classifyModelTypeById` 正则，但开源 `bge-reranker-*` 模型同时被用于 Rerank 与 JEV Score，靠名称无法区分，按协议归属锁定是唯一无歧义方案 | 已确认（严格满足 BR-03） | [2.3.3](#233-执行底座packagesmodel-runtime) |
| D5：管理端三原语试跑组件拆分 | 抽离独立组件 `apps/web-admin/src/pages/llm-gateway/playground/JevPlayground.tsx`，对齐同目录 `ImageGenPlayground` / `AsrPlayground` 模式，供 `jev` 与 `llm` 试跑共同复用 | 备选：继续堆砌在 `ModelPlaygroundDrawer.tsx`（已超 1000 行），违背单文件可读性与低耦合约束 | 已确认（满足 FR-08 / FR-11） | [2.3.5](#235-管理端前端appsweb-admin) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

1. **数据库表结构变更（零物理外键、强制中文 `COMMENT`）**：
   - `model_invocation_logs` 新增 1 列（无额外索引需求，按 `id` 详情页与时间窗查询复用现有索引）：

| 表名 | 新增列 | 类型 | 可空 / 默认 | 中文 COMMENT |
| --- | --- | --- | --- | --- |
| `model_invocation_logs` | `jev_engine_tier` | `text` | 可空（`NULL`） | `轻量裁决实际命中的引擎层级：dedicated_model / llm_logprobs / llm_structured_fallback` |

2. **存量数据幂等兼容迁移（`0022_model_runtime_jev_dedicated_protocols.sql`）**：
   - 检查 `model_routing_profiles` 中 `profile_key = 'compliance.candidate_scorer' AND deleted_at IS NULL` 的记录：
     - 将其 `fixed_chain_json` 中已引用的 `model_assets`（`model_type = 'llm' AND deleted_at IS NULL`）里尚未包含 `'jev'` 能力标签的行，幂等追加 `'jev'`：`capabilities = capabilities || '["jev"]'::jsonb`。
     - 将 `compliance.candidate_scorer` 的 `required_capabilities` 更新为 `'["jev"]'::jsonb`（仅当尚未等于 `'["jev"]'::jsonb` 时更新）。
   - 系统策略 Seed（`packages/db/src/seeds/model-runtime.seed.ts`）：
     - 新增 `jev.default`（`profileType: 'system'`, `ownerModule: 'general'`, `requiredCapabilities: ['jev']`, `routingMode: 'fixed'`, `modalityPolicyJson: null`, `thinkingPolicy: 'off'`, `defaultMaxOutputTokens: 256`, `attemptTimeoutMs: 10_000`, `totalTimeoutMs: 25_000`, `poolOverride: null`）。
     - 同步更新 `compliance.candidate_scorer` Seed 定义的 `requiredCapabilities: ['jev']` 与 `modalityPolicyJson: null`。

3. **共享 SSOT 类型与配置结构（`packages/shared/src/model-runtime.ts`）**：
   - `ModelType` 新增 `'jev'`；`ModelKeyPrefix` 新增 `'jev'`；`ModelCapability` 新增 `'jev'`；`ModelWireProtocol` 新增 `'jev_vllm_score'`、`'jev_jina_classify'`。
   - `JevScoreNormalization = 'auto' | 'sigmoid' | 'probability'`；`JevEngineTier = 'dedicated_model' | 'llm_logprobs' | 'llm_structured_fallback'`。
   - `JevModelConfigSchema`（存入 `model_assets.config_json`）：
     - `maxInputTokens`: `int [128..131072]`，默认 `8192`（`fieldGroup: 'basic'`）
     - `maxLabelsPerCall`: `int [2..64]`，默认 `26`（`fieldGroup: 'basic'`）
     - `calibrationTemperatureBps`: `int [1000..50000]`，默认 `10000`（`fieldGroup: 'advanced'`）
     - `scoreNormalization`: `'auto' | 'sigmoid' | 'probability'`，默认 `'auto'`（`fieldGroup: 'advanced'`）
   - `ModelAttemptTrace.status` 新增 `'SKIPPED_CAPABILITY_LIMIT'`。

#### 2.1.2 数据流设计

```mermaid
sequenceDiagram
    autonumber
    participant Caller as 业务模块 / 管理端试跑
    participant Jev as capabilities/jev.ts
    participant Pipe as executeSyncWithGovernance
    participant Bill as ModelBillingPort
    participant CB as RedisCircuitBreaker
    participant Driver as protocols/jev-driver.ts
    participant LLM as ProtocolExecutor (LLM)

    Caller->>Jev: choice / noul / score (单 prompt + options/criteria)
    Jev->>Jev: 全局参数校验 (2 <= count <= 26)，非法直接 422
    Jev->>Pipe: 解析候选链（透传 thinkingMode） + 限流 lease
    loop 遍历候选链 (先 jev 专用模型，后 llm 兜底模型)
        Pipe->>Jev: beforeCandidate(candidate)
        alt jev 模型且 count > maxLabelsPerCall
            Pipe->>Pipe: 记 SKIPPED_CAPABILITY_LIMIT（不计熔断、不建 Hold）；若 lastError 为空则记 422，continue
        else llm 模型且 thinkingMode === 'always_on'
            Pipe-->>Caller: 抛 422 拦截（BR-03）
        end
        Pipe->>Bill: 查询当前候选 meterMode；非平台且非免 Hold 时切链释放旧 Hold 并按新 mode 建 Hold（最前置拦截余额不足）
        alt 未执行过 inputGuard 且 guardMode !== 'bypass_for_compliance'
            Pipe->>Pipe: inputGuard.checkInput(plainText)（全路径仅执行一次，覆盖免 Hold 场景）
        end
        alt candidate.modelType === 'jev'
            Jev->>Driver: scoreCandidates (vLLM /score 或 Jina /classify)
            alt 上游成功
                Driver-->>Jev: rawScores + inputTokens
                Jev->>Jev: calibrateFromRawScores -> dedicated_model (calibrated: true)
            else 超时 / 429 / 5xx / 非法响应
                Pipe->>CB: recordFailure + 记入 fallbackTraceJson，切下一候选
            end
        else candidate.modelType === 'llm'
            Jev->>LLM: 强制 enableThinking=false；优先 logprobs
            alt 返回有效 topLogprobs
                Jev->>Jev: calibrateFromLogprobs -> llm_logprobs (calibrated: true)
            else 缺失或不支持 logprobs（节点内降级）
                Jev->>LLM: 结构化 JSON 自评 -> llm_structured_fallback (calibrated: false, <= 8000 bps)
            end
        end
    end
    Pipe->>Bill: 按实际成功节点 meterMode (FLAT_UNIT/LLM_TOKEN) settleCommit
    Pipe->>Pipe: 异步落盘 model_invocation_logs（含 jev_calibrated & jev_engine_tier）
    Pipe-->>Caller: 统一返回结果（含 probabilities / engineTier / meta.attempts）
```

**关键失败路径与不变量说明**：
- **余额不足最前置 + 合规门禁不漏检（`BR-06` / `BR-09` / `AC-05`）**：在候选循环内，每个候选依次通过 `beforeCandidate` → 查询 `getActiveMeterPolicy(candidate.modelKey)` 获取实际 `meterMode` → 收费候选立即 `estimateAndHold`（余额不足直接抛 `INSUFFICIENT_POINTS`，0 次外部调用）→ 通过独立标志 `inputGuardChecked` 在首次进入 `executeAttempt` 前执行一次 `inputGuard`（`guardMode === 'bypass_for_compliance'` 照常跳过）。该顺序既保证余额不足先于 `inputGuard` 与上游外调拦截（铁律 8），又保证 `PLATFORM_ABSORBED`、`AGGREGATED_SUB_CALL` 等免 Hold 路径不漏掉普通租户输入合规检查（`BR-09`）。
- **全链能力上限跳过返回 422（`BR-05`）**：`beforeCandidate` 返回 `SKIPPED_CAPABILITY_LIMIT` 时不计熔断、不建 Hold；仅当 `lastError === null` 时记录 `422 VALIDATION_FAILED`（附带跳过原因）到 `lastError`，既不覆盖前序真实 503 通道错误，又保证全链均因 `maxLabelsPerCall` 跳过时稳定返回 422 而非 503。
- **全计费路径双模式适配（`FR-05` / `AC-05`）**：无论收费（`CREDIT_HOLD_COMMIT`）、平台试跑/平台承担（`COST_ONLY`）、聚合子调用（`AGGREGATED_SUB_CALL`）还是失败兜底（`cleanupUnsettledHold`），均统一查询候选实际 `meterMode` 并通过 `resolveBillingUsage` 生成 `MeteringUsageInput`（缺省回落 `LLM_TOKEN`），彻底消除 `mode: 'LLM_TOKEN'` 硬编码。其中 `PLATFORM_TENANT_ID` 试跑即使未配置 `ACTIVE` 计价规则也不阻断执行，结算时返回 `costUnpriced: true`；跨计费模式切链时 `forceCancel` 释放旧 Hold 并按新候选 `meterMode` 重建 Hold，失败兜底按 `activeHold.meterMode` 精确结算/释放。
- **节点内降级不穿透（`BR-04`）**：LLM 候选从 `llm_logprobs` 降级至 `llm_structured_fallback` 在 `executeAttempt` 内部完成并正常返回 outcome，不会抛出异常触发链内下一候选。

#### 2.1.3 接口设计

1. **运行时 SDK 接口（`packages/model-runtime/src/types.ts`）**：
   - `ResolvedModelCandidate` 新增 `readonly thinkingMode: ThinkingMode`（由 `candidate-planner.ts` 从 `asset.thinkingMode` 透传，供运行时 `beforeCandidate` 执行 `BR-03` 兜底拦截）。
   - `JevScoreRequest` 向后兼容扩展：新增可选 `readonly criteria?: readonly JevChoiceOption[]`（2~26 项有序评分标尺，保留 `minScore?` / `maxScore?` 兼容）。
   - `JevChoiceResult<K>` / `JevNoulResult` / `JevScoreResult` 统一新增 `readonly engineTier: JevEngineTier`；`ModelExecutionMeta` 新增可选 `readonly jevEngineTier?: JevEngineTier`。
   - `CreateModelRuntimeDeps` 新增可选 `readonly jevDriver?: JevProtocolDriver`（便于单测与 Mock 注入）。

2. **管理端 BFF 接口（`apps/api/src/modules/model-gateway/model-gateway.routes.ts`）**：
   - 权限码沿用系统既有 `admin.model_gateway.manage` / `admin.model_gateway.read`（对应 PRD 中 `BR-08`/`AC-07` 的管理端网关权限语义）。
   - `POST /api/v1/admin/model-gateway/playground/jev`（权限 `admin.model_gateway.manage`，强制 `PLATFORM_TENANT_ID` + `COST_ONLY`）：
     - 请求体扩展：
       ```ts
       {
         target: ModelTarget,
         primitive: 'choice' | 'noul' | 'score',
         prompt: string,                // 1..10000
         systemPrompt?: string,         // <= 2000
         options?: Array<{ key: string; label: string; description?: string }>,  // 2..26 项（choice）
         criteria?: Array<{ key: string; label: string; description?: string }>, // 2..26 项（score 可选）
       }
       ```
     - 响应体：直接返回 `runtimeClient.jev.{choice,noul,score}` 结果（含 `engineTier`、`calibrated`、`confidenceBps`、`probabilities` / `passed` / `scoreBps`、`degradedReason`、`reason`、`meta`）。
   - `GET /api/v1/admin/model-gateway/invocations` 与 `GET /api/v1/admin/model-gateway/invocations/:id`（权限 `admin.model_gateway.read`）：
     - DTO 自动透出 `jevEngineTier: JevEngineTier | null`。
   - `POST/PATCH /api/v1/admin/model-gateway/models` 与 `POST /api/v1/admin/model-gateway/providers/:id/models/import`：
     - 当 `modelType === 'llm'` 且 `thinkingMode === 'always_on'` 且 `capabilities.includes('jev')` 时，返回 HTTP 422 `VALIDATION_FAILED`。

3. **底层标准 HTTP 协议契约（`packages/model-runtime/src/protocols/jev-driver.ts`）**：
   - **`jev_vllm_score`**：`POST {baseUrl}/score`（若 `baseUrl` 已以 `/score` 结尾则不重复拼接）
     - 请求：`{ model: providerModelId, text_1: queryText, text_2: candidateTexts }`
     - 响应：`{ data: Array<{ index: number; score: number }>, usage?: { prompt_tokens?: number; total_tokens?: number } }`
   - **`jev_jina_classify`**：`POST {baseUrl}/classify`（若 `baseUrl` 已以 `/classify` 结尾则不重复拼接）
     - 请求：`{ model: providerModelId, input: [queryText], labels: candidateLabels }`
     - 响应（标准完整分布）：`{ data: [{ predictions: Array<{ label: string; score: number }> }], usage?: { total_tokens?: number } }`
     - 响应（Top-1 兼容网关）：`{ data: [{ prediction: string, score: number }], usage?: { total_tokens?: number } }` → 胜出项取 `clamp(score, 0, 1)`，其余项均分剩余概率，再经整数万分比守恒校验。
   - **HTTP 异常分类语义**：沿用 `packages/model-runtime/src/domain/error-classifier.ts` 既有策略——`5xx`、`429`、`401`、`403` 归为 `MODEL_PROVIDER_UNAVAILABLE`（`retryable: true`，计入熔断并允许主渠道凭证失效时无缝切换备渠道）；`400`、`422` 等客户端参数错误归为 `VALIDATION_FAILED`（`retryable: false`，直接透传不重试）。

---

### 2.3 分模块详细设计

#### 2.3.1 共享契约与策略校验（`packages/shared`）

- **`packages/shared/src/model-runtime.ts`**：
  - 扩充 `MODEL_TYPES`、`MODEL_KEY_PREFIXES`、`MODEL_TYPE_TO_KEY_PREFIX`、`MODEL_KEY_PATTERN`、`MODEL_CAPABILITIES`、`MODEL_WIRE_PROTOCOLS`、`SYSTEM_ROUTING_PROFILE_KEYS.JEV_DEFAULT`。
  - **关键防误判**：`inferModelTypeFromCapabilities` 中 `'jev'` 判断必须置于 `'chat' | 'vision' | 'reasoning'` 之后，确保已勾选 `jev` 兜底能力的 `llm` 仍被识别为 `'llm'`，而仅含 `['jev']` 的专用模型或策略被识别为 `'jev'`。
  - 新增 `JevScoreNormalizationSchema`、`JevModelConfigSchema`、`JevEngineTierSchema`、`JEV_ENGINE_TIER_LABELS`；在 `MODEL_CONFIG_SCHEMAS`、`MODEL_TYPE_MANIFEST`、`MODEL_PROTOCOL_MANIFEST` 注册 `jev` 全量元数据；在 `MODEL_TYPE_MANIFEST.llm.allowedCapabilities` 追加 `'jev'`。
- **`packages/shared/src/model-policy-contract.ts`**：
  - 在 `evaluateRoutingProfileContract` 与 `filterCandidateModelsForChain` 中新增 `jev` 契约拦截：当 `baseRequired.includes('jev')` 时，凡 `node.thinkingMode === 'always_on'` 均产生 `THINKING_POLICY_MISMATCH` 违规（中文提示：「轻量裁决策略不允许挂载始终开启深度思考的模型「${node.displayName}」」），同时在候选选择器中将其归入 `ineligible` 置灰。

#### 2.3.2 数据库迁移、仓储与种子（`packages/db`）

- **`packages/db/migrations/0022_model_runtime_jev_dedicated_protocols.sql`**：幂等新增 `model_invocation_logs.jev_engine_tier` 列及中文 `COMMENT`，执行 `compliance.candidate_scorer` 已绑定 LLM 能力补齐与 `required_capabilities` 升级。
- **`packages/db/src/schema/model-runtime.ts`** & **`repositories/model-runtime.repository.ts`**：在 `modelInvocationLogs` 表定义、`SUMMARY_COLUMNS`、`insert` 入参中补齐 `jevEngineTier`。
- **`packages/db/src/seeds/model-runtime.seed.ts`**：新增第 14 条系统策略 `jev.default`，同步更新 `compliance.candidate_scorer` Seed 契约。

#### 2.3.3 执行底座（`packages/model-runtime`）

- **`protocols/jev-driver.ts`（新增）**：实现 `JevProtocolDriver` 与 `createHttpJevDriver`，集成 `assertSafeUpstreamUrl`、`AbortSignal` 透传、双协议请求组装与响应解析（含 Jina Top-1 兼容分布构造）及精准 HTTP 错误映射。
- **`domain/jev-calibrator.ts`**：新增纯函数 `calibrateFromRawScores`（支持 `auto` / `sigmoid` / `probability`、温度缩放 `calibrationTemperatureBps`、非负整数万分比总和严格等于 `10000`）。
- **`core/candidate-planner.ts`**：在 `buildAvailableCandidates` 构造 `ResolvedModelCandidate` 时透传 `thinkingMode: asset.thinkingMode`，支撑运行时 `BR-03` 兜底拦截。
- **`core/runtime-pipeline.ts`**：
  - `SyncAttemptOutcome<T>` 新增 `jevEngineTier?: JevEngineTier` 与 `flatUnits?: number`（缺省 `1`）；`ActiveHoldState` 新增 `meterMode: PricingMeterMode`。
  - `executeSyncWithGovernance` 新增可选参数 `beforeCandidate` 与 `resolveBillingUsage`：
    1. 无论 `isPlatform` 与否，均查询 `getActiveMeterPolicy(candidate.modelKey)` 获取候选实际 `meterMode`（`isPlatform` 且未配价时不阻断执行，结算标记 `costUnpriced: true`）；
    2. 重构 `settlePlatformCostOnly`、`calculateSubCallMetering`、`settleCommit` 与 `cleanupUnsettledHold`（含 `isCostOnly` 及分支 ②/③）统一接收 `MeteringUsageInput`，彻底消除 `LLM_TOKEN` 硬编码；
    3. `beforeCandidate` 返回 `SKIPPED_CAPABILITY_LIMIT` 时不计熔断、不建 Hold，且在 `lastError === null` 时记录 `422 VALIDATION_FAILED`，保证全链跳过稳定返回 422（`BR-05`）；
    4. 通过独立标志 `inputGuardChecked` 在每轮通过 `beforeCandidate` 与计价/Hold 检查后、调用 `executeAttempt` 前执行一次 `inputGuard`（`bypass_for_compliance` 跳过），兼顾铁律 8 与 `BR-09`；
    5. `recordObservationSafely` 与返回 `meta` 同步透传 `jevEngineTier`。
- **`capabilities/jev.ts`**：
  - 统一由 `choice` 承接 `noul` 与 `score`（支持默认 5 档或自定义 2~26 档有序 `criteria`）。
  - 在 `callerOverrides` 中显式传入 `enableThinking: false`，保障 `toggleable` 兜底大模型强制关闭深度思考（`BR-03`）。
  - `beforeCandidate` 中校验：① `llm` 节点 `thinkingMode === 'always_on'` 直接抛 422；② `jev` 节点 `options.length > jevConfig.maxLabelsPerCall` 返回跳过指令。
  - `executeAttempt` 中按 `candidate.modelType === 'jev'` 分流至专用驱动（`dedicated_model`），`llm` 节点沿用 `logprobs`（`llm_logprobs`）→ 结构化自评（`llm_structured_fallback`）节点内两级降级。
- **`protocols/discovery.ts` & `protocols/unified-discovery.ts`**：
  - `buildProbeEndpoint`：`jev_vllm_score` 走 `${base}/models`；`jev_jina_classify` 走 `base`。
  - `discoverUnifiedProviderModels`：① 内置厂商 `vendorDomains` 合并 `account.capabilityOverrides` 中配置了 `protocol` 的能力域（如追加 `'jev'`），且 `domainSupportsDiscovery` 优先以 `MODEL_PROTOCOL_MANIFEST[override.protocol].supportsDiscovery` 为准；② 循环体内优先采用 `provider.protocol` 替代仅查内置目录默认协议，避免覆写域被跳过；③ 当 `MODEL_PROTOCOL_MANIFEST[provider.protocol].serviceType === 'jev'` 时，锁定 `modelType = 'jev'`，跳过 `classifyModelTypeById`。

#### 2.3.4 控制面 API（`apps/api`）

- **`apps/api/src/modules/model-gateway/model-gateway.service.ts`**：
  - 新增辅助校验 `assertLlmJevThinkingCompatibility(modelType, thinkingMode, capabilities)`，在 `createModel`、`updateModel`、`importModels` 统一调用，阻断 `always_on` 模型勾选 `jev`（`BR-03`）。
- **`apps/api/src/modules/model-gateway/model-gateway.routes.ts`**：
  - 扩展 `PlaygroundJevBodySchema`（`options` 支持 2~26 项与 `description`，新增 `criteria` 与 `systemPrompt`），路由处理函数透传给 `deps.runtimeClient.jev.{choice,noul,score}`。

#### 2.3.5 管理端前端（`apps/web-admin`）

严格对照 [docs/design/lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html)、[lingshu-ui-ux SKILL](../../../.agents/skills/lingshu-ui-ux/SKILL.md) 与静态原型 [spec/prototype/index.html](../spec/prototype/index.html)：

- **UI-01 渠道与模型资产**：
  - `UnifiedProviderFormDrawer.tsx`：自定义协议下拉项由 `MODEL_WIRE_PROTOCOLS` 自动带出 `vLLM / SGLang Score` 与 `Jina Classify`，并顺手将协议下拉文案收口为纯可读名称 `MODEL_PROTOCOL_LABELS[p]`（去除原始枚举拼接，对齐 `COPY-02`/`COPY-03`）；`baseUrl` 占位符联动 `MODEL_PROTOCOL_MANIFEST[customProtocol].baseUrlPlaceholder`；当 `allowEmptyApiKey === true` 时 API Key 标注「选填（内网免密）」；内置厂商能力域覆写列表追加可选 `'jev'` 域。
  - `ModelAssetFormDrawer.tsx`：补充 `MODEL_ID_PLACEHOLDERS.jev`、`MODEL_NAME_PLACEHOLDERS.jev`；通过既有 Manifest 引擎自动渲染 `jev` 规格字段（基础 2 项 + 高级 2 项，数字输入等宽）；`llm` 高级能力多选区展示 `jev`（附 `COPY-04`），当 `thinkingMode === 'always_on'` 时禁用勾选并提示原因。
- **UI-02 路由策略双层编排**：
  - `RoutingProfileFormDrawer.tsx`：主能力类型自动包含「轻量裁决」，选中时锁定 `requiredCapabilities = ['jev']`、`routingMode = 'fixed'`，顶部渲染 `InlineCallout tone="info"`（`COPY-05`），候选选择器下拉项按 `[专用模型]` / `[大模型兜底]` 前缀区分。
  - `RoutingChainNodeCard.tsx`：新增 `isJevProfile?: boolean` 属性；为 `true` 时，以 `<Tag tone="green">主用 · 专用模型</Tag>`（`jev` 资产）或 `<Tag tone="wathet">兜底 · 大模型</Tag>`（`llm` 资产，含 `logprobs` 追加「支持置信度校准」次级标签）**替代**默认 `主模型` / `备选 N` 位次标签（避免双主标签重复），主行展示可读名称、次行等宽小字展示 `modelKey` 与协议名。
- **UI-03 独立三原语试跑组件**：
  - 新增 `apps/web-admin/src/pages/llm-gateway/playground/JevPlayground.tsx`：使用 `SegmentedControl` 切换「是非判定 / 多选分类 / 连续打分」（`COPY-07`），内置各原语 2 个快捷样例胶囊、多选分类 2~26 项行内增删编辑器（少于 2 项禁用删除）、`PlaygroundExecutionSummaryBar`、故障切换/降级 `InlineCallout tone="warning"`（`COPY-09` / `COPY-10`）、裁决引擎层级 `Tag`（`COPY-08`：绿/蓝/橙，零紫色）与 `Progress` 概率分布条；加载态 `aria-live="polite"` 且按钮禁用防抖动。
  - `ModelPlaygroundDrawer.tsx`：`getAllowedPlaygroundModes('jev')` 仅返回 `jev` 模式；`jev` 模式统一渲染 `<JevPlayground />`（同时升级 `llm` 的「判定」标签页，满足 `FR-11`）。
- **UI-04 调用观测详情**：
  - `InvocationDetailDrawer.tsx`：顶部标签区在 `detail.jevEngineTier` 存在时渲染 `JEV_ENGINE_TIER_LABELS[detail.jevEngineTier]` 三态 `Tag`；`StepRail` 节点标签展示模型可读名 + 协议中文名 + 耗时/切换原因。

---

### 2.4 供评审的代码设计（for review check）

本次改动跨越 5 个子系统且包含核心协议驱动、整数概率校准算法、同步治理管线双模式计费与策略契约校验，完整的代码骨架、关键分支与审查要点已拆出至同目录附录 **[CODE_DESIGN.md](CODE_DESIGN.md)**，评审重点索引如下：

1. **共享契约与策略校验**（[CODE_DESIGN.md#模块一](CODE_DESIGN.md#模块一共享契约与策略校验packagesshared)）：核查 `inferModelTypeFromCapabilities` 优先级、`JevModelConfigSchema` 边界与 `always_on` 双重拦截逻辑。
2. **数据库 0022 迁移与 Seed**（[CODE_DESIGN.md#模块二](CODE_DESIGN.md#模块二数据库迁移与种子packagesdb)）：核查幂等性、零物理外键、中文 `COMMENT` 及存量 `compliance.candidate_scorer` 绑定 LLM 自动补齐 `jev` 能力。
3. **双协议原生 HTTP 驱动与校准纯函数**（[CODE_DESIGN.md#模块三](CODE_DESIGN.md#模块三双协议原生-http-驱动与校准纯函数packagesmodel-runtime)）：核查 SSRF 校验、vLLM `/score` 与 Jina `/classify`（含 Top-1 兼容）解析、`auto/sigmoid/probability` 归一化与万分比总和严格 `=== 10000` 不变量。
4. **同步治理管线扩展与 JEV 双层引擎**（[CODE_DESIGN.md#模块四](CODE_DESIGN.md#模块四同步治理管线扩展与双层-jev-引擎packagesmodel-runtime)）：核查 `FLAT_UNIT` / `LLM_TOKEN` 跨模式 Hold/Commit/Release 切链释放、逾额预校验最前置、`maxLabelsPerCall` 跳过不计熔断、`toggleable` 强制关思考与节点内降级不穿透。
5. **控制面校验与管理端 UI 组件契约**（[CODE_DESIGN.md#模块五](CODE_DESIGN.md#模块五控制面校验与管理端-ui-接口appsapi--appsweb-admin)）：核查 `/playground/jev` 入参扩展与 `JevPlayground` 状态机设计。

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| --- | --- | --- | --- |
| `executeSyncWithGovernance` 扩展双模式计费与检查顺序时影响现有 `chat.invoke` | 线上对话计费或输入合规行为回归 | 新增参数均为可选且默认回落现有 `LLM_TOKEN` 行为；保留并全量运行既有 `runtime-pipeline.test.ts` 与真机集成测试 | 现有单测 + `apps/api` 真机 PG+Redis 集成测试全绿 |
| `inferModelTypeFromCapabilities` 误将带 `jev` 能力的 `llm` 识别为 `jev` | 管理端编辑带 `jev` 能力的 `llm` 策略或资产时类型错乱 | 将 `jev` 判断严格放在 `chat/vision/reasoning` 之后，并补充正反例单测 | `packages/shared/src/model-runtime.test.ts` 覆盖 |
| 上游 vLLM/SGLang 或 Jina 兼容网关返回乱序 `index`、缺失 `usage` 或仅返回 Top-1 | 概率分布错位、总和不为 `10000` 或计费报错 | 驱动层按 `index` / `label` 显式对齐候选顺序，缺失 `usage` 保守估算，Top-1 构造均分剩余概率，校准器强制校验总和 `=== 10000` | `jev-driver.test.ts` + `jev-calibrator.test.ts` 覆盖边界用例 |
| 私有化内网 vLLM 地址触发 SSRF 拦截 | 内网部署渠道无法调用 | 复用现有 `SsrfGuardOptions` 内网白名单配置，与 `ocr_paddle` / `embedding_openai` 保持完全一致 | `jev-driver.test.ts` + SSRF 单测 |
| 存量环境升级 `compliance.candidate_scorer` 后原绑定 LLM 缺 `jev` 能力 | 合规词库进化任务契约校验失败中断 | 0022 迁移脚本幂等为已绑定 LLM 自动追加 `jev` 能力标签，先补齐资产能力再更新策略必填能力 | 真机 PG 重复执行两次 0022 迁移验证幂等与调用畅通 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| --- | --- | --- | --- |
| 现有业务模块调用 `runtime.jev.{choice,noul,score}` | 完全兼容：`criteria` 为可选扩展字段，`engineTier` 为新增只读返回字段，原有入参与返回字段零破坏 | 无 | 无需修改业务调用方 |
| 数据库 `model_invocation_logs` 存量行 | 完全兼容：`jev_engine_tier` 为可空列，存量行保持 `NULL`，前端仅在非空时渲染引擎层级标签 | 无 | 先执行 0022 迁移与 Seed，再发布 `api` 与 `web-admin` |
| 存量 `compliance.candidate_scorer` 路由策略 | 平滑兼容：0022 迁移自动为原绑定 LLM 追加 `jev` 能力再更新策略契约，支持重复执行 | 无 | 0022 迁移先于新代码上线 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| --- | --- | --- | --- | --- |
| T1：共享 SSOT 契约与策略校验 | `packages/shared` / FR-01, FR-02, FR-06, FR-09, BR-01, BR-03 | 修改：`packages/shared/src/model-runtime.ts`、`packages/shared/src/model-policy-contract.ts`、`packages/shared/src/model-runtime.test.ts`、`packages/shared/src/model-policy-contract.test.ts` | 无 | 新增 `jev` 类型/能力/协议/配置 Schema/引擎层级/`jev.default` 与 `always_on` 策略契约拦截；单测覆盖 AC-01、AC-04(D) |
| T2：数据库迁移、仓储与 Seed | `packages/db` / FR-06, FR-10, BR-07 | 新增：`packages/db/migrations/0022_model_runtime_jev_dedicated_protocols.sql`<br>修改：`packages/db/src/schema/model-runtime.ts`、`packages/db/src/repositories/model-runtime.repository.ts`、`packages/db/src/seeds/model-runtime.seed.ts` | T1 | 真机 PG 迁移可重复执行幂等，存量 `compliance.candidate_scorer` 绑定 LLM 自动补齐 `jev` 能力，`jev.default` 初始化成功（AC-06） |
| T3：双协议 HTTP 驱动与校准纯函数 | `packages/model-runtime` / FR-02, FR-03, BR-02, BR-05, NFR-01, NFR-03, NFR-04 | 新增：`packages/model-runtime/src/protocols/jev-driver.ts`、`packages/model-runtime/src/protocols/jev-driver.test.ts`<br>修改：`packages/model-runtime/src/domain/jev-calibrator.ts`、`packages/model-runtime/src/domain/domain.test.ts` | T1 | 零新增依赖；Mock HTTP 覆盖 vLLM `/score`（概率+Logits）与 Jina `/classify`（完整分布+Top-1 兼容），校准分布总和恒为 `10000`、CPU 耗时 P99 ≤ 5 ms（AC-02、AC-03） |
| T4：治理管线双模式计费、JEV 双层引擎与自动发现锁定 | `packages/model-runtime` / FR-03, FR-04, FR-05, FR-07, BR-03~BR-06, BR-09 | 修改：`packages/model-runtime/src/types.ts`、`packages/model-runtime/src/core/candidate-planner.ts`、`packages/model-runtime/src/core/runtime-pipeline.ts`、`packages/model-runtime/src/capabilities/jev.ts`、`packages/model-runtime/src/protocols/discovery.ts`、`packages/model-runtime/src/protocols/unified-discovery.ts`、`packages/model-runtime/src/index.ts` 及对应单测 | T1, T2, T3 | 双层自动兜底、全计费路径（含 `COST_ONLY` 试跑/聚合/失败兜底）`FLAT_UNIT`/`LLM_TOKEN` 准确结算、余额不足 0 外调、`PLATFORM_ABSORBED` 仍触发 `inputGuard`、全链超 `maxLabelsPerCall` 返回 422 且不计熔断、`always_on` 运行时拦截、`toggleable` 关思考、内置厂商覆写 `jev` 域自动发现与主类型锁定（AC-02 ~ AC-06） |
| T5：控制面校验与三原语试跑 BFF | `apps/api` / FR-07, FR-08, FR-09, FR-10 | 修改：`apps/api/src/modules/model-gateway/model-gateway.service.ts`、`apps/api/src/modules/model-gateway/model-gateway.routes.ts`、`apps/api/src/modules/model-gateway/model-gateway.pg-redis.integration.test.ts` | T2, T4 | 真机 PG+Redis 集成测试全绿且零残留，覆盖 `always_on` 拦截、平台试跑命中 `FLAT_UNIT` `jev` 模型 `costCnyMicros` 核算、跨计费模式主备切换、余额不足 0 外调、免 Hold 场景 `inputGuard`、`compliance` 防递归与三原语试跑（AC-01、AC-04 ~ AC-06） |
| T6：管理端全链路 UI 与独立 `JevPlayground` | `apps/web-admin` / FR-07 ~ FR-11, UI-01 ~ UI-04 | 新增：`apps/web-admin/src/pages/llm-gateway/playground/JevPlayground.tsx`<br>修改：`apps/web-admin/src/api/model-gateway-api.ts`、`UnifiedProviderFormDrawer.tsx`、`ModelAssetFormDrawer.tsx`、`RoutingProfileFormDrawer.tsx`、`RoutingChainNodeCard.tsx`、`ModelPlaygroundDrawer.tsx`、`InvocationDetailDrawer.tsx` | T1, T5 | 完整实现 UI-01 ~ UI-04 与全部文案 COPY-01 ~ COPY-12，零原生控件、零紫色、主行展示可读名称（AC-07） |
| T7：UI 约束门禁与离线逐行审计 | 全局校验 / NFR-05, AC-08 | 执行 `pnpm check:constraints`、受影响包 typecheck/测试与 `.agents/skills/web-design-guidelines/references/command.md` 离线逐行审计 | T6 | U1–U5 全绿，`web-design-guidelines` P0/P1 缺陷清零（AC-08） |
