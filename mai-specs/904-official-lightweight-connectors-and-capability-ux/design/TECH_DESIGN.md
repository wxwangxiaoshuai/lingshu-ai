# 官方轻量协同连接器模板与员工能力展示简化 技术方案

> Feature：904 | 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-30 评审修订版） | Profile：`standard` | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main @ 547ec237` | 状态：已按首轮评审修订，待复评

[返回需求简报](../BRIEF.md) · [查看产品需求规格 PRD](../spec/PRD.md) · [查看供评审代码附录](CODE_DESIGN.md)

## 需求依据与验收

本技术方案严格以 [PRD.md](../spec/PRD.md) 为唯一需求与验收真源，完整承接以下范围、业务规则与验收标准：

- **功能与变更范围**：`FR-01`（10 套 `MARKETPLACE` 官方轻量模板与多实例创建/安全连通测试）、`FR-02`（`weather_intel` `SYSTEM_INTERNAL` 平台内置天气与气象预警 0 配置底座）、`FR-03`（商家端连接器中心双区视图与行业智能置顶）、`FR-04`（8 位正式数字员工「开箱即用本领」大白话映射）、`FR-05`（员工档案外部工具三态勾选装备与推荐模板原位「去连接」）、`FR-06`（运行期 `runtime-bridge` 与员工绑定/个人私有/工作台单轮覆写对齐）、`CHG-01`、`CHG-02`。
- **界面规范与原型依据**：`UI-01`、`UI-02`、[静态高保真原型](../spec/prototype/index.html)、[lingshu-ui-ux 规范](../../../.agents/skills/lingshu-ui-ux/SKILL.md) 及 [V4 设计稿真源](../../../docs/design/lingshu-design-v4.html)。
- **核心约束与验收口径**：`BR-01`～`BR-07`、`NFR-01`～`NFR-03`、`AC-01`～`AC-06`；同步回应 PRD「待确认事项」中多维表格协议选型与群机器人/物流签名策略两大技术定案。
- **不做范围（严格划出）**：封闭行业 SaaS 直连（美团/点评/POS/教培 ERP）、私域商城 OAuth 托管（有赞/微盟）、电子签章闭环、招投标商用情报底座、`DESKTOP_BRIDGE` 桌面连接器、管理端模板可视化 CRUD 后台、四档套餐新连接器配额分档。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **MVP 最小复杂度与零新建表**：
   - 不新建模板表或管理端模板 CRUD：10 套官方模板作为**代码级强类型只读目录**沉淀于 `packages/shared`，由 `packages/capability-hub` 纯函数编译器编译为标准 `HTTP_BRIDGE` 或 `MCP_STREAMABLE_HTTP` 连接器实例并落库至既有 `connectors` 表。
   - 全库仅执行 **2 个增量列迁移**（`connectors.template_code` 与可空 JSONB `tenant_agent_bindings.bound_connector_ids`），100% 复用既有 `CredentialVault`、`ResilienceExecutor`、`ssrfSafeFetch`、`PlatformConnectorInvoker`、`OfficialConnectorsTab` 与 `AgentDossierModal`。
2. **三态隔离与多租户安全内建**：
   - `bound_connector_ids` 严格区分 `null`（跟随岗位默认推荐）、`[]`（明确禁止该员工调用任何团队共享外部工具）与 `string[]`（显式指定集合），并强制仅允许写入本租户 `TENANT + MARKETPLACE` 连接器，彻底隔离 `USER` 个人私有凭证。
   - 所有模板测试与执行经由 `assertSafeRemoteUrl` + `ssrfSafeFetch` 防护；群机器人加签密钥与物流/表单 API Key 全部进入 `connector_credentials`（AES-256-GCM 加密），永不落盘 `endpoint_config` 或审计明文；面向无 `connector.manage` 权限角色投影 `TENANT` 连接器 DTO 时脱敏 Webhook 路径尾段与敏感查询参数。
3. **源码去外部品牌化（`AGENTS.md` 硬约束 & `BR-05`）**：
   - 全部源码标识符、文件名、模板编码（`templateCode`）、签名策略枚举（`HttpSigningStrategy`）与代码注释采用中立技术/业务语义命名（如 `webhook_group_card`、`HMAC_SHA256_BODY_TIMESTAMP`），仅面向用户的模板展示数据字段（`name` / `description` / `placeholder`）包含中文产品名称。
4. **UI 规范严格对齐（`12-ui-gate` & `lingshu-ui-ux`）**：
   - 全部交互与表单基于 `@lingshu/ui` 原语装配（零原生表单控件、零 `Drawer` 抽屉、零紫粉系色、主按钮纯明亮科技蓝、`apps/web-merchant` 仅写布局类 U4），实施收尾纳入 `pnpm check:constraints`（U1–U8/T1–T4）与 `.agents/skills/web-design-guidelines/references/command.md` 离线逐行审计。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph MerchantUI["商家端 (apps/web-merchant + packages/ui)"]
        CTab["ConnectorsTab<br/>已接入外部工具 + 行业置顶官方模板库"]
        TModal["ConnectorTemplateConfigModal<br/>居中 Modal：极简填参 / 安全测试 / 多实例保存"]
        DModal["AgentDossierModal (Tab 2 本领与工具)<br/>开箱即用本领 + 外部工具三态勾选 + 原位去连接"]
    end

    subgraph Shared["契约与目录 SSOT (packages/shared)"]
        TplCat["OFFICIAL_CONNECTOR_TEMPLATES (10套)<br/>+ 行业匹配 & 岗位推荐纯函数"]
        NatCat["NATIVE_ABILITY_CATALOG (15业务包 + 总管家6摘要)"]
        Dto["ConnectorDto / AgentDossierDto / HttpSigningStrategy"]
    end

    subgraph CapHub["能力中台 (packages/capability-hub)"]
        Compiler["template-compiler.ts<br/>蓝图编译 + 嵌套 body 插值"]
        Signer["http-signer.ts<br/>受控 HMAC-SHA256 / MD5 签名"]
        TplSvc["connector-template.service.ts<br/>套餐门禁 / 安全测试 / 多实例实例化"]
        Bridge["runtime-bridge.service.ts<br/>三态绑定 ∩ 个人私有 ∩ 单轮覆写"]
        PlatInv["platform-connector-invoker.service.ts<br/>weather_intel 0积分 + 90min 缓存 + 3s超时"]
    end

    subgraph Domains["API 与运行期 (apps/api + packages/core-domains + workers)"]
        ApiCap["merchant-capability.routes.ts<br/>/connectors/templates/*"]
        ApiDossier["agent-dossier.service.ts<br/>档案聚合 + boundConnectorIds 写入"]
        WeatherSvc["weather-intel.service.ts<br/>城市三级解析 + 高德单供应商 + 窄端口 + 静默降级"]
        AgentRT["agent-runtime (engine-prepare + step-loop)<br/>透传 tenantBinding.boundConnectorIds"]
        Brief["proactive-brief.aggregator.ts + sys_overview.pack.ts<br/>早报与总管家/大脑/获客官天气赋能"]
    end

    subgraph Storage["持久层与缓存 (packages/db + Redis)"]
        PG[("PostgreSQL 16<br/>connectors (+template_code)<br/>tenant_agent_bindings (+bound_connector_ids)<br/>connector_credentials / audits")]
        Redis[("Redis<br/>weather 缓存 5400s / 熔断器 / 目录版本")]
    end

    CTab --> ApiCap
    TModal --> ApiCap
    DModal --> ApiDossier
    DModal -.原位弹出.-> TModal
    ApiCap --> TplSvc
    TplSvc --> Compiler
    TplSvc --> Signer
    TplSvc --> PG
    ApiDossier --> PG
    ApiDossier --> Shared
    AgentRT --> Bridge
    Bridge --> Signer
    Bridge --> PG
    Brief --> WeatherSvc
    WeatherSvc --> PlatInv
    PlatInv --> PG
    PlatInv --> Redis
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D-01 官方模板存储形态** | **代码级只读目录（`packages/shared` SSOT）+ `connectors.template_code` 增量列**。模板与编译器/安全探测强绑定，避免把未配置蓝图混入 `connectors(PLATFORM)` 行引发运行期泄漏或强建 `connector_templates` 表+管理端 CRUD。 | 新增模板需随发版上线（但 904 模板本身含协议签名与安全测试策略，本就需代码审计发布）。备选：建独立模板表+管理端配置（一期无需求，属过度设计）。 | 已收敛（MVP 最优） | [§2.1.1](#211-数据结构设计)、[§2.3.1](#231-官方模板目录与安全编译引擎) |
| **D-02 在线多维表格协议定案（回应 PRD 待确认 #1）** | **飞书多维表格与钉钉 AI 表格统一采用 `MCP_STREAMABLE_HTTP` 模板**（填官方/云端 MCP 连接地址 + 可选访问令牌，并在弹窗 `helperText` 提供清晰的 MCP 地址获取指引）。原因：商家无需自建开放平台应用或维护 2 小时 `tenant_access_token` 换取；复用现有 `discoverMcpTools()` 做纯只读探测（0 脏数据），并自动按 `inferToolGovernance` 映射读 `L1_AUTO` / 写 `L2_INLINE_CONFIRM`。 | 依赖商家在对应表格开启官方 MCP 或提供 MCP 网关地址；若未来需支持直连 REST（应用凭证换 Token），可再补 `OAUTH_2_1` 或托管换票适配器，不影响现有接口契约。 | **已确认定案**（负责人已拍板采用 `MCP_STREAMABLE_HTTP`） | [§2.3.1](#231-官方模板目录与安全编译引擎) |
| **D-03 群机器人加签与物流 MD5 签名策略（回应 PRD 待确认 #2）** | **在 `HTTP_BRIDGE` 扩展封闭枚举 `HttpSigningStrategy` + 纯函数 `http-signer.ts` + `authConfig.apiKeyIn='signing'`**。仅支持 3 种受控密码学协议（`HMAC_SHA256_BODY_TIMESTAMP`、`HMAC_SHA256_QUERY_TIMESTAMP`、`MD5_FORM_PARAM_KEY_CUSTOMER`），密钥由 `CredentialVault` 加密托管并在执行瞬间于内存注入签名，非敏签名元数据（如 `customer`）存于 `authConfig.signingMeta`，零新 npm 依赖、零外部代码执行风险。 | 新增第三方特殊签名协议时需在枚举补 1 个受控策略（低频且安全可控）。备选：开放自定义 JS 签名脚本（安全红线禁区）；为每个平台写独立 Adapter（割裂既有 `HTTP_BRIDGE` 管线与审计/熔断）。 | **已确认定案**（算法已核验且负责人已拍板） | [§2.3.2](#232-受控签名策略与嵌套请求模板编译)、[代码附录 §2](CODE_DESIGN.md#2-受控签名器与嵌套模板编译) |
| **D-04 `boundConnectorIds` 三态语义与总管家锁定** | `tenant_agent_bindings.bound_connector_ids` 采用**可空 JSONB**：`NULL`=跟随岗位默认推荐、`[]`=明确禁止全部 `TENANT` 外部工具、`string[]`=显式白名单。总管家锁定统筹全量，不开放裁剪；`USER` 私有连接器不入表，仅对本人会话生效并受 `connectorPolicy` 约束。 | 后端与前端草稿态均须严格区分 `null` 与 `[]`（不可用 `?? []` 冲掉 `null`）。备选：新增 `connector_binding_mode` 枚举列（多一列同步维护成本，可空 JSONB 已足够清晰）。 | 已按 PRD FR-05/BR-04 定案 | [§2.1.1](#211-数据结构设计)、[§2.3.3](#233-员工绑定三态管理与运行期工具装配) |
| **D-05 天气内置底座（`weather_intel`）挂载点** | **复刻 `pkulaw_mcp`/`qcc_mcp` 模式入 `connectors(SYSTEM_INTERNAL)` + 共享 `WeatherIntelService` + 挂载 `sys_weather_forecast` 工具于 `sys_overview` 能力包**。总管家与经营分析大脑天然拥有 `sys_overview(FULL)`，内容获客官以 `TOOL_ALLOWLIST: ['sys_weather_forecast']` 精准挂载；早报聚合器直接复用 `WeatherIntelService`。 | 不新增 `SystemCapabilityPackCode`（零破坏现有 19 包枚举测试）；需在「开箱即用本领」映射中识别 `sys_overview` 仅含 `sys_weather_forecast` 时不误展「经营数据与异常体检」。备选：新开 `sys_weather` 系统包（改动面扩散到多个枚举与全量测试）。 | 已收敛（最小改动面） | [§2.3.4](#234-平台内置天气与气象预警底座weather_intel) |
| **D-06 8 位正式员工默认 `connectorPolicy` 升级** | 在 `agent-presets.seed.ts` 同步更新 7 位专项员工 `connectorPolicy`（纳入 `office_general` 及对应行业类，其中 `legal` 从 `NONE` 升级为 `ALLOWLIST:['office_general']` 并补充 `connector_load`），由既有 Zero-Overwrite 机制自动为纯系统托管库发布新版本，不覆盖管理员手工改造的员工版本。 | 若老库中管理员曾手工编辑过 `legal` 版本，需由管理员在管理端手动放开 `office_general` 分类。 | 已按 PRD FR-05 ⑤ 定案 | [§2.3.3](#233-员工绑定三态管理与运行期工具装配) |

**减法检查（Convergence Subtraction）**：
- 已删减：独立 `connector_templates` 表、管理端模板后台页面、四档套餐自定义连接器数量上限改动、新第三方签名库、独立 `sys_weather` 能力包枚举、商家端抽屉（Drawer）交互、`weather_intel` 和风天气半成品切换分支（一期收敛为高德天气单供应商实现）。
- 后续演进触发条件（本期不实现）：当官方模板数超过 25 套且运营需热更新模板文案时，再考虑独立模板存储表；当接入有赞/微盟等需定时刷新 `client_credentials` 渠道时，再扩展 `CredentialVault` 客户端凭证模式；当天气底座确需切换和风天气时，再配套补充端点模板与 LocationID 映射。

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

遵循 `02-database-rls.md` 铁律：**零物理外键 DDL、逻辑外键与查询列建索引、全字段中文 COMMENT、保持既有 FORCE RLS 策略**。新增迁移文件：`packages/db/migrations/0072_connector_templates_and_agent_binding.sql`。

| 表名 | 变更类型 | 列名与类型 | 默认值 / 约束 | 索引设计 | 业务含义（中文 COMMENT） |
|---|---|---|---|---|---|
| `connectors` | 新增列 | `template_code TEXT` | `NULL`（允许空） | 部分索引 `idx_connectors_tenant_template (tenant_id, template_code) WHERE deleted_at IS NULL AND template_code IS NOT NULL` | 官方模板编码；仅通过官方模板实例化创建的租户/个人实例非空，自定义与平台内置连接器为 `NULL` |
| `tenant_agent_bindings` | 新增列 | `bound_connector_ids JSONB` | `NULL`（**严格可空，禁 `NOT NULL` 与默认 `'[]'`**） | 部分 GIN 索引 `idx_tenant_agent_bindings_bound_connectors_gin USING GIN (bound_connector_ids jsonb_path_ops) WHERE bound_connector_ids IS NOT NULL` | 专项数字员工装备的团队共享连接器 ID 三态数组：`NULL`=跟随岗位默认推荐、`[]`=明确禁止调用任何团队共享外部工具、非空数组=仅允许所选列表（严禁写入 `USER` 个人私有连接器 ID） |

**数据不变量与级联清理**：
- `connectors.slug` 维持既有唯一索引 `uq_connectors_scope_slug (tenant_id, owner_scope, COALESCE(owner_user_id, ''), slug) WHERE deleted_at IS NULL`。同模板多实例实例化时由后端生成稳定唯一短标识 `${template.slugPrefix}_${rand6}`（≤ 20 字符，满足 `ConnectorSlugSchema`），冲突时自动重试最多 3 次。
- 当 `TENANT` 连接器软删除（`softDeleteConnector`）时，在同租户事务内原子执行 `tenantAgentBindingRepository.removeConnectorIdReferences(tx, tenantId, connectorId, actorUserId)`：仅针对 `bound_connector_ids IS NOT NULL AND bound_connector_ids @> '["<id>"]'::jsonb` 剔除该元素，**绝不将 `NULL` 改写为 `[]`**；若停用（`DISABLED` / `installedEnabled = false`），不改写绑定表，由档案与运行期自动过滤忽略（BR-04 ③）。

#### 2.1.2 数据流设计

##### 链路 A：官方模板安全测试与多实例实例化（含员工档案原位装备）

```mermaid
sequenceDiagram
    actor User as 商家（老板/店长/运营）
    participant UI as ConnectorTemplateConfigModal
    participant API as merchant-capability.routes
    participant TplSvc as ConnectorTemplateService
    participant Ext as 外部目标服务 (HTTPS)
    participant PG as PostgreSQL (TenantTx)

    User->>UI: 填写实例名、范围、Webhook/URL、可选密钥
    opt 点击「测试连通性」（可跳过直接保存）
        UI->>API: POST /connectors/templates/:code/test
        API->>TplSvc: testTemplateConnection(ctx, code, input)
        TplSvc->>TplSvc: 校验 L3 套餐门禁 + SSRF URL 校验 + 编译探测载荷
        TplSvc->>Ext: ssrfSafeFetch / discoverMcpTools (硬超时 8s, 零写 DB)
        Ext-->>TplSvc: 响应状态与业务码校验
        TplSvc-->>UI: { ok, mode, durationMs, message, discoveredToolCount? }
    end

    User->>UI: 点击「保存并启用」
    UI->>API: POST /connectors/templates/:code/instantiate (+ bindAgentCode?)
    API->>TplSvc: instantiateTemplate(ctx, code, input)
    TplSvc->>TplSvc: 校验权限(TENANT需connector.manage) / L3套餐 / 数量上限(100/30) / SSRF / bindAgentCode 合法性
    opt MCP 模板（事务外 I/O，严禁持锁）
        TplSvc->>Ext: discoverMcpTools(8s 超时) 获取 toolsSnapshot
    end
    TplSvc->>PG: withTenantTransaction 写入 connectors(+template_code)
    opt 携带静态密钥/加签密钥（失败则补偿软删新建实例，零孤儿残留）
        TplSvc->>PG: credentialVault.upsertStaticCredential (AES-256-GCM)
    end
    opt 来自员工档案 bindAgentCode 且 ownerScope=TENANT 且有 agent.config.manage
        TplSvc->>PG: 原子更新 tenant_agent_bindings.bound_connector_ids
    end
    TplSvc-->>UI: { connector, autoEquipped: boolean, equipNotice?: string }
