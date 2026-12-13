# 统一厂商多能力发现与路由策略强一致契约 技术方案

> Feature：963 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（2026-12-12 终稿，含 6 项评审闭环） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@f8d3eee` | 状态：复评通过

[返回需求简报](../BRIEF.md) | [产品需求规格](../spec/PRD.md) | [高保真交互原型](../spec/prototype/index.html) | [供评审代码设计附录](CODE_DESIGN.md)

## 需求依据与验收

本方案完整承接 [spec/PRD.md](../spec/PRD.md) 中 **FR-01 ~ FR-11**、**CHG-01 ~ CHG-02**、**UI-01 ~ UI-05**、**BR-01 ~ BR-11** 与 **NFR-01 ~ NFR-05**，以 **AC-01 ~ AC-12** 作为最终验收口径（需求与 AC 唯一维护源仍在 PRD，本文不重复抄写）。

同时明确拍板 PRD 移交技术设计阶段的两项待确认事项：
1. **L2 开放模型元数据字典**：采用 `models.dev/api.json` 作为默认开源元数据上游（支持环境变量 `MODEL_OPEN_CATALOG_URL` 与国内镜像 `MODEL_OPEN_CATALOG_MIRROR_URL` 覆写），Redis 缓存 24h，单次拉取硬超时 5s，断网或异常静默降级至 L1+L4（NFR-01）。
2. **L3 真实能力微探针夹具与超时**：内置零外部存储依赖的最小 Base64 夹具（16×16 纯色 PNG + 0.3s 16kHz 单声道 WAV），批量探针有界并发上限 **3**（单模型内并发 **2**），单能力探针硬超时 **12s**（`thinking_toggle` 双探针 **15s**），全量走 `PLATFORM_TENANT_ID` + `COST_ONLY` 记平台测试成本（NFR-02）。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

- **核心目标**：
  1. **一厂商一账号统一收纳 + 彻底清理脏表脏代码**：重构 `model_providers` 为统一厂商账号，物理删除旧单能力拆分字段（`protocol`、`base_url`）、旧跨渠道密钥复用参数（`reuseCredentialFromProviderId`）、旧 350 行分片预设表（`SERVICE_PROVIDER_PRESETS`）及旧 4 步拆分向导代码（`ProviderSetupWizardDrawer.tsx` + `wizard/*`），零历史兼容残留。
  2. **能力模型 v2 与协议驱动精确透传**：新增 `audio_in` / `video_in` / `file_in` 与三态 `thinkingMode`，在驱动层补齐多模态输入报文序列化与 `enable_thinking` / `thinking` / `reasoning_effort` 精确透传，消除 964 遗留思考泄漏问题。
  3. **四层保鲜自动发现 + 按需 L3 真实微探针**：L1 厂商原生元数据 + L2 Redis 缓存开放字典 + L4 启发式兜底，叠加字段级 `manual` 人工覆写锁；L3 微探针仅人工按需触发，严格隔离网络异常与业务阴性结论。
  4. **前后端同源的策略强一致契约与反向保护**：在 `packages/shared` 沉淀零 I/O 纯函数契约引擎，统一驱动前端策略抽屉防呆过滤、有效能力预览、后端事务内强校验与全对象资产变更反向依赖保护（含备选节点原子移出双路径）。
  5. **管理端极致防呆与 985/965 计价无断点闭环**：严格对照 [高保真交互原型](../spec/prototype/index.html)、[lingshu-ui-ux](../../../.agents/skills/lingshu-ui-ux/SKILL.md) 与公用设计稿 [`docs/design/lingshu-design-v4.html`](../../../docs/design/lingshu-design-v4.html) 落地 5 大视图；全量复用 `@lingshu/ui` 语义原语与组件，零紫色、零原生表单控件、零业务层颜色/字阶/圆角/阴影类（U1–U5），并在任务分解中纳入 `web-design-guidelines` 离线逐行审计。
- **不做范围（严格控边界）**：
  - 商家端工作台动态上传入口、三态思考按钮与 `agent-worker` 原生/桥接物化管线（归属 **962**）。
  - Session Sticky Routing、模型漂移定时巡检告警与灰度分流（归属 **961**）。
  - 旧单能力拆分渠道在线数据迁移或双轨兼容分支（已确认全库清零重建）。

### 1.2 整体架构

本次改造保持现有 Monorepo 单向依赖（`apps/* → packages/model-runtime → packages/db → packages/shared`），核心收敛为 **4 个干净的架构支点**：

```mermaid
flowchart TB
    subgraph Shared["packages/shared (SSOT 纯契约层)"]
        S1["能力模型 v2 枚举 & Schema<br/>(audio_in/video_in/file_in, ThinkingMode, CapabilitySource)"]
        S2["策略契约纯函数引擎 (model-policy-contract.ts)<br/>契约校验 / 有效能力计算 / 候选过滤 / 反向依赖影响评估"]
    end

    subgraph DB["packages/db (清零重构数据层)"]
        D1["0021 清零重建迁移 SQL<br/>model_providers / model_assets / model_routing_profiles"]
        D2["13 条系统内置策略空链 Seed<br/>(零幽灵模型 Key)"]
    end

    subgraph Runtime["packages/model-runtime (统一执行底座)"]
        R1["UNIFIED_VENDOR_CATALOG<br/>统一厂商×ModelType 协议端点解析"]
        R2["四层发现引擎 + L2 Redis 开放字典<br/>+ L3 按需微探针 (COST_ONLY)"]
        R3["candidate-planner 升级<br/>Endpoint 物化 + auto_tier 强一致不降级"]
        R4["协议驱动层升级<br/>多模态报文序列化 + thinking-params 精确透传"]
    end

    subgraph API["apps/api (管理端控制面 BFF)"]
        A1["model-gateway.routes / service<br/>统一厂商 CRUD / 发现 / 探针 / 推荐策略 / 反向保护原子移出"]
    end

    subgraph WebAdmin["apps/web-admin (/llm-gateway)"]
        W1["ProvidersAndModelsTab + UnifiedProviderFormDrawer"]
        W2["ModelDiscoveryDrawer + BatchQuickPricingPanel"]
        W3["RoutingProfileFormDrawer (契约先行+原位配价)"]
        W4["AssetImpactGuardModal + ModelPlaygroundDrawer"]
    end

    WebAdmin --> API
    WebAdmin -.-> Shared
    API --> Runtime
    API --> DB
    Runtime --> DB
    Runtime --> Shared
    DB --> Shared
```

**关键架构亮点（低改动撬动全链路）**：
- **驱动层零侵入解耦**：所有现有 11 个同步/异步协议驱动（`openai-compat-driver`、`vercel-driver`、`embedding-driver`、`rerank-driver`、`ocr-driver`、`moderation-driver`、`image-driver`、`video-driver`、`asr-driver`、`tts-driver`、`cloud-moderation`）仍只消费标准 `DecryptedProviderConfig`（含确定 `protocol`、`baseUrl`、`apiKey`、`customHeaders`）。同步路由在 `candidate-planner`、范式 B 异步作业轮询/延迟执行在 `async-job-engine` 中统一调用 `resolveEffectiveProviderEndpoint(providerAccount, modelType, protocolOverride)` 物化为 `DecryptedProviderConfig`，驱动层完全不感知统一账号结构。

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| ---- | ---------- | ---------- | ------------------- | ---- |
| **D1：`model_providers` 去脏列方案** | 物理删除 `protocol` 与 `base_url`；新增可空 `custom_protocol` / `custom_base_url`（仅 `preset='custom'` 必填）与 `capability_overrides_json`（内置厂商按 `ModelType` 局部覆写端点/协议/独立凭证）。彻底杜绝内置厂商行存伪协议/伪地址。 | 备选：保留 `protocol`/`base_url` 让内置厂商填 `openai_chat` 充数。被拒：属于典型脏字段，会导致下游误读。 | 已对齐 BR-01/BR-02 | [2.1.1](#211-数据结构设计) |
| **D2：策略契约与反向保护引擎下沉 `packages/shared`** | 在 `packages/shared/src/model-policy-contract.ts` 实现零 I/O 纯函数引擎，供管理端前端实时预览/过滤、后端保存强校验、资产变更反向保护与未来 962 自省共用同一套规则。 | 备选：前后端各写一套校验。被拒：极易漂移且测试重复。 | 待方案评审确认 | [2.3.1](#231-共享契约与纯函数策略引擎packagesshared) / [CODE_DESIGN](CODE_DESIGN.md#1-packagesshared-契约与策略纯函数引擎) |
| **D3：L2 开放字典缓存与降级策略** | 采用 `models.dev/api.json`（支持环境变量配置主源与国内镜像），Redis 缓存 24h，首次发现懒加载 + 管理端手动「刷新字典」，单次拉取 5s 硬超时，失败静默降级至 L1+L4。 | 备选：在 `job-worker` 新增定时同步队列 + PG 字典表。被拒：过度设计，Redis 懒刷新 + 手动刷新已满足 24h 保鲜与 NFR-01，且服务保持无状态。 | 已拍板 PRD 待确认项 1 | [2.3.3](#233-统一执行底座packagesmodel-runtime) |
| **D4：L3 真实能力微探针执行与判定** | 仅人工点击触发，后端受控有界并发（批次 ≤ 3、单模型内 ≤ 2）+ 单项 12s/15s 硬超时，单次 HTTP 探针请求硬上限 **5 个模型**（前端多选 > 5 个时自动按 3~5 个分批串行/并发请求，兼顾进度回显与防 HTTP 超时）；以 `PLATFORM_TENANT_ID` + `COST_ONLY` 写入 `model_invocation_logs`；严格区分业务不支持（400/功能报错/空工具调用 → 写回阴性并标 `probed`）与传输/限流/鉴权异常（401/403/429/5xx/timeout → 保留原值并可重试）。 | 备选：丢进 BullMQ 异步队列轮询，或单次请求放开 10+ 模型。被拒：异步队列过重，单次 10 模型最坏耗时超 120s 易触发 HTTP 超时；收紧至单批 ≤ 5 + 前端分批最轻量可靠。 | 已按评审 P1-2 收紧 | [2.3.3](#233-统一执行底座packagesmodel-runtime) / [CODE_DESIGN](CODE_DESIGN.md#3-l3-真实能力微探针与思考透传) |
| **D5：旧拆分向导彻底删除 + 批量配价沉淀复用** | 物理删除 `ProviderSetupWizardDrawer.tsx`、`ProviderDetailDrawer.tsx`（无引用旧抽屉）及 `wizard/*` 全部 6 个旧文件（共 8 个旧文件）；将其中的批量配价逻辑重构提纯为独立组件 `BatchQuickPricingPanel.tsx`，内嵌至 `ModelDiscoveryDrawer.tsx` 挂载完成态；策略抽屉待配价项复用现有共享 `PricingMeterFormDrawer` 原位编辑。 | 备选：保留旧向导兼容。被拒：违反 CHG-01/BR-01 零历史债原则。 | 已对齐 CHG-01/FR-11 | [2.3.5](#235-管理端-ui-与脏代码清理appsweb-admin) |
| **D6：`aliyun_bailian` 默认端点采用千问网关** | `UNIFIED_VENDOR_CATALOG.aliyun_bailian`（展示名「千问」）延续 `0020_qianwen_provider_preset.sql` 决议，默认采用千问统一网关（`https://maas.qianwenaiapi.com/compatible-mode/v1` 与 `/api/v1`；仅 `ocr_cloud_aliyun` 保持 `https://dashscope.aliyuncs.com/api/v1`、`moderation_aliyun` 保持 `https://green-cip.cn-shanghai.aliyuncs.com`）。后续若需接入阿里云百炼官方 DashScope 端点，再独立新增百炼厂商预设。 | 备选：切回 `dashscope.aliyuncs.com`。被拒：会静默回退 0020 既有千问网关配置。 | 已由负责人确认（2026-12-12） | [CODE_DESIGN §2](CODE_DESIGN.md#2-统一厂商目录与端点物化解析) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

采用 `packages/db/migrations/0021_model_runtime_unified_provider_contract.sql` 执行清零重构（零物理外键，全表全字段带中文 `COMMENT`）：

1. **清零初始化**：`TRUNCATE TABLE model_providers, model_assets, model_routing_profiles;`（`model_invocation_logs` 与 `model_async_jobs` 结构无破坏性变更，保持完整）。
2. **`model_providers`（统一厂商渠道配置表）变更**：
   - **删除脏字段**：`DROP COLUMN protocol`、`DROP COLUMN base_url`。
   - **新增字段**：
     | 列名 | 类型 | 约束与默认值 | 中文业务含义 |
     |---|---|---|---|
     | `custom_protocol` | `TEXT` | 可空（仅 `preset='custom'` 必填） | 自定义单能力渠道通信协议；内置统一厂商为 `NULL` |
     | `custom_base_url` | `TEXT` | 可空（仅 `preset='custom'` 必填） | 自定义单能力渠道基础地址；内置统一厂商为 `NULL` |
     | `capability_overrides_json` | `JSONB` | `NOT NULL DEFAULT '{}'::jsonb` | 内置厂商按能力域（`ModelType`）的局部覆写配置：`{ [modelType]: { protocol?, baseUrl?, encryptedApiKey?, apiKeyMask?, customHeaders? } }` |
3. **`model_assets`（模型资产目录表）变更**：
   - **新增字段**：
     | 列名 | 类型 | 约束与默认值 | 中文业务含义 |
     |---|---|---|---|
     | `protocol_override` | `TEXT` | 可空 | 单模型级通信协议覆写（如 `openai_responses` / 同步生图协议），为空时继承厂商能力域默认协议 |
     | `thinking_mode` | `TEXT` | `NOT NULL DEFAULT 'none'` | 深度思考模式：`none`-不支持思考，`always_on`-始终开启，`toggleable`-支持参数开关 |
     | `capability_source` | `TEXT` | `NOT NULL DEFAULT 'heuristic'` | 能力元数据主来源：`manual`-人工锁定，`probed`-已实测，`vendor_native`-厂商原生，`open_catalog`-开放字典，`heuristic`-智能推断 |
     | `locked_fields_json` | `JSONB` | `NOT NULL DEFAULT '[]'::jsonb` | 运营人工锁定字段列表（`capabilities` / `thinkingMode` / `configJson`），锁定字段永不被自动发现或探针覆盖 |
     | `last_probed_at` | `TIMESTAMPTZ` | 可空 | 最近一次 L3 真实能力微探针执行时间 |
     | `probe_evidence_json` | `JSONB` | 可空 | 各能力项最近实测证据：`{ [item]: { status: 'supported'\|'unsupported'\|'error', probedAt, errorReason?, thinkingModeDetected? } }` |
   - **唯一索引保持**：`uq_mmod_model_key`（`model_key` 全局唯一，创建后只读锁定，1:1 对齐 985 `pricing_meters.meter_key`）与 `uq_mmod_provider_model`（`(provider_id, provider_model_id)` 唯一，同一厂商下同模型 ID 仅挂载一次）。
4. **`model_routing_profiles`（模型路由策略表）变更**：
   - **新增字段**：
     | 列名 | 类型 | 约束与默认值 | 中文业务含义 |
     |---|---|---|---|
     | `pro_required_capabilities` | `JSONB` | `NOT NULL DEFAULT '[]'::jsonb` | `auto_tier` 强链（Pro）专属附加必填能力集合；命中后不降级回退至快链 |
     | `modality_policy_json` | `JSONB` | 可空（对话类策略默认全 `OFF`） | 对话策略四模态履行契约：`{ image, audio, video, document }`，每项 `{ mode: 'OFF'\|'NATIVE'\|'BRIDGE', bridgeProfileKey?: string }`（`video` 仅允许 `OFF\|NATIVE`） |
     | `thinking_policy` | `TEXT` | `NOT NULL DEFAULT 'off'` | 对话策略三档深度思考契约：`off`-关闭，`user_controlled`-用户可控，`always_on`-强制开启 |
5. **系统内置 Seed 重构（`packages/db/src/seeds/model-runtime.seed.ts`）**：
   - 作为全部 **13 条**系统内置路由策略的**唯一初始化源**（替代原 `0014`/`0015` 迁移 SQL 中的分散 `INSERT`，并同步在 `packages/shared` 补齐 `SYSTEM_ROUTING_PROFILE_KEYS.CHAT_DEFAULT = 'chat.default'`）：5 条对话/合规策略 + 4 条知识库/解析/审核策略 + 4 条媒资/语音策略，**全部以空链（`[]`）待绑定态初始化**，彻底删除原有的幽灵模型 Key 硬编码；`chat.default` 与 `chat.general` 默认 `routingMode='auto_tier'`、`requiredCapabilities=['chat','tool_use']`、`proRequiredCapabilities=['structured']`、`thinkingPolicy='user_controlled'`、`modalityPolicyJson` 默认四模态全 `OFF`。
   - **冷启动空链口径**：`allowEmptySystemColdStart: true` 仅用于系统 Seed 与反向保护跳过未绑定空链策略；运营在管理端保存或启用策略（`PUT /profiles/:profileKey` 且 `status='ACTIVE'`）时一律**不传**该标记，强制校验链路非空与契约一致（半成品须保存为 `DISABLED` 草稿）。

#### 2.1.2 数据流设计

**1. 资产变更反向依赖保护与备选节点原子移出数据流（FR-09 / BR-09）**：

```mermaid
sequenceDiagram
    participant Admin as 管理端 UI
    participant API as model-gateway.service
    participant Contract as shared 契约引擎
    participant DB as PostgreSQL (PlatformTx)
    participant Cache as Redis config_ver

    Admin->>API: PATCH 模型 / 停用模型 / 停用厂商 / 清空域凭证 / 停用策略<br/>(可选 removeFromBackupChains=true)
    API->>DB: 开启单一 PlatformTx，获取事务级咨询锁 pg_advisory_xact_lock('lingshu:model_gateway_config') 后读取全量资产与 ACTIVE 策略
    API->>Contract: evaluateAssetChangeImpact(mutation, assets, activeProfiles)
    alt 存在破坏契约 / 令链变空 / 被 BRIDGE 绑定
        Contract-->>API: { verdict: 'BLOCKED', impacts: [...] }
        API-->>Admin: 409 CONFLICT (code=MODEL_POLICY_IMPACT_BLOCKED, details.impacts)
        Note over Admin: 展示「严格拦截态」弹窗 + 受影响策略直达链接
    else 仅作为备选节点且移出后所有链仍完整
        Contract-->>API: { verdict: 'CONFIRM_REMOVE_BACKUP', impacts: [...] }
        alt 未传 removeFromBackupChains=true
            API-->>Admin: 409 CONFLICT (code=MODEL_POLICY_BACKUP_CONFIRM_REQUIRED, details.impacts)
            Note over Admin: 展示「备选移出确认态」弹窗（未默认勾选复选框）
        else 显式传入 removeFromBackupChains=true
            API->>DB: 同事务原子更新全部受影响策略链 + 更新目标资产状态
            API->>DB: 同事务写入双侧审计日志 (策略链变更 + 资产停用)
            API->>Cache: invalidateAllInstances() 递增 config_ver
            API-->>Admin: 200 OK (含 removedFromProfileKeys)
        end
    else 无影响
        API->>DB: 更新目标资产 + 写审计日志
        API->>Cache: invalidateAllInstances()
        API-->>Admin: 200 OK
    end
```

**2. 运行时 `auto_tier` 强一致与思考透传数据流（FR-02 / FR-06 / FR-08）**：
- 调用链信号贯通：`capabilities/chat.ts`、`core/runtime-pipeline.ts` 与 `core/stream-pipeline.ts` 将 `enableThinking` 与 `hasOutputSchema: Boolean(req.outputSchema)` 传入 `resolveCandidatePlan`；`extractInputSignals` 扩展识别消息中的 `audio` / `video` / `file` 内容块。
- `resolveCandidatePlan` 解析 `profile.thinkingPolicy` 与请求参数：
  - `off` → `effectiveThinking = 'off'`；`always_on` → `effectiveThinking = 'on'`；`user_controlled` → 按请求 `enableThinking`（或 `reasoningEffort !== undefined`）决定 `'on' | 'off'`。
  - 并将 `thinkingMode: asset.thinkingMode` 与 `effectiveThinking` 写入 `MergedParams` 透传至 `openai-compat-driver` 与 `vercel-driver`。
- 在 `auto_tier` 下计算必须走 `pro` 链的硬触发条件：
  1. 请求隐含或显式需要 `proRequiredCapabilities` 中的任一能力（如 `outputSchema` → `structured`、`tools` → `tool_use`、图片 → `vision`、音频 → `audio_in`、视频 → `video_in`、文件 → `file_in`、开启思考 → `reasoning`）；
  2. `thinkingPolicy === 'user_controlled'` 且 `effectiveThinking === 'on'` 且 `fast` 链存在 `thinkingMode === 'none'` 模型；
  3. 常规 `AutoTierRules`（字数阈值、工具数等）。
- **单向升档与禁止降级铁律**：命中 `pro` 链且 `pro` 链全部熔断时，直接抛出 `MODEL_CIRCUIT_OPEN`，**绝不降级回退至 `fast` 链**；命中 `fast` 链且 `fast` 链全部熔断时，仅当 `pro` 链不违反当前 `effectiveThinking === 'off'`（即 `pro` 链模型均非 `always_on`）时才允许单向升档至 `pro` 链。

#### 2.1.3 接口设计

所有接口均挂在 `/api/v1/admin/model-gateway/*`，读操作需 `admin.model_gateway.read`，写/探针操作需 `admin.model_gateway.manage`，配价写操作独立校验 `admin.pricing.manage`（BR-10 / BR-11）。

| 方法与路径 | 变更类型 | 核心输入 | 核心输出 / 错误语义 |
|---|---|---|---|
| `GET /vendors/catalog` | **新增（替代旧 `/providers/presets`）** | 无 | 返回 `UNIFIED_VENDOR_CATALOG`（5 大内置厂商各能力域默认协议/端点/认证方式 + `custom` 声明） |
| `POST /providers/probe-draft` | **重构（移除 `reuseCredentialFromProviderId`）** | `{ preset, customProtocol?, customBaseUrl?, apiKey?, customHeaders?, capabilityOverrides?, probeDomain? }` | `{ ok, latencyMs, errorReason?, domainResults? }` |
| `POST /providers` | **重构** | `{ providerCode, displayName, preset, customProtocol?, customBaseUrl?, apiKey?, customHeaders?, defaultTimeoutMs?, capabilityOverrides?, verifiedProbeLatencyMs? }` | 返回安全 `AdminModelProviderDto`（含 `capabilityOverrides` 脱敏摘要、`modelCountByType`）；严禁返回明文密钥 |
| `PATCH /providers/:id` | **重构** | 支持更新基础信息、主密钥、局部 `capabilityOverrides`（含清空某域独立凭证）及 `status`；可选 `removeFromBackupChains?: boolean` | 停用或清空仍被活跃模型依赖的异构凭证时触发 FR-09 反向保护（409 `MODEL_POLICY_IMPACT_BLOCKED` / `MODEL_POLICY_BACKUP_CONFIRM_REQUIRED`） |
| `DELETE /providers/:id` | **增强** | 查询参数 `?removeFromBackupChains=true` | 聚合校验旗下全部活跃模型并执行 FR-09 反向保护 |
| `GET /providers/:id/discover` | **重构** | 查询参数 `?domain=all\|llm\|...` | 四层发现引擎输出：`{ catalogStatus: { state, syncedAt, message? }, domains: [...], models: DiscoveredUnifiedModelDto[] }`（含 `alreadyMounted`、`mountedModelId`、`capabilitySource`、`lockedFields`、`thinkingMode`、`effectiveProtocol`、`isCredentialMissing`） |
| `POST /open-catalog/refresh` | **新增** | 无 | 强制刷新 L2 开放模型元数据字典（5s 超时），返回 `{ state: 'SYNCED'\|'DEGRADED', syncedAt, modelCount, message? }` |
| `POST /providers/:id/probe-capabilities` | **新增** | `{ targets: Array<{ providerModelId, modelAssetId?, protocolOverride?, capabilitiesToProbe?: Array<'tool_use'\|'structured'\|'vision'\|'thinking_toggle'\|'audio_in'> }> }`（单次 HTTP 请求硬上限 **≤ 5**，前端多选自动分批请求） | 执行 L3 微探针（`PLATFORM_TENANT_ID` + `COST_ONLY`），返回逐模型逐能力实测结论（`supported \| unsupported \| error`）；若传入已挂载 `modelAssetId` 且字段未加 `manual` 锁，自动写回 DB 并失效缓存 |
| `POST /providers/:id/models/import` | **增强** | 批量挂载模型（含 `thinkingMode`、`capabilitySource`、`protocolOverride`、`configJson`）；支持已挂载模型传入 `syncMetadataOnly: true` 就地同步非锁定元数据 | 返回 `{ imported: AdminModelAssetDto[], synced: AdminModelAssetDto[], recommendedProfiles: RecommendedProfileDto[] }`（FR-05 自动推荐策略） |
| `PATCH /models/:id` | **增强** | `{ displayName?, capabilities?, thinkingMode?, protocolOverride?, configJson?, unlockFields?, status?, removeFromBackupChains? }` | 运营修改能力/思考模式/配置时自动加对应 `manual` 锁；支持 `unlockFields` 显式解锁；删减能力/改思考/停用均执行 FR-09 反向保护 |
| `DELETE /models/:id` | **新增** | 查询参数 `?removeFromBackupChains=true` | 软删除模型资产（保留历史 `pricing_meters` 版本，BR-11），执行 FR-09 反向保护 |
| `POST /profiles` & `PUT /profiles/:profileKey` | **增强** | 新增 `proRequiredCapabilities`、`modalityPolicyJson`、`thinkingPolicy`；支持 `status='DISABLED'` 草稿保存 | 事务内获取配置咨询锁，`status='ACTIVE'` 时强制执行 `evaluateRoutingProfileContract` 强一致校验（不开启空链放行），失败返回 422 逐节点错误明细；返回体附带 `effectiveCapabilities` 与 `unpricedModelKeys`（供 `COPY-10` 预警） |
| `PATCH /profiles/:profileKey/status` & `DELETE /profiles/:profileKey` | **增强** | 启用/停用/删除策略 | 停用或删除前检查是否被其他 `ACTIVE` 策略通过 `BRIDGE` 绑定，若被绑定则返回 409 `MODEL_POLICY_BRIDGE_REFERENCED` |
| `POST /playground/chat` | **增强** | 新增 `enableThinking?: boolean`、`reasoningEffort?: 'low'\|'medium'\|'high'`、`attachments?: Array<{ type: 'image'\|'audio'\|'video'\|'file', dataUrlOrUrl, mimeType, fileName? }>`（载荷上限：图片 ≤ 5MB、音频/文档 ≤ 10MB，路由独立配 `bodyLimit` 与 MIME 校验；视频试跑优先走现有文件上传拿签名 URL 或直接填 HTTPS URL，禁止大视频 Base64 进 JSON Body） | 执行真实多模态与思考透传试跑（`COST_ONLY`），返回 `text`、`reasoningText`、`meta`（含 `resolvedTier`、`thinkingApplied`、`ttftMs`、`costCnyMicros`） |

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `MODEL_OPEN_CATALOG_URL` | L2 开放模型元数据字典主拉取地址（`apps/api` 读取并注入 `model-runtime`） | `https://models.dev/api.json` | 服务启动读取 |
| `MODEL_OPEN_CATALOG_MIRROR_URL` | L2 开放字典国内加速镜像地址（主源超时或失败时自动尝试） | 空（未配置时不尝试镜像，直接降级 L1+L4） | 服务启动读取 |
| Redis Key `ls:platform:model-runtime:open-catalog:v1` | 缓存归一化后的 L2 开放模型字典与 `syncedAt`（TTL 24h） | 缺失时首次发现懒拉取；Redis 不可用时降级 L1+L4 | 运行时动态刷新 |

### 2.3 分模块详细设计

#### 2.3.1 共享契约与纯函数策略引擎（`packages/shared`）

- **修改 `packages/shared/src/model-runtime.ts`**：
  - `MODEL_CAPABILITIES` 新增 `'audio_in' | 'video_in' | 'file_in'`，同步更新 `MODEL_TYPE_MANIFEST.llm.allowedCapabilities` 与 `MODEL_CAPABILITY_LABELS`（音频输入 / 视频输入 / 文档输入）；`SYSTEM_ROUTING_PROFILE_KEYS` 补齐 `CHAT_DEFAULT: 'chat.default'`。
  - 新增并导出 `ThinkingModeSchema`、`CapabilitySourceSchema`、`ModelLockedFieldSchema`、`ModalityKeySchema`、`ModalityFulfillmentModeSchema`、`ModalityPolicyEntrySchema`、`ModalityPolicyJsonSchema`、`ThinkingPolicySchema`、中文标签字典 `THINKING_MODE_LABELS` / `CAPABILITY_SOURCE_LABELS` / `MODALITY_MODE_LABELS` / `THINKING_POLICY_LABELS`。
  - 新增 `normalizeLlmCapabilitiesWithThinking(capabilities, thinkingMode)`：强制维护 BR-03 不变量（`thinkingMode !== 'none'` 自动补入 `reasoning`，`thinkingMode === 'none'` 自动剔除 `reasoning`）。
- **新增 `packages/shared/src/model-policy-contract.ts`**（零 I/O 纯函数，前后端与 962 共用）：
  1. `computeEffectiveProfileCapabilities(profile, allProfilesMap)`：计算策略顶部「有效能力预览条」与 962 自省所需的确定性结果（四模态模式+绑定辅助策略名、有效必填能力集、思考策略状态）。
  2. `evaluateRoutingProfileContract(profile, assetsByKey, allProfilesByKey)`：在 `status === 'ACTIVE'` 时执行 BR-07 & BR-08 全量强一致校验（冷启动空链待绑定检测、链非空与节点 `ACTIVE`、四模态 `NATIVE` 自动并入必填能力、`BRIDGE` 绑定目标存在且非自环且 `ACTIVE` 且非空且按 `resolveEffectiveRequiredCapabilities(target).baseRequired` 判定能力域匹配、视频禁止 `BRIDGE`、三档 `thinkingPolicy` 在 `fixed`/`auto_tier` 下的合法性矩阵），返回结构化 `ContractViolation[]`（精确到 `chain` + `modelKey` + 中文缺失原因）。
  3. `filterCandidateModelsForChain(input)`：前端候选模型选择器实时分组，返回 `{ eligible: Model[], ineligible: Array<{ model, reasons: string[] }> }`，确保不达标模型置灰展示具体缺失项而非静默隐藏（UI-03 / COPY-05）。
  4. `evaluateAssetChangeImpact(mutation, assetsByKey, activeProfiles)`：统一评估 4 类变更（编辑模型、停用/删除模型、停用/删除统一厂商或清空某域覆写凭证、停用/删除辅助策略）的影响，输出精确三态结论：`SAFE` / `CONFIRM_REMOVE_BACKUP` / `BLOCKED` 及受影响策略明细。
- **修改 `packages/shared/src/redis-keys.ts`**：新增 `RedisKeys.modelRuntimeOpenCatalog()`（`ls:platform:model-runtime:open-catalog:v1`）。

#### 2.3.2 数据层清零重构与 Seed（`packages/db`）

- **新增迁移 `packages/db/migrations/0021_model_runtime_unified_provider_contract.sql`**：按 2.1.1 执行表结构清零升级与中文 `COMMENT`。
- **修改 `packages/db/src/schema/model-runtime.ts`**：同步移除 `modelProviders.protocol/baseUrl`，新增统一厂商、能力模型 v2 与策略契约字段。
- **修改 `packages/db/src/repositories/model-runtime.repository.ts`**：更新 `modelProviderRepository`、`modelAssetRepository`、`modelRoutingProfileRepository` 的入参与返回，新增 `modelAssetRepository.softDeletePlatform`、`modelAssetRepository.listByProviderPlatform` 与 `modelRoutingProfileRepository.acquireConfigWriteLockPlatform(tx)`（封装 `SELECT pg_advisory_xact_lock(hashtext('lingshu:model_gateway_config'))`）。
- **重构 `packages/db/src/seeds/model-runtime.seed.ts`**：全量初始化 13 条系统内置路由策略（空链待绑定态 + 正确默认 `proRequiredCapabilities` / `modalityPolicyJson` / `thinkingPolicy`），清除全部硬编码假模型 Key。

#### 2.3.3 统一执行底座（`packages/model-runtime`）

- **重构 `packages/model-runtime/src/protocols/presets.ts`**：
  - **彻底删除**旧 `PROVIDER_PRESETS` 与 `SERVICE_PROVIDER_PRESETS`（清除全部 `qianwen_emb` / `qianwen_img` 等拆分脏预设）。
  - 定义 `UNIFIED_VENDOR_CATALOG`（覆盖 `aliyun_bailian`、`volcengine_ark`、`zhipu_glm`、`deepseek`、`moonshot_kimi`、`custom`），每个内置厂商按 `ModelType` 声明 `defaultProtocol`、`allowedProtocols`、`defaultBaseUrl`、`credentialMode`（如阿里云 `moderation` 为 `aliyun_ak_sk`，其余共享 `api_key`）、`supportsDiscovery`。
  - 实现 `resolveEffectiveProviderEndpoint(account, modelType, protocolOverride?)`：按优先级「单模型 `protocolOverride` > 厂商 `capabilityOverrides[modelType]` > `UNIFIED_VENDOR_CATALOG[preset].domains[modelType]`（或 `custom` 单端点）」解析并解密生成标准 `DecryptedProviderConfig`；若异构能力域（如阿里云内容安全）要求独立 AK/SK 且未配置，抛出带明确指引的 `PROVIDER_DOMAIN_CREDENTIAL_MISSING` 错误。
- **新增 `packages/model-runtime/src/protocols/open-catalog.ts`（L2 开放字典）**：
  - 拉取 `models.dev/api.json`（5s 超时，失败试镜像，再失败返回 `DEGRADED`），归一化提取 `capabilities`（含 `audio_in`/`video_in`/`file_in`/`vision`/`tool_use`/`reasoning`）、`thinkingMode`、`contextWindowTokens`、`maxOutputTokens`，写入 Redis 缓存 24h。
  - 提供 `getOpenCatalog(redis, { forceRefresh? })`，内置模型 ID 模糊规范化匹配（去厂商前缀、版本号匹配）。
- **重构 `packages/model-runtime/src/protocols/discovery.ts`（四层发现引擎）**：
  - 针对统一厂商账号：1）遍历该厂商所有支持发现的能力域（合并相同 `baseUrl` 的 `/models` 请求，避免重复拉取）；2）**L1 原生解析器**：提取 DashScope `inference_metadata` / Gemini `supportedGenerationMethods` / OpenRouter `architecture.input_modalities` / 标准 `capabilities` 等字段，并跨能力域自动分类（`llm` / `embedding` / `rerank` / `image_gen` / `video_gen` / `asr` / `tts` / `moderation`）；3）**L2 叠加**：合并 `open-catalog` 词条；4）**L4 兜底**：极简名称启发式补齐；5）**与已挂载资产对齐**：对已挂载模型标注 `alreadyMounted: true`，若存在 `manual` 锁或 `probed` 证据，严格按 `manual > probed > vendor_native > open_catalog > heuristic` 优先级展示最终态。
  - 统一厂商连通探活 `probeUnifiedProviderConnection`：优先探测主能力域（内置厂商默认 `llm` 或首个已配置域），若传 `probeDomain` 则精确探测指定覆写域（如阿里云内容安全 AK/SK）。
- **新增 `packages/model-runtime/src/protocols/capability-probe.ts`（L3 按需微探针）**：
  - 仅支持 `llm` 模型，默认探测项：`['tool_use', 'structured', 'vision', 'thinking_toggle', 'audio_in']`。
  - 并发控制：轻量有界并发执行器（批次并发 ≤ 3，单模型内并发 ≤ 2），单能力 12s 硬超时（`thinking_toggle` 15s）。
  - 每次真实探测完成后，通过 `invocationLogger` 以 `tenantId = PLATFORM_TENANT_ID`、`billingMode = 'COST_ONLY'`、`capabilityFamily = 'probe.capability'` 落盘 `model_invocation_logs`（严禁扣商家积分）。
  - 精准异常分类：HTTP 401/403/429/5xx、网络断开、超时 → `status: 'error'`（保留原标签）；HTTP 400/422 参数/模态不支持或模型未按预期返回工具调用/合法 JSON → `status: 'unsupported'`（写回阴性并标 `probed`）。
- **新增 `packages/model-runtime/src/domain/thinking-params.ts` & 升级驱动层**：
  - 扩展 `ChatContentPart`（`packages/model-runtime/src/types.ts`）支持 `audio`（`dataBase64` + `format`）、`video`（`videoUrl` + `mimeType?`）、`file`（`fileUrl` / `fileDataBase64` + `fileName` + `mimeType`）。
  - 扩展 `ChatCommonRequest` 支持 `enableThinking?: boolean`；`MergedParams` 新增 `thinkingMode: ThinkingMode` 与 `effectiveThinking: 'on' | 'off' | 'inherit'`，删除脏函数 `detectReasoningOnlyModel`（改为直接读取 `asset.thinkingMode === 'always_on'`）。
  - 升级 `capabilities/chat.ts`、`core/runtime-pipeline.ts`、`core/stream-pipeline.ts`：向 `resolveCandidatePlan` 透传 `enableThinking` 与 `hasOutputSchema: Boolean(req.outputSchema)`。
  - 升级 `openai-compat-driver.ts` 与 `vercel-driver.ts`：完整序列化 `audio`（`input_audio`）/ `video`（`video_url`）/ `file` 内容块，并按 `buildOpenAiCompatThinkingBodyFields` / `buildVercelThinkingProviderOptions` 精确注入思考开关字段（`enable_thinking` / `thinking: { type: 'enabled'|'disabled' }` / `reasoning_effort` / Anthropic `thinking` / Gemini `thinkingConfig`）。
- **升级 `packages/model-runtime/src/infra/config-cache.ts`、`core/candidate-planner.ts` & `core/async-job-engine.ts`**：
  - `config-cache.ts` 加载统一厂商账号并解密主密钥与全部局部覆写密钥（存 `DecryptedProviderAccount`）。
  - `candidate-planner.ts` 通过 `resolveEffectiveProviderEndpoint` 物化端点，扩展 `extractInputSignals` 识别 `audio`/`video`/`file`，并落地 `auto_tier` 强一致、思考分档路由与 `pro` 链禁止降级逻辑。
  - `async-job-engine.ts`：`executePollOrDeferredWorkerTask` 取出 `account = snapshot.providersById.get(job.providerId)` 与 `asset` 后调用 `resolveEffectiveProviderEndpoint(account, asset.modelType, job.protocol ?? asset.protocolOverride)` 物化出 `DecryptedProviderConfig` 再传给 `imageDriver` / `videoDriver` / `asrDriver` / `ttsDriver`；`executeSyncImageWithPlanAFailover` 显式接收 `DecryptedProviderConfig`。

#### 2.3.4 管理端控制面服务（`apps/api/src/modules/model-gateway/`）

- **彻底清理脏代码**：删除 `model-gateway-bff.helpers.ts` 中的 `resolveProviderCredential`（`reuseCredentialFromProviderId` 逻辑），删除 `model-gateway.routes.ts` 与 `model-gateway.service.ts` 中全部 `reuseCredentialFromProviderId` 字段与分支。
- **统一厂商账号与发现/探针编排**：
  - `createProvider` / `updateProvider`：按 `preset` 分别校验 `custom` 必填单端点或内置厂商可选 `capabilityOverrides`，主密钥与覆写密钥统一走 `encryptApiKey`（AES-256-GCM）+ `maskApiKey`；更新时若某域覆写密钥留空且未显式传 `clearCredential: true`，保留原加密值。
  - `discoverProviderModels`：调用四层发现引擎，合并已挂载模型状态与 `lockedFields`，返回按能力域分组结果。
  - `probeModelCapabilities`：调用 L3 微探针；对已挂载且未加 `manual` 锁的模型，单事务写回更新后的 `capabilities`、`thinkingMode`、`capabilitySource='probed'`、`lastProbedAt`、`probeEvidenceJson` 并递增 `config_ver`。
  - `importDiscoveredModels`：支持首次挂载与已挂载项 `syncMetadataOnly`（自动跳过 `lockedFields`）；挂载完成后调用 `recommendProfilesForAssets` 匹配所有 `ACTIVE` 策略中契约兼容或空链待绑定的策略，随响应返回（FR-05）。
- **策略契约校验与反向保护**：
  - 所有模型/厂商/策略写事务在 `withPlatformAdminTransaction` 入口统一执行 `SELECT pg_advisory_xact_lock(hashtext('lingshu:model_gateway_config'))`，串行化控制面低频配置写入，彻底消除 `READ COMMITTED` 下的并发竞态违约（NFR-03）。
  - `upsertRoutingProfile`：在持锁事务内读取当前全部活跃资产与策略，若目标 `status === 'ACTIVE'`，调用 `evaluateRoutingProfileContract` 强校验（不传 `allowEmptySystemColdStart`）；同时批量查询 985 `pricingService` 计算 `unpricedModelKeys`（含主备链与 `BRIDGE` 辅助策略节点）返回前端触发 `COPY-10` 非阻塞预警（BR-11）。
  - `updateModelAsset` / `deleteModelAsset` / `updateProvider` / `deleteProvider` / `updateProfileStatus` / `deleteProfile`：全部在持锁单事务内调用 `evaluateAssetChangeImpact`，严格执行 2.1.2 的三态拦截与备选节点原子移出 + 双侧 `auditRepository.append` 审计。
- **试跑接口增强**：`POST /playground/chat` 支持 `enableThinking` 与原生附件（`image` ≤ 5MB、`audio`/`file` ≤ 10MB，路由独立配 `bodyLimit` 与 MIME 校验；`video` 走现有文件上传签名 URL 或 HTTPS URL，禁止大视频 Base64 进 JSON Body），以 `PLATFORM_TENANT_ID` + `COST_ONLY` 调用 `runtimeClient.chat.invoke`。

#### 2.3.5 管理端 UI 与脏代码清理（`apps/web-admin/src/pages/llm-gateway/`）

> **UI 工程红线核对**：全量遵循 [`lingshu-ui-ux/SKILL.md`](../../../.agents/skills/lingshu-ui-ux/SKILL.md) 与 [`docs/design/lingshu-design-v4.html`](../../../docs/design/lingshu-design-v4.html)，高保真对齐 [`spec/prototype/index.html`](../spec/prototype/index.html)。所有交互控件复用 `@lingshu/ui`（`Button`、`Card`、`Surface`、`Text`、`Heading`、`SegmentedControl`、`Checkbox`、`SelectInput`、`Combobox`、`Switch`、`Tag`、`StatusBadge`、`Drawer`、`AlertDialog`、`InlineCallout`、`Accordion`、`DataTable`、`LocalFilePicker`），零新增原生表单控件、零十六进制/紫色/业务层视觉类（U1–U5）。

- **彻底删除旧拆分向导与无引用旧抽屉脏文件（8 个文件）**：
  - 删除 `ProviderSetupWizardDrawer.tsx`、`ProviderDetailDrawer.tsx`（已核实全仓无引用，由 `UnifiedProviderFormDrawer.tsx` 统一承接编辑与配置查看）
  - 删除 `wizard/WizardStepConnect.tsx`、`wizard/WizardStepModels.tsx`、`wizard/WizardStepPricing.tsx`、`wizard/WizardStepVerify.tsx`、`wizard/provider-code-helper.ts`、`wizard/provider-code-helper.test.ts`
- **新增 / 重构核心页面与组件**：
  1. **`ProvidersAndModelsTab.tsx`（重构，UI-01）**：
     - 统一厂商渠道卡片网格（2 列响应式）：主行人类可读厂商名、次行 `.mono` `providerCode` + 脱敏密钥；右上角展示「含局部覆写」标签（有覆写时）与「连接正常 · 延迟 ms」状态徽标；中部按能力域芯片展示已挂载模型数；底部轻量文字按钮（`variant="text"`）：发现模型、编辑配置、探活，危险操作用 `variant="danger-outline"`。
     - 下方模型资产表：新增思考模式胶囊、元数据来源徽标（含「人工锁定」「已实测」）、计价态与原位「去配价」入口，操作列 `sticky: 'right'`。
  2. **`UnifiedProviderFormDrawer.tsx`（新增，640px，UI-01）**：
     - 顶部选择 5 大内置厂商或「自定义接入」；基础区仅需填写账号名称、主 API Key（`custom` 时额外显示协议与端点）及公共请求头；底部 `Accordion` 折叠区「能力域独立覆写（选填）」按内置厂商能力域列出可覆写端点/协议/独立凭证（如阿里云内容安全 AK/SK 双框），未展开零打扰；底部唯一主按钮「保存并探活」。
  3. **`ModelDiscoveryDrawer.tsx` + `BatchQuickPricingPanel.tsx`（新增，720px，UI-02 / FR-11）**：
     - 顶部「开放字典状态条」（`COPY-01` / `COPY-02` +「刷新字典」按钮）与右上角「手动新增模型」兜底按钮。
     - 能力域 `SegmentedControl` 分组筛选 + 探针成本说明 `COPY-03`。
     - 发现列表区分「未挂载（可勾选）」与「已挂载（禁用重复勾选，提供就地「实测能力」或「同步非锁定元数据」）」；支持单条与「批量实测所选（N）」，实测失败行展示 `COPY-04` 与单项「重试」按钮。
     - 挂载完成态无缝展开：**推荐关联策略 `InlineCallout`（「前往配置」直达） + `BatchQuickPricingPanel`**（按各模型 `modelType` 与解析协议自动带出按词元/按次/按页/按分钟/平台承担快捷表单；无 `admin.pricing.manage` 权限时优雅降级显示 `COPY-09`）。
  4. **`ModelAssetFormDrawer.tsx`（重构，CHG-02）**：
     - 对话模型补齐 `audio_in`/`video_in`/`file_in` 标签勾选与三态 `thinkingMode` 分段器；支持同类型多协议高级覆写；展示能力来源、`lastProbedAt` 与「人工锁定」标记（支持一键解锁恢复自动更新）；保存触发反向保护弹窗。
  5. **`RoutingProfileFormDrawer.tsx`（重构，720px，UI-03 / FR-11）**：
     - 吸顶「有效能力预览条」（调用 `@lingshu/shared` `computeEffectiveProfileCapabilities` 实时渲染）。
     - 含待配价模型时顶部展示非阻塞预警 `COPY-10` + 原位「去配价」（打开共享 `PricingMeterFormDrawer`，保存后刷新计价态且保留策略草稿）。
     - 4 行模态矩阵卡（图片/音频/视频/文档，每行 3 档 `SegmentedControl`，视频行「策略桥接」置灰不可选；选 `NATIVE` 显示自动附加能力；选 `BRIDGE` 展开活跃辅助策略下拉选择器并附计价态）。
     - 3 档深度思考 `SegmentedControl` + 随 `fixed`/`auto_tier` 动态变化的契约说明。
     - 候选模型选择器（调用 `filterCandidateModelsForChain`）：「符合当前契约」置顶、「不满足契约」置灰收纳并逐条列缺失项（`COPY-05`），每项附计价状态与原位「去配价」按钮。
     - 底部次按钮「取消」「保存并试跑」与唯一主按钮「保存策略」。
  6. **`AssetImpactGuardModal.tsx`（新增，UI-04）**：
     - 严格拦截态（`COPY-06` + 受影响策略清单与「去调整策略」直达按钮 + 仅「知道了」关闭）。
     - 备选节点可安全移出态（受影响策略清单 + 默认未勾选 `Checkbox` `COPY-07` + 勾选后激活的「确认移出并停用」危险主按钮）。
  7. **`ModelPlaygroundDrawer.tsx`（重构，720px，UI-05）**：
     - 顶部展示策略生效能力摘要；仅对 `NATIVE` 模态渲染真实文件上传按钮（复用 `LocalFilePicker`），对 `BRIDGE` 模态展示紧凑只读桥接胶囊（`COPY-08` +「试跑辅助策略」直达）；深度思考控件严格按 `thinkingPolicy` 渲染（`off` 隐藏、`always_on` 只读徽标、`user_controlled` 可切换开关）；试跑摘要条展示命中模型、档位、思考态、首字耗时与平台测试成本。

### 2.4 供评审的代码设计（for review check）

由于本次变更横跨 `packages/shared`、`packages/db`、`packages/model-runtime`、`apps/api` 与 `apps/web-admin` 五个子系统，核心契约引擎、统一厂商端点解析、L3 微探针、思考透传与反向保护事务代码骨架独立沉淀于同目录附录 [**CODE_DESIGN.md**](CODE_DESIGN.md)，评审重点索引如下：

| 评审模块 | 关键文件 / 符号 | 核心审查问题 | 附录链接 |
|---|---|---|---|
| **共享契约与策略纯函数引擎** | `packages/shared/src/model-policy-contract.ts`：`evaluateRoutingProfileContract`、`evaluateAssetChangeImpact`、`filterCandidateModelsForChain` | 1）`auto_tier` 思考分档矩阵与 `NATIVE`/`BRIDGE` 联动是否覆盖全部边界？<br/>2）备选移出判定是否保证移出后每条链仍非空且不破坏思考分档契约？ | [CODE_DESIGN §1](CODE_DESIGN.md#1-packagesshared-契约与策略纯函数引擎) |
| **清零表结构与端点解析** | `packages/db/src/schema/model-runtime.ts`、`packages/model-runtime/src/protocols/presets.ts`：`UNIFIED_VENDOR_CATALOG`、`resolveEffectiveProviderEndpoint` | 1）是否彻底消除旧 `protocol`/`base_url` 脏列？<br/>2）单模型 `protocolOverride`、能力域覆写与内置默认三级优先级是否清晰无歧义？ | [CODE_DESIGN §2](CODE_DESIGN.md#2-统一厂商目录与端点物化解析) |
| **L3 微探针与思考参数精确透传** | `packages/model-runtime/src/protocols/capability-probe.ts`、`domain/thinking-params.ts`、`openai-compat-driver.ts` | 1）业务阴性与网络/429/401 异常分类是否准确、绝不误覆盖？<br/>2）千问/方舟/智谱/DeepSeek 关闭思考参数是否按厂商精准透传？ | [CODE_DESIGN §3](CODE_DESIGN.md#3-l3-真实能力微探针与思考透传) |
| **反向保护单事务原子移出** | `apps/api/src/modules/model-gateway/model-gateway.service.ts`：`applyAssetMutationWithGuard` | 1）并发编辑场景下事务内校验与锁顺序是否能防竞态违约？<br/>2）移出后是否同步写入双侧审计并递增 Redis `config_ver`？ | [CODE_DESIGN §4](CODE_DESIGN.md#4-反向保护原子事务与-api-编排) |

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R1：不同厂商关闭深度思考的协议字段存在差异**（如千问用 `enable_thinking: false`，智谱/方舟用 `thinking: { type: 'disabled' }`） | 关闭思考时上游仍输出推理过程，导致 AC-02 失败或额外扣费 | 在 `thinking-params.ts` 按 `preset` + `protocol` 维护显式映射表；通过 L3 `thinking_toggle` 双探针实测验证真实厂商行为 | 驱动报文单元测试 + L3 探针实测验证 |
| **R2：国内服务器直连 `models.dev/api.json` 网络抖动或超时** | 自动发现变慢或报错阻断运营挂载 | 5s 硬超时 + 支持配置 `MODEL_OPEN_CATALOG_MIRROR_URL` 国内镜像 + Redis 24h 缓存 + 失败静默降级至 L1+L4 并展示 `COPY-02` | 断网/503 模拟集成测试（验证 ≤ 10s 返回） |
| **R3：并发修改模型能力与编辑路由策略产生竞态，留下违约 `ACTIVE` 策略** | 线上路由命中不达标模型 | 所有模型/厂商/策略写操作均在 `withPlatformAdminTransaction` 入口获取 `pg_advisory_xact_lock(hashtext('lingshu:model_gateway_config'))` 事务级咨询锁后再读取并强制校验，提交后统一递增 `config_ver` | 绕过前端直调 API 负例 + 并发竞态集成测试 |
| **R4：L3 批量探针触发上游 RPM 限流或单次 HTTP 挂起超时** | 探针失败或触发浏览器/网关超时 | 强制单次 HTTP 请求 ≤ 5 模型（前端多选自动分批请求并逐批回显进度）、有界并发 ≤ 3（单模型内 ≤ 2）、单项硬超时 12s/15s；429/超时归类 `error` 不覆盖原标签并支持单项重试 | 批量探针单测 + 429 模拟集成测试 |
| **R5：管理端重构引入视觉/控件门禁违规或遗漏计价联动** | `pnpm check:constraints` 失败或定价运营流程断裂 | 严格复用 `@lingshu/ui` 组件，不写原生表单控件与业务视觉类；挂载完成态与策略抽屉全量对接 `admin.pricing.manage` 分权与共享 `PricingMeterFormDrawer` | `pnpm check:constraints` + `web-design-guidelines` 离线逐行审计 + 浏览器端到端验收 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| **数据库（PG 16）** | **不兼容（已确认全库清零重建，BR-01）** | `0021` 迁移 `TRUNCATE` 3 张配置表并删除 `model_providers.protocol/base_url` | 需先执行 `0021` 迁移 + 重跑 `seedModelRoutingProfiles`，再启动新版 `api`/`agent-worker`/`job-worker` |
| **管理端 API & `web-admin`** | **同步破坏性升级（BR-01）** | 移除 `GET /providers/presets` 与 `reuseCredentialFromProviderId` 字段；新增 `/vendors/catalog`、`/open-catalog/refresh`、`/probe-capabilities` | `api` 与 `web-admin` 同批发布 |
| **上游业务调用方（972 Agent / 980 合规 / 976 知识库 / 977 媒资）** | **100% 向后兼容** | 调用侧仍按 `profileKey` / `modelKey` 调用 `ModelRuntimeClient`，统一厂商多能力解析对调用侧完全透明 | 无需修改上游业务代码（962 后续按需读取新契约字段） |
| **985 计价引擎（`pricing_meters`）** | **100% 兼容** | `model_key` 仍保持 `<prefix>.<providerCode>.<modelSlug>` 1:1 对齐；软删除模型绝不级联删除历史计价版本（BR-11） | 无需改动 985 表结构 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约与策略纯函数引擎** | `packages/shared` / D2 | 修改：`packages/shared/src/model-runtime.ts`、`redis-keys.ts`、`index.ts`<br/>新增：`packages/shared/src/model-policy-contract.ts`、`model-policy-contract.test.ts` | 无 | 能力模型 v2、三态思考、模态契约枚举及纯函数引擎单测 100% 通过（覆盖 AC-06/07/08/09 纯逻辑） |
| **T2：清零重构数据库 Schema、迁移、仓储与 Seed** | `packages/db` / D1 | 新增：`packages/db/migrations/0021_model_runtime_unified_provider_contract.sql`<br/>修改：`packages/db/src/schema/model-runtime.ts`、`repositories/model-runtime.repository.ts`、`seeds/model-runtime.seed.ts` | T1 | 迁移 SQL 零物理外键、全中文字段注释；13 条系统策略空链 Seed 幂等执行通过；真机 PG 建表与仓储测试通过 |
| **T3：统一厂商目录、端点物化与驱动层升级** | `packages/model-runtime` / D1, D6 | 修改：`protocols/presets.ts`（删除旧分片预设，千问默认地址沿用 0020）、`types.ts`、`domain/param-merger.ts`、`infra/config-cache.ts`、`core/candidate-planner.ts`、`core/async-job-engine.ts`、`core/runtime-pipeline.ts`、`core/stream-pipeline.ts`、`capabilities/chat.ts`、`protocols/openai-compat-driver.ts`、`protocols/vercel-driver.ts`<br/>新增：`domain/thinking-params.ts`、`domain/thinking-params.test.ts` | T1, T2 | 端点三级物化（含 `async-job-engine` 异步作业轮询/执行）回归通过；音视频/文件报文与双驱动三态思考开关精确透传单测通过（AC-02）；`outputSchema` 及多模态触发 `auto_tier` 强一致不降级单测通过（AC-06） |
| **T4：四层发现引擎、L2 开放字典与 L3 按需微探针** | `packages/model-runtime` / D3, D4 | 新增：`protocols/open-catalog.ts`、`protocols/capability-probe.ts`、`protocols/discovery-and-probe.test.ts`<br/>修改：`protocols/discovery.ts`、`index.ts` | T3 | L1/L2/L4 优先级与 `manual` 锁单测通过；L2 断网 5s 降级测试通过（AC-03）；L3 单批 ≤ 5、并发/超时/错误隔离、`thinking_toggle` 双探针真值表与 `COST_ONLY` 日志断言通过（AC-04） |
| **T5：管理端控制面 API 升级与脏代码清理** | `apps/api` / D4 | 修改：`apps/api/src/modules/model-gateway/model-gateway.routes.ts`、`model-gateway.service.ts`、`model-gateway-bff.helpers.ts`（清除 `reuseCredentialFromProviderId`）、`model-gateway.pg-redis.integration.test.ts` | T2, T4 | 真机 PG + Redis 集成测试全绿（AC-01/03/04/05/06/07/08/09/11/12 后端契约、咨询锁并发竞态负例、双路径反向保护原子事务与审计、权限 403 拦截、测试数据零残留） |
| **T6：管理端 `/llm-gateway` UI 重构与脏向导清理** | `apps/web-admin` / D5 | **删除**：`ProviderSetupWizardDrawer.tsx`、`ProviderDetailDrawer.tsx`、`wizard/WizardStepConnect.tsx`、`wizard/WizardStepModels.tsx`、`wizard/WizardStepPricing.tsx`、`wizard/WizardStepVerify.tsx`、`wizard/provider-code-helper.ts`、`wizard/provider-code-helper.test.ts`<br/>**新增**：`UnifiedProviderFormDrawer.tsx`、`ModelDiscoveryDrawer.tsx`、`BatchQuickPricingPanel.tsx`、`AssetImpactGuardModal.tsx`<br/>**修改**：`api/model-gateway-api.ts`、`ProvidersAndModelsTab.tsx`、`ModelAssetFormDrawer.tsx`、`RoutingProfileFormDrawer.tsx`、`RoutingProfilesTab.tsx`、`ModelPlaygroundDrawer.tsx`、`GatewayReadinessBar.tsx` | T5 | 完整还原原型 UI-01~UI-05 与 985/965 计价联动（AC-01/05/10/12）；无任何旧拆分向导与 `reuseCredentialFromProviderId` 残留 |
| **T7：全仓静态门禁、`web-design-guidelines` 离线审计与真机验收** | 全仓 / NFR-04, NFR-05 | 运行 `pnpm check:constraints`、`typecheck`、受影响包单测与真机 PG+Redis 集成测试；离线直读 `.agents/skills/web-design-guidelines/references/command.md` 对变更前端文件逐行审计 | T6 | U1–U5、T1/T2 零违规；`web-design-guidelines` P0/P1 清零；本地 PG/Redis 零测试数据残留（AC-11） |
