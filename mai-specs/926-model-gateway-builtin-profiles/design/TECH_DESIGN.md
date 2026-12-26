# 模型网关内置策略体系重构与多模态契约极简化 技术方案

> Feature：926-model-gateway-builtin-profiles | 有效需求来源：[PRD.md](../spec/PRD.md)（已自审修订） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@e3c3820` | 状态：已按评审修订，待复评

[返回需求简报](../BRIEF.md) · [代码设计附录](CODE_DESIGN.md)

---

## 需求依据与验收

本方案完整承接 [PRD.md](../spec/PRD.md) 中的全部功能需求（FR-01~FR-09、958-FR-07、956-FR-01、955-FR-04、953-FR-03）、业务规则（BR-01~BR-10）、非功能需求（NFR-01~NFR-04）、UI 规格（UI-01~UI-03，静态原型 [`spec/prototype/index.html`](../spec/prototype/index.html)）及验收标准（AC-01~AC-08）。

- **必做范围**：固定 17 条系统内置策略（4 档数字员工对话 + 13 条系统专用）与全仓后台调用归口；物理移除自定义策略 CRUD；多模态履行契约四态（新增 `PRO_NATIVE`）作为唯一能力真源并移除表单重复勾选框；运行时 `PRO_NATIVE` 强制升档（含多轮历史原生块与 `always_on` 思考防冲突）与能力自省闭环；双档智能分级重构（删工具数与旧视觉硬规则，仅统计本轮用户正文，默认 1500 字，保留可选 JEV 分流）；数字员工选档白名单收口；存量零丢失幂等迁移与 DDL 默认值更新；管理端 4+13 分组与桥接引导升级；零技术债物理清理废弃表列/枚举/代码。
- **不做范围**：模型厂商接入与四层发现、计价目录与结算逻辑重构、商家端工作台 UI 改版、新增第 14 条系统策略或租户自定义策略。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **单一事实来源（SSOT）收口**：在 `@lingshu/shared` 中集中定义 17 条内置策略目录常量、分组（`chat` / `specialized`）、锁定基础能力、特化约束（`chat.multimodal` 图片锁定原生、`chat.fast` 禁止 `always_on` 思考）及四模态四态推导函数，前后端、Seed 与运行期完全复用同一份纯函数契约。
2. **零技术债一次性清理（BR-10）**：不保留任何旧 Key（`chat.default` / `chat.general`）别名映射、不留 `pro_required_capabilities` / `profile_type` 废弃列、不留 `upgradeOnToolsMinCount` / `upgradeOnVision` 字段及自定义策略死代码；通过单次幂等 SQL 迁移完成存量数据回迁与表结构瘦身。
3. **运行期强一致与零回归**：多模态能力自省（`capability-introspector.ts`）、候选规划（`candidate-planner.ts`）、复杂度分流（`tier-router.ts`）与协议思考参数构造（`thinking-params.ts`）对齐四态语义，保证商家端上传入口、降级态与实际模型调用 100% 一致，且不向 `always_on` 模型下发关闭思考参数。
4. **复用与 UI 门禁合规**：管理端严格遵循 `lingshu-ui-ux`（V4 灵动版 + 明亮科技蓝、零紫色、居中 `Modal`、白底平铺分组、零原生 HTML 表单控件、`apps/*` 零视觉类），交付前执行 `pnpm check:constraints` 与 `web-design-guidelines` 离线逐行审计。

### 1.2 整体架构

本次不引入新服务、新表或新中间件，沿现有分层在 5 个核心面做收敛重构：

```mermaid
flowchart TB
    subgraph Shared["@lingshu/shared（唯一契约真源）"]
        S1["17 条内置策略规格 SSOT\n4 对话 + 13 专用 + 锁定约束"]
        S2["四态契约推导与校验\nOFF / NATIVE / PRO_NATIVE / BRIDGE"]
        S3["反向依赖影响评估\nmodel-policy-impact.ts"]
    end

    subgraph DB["@lingshu/db（结构瘦身 + 幂等回迁）"]
        D1["Migration 0063\n初始化4档 → 继承链 → 回迁员工 → 删旧行与废弃列"]
        D2["modelRoutingProfiles Schema\n删 pro_required_capabilities / profile_type"]
        D3["Seed 17 条内置策略 + 11 官方员工默认映射"]
    end

    subgraph Runtime["@lingshu/model-runtime（分流与自省闭环）"]
        R1["candidate-planner.ts\nPRO_NATIVE 全消息硬升档 + 本轮用户正文计数"]
        R2["tier-router.ts\n删工具数/旧视觉规则，保留正文阈值 + 可选 JEV"]
        R3["capability-introspector.ts\nPRO_NATIVE→NATIVE 投影，仅查强链熔断"]
        R4["thinking-params.ts\n保护 always_on 严禁下发关闭思考参数"]
    end

    subgraph API["apps/api + 业务调用方（收口与归口）"]
        A1["model-gateway.routes/service\n删 POST/DELETE 自定义策略，PUT 强校验 17 条白名单"]
        A2["agent-preset.service\nmodelProfileKey 强白名单 4 档对话策略"]
        A3["后台调用归口\n企微→chat.fast / GEO→chat.standard / KB图→chat.multimodal"]
    end

    subgraph Admin["apps/web-admin（极简交互升级）"]
        U1["RoutingProfilesTab\n4+13 分组 + 关联员工数 + 去自定义Tab/删除"]
        U2["RoutingProfileFormModal / ContractSection\n四态分段控件 + 删两排勾选框 + 桥接引导"]
        U3["AgentProfileModal / VersionOrchestrationTab\n仅 4 档对话策略 + 空链未绑定提醒"]
    end

    Shared --> DB
    Shared --> Runtime
    Shared --> API
    Shared --> Admin
    DB --> API
    Runtime --> API
    API --> Admin
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| ---- | ---------- | ---------- | ------------------- | ---- |
| 内置策略规格与约束集中于 `@lingshu/shared` | 17 条 Key、分组、锁定基础能力、`chat.multimodal`/`chat.fast` 特化约束、默认桥接映射收口为一处常量 `BUILTIN_ROUTING_PROFILE_SPECS`，前后端与 Seed 零漂移 | 后续若新增第 18 条系统策略需同步改常量与 Seed（频率极低，符合预期）；备选是存数据库元字段，会增加无必要的表列与同步复杂度 | 已对齐 PRD BR-01 | [§2.1.1](#211-数据结构设计)、[CODE_DESIGN §1](CODE_DESIGN.md#1-shared-内置策略-ssot-与四态契约) |
| `PRO_NATIVE` 与 `always_on` 思考防冲突在协议层兜底 | 核查代码发现 `buildVercelThinkingProviderOptions` 未对 `thinkingMode === 'always_on'` 拦截 `effectiveThinking === 'off'`，补齐与 `buildOpenAiCompatThinkingBodyFields` 一致的保护，覆盖全部 4 类对话驱动 | 零额外运行开销；备选是在规划层覆写 `effectiveThinking`，会丢失原始用户意图观测 | 需评审确认协议层语义 | [§2.3.3](#233-模型运行时分流自省与思考协议packagesmodel-runtime)、[CODE_DESIGN §3](CODE_DESIGN.md#3-运行时分流自省与思考协议保护) |
| 对话策略关联数字员工数通过单次分组聚合查询返回 | 在 `listProfiles()` 中通过只读窄端口一次 `GROUP BY model_profile_key` 统计关联数字员工数（按每个活跃数字员工的最新已发布版，无发布版则取最新草稿版），杜绝 N+1 与跨域直查表 | 需在 `agent-preset.repo.ts` 增加一个 15 行聚合查询方法并在 `app.ts` 注入窄端口；备选是前端另发请求拉全量员工自行统计，会扩大权限面（网关管理员未必有员工读权限） | 需评审确认口径（已发布版优先，无则最新草稿） | [§2.1.3](#213-接口设计)、[§2.3.4](#234-控制面与数字员工收口appsapi) |
| 存量 `auto_tier_rules_json` 在迁移 0063 清洗废弃键并将默认阈值收敛至 1500 | 物理删除 `upgradeOnToolsMinCount`、`upgradeOnVision` 与 `upgradeOnReasoning` 键；若存量 `inputCharThreshold` 等于旧系统默认值 `4000`，同步更新为新默认值 `1500`（其余手工定制值保留）；同步对 13 条系统专用策略做存量字段规范化清洗 | 无法区分运营是否“恰好手动填了 4000”，但旧默认值本就包含 System Prompt 导致恒升档，收敛为 1500 更符合方案 A 预期 | 已对齐 PRD FR-05/FR-09 与评审修订 | [§2.1.1](#211-数据结构设计)、[CODE_DESIGN §2](CODE_DESIGN.md#2-数据库迁移-0063-与-seed-幂等回迁) |
| `auto_tier` 深度思考分流语义：快链支持思考时留在快链，仅快链含 `none` 模型时硬升档 | 由 `candidate-planner` 的 `needsProByThinking`（`effectiveThinking === 'on' && fastHasNonThinking`）唯一承担深度思考硬升档，物理移除 `tier-router` 中无条件升档的 `upgradeOnReasoning` 分支 | 快链模型若为 `toggleable`（支持思考）则按正文长度 / 可选 JEV 正常留在快链，不误升强链，且避免 `auto_tier + always_on` 锁死强链 | 已按用户确认定案 | [§2.1.2](#212-数据流设计)、[CODE_DESIGN §3](CODE_DESIGN.md#3-运行时分流自省与思考协议保护) |
| 策略更新接口保留 `PUT /api/v1/admin/model-gateway/profiles/:profileKey` | 物理删除 `POST /profiles` 与 `DELETE /profiles/:profileKey`，`PUT` 严格校验 `profileKey` 在 17 条白名单内且忽略/锁定 `requiredCapabilities`，防止客户端篡改锁定能力 | 外部脚本若调用旧 `POST`/`DELETE` 将获 `404`（符合 FR-02 / BR-10 零兼容壳原则） | 已对齐 PRD FR-02 | [§2.1.3](#213-接口设计) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

1. **`packages/db/src/schema/model-runtime.ts`（`model_routing_profiles` 表瘦身）**：
   - **物理删除列**：`pro_required_capabilities`、`profile_type`；
   - **物理删除索引**：`idx_mprf_type_status`（保留唯一索引 `uq_mprf_profile_key`）；
   - **保留列语义微调**：
     - `required_capabilities`：继续存储系统锁定基础能力（入库由 Seed/迁移写入，运行期更新接口禁止修改）；
     - `modality_policy_json`：`ModalityPolicyJson | null`，其中 `mode` 扩展为 `'OFF' | 'NATIVE' | 'PRO_NATIVE' | 'BRIDGE'`；
     - `auto_tier_rules_json`：`AutoTierRules | null`，仅保留 `{ inputCharThreshold, enableJevRouter, jevTimeoutMs }`（物理移除 `upgradeOnToolsMinCount`、`upgradeOnVision`、`upgradeOnReasoning`）。
2. **`packages/db/src/schema/agent.ts`（`agent_preset_versions` 表）**：
   - `model_profile_key` 列 DDL 默认值由 `'chat.default'` 更新为 `'chat.standard'`，并更新列中文 `COMMENT` 说明合法值为 4 档内置对话策略。
3. **幂等 SQL 迁移 `packages/db/migrations/0063_model_gateway_builtin_profiles.sql`**：
   - 遵循 02-database-rls 规范（零物理外键、完整中文 `COMMENT`、可重复执行幂等）：
     1. 若 4 档新对话策略不存在则插入空链骨架（`chat.standard`、`chat.deep`、`chat.fast`、`chat.multimodal`），并确保 13 条系统专用策略中文名/描述与锁定能力齐备；
     2. 仅当 `chat.standard` 的 `fixed_chain_json`/`fast_chain_json`/`pro_chain_json` 均为空数组时，按 `chat.default`（有非空链）→ `chat.general`（有非空链）优先级，继承其路由模式、三链、多模态策略、思考策略、分级规则、粘滞、灰度与超时参数；
     3. 清洗所有策略的 `auto_tier_rules_json`：移除 `upgradeOnToolsMinCount`、`upgradeOnVision` 与 `upgradeOnReasoning` 键，并将旧默认值 `4000` 校准为 `1500`；
     4. **规范化清洗 13 条系统专用策略存量字段**：若历史被误改为 `auto_tier` 且 `fixed_chain_json` 为空，优先将非空 `fast_chain_json`/`pro_chain_json` 迁移至 `fixed_chain_json` 并清空双档链；随后统一置 `routing_mode = 'fixed'`、`modality_policy_json = NULL`、`auto_tier_rules_json = NULL`、`thinking_policy = 'off'`，并按 SSOT 校准各条策略的 `required_capabilities`（消除 `compliance.rewrite`/`compliance.semantic_review` 残留的非空 `modality_policy_json`）；
     5. 回迁 `agent_preset_versions.model_profile_key`：
        - 官方预设中仍指向旧 Key（非 4 档合法值）的版本按 PRD §8.2 映射：`legal`/`multi_store_brain` → `chat.deep`，`wecom_basic`/`voice_outbound` → `chat.fast`，`live_host` → `chat.multimodal`，其余全部 → `chat.standard`；
        - 非官方员工或绑定历史自定义策略的版本全部回迁至 `chat.standard`；
     6. `ALTER TABLE agent_preset_versions ALTER COLUMN model_profile_key SET DEFAULT 'chat.standard'`；
     7. 物理删除 `model_routing_profiles` 中不在 17 条白名单内的全部旧行（含 `chat.default`、`chat.general` 及所有自定义策略）；
     8. `DROP INDEX IF EXISTS idx_mprf_type_status`；`ALTER TABLE model_routing_profiles DROP COLUMN IF EXISTS pro_required_capabilities, DROP COLUMN IF EXISTS profile_type`；补充表与列中文 `COMMENT`。
   - **历史日志兼容性**：`model_invocation_logs.profile_key` 与 `model_async_jobs.profile_key` 均为无外键的逻辑文本列，物理删除旧策略行完全不影响历史观测与账单追溯。

#### 2.1.2 数据流设计

1. **对话请求 `auto_tier` 路由与 `PRO_NATIVE` 强制升档主链路（`candidate-planner.ts` → `tier-router.ts` → `thinking-params.ts`）**：
   - Step 1：`extractInputSignals(messages, tools, reasoningEffort)` 同时输出：
     - `latestUserMessageChars`：仅累加**最后一条 `role === 'user'` 消息**的 `text` 字符数（剔除 `system`、工具定义与历史消息）；
     - `presentNativeModalities`：`{ image, audio, video, document }` 布尔集合，扫描**实际发往模型的全部 `messages`**（含 956 方案 C 多轮保留的历史原生块）；
     - `estimatedInputTokens`：仍基于全量 `messages` + `tools` 保守估算，供计费 Hold 预冻结使用。
   - Step 2：按 BR-06 确定性漏斗计算 `resolvedTier`：
     1. 若存在 `target.complexityHint`，直接采用（`source = 'explicit_hint'`）；
     2. **硬能力升档**（`source = 'rule_engine'`）：
        - `needsProByProNative`：存在任一模态 `m`，满足 `modalityPolicyJson?.[m].mode === 'PRO_NATIVE'` 且 `presentNativeModalities[m] === true`；
        - `needsProByThinking`：`effectiveThinking === 'on'` 且快链中存在 `thinkingMode === 'none'` 的节点（若快链全部模型支持思考，则留在快链走后续正文长度 / 可选 JEV 正常分级，不再无条件硬升档）；
        - 任一成立 → 强制 `resolvedTier = 'pro'`；
     3. 若未触发硬升档，调用 `resolveComplexityTier`：
        - `latestUserMessageChars >= rules.inputCharThreshold`（默认 `1500`）→ `pro`；
        - 否则若 `rules.enableJevRouter === true` 且 `customRouter` 就绪且非内部 `COST_ONLY` 调用 → 调用 `jev.default`（超时 `jevTimeoutMs` 默认 `800ms` 静默降级 `fast`）；
        - 否则 → `fast`。
   - Step 3：选链与降级防线：
     - `resolvedTier === 'fast'` 时取 `fastChainJson`；若全熔断且 `proChainJson` 非空，仅在未违反 `effectiveThinking === 'off'`（即强链无 `always_on` 模型）时允许单向升档 `tier_escalation`；
     - `resolvedTier === 'pro'` 时取 `proChainJson`，全熔断直接抛 `503 MODEL_CIRCUIT_OPEN`，严禁静默降档至 `fast`（防止发图落纯文本快链报 400）；
     - 协议参数构造（`buildOpenAiCompatThinkingBodyFields` & `buildVercelThinkingProviderOptions`）：当候选模型 `thinkingMode === 'always_on'` 时，即使 `effectiveThinking === 'off'`（如 `PRO_NATIVE` 强制升档 + 用户关思考），严禁下发 `enable_thinking: false` / `thinking.type: 'disabled'` / `thinkingBudget: 0`。
2. **能力自省闭环（`capability-introspector.ts`）**：
   - `OFF` → `{ status: 'OFF', ... }`；
   - `NATIVE` → 核查主链（固定链，或快+强链去重，含对应活跃灰度节点）中具备对应模态能力的活跃资产熔断态；有健康节点返回 `NATIVE`，全熔断返回 `DEGRADED`；
   - `PRO_NATIVE` → 仅核查**强链**（`proChainJson` + 若启用强链灰度则含 `canaryConfigJson.proModelKey`）中具备对应模态能力的活跃资产熔断态；有健康节点对外投影为 `status: 'NATIVE'`（严禁向商家端泄漏 `PRO_NATIVE`），全熔断返回 `DEGRADED`；
   - `BRIDGE` → 维持现有逻辑，核查目标辅助策略熔断态。
   - 策略保存后调用 `configCache.invalidateAllInstances()` 递增 Redis 配置版本号，所有实例 2s 微缓存键 `${snapshot.version}:${profileKey}` 自动穿透失效（满足 NFR-01 ≤ 5s 同步）。

#### 2.1.3 接口设计

1. **模型网关管理端 API（`apps/api/src/modules/model-gateway/model-gateway.routes.ts`）**：
   - **物理删除**：
     - `POST /api/v1/admin/model-gateway/profiles`（删除自定义策略创建入口）
     - `DELETE /api/v1/admin/model-gateway/profiles/:profileKey`（删除自定义策略删除入口）
   - **保留并增强 `GET /api/v1/admin/model-gateway/profiles`**：
     - 响应项 `AdminRoutingProfileDto`：**移除** `profileType`、`proRequiredCapabilities`；**新增** `profileGroup: 'chat' | 'specialized'`、`boundAgentCount: number`（4 档对话策略返回关联活跃数字员工数，13 条系统策略为 `0`）、`bizUsageSummary: string`（后台业务调用/触发场景摘要，来自 SSOT）。
   - **保留并收紧 `PUT /api/v1/admin/model-gateway/profiles/:profileKey`**：
     - 权限：`admin.model_gateway.manage`；
     - 路径参数 `profileKey` 必须命中 17 条内置策略白名单，否则返回 `400 VALIDATION_ERROR`；
     - 请求体 `UpdateProfileBodySchema`：**移除** `profileKey`（以路径为准）、`requiredCapabilities`（服务端强制沿用 SSOT 锁定基础能力，忽略/拒绝修改）、`proRequiredCapabilities`；
     - 校验规则：
       - 系统专用策略（13 条）强制 `routingMode = 'fixed'`、`modalityPolicyJson = null`、`autoTierRulesJson = null`；
       - `routingMode === 'fixed'` 时若任意模态传 `PRO_NATIVE`，返回 `400 VALIDATION_ERROR`；
       - `chat.multimodal` 的 `image.mode` 必须为 `NATIVE` 或 `PRO_NATIVE`（`fixed` 模式下仅 `NATIVE`），否则返回 `400`；
       - `chat.fast` 的 `thinkingPolicy` 禁止 `always_on`，否则返回 `400`；
       - `ACTIVE` 状态按 `evaluateRoutingProfileContract` 校验链能力、思考兼容性与 `BRIDGE` 目标有效性；同时复核所有上游 `BRIDGE` 引用方（若本次编辑清空了被桥接辅助策略的模型链，返回 `409 MODEL_POLICY_BRIDGE_REFERENCED`）。
2. **数字员工管理端 API（`apps/api/src/modules/agent/admin-agent.routes.ts` & `agent-preset.service.ts`）**：
   - `GET /api/v1/admin/agent/chat-routing-profiles`：仅返回固定 4 档内置对话策略（按 `chat.standard`、`chat.deep`、`chat.fast`、`chat.multimodal` 业务序），每项 `ChatRoutingProfileSummaryDto` 携带 `displayName`、`description`、`capabilitiesSummary`、`hasBoundModels`、`status`；
   - 新建员工 / 创建版本 / 更新草稿时，`modelProfileKey` 默认值迁为 `'chat.standard'`，Zod 与 Service 双重校验必须命中 `BuiltinChatProfileKeySchema`（4 档白名单），非法 Key（含 `doc.ocr`、`chat.default` 等）返回 `400 VALIDATION_ERROR`。

---

### 2.2 分模块详细设计

#### 2.2.1 共享契约与校验引擎（`packages/shared`）

- **`packages/shared/src/model-runtime.ts`**：
  - `MODALITY_FULFILLMENT_MODES` 扩展为 `['OFF', 'NATIVE', 'PRO_NATIVE', 'BRIDGE'] as const`，同步更新 `MODALITY_MODE_LABELS`（`OFF: '关闭'`、`NATIVE: '全链原生'`、`PRO_NATIVE: '仅强链原生'`、`BRIDGE: '桥接'`）；
  - 物理删除 `RoutingProfileTypeSchema` / `RoutingProfileType`；
  - `AutoTierRulesSchema` 与 `DEFAULT_AUTO_TIER_RULES` 物理删除 `upgradeOnToolsMinCount`、`upgradeOnVision`、`upgradeOnReasoning`，`inputCharThreshold` 默认值改为 `1500`（范围 `200..50000`）；
  - 更新 `SYSTEM_ROUTING_PROFILE_KEYS`：物理删除 `CHAT_DEFAULT`、`CHAT_GENERAL`，新增 `CHAT_STANDARD: 'chat.standard'`、`CHAT_DEEP: 'chat.deep'`、`CHAT_FAST: 'chat.fast'`、`CHAT_MULTIMODAL: 'chat.multimodal'`；
  - 新增 `BUILTIN_CHAT_PROFILE_KEYS`（4 条）、`SYSTEM_SPECIALIZED_PROFILE_KEYS`（13 条）、`ALL_BUILTIN_ROUTING_PROFILE_KEYS`（17 条）、`BuiltinChatProfileKeySchema`、`BUILTIN_ROUTING_PROFILE_SPECS`（含锁定基础能力、允许思考策略、允许图片模式、默认桥接目标与业务使用方摘要）。
- **`packages/shared/src/model-policy-contract.ts`**：
  - `PolicyContractProfileRef` 删除 `profileType` 与 `proRequiredCapabilities`；
  - `resolveEffectiveRequiredCapabilities(profile)` 重构为唯一真源：
    - `baseRequired` = `requiredCapabilities` ∪ `{ MODALITY_TO_NATIVE_CAPABILITY[m] | mp[m].mode === 'NATIVE' }`；
    - `proRequired` = `baseRequired` ∪ `{ MODALITY_TO_NATIVE_CAPABILITY[m] | mp[m].mode === 'PRO_NATIVE' }`；
  - `evaluateRoutingProfileContract` 新增校验项：
    - `PRO_NATIVE_REQUIRES_AUTO_TIER`：`routingMode === 'fixed'` 时禁止 `PRO_NATIVE`；
    - `BUILTIN_PROFILE_CONSTRAINT_VIOLATION`：`chat.multimodal` 图片禁止 `OFF`/`BRIDGE`、`chat.fast` 禁止 `always_on`；
    - 冷启动空链豁免不再判断 `profileType === 'system'`（因为全库仅存在系统内置策略）。
- **`packages/shared/src/model-policy-impact.ts`**：
  - 沿用 `evaluateRoutingProfileContract` 自动覆盖 `PRO_NATIVE` 强链模型编辑与删除阻断；`evaluateAssetChangeImpact` 中 `disable_or_delete_profile` 改名或聚焦为 `disable_or_empty_profile`（支持检测停用或清空辅助策略模型链时阻断上游 `BRIDGE` 依赖）。

#### 2.2.2 数据库、迁移与种子（`packages/db`）

- **新增迁移**：`packages/db/migrations/0063_model_gateway_builtin_profiles.sql`（详细 SQL 见 [CODE_DESIGN §2](CODE_DESIGN.md#2-数据库迁移-0063-与-seed-幂等回迁)）；
- **更新 Schema**：`packages/db/src/schema/model-runtime.ts` 与 `packages/db/src/schema/agent.ts`；
- **更新 Repository**：
  - `packages/db/src/repositories/model-runtime.repository.ts`：物理删除 `createPlatform`（自定义策略创建）、`softDeleteCustomPlatform`（自定义策略删除），删除 `profileType`/`proRequiredCapabilities` 读写字段；`listPlatform` 按 `profileKey` 返回；
  - `packages/db/src/repositories/agent-preset.repo.ts`：新增 `countActivePresetsByModelProfileKeyPlatform(tx: PlatformTx): Promise<Record<string, number>>`，单条 SQL 聚合每个活跃数字员工当前生效版（已发布版优先，否则最新草稿版）所绑定的 `model_profile_key` 数量，杜绝 N+1。
- **更新 Seed**：
  - `packages/db/src/seeds/model-runtime.seed.ts`：`DEFAULT_SYSTEM_ROUTING_PROFILES` 改为固定 17 条（4 对话 + 13 专用，严格对齐 PRD §8.2，移除 `proRequiredCapabilities` 与 `profileType`）；`seedModelRoutingProfiles` 幂等确保 17 条存在且不覆盖运营已绑链；
  - `packages/db/src/seeds/agent-presets.seed.ts`：11 位官方数字员工的初始版本 `modelProfileKey` 按 PRD §8.2 映射表写入（`orchestrator`/`acquisition`/`geo`/`growth_trial`/`radar`/`private_skill` → `chat.standard`，`legal`/`multi_store_brain` → `chat.deep`，`wecom_basic`/`voice_outbound` → `chat.fast`，`live_host` → `chat.multimodal`）。

#### 2.2.3 模型运行时：分流、自省与思考协议（`packages/model-runtime`）

- **`packages/model-runtime/src/core/candidate-planner.ts`**：
  - `extractInputSignals` 拆分 `latestUserMessageChars`（仅本轮最新 `user` 消息正文）与 `estimatedInputTokens`（全量估算）；
  - `resolveCandidatePlan` 删除 `profile.proRequiredCapabilities` 读取，改为依据 `profile.modalityPolicyJson` 推导 `proNativeModalities` 并对照全量 `messages` 的原生多模态块判定 `needsProByProNative`；
  - `explicitHint` 优先级高于硬能力升档（对齐 PRD BF-02 与 BR-06）。
- **`packages/model-runtime/src/domain/tier-router.ts`**：
  - `ComplexitySignals` 物理删除 `hasVisionContent`、`toolCount`、`hasReasoningEffort`，`totalInputChars` 语义明确为 `latestUserMessageChars`；
  - `resolveComplexityTier` 物理删除 `upgradeOnVision`、`upgradeOnToolsMinCount` 与 `upgradeOnReasoning` 分支，保留 `explicitHint → latestUserMessageChars >= inputCharThreshold → 可选 JEV → fast`（深度思考仅当快链含 `none` 模型时由 `candidate-planner.ts` 硬升档，快链支持思考时留在快链）。
- **`packages/model-runtime/src/core/capability-introspector.ts`**：
  - 统一 `mainChainKeys` 与 `PRO_NATIVE` 的灰度核查口径：`NATIVE` 核查主链（固定链或快+强链去重）+ 对应启用中的灰度节点（`canaryConfigJson.fixedModelKey` / `fastModelKey` / `proModelKey`）；
  - 新增 `PRO_NATIVE` 处理分支：仅提取 `profile.proChainJson`（及启用中强链灰度 `canaryConfigJson.proModelKey`）中具备对应模态能力的活跃资产检查熔断态；健康时返回 `status: 'NATIVE'`，全熔断返回 `DEGRADED`。
- **`packages/model-runtime/src/domain/thinking-params.ts`**：
  - `buildVercelThinkingProviderOptions` 增加 `always_on` 防护：当 `input.thinkingMode === 'always_on' && input.effectiveThinking === 'off'` 时直接返回 `undefined`，确保全协议严禁向 `always_on` 模型下发禁用思考参数。
- **`packages/model-runtime/src/adapters/asset-encoder.ts`**：
  - 移除对已删除常量 `SYSTEM_ROUTING_PROFILE_KEYS.CHAT_DEFAULT` 的硬编码引用：`VISION` 归口至 `SYSTEM_ROUTING_PROFILE_KEYS.CHAT_MULTIMODAL`，`SUMMARY` 归口至 `SYSTEM_ROUTING_PROFILE_KEYS.CHAT_FAST`。

#### 2.2.4 控制面、Agent 与后台调用归口（`apps/api`、`packages/agent-runtime`、`packages/kb`、`packages/core-domains`、`apps/job-worker`）

- **`apps/api/src/modules/model-gateway/`**：
  - `model-gateway.routes.ts`：物理删除 `POST /profiles` 与 `DELETE /profiles/:profileKey`，收紧 `PUT /profiles/:profileKey` Schema；
  - `model-gateway.service.ts`：物理删除 `deleteProfile` 与 `saveProfile(..., 'create', ...)` 分支，改名为 `updateProfile`；强校验 17 条白名单与特化约束；`listProfiles` 注入只读员工计数回调返回 `boundAgentCount`；`updateProfile` 校验上游 `BRIDGE` 引用方防止清空辅助策略模型链破坏上游对话策略；
  - `model-gateway-bff.helpers.ts`：`computeGatewayReadiness` 去掉 `p.profileType === 'system'` 条件（直接按全部 17 条内置活跃策略统计未绑定数）。
- **`apps/api/src/modules/agent/` & `apps/api/src/app.ts`**：
  - `app.ts`：`modelRoutingQueryPort.listChatProfiles()` 改为严格过滤 `BUILTIN_CHAT_PROFILE_KEYS` 并按固定业务序排列；能力摘要补充展示 `PRO_NATIVE`（如“图·仅强链原生”）与 `hasBoundModels`；
  - `agent-preset.service.ts` & `admin-agent.routes.ts`：`modelProfileKey` 默认值迁为 `'chat.standard'`，校验改为强制命中 4 档内置对话策略白名单（非法值返回 `400`）；
  - `agent.service.ts` & `agent-turn-control.service.ts`：兜底默认值迁为 `'chat.standard'`。
- **后台非对话与 Agent 运行时调用归口（严格对齐 PRD §8.2）**：
  - `packages/model-runtime/src/adapters/asset-encoder.ts`：素材解析与预估报价路由表 `VISION` 由 `CHAT_DEFAULT` 改为 `CHAT_MULTIMODAL`，`SUMMARY` 由 `CHAT_DEFAULT` 改为 `CHAT_FAST`（在 T3 内与运行时改造同步完成，保证编译通过）；
  - `packages/agent-runtime/src/adapters/model-runtime.adapter.ts`：`agent.utility` 空链回退目标由 `CHAT_DEFAULT` 改为 `CHAT_FAST`；
  - `packages/agent-runtime/src/adapters/db-preset-resolver.ts`、`core/engine.ts`、`ports/extension-ports.ts`：默认策略键改为 `chat.standard`；
  - `packages/kb/src/services/kb-ingest.pipeline.ts`：知识库图片理解（`describeImageViaVlm`）由 `CHAT_GENERAL` 改为 `CHAT_MULTIMODAL`；
  - `packages/core-domains/src/geo/infra/model-content-rewriter.adapter.ts`：GEO 一稿多态长文改写由 `CHAT_DEFAULT` 改为 `CHAT_STANDARD`；
  - `packages/core-domains/src/wecom/adapters/wecom-model-nurture.adapter.ts` 及企微 fallback 归因常量（`wecom-group.service.ts`、`wecom-group-broadcast.service.ts`、`wecom-sidebar-copilot.service.ts`）：由 `chat.default` 改为 `chat.fast`；
  - `apps/job-worker/src/worker-app.ts`：企微客户发图描述（`describeImage`）由 `chat.general` 改为 `chat.multimodal`；企微客服自动回复（`generateKfReply`）与线索意向抽取（`extractLeadEnrichment`）由 `chat.default` 改为 `chat.fast`。

#### 2.2.5 管理端前端升级（`apps/web-admin`）

严格对照 [`docs/design/lingshu-design-v4.html`](../../../docs/design/lingshu-design-v4.html)、[`spec/prototype/index.html`](../spec/prototype/index.html) 与 `lingshu-ui-ux`（全 `@lingshu/ui` 组件，零原生表单控件，零紫色，居中 `Modal`）：

- **`apps/web-admin/src/api/model-gateway-api.ts`**：
  - 物理删除 `createProfile`、`deleteProfile` 方法；`AdminRoutingProfileDto` 移除 `profileType`/`proRequiredCapabilities`，新增 `profileGroup`、`boundAgentCount`、`bizUsageSummary`。
- **`apps/web-admin/src/pages/llm-gateway/RoutingProfilesTab.tsx`**：
  - 删除「系统内置 / 自定义」子 Tab、「新建自定义策略」按钮、行内「删除」按钮及 `AlertDialog` 删除确认；
  - 改为 `SegmentedControl` 分段筛选：`全部（17）/ 数字员工对话（4）/ 系统专用功能（13）`（COPY-01）；默认按两块白底标题分组平铺展示；
  - 策略行次行展示定位简述 + 关联使用方（对话策略显示 `已关联 N 位数字员工` 及后台调用摘要，COPY-06；系统策略显示触发场景）；能力列展示四态多模态徽章（含 `图·仅强链原生`、`音·桥接`、`思考·可控`）。
- **`apps/web-admin/src/pages/llm-gateway/RoutingProfileFormModal.tsx` & `RoutingProfileContractSection.tsx`**：
  - **统一使用 `profile.profileGroup === 'chat'` 判定对话策略分支**（替换既有 `primaryType === 'llm'`，防止 `compliance.rewrite`、`compliance.semantic_review`、`agent.utility` 被误渲染为对话策略表单）；
  - 彻底删除新建模式逻辑、主能力类型选择、「基础必填能力」与「强链专属附加能力」两排 `Checkbox`；
  - 弹窗头部固定展示策略中文名、只读 `profileKey` 及系统锁定基础能力标签；
  - 对话策略 `RoutingProfileContractSection` 升级为四态 `SegmentedControl`（`关闭 / 全链原生 / 仅强链原生 / 桥接`，COPY-02）：
    - `routingMode === 'fixed'` 时「仅强链原生」置灰；从 `auto_tier` 切回 `fixed` 时自动将全部 `PRO_NATIVE` 模态转为 `NATIVE` 并触发 `toast.info(COPY-03)`；
    - 视频行「桥接」置灰；`chat.multimodal` 图片行「关闭」与「桥接」置灰并展示锁定提示（COPY-08）；
    - `chat.fast` 的深度思考 `SegmentedControl` 禁用「强制开启」；
    - 选「桥接」时按 SSOT 默认选中内置辅助策略（音频→`speech.asr`、文档→`doc.ocr`、图片→`doc.ocr`），若目标辅助策略尚未绑定模型，行内展示警告文案 + 「去配置」按钮（点击切换弹窗编辑目标辅助策略，COPY-04）；
  - 智能分级规则区：彻底删除「工具数量阈值」输入框；「用户正文长度升档阈值（字）」默认 `1500` 并配 COPY-05 辅助说明；保留 JEV 语义分流 `Switch`。
- **`apps/web-admin/src/pages/agents/detail/AgentProfileModal.tsx` & `VersionOrchestrationTab.tsx`**：
  - 默认 `modelProfileKey` 迁为 `'chat.standard'`；
  - 下拉严格渲染 4 档内置对话策略（展示策略名、一句话定位、能力摘要与就绪态）；选中空链策略时下方渲染 `InlineCallout`（COPY-07）及「前往模型网关配置」跳转链接（带 `?tab=profiles&profileKey=<key>` 聚焦打开对应弹窗）。

---

### 2.3 供评审的代码设计（for review check）

本次变更覆盖跨包共享契约、SQL 迁移回迁、运行期分流/自省/思考协议与控制面服务，为保持主文清晰可读，核心代码骨架、类型定义、SQL 迁移与审查要点已独立整理至代码设计附录：

👉 **[查看完整代码设计附录（CODE_DESIGN.md）](CODE_DESIGN.md)**

| 评审模块 | 对应文件 / 符号 | 重点审查问题 | 附录索引 |
| --- | --- | --- | --- |
| 共享 SSOT 与四态契约 | `packages/shared/src/model-runtime.ts`、`model-policy-contract.ts` | 17 条内置策略锁定约束是否完备；`PRO_NATIVE` 推导是否与 `NATIVE` 互斥清晰 | [CODE_DESIGN §1](CODE_DESIGN.md#1-shared-内置策略-ssot-与四态契约) |
| 幂等迁移与零残留清理 | `packages/db/migrations/0063_model_gateway_builtin_profiles.sql`、`agent-preset.repo.ts` | `chat.default → chat.general` 继承优先级与重复执行幂等性；员工回迁是否覆盖草稿与已发布版 | [CODE_DESIGN §2](CODE_DESIGN.md#2-数据库迁移-0063-与-seed-幂等回迁) |
| 运行时分流、自省与协议保护 | `candidate-planner.ts`、`tier-router.ts`、`capability-introspector.ts`、`thinking-params.ts` | 多轮历史原图升档、`PRO_NATIVE` 优先于思考关闭且保护 `always_on`、自省仅查强链熔断 | [CODE_DESIGN §3](CODE_DESIGN.md#3-运行时分流自省与思考协议保护) |
| 控制面写保护与前端联动 | `model-gateway.service.ts`、`RoutingProfileContractSection.tsx` | 上游 `BRIDGE` 清空模型链阻断；切回 `fixed` 自动降级 `PRO_NATIVE→NATIVE` 与锁定态禁用 | [CODE_DESIGN §4](CODE_DESIGN.md#4-控制面写保护与前端四态联动骨架) |

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| -------------- | ---- | -------- | -------- |
| 存量库中 `chat.default` 为空链但 `chat.general` 已绑链，或存在自定义策略被员工引用 | 升级后若未按优先级继承或回迁，将导致线上对话中断或员工找不到策略 | 迁移 0063 严格执行 `chat.default → chat.general` 回退继承，且仅在 `chat.standard` 仍为空链时写入保证幂等；全量非 4 档员工版本统一回迁至对应 4 档 | 真机 PG 迁移回迁集成测试（覆盖空链、双有链、仅 `chat.general` 有链、自定义策略与二次重跑） |
| 历史会话第 2 轮纯文本追问携带第 1 轮历史原图，若只检查本轮消息会落入纯文本快链 | 上游纯文本快链收到 `image` 块直接报 400 | `extractInputSignals` 区分“本轮用户正文长度”与“全量 `messages` 原生多模态块”，只要发往模型的 `messages` 含 `PRO_NATIVE` 原生块即强制升档强链 | `candidate-planner.chain.test.ts` 多轮场景单测 + 真机集成测试 |
| `PRO_NATIVE` 升档至 `always_on` 强链模型且用户关思考时，协议层误传关闭思考参数 | 上游接口报 400 参数非法或异常拒绝 | 同步加固 `buildOpenAiCompatThinkingBodyFields` 与 `buildVercelThinkingProviderOptions`，`always_on` 模型严禁下发禁用思考参数 | `thinking-params.test.ts` 全驱动单测（覆盖 OpenAI 兼容 / Anthropic / Gemini / Responses） |
| 物理清理旧 Key 与字段时遗漏测试夹具或冷门调用方 | 构建/单测失败或运行时报 `MODEL_PROFILE_NOT_FOUND` | 实施末尾执行全仓 `git grep` 零残留检查（AC-07）+ 全量 `pnpm typecheck` 与受影响模块真机 PG+Redis 集成测试 | 静态 grep 检查 + 全量 typecheck + 真机集成测试 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| ----------------- | -------------- | -------------------------- | ------------------------ |
| 商家端工作台（`web-merchant`）与 `AgentCapabilitiesDto` | **完全兼容**：`PRO_NATIVE` 在自省层投影为 `NATIVE`，对外契约字段与枚举零变更 | 无 | 无需商家端发版，后端上线即透明生效 |
| 管理端（`web-admin`）与 `apps/api` | **需同批发布**：`POST/DELETE /profiles` 已物理移除，DTO 删除 `profileType`/`proRequiredCapabilities` | 旧版管理端点击“新建/删除自定义策略”会报 404 | 需按「先跑 DB 迁移 0063 → 滚动发 `api` / `agent-worker` / `job-worker` → 发 `web-admin`」顺序发布 |
| 历史调用日志（`model_invocation_logs`）与异步作业表 | **完全兼容**：`profile_key` 为无外键文本列，旧日志可读可查 | 无 | 无需数据修复 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| ---- | ------------- | -------------------------- | -------- | ---------------- |
| T1：共享 SSOT、四态契约与反向保护重构 | `@lingshu/shared`（FR-01/03/05/09） | 修改：`packages/shared/src/model-runtime.ts`、`model-policy-contract.ts`、`model-policy-impact.ts`、`agent-preset.ts` 及对应单测 | 无 | 17 条内置策略 SSOT、四态契约推导、`AutoTierRules` 瘦身、单测全绿（AC-01/02/07） |
| T2：数据库迁移 0063、Schema 瘦身、Repo 与 Seed 更新 | `@lingshu/db`（FR-01/07/09） | 新增：`packages/db/migrations/0063_model_gateway_builtin_profiles.sql`；修改：`schema/model-runtime.ts`、`schema/agent.ts`、`repositories/model-runtime.repository.ts`、`repositories/agent-preset.repo.ts`、`seeds/model-runtime.seed.ts`、`seeds/agent-presets.seed.ts` | T1 | 真机 PG 执行迁移与二次重跑幂等通过；验证列删除、默认值更新、存量继承回迁及 13 条系统专用策略存量字段清洗（含 `compliance.rewrite` 非空 `modality_policy_json` / 误改 `auto_tier`）（AC-06/07） |
| T3：模型运行时分流、自省、思考协议与 `asset-encoder` 归口 | `@lingshu/model-runtime`（FR-01/04/05） | 修改：`core/candidate-planner.ts`、`domain/tier-router.ts`、`core/capability-introspector.ts`、`domain/thinking-params.ts`、`adapters/asset-encoder.ts` 及对应单测 | T1, T2 | `PRO_NATIVE` 强制升档（含多轮与 `always_on`）、快链支持思考时留在快链 / 仅快链含 `none` 时硬升档、仅本轮用户正文长度判定、自省统一灰度口径与强链熔断、`asset-encoder` `VISION→chat.multimodal` / `SUMMARY→chat.fast` 单测全绿（AC-03/04） |
| T4：控制面收口、数字员工白名单与后台调用归口 | `apps/api`、`packages/agent-runtime`、`packages/kb`、`packages/core-domains`、`apps/job-worker`（FR-01/02/06/09） | 修改：`apps/api/src/modules/model-gateway/{model-gateway.routes.ts,model-gateway.service.ts,model-gateway-contract.helpers.ts,model-gateway-bff.helpers.ts}`、`apps/api/src/modules/agent/{admin-agent.routes.ts,agent-preset.service.ts,agent.service.ts,agent-turn-control.service.ts}`、`apps/api/src/app.ts`、`packages/agent-runtime/src/{adapters/model-runtime.adapter.ts,adapters/db-preset-resolver.ts,core/engine.ts,ports/extension-ports.ts}`、`packages/kb/src/services/kb-ingest.pipeline.ts`、`packages/core-domains/src/geo/infra/model-content-rewriter.adapter.ts`、`packages/core-domains/src/wecom/**`、`apps/job-worker/src/worker-app.ts` | T2, T3 | 真机 PG+Redis 集成测试覆盖策略写保护、反向保护、数字员工 4 档白名单与能力自省闭环（AC-01~06） |
| T5：管理端策略页、四态弹窗与员工选档联动升级 | `apps/web-admin`（FR-02/03/06/08，UI-01~03） | 修改：`apps/web-admin/src/api/model-gateway-api.ts`、`pages/llm-gateway/{RoutingProfilesTab.tsx,RoutingProfileFormModal.tsx,RoutingProfileContractSection.tsx,GatewayReadinessBar.tsx}`（顺势拆分模型链编排与高级分级/灰度子组件）、`pages/agents/detail/{AgentProfileModal.tsx,VersionOrchestrationTab.tsx}` 及前端单测 | T4 | 4+13 分组、以 `profileGroup === 'chat'` 严格区分对话/专用表单、四态契约弹窗、图片锁定原生、桥接未绑定引导、员工 4 档选档与空链提示组件测试通过（AC-01/02/05/08） |
| T6：零残留审计、静态约束与 `web-design-guidelines` 逐行审计 | 全仓收尾（FR-09，NFR-03/04） | 修改：清理遗留测试夹具中的旧 Key 与废弃字段 | T5 | 全仓 `git grep` 零废弃标识残留；`pnpm typecheck`、`pnpm check:constraints` 全绿；`web-design-guidelines` 离线逐行审计 P0/P1 清零（AC-07/08） |