```

##### 链路 B：运行期外部工具装配三态与覆写优先级（`FR-06` / `BR-04`）

```mermaid
flowchart TD
    Start["运行期加载员工外部工具<br/>engine-prepare / step-loop-tools"] --> P0{"connectorPolicy.mode === 'NONE'?"}
    P0 -->|是| Empty["返回空集 []"]
    P0 -->|否| P1{"工作台 929 单轮屏蔽?<br/>selectedConnectorIds?.length === 0"}
    P1 -->|是| Empty
    P1 -->|否| Load["加载 ACTIVE + installedEnabled 连接器<br/>(PLATFORM 仅限 visibility=MARKETPLACE，严禁泄漏 SYSTEM_INTERNAL)<br/>过滤降级后无权使用的 L3 模板实例"]
    Load --> Split{"按 ownerScope 分流"}

    Split -->|USER 个人私有| UserRule["仅 ownerUserId === ctx.userId<br/>∩ isConnectorAllowedByPolicy(row, policy)"]
    Split -->|TENANT / PLATFORM| OrchCheck{"isOrchestrator?"}

    OrchCheck -->|是 总管家| OrchAll["全量通过 (policy=ALL)"]
    OrchCheck -->|否 专项员工| TriState{"boundConnectorIds 三态"}
    TriState -->|null 默认推荐| PolicyMatch["isConnectorAllowedByPolicy(row, policy)"]
    TriState -->|空数组 明确禁用| TenantEmpty["TENANT 返回空集 []<br/>(绝不回退默认)"]
    TriState -->|非空数组 显式装备| ExplicitMatch["boundConnectorIds.includes(row.id)"]

    UserRule --> Union["合并 TENANT 集 ∪ USER 集"]
    OrchAll --> Union
    PolicyMatch --> Union
    TenantEmpty --> Union
    ExplicitMatch --> Union

    Union --> WbOverride{"selectedConnectorIds !== undefined?"}
    WbOverride -->|是| Intersect["最终结果 ∩ selectedConnectorIds<br/>(工作台单轮最高优先级)"]
    WbOverride -->|否| Final["按 connectorId ASCII 排序输出"]
    Intersect --> Final
