# 能力层底座（连接器范式、MCP/HTTP-to-MCP 桥接、OAuth 2.1 挂起授权与 Skill-Tool 动态联动）技术方案

> Feature：969 | 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-10 评审修订版） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main` (`433b71d`) | 状态：评审修订版（已吸收 [design_review.md](../review/design_review.md) 全部 P0/P1/P2 及负责人拍板口径）

[返回需求简报](../BRIEF.md) | [供评审代码设计附录](CODE_DESIGN.md)

## 需求依据与验收

本方案严格承接 [PRD.md](../spec/PRD.md) 的全部功能需求（FR-01 ~ FR-14、FR-C01 ~ FR-C03）、业务规则（BR-01 ~ BR-13）、非功能要求（NFR-01 ~ NFR-06）与 12 条验收标准（AC-01 ~ AC-12）。

- **有效需求维护源**：[spec/PRD.md](../spec/PRD.md)
- **本期交付范围**：新建独立横向能力中台 `@lingshu/capability-hub`、新增 5 张数据库表及 3 张既有表增量字段（迁移 `0019`）、升级 `@lingshu/agent-runtime` 至 10 步统一治理管线与动态工具挂载、实现 MCP OAuth 2.1 与 971 Checkpoint 挂起续跑闭环、打通 985 官方付费工具最前置逾额预检与原子预冻结结算、提供 `apps/api` 双端 BFF/回调/试跑接口及 `apps/job-worker` 挂起超时清理守护任务。
- **本期不做范围**：双端前端 UI 与 720px 试跑抽屉（归属 [968](../../968-capability-connectors-and-skills-ui/BRIEF.md)）、对外反向标准 MCP Server HTTP 端点、OAuth 2.1 CIMD 托管元数据端点、Electron `DESKTOP_BRIDGE` 实际执行通道（仅预留枚举）、云端 `stdio`（永久禁止）、对话流沉淀自定义连接器为 Skill 向导。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **架构零协议耦合（NFR-05）**：新建独立横向包 `packages/capability-hub`（与 `model-runtime`、`kb` 平级），承载 MCP SDK、HTTP 桥接、SSRF 守卫、OAuth 2.1、凭证加密与弹性熔断；`@lingshu/agent-runtime` 仅通过窄 Port 与之交互，不新增任何外部协议或 HTTP/OAuth 依赖。
2. **复用现有底座优先（MVP 减法）**：
   - 复用 972 `ToolPlane`、`AgentToolGovernanceRegistry`、`SpillStoragePort` 与 5 层上下文装配；
   - 复用 971 `agent_skills` 三层合并、HITL 挂起恢复 Checkpoint 与 `AgentWorkerClient` 跨实例 Resume 派发链路；
   - 复用 985 `PricingService`、`MeteringService`（`estimateAndHold` / `settleCommit` / `releaseHold`）与 `@lingshu/billing` `calculateUsageMetering`；
   - 复用 `packages/shared` A2UI 强事务卡目录（新增 `connector_auth`，增量扩展 `hitl_approval`，直接复用 `credit_insufficient`）；
   - 借鉴 `packages/model-runtime/src/security/credential-cipher.ts` 的 AES-256-GCM 范式，扩展主密钥版本轮换（Key Ring）能力。
3. **安全与资金不可妥协**：
   - **逾额预校验最前置（BR-09）**：付费工具在管线 ① 即执行只读余额与 `maxRunCredits` 预检，零审批、零授权、零外调直接拦截；
   - **四重多租户与跨人隔离（BR-01, BR-03）**：`PLATFORM` 连接器归属 `PLATFORM_TENANT_ID` 走双事务查询，`USER` 连接器与 `USER_PERSONAL` 凭证严格按 `(tenantId, userId)` 强过滤且禁止他人代批；
   - **全链路无状态与真实中间件（BR-12）**：OAuth `state`、连接器快照缓存、滑窗熔断器、分布锁全部外置 Redis，严禁内存缓存业务状态，零物理外键 DDL，全表/字段带中文 `COMMENT`。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Apps["接入与执行进程（Composition Root）"]
        API["apps/api<br/>商家 BFF / 管理端 / 双端 OAuth 回调"]
        AW["apps/agent-worker<br/>Agent Run 执行与 Auth Resume"]
        JW["apps/job-worker<br/>24h 授权挂起超时清理"]
    end

    subgraph Runtime["@lingshu/agent-runtime（零外部协议依赖）"]
        ENG["Engine & Prepare<br/>5层装配 + 动态工具会话"]
        TP["ToolPlane（10 步统一治理）<br/>①逾额预检 → ⑤Auth → ⑥HITL → ⑧Hold → ⑨执行"]
        PORTS["Extension Ports<br/>CapabilityProviderPort / ToolAuthGatePort / ToolBillingGatePort"]
    end

    subgraph CapHub["@lingshu/capability-hub（新建横向能力中台）"]
        REG["ConnectorService<br/>三层归属 / 安装启停 / 覆写"]
        DISC["Discovery & Compiler<br/>MCP tools/list / OpenAPI & cURL 解析 / 三层读/写推断"]
        VAULT["CredentialVault & OAuth21Service<br/>AES-256-GCM 密钥环 / RFC 9728+8414+DCR / PKCE S256"]
        EXEC["ResilienceExecutor & SSRF Guard<br/>DNS+IP+重定向守卫 / 1MB流控 / JSONPath / Redis熔断"]
        ADAPT["Protocol Adapters<br/>McpClientAdapter（Streamable HTTP/SSE）/ HttpBridgeAdapter"]
    end

    subgraph SharedInfra["既有共享底座"]
        SH["@lingshu/shared（契约 SSOT）"]
        DB["@lingshu/db（PG 16 + 0019 迁移）"]
        RD["@lingshu/redis（缓存/锁/熔断/state）"]
        BL["@lingshu/core-domains（985 Metering & Pricing）"]
        MR["@lingshu/model-runtime（可选免费 AI 润色）"]
    end

    API --> REG & VAULT & EXEC
    AW --> ENG & TP
    AW -.->|装配 Port 实现| CapHub
    JW --> VAULT
    ENG --> TP --> PORTS
    PORTS -.->|依赖倒置实现| CapHub
    CapHub --> SH & DB & RD & BL & MR
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D1：独立包 `@lingshu/capability-hub` 与依赖倒置** | 新建横向包，通过 `CapabilityProviderPort` / `ToolAuthGatePort` / `ToolBillingGatePort` 注入 `agent-runtime`，严守 NFR-05 零外部协议耦合 | 备选：直接放入 `agent-runtime` 会污染内核依赖并触发多进程重复装配 | 已在 PRD 确认 | [2.3.1](#231-capability-hub-包职责与分层) |
| **D2：`PLATFORM` 连接器统一归属 `PLATFORM_TENANT_ID`** | 与 971 `agent_skills` 保持一致：`connectors.tenant_id` 非空，平台官方行填 `tn_platform`，商家读路径采用双事务（`PLATFORM_TENANT_ID` + `ctx.tenantId`）合并，100% 兼容 `tenant-guard.ts` `strictTenantTables` 强熔断 | 备选：`tenant_id` 可空（混合表）需额外处理 `IS NULL` 索引与写保护复杂度 | 推荐落地（与 971 一致） | [2.1.1](#211-数据结构设计) |
| **D3：Auth / HITL Resume 统一尾链、动态工具预加载与早退** | 挂起于步骤 ⑤（Auth Pre-Check）或 ⑨（运行期 401，已先 `releaseHold`）的 Auth Resume 重走完整 `executeTool`；HITL 批准后的 `executeApprovedTool` 与 `executeTool` 复用同一 **⑧ Hold → ⑨ Resilience/401 退费 → ⑩ Commit + Spill** 尾链（消除付费 L2 工具白嫖漏洞）；`prepareResumeTurn` 支持 `earlySuspend` 早退，且 Resume 启动前通过 `resolveSingleTool` 预加载被挂起动态工具至 `runToolSession` | 备选：沿用旧 `executeApprovedTool` 会漏扣 985 积分并丢失 401 挂起与 Spill | 已按评审 P0-3 闭合 | [CODE_DESIGN.md §4](CODE_DESIGN.md#4-auth-resume-与-10-步-toolplane-核心骨架) |
| **D4：无头任务待授权通知复用 `connector_auth_requests` + `AuthNotificationPort`** | MVP 减法：不新建独立通知表，直接在 `connector_auth_requests` 记 `is_headless`、`notification_title/body`、`notified_at`，通过 BFF 查询待授权列表，同时暴露 `AuthNotificationPort` 预留后续企微通道 | 备选：单独建 `in_app_notifications` 全局站内信表（超出 969 范围，待全局消息中心立项） | 推荐落地（MVP 最小闭环） | [2.1.1](#211-数据结构设计) |
| **D5：官方 `@modelcontextprotocol/sdk` 单文件隔离 + 零依赖 JSONPath** | 标准 MCP 客户端引入官方 `@modelcontextprotocol/sdk`（负责人已批准，唯一新增第三方依赖），严守**四条隔离防线**：① 仅限 `mcp-client.adapter.ts` 单文件导入（不泄漏任何 SDK 类型）；② 强制注入 `ssrfSafeFetch`（含 1MB 流控与 `401 WWW-Authenticate` 捕获）并禁用 SDK 内置 OAuth；③ 按次 `connect → call → finally close()` 无状态短生命周期；④ 静态门禁严禁 import `stdio`。HTTP JSONPath 与 cURL/OpenAPI 解析采用轻量纯 TS 实现 | 备选：纯自研 MCP 线协议需长期跟进 MCP 高频演进与三方 Server 怪癖；引入 `jsonpath-plus` 存在历史 RCE 风险 | 负责人已确认批准 | [2.3.2](#232-协议适配与-http-to-mcp-编译器) |
| **D6：SSRF 防 DNS Rebinding 与跨源重定向脱敏策略** | 基于 Node 24 内置 `undici` `Agent` 自定义 `connect.lookup`：连接前解析全部 A/AAAA 记录并逐一校验私网/环回/元数据 CIDR，`redirect: 'manual'` 逐跳重检（≤3 跳）；跨 origin 重定向自动剥离 `Authorization`/`Cookie`/自定义认证头，303 重定向按规范转 `GET` 并清空 body | 备选：仅在 `fetch` 前单独调 `dns.lookup` 存在第二次解析被重绑定风险；原样复用 header 存在跨源凭证泄露风险 | 已按评审 P2-1 加固 | [CODE_DESIGN.md §5](CODE_DESIGN.md#5-ssrf-防护与-resilience-执行器) |
| **D7：外部工具 `rawJsonSchema` 双模式透传（方案 A）** | 扩展 `CoreToolDefinition` / `ChatToolDefinition` 支持可选 `rawJsonSchema?: Record<string, unknown>`：内置工具继续用 Zod 不变；外部 MCP/OpenAPI 工具经 `normalizeToolJsonSchema` 补齐顶层 `type: "object"`/`properties: {}` 后，`openai-compat-driver` 直接透传、`vercel-driver` 使用 Vercel AI SDK v4 原生 `jsonSchema()`、`ToolPlane` 步骤 ③ 走轻量 JSON Schema 校验器，100% 零信息丢失 | 备选（方案 B）：手写 JSON Schema → Zod 编译器在 `$defs`/`$ref`/`anyOf` 上往返失真且持续维护债高 | 负责人已确认方案 A | [CODE_DESIGN.md §3.3](CODE_DESIGN.md#33-外部工具-json-schema-归一化与轻量校验domainjson-schema-normalizerts) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增 Drizzle Schema 文件 `packages/db/src/schema/capability.ts`（并在 `packages/db/src/schema/agent.ts` 做最小增量扩展），配套迁移脚本 `packages/db/migrations/0019_capability_hub_connectors_oauth.sql`。**所有表严禁物理外键 DDL，所有逻辑外键建索引，所有表与字段附中文 `COMMENT`**。

1. **`connectors`（连接器定义主表）**

| 字段 | 类型与约束 | 业务含义与规则 |
|---|---|---|
| `id` | `TEXT PK` | 连接器 ID（`conn_xxx`） |
| `tenant_id` | `TEXT NOT NULL` | 归属租户 ID；`PLATFORM` 官方连接器固定为 `tn_platform`（`PLATFORM_TENANT_ID`） |
| `owner_scope` | `TEXT NOT NULL` | 归属作用域：`PLATFORM` / `TENANT` / `USER`（创建后不可变更） |
| `owner_user_id` | `TEXT NULL` | 个人私有归属人 ID；仅 `owner_scope='USER'` 时非空，强制个人隔离 |
| `slug` | `TEXT NOT NULL` | 短英文标识（`^[a-z0-9_]{2,24}$`），用于生成跨连接器唯一工具命名空间 |
| `name` / `description` / `icon` / `category` | `TEXT` | 展示名称、一句话能力摘要（供目录注入）、图标、分类 |
| `transport_type` | `TEXT NOT NULL` | `NATIVE` / `MCP_STREAMABLE_HTTP` / `MCP_SSE` / `HTTP_BRIDGE` / `DESKTOP_BRIDGE`（禁 `stdio`） |
| `endpoint_config` | `JSONB NOT NULL` | 非敏感传输配置（MCP URL、自定义非密头、HTTP 端点列表、超时与 JSONPath 等） |
| `auth_scope` | `TEXT NOT NULL` | `NONE` / `PLATFORM_SHARED` / `TENANT_SHARED` / `USER_PERSONAL` |
| `auth_type` | `TEXT NOT NULL` | `NONE` / `API_KEY` / `BEARER` / `BASIC` / `OAUTH_2_1`（与 `auth_scope` 正交） |
| `auth_config` | `JSONB NOT NULL` | 非敏感认证元数据（API Key 位置/头名、OAuth 发现地址、resource、defaultScopes、pre-registered clientId 等） |
| `status` | `TEXT NOT NULL` | `ACTIVE` / `DISABLED` / `SUSPENDED_BY_PLATFORM` |
| `tools_snapshot` | `JSONB NOT NULL` | 标准化工具快照数组（含 `rawToolName`、`namespacedToolName`、`inputJsonSchema`、`isWriteExternal`、`hitlLevel`、`inferenceSource`、`meterKey`） |
| `tool_count` / `tools_synced_at` | `INT` / `TIMESTAMPTZ` | 快照工具总数与最近同步时间 |
| `created_by` / `updated_by` / `deleted_at` / `created_at` / `updated_at` | 标准审计字段 | 软删除与操作审计 |

- **索引**：`idx_connectors_tenant_scope_status (tenant_id, owner_scope, status)`、`idx_connectors_tenant_owner_user (tenant_id, owner_user_id) WHERE owner_user_id IS NOT NULL`、部分唯一索引 `uq_connectors_scope_slug (tenant_id, owner_scope, COALESCE(owner_user_id, ''), slug) WHERE deleted_at IS NULL`。

2. **`connector_installations`（租户/个人启停与工具治理覆写表）**

| 字段 | 类型与约束 | 业务含义与规则 |
|---|---|---|
| `id` | `TEXT PK` | 安装记录 ID（`cinst_xxx`） |
| `tenant_id` | `TEXT NOT NULL` | 租户 ID |
| `connector_id` | `TEXT NOT NULL` | 逻辑外键 → `connectors.id` |
| `scope_type` | `TEXT NOT NULL` | `TENANT`（影响全租户） / `USER`（仅影响 `USER` 私有连接器本人） |
| `user_id` | `TEXT NULL` | `scope_type='USER'` 时非空 |
| `enabled` | `BOOLEAN NOT NULL DEFAULT true` | 租户级或个人级开关 |
| `tool_overrides` | `JSONB NOT NULL DEFAULT '{}'` | `Record<rawToolName, { hitlLevel?: 'L1_AUTO' \| 'L2_INLINE_CONFIRM'; enabled?: boolean; updatedBy; updatedAt }>`；严禁覆写 `L3_STRONG_APPROVAL` |
| `updated_by` / `created_at` / `updated_at` | 标准审计字段 | 操作人及时间戳 |

- **索引**：唯一索引 `uq_connector_install_target (tenant_id, connector_id, scope_type, COALESCE(user_id, ''))`、`idx_connector_install_tenant (tenant_id, enabled)`。

3. **`connector_credentials`（四级加密凭证保险箱表）**

| 字段 | 类型与约束 | 业务含义与规则 |
|---|---|---|
| `id` | `TEXT PK` | 凭证 ID（`ccred_xxx`） |
| `tenant_id` | `TEXT NOT NULL` | 租户 ID（`PLATFORM_SHARED` 归属 `tn_platform`） |
| `connector_id` | `TEXT NOT NULL` | 逻辑外键 → `connectors.id` |
| `auth_scope` | `TEXT NOT NULL` | `PLATFORM_SHARED` / `TENANT_SHARED` / `USER_PERSONAL` |
| `auth_type` | `TEXT NOT NULL` | `API_KEY` / `BEARER` / `BASIC` / `OAUTH_2_1` |
| `user_id` | `TEXT NULL` | `USER_PERSONAL` 时必填，强制跨人零越权 |
| `encrypted_payload` | `TEXT NOT NULL` | AES-256-GCM 密文（格式 `v1:{keyVersion}:{iv}:{tag}:{ciphertext}`） |
| `key_version` | `TEXT NOT NULL` | 加密主密钥版本标识（如 `k1`），支持平滑密钥轮换 |
| `masked_hint` | `TEXT NOT NULL` | 脱敏展示掩码（如 `sk-****7a9f` / `OAuth 已授权`），永不含明文 |
| `granted_scopes` | `JSONB NOT NULL DEFAULT '[]'` | OAuth 2.1 已授权作用域列表（Step-Up 时做并集合并） |
| `oauth_client_id` / `oauth_token_endpoint` / `oauth_resource` | `TEXT NULL` | DCR 注册客户端 ID、Token 端点与 RFC 8707 资源标识 |
| `expires_at` | `TIMESTAMPTZ NULL` | Access Token 过期时间（提前 60s 触发静默刷新） |
| `status` | `TEXT NOT NULL DEFAULT 'ACTIVE'` | `ACTIVE` / `REVOKED` / `EXPIRED` |
| `created_by` / `updated_by` / `revoked_at` / `created_at` / `updated_at` | 标准审计字段 | 审计与吊销时间 |

- **索引**：部分唯一索引 `uq_connector_cred_active (tenant_id, connector_id, auth_scope, COALESCE(user_id, '')) WHERE status = 'ACTIVE'`、`idx_connector_cred_lookup (tenant_id, connector_id, user_id)`。

4. **`connector_auth_requests`（OAuth 2.1 / 缺凭证挂起授权请求表）**

| 字段 | 类型与约束 | 业务含义与规则 |
|---|---|---|
| `id` | `TEXT PK` | 挂起请求 ID（`cauth_xxx`） |
| `tenant_id` / `store_id` / `user_id` | `TEXT` | 租户、门店与**唯一被挂起/授权人** |
| `session_id` / `run_id` / `resume_run_id` | `TEXT` | 关联会话、原挂起 Run 与唤醒后的 Resume Run ID |
| `agent_code` / `connector_id` / `connector_name` | `TEXT NOT NULL` | 触发挂起的数字员工与连接器冗余摘要 |
| `tool_call_id` / `tool_name` / `raw_tool_name` | `TEXT NOT NULL` | 挂起工具调用定位 |
| `tool_args` / `checkpoint_ref` | `JSONB NOT NULL` | 待重放工具入参与 971 Checkpoint 引用；状态进入终态（`AUTHORIZED`/`DENIED`/`EXPIRED`）时自动将 `tool_args` 清空为 `{}` 防止业务敏感入参长期沉淀 |
| `auth_mode` | `TEXT NOT NULL` | `OAUTH_2_1` / `STEP_UP_SCOPE` / `API_KEY_REQUIRED` |
| `requested_scopes` | `JSONB NOT NULL DEFAULT '[]'` | 本次所需作用域列表 |
| `status` | `TEXT NOT NULL DEFAULT 'PENDING'` | `PENDING` → `AUTHORIZED` / `DENIED` / `EXPIRED` |
| `is_headless` | `BOOLEAN NOT NULL DEFAULT false` | 是否为无头后台任务触发 |
| `notification_title` / `notification_body` / `notified_at` | `TEXT` / `TIMESTAMPTZ` | 无头任务站内待授权通知文案（COPY-04）与触发时间 |
| `callback_idempotency_key` / `error_message` | `TEXT NULL` | 回调幂等键与拒绝/失败原因 |
| `expires_at` / `resolved_at` / `created_at` / `updated_at` | `TIMESTAMPTZ` | 默认 `created_at + 24h` 过期 |

- **索引**：`idx_cauth_tenant_user_status (tenant_id, user_id, status)`、`idx_cauth_tenant_session (tenant_id, session_id, status)`、`idx_cauth_pending_expire (status, expires_at) WHERE status = 'PENDING'`。

5. **`connector_invocation_audits`（外部工具调用审计表，含脱敏出入参）**
   - 字段：`id` (`caud_xxx`), `tenant_id`, `user_id`, `connector_id`, `session_id`, `run_id`, `tool_call_id`, `trace_id`, `raw_tool_name`, `namespaced_tool_name`, `transport_type`, `is_sandbox`, `dry_run`, `status` (`SUCCESS` / `FAILED` / `TIMEOUT` / `CIRCUIT_OPEN` / `AUTH_SUSPENDED` / `QUOTA_BLOCKED` / `SSRF_BLOCKED`), `duration_ms`, `response_bytes`, `request_payload` (`JSONB NULL`，脱敏截断后的业务入参，不含认证头/凭证), `response_preview` (`TEXT NULL`，≤16KB 脱敏截断后的响应摘要), `response_truncated` (`BOOLEAN NOT NULL DEFAULT false`), `meter_key`, `charged_points`, `error_code`, `created_at`。
   - **安全约束**：落库前统一经 `redactAuditPayload()` 递归脱敏敏感键（`password`/`secret`/`token`/`apiKey`/`authorization`/`idCard`/`phone` 等）及凭证特征，兼顾问题排查与 NFR-02 零明文凭证泄漏。
   - 索引：`idx_caud_tenant_conn_time (tenant_id, connector_id, created_at DESC)`、`idx_caud_tenant_run (tenant_id, run_id)`。

6. **既有表最小增量变更（`packages/db/src/schema/agent.ts`）**
   - `agent_skills`：新增 `required_connectors jsonb NOT NULL DEFAULT '[]'`、`required_tools jsonb NOT NULL DEFAULT '[]'`（FR-C01）；
   - `agent_runs`：新增 `resumed_from_auth_request_id text NULL`（与 `resumed_from_approval_id` 对称，便于观测与幂等溯源）；
   - `agent_preset_versions`：新增 `allow_external_connectors boolean NOT NULL DEFAULT true`（BR-11：支持 Preset 显式禁用外部连接器）。

#### 2.1.2 数据流设计

核心主链路（10 步统一治理、OAuth 2.1 挂起续跑、985 计费预检/预冻结/结算）与异常收敛路径详见 [PRD.md BF-01 ~ BF-04](../spec/PRD.md#3-总体业务流程)。本节明确**跨进程状态归属、事务边界与并发防线**：

1. **事务外 I/O 铁律**：所有外部 MCP 连接、HTTP-to-MCP 调用、OAuth Token 交换、DCR 注册、可选 AI 语义润色均在**数据库事务之外**执行；仅元数据/凭证/挂起记录读写进入短事务。
2. **OAuth 回调并发幂等防线（NFR-04）**：
   - 回调入口先以 Redis `GETDEL ls:{tenantId}:capability:oauth_state:{state}` 原子消费一次性 `state`（防重放与 CSRF）；
   - 换取 Token 后获取细粒度分布式锁 `ls:{tenantId}:capability:auth_req_lock:{authRequestId}`；
   - 事务内以 `WHERE id = $1 AND status = 'PENDING'` 条件更新 `connector_auth_requests` 为 `AUTHORIZED` 并写入 `resume_run_id`，仅状态跃迁成功的唯一调用方触发 `workerClient.dispatchRun({ authResumeContext })`。
3. **Refresh Token 并发刷新防惊群**：同一 `(tenantId, connectorId, userId)` 凭证临近过期（`expiresAt - now <= 60s`）时，经 `withLock('ls:{tenantId}:capability:cred_refresh:{credId}', 10_000)` 串行刷新，等待方获锁后二次读取最新密文，避免并发刷新导致 Refresh Token 轮换失效。
4. **连接器停用/删除级联收敛与 `connector_auth` 终态双通道同步（BR-08）**：
   - 停用或删除连接器时，立即失效 Redis 快照缓存，并将关联的 `PENDING` `connector_auth_requests` 批量收敛为 `EXPIRED`（`error_message = '连接器已停用或删除'`，并清空 `tool_args`）；
   - **`connector_auth` 终态双通道同步（P1-4）**：① **实时态**：OAuth 回调（`AUTHORIZED`/`DENIED`）与 `job-worker` 24h 超时清理（`EXPIRED`）经既有 Redis PubSub / `agent-sse-hub` 向在线会话推送 `connector_auth` 卡片状态更新帧；② **回放态**：`apps/api` 会话回放/历史详情查询按 `connector_auth_requests` 最新 `status` 合并覆写历史 `plugin:lingshu/auth-suspended` 中的 `a2uiCard.status`，不反向篡改 COS 归档（零会话写锁冲突）。

#### 2.1.3 接口设计

遵循 `01-architecture.md` 三域入口物理隔离规范，在 `apps/api/src/modules/capability/` 注册独立路由插件（共享底层 `@lingshu/capability-hub` Service）：

1. **共享契约增量（`packages/shared`）**
   - `ids.ts`：新增 Branded ID `ConnectorId` (`conn_`), `ConnectorInstallId` (`cinst_`), `ConnectorCredentialId` (`ccred_`), `ConnectorAuthRequestId` (`cauth_`), `ConnectorAuditId` (`caud_`) 及 `IdFactory` 构造器；
   - `permissions.ts`：新增 `'connector.manage'`，授予 `tenant_owner`、`store_manager`；
   - `agent.ts`：`AGENT_TURN_END_REASONS` 新增 `'AUTH_SUSPENDED'`；
   - `a2ui-catalog.ts`：`A2UI_BUSINESS_COMPONENTS` 新增 `'connector_auth'`（含 `authRequestId`, `connectorId`, `connectorName`, `connectorIcon?`, `authMode`, `canConfigureInPlace`, `requestedScopes`, `status`, `expiresAt`, `summary`）；`hitl_approval` 增量可选字段 `allowAutoApproveOverride?: boolean`；
   - `capability.ts`（新建）：导出 `ConnectorOwnerScope`、`ConnectorTransportType`、`ConnectorAuthScope`、`ConnectorAuthType`、`ToolInferenceSource`、`AuthSuspendStatus` 等枚举、Zod Schema 与 DTO；
   - `RedisKeys`（扩展）：`capabilityConnectorCache(tenantId)`、`capabilityCircuitBreaker(tenantId, connectorId)`、`capabilityOAuthState(tenantId, state)`、`capabilityAuthReqLock(tenantId, authRequestId)`、`capabilityCredRefreshLock(tenantId, credId)`。

2. **商家端 BFF 路由（`/api/v1/merchant/connectors/*`，需商家登录态 `ls_sid`）**

| 方法与路径 | 权限要求 | 核心职责与约束 |
|---|---|---|
| `GET /api/v1/merchant/connectors` | `workspace.chat` | 返回当前用户可见连接器（`PLATFORM` 已启用 + 本租户 `TENANT` + 本人 `USER`），附凭证脱敏状态与安装开关 |
| `POST /api/v1/merchant/connectors` | `TENANT` 需 `connector.manage`；`USER` 需 `workspace.chat` | 创建自定义连接器（MCP / HTTP-to-MCP），校验禁 `stdio`、SSRF、软上限（100/30）、执行工具发现与三层推断 |
| `POST /api/v1/merchant/connectors/parse-http` | `workspace.chat` | 辅助解析 OpenAPI 3.x / cURL 为结构化 HTTP 工具草案（纯解析不落库） |
| `GET /PATCH /DELETE /api/v1/merchant/connectors/:id` | 按 `ownerScope` 严格校验归属与权限 | 详情、更新、软删除（`USER` 仅本人可操作，老板亦不可查看他人 `USER` 连接器） |
| `POST /api/v1/merchant/connectors/:id/sync` | 归属校验 + 对应管理权限 | 重新拉取 MCP `tools/list` + 可选 AI 润色（`polishWithAi: boolean`），保留既有 `toolOverrides` |
| `PATCH /api/v1/merchant/connectors/:id/installation` | `PLATFORM`/`TENANT` 需 `connector.manage`；`USER` 需本人 | 启停连接器与写入 `toolOverrides`（严禁降级 `L3_STRONG_APPROVAL`） |
| `PUT /DELETE /api/v1/merchant/connectors/:id/credentials` | `TENANT_SHARED` 需 `connector.manage`；`USER_PERSONAL` 仅本人 | 绑定/轮换/吊销 API Key / Bearer / Basic 凭证，AES-256-GCM 加密入库 |
| `POST /api/v1/merchant/connectors/:id/oauth/authorize` | `workspace.chat`（或 `TENANT_SHARED` 需 `connector.manage`） | 按 `authRequestId`（对话流卡片）或连接器中心主动绑定，执行 RFC 9728/8414/DCR + PKCE S256，返回一次性 `authorizeUrl` |
| `GET /api/v1/merchant/connectors/oauth/callback` | **商家域 `ls_sid` 登录态**（防 Login CSRF） | 校验 `state` 与当前登录用户一致，换 Token 加密落库，若关联 `authRequestId` 则幂等唤醒 Resume Run |
| `GET /api/v1/merchant/connectors/auth-requests` | `workspace.chat` | 查询本人待授权挂起列表（含无头任务站内待授权通知） |
| `POST /api/v1/merchant/connectors/auth-requests/:authRequestId/complete-key` | 仅本人 + 对应凭证权限 | 对话流原位配置完 API Key 后触发幂等 Resume Run |
| `POST /api/v1/merchant/connectors/:id/sandbox-run` | 可见连接器权限 | 沙箱试跑（FR-13）：复用 10 步治理、`dryRun` 支持、`dryRun=false` 付费工具前置返估算积分并正常计费，零会话脏数据 |
| `GET /api/v1/merchant/connectors/:id/audits` | `connector.manage` 或 `USER` 本人 | 分页查询连接器调用审计日志 |

3. **管理端 Control Plane 路由（`/api/v1/admin/connectors/*`，需管理端登录态 + `admin.agent.read` / `admin.agent.manage`）**
   - `GET /POST /PATCH /DELETE /api/v1/admin/connectors`：官方 `PLATFORM` 连接器 CRUD、紧急下线（`SUSPENDED_BY_PLATFORM` 全租户即刻熔断）与 `meterKey` 绑定（强校验 985 `pricing_meters` 为 `FLAT_UNIT`、已启用且 `freeOnFailure === true`，确保失败/401 退费不被 985 409 拦截）；
   - `POST /api/v1/admin/connectors/:id/sync`：官方工具发现与 AI 语义润色；
   - `PUT /DELETE /api/v1/admin/connectors/:id/credentials`：配置平台托管共享凭证（`PLATFORM_SHARED`）；
   - `POST /api/v1/admin/connectors/:id/oauth/authorize` & `GET /api/v1/admin/connectors/oauth/callback`：管理端同域回调（校验管理端 `ls_sid`）；
   - `POST /api/v1/admin/connectors/:id/sandbox-run`：以 `PLATFORM_TENANT_ID` 试跑（0 商家积分扣减）。

4. **既有对话接口微调（`POST /api/v1/merchant/agent/sessions/:sessionId/messages`）**
   - 请求体新增可选字段 `selectedConnectorIds?: ConnectorId[]`（对话输入框显式勾选的连接器，首轮直接挂载其工具 Schema）；
   - `POST /api/v1/merchant/agent/hitl/:approvalId/decide` 增量升级：
     - **禁个人态代批（BR-03 / P1-3）**：读取 `hitl_approvals.checkpointRef.authScope`，若为 `USER_PERSONAL` 且 `approval.requestedBy !== ctx.userId`，直接返回 `403 FORBIDDEN`（提示「个人授权工具仅限发起人本人确认」），防止老板/店长误代批并错取他人个人 Token；
     - **动态连接器改稿与一键覆写（P0-1）**：当 `checkpointRef.connectorId` 存在时，`APPROVED_WITH_EDITS` 直接使用 `checkpointRef.rawJsonSchema` 走轻量 JSON Schema 校验（免查静态 `toolGovernanceRegistry.requireSpec`）；请求体新增可选字段 `autoApproveFuture?: boolean`，当审批为 `APPROVED` 且工具为 `L2_INLINE_CONFIRM` 且审批人具覆写权限（`USER` 仅本人、`PLATFORM`/`TENANT` 需 `connector.manage`）时同步写入 `connector_installations.tool_overrides`（`L3_STRONG_APPROVAL` 恒拒绝）。

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `CAPABILITY_CREDENTIAL_KEY_RING` | 凭证保险箱 AES-256-GCM 主密钥环（JSON：`{"k1":"<32+char>"}`） | `prod` 缺失启动期 **Fail-Fast**；`dev/test` 回退 `MODEL_CREDENTIAL_SECRET` | 服务启动期 |
| `CAPABILITY_CREDENTIAL_ACTIVE_KEY_VERSION` | 当前新建/轮换密文使用的密钥版本 ID | 默认取 Key Ring 首个 key（如 `k1`） | 服务启动期 |
| `CAPABILITY_OAUTH_MERCHANT_CALLBACK_URL` | 商家端 OAuth 2.1 回调完整 HTTPS URL（同域） | `prod` 必填；`dev` 默认 `http://localhost:3000/api/v1/merchant/connectors/oauth/callback` | OAuth 发起/回调 |
| `CAPABILITY_OAUTH_ADMIN_CALLBACK_URL` | 管理端 OAuth 2.1 回调完整 HTTPS URL（同域） | `prod` 必填；`dev` 默认 `http://localhost:3001/api/v1/admin/connectors/oauth/callback` | OAuth 发起/回调 |
| `CAPABILITY_ALLOW_LOCALHOST_DEV` | 仅本地开发/集成测试放行 `localhost`/`127.0.0.1` HTTP 联调 | 默认 `false`；`NODE_ENV === 'production'` 强制忽略为 `false` | SSRF 守卫 |
| `CAPABILITY_LIMIT_TENANT_CONNECTORS` / `USER` / `TOOLS` | 防刷技术软上限（BR-02） | 默认 `100` / `30` / `100` | 创建/同步校验 |

### 2.3 分模块详细设计

#### 2.3.1 `@lingshu/capability-hub` 包职责与分层

```text
packages/capability-hub/src/
  domain/
    namespace.ts          # BR-13 跨连接器工具唯一命名空间生成与反解析（纯函数）
    inference.ts          # BR-06 三层读/写与 HITL 推断 + 覆写合并与 L3 禁降级校验（纯函数）
    http-compiler.ts      # FR-04 OpenAPI 3.x / cURL / 表单解析与模板变量编译（纯函数）
    json-schema-normalizer.ts # D7 外部工具 JSON Schema 顶层归一化 + 轻量入参校验器（纯函数）
    jsonpath-lite.ts      # BR-10 零 eval 轻量 JSONPath 白名单响应提取器（纯函数）
    audit-redactor.ts     # NFR-02 审计出入参递归脱敏与 16KB 截断（纯函数）
    ssrf-policy.ts        # BR-05 IPv4/IPv6 CIDR 私网与元数据段判定（纯函数）
  security/
    credential-cipher.ts  # BR-04 AES-256-GCM 密钥环信封加密/解密/脱敏
    ssrf-fetch.ts         # BR-05 基于 undici 自定义 lookup + manual redirect 的安全 HTTP Client
  adapters/
    mcp-client.adapter.ts # FR-03 基于 @modelcontextprotocol/sdk（Streamable HTTP / SSE，禁 stdio）
    http-bridge.adapter.ts# FR-04 声明式 HTTP 桥接执行器（模板注入 + 1MB 流控 + JSONPath）
    native-connector.ts   # FR-01 纳管现有内置工具的 NATIVE 连接器包装
    resilience-executor.ts# BR-10 Redis 滑窗熔断器（60s/5次/30s开）+ 超时收敛
  services/
    connector.service.ts  # FR-01/02/05/13 连接器 CRUD、工具发现、AI 润色、启停与沙箱试跑
    credential-vault.service.ts # FR-06 凭证加密存取、静默刷新（分布锁防惊群）、吊销
    oauth21.service.ts    # FR-07/08 RFC 9728/8414/DCR、PKCE S256、Step-Up、幂等回调与 Resume 派发
    runtime-bridge.service.ts # FR-08/09/11/12 实现 agent-runtime 的 3 个窄 Port（Provider / AuthGate / BillingGate）
  index.ts
```

#### 2.3.2 协议适配与 HTTP-to-MCP 编译器

- **标准 MCP 适配器（`mcp-client.adapter.ts`）**：
  - **单文件隔离与无状态短生命周期（D5）**：`@modelcontextprotocol/sdk` 仅允许在本文件内导入（`check:constraints` 静态禁止全仓 import `@modelcontextprotocol/sdk/client/stdio*`）；每次 `listTools` 或 `callTool` 现场 `new Client` → `connect` → 执行 → `finally { await client.close() }` 立即释放连接与会话，严禁在 Worker 内存中缓存长连接实例；
  - 仅允许 `MCP_STREAMABLE_HTTP` 与 `MCP_SSE`，禁用 SDK 内置 OAuth 流程；底层网络层强制注入 `createSsrfSafeFetch()`（内含 DNS Rebinding 防护、1MB 响应流式硬截断以及 `401` 响应拦截），在 `fetch` 包装层直接捕获 `401` 与 `WWW-Authenticate: Bearer error="insufficient_scope", scope="..."` 原始头并抛出 `ConnectorAuthRequiredError`（含 `authMode: 'STEP_UP_SCOPE'` 与所需 scopes），防止被 SDK 错误包装吞掉细节；
  - `listTools` 将远端 JSON Schema 经 `normalizeToolJsonSchema` 归一化后映射为 `ConnectorToolSnapshot`，保留 `annotations`（`readOnlyHint`、`destructiveHint`、`idempotentHint`、`openWorldHint`）供三层读/写推断。
- **HTTP-to-MCP 编译器（`http-compiler.ts` + `http-bridge.adapter.ts`）**：
  - 支持三种导入源：OpenAPI 3.x（JSON/YAML 提取 `paths`/`operations`/`parameters`/`requestBody`）、cURL 命令（解析 `-X`、`-H`、`-d/--data`、URL Query 占位符）、表单直填；
  - 执行期按声明映射替换 URL Path/Query/Header/JSON Body 占位符（严禁拼接未转义路径穿越），通过 `ssrf-fetch` 流式读取响应体，字节计数超过 `1_048_576`（1MB）立即 `reader.cancel()` 并返回 `TOOL_RESPONSE_TOO_LARGE`；
  - 若配置了 `jsonPathFilter`，经 `jsonpath-lite.ts` 裁剪后再交给 `ToolPlane` `SpillStoragePort`。

#### 2.3.3 `@lingshu/agent-runtime` & `@lingshu/model-runtime` 10 步治理、动态挂载与 Schema 透传升级

- **双模式 `rawJsonSchema` 透传（D7 / P0-2）**：
  - `packages/agent-runtime/src/core/types.ts`（`CoreToolDefinition` / `ToolSpec`）与 `packages/model-runtime/src/types.ts`（`ChatToolDefinition`）增量支持可选 `rawJsonSchema?: Record<string, unknown>`；
  - `packages/model-runtime/src/protocols/openai-compat-driver.ts` 改为 `parameters: t.rawJsonSchema ?? zodSchema(t.parameters).jsonSchema`；`vercel-driver.ts` 改为 `parameters: t.rawJsonSchema ? jsonSchema(t.rawJsonSchema) : t.parameters`（Vercel AI SDK v4 原生 `jsonSchema()`），并兼容 `normalizeToolArguments`；内置工具保持 Zod 零改动。
- **端口扩展（`packages/agent-runtime/src/ports/extension-ports.ts`）**：
  - 替换未使用的 `McpToolProvider` 为 `CapabilityProviderPort`（`buildCatalogSummary`、`resolveConnectorTools`、`resolveToolsForSkill`、`resolveSingleTool`）；
  - 新增 `ToolBillingGatePort`（`preCheckQuota`、`holdCredits`、`commitHold`、`releaseHold`，其中 `RUNTIME_AUTH_REQUIRED` 退费透传 `forceCancel: true`）与 `ToolAuthGatePort`（`ensureCredentialReady`、`handleRuntimeAuthError`）；
  - 扩展 `HitlEvaluateInput` 增加可选 `toolGovernance`（透传动态连接器工具的 `hitlLevel`、`isWriteExternal`、`requiredPermission`、`meterKey`、`connectorId`、`rawToolName`、`ownerScope`、`authScope`、`rawJsonSchema`、`allowAutoApproveOverride`），`db-hitl-gate.ts` 优先读取该透传契约，缺失再回退静态 `toolGovernanceRegistry`（彻底封堵动态 L2/L3 写工具绕过审批的 P0-1 缺口）；
  - 全部端口提供默认 `Noop` 实现，确保既有 972/971 单元测试零破坏。
- **无状态 10 步 `ToolPlane` 与统一尾链（`packages/agent-runtime/src/core/tool-plane.ts`）**：
  - `ToolPlane` 单例的静态 `toolMap` 只读不变（杜绝跨租户内存污染）；`executeTool`、`isPotentialHitlTool`、`executeApprovedTool` 统一接收可选 `dynamicTools?: ReadonlyMap<string, ToolSpec>`（按 `dynamicTools?.get(name) ?? toolMap.get(name)` 解析）；
  - 严格落实 ① 最前置只读逾额预检 → ② Dry-Run → ③ 入参校验（有 `rawJsonSchema` 走轻量 JSON Schema 校验，否则走 `Zod.safeParse`） → ④ 非可代批 RBAC & 合规 → ⑤ Auth Pre-Check → ⑥ HITL（透传 `toolGovernance`） → ⑦ 可代批 RBAC → ⑧ 985 Billing Hold → ⑨ Resilience 执行（401 自动 `releaseHold(forceCancel: true)` 转挂起 / 失败退费） → ⑩ 结算实扣 + Spill + 审计；
  - **抽离公共执行尾链（P0-3）**：`executeApprovedTool` 与 `executeTool` 共用步骤 ①（付费工具余额复核）、⑤（Auth Pre-Check）、⑧（985 Hold）、⑨（Resilience + 401 退费转 `SUSPEND_AUTH`）与 ⑩（`commitHold` + Spill），彻底消除官方付费 L2 工具经 HITL 批准后 0 扣费漏洞；
  - `ToolExecutionOutcome` 增量字段：`suspendedAuth?: { authRequestId, a2uiCard, summary }`、`quotaBlocked?: { requiredPoints, availablePoints, a2uiCard, message }`、`chargedPoints?: number`。
- **动态挂载、积分归因与 `connector_load` / Skill 2.0 联动（`engine-prepare.ts`、`step-loop-tools.ts`、`engine.ts`）**：
  - `RunPluginContext` 新增 `runToolSession: Map<string, ToolSpec>`（本轮租户/用户隔离的动态工具表）；
  - 首轮启动：加载 Preset 静态工具 + 内置 `connector_load`（当 `preset.allowExternalConnectors !== false`）+ `selectedConnectorIds` 工具；将其余可见自定义连接器的精简一行目录摘要注入层 3（按 `connectorId` ASCII 排序，稳固 Prompt Cache）；
  - 当模型调用 `connector_load` 或 `skill_load`（读取到 `requiredConnectors`/`requiredTools`）时，将解析出的 `ToolSpec` 写入 `runToolSession` 并合并进 `pluginCtx.availableTools`，同轮下一步推理即可直接调用（走独立放行通道，不受 Preset `allowedTools` 误杀）；若关联连接器已停用或未安装，返回友好结构化降级提示（BR-08）；
  - **`step-loop-tools.ts` 积分闭环（P1-2）**：调用 `toolPlane.executeTool` 时传入 `dynamicTools: pluginCtx.runToolSession` 及 `remainingRunCredits = Math.max(0, scope.policy.maxRunCredits - guard.summary().consumedCredits)`；工具成功后将 `outcome.chargedPoints` 调用 `guard.recordStepCredits(outcome.chargedPoints, false)` 记入 `agent_runs.consumedCredits`。
- **挂起与恢复闭环（`step-loop-tools.ts`、`resume-handler.ts`、`engine.ts`）**：
  - `types.ts`：`LingshuSessionEvent['type']` 新增 `'plugin:lingshu/auth-suspended'` 与 `'plugin:lingshu/auth-resumed'`；`ExecuteAgentRunResult` 新增 `authRequestId?: string`；
  - `engine.ts`：`finalStatus` 判定将 `'AUTH_SUSPENDED'` 与 `'HITL_SUSPENDED'` 并列纳入 `'COMPLETED'` 终态（避免正常挂起误记 `FAILED`）；
  - `executeToolCallsBatch` 捕获 `outcome.quotaBlocked` 时：下发 `credit_insufficient` A2UI 卡，回传模型明确错误结果并终止当前工具；捕获 `outcome.suspendedAuth` 时：与 `HITL_SUSPENDED` 对称处理——推送 `connector_auth` A2UI 卡、闭合当前 `tool/result`（`PENDING_CONNECTOR_AUTH`）与剩余工具（`DEFERRED_BY_AUTH`）、写 `plugin:lingshu/auth-suspended`、收敛 Run 为 `turnEndReason = 'AUTH_SUSPENDED'`（无头任务同步触发 `AuthNotificationPort` 站内通知）；
  - **Resume 预加载与早退（P0-3）**：`prepareResumeTurn` 同时支持 `resumeContext`（HITL）与 `authResumeContext`（OAuth/Key）；进入重放前，若挂起上下文含 `connectorId`，先调用 `capabilityProvider.resolveSingleTool` 将目标工具预装入 `runToolSession`；Auth Resume 走 `toolPlane.executeTool`、HITL 批准走升级后的 `toolPlane.executeApprovedTool`；若重放期间触发二次 `HITL_SUSPENDED` / `AUTH_SUSPENDED` / `CREDIT_INSUFFICIENT`，`prepareResumeTurn` 返回 `earlySuspend` 信号，由 `engine.ts` 参照 `evaluateTempHireEntryGate` 路径直接下发卡片、落 Checkpoint、`turn/end` 并 `persistRunMetrics` 收敛，不进入无效 LLM 推理。

#### 2.3.4 `apps/job-worker` 授权挂起超时守护

- 新增定时任务处理器 `apps/job-worker/src/handlers/capability-auth-expire.handler.ts`（每 5 分钟执行一次）：
  - 扫描 `connector_auth_requests WHERE status = 'PENDING' AND expires_at <= NOW()`（分批每次 ≤ 100 条）；
  - 逐批更新为 `EXPIRED`，写入审计日志，并向对应会话发布 SSE 卡片状态更新（若客户端在线），彻底清除僵尸挂起态（BR-08, AC-07）。

### 2.4 供评审的代码设计（for review check）

由于本次涉及新建核心包、5 张表 Schema、10 步 `ToolPlane` 治理管线、Auth Resume 协议、OAuth 2.1 幂等回调及 SSRF 防护，完整代码骨架、关键类型、状态机与审查清单已拆至同目录附录：

- **[CODE_DESIGN.md](CODE_DESIGN.md)**
  - §1 `packages/shared` 新增契约（枚举、Branded ID、`connector_auth` A2UI Schema、`hitl_approval` 增量）
  - §2 `packages/db/src/schema/capability.ts` 5 张新表与 `agent.ts` 增量 Schema（零物理外键 + 索引设计）
  - §3 `@lingshu/capability-hub` 核心纯函数（命名空间生成、三层读/写推断与 L3 禁降级校验、JSON Schema 归一化与轻量校验、审计出入参脱敏）
  - §4 `@lingshu/agent-runtime` & `@lingshu/model-runtime` 10 步 `ToolPlane` 统一尾链、动态 HITL 透传、`rawJsonSchema` 透传与 `prepareResumeTurn` 早退骨架
  - §5 SSRF 防 DNS Rebinding 与跨源重定向脱敏守卫 + OAuth 2.1 回调并发幂等与终态清理骨架

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R1：DNS Rebinding / 302 跳转内网 SSRF 绕过** | 攻击者利用自定义 MCP/HTTP 探测云元数据 `169.254.169.254` 或内网服务 | `undici` 自定义 `connect.lookup` 在建连瞬间校验所有解析 IP；`redirect: 'manual'` 逐跳复检（≤3 跳）；禁止 `stdio` | 单元测试 + 本地 Mock 302 跳转内网集成测试（AC-02） |
| **R2：OAuth 回调并发重放或 Login CSRF** | 重复唤醒多个 Resume Run 导致重复扣费/消息错乱，或跨账号绑定凭证 | Redis `GETDEL state` 一次性消费 + 双端同域 `ls_sid` 校验 `session.userId === state.userId` + 分布锁 + DB `WHERE status='PENDING'` 原子更新 | 并发双发回调集成测试，断言仅产生 1 条 Resume Run（AC-06, NFR-04） |
| **R3：付费工具遇 401 挂起或超时漏退费** | 租户被误扣积分或长期锁占 Hold 额度 | 逾额只读预检置步骤 ①（不锁钱）；Hold 置步骤 ⑧；步骤 ⑨ `catch` 与运行期 401 分支均强制 `releaseHold`（带幂等键）；叠加 995 既有的 Hold 超时回收兜底 | 真机 PG + Redis 集成测试覆盖成功/500/超时/401/余额不足 5 场景（AC-08） |
| **R4：动态挂载工具破坏层 2/3 Prompt Cache** | 缓存命中率下降、Token 成本上升 | 未展开自定义连接器以 ASCII 排序的极简目录注入层 3；仅显式勾选或 `connector_load`/`skill_load` 后才追加对应 Tool Schema | 集成测试断言首轮 `availableTools` 数量与 `stablePrefixHash` 稳定性（AC-09） |
| **R5：第三方 MCP Server 慢响应或超大响应拖垮 Worker** | Agent Worker OOM 或线程池耗尽 | 单次默认 15s（上限 30s）超时、响应体流式硬截断 1MB、Redis 滑窗熔断（60s/5次/30s 开） | Mock 慢接口/大包/连续 5xx 集成测试（AC-03） |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| **既有纯文本 `agent_skills`（971）** | 100% 向后兼容：`required_connectors` / `required_tools` 默认 `'[]'` | 无破坏性变更，`skill_load` 对旧 Skill 原样返回正文 | 先执行 DB 迁移 `0019`，再发布 `agent-worker` / `api` |
| **既有 972/971 Agent Runtime 调用方** | 100% 兼容：新增 3 个 Port 均可选且带 `Noop` 默认实现 | 无破坏性变更；`McpToolProvider` 仓内无外部引用，按首期零过渡债原则直接替换为 `CapabilityProviderPort` | 同仓同步构建发布 |
| **968 前端（尚未上线前）** | `connector_auth` 遵循既有 A2UI v1.0 协议；未升级前端按既有未知卡片降级为摘要文本 | 无崩溃；完整交互待 968 上线解锁 | 969 后端可独立先于 968 上线 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约与权限扩展** | `packages/shared` (FR-C02, FR-C03) | 新增 `packages/shared/src/capability.ts`；修改 `ids.ts`, `permissions.ts`, `agent.ts`, `a2ui-catalog.ts`, `index.ts` | 无 | 枚举/ID/`connector_auth` A2UI/`hitl_approval` 增量/`connector.manage`/`AUTH_SUSPENDED` 单测全绿 |
| **T2：数据库 Schema、迁移与仓储** | `packages/db` (D2, BR-12) | 新增 `schema/capability.ts`, `repositories/capability-*.repo.ts`, `migrations/0019_capability_hub_connectors_oauth.sql`；修改 `schema/agent.ts`, `repositories/agent-skill.repo.ts`, `index.ts` | T1 | 5 张新表 + 3 张表增量，零物理外键、全中文 COMMENT，`pnpm check:constraints` T1/T2 全绿，真机迁移可重复执行 |
| **T3：`@lingshu/capability-hub` 纯领域与安全层** | `packages/capability-hub` (D5, D6, D7, BR-04~06, BR-13) | 新增 `packages/capability-hub/package.json` 及 `domain/{namespace,inference,http-compiler,json-schema-normalizer,jsonpath-lite,audit-redactor,ssrf-policy}.ts`, `security/{credential-cipher,ssrf-fetch}.ts` | T1 | 命名空间、三层推断、OpenAPI/cURL 编译、JSON Schema 归一化与校验、JSONPath、审计出入参脱敏、SSRF 守卫（含跨源重定向脱敏）、AES-256-GCM 密钥环单测覆盖 100%（AC-02/03/04/05） |
| **T4：`@lingshu/capability-hub` 协议适配器与服务层** | `packages/capability-hub` (FR-01~13, D5) | 新增 `adapters/*`, `services/*`（引入 `@modelcontextprotocol/sdk`，单文件隔离 + 禁 `stdio` + 注入 `ssrfSafeFetch`） | T2, T3 | MCP Streamable HTTP/SSE（无状态短连接）、HTTP 桥接、Redis 滑窗熔断、凭证保险箱、OAuth 2.1（9728/8414/DCR/PKCE/Step-Up）、985 计费桥接（`freeOnFailure` 校验 + 401 `forceCancel`）真机 PG+Redis 集成测试通过（AC-01~08） |
| **T5：`@lingshu/agent-runtime` & `@lingshu/model-runtime` 10 步管线与动态挂载** | `packages/agent-runtime`, `packages/model-runtime` (D1, D3, D7, P0-1~3, P1-2) | 修改 `model-runtime/src/{types.ts,protocols/openai-compat-driver.ts,protocols/vercel-driver.ts}`；修改 `agent-runtime/src/{ports/extension-ports.ts,core/types.ts,core/tool-plane.ts,core/step-loop-tools.ts,core/engine.ts,core/engine-prepare.ts,core/context.ts,core/resume-handler.ts,adapters/db-hitl-gate.ts,adapters/db-skill-catalog.ts,adapters/builtin-tools.ts}` | T1, T4 | `rawJsonSchema` 双驱动透传、10 步治理、无状态 `dynamicTools` 与动态 HITL 透传、`executeApprovedTool` 计费/401 统一尾链、`prepareResumeTurn` 预加载与早退、`AUTH_SUSPENDED` 终态与 `consumedCredits` 归因通过，NFR-05 零外部协议依赖（AC-06/07/08/09/10/12） |
| **T6：`apps/api`、`apps/agent-worker`、`apps/job-worker` 装配与接口** | 接入与执行进程 (FR-13, FR-14, BR-07/08, P1-3/4/5) | 新增 `apps/api/src/modules/capability/*`, `apps/job-worker/src/handlers/capability-auth-expire.handler.ts`；修改 `apps/api/src/modules/agent/{agent-hitl.service.ts,agent-session.service.ts,merchant-agent.routes.ts}`, `apps/agent-worker/src/{worker-app.ts,internal-server.ts}` | T4, T5 | 双端 REST API、双端同域 OAuth 回调、`USER_PERSONAL` 禁他人代批（403）、动态连接器 L2 改稿与一键覆写、`connector_auth` 实时 SSE + 回放态状态合并、审计表脱敏出入参、沙箱试跑、24h 超时清理真机全链路集成测试通过（AC-01~12），测试数据零残留 |