```

##### 链路 C：天气与气象预警零配置底座降级链路（`FR-02` / `BR-06` / `NFR-02`）

1. **城市解析三级优先级**：`explicitCity`（用户提问） → `currentStore.city`（当前选中门店或定时早报绑定门店） → `tenantDefaultStore.city`（租户首个 `ACTIVE` 门店）。三者皆空时：早报静默跳过；对话工具返回 `CITY_REQUIRED` 提示 AI 自然追问。
2. **行政区码解析**：先查内置 370+ 全国地级市静态映射表（0 RTT）；未命中再通过 `PlatformConnectorInvoker` 调 `weather_intel/resolve_city_adcode`（24h 平台缓存）。
3. **天气拉取与降级**：经 `PlatformConnectorInvoker.invoke({ connectorSlug: 'weather_intel', toolName: 'get_city_weather', cacheTtlSeconds: 5400, timeoutMs: 3000 })` 调用；`meterKey = null` 确保 **0 额外工具积分**；未配置平台凭证 / 连接器 `DISABLED` / 熔断 / 超时（> 3s） / 上游异常一律静默降级返回 `null`，绝不阻断早报或主对话。

#### 2.1.3 接口设计

所有接口严守 `01-architecture.md` 三域隔离，商家端全部挂载于 `/api/v1/merchant/*`，响应统一复用 `ApiResult.ok(data, req.traceId)`。

##### 1. 新增商家端官方模板接口（`apps/api/src/modules/capability/merchant-capability.routes.ts`）

| 方法与路径 | 权限中间件 | 请求体 / 查询参数 | 响应结构 | 关键错误与校验 |
|---|---|---|---|---|
| `GET /api/v1/merchant/connectors/templates` | `workspace.chat`（允许只读冻结） | 无 | `{ tenantIndustry, tenantIndustryLabel, planCode, items: ConnectorTemplateCatalogItemDto[] }`（已按商家行业置顶排序，含 `isIndustryRecommended`、`requiresUpgrade`、`installedCount`） | 无 |
| `POST /api/v1/merchant/connectors/templates/:templateCode/test` | `workspace.chat`（写操作态） | `{ fields: Record<string, string>, secret?: string }` | `{ ok: boolean, mode: 'SAFE_WEBHOOK_PING' \| 'READONLY_DISCOVERY' \| 'READONLY_QUERY' \| 'DRY_RUN_PREFLIGHT', durationMs: number, message: string, discoveredToolCount?: number }` | 404 未知模板；403 `CONNECTOR_PLAN_UPGRADE_REQUIRED`（L3 套餐不足）；403 `CONNECTOR_SSRF_BLOCKED`；400 字段缺失/URL 非法；测试失败返回 `200 { ok: false, message }` 以便弹窗内联红色提示不跳错误页 |
| `POST /api/v1/merchant/connectors/templates/:templateCode/instantiate` | `workspace.chat`（写操作态） | `{ name: string, ownerScope: 'TENANT' \| 'USER', fields: Record<string, string>, secret?: string, bindAgentCode?: string }` | `{ connector: ConnectorDto, autoEquipped: boolean, boundAgentCode?: string, equipNotice?: string }` | 403 非老板/店长建 `TENANT`；403 L3 套餐不足；400 超连接器数量上限（`TENANT≤100` / `USER≤30`）；403 SSRF 拦截；400 MCP 发现失败时返回可读错误 |

> **路由注册顺序铁律**：`/connectors/templates` 与 `/connectors/templates/:templateCode/*` 必须注册在 `/connectors/:id` 参数路由**之前**，避免 `templates` 被 `ConnectorIdSchema` 拦截。

##### 2. 增量扩展既有商家端接口

| 方法与路径 | 变更内容 | 权限与不变量 |
|---|---|---|
| `GET /api/v1/merchant/connectors`（及 `GET /api/v1/merchant/connectors/:id`） | 响应项 `ConnectorDto` 增量附加 `templateCode: string \| null`、`templateName: string \| null`、`equippedAgentCount: number`（仅针对 `TENANT` 实例单次批量读取 8 位活跃员工与 `tenant_agent_bindings` 计算，零 N+1；`USER` 实例恒为 `0`，前端展示「仅我可用」）。对无 `connector.manage` 权限的运营角色，在 `toConnectorDto` 中同时脱敏 `TENANT` 实例的 `endpointConfig.url`（及字符串 URL 字段）与 `toolsSnapshot[].httpSpec.urlTemplate` 中的敏感路径尾段与查询参数令牌，列表与详情全量生效。 | 维持 `workspace.chat`；`SYSTEM_INTERNAL` 仍彻底不可见 |
| `GET /api/v1/merchant/agent/presets/:agentCode/dossier` | `tab2_skillsAndData` 新增 `nativeAbilities`、`canAdjustConnectorBinding`、`boundConnectorIds`（三态 `string[] \| null`）、`tenantConnectors`、`personalConnectors`、`recommendedTemplates`（最多 3 条）；彻底移除 `connectorPolicyMode`、`connectorPolicySummary`、`allowedCategoryLabels` 与旧 `connectors`。 | 维持 `workspace.chat`；运营角色 `canAdjustConnectorBinding = false`；总管家 `canAdjustConnectorBinding = false` |
| `PUT /api/v1/merchant/agent/presets/:agentCode/binding` | 请求体扩展为 `{ boundKbIds?: KbId[], boundConnectorIds?: ConnectorId[] \| null }`（两者至少填其一，互不覆盖）；响应返回 `{ agentCode, boundKbIds, boundConnectorIds }`。 | 维持 `agent.config.manage`（仅老板/店长）；总管家返回 `422 AGENT_ORCHESTRATOR_LOCKED`；`boundConnectorIds` 非空时校验全部 ID 必须属于本租户未删除 `TENANT + MARKETPLACE` 连接器，否则 `403` |

### 2.2 配置变更

无新增必选环境变量。`weather_intel` 平台天气底座复用管理端既有的「官方连接器 → 平台内部底座（`SYSTEM_INTERNAL`）」凭证保险箱配置入口：

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `connectors(slug='weather_intel')` 平台托管 `API_KEY` | 高德天气 Web API Key，经管理端 `OfficialConnectorsTab` 加密写入 `connector_credentials`（一期收敛为高德天气单供应商实现；后续如需切换和风，再配套补充端点模板与 LocationID 映射） | 初始 Seed 为 `DISABLED` 且无凭证；未配置或禁用时静默降级返回 `null`，不阻断早报与主对话、不扣商家积分 | 管理端保存凭证并点击「恢复上线」后实时生效（无需重启服务） |

### 2.3 分模块详细设计

#### 2.3.1 官方模板目录与安全编译引擎

- **模板目录 SSOT（`packages/shared/src/connector-templates.ts`）**：
  - 精确定义 10 套 `MARKETPLACE` 官方只读模板元数据（去外部品牌标识符，展示文案承载中文名称）：
    1. `webhook_group_card`（飞书群机器人 · L1 · `office_general` · `HTTP_BRIDGE` · 可选 `HMAC_SHA256_BODY_TIMESTAMP`）
    2. `webhook_group_markdown`（钉钉群机器人 · L1 · `office_general` · `HTTP_BRIDGE` · 可选 `HMAC_SHA256_QUERY_TIMESTAMP`）
    3. `webhook_group_internal`（企微内部群机器人 · L1 · `office_general` · `HTTP_BRIDGE` · 无加签）
    4. `cloud_table_multi_base`（飞书多维表格 · L1 · `office_general` · `MCP_STREAMABLE_HTTP` · 可选 `BEARER`）
    5. `cloud_table_smart_sheet`（钉钉 AI 表格 · L1 · `office_general` · `MCP_STREAMABLE_HTTP` · 可选 `BEARER`）
    6. `form_workflow_table`（简道云业务表 · L2 · `office_general` · `HTTP_BRIDGE` · `BEARER`）
    7. `express_logistics_query`（快递 100 物流查询 · L2 · `ecommerce_live` · `HTTP_BRIDGE` · `API_KEY(signing)` + `MD5_FORM_PARAM_KEY_CUSTOMER`）
    8. `bridge_store_sales`（门店业绩与热销品查询 · L3 · `PRO`+ · `data_bi` · `HTTP_BRIDGE` · 可选 `BEARER`）
    9. `bridge_member_booking`（会员余额与预约档期查询 · L3 · `PRO`+ · `crm_im` · `HTTP_BRIDGE` · 可选 `BEARER`）
    10. `bridge_lead_ticket`（商机回传与业务工单写入 · L3 · `PRO`+ · `crm_im` · `HTTP_BRIDGE` · 可选 `BEARER`）
  - 导出纯函数：
    - `sortTemplatesForIndustry(industry)`：将 `targetIndustries` 显式命中当前 `industry`（不含通配 `'ALL'`）的模板优先置顶，其次按 `L1 → L2 → L3` 与固定序排列；同时标记 `isIndustryRecommended`。
    - `pickRecommendedTemplatesForAgent({ agentCode, industry, installedTemplateCodes, planCode, limit: 3 })`：筛选 `recommendedAgentCodes.includes(agentCode)` 且尚未被该租户实例化的模板，按行业命中优先排序并截取最多 3 条。
    - `isTemplateAllowedByPlan(templateCode, planCode)`：基于 `PLAN_CODE_RANKS` 判断 L3 模板门禁（复用 `@lingshu/shared` 既有枚举秩序）。
- **蓝图编译器（`packages/capability-hub/src/domain/template-compiler.ts`）**：
  - 纯函数 `compileTemplateBlueprint(templateCode, input, allowLocalhostDev)`：
    - 校验所有必填字段（含 `appId` / `entryId` / `customer` 仅允许安全字母数字/连字符/下划线，阻断模板注入）；
    - 对所有 URL 字段强制执行 `assertSafeRemoteUrl`；
    - 编译出标准 `{ transportType, endpointConfig, authScope, authType, authConfig, httpTools, testProbe }`；
    - **群机器人可选密钥分支**：飞书/钉钉群机器人未填可选 `secret` 时，编译结果必须显式落为 `signingStrategy: 'NONE'`、`authScope: 'NONE'`、`authType: 'NONE'`（避免运行期 `applyHttpSigning` 误抛 401）；若后续需要补加签密钥，引导在连接器详情编辑或新建实例；
    - 确认所有写外部工具（群通知、表单新增、商机工单写入）经 `inferToolGovernance` 判定 `hitlLevel = 'L2_INLINE_CONFIRM'`，所有只读查询工具判定 `hitlLevel = 'L1_AUTO'`（满足 BR-07）。
- **多实例实例化原子性与 L3 降级写操作保护（`connector-template.service.ts` + `connector.service.ts`）**：
  - `instantiateTemplate` 在写库前先校验 `bindAgentCode` 存在且合法（若传入 `bindAgentCode` 且 `ownerScope === 'TENANT'` 且非 `orchestrator`，确认目标员工预设存在，非法直接返回 400/404）；写完 `connectors` 后执行 `credentialVault.upsertStaticCredential`，若写凭证失败则在 `catch` 中补偿软删刚创建的 `connectorId` 再向上抛错，保证零孤儿实例残留。
  - 在 `connector.service.ts` 新增共用门禁 `assertTemplatePlanAllowedForMutation(ctx, row)`：非管理端操作且 `row.templateCode` 命中 L3 模板、当前租户 `planCode` 不足时抛 `403 CONNECTOR_PLAN_UPGRADE_REQUIRED`；接入 `sandboxExecute`、`updateConnector`（修改配置或重新启用 `status='ACTIVE'`）与 `setInstallation(enabled: true)`，同时放行只读查看、停用（`DISABLED` / `enabled: false`）与软删除（严格闭环 `BR-02`）。
- **安全连通性测试引擎（`packages/capability-hub/src/services/connector-template.service.ts`）**：
  - 硬超时 `8_000ms`（NFR-02），全量走 `ssrfSafeFetch`：
    - **群机器人 3 套**：编译并签名发送带 `【畅营家】连接测试成功` 的测试消息，**解析响应 JSON 校验业务成功码**（`code === 0 || StatusCode === 0 || errcode === 0`，否则提取脱敏业务错误说明返回 `{ ok: false }`）；
    - **多维表格 2 套（MCP）**：调用 `discoverMcpTools()` 执行纯只读 `tools/list`，校验 `tools.length > 0`；
    - **简道云 / 快递 100 / L3 查询范本**：执行纯只读查询或 `GET`/`HEAD` 探测（简道云 `limit: 1`；快递 100 使用哨兵单号仅校验非鉴权/非签名失败；L3 查询发只读 `GET`/`HEAD`）；
    - **L3 写入范本（`bridge_lead_ticket`）**：发送携带请求头 `X-CYJ-Dry-Run: true` 与 `{"isTest": true, "dryRun": true, "source": "cyjhub_probe"}` 的受控预检请求，校验 HTTP 2xx 且非 401/403（前端文案明确说明为 dry-run 预检，不写入真实生产工单）。
  - 统一错误归一化：将 DNS/连接失败、超时、SSRF 拦截、HTTP 401/403/404/5xx 与签名错误转为 `COPY-09` 可读中文提示，永不回显密钥或内网堆栈。

#### 2.3.2 受控签名策略与嵌套请求模板编译

1. **嵌套 `bodyTemplate` 递归插值（`packages/capability-hub/src/domain/http-compiler.ts`）**：
   - 新增纯函数 `interpolateBodyTemplate(template, args, consumedKeys)`：递归遍历对象与数组中的字符串值，支持整值类型保留替换（`"{{fields}}"` → 原始 JSON 对象/数组）与内联文本插值（`"**{{title}}**\n{{content}}"`）。
   - 当 `bodyTemplate` 含有占位符时仅输出插值后的结构，避免多余顶层字段污染目标接口协议；不含占位符的存量 cURL 模板保持原有浅合并语义完全兼容。
   - 当 `httpSpec.contentType === 'application/x-www-form-urlencoded'` 时按表单编码请求体。
2. **受控密码学签名器（`packages/capability-hub/src/domain/http-signer.ts`）**：
   - 仅支持 `HTTP_SIGNING_STRATEGIES` 封闭枚举，使用 Node 原生 `node:crypto`：
     - `HMAC_SHA256_BODY_TIMESTAMP`：取当前秒级时间戳 `ts`，计算 `HMAC-SHA256(key = "${ts}\n${secret}", data = "")` 的 Base64，将 `timestamp: ts` 与 `sign` 注入 JSON Body。
     - `HMAC_SHA256_QUERY_TIMESTAMP`：取当前毫秒时间戳 `ts`，计算 `HMAC-SHA256(key = secret, data = "${ts}\n${secret}")` 的 Base64，以 `timestamp` 与 `sign` 写入 URL Query。
     - `MD5_FORM_PARAM_KEY_CUSTOMER`：将工具业务入参序列化为 `param`，结合非敏 `signingMeta.customer` 与密钥计算 `MD5("${param}${secret}${customer}").toUpperCase()`，组装 `application/x-www-form-urlencoded`（`customer`、`sign`、`param`）。
3. **凭证保险箱与 HTTP 桥接签名全链路透传（`credential-vault.service.ts` + `http-bridge.adapter.ts`）**：
   - 约定非敏签名元数据 `signingMeta`（如快递 100 `customer`）统一持久化在 `connectors.authConfig.signingMeta`（`Record<string, string>`）。
   - `buildAuthTransport` 新增 `authConfig.apiKeyIn === 'signing'` 分支：不把密钥写入 `headers`/`query`，而是通过 `ResolvedAuthHeaders.signingSecret` 仅在运行期内存中传递，审计日志与错误消息零泄漏。
   - `executeHttpBridgeTool`（`packages/capability-hub/src/adapters/http-bridge.adapter.ts`）增量接收可选参数 `signingSecret?: string` 与 `signingMeta?: Readonly<Record<string, string>>`；在 `compileHttpRequest` 合并 `authHeaders`/`authQuery` 后、发起 `fetchImpl` 前执行 `applyHttpSigning`。
   - 调用方 `runtime-bridge.service.ts`（运行期工具执行）与 `connector.service.ts`（`sandboxExecute` 沙箱试跑）同步透传 `signingSecret: auth.signingSecret` 与 `signingMeta: readSigningMeta(row.authConfig)`，确保快递 100 与加签群机器人在运行期与沙箱试跑均行为一致。

#### 2.3.3 员工绑定三态管理与运行期工具装配

1. **仓储层（`packages/db/src/repositories/tenant-agent-binding.repo.ts`）**：
   - 新增 `upsertBoundConnectorIds(tx: TenantTx, tenantId: TenantId, input: { agentCode, boundConnectorIds: readonly string[] | null, actorUserId })`：
     - `boundConnectorIds === null` 写入 SQL `NULL`；`[]` 写入 `'[]'::jsonb`；非空数组去重后写入 JSONB；**绝不覆盖同行的 `boundKbIds`、`assignedSkillCodes`、`pinnedSkillCodes`**。
   - 新增 `appendBoundConnectorIdIfExplicit(tx: TenantTx, tenantId: TenantId, input: { agentCode, connectorId, fallbackDefaultIds?: readonly string[], policyIncludesNew: boolean, actorUserId })`：
     - 专用于员工档案原位「去连接」建 `TENANT` 实例后的原子装备：
       - 若原行为 `null`（默认推荐态）且新连接器已命中该员工 `connectorPolicy` → 保持 `null`（已自动生效，不破坏后续默认推荐）；
       - 若原行为 `null` 且新连接器未命中默认 `connectorPolicy` → 将 `[...fallbackDefaultIds, connectorId]` 固化为显式绑定；
       - 若原行为非空数组或 `[]` → 去重追加 `connectorId`！
   - 新增 `removeConnectorIdReferences(tx: TenantTx, tenantId: TenantId, connectorId: string, actorUserId: UserId)`：
     - 仅更新 `bound_connector_ids IS NOT NULL AND bound_connector_ids @> ...`，保留 `NULL` 行原样。
2. **档案服务与「开箱即用本领」（`packages/shared/src/native-ability-catalog.ts` + `apps/api/src/modules/agent/agent-dossier.service.ts` + `agent-dossier.helpers.ts`）**：
   - 在 `packages/shared` 定义 `NATIVE_ABILITY_CATALOG`（精确对齐 PRD §8.3 的 15 个业务包大白话映射，过滤 `sys_nav` / `sys_approval` / `sys_store_team` / `sys_agent_ops` 4 个基建包）以及 `ORCHESTRATOR_NATIVE_ABILITIES`（6 项总管家核心统筹摘要）。
   - `projectNativeAbilities(isOrchestrator, systemPackBindings, allowedTools)`：
     - 总管家返回 6 项核心统筹摘要；
     - 专项员工按 `systemPackBindings` 过滤基建包与仅含 `sys_weather_forecast` 的 `sys_overview` 窄绑定，去重映射为中文 `DossierNativeAbilityDto[]`；
     - 无 `systemPackBindings` 的自定义员工按 `allowedTools`（如 `kb_search`/`compliance_check`）兜底映射，保证 100% 非空、零黑话。
   - `projectDossierExternalTools`：
     - 将 `visibleConnectors` 按 `ownerScope` 拆分为 `tenantConnectors`（仅 `TENANT`，不含 `PLATFORM` 蓝图与 `USER`）与 `personalConnectors`（仅当前用户 `USER`）；
     - 计算每个 `TENANT` 实例的 `isRecommendedByDefault` 与 `isEquipped`（结合三态 `boundConnectorIds`）；
     - 调用 `pickRecommendedTemplatesForAgent` 产出最多 3 条未接入官方模板推荐。
3. **运行期装配对齐与 `SYSTEM_INTERNAL` 隔离修复（`packages/agent-runtime` + `packages/capability-hub`）**：
   - **P0 隔离修复**：`runtime-bridge.service.ts` 的 `loadEnabledConnectors` 查询平台级 `ACTIVE` 连接器时，**必须显式传入 `visibility: 'MARKETPLACE'`**（`listByTenant(tx, PLATFORM_TENANT_ID, { ownerScope: 'PLATFORM', visibility: 'MARKETPLACE', status: 'ACTIVE' })`），彻底阻断 `weather_intel`（及 `pkulaw_mcp`/`qcc_mcp`）等 `SYSTEM_INTERNAL` 底座泄漏到商家运行期 `buildCatalogSummary` / `connector_load` / `resolveConnectorTools`。
   - `TenantAgentBindingSnapshot` 新增 `readonly boundConnectorIds: readonly string[] | null`（`executor-facade.ts` 从 `row.boundConnectorIds ?? null` 读取）。
   - `CapabilityProviderPort`（`extension-ports.ts`）的 `buildCatalogSummary`、`resolveConnectorTools`、`resolveToolsForSkill` 增加可选尾参 `agentScope?: { readonly isOrchestrator: boolean; readonly boundConnectorIds: readonly string[] | null }`（向后兼容旧测试签名）。
   - `runtime-bridge.service.ts` 抽取纯函数 `filterScopedConnectors(enabled, opts)`（详见 [代码附录 §4](CODE_DESIGN.md#4-运行期三态过滤与-l3-降级保护)），同时覆盖：
     - `buildCatalogSummary`：通过 `loadScopedConnectors` 调用 `filterScopedConnectors`；
     - `resolveConnectorTools`（及 `resolveToolsForSkill`）：按同一 `filterScopedConnectors` 规则判定，将因 `boundConnectorIds` 排除、策略越界或 L3 套餐降级拦截的连接器归入 `blockedByPolicyConnectors` 返回，防止模型或 `skill_load` 点名绕过；
     - `resolveSingleTool`（HITL/授权恢复路径）：同步校验 L3 模板套餐降级（`ctx.entitlements?.planCode` 不足时返回 `null`）。
   - `engine-prepare.ts` 与 `step-loop-tools.ts`（`connector_load` & `skill_load`）统一从 `pluginCtx.state` 读取 `agentConnectorScope` 并传入 `capabilityProvider`。
4. **8 位官方员工 Seed 升级（`packages/db/src/seeds/agent-presets.seed.ts`）**：
   - 更新 7 位专项员工的 `connectorPolicy`（见 §1.3 D-06），为 `legal` 补齐 `connector_load` 到 `allowedTools`，为 `acquisition` 追加 `{ packCode: 'sys_overview', access: 'TOOL_ALLOWLIST', allowedToolNames: ['sys_weather_forecast'], preload: true }`。

#### 2.3.4 平台内置天气与气象预警底座（`weather_intel`）

1. **Seed 预置（`packages/db/src/seeds/capability-connectors.seed.ts`）**：
   - 扩展 `DEFAULT_SYSTEM_INTERNAL_CONNECTORS` 项定义，支持可选 `transportType`（默认 `'MCP_STREAMABLE_HTTP'`）与 `authConfig`（兼容存量 `pkulaw_mcp` / `qcc_mcp`），新增 `weather_intel`（`ownerScope: 'PLATFORM'`、`visibility: 'SYSTEM_INTERNAL'`、`transportType: 'HTTP_BRIDGE'`、`authScope: 'PLATFORM_SHARED'`、`authType: 'API_KEY'`、`authConfig: { apiKeyIn: 'query', apiKeyName: 'key' }`、`status: 'DISABLED'`、`meterKey: null`），包含高德天气 `get_city_weather` 与 `resolve_city_adcode` 两个只读工具。
   - `PlatformConnectorInvoker` 的 `resolveToolCostMicros('weather_intel', ...)` 返回 `0`（避免管理端 7 天成本大盘虚高）；缓存键统一泛化为 `RedisKeys.platformConnectorCache(slug, toolName, hash)`（保持 `ls:sys:platform_conn_cache:*` 语义，同步替换 `legalConnectorCache` 调用）。
2. **天气服务与窄端口依赖隔离（`packages/core-domains/src/agent-ops/weather-intel.service.ts`）**：
   - **防包级循环依赖**：`packages/capability-hub` 已单向依赖 `@lingshu/core-domains`，故 `weather-intel.service.ts` 严禁反向导入 `packages/capability-hub`，而是复用 `packages/core-domains/src/legal/ports.ts` 已定义的 `PlatformConnectorInvokerPort` 结构等价窄端口，由 `apps/*` 装配层注入具体 `PlatformConnectorInvoker` 实例。
   - 接收 `{ db, platformInvoker: PlatformConnectorInvokerPort, logger }`；
   - `resolveTargetCity(ctx, explicitCity, storeId)`：严格按 `explicitCity > 指定/当前门店 city > 租户默认 ACTIVE 门店 city` 三级解析；
   - `CITY_ADCODE_MAP`：内置 370+ 全国地级及以上城市 6 位行政区码静态表（纯数据文件 `china-city-adcodes.ts`），未命中再调 `weather_intel/resolve_city_adcode`（24h 缓存）；
   - **一期收敛为高德天气单供应商实现**：`normalizeWeatherPayload` 解析高德返回（`forecasts[0].casts`），统一提炼未来 3~4 天预报、恶劣天气预警（暴雨/雷阵雨/大风/暴雪/高温 ≥ 36℃ / 寒潮 ≤ 0℃）与一句话经营提示（保留轻量解析封装，后续若需切换和风天气再配套补充端点模板与 LocationID 映射）；
   - 固定 `cacheTtlSeconds = 5_400`（90 分钟，满足 1~2 小时要求）、`timeoutMs = 3_000`（满足 ≤ 3 秒要求），异常与未配置一律静默降级返回 `null`。
3. **两处业务接入**：
   - **对话工具**：在 `apps/agent-worker/src/system-packs/sys-overview.pack.ts` 注册只读工具 `sys_weather_forecast`（`L1_AUTO`、`isReadOnly: true`、`meterKey: undefined` 0 积分、`timeoutMs: 3_500`），向总管家、经营分析大脑、内容获客官开放；
   - **经营早报**：在 `packages/core-domains/src/agent-ops/proactive-brief.aggregator.ts` 注入可选 `weatherIntelService`，并在 `apps/api`、`apps/job-worker`、`apps/agent-worker` 三处装配点统一注入，早报并发拉取城市天气并在命中时融入 `factsLines` 与告警建议。

#### 2.3.5 商家端 UI 与组件库升级（严格遵循 `lingshu-ui-ux` & `12-ui-gate`）

1. **`@lingshu/ui` 共享档案弹窗升级（`packages/ui/src/ai/agent-dossier-modal.tsx`、`agent-dossier-tabs.tsx`）**：
   - Tab 2 标签改名「本领与工具」（`COPY-05`）。
   - 顶部新增「开箱即用本领」（`COPY-06` + 绿色 `Tag`「内置 · 开箱即用」），2 列 `Surface` 卡片展示 `nativeAbilities`。
   - 底部「外部工具装备」（`COPY-07`）彻底删除 `connectorPolicySummary` 与 `allowedCategoryLabels`（“按需接入”标签），分为：
     - **团队共享已接入工具**：总管家只读展示；专项员工按 `canAdjustConnectorBinding` 渲染 `Checkbox` 勾选卡（支持全不勾选明确禁用、右上角脏态高亮 `Button variant="primary"`「保存装备」与 `Button variant="ghost"`「恢复默认推荐」）；
     - **我的个人私有工具**：仅当 `personalConnectors.length > 0` 时展示，只读标签「仅你本人可用 · 自动生效」；
     - **推荐扩展（未连接）**：最多 3 条，`Button variant="secondary" size="sm"`「去连接」，触发 `onConnectTemplate(tpl, dossier)` 原位打开配置弹窗；
     - 无任何已接入工具且无推荐时展示 `COPY-08` 单行空态。
   - 严格使用内部状态 `draftBoundConnectorIds: string[] | null`，与 `dossier.tab2_skillsAndData.boundConnectorIds` 做严格三态相等比较（区分 `null` 与 `[]`）。
2. **商家端连接器中心双区与居中弹窗（`apps/web-merchant/src/pages/agents/`）**：
   - `AgentsWorkspacePage.tsx`：连接器 Tab 顶部按钮「接入自定义系统」（`COPY-01`）调整为 `variant="secondary"`；同步加载 `listTemplates()` 并传递给 `ConnectorsTab` 与 `AgentsPresetsTab`。
   - `ConnectorsTab.tsx`：拆分为上半区「已接入的外部工具」（展示可读名称、来源模板名、连接状态、已装备员工数/仅我可用、搜索/范围筛选与轻量空态条 `COPY-02`）+ `Divider` + 下半区「官方连接器模板库」（展示「已按『{行业}』智能置顶」、分类胶囊「全部 / 通用协同 / 行业专享 / 系统桥接范本」、搜索框、「本行业推荐」`COPY-03`、「专业版及以上」`COPY-04`、`Button variant="primary"`「使用模板」或套餐不足时 `variant="secondary"`「查看升级」）。
   - 新增 `ConnectorTemplateConfigModal.tsx`（居中 `Modal size="md"`，严禁抽屉）：
     - 复用 `@lingshu/ui` `Modal`、`TextInput`、`RadioGroup`、`Button`、`InlineCallout`、`Surface`、`Text`；
     - 仅渲染当前模板 `fields` + 可见范围单选（运营角色将「团队共享」置灰并说明“团队共享连接器需由老板或店长配置”）+ 密码字段显隐切换；
     - 底部左「测试连通性」、右「取消」+「保存并启用」（`variant="primary"`）；测试失败保留表单、内联展示 `InlineCallout tone="error"`（`COPY-09`）；
     - 复用于连接器中心与 `AgentsPresetsTab`（员工档案原位「去连接」，透传 `bindAgentCode`）。
   - 新增 `ConnectorUpgradeGuideModal.tsx`（居中 `Modal size="sm"`）：`TRIAL` / `LITE` 点击 L3 范本时展示温和升级说明；有 `billing.view` 显示「前往套餐升级」`variant="primary"`，无权限的运营显示「请联系企业管理员升级套餐」。
   - **双层 Modal 叠开与样式门禁 U4 保障**：`AgentDossierModal` 内点击「去连接」叠开 `ConnectorTemplateConfigModal` 须保证按 `Esc` 仅关闭顶层配置弹窗且焦点回归原触发按钮（在组件单测中显式验证）；`apps/web-merchant` 新增与修改文件**严禁出现任何颜色/字阶/圆角/阴影 Tailwind 类与原生表单标签**，所有视觉属性通过 `@lingshu/ui` 的 `Surface`、`Text`、`Heading`、`Tag`、`StatusBadge`、`Divider`、`Button`、`TextInput`、`RadioGroup`、`Checkbox` 表达。

### 2.4 供评审的代码设计（for review check）

因涉及跨 `shared` / `db` / `capability-hub` / `agent-runtime` / `core-domains` / `api` / `ui` 共 7 个模块的契约类型、SQL 迁移、签名算法与运行期三态过滤逻辑，完整代码骨架、状态不变量与逐模块审查要点已拆出至同目录附录：

- 👉 **[供评审代码设计附录（CODE_DESIGN.md）](CODE_DESIGN.md)**

**核心评审重点索引**：
1. **数据迁移与仓储三态原子性**：核查 `0072` SQL 零物理外键、可空 `bound_connector_ids` 与 `removeConnectorIdReferences` 绝不误改 `NULL` 行（见 [CODE_DESIGN.md §1](CODE_DESIGN.md#1-数据库迁移与三态绑定仓储)）。
2. **密码学签名与嵌套 `bodyTemplate` 编译**：核查 3 种受控签名算法正确性、密钥内存级隔离与 `compileHttpRequest` 向下兼容（见 [CODE_DESIGN.md §2](CODE_DESIGN.md#2-受控签名器与嵌套模板编译)）。
3. **官方模板蓝图、套餐门禁与安全测试**：核查 L3 门禁、SSRF 拦截、事务外 MCP 发现、群机器人业务码校验与 dry-run 防脏数据（见 [CODE_DESIGN.md §3](CODE_DESIGN.md#3-官方模板目录与安全测试实例化服务)）。
4. **运行期三态过滤与 L3 降级保护**：核查 `filterScopedConnectors` 对 `null`/`[]`/显式列表/`USER`/929 单轮覆写 6 种组合的正确性（见 [CODE_DESIGN.md §4](CODE_DESIGN.md#4-运行期三态过滤与-l3-降级保护)）。
5. **天气内置底座与三级城市解析**：核查 0 积分、90 分钟缓存、3 秒硬超时与全失败静默降级（见 [CODE_DESIGN.md §5](CODE_DESIGN.md#5-平台内置天气底座服务)）。
6. **档案 DTO 重构与三态前端草稿对比**：核查 `null` vs `[]` 脏态检测、零底层黑话与原位弹窗闭环（见 [CODE_DESIGN.md §6](CODE_DESIGN.md#6-员工档案-dto-与-ui-三态交互骨架)）。

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R-01 三态 `null` 与 `[]` 序列化/更新混淆**：前端或仓储误将 `null` 归一化为 `[]`，或删除连接器时将 `NULL` 改写为 `[]` | 专项员工在未手工配置时意外失去全部外部工具，或全部取消勾选后错误回退默认推荐（违反 AC-05） | DB 列显式允许 `NULL` 无默认值；Zod 用 `.nullable().optional()`；仓储 `removeConnectorIdReferences` 加 `WHERE bound_connector_ids IS NOT NULL`；前后端单测显式覆盖 `null`、`[]`、非空三态互转 | 单元单测 + 真机 PG 集成测试覆盖三态持久化与软删保护 |
| **R-02 群机器人/表格测试接口制造脏数据或误报成功**：部分群机器人接口鉴权/签名错误仍返回 HTTP 200（正文含非 0 `errcode`）；L3 写接口误写入生产工单 | 测试假阳性导致上线后调用失败，或污染商家外部生产系统（违反 AC-01） | 群机器人测试解析 JSON 业务码（`code`/`StatusCode`/`errcode === 0`）；多维表格仅走只读 MCP `tools/list`；简道云仅走 `limit:1` 只读查询；L3 写入强制带 `X-CYJ-Dry-Run: true` + `isTest: true` 并在弹窗明示 | 单元测试模拟 HTTP 200 + 业务错误码、401、超时与 SSRF 拦截 |
| **R-03 租户 Webhook 令牌越权泄露给运营角色**：运营调用 `GET /connectors` 或 `GET /connectors/:id` 读取 `TENANT` 连接器的 `endpointConfig.url` 或 `httpSpec.urlTemplate` 获取群 Webhook 密钥 | 运营可脱离平台私发消息至高管群 | `toConnectorDto` 统一增加 `redactTenantUrls` 选项（`row.ownerScope === 'TENANT' && !hasPermission(ctx.role, 'connector.manage')`），同时脱敏 `endpointConfig` URL 字段与 `toolsSnapshot[].httpSpec.urlTemplate` 中的敏感查询参数与路径尾段，列表与详情全量生效 | 集成测试以 `store_operator` 调用列表与详情接口断言均不含原始令牌 |
| **R-04 `weather_intel` 上游异常或 `SYSTEM_INTERNAL` 运行期泄漏**：高德接口抖动/未配 Key，或启用后意外暴露到商家运行期 `connector_load` | 早报任务超时失败/对话卡顿，或绕过 90 分钟缓存直接暴露底座工具（违反 AC-03 / BR-06 / NFR-02） | 强制 3 秒硬超时 + 90 分钟 Redis 缓存 + `ResilienceExecutor` 自动熔断 + `WeatherIntelService` `try/catch` 返回 `null` 静默降级；`loadEnabledConnectors` 强制加 `visibility: 'MARKETPLACE'` 阻断 `SYSTEM_INTERNAL` 泄漏 | 单测模拟超时（>3s）、未配凭证、熔断均返回 `null`；真机集成测试断言 `ACTIVE` 态 `weather_intel` 绝不出现在 `buildCatalogSummary` / `resolveConnectorTools` |
| **R-05 老库手工修改过的 `legal` 员工被 Seed 误覆盖**：直接修改已存在员工版本会覆盖管理员自定义提示词 | 破坏线上定制配置 | 严格沿用 `agent-presets.seed.ts` 四重 Zero-Overwrite 保护（仅纯系统托管员工自动发新版），管理员手工版本跳过不覆写 | 复用 `agent-preset.repo` 与 seed 集成测试验证 Zero-Overwrite 行为 |
| **R-06 前端门禁或源码品牌名违规**：模板数据与源码标识符混写外部品牌名，或 `apps/web-merchant` 出现样式类/原生控件 | 触发 `pnpm check:constraints` 拦截或评审打回（违反 BR-05 / NFR-03） | 全部代码文件、类型、模板编码、签名枚举与注释严格中立语义命名；业务展示中文名集中存放于 `connector-templates.ts` 数据字面量；所有页面组件仅组合 `@lingshu/ui` | 提交前必跑 `pnpm check:constraints` + `web-design-guidelines` 离线逐行审计 |

---

## 4. 兼容性考量

遵循 `01-architecture.md` §5（首期研发零历史兼容原则），全仓前后端与公共包同批发布、同步推进至新契约，不保留废弃字段双轨兼容：

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| DB 迁移 `0072`（仅 `ADD COLUMN` 可空列） | **向前向后均安全**；老代码读写忽略新列，无需停服 | 无 | 先执行 DB 迁移与 `official-seed`（写入 `weather_intel` 与刷新系统托管员工版本），再滚动发布 `api` / `agent-worker` / `job-worker` / `web-merchant` |
| `AgentDossierDto.tab2_skillsAndData` 契约 | 全仓同步替换，移除 `connectorPolicySummary` / `allowedCategoryLabels` / 旧 `connectors` | 旧版 `web-merchant` 若未同步更新将无法渲染 Tab 2 外部工具区 | `packages/shared`、`packages/ui`、`apps/api`、`apps/web-merchant` 同批构建发版 |
| `PUT /api/v1/merchant/agent/presets/:agentCode/binding` | 向上兼容：仅传 `{ boundKbIds }` 行为不变；新增可选 `boundConnectorIds` | 无 | 随 `apps/api` 发布 |
| 存量自定义连接器（cURL / OpenAPI / MCP） | **100% 兼容**：`template_code` 为 `NULL`，原向导收口于「接入自定义系统」次按钮，全部编辑/凭证/沙箱/审计/授权能力原样保留 | 无 | 无额外迁移 |
| 929 工作台 `ConnectorQuickPicker` | 兼容：`GET /connectors` 仍仅返回已建实例，不混入 10 套未配置模板，工作台单轮开关与屏蔽逻辑保持最高覆写优先级 | 无 | 无需改动 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约、10 套官方模板目录与原生本领目录** | `packages/shared`（D-01、D-02、D-03、FR-04） | 新增：`packages/shared/src/connector-templates.ts`、`packages/shared/src/connector-templates.test.ts`、`packages/shared/src/native-ability-catalog.ts`、`packages/shared/src/native-ability-catalog.test.ts`<br>修改：`packages/shared/src/capability.ts`、`packages/shared/src/agent-team.ts`、`packages/shared/src/tenant.ts`、`packages/shared/src/index.ts` | 无 | 10 套模板目录与行业置顶/岗位推荐纯函数、15 业务包+总管家 6 摘要映射、`HttpSigningStrategy` 枚举与 `AgentDossierDto` 新契约单测全绿；代码标识符/注释零外部品牌名 |
| **T2：DB 增量迁移、仓储扩展与官方 Seed 升级** | `packages/db`（D-01、D-04、D-05、D-06） | 新增：`packages/db/migrations/0072_connector_templates_and_agent_binding.sql`<br>修改：`packages/db/src/schema/capability.ts`、`packages/db/src/schema/agent.ts`、`packages/db/src/repositories/capability-connector.repo.ts`、`packages/db/src/repositories/tenant-agent-binding.repo.ts`、`packages/db/src/repositories/tenant-agent-binding.repo.integration.test.ts`、`packages/db/src/seeds/capability-connectors.seed.ts`、`packages/db/src/seeds/agent-presets.seed.ts` | T1 | 迁移脚本通过零物理外键与中文 COMMENT 审查；真机 PG 测试验证 `bound_connector_ids` 三态写入、原位追加与软删不污染 `NULL` 行；`weather_intel` 与 8 位官方员工 Seed 幂等通过 |
| **T3：能力中台签名器、模板编译、安全测试与三态运行期桥接** | `packages/capability-hub`、`packages/agent-runtime`（D-02、D-03、D-04、FR-01、FR-06） | 新增：`packages/capability-hub/src/domain/http-signer.ts`、`packages/capability-hub/src/domain/http-signer.test.ts`、`packages/capability-hub/src/domain/template-compiler.ts`、`packages/capability-hub/src/domain/template-compiler.test.ts`、`packages/capability-hub/src/services/connector-template.service.ts`、`packages/capability-hub/src/services/connector-template.pg-redis.test.ts`<br>修改：`packages/capability-hub/src/domain/http-compiler.ts`、`packages/capability-hub/src/adapters/http-bridge.adapter.ts`、`packages/capability-hub/src/services/credential-vault.service.ts`、`packages/capability-hub/src/services/connector.service.ts`、`packages/capability-hub/src/services/runtime-bridge.service.ts`、`packages/capability-hub/src/services/platform-connector-invoker.service.ts`、`packages/capability-hub/src/index.ts`、`packages/agent-runtime/src/ports/extension-ports.ts`、`packages/agent-runtime/src/adapters/executor-facade.ts`、`packages/agent-runtime/src/core/engine-prepare.ts`、`packages/agent-runtime/src/core/step-loop-tools.ts` | T1, T2 | 3 种签名、嵌套 body 插值、无密钥群机器人编译与沙箱/运行期签名透传单测全绿；真机 PG+Redis 测试验证多实例创建、写凭证失败补偿软删、SSRF 拦截、L3 套餐门禁与降级保护（含沙箱/编辑/启用/`resolveSingleTool`）、安全测试零脏数据、`ACTIVE` 态 `weather_intel` 不泄漏至 `buildCatalogSummary`/`resolveConnectorTools`、`boundConnectorIds` 三态 + `USER` 私有 + 929 覆写 6 种运行期组合全绿（`afterAll` 零残留） |
| **T4：天气内置底座、API 路由与员工档案聚合闭环** | `packages/core-domains`、`apps/api`、`apps/agent-worker`、`apps/job-worker`（D-05、FR-02、FR-04、FR-05） | 新增：`packages/core-domains/src/agent-ops/china-city-adcodes.ts`、`packages/core-domains/src/agent-ops/weather-intel.service.ts`、`packages/core-domains/src/agent-ops/weather-intel.test.ts`、`apps/api/test/connector-templates-and-dossier.pg-redis.integration.test.ts`<br>修改：`packages/core-domains/src/agent-ops/proactive-brief.aggregator.ts`、`packages/core-domains/src/agent-ops/index.ts`、`apps/api/src/modules/capability/capability.module.ts`、`apps/api/src/modules/capability/merchant-capability.routes.ts`、`apps/api/src/modules/agent/agent-dossier.helpers.ts`、`apps/api/src/modules/agent/agent-dossier.service.ts`、`apps/api/src/modules/agent/merchant-agent-governance.routes.ts`、`apps/agent-worker/src/system-packs/sys-overview.pack.ts`、`apps/agent-worker/src/system-packs/index.ts`、`apps/agent-worker/src/worker-app.ts`、`apps/job-worker/src/worker-app.ts` | T2, T3 | 天气服务单测覆盖三级城市解析、90min 缓存命中、3s 超时与未配置静默降级、0 积分扣减；API 真机 PG+Redis 集成测试覆盖 `AC-01`～`AC-05`、多租户隔离、运营越权拦截与 Webhook URL 脱敏（`afterAll` 零残留） |
| **T5：`@lingshu/ui` 档案 Tab 2 重构与商家端连接器中心双区 UI** | `packages/ui`、`apps/web-merchant`（UI-01、UI-02、CHG-01、CHG-02、AC-06） | 新增：`apps/web-merchant/src/pages/agents/ConnectorTemplateConfigModal.tsx`、`apps/web-merchant/src/pages/agents/ConnectorUpgradeGuideModal.tsx`、`apps/web-merchant/src/pages/agents/connector-templates.test.tsx`<br>修改：`packages/ui/src/ai/agent-dossier-modal.tsx`、`packages/ui/src/ai/agent-dossier-tabs.tsx`、`packages/ui/src/ai/agent-dossier-modal.test.tsx`、`apps/web-merchant/src/api/capability-api.ts`、`apps/web-merchant/src/api/agent-api.ts`、`apps/web-merchant/src/pages/agents/AgentsWorkspacePage.tsx`、`apps/web-merchant/src/pages/agents/ConnectorsTab.tsx`、`apps/web-merchant/src/pages/agents/AgentsPresetsTab.tsx`、`apps/web-merchant/src/pages/agents/agents-workspace.test.tsx` | T1, T4 | 双区连接器中心、行业置顶、L3 升级引导弹窗、员工档案 Tab 2「本领与工具」（开箱即用本领 + 三态勾选 + 原位去连接）及双层 Modal 叠开（`Esc` 仅关顶层且焦点回归）组件单测全绿；全站零紫粉、零原生控件、零抽屉、零底层策略黑话 |
| **T6：全仓门禁、离线可访问性审计与真机回归验证** | 质量门禁（NFR-01、NFR-03、AC-06） | 无新增业务文件（按需修复审计发现） | T1～T5 | ① `pnpm check:constraints`（U1–U8、T1–T4、governance）全绿；② 离线直读 `.agents/skills/web-design-guidelines/references/command.md` 对所有改动 `.tsx` 逐行审计，P0/P1 清零；③ 传入本地真机 `TEST_DATABASE_URL` / `TEST_RLS_DATABASE_URL` / `TEST_REDIS_URL` 跑通受影响模块全量集成测试并确认零脏数据残留 |

---

## 6. 测试计划缺口提示

核查 `mai-specs/904-official-lightweight-connectors-and-capability-ux/` 当前目录尚无 `test/TEST_PLAN.md`。本次新增以下跨端业务链路与边界状态，建议在方案评审通过后补充业务验收测试用例：

1. **多实例与安全探测**：同一模板建双实例独立启停/删除、群机器人业务错码校验、L3 写入 dry-run 无脏数据、SSRF 内网地址拦截（`AC-01`）。
2. **行业置顶与 L3 套餐门禁/降级**：零售 `LITE` vs 家居 `PRO` 置顶排序与升级弹窗、套餐从 `PRO` 降级至 `LITE` 后存量 L3 实例只读保护且运行期不调用（`AC-02`、`BR-02`）。
3. **三态装备与角色隐私边界**：老板全不勾选保存（`[]` 不回退默认）、一键恢复默认（`null`）、原位「去连接」建 `TENANT` 自动装备；运营只读态且原位建 `USER` 私有实例不污染租户绑定（`AC-05`）。
4. **天气底座三级城市解析与静默降级**：多门店切换城市优先取选中门店、未配平台 Key / 3 秒超时静默降级 0 扣分（`AC-03`）。
5. **键盘与视觉走查**：双层 Modal 叠开（员工档案 → 模板配置 Modal）Esc/Tab 焦点闭环与窄屏响应式（`AC-06`）。
