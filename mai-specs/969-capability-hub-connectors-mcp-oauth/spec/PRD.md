# PRD：能力层底座（连接器范式、MCP/HTTP-to-MCP 桥接、OAuth 2.1 挂起授权与 Skill-Tool 动态联动）

> 状态：待评审 | 负责人：wangxing | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：[BRIEF.md](../BRIEF.md)、[context/_INDEX.md](../context/_INDEX.md) 及 2026-12-10 需求讨论确认

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  - 972 与 971 已沉淀纯多租户 Agent Runtime 内核、`ToolPlane` 7 步治理管线、`AgentToolGovernanceRegistry`、三层文本 `agent_skills` 与 HITL 挂起恢复引擎，但当前工具仍为硬编码静态数组，存在四大缺口：
    1. **外部能力无法低门槛接入**：缺少标准 MCP 接入与面向中小商家的 HTTP-to-MCP 零代码桥接，无法连接企业自有 ERP/CRM/外部 SaaS；
    2. **缺少个人态动态授权闭环**：现有运行时无 OAuth 2.1 授权与挂起续跑机制，涉及个人账号权限的外部系统无法在对话流原位安全授权；
    3. **工具与技能割裂且易触发 Tool Bloat**：Skill 2.0 尚未与连接器/工具联动；同时非平台用户不懂 `Skill + MCP` 概念，若强绑定 Skill 将导致自定义连接器不可用；
    4. **缺少跨协议统一治理与商业化计费闭环**：动态发现的外部工具缺乏读/写自动识别、SSRF 防护、熔断与 985 积分预冻结扣减闭环。
- **目标**：
  - 新建独立横向能力中台 `@lingshu/capability-hub`（与 `@lingshu/model-runtime`、`@lingshu/kb` 平级），保持 `@lingshu/agent-runtime` 零外部协议耦合；
  - 以“连接器（Connector）”统一纳管原生工具、标准 MCP（Streamable HTTP / SSE）、HTTP-to-MCP 桥接与预留桌面桥接，支持平台官方、租户共享、个人私有三层归属；
  - 打通 MCP OAuth 2.1 授权与 971 Checkpoint 挂起续跑闭环（`SUSPEND_AUTH`），实现对话流原位授权与自动重放；
  - 打通 985 `pricing_meters` 官方付费工具积分预冻结/实扣/失败退还闭环，以及“平台 Skill 2.0 联动 + 自定义连接器零 Skill 按需装配”双轨机制。
- **成功指标**：
  - 外部 MCP / HTTP-to-MCP 工具经 `@lingshu/capability-hub` 归一为 `ToolSpec + AgentToolGovernanceSpec`，100% 经过统一 10 步治理管线；
  - 缺凭证 / 401 / `insufficient_scope` 场景 100% 触发 `SUSPEND_AUTH` 挂起并在 OAuth 回调完成后自动续跑重放，凭证零泄漏进 LLM Context 或日志；
  - 官方付费工具调用 100% 通过 985 `meterKey` 预冻结与幂等结算，外部失败调用 100% 全额解冻退还；
  - 租户共享与个人私有连接器/凭证 100% 满足多租户与跨用户严格隔离。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 平台运营管理员（`platform_admin`） | 在管理端上架官方连接器（如联网搜索、企微、飞书、工商查询） | 作为平台运营，我希望统一配置官方 MCP 或 HTTP-to-MCP 连接器、绑定 985 `meterKey` 并进行沙箱试跑，以便所有商家开箱即用且高成本能力可按商业模式精准计费 | FR-01, FR-03, FR-04, FR-09 |
| US-02 | 租户老板 / 店长（`tenant_owner` / `store_manager`） | 在商家端接入企业自有 ERP/CRM 接口或自建 MCP | 作为商家管理员，我希望无需套餐限制即可直接粘贴 cURL/OpenAPI 或填 MCP URL 创建租户共享连接器，且不必手写 Skill，以便全店员工在对话中直接查订单和库存 | FR-01, FR-02, FR-04, FR-05, FR-11 |
| US-03 | 门店员工（`store_operator` 等具 `workspace.chat` 成员） | 添加仅自己使用的个人 MCP / HTTP 工具（如个人日程、个人表格） | 作为一线员工，我希望添加仅本人可见可用的个人私有连接器，以便在不惊动老板、不泄露个人接口与凭证的前提下提升工作效率 | FR-01, FR-02, FR-06, FR-11 |
| US-04 | 商家端任意对话用户 | 对话中 AI 需调用需要个人 OAuth 授权的外部工具（或权限不足需 Step-Up） | 作为对话用户，我希望 AI 自动暂停并在对话流原位弹出授权卡，我一键完成 OAuth 授权后 AI 自动继续执行原任务，而无需手动重发消息 | FR-07, FR-08, FR-C02 |
| US-05 | 商家端对话用户 | AI 调用外部 MCP 或 HTTP `POST` 查询接口 | 作为对话用户，我希望系统自动识别只读查询免打扰；对拿不准的接口首轮确认时，我可以一键选择“以后自动执行”，避免重复弹窗 | FR-05, FR-10 |
| US-06 | 平台 Skill 作者 / 数字员工编排者 | 编写行业标准 SOP 技能（如“每周经营复盘”） | 作为技能作者，我希望在 Skill 2.0 中声明 `requiredConnectors` 与 `requiredTools`，使数字员工加载技能时自动按需挂载对应工具 | FR-12, FR-C01 |

## 3. 总体业务流程

### BF-01：连接器注册、工具发现与读/写治理自动推断

**参与者与起止**：平台管理员 / 租户管理员 / 个人员工发起创建或同步连接器 → 连接器落库并产出标准化 `ToolSpec + AgentToolGovernanceSpec` 结束。

```mermaid
flowchart LR
    A["提交连接器配置（MCP URL 或 HTTP/OpenAPI/cURL）"] --> B["协议与 SSRF 校验（禁 stdio / 禁内网与元数据段）"]
    B --> C{"连接器类型"}
    C -->|MCP_STREAMABLE_HTTP / MCP_SSE| D["连接远端执行 tools/list 动态发现"]
    C -->|HTTP_BRIDGE| E["解析 OpenAPI/cURL/表单为工具定义"]
    D --> F["可选 AI 语义润色：补齐中文用途与参数描述"]
    E --> F
    F --> G["三层读/写推断：1.MCP ToolAnnotations/HTTP Method → 2.语义关键词 → 3.保守兜底 L2"]
    G --> H["合并已有工具覆写（保留用户已标记项）并持久化快照"]
    H --> I["完成：生成能力目录摘要与标准治理契约"]
```

**流程说明**：
- 创建前强制拦截 `stdio` 协议与 SSRF 风险地址（BR-05）；
- 动态拉取或解析出的工具自动完成读/写判定，不强制用户逐个手动标注（FR-05）；
- 若为已存在连接器的重新同步，保留用户已确认的单个工具治理覆写，仅对新增工具应用自动推断（FR-05, BR-06）。

### BF-02：对话装配与 10 步统一治理执行管线

**参与者与起止**：Agent Run 启动装配工具 → 模型发起 Tool Call → 经 10 步治理执行并返回结果或挂起。

```mermaid
flowchart TD
    S["Run 启动：按 Preset + Skill 2.0 + 会话勾选装配工具，其余自定义连接器仅注入轻量目录摘要"] --> M["LLM 推理"]
    M -->|"需使用未展开连接器"| L["调用 connector_load 动态展开该连接器工具 Schema"]
    L --> M
    M -->|"发起业务工具调用"| G1["① 逾额/预算最前置只读预检（余额与 maxRunCredits 余量，不锁钱）"]
    G1 -->|"余额/预算不足"| IC["最前置拦截，复用 credit_insufficient 强事务卡（零审批/零授权/零外调）"]
    G1 -->|"额度充足或免费"| G2["②~④ 复用 972 ToolPlane（Dry-Run / Zod / 非可代批 RBAC / 合规前置）"]
    G2 --> G5["⑤ Auth Pre-Check：校验凭证就绪（缺凭证/过期尝试刷新）"]
    G5 -->|"缺凭证或刷新失败"| SA["返回 SUSPEND_AUTH（见 BF-03）"]
    G5 -->|"凭证就绪"| G6["⑥~⑦ HITL 门禁评估（L2 可按权限覆写，L3 禁降级）+ 可代批 RBAC 复核"]
    G6 -->|"需人工审批"| SH["返回 SUSPEND_HITL（复用 971 Checkpoint）"]
    G6 -->|"放行"| G8["⑧ Billing Gate：含 meterKey 时 Redis Lua 原子预冻结积分"]
    G8 -->|"并发扣减致余额不足"| IC
    G8 -->|"冻结成功或免费"| G9["⑨ Resilience Gate：超时/1MB上限/JSONPath裁剪/熔断执行"]
    G9 -->|"远端突发 401/insufficient_scope"| SA_RF["解冻全额退还积分 + 转 SUSPEND_AUTH"]
    G9 -->|"执行失败/超时"| RF["解冻全额退还积分 + 记录失败审计"]
    G9 -->|"执行成功"| OK["⑩ 实扣积分（计入 consumedCredits）+ Spill 溢出转存 + 写入审计"]
```

**流程说明**：
- **逾额预校验最前置**：带 `meterKey` 的付费工具在入口 ① 即执行只读余额与单轮 `maxRunCredits` 预检，不足时直接拦截并下发既有 `credit_insufficient` 强事务卡，绝不让用户先完成 HITL 审批或 OAuth 授权后才报余额不足造成二次打断（BR-09）；
- **凭证预检早于 HITL**：⑤ 在 ⑥ HITL 之前校验凭证就绪，且个人态（`USER_PERSONAL`）工具不支持他人代批、严格使用发起人凭证，杜绝代批错取审批人 Token（BR-03）；
- 自定义连接器无需编写 Skill 即可通过「连接器目录 + `connector_load`」或会话勾选直接被调用（FR-11）；
- 认证、计费、弹性保护与 972 既有 7 步管线组成完整 10 步治理（FR-09, FR-10, FR-C02）。

### BF-03：MCP OAuth 2.1 对话流原位挂起授权与自动续跑闭环

**参与者与起止**：`ToolPlane` 捕获 `AUTH_REQUIRED` → 挂起 Checkpoint 并下发 A2UI `connector_auth` 卡片 → 用户完成 OAuth 回调 → 系统自动唤醒 Run 重放原工具续跑。

```mermaid
sequenceDiagram
    participant U as 商家用户（968 UI）
    participant API as apps/api（BFF & OAuth 回调）
    participant W as apps/agent-worker（Runtime）
    participant CH as @lingshu/capability-hub
    participant IDP as 外部 OAuth 2.1 / MCP Server

    W->>CH: ⑦ 执行工具前校验凭证 / 调远端遇 401 或 insufficient_scope
    CH-->>W: 返回 AUTH_REQUIRED（含 connectorId, requiredScopes, authUrl 元信息）
    W->>W: 复用 971 Checkpoint 持久化挂起快照，Run 收敛为 AUTH_SUSPENDED
    W-->>U: SSE 推送 A2UI connector_auth 卡片（去认证链接与所需权限说明）
    U->>API: 点击卡片「前往授权」发起授权请求（生成 PKCE S256 + state）
    API->>IDP: RFC 9728/8414 自动发现 / DCR（按需）+ 跳转授权页（携带 resource 参数）
    IDP-->>API: OAuth 回调（code + state）
    API->>IDP: 校验 state + PKCE verifier 换取 Access/Refresh Token
    API->>CH: AES-256-GCM 加密落库个人凭证（tenantId + userId + connectorId）
    API->>W: 按原 Checkpoint 幂等唤醒新 Resume Run，重放挂起工具调用
    W-->>U: 工具执行成功，SSE 流式续播后续回答
```

**流程说明**：
- 若用户在外部 OAuth 页拒绝授权（`DENIED`）或挂起超过 24 小时（`EXPIRED`），服务端自动更新 `connector_auth` 卡片状态并回写失败摘要释放 Checkpoint，不留僵尸挂起态（FR-08, BR-08）；
- 若触发挂起的是**无头后台任务**（如定时任务、Handoff 后台会话），Run 同样收敛为 `turnEndReason = AUTH_SUSPENDED`（挂起记录为 `PENDING`），写入站内待授权通知记录（预留通知 Port 供后续企微通道接入）；24 小时内未完成授权则自动超时收敛为 `EXPIRED` 失败态（FR-08, BR-08）。

### BF-04：官方付费工具 985 积分预检、预冻结与结算流程

**参与者与起止**：调用带 `meterKey` 的官方连接器工具 → ① 最前置只读逾额预检 → ⑧ 985 原子预冻结 → 执行后实扣或全额退还。

```mermaid
flowchart LR
    A["工具含 meterKey（如 tool.web_search）"] --> B["① 最前置只读预检：查 985 FLAT_UNIT 快照（含套餐折扣）与余额/maxRunCredits 余量"]
    B --> C{"额度是否充足"}
    C -->|不足| E["最前置阻断，复用 credit_insufficient 强事务卡（零审批/零授权/零外调）"]
    C -->|充足| D["经 Dry-Run/Zod/RBAC/Auth/HITL 放行后，⑧ Redis Lua 预冻结（idempotencyKey = tool:runId:toolCallId）"]
    D --> F["执行外部工具调用"]
    F --> G{"调用结果"}
    G -->|业务成功| H["结算实扣积分（计入 agent_runs.consumedCredits）并写入用量账单明细"]
    G -->|超时/5xx/401挂起/熔断| I["全额解冻退还预冻结积分"]
```

**流程说明**：
- 仅平台官方连接器工具允许绑定 `meterKey`（985 `FLAT_UNIT` 模式，应用套餐折扣，不涉及 `LLM_TOKEN` 专属峰谷规则）；自定义连接器（租户/个人）与租户自持凭证的免费连接器不进入积分预检与预冻结（FR-09, BR-09）。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 平台管理员、租户管理员或个人员工创建/管理连接器 | 连接器元数据（名称、图标、描述、归属作用域 `PLATFORM`/`TENANT`/`USER`、传输类型 `NATIVE`/`MCP_STREAMABLE_HTTP`/`MCP_SSE`/`HTTP_BRIDGE`、端点配置、认证模式） | 建立独立 `@lingshu/capability-hub` 中台与连接器注册表，执行三层归属权限校验（BR-01）与技术防刷软上限校验（BR-02），持久化连接器定义 | 返回标准化连接器记录及唯一 `connectorId`；不同归属严格按规则隔离可见性 | BR-01, BR-02 |
| FR-02 | 租户管理员启用/停用官方或租户连接器；或个人员工启停自己的私有连接器 | `connectorId`、目标状态（`ENABLED`/`DISABLED`）、租户级/个人级配置覆盖 | 维护“连接器定义层”与“租户安装/启停及个人开关层”分离；停用后即时失效缓存，后续新 Run 不再装配该连接器工具 | 状态实时生效；平台紧急下线官方连接器时全租户立即可见为不可用并熔断调用 | FR-01, BR-01 |
| FR-03 | 连接标准 MCP Server 执行工具发现或工具调用 | MCP 端点 URL（Streamable HTTP 或 SSE）、可选自定义请求头、认证凭证 | 实现标准 MCP 客户端适配器，支持 Streamable HTTP 与 SSE 两种传输协议（严禁云端 `stdio`），支持 `tools/list` 工具快照同步与 `tools/call` 调用；同步时将 MCP Input JSON Schema 转换为 Runtime 兼容的校验 Schema | 产出统一 `ToolSpec + AgentToolGovernanceSpec` 列表并缓存快照；调用返回标准结构化结果 | FR-05, BR-05 |
| FR-04 | 平台运营或商家/员工配置 HTTP-to-MCP 桥接连接器 | HTTP 接口配置（支持 OpenAPI 3.x JSON/YAML 导入、cURL 命令解析或表单声明：方法、URL 模板、Query/Header/Body 参数映射、可选 JSONPath 响应裁剪表达式、超时配置） | 将声明式 HTTP 接口编译为标准 `ToolSpec`，执行期完成模板变量替换、鉴权头/参数注入、SSRF 二次校验、响应大小限制（1MB）与可选 JSONPath 字段白名单提取 | 零代码生成可被 LLM 稳定调用的工具定义，屏蔽底层 HTTP 细节 | FR-05, BR-05, BR-10 |
| FR-05 | MCP `tools/list` 同步或 HTTP-to-MCP 导入解析完成后 | 发现的原始工具列表（名称、描述、MCP `ToolAnnotations` 或 HTTP Method/Path） | 执行三层读/写与 HITL 级别自动推断（BR-06），按跨连接器命名空间规范生成唯一工具名（BR-13），并对外提供可选的 AI 语义润色能力（平台轻量免费辅助，不扣租户积分；LLM 超时/失败时静默保留原始描述不阻塞保存）；同步更新时保留用户已保存的工具治理覆写（`toolOverrides`） | 每个工具具备全局唯一命名、明确的 `isWriteExternal`、`hitlLevel`、`inferenceSource`（协议标注/语义推断/默认兜底/人工覆写） | FR-03, FR-04, BR-06, BR-13 |
| FR-06 | 管理员配置租户共享凭证或员工配置个人凭证/发起 OAuth 绑定 | `connectorId`、`authScope`（`NONE`/`PLATFORM_SHARED`/`TENANT_SHARED`/`USER_PERSONAL`）、`authType`（`NONE`/`API_KEY`/`BEARER`/`BASIC`/`OAUTH_2_1`）、凭据载荷 | 提供独立凭证保险箱服务，将「认证归属作用域（`authScope`）」与「认证协议/凭据类型（`authType`）」正交建模；使用 AES-256-GCM 信封加密落库（关联 `tenantId`、`userId`、`connectorId`、`scopes`、`expiresAt`），支持刷新、轮换与一键吊销；严禁向 LLM Context、前端列表接口或日志返回明文凭证 | 凭证加密存储；前端与观测仅见脱敏状态（已授权/过期/作用域/脱敏尾号） | BR-03, BR-04 |
| FR-07 | 对话或工具调用触发 OAuth 2.1 授权或 Step-Up 增量授权 | `connectorId`、目标用户上下文、所需 `scopes`、可选 MCP Resource Metadata URL | 完整实现 MCP OAuth 2.1 授权流：支持 `Pre-registered` 预注册客户端、RFC 9728 Protected Resource Metadata 与 RFC 8414 Authorization Server Metadata 自动发现、动态客户端注册（DCR）、强制 PKCE `S256`、RFC 8707 `resource` 参数绑定、防 CSRF `state` 绑定与一次性消费（回调域名对齐 970 双端 Host-Only 会话隔离）；支持缺少 scope 时触发 Step-Up 增量授权 | 生成安全授权跳转 URL；回调验签换 Token 并加密入库；支持 Access Token 过期前自动经 Refresh Token 静默续期 | FR-06, FR-08, BR-07 |
| FR-08 | 运行时凭证预检缺有效凭证，或执行中远端返回 `401 Unauthorized` / `insufficient_scope` | 运行上下文（`sessionId`、`runId`、`toolCallId`、`toolName`、`args`）、`AUTH_REQUIRED` 载荷 | Auth Gate 捕获 `AUTH_REQUIRED` 后：交互式会话复用 971 Checkpoint 持久化挂起态（`SUSPEND_AUTH`），向 SSE 推送 A2UI `connector_auth` 卡片并收敛当前 Run 为 `AUTH_SUSPENDED`；若为 `TENANT_SHARED` 缺 Key 且当前用户无 `connector.manage`，卡片展示「联系管理员配置」只读引导态；回调授权成功（`AUTHORIZED`）后幂等唤醒 Resume Run 重放该工具并继续推理；用户拒绝（`DENIED`）或 24h 超时（`EXPIRED`）时更新卡片并释放 Checkpoint。无头任务同样收敛为 `AUTH_SUSPENDED` 并写站内待授权通知记录（企微预留通知 Port），24h 超时收敛为 `EXPIRED` | 实现对话流原位一键授权并无缝续跑，异常态/拒绝态/无头任务均优雅收敛不留僵尸挂起 | FR-07, FR-C02, BR-08 |
| FR-09 | 执行绑定了 `meterKey` 的平台官方连接器工具 | `tenantId`、`runId`、`toolCallId`、`meterKey`、执行结果状态 | 集成 985 `pricing_meters`（`FLAT_UNIT` + 套餐折扣）与 `@lingshu/billing` 端口，严格遵循**逾额预校验最前置**：① 管线入口先做只读余额与单轮 `maxRunCredits` 余量预检，不足直接拦截并复用既有 `credit_insufficient` 强事务卡（零审批/零授权/零外调）；⑧ 放行执行前按幂等键 `tool:{runId}:{toolCallId}` Redis Lua 原子预冻结；外部执行成功则实扣并计入 `agent_runs.consumedCredits`，超时/5xx/熔断/401 挂起则全额解冻退还 | 资金零穿仓、零二次打断、失败不扣费，账单明细可溯源至具体连接器与工具调用 | BR-09 |
| FR-10 | 执行外部 MCP 或 HTTP-to-MCP 工具，或用户在 L2 确认卡选择“以后自动执行” | 工具调用请求与治理覆写请求 | 提供统一弹性保护与受控治理覆写能力：单次调用默认超时 15s（上限 30s，位于内核 60s 天花板内）、响应体上限 1MB、连续失败连接器触发短时熔断（Redis 滑窗）；支持通过 L2 审批卡原位一键写入“该工具免确认”覆写，**严禁对 `L3_STRONG_APPROVAL` 工具降级**；`USER` 私有连接器覆写仅影响本人，`PLATFORM`/`TENANT` 连接器租户级覆写仅具 `connector.manage`（老板/店长）可写 | 外部故障不拖垮 Agent Run；误判为写的只读工具一次确认后免打扰且不越权破防 | FR-05, FR-C02, BR-06, BR-10 |
| FR-11 | 租户或个人创建自定义连接器后直接发起对话（未编写任何 Skill） | 当前用户上下文、会话勾选连接器列表、可见连接器列表 | 自动为当前用户可见且启用的自定义连接器生成极简「连接器能力目录」（仅名称、一句话用途、工具数）注入推理上下文；将内置元工具 `connector_load` 纳入默认工具集，动态挂载的连接器工具走独立放行通道不受 Preset 静态 `allowedTools` 误杀（Preset 可配置开关显式禁用外部连接器）；显式勾选的连接器直接挂载工具 Schema，未勾选但模型识别需要时经 `connector_load` 动态展开并执行 | 自定义连接器零 Skill 门槛开箱即用，同时避免全量工具塞入 Prompt 引发 Tool Bloat 与缓存失效 | FR-01, FR-12, BR-11, BR-13 |
| FR-12 | 数字员工加载 Skill 2.0（`skill_load`）或按 Preset 初始化技能 | `skillCode` 及其声明的 `requiredConnectors` / `requiredTools` | 解析 Skill 关联的连接器与工具列表：若对应连接器已启用则动态挂载其工具 Schema 进当前轮次；若连接器已停用/未安装，返回结构化友好降级提示（不报错崩溃）；若未授权，首次调用时触发 `SUSPEND_AUTH` 引导原位授权 | 平台官方与进阶 Skill 可稳定编排多连接器工具，且未加载技能时不污染工具列表 | FR-11, FR-C01, BR-08 |
| FR-13 | 管理端或商家端在保存/发布连接器前执行“沙箱试跑” | `connectorId`、`toolName`、测试入参、`dryRun` 标志 | 提供连接器工具试跑接口（供 968 720px 沙箱试跑抽屉消费）：复用 10 步治理管线校验入参、SSRF、凭证与响应裁剪，返回脱敏后的请求耗时、状态、裁剪前后结果摘要与估算积分消耗（不写入正式业务会话）；管理端 `PLATFORM_TENANT_ID` 试跑不扣商家积分，商家端 `dryRun=false` 真实试跑官方付费工具按正常规则计费并前置返回估算积分 | 上线前可验证连通性、鉴权与响应裁剪是否符合预期，试跑计费口径清晰 | FR-03, FR-04, FR-10 |
| FR-14 | 968 双端前端调用连接器、凭证、试跑与授权回调能力 | REST 请求（商家端 / 管理端 / OAuth 回调） | 在 `apps/api` 提供完整的 BFF 与管理端 API 契约（连接器 CRUD、工具发现与 AI 润色、启停与治理覆写、凭证绑定/吊销、OAuth 发起与回调、沙箱试跑、调用审计查询），全部严格实施 RBAC 与 `tenantId`/`userId` 隔离校验 | 968 可直接基于稳定契约开发双端 UI | FR-01 ~ FR-13, FR-C03 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-C01 | 升级 `agent_skills` 表与 `SkillCatalogPort`（971 既有能力） | 既有 `agent_skills` 记录与新增 Skill 2.0 字段 | 原行为：仅存纯文本方法论 `content`，`skill_load` 仅返回文本 → 本次行为：向后兼容扩展 `requiredConnectors: string[]` 与 `requiredTools: string[]`（默认空数组），`skill_load` 返回正文同时通知 Runtime 动态挂载所需工具 Schema | 既有纯文本 Skill 100% 兼容不破坏，新 Skill 支持声明式工具联动 | FR-12 |
| FR-C02 | 升级 `ToolPlane`、`McpToolProvider` 挂点、`hitl_approval` 契约与 `AgentTurnEndReason`（972/971 既有能力） | 工具调用请求、Checkpoint 状态、`packages/shared` 协议枚举 | 原行为：静态 `tools` 数组 + `createNoopMcpToolProvider()` 空实现 + 7 步管线（仅 `HITL_SUSPENDED`） → 本次行为：接入 `@lingshu/capability-hub` 动态提供方，支持轮次内动态挂载（`connector_load` / `skill_load` 独立放行不受 `allowedTools` 误杀），管线升级为 10 步（① 最前置只读逾额预检、⑤ Auth Pre-Check、⑧ 原子预冻结、⑨ Resilience Gate），`USER_PERSONAL` 工具不可代批，`AgentTurnEndReason` 新增 `AUTH_SUSPENDED`，`A2UI_BUSINESS_COMPONENTS` 新增 `connector_auth` 强事务卡，`hitl_approval` 增量支持 `allowAutoApproveOverride`（仅限 L2 且具权限） | Runtime 内核仍保持零外部协议依赖，通过 Port 无缝获得完整连接器生态、最前置逾额保护与原位授权挂起能力 | FR-08, FR-09, FR-10, FR-11, FR-12 |
| FR-C03 | 扩展 `packages/shared` 权限包 `ROLE_PERMISSIONS` | 角色权限映射配置 | 原行为：无连接器专属管理权限点 → 本次行为：新增 `connector.manage`（授予 `tenant_owner`、`store_manager` 用于管理租户共享连接器及租户级凭证），个人私有连接器与个人态 OAuth 复用 `workspace.chat`（含 `store_operator`），管理端官方连接器运营复用 `admin.agent.read` / `admin.agent.manage` | 权限边界清晰，兼顾租户治理与员工个人自助 | FR-01, FR-06, FR-14 |

## 5. UI 视觉与交互（按需）

本 Feature（969）聚焦后端能力底座、数据库 Schema、共享协议与 BFF 接口，**不包含前端页面与组件实现**（双端工作台 UI、对话框快选与管理端 720px 试跑抽屉均在 [968-capability-connectors-and-skills-ui](../../968-capability-connectors-and-skills-ui/BRIEF.md) 中交付）。

为确保 969 与 968 无缝衔接，969 在 `packages/shared` 中定义/复用以下面向 968 的 **A2UI 强事务业务卡契约**：
1. **新增 `connector_auth`（`lingshu.business`，`server_only`，严禁由 LLM 直接伪造或注入跳转 URL）**：
   - `authRequestId`（`cauth_` 前缀，唯一追踪挂起授权请求）；
   - `connectorId`、`connectorName`、`connectorIcon`；
   - `authMode`（`OAUTH_2_1` / `STEP_UP_SCOPE` / `API_KEY_REQUIRED`）；
   - `canConfigureInPlace`（布尔值：当 `TENANT_SHARED` 连接器缺 API Key 且当前用户无 `connector.manage` 权限时为 `false`，前端展示「请联系老板或店长配置连接器凭证」引导态而非输入框）；
   - `requestedScopes`（中文可读权限说明列表）；
   - `status`（`PENDING` / `AUTHORIZED` / `EXPIRED` / `DENIED`）；
   - `expiresAt`（挂起过期时间戳）；
   - `summary`（本次待继续执行的业务动作一句话说明，如“授权飞书后继续查询今日日程”）。
   - **交互约束**：卡片不直接透出外部 OAuth URL 给模型；用户点击卡片主按钮时，前端凭 `authRequestId` 调用 969 BFF 接口实时获取带 `state + PKCE` 的一次性授权跳转地址；授权完成、拒绝或超时后 SSE 推送卡片状态更新（`AUTHORIZED` / `DENIED` / `EXPIRED`）并衔接后续流式回复或收敛提示。
2. **增量扩展既有 `hitl_approval`**：新增可选字段 `allowAutoApproveOverride?: boolean`（仅当工具为 `L2_INLINE_CONFIRM` 且当前用户对该连接器具备覆写权限时由服务端置为 `true`；`L3_STRONG_APPROVAL` 恒为 `false`），前端据此展示「确认且以后自动执行」动作。
3. **复用既有 `credit_insufficient`**：付费工具在最前置逾额预检拦截时，直接复用 `packages/shared/src/a2ui-catalog.ts` 既有的 `credit_insufficient` 强事务卡下发余额不足与充值引导，不重复定义新卡片。

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **三层归属与可见性隔离**：`PLATFORM` 连接器由 `platform_admin` 维护，全租户可见（按租户安装开关启用）；`TENANT` 自定义连接器由具 `connector.manage` 的 `tenant_owner`/`store_manager` 维护，仅本租户全员共享；`USER` 个人私有连接器由任意具 `workspace.chat` 的成员创建，**仅创建者本人可见可用**，同租户其他成员（包括 `tenant_owner`）不可查看、不可调用、不可读取其配置。 | FR-01, FR-02, FR-C03 |
| BR-02 | **不按套餐卡死自定义连接器，仅设防刷技术软上限**：`TRIAL`/`LITE`/`PRO`/`ENTERPRISE` 全部档位均可创建 `TENANT` 与 `USER` 自定义连接器；系统层配置默认防滥用上限（单租户共享上限 100 个、单个人私有上限 30 个、单连接器工具数上限 100 个，支持配置调优）。 | FR-01 |
| BR-03 | **认证作用域与协议正交解耦、跨人零越权与个人态禁代批**：凭证建模严格拆分为 `authScope`（`NONE`/`PLATFORM_SHARED`/`TENANT_SHARED`/`USER_PERSONAL`）与 `authType`（`NONE`/`API_KEY`/`BEARER`/`BASIC`/`OAUTH_2_1`）。凭证表强制按 `(tenantId, connectorId, authScope, userId)` 隔离；`USER_PERSONAL` 凭证严格绑定 `userId`，任何高权限角色（含 `tenant_owner`、`platform_admin`）均不得代用或查看他人明文凭证；涉及 `USER_PERSONAL` 凭证的工具**不支持他人代批执行**（严格以发起人 `userId` 身份取凭证与执行），防止代批错取审批人个人 Token。 | FR-06, FR-C02 |
| BR-04 | **凭证零泄漏铁律**：所有外部 Token / API Key / Client Secret 必须经 AES-256-GCM 加密存库（支持主密钥版本轮换）；严禁将任何凭证写入 LLM Prompt/Tool Result、Session 归档事件、结构化日志或 API 列表响应。 | FR-06, FR-07 |
| BR-05 | **云端协议红线与 SSRF 防护**：云端严格禁止 `stdio` 传输（任何创建或执行 `stdio` 连接器的请求直接拒绝返回 `422`）。所有外部 MCP 与 HTTP-to-MCP 请求强制 HTTPS（仅本地开发环境可经显式环境变量放行 localhost 联调），发起连接前必须解析 DNS 并对解析后的真实 IP 执行私网/环回/链路本地/云元数据段（`127.0.0.0/8`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`169.254.0.0/16`、`::1`、`fc00::/7` 等）拦截，且禁止跟随跳转到内网地址的 3xx 重定向。 | FR-03, FR-04 |
| BR-06 | **三层读/写与 HITL 推断及受控覆写优先级**：优先级从高到低为：① 受控 `toolOverrides`（含对话流 L2 确认卡一键“以后自动执行”写入的覆写）；② 协议原生信号（MCP `ToolAnnotations.readOnlyHint=true` 或 HTTP `GET`/`HEAD` → `isWriteExternal=false, L1_AUTO`；`destructiveHint=true` 或 `readOnlyHint=false` 或 HTTP `PUT`/`PATCH`/`DELETE` → `isWriteExternal=true, L2_INLINE_CONFIRM`）；③ 语义关键词推断（缺失注解的 MCP 或 HTTP `POST` 命中强查询前缀/路径如 `get_/list_/search_/query_/find_/fetch_/read_` 或 `/search|/query|/list` 且不含写/删词 → 推断为 `L1_AUTO`）；④ 保守兜底（其余一律 `isWriteExternal=true, L2_INLINE_CONFIRM`）。**安全红线**：`L3_STRONG_APPROVAL` 工具**严禁**一键降级为 `L1_AUTO`；`USER` 私有连接器的覆写仅对创建者本人有效，`PLATFORM`/`TENANT` 连接器的租户级覆写仅具 `connector.manage`（老板/店长）可写，普通员工无权改写租户级风控。Fork 沙箱 Dry-Run 对所有 `isWriteExternal=true` 工具保持 100% 拦截。 | FR-05, FR-10 |
| BR-07 | **MCP OAuth 2.1 合规基线与双端同域回调**：必须强制启用 PKCE（仅允许 `S256`）、强制校验一次性随机 `state`（绑定 `tenantId` + `userId` + `authRequestId`，TTL ≤ 15 分钟）、强制按 RFC 8707 传递 `resource` 参数防止令牌跨资源重放；支持 `Pre-registered`、RFC 9728 + RFC 8414 自动发现与 DCR 动态注册；支持 `insufficient_scope` 触发 Step-Up 增量授权并合并已授权作用域。对齐 970 双端 Host-Only `ls_sid` 会话隔离，OAuth 回调路径须分别支持商家端/管理端同域回调校验登录态防 Login CSRF。 | FR-07 |
| BR-08 | **挂起授权状态机、超时收敛与停用级联**：授权挂起记录状态流转为 `PENDING` → `AUTHORIZED`（触发幂等 Resume Run）/ `DENIED` / `EXPIRED`。默认有效期 24 小时；交互态与无头态（`turnEndReason = AUTH_SUSPENDED`）在用户拒绝、超时或所属连接器被停用/删除时均自动收敛并更新卡片状态、释放 Checkpoint，避免永久占用；连接器被停用/删除后，关联 Skill 加载返回友好降级提示不报错崩溃；同一 `authRequestId` 回调重复到达时幂等，严禁重复唤醒多次 Resume Run。 | FR-08, FR-12 |
| BR-09 | **985 官方工具逾额最前置预检、计费与退款边界**：仅 `PLATFORM` 官方连接器工具可配置 `meterKey`（校验存在于 985 `pricing_meters` 的 `FLAT_UNIT` 规则，应用租户套餐折扣，不含 `LLM_TOKEN` 峰谷规则）；自定义连接器（`TENANT`/`USER`）恒为免费工具（`meterKey = null`）。**逾额预校验必须最前置**：入口 ① 先只读校验可用余额与单轮 `maxRunCredits` 余量，不足直接拦截并复用 `credit_insufficient` 强事务卡（零 HITL 审批、零 OAuth 授权、零外调）；待全部前置门禁放行后，步骤 ⑧ 按幂等键 `tool:{runId}:{toolCallId}` Redis Lua 原子预冻结；仅外部调用业务成功时实扣并计入 `agent_runs.consumedCredits`，超时、网络错误、5xx、熔断拦截或运行期 401 挂起均全额解冻退还。 | FR-09 |
| BR-10 | **响应体与弹性熔断边界**：单次外部工具调用默认超时 `15s`（可配置上限 `30s`，严格受限于内核 `AGENT_HARNESS_CEILINGS.toolTimeoutMs` 60s 硬天花板内）；单次响应体硬上限 `1MB`（超限流式截断报错不撑爆内存）；HTTP-to-MCP 支持可选轻量 JSONPath 字段白名单提取；最终返回 LLM 前统一经 `ToolPlane` `SpillStoragePort` 溢出转存。同一连接器在 60 秒滑窗内连续超时/5xx 达 5 次触发 30 秒短时熔断，保护 Agent Worker 线程池与 LLM 轮次预算。 | FR-04, FR-10 |
| BR-11 | **动态挂载与 Prompt Cache 稳定**：仅将 Preset 绑定工具、当前轮显式勾选连接器工具与已加载 Skill 2.0 所需工具放入完整 Tool Schema 列表；内置 `connector_load` 纳入默认工具集，动态挂载的连接器工具经独立通道放行不受 Preset 静态 `allowedTools` 误杀（Preset 可显式关闭外部连接器能力）；其余可见自定义连接器仅在稳定目录段注入极简一行摘要，按需经 `connector_load` 展开，控制单轮工具膨胀与缓存抖动。 | FR-11, FR-12 |
| BR-12 | **无状态与逻辑外键约束**：所有连接器快照缓存、OAuth `state`、熔断计数与分布锁必须外置 Redis（前缀 `ls:{tenantId}:capability:*` 或平台域前缀 `ls:platform:capability:*`），严禁进程内存缓存业务状态；新增数据库表严禁物理外键 DDL，所有逻辑外键列建索引并附中文 `COMMENT`。 | FR-01 ~ FR-14 |
| BR-13 | **跨连接器工具全局唯一命名空间规范**：连接器暴露给模型的工具名必须按受控命名空间生成（满足主流模型 `^[a-zA-Z0-9_-]{1,64}$` 规范，如 `conn_{shortSlug}__{normalizedToolName}` 并做碰撞消歧），避免多连接器同名工具（如多个 `search_orders`）冲突；`toolOverrides`、`requiredTools` 与审计日志统一关联 `(connectorId, rawToolName)`。 | FR-03, FR-04, FR-05, FR-11, FR-12 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **工具目录装配延迟**：常规会话启动装配连接器工具目录与凭证状态预检 P95 ≤ 50ms（命中 Redis 缓存） | 真机 PG + Redis 集成基准测试，10 个连接器 / 50 个工具规模 |
| NFR-02 | **零明文凭证泄露**：全链路（LLM 消息、Session 归档、结构化日志、API 响应）中明文 Token/Secret 检出率为 0 | 自动化单测 + 集成测试断言日志输出与返回载荷不包含测试 Secret/Token 原文 |
| NFR-03 | **多租户与跨用户隔离**：跨租户、同租户跨用户（针对 `USER` 连接器与 `USER_PERSONAL` 凭证）越权读写拦截率 100% | 真机 PG + RLS 集成测试覆盖正反例 |
| NFR-04 | **OAuth 回调与 Resume 幂等**：同一 OAuth 回调并发重放 N 次，仅产生 1 次 Token 写入与 1 次 Resume Run 唤醒 | 并发集成测试验证 `agent_runs` 仅新增 1 条恢复记录 |
| NFR-05 | **架构零耦合边界**：`@lingshu/agent-runtime` 不直接依赖任何 MCP SDK、HTTP 客户端库或 OAuth 库，仅通过 Port 与 `@lingshu/capability-hub` 解耦 | 静态依赖检查（`package.json` 与 `pnpm check:constraints`） |
| NFR-06 | **可观测与审计完整**：每次外部工具调用、连接器变更与凭证授权/吊销均落结构化日志与审计表，携带 `traceId`、`tenantId`、`userId`、`connectorId` | 真机集成测试核验审计记录与日志字段完整 |

## 7. 范围与边界（Scope）

- **包含**：
  - 新建横向能力中台包 `@lingshu/capability-hub`（FR-01 ~ FR-13）；
  - 数据库 Schema 与迁移（连接器定义、租户/个人安装与工具覆写、加密凭证保险箱、OAuth 挂起请求与工具调用审计）；
  - 三类执行适配器：`NATIVE`（纳管现有内置工具）、标准 `MCP`（Streamable HTTP / SSE）、`HTTP_BRIDGE`（OpenAPI/cURL/表单声明式桥接 + JSONPath 裁剪 + SSRF 防护）；
  - MCP OAuth 2.1（`Pre-registered` + RFC 9728/8414 自动发现 + DCR + PKCE S256 + RFC 8707 `resource` + Step-Up）与复用 971 Checkpoint 的 `SUSPEND_AUTH` / `AUTH_SUSPENDED` 挂起恢复闭环；
  - 985 `pricing_meters` 官方付费工具积分预冻结、实扣与失败全额退还；
  - Skill 2.0（`agent_skills` 扩展 `requiredConnectors`/`requiredTools`）与自定义连接器零 Skill 门槛的「连接器目录 + `connector_load`」按需挂载；
  - 三层读/写自动推断与对话流原位一键“以后自动执行”覆写；
  - `packages/shared` 共享契约（含 `connector_auth` A2UI 卡片协议、`AUTH_SUSPENDED`、`connector.manage` 权限）与 `apps/api` 双端 BFF / 回调 / 沙箱试跑接口（FR-14）。
- **不包含**：
  - 商家端与管理端前端界面、对话框快选组件、A2UI 卡片渲染与 720px 沙箱试跑抽屉 UI（归属 [968](../../968-capability-connectors-and-skills-ui/BRIEF.md)）；
  - 反向对外暴露标准 MCP Server HTTP 端点（本期仅内部直出 `ToolSpec`，保留契约供二期扩展）；
  - OAuth 2.1 CIMD（Client ID Metadata Document）托管元数据端点的完整实现（二期扩展）；
  - 桌面端本地执行桥接 `DESKTOP_BRIDGE` 的实际 Electron 执行通道（本期仅预留类型枚举与接口契约）；
  - 云端 `stdio` 本地命令行 MCP 执行（出于多租户安全红线永久禁止）；
  - 对话流自动沉淀自定义连接器 SOP 为租户 Skill 的向导（二期扩展）。
- **依赖**：
  - 972 Agent Runtime 内核（`ToolPlane`、`AgentToolGovernanceRegistry`、`McpToolProvider`、`SpillStoragePort`）——已就绪；
  - 971 三层 `agent_skills` 与 HITL Checkpoint 挂起/恢复引擎——已就绪；
  - 985 商品目录与计价引擎（`pricing_meters`、`@lingshu/billing` 预冻结与结算端口）——已就绪；
  - 本地真机 PostgreSQL 16 + Redis（用于集成测试与开发联调）——已就绪。

## 8. 研发资源（按需）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 代码基线 | [extension-ports.ts](../../../packages/agent-runtime/src/ports/extension-ports.ts) | 972 预留的 `McpToolProvider`、`SkillCatalogPort`、`HitlGatePort` 接口 | 已核验 |
| RES-02 | 代码基线 | [tool-governance-registry.ts](../../../packages/agent-runtime/src/core/tool-governance-registry.ts) | `AgentToolGovernanceSpec`（含 `meterKey`、`hitlLevel`、`isWriteExternal`） | 已核验 |
| RES-03 | 代码基线 | [tool-plane.ts](../../../packages/agent-runtime/src/core/tool-plane.ts) | 972 既有 7 步工具治理管线 | 已核验 |
| RES-04 | 代码基线 | [a2ui-catalog.ts](../../../packages/shared/src/a2ui-catalog.ts) | `A2UI_BUSINESS_COMPONENTS` 强事务卡注册表（新增 `connector_auth`） | 已核验 |
| RES-05 | 代码基线 | [catalog-pricing.ts](../../../packages/shared/src/catalog-pricing.ts) | 985 `pricing_meters` 计量键契约 | 已核验 |
| RES-06 | 下游依赖 | [968 BRIEF](../../968-capability-connectors-and-skills-ui/BRIEF.md) | 消费 969 BFF API 与 `connector_auth` A2UI 协议的双端 UI | 已核验 |

### 最终文案（后端下发的状态摘要与错误提示）

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | `connector_auth` 卡片标题（首次授权） | `需要授权连接「{connectorName}」` | `{connectorName}` 为连接器显示名 |
| COPY-02 | `connector_auth` 卡片标题（Step-Up 增量授权） | `需要补充授权「{connectorName}」权限` | 远端返回 `insufficient_scope` 时使用 |
| COPY-03 | `connector_auth` 挂起摘要 | `完成授权后，灵枢将自动继续执行「{toolDisplayName}」` | `{toolDisplayName}` 为工具中文名或显示名 |
| COPY-04 | 无头任务 `AUTH_SUSPENDED` 站内通知 | `后台任务因「{connectorName}」未授权已暂停，请在 24 小时内完成授权以自动继续。` | 适用于定时任务/Handoff 后台会话（站内通知，企微预留 Port） |
| COPY-05 | 付费工具余额不足拦截提示 | `调用「{toolDisplayName}」预计消耗 {requiredPoints} 积分，当前可用余额不足，请充值后重试。` | 整数积分，无小数；配合 `credit_insufficient` 强事务卡展示 |
| COPY-06 | 连接器触发熔断提示 | `「{connectorName}」当前响应异常已临时保护，请稍后重试。` | 熔断窗口期 30 秒 |
| COPY-07 | 租户共享连接器缺 Key（无管理权员工） | `「{connectorName}」尚未配置企业凭证，请联系老板或店长前往连接器中心完成配置。` | `TENANT_SHARED` 缺凭证且 `canConfigureInPlace=false` 时展示 |

### 业务枚举与预置数据

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `ConnectorOwnerScope` | `PLATFORM` / `TENANT` / `USER` | 平台官方 / 租户共享 / 个人私有 | 必填，创建后不可变更 |
| `ConnectorTransportType` | `NATIVE` / `MCP_STREAMABLE_HTTP` / `MCP_SSE` / `HTTP_BRIDGE` / `DESKTOP_BRIDGE` | 原生内置 / MCP Streamable HTTP / MCP SSE / HTTP 桥接 / 桌面桥接（预留） | 严禁 `stdio`；`DESKTOP_BRIDGE` 本期仅预留不可创建 |
| `ConnectorAuthScope` | `NONE` / `PLATFORM_SHARED` / `TENANT_SHARED` / `USER_PERSONAL` | 无需认证 / 平台托管共享 / 租户共享 / 个人私有凭证 | `USER` 连接器仅允许 `NONE`/`USER_PERSONAL`（`EPHEMERAL` 预留二期不实现） |
| `ConnectorAuthType` | `NONE` / `API_KEY` / `BEARER` / `BASIC` / `OAUTH_2_1` | 无认证 / API Key / Bearer Token / Basic 认证 / OAuth 2.1 | 与 `ConnectorAuthScope` 正交组合，`NONE` 作用域强制 `NONE` 认证方式 |
| `ToolInferenceSource` | `PROTOCOL_ANNOTATION` / `SEMANTIC_HEURISTIC` / `CONSERVATIVE_DEFAULT` / `USER_OVERRIDE` | 协议原生标注 / 语义自动推断 / 安全保守兜底 / 人工覆写 | 同步远端工具时保留 `USER_OVERRIDE` |
| `AuthSuspendStatus` | `PENDING` / `AUTHORIZED` / `DENIED` / `EXPIRED` | 待授权 / 已授权 / 已拒绝 / 已超时 | 默认 `PENDING`，24h 后收敛为 `EXPIRED` |
| `AgentTurnEndReason`（增量） | `AUTH_SUSPENDED` | 等待用户完成连接器授权后自动续跑 | 与既有 `HITL_SUSPENDED` 平级 |
| `A2UIBusinessComponentName`（增量） | `connector_auth` | 对话流原位连接器授权卡（`server_only`） | 仅由服务端 Auth Gate 下发 |
| `PermissionCode`（增量） | `connector.manage` | 租户共享连接器及租户级凭证管理权 | 授予 `tenant_owner`、`store_manager` |

## 9. 验收标准（Acceptance Criteria）

### AC-01：三层连接器归属与严格多租户/跨用户隔离

**关联**：FR-01, FR-02, BR-01, BR-03, NFR-03

- **Given**：存在租户 A（老板 U1、员工 U2）、租户 B（老板 U3），已配置平台官方连接器 P1、租户 A 共享连接器 T1、U2 个人私有连接器 U2_C1
- **When**：分别以 U1、U2、U3 身份查询可见连接器列表及尝试调用各连接器工具
- **Then**：
  - U1 可见并可调用 P1、T1，**不可见且不可调用** U2_C1；
  - U2 可见并可调用 P1、T1、U2_C1；
  - U3 仅可见 P1，**不可见且不可调用** T1 与 U2_C1；
  - 跨租户或跨用户直接传 `connectorId` 调用或读取配置返回 `403`/`404`。
- **验证方式**：真机 PG + Redis 集成测试（正反例覆盖）。

### AC-02：云端禁 `stdio` 与 SSRF 出站防护

**关联**：FR-03, FR-04, BR-05

- **Given**：攻击者或误配置用户尝试创建 `stdio` 连接器，或配置指向 `http://127.0.0.1:8080`、`http://169.254.169.254/latest/meta-data`、内网 IP 或经 302 重定向到内网的 MCP / HTTP-to-MCP 连接器
- **When**：提交创建请求或触发沙箱试跑/运行时调用
- **Then**：`stdio` 在创建校验即返回 `422` 拒绝；所有内网/环回/元数据段目标与恶意重定向在请求发出前被 SSRF 守卫拦截并记录安全审计日志。
- **验证方式**：自动化单测 + 集成测试（含 DNS 指向私网与 302 跳转 Mock 场景）。

### AC-03：HTTP-to-MCP 声明式桥接、JSONPath 裁剪与大小/超时保护

**关联**：FR-04, FR-10, BR-10

- **Given**：用户通过 cURL 或 OpenAPI 3.x 导入一个外部 HTTP 接口，并配置 JSONPath 白名单（如 `$.data.items[*]`）与超时 `15s`
- **When**：模型调用该编译后的工具，分别模拟正常返回、超大响应（> 1MB）与超时（> 15s）
- **Then**：
  - 正常响应按 JSONPath 裁剪后返回，超出 `Spill` 阈值自动走 `SpillStoragePort`；
  - 超过 `1MB` 响应体被流式阻断返回标准错误，不造成 OOM；
  - 超时按配置中断并释放连接，连续 5 次失败触发 30s 熔断。
- **验证方式**：真机集成测试（Mock HTTP 端模拟正常/大包/超时/连续 5xx）。

### AC-04：三层读/写自动推断、命名空间消歧与受控一键覆写

**关联**：FR-05, FR-10, BR-06, BR-13

- **Given**：同步两个均含 `search_orders` 的连接器，其中 MCP Server 含 T1（`readOnlyHint: true`）、T2（无 annotations，`search_orders`）、T3（无 annotations，`submit_refund`），HTTP 连接器含 `POST /api/orders/query` 与 `POST /api/orders/cancel`；另有一 L3 强审批工具 `delete_all_records`
- **When**：完成发现后检查治理契约与工具命名空间；随后老板对 `TENANT` 连接器的 `POST /api/orders/cancel` 在 L2 确认卡选择“确认且以后自动执行”，普通员工 `store_operator` 尝试覆写另一租户共享工具或尝试对 L3 工具降级；最后远端 MCP 重新同步并新增工具 T4
- **Then**：
  - 两个连接器的 `search_orders` 自动生成互不冲突的规范命名空间名称（符合 `^[a-zA-Z0-9_-]{1,64}$`）；
  - T1、`search_orders`、`POST /api/orders/query` 自动归类为 `L1_AUTO`（只读）；`submit_refund` 与 `POST /api/orders/cancel` 保守归类为 `L2_INLINE_CONFIRM`；
  - 老板一键覆写后，`POST /api/orders/cancel` 后续调用自动放行且重新同步连接器时不丢失该覆写，新增 T4 正常走自动推断；
  - 普通员工无权写入租户级覆写（返回 `403`），L3 工具卡片 `allowAutoApproveOverride=false` 且服务端拒绝降级。
- **验证方式**：单测 + 真机集成测试。

### AC-05：凭证保险箱 AES-256-GCM 加密与零明文泄漏

**关联**：FR-06, BR-03, BR-04, NFR-02

- **Given**：为某连接器绑定 API Key 或 OAuth Access/Refresh Token（含可识别测试指纹字符串）
- **When**：执行列表查询、工具调用、错误日志记录与 Session 归档
- **Then**：数据库存储字段为密文（无明文指纹）；API 响应、结构化日志、LLM 请求上下文、Tool Result 与 Session 归档文件中均 **0 检出**明文凭证；老板账号无法读取或代用员工的 `USER_PERSONAL` 凭证。
- **验证方式**：真机 PG 集成测试 + 全链路载荷断言。

### AC-06：MCP OAuth 2.1 对话流原位挂起授权与自动续跑闭环

**关联**：FR-07, FR-08, FR-C02, BR-07, BR-08, NFR-04

- **Given**：员工 U2 在对话中触发需要 `USER_PERSONAL` + `OAUTH_2_1` 授权的官方 MCP 工具，此时 U2 尚未授权
- **When**：工具调用进入 Auth Pre-Check → 触发 `SUSPEND_AUTH` → 用户凭 `authRequestId` 完成 PKCE S256 + `resource` 绑定的 OAuth 回调（并模拟同一回调并发重放 2 次）
- **Then**：
  - 原 Run 持久化 Checkpoint 并收敛为 `AUTH_SUSPENDED`，SSE 下发 `connector_auth` 卡片；
  - 回调验签换 Token 加密落库，且并发重放仅触发 **1 次** Resume Run 唤醒；
  - Resume Run 自动重放原工具调用成功，并继续完成后续模型回答。
- **验证方式**：真机 PG + Redis 集成测试（内置本地模拟 OAuth 2.1 / RFC 9728+8414+DCR 端点）。

### AC-07：Step-Up 增量授权、拒绝收敛与无头任务超时收敛

**关联**：FR-07, FR-08, BR-07, BR-08

- **Given**：场景 A：用户已有 `read` 权限 Token，调用写工具时远端返回 `401` + `insufficient_scope: write`；场景 B：用户在授权页点击拒绝（`DENIED`）；场景 C：无头后台任务触发未授权工具
- **When**：分别执行上述三类场景，并将场景 C 推进至超过 24 小时超时阈值
- **Then**：
  - 场景 A 触发 Step-Up 增量授权（卡片标题为增量授权文案），授权完成后合并新旧 scope 并自动续跑；
  - 场景 B 将挂起请求收敛为 `DENIED`，更新卡片状态并释放 Checkpoint，不留僵尸挂起；
  - 场景 C Run 收敛为 `AUTH_SUSPENDED` 并产生站内待授权通知记录，超过 24 小时后自动收敛为 `EXPIRED` 失败态。
- **验证方式**：真机 PG + Redis 集成测试。

### AC-08：官方付费工具逾额最前置预检、985 预冻结实扣与失败全额退还

**关联**：FR-09, BR-09

- **Given**：平台官方工具绑定 985 `FLAT_UNIT` `meterKey`（如 `tool.web_search`，单次 5 积分，且该工具同时需 L2 确认或 OAuth 授权），自定义连接器工具 `meterKey = null`
- **When**：分别执行：① 余额充足且调用成功；② 余额充足但远端返回 500/超时；③ 余额不足（或超出单轮 `maxRunCredits`）；④ 调用自定义连接器工具
- **Then**：
  - ① 预冻结 5 积分并实扣成功，计入 `agent_runs.consumedCredits`，账单明细记录关联 `connectorId` 与 `toolName`；
  - ② 预冻结 5 积分在失败后 100% 解冻退还，租户余额不变；
  - ③ **最前置拦截**：余额不足在 HITL 审批与 OAuth 授权之前即被阻断并下发既有 `credit_insufficient` 强事务卡，**未创建 HITL 审批单、未弹授权卡且未发起外部 HTTP/MCP 请求**；
  - ④ 自定义连接器工具不触发积分预检与扣减。
- **验证方式**：真机 PG + Redis 集成测试（联动 `@lingshu/billing` 真实账本）。

### AC-09：自定义连接器零 Skill 门槛按需装配与 `connector_load`

**关联**：FR-11, BR-11

- **Given**：员工添加了一个含 8 个工具的自定义连接器（未创建任何 Skill，且未在输入框手动勾选）
- **When**：员工发消息“帮我查一下自建 ERP 昨天的订单”
- **Then**：首轮 Prompt 仅注入该连接器的一行能力目录摘要（不含 8 个完整 Tool Schema）；模型调用 `connector_load` 展开该连接器工具后，在同一轮次内直接成功调用对应查询工具并返回结果。
- **验证方式**：真机集成测试（断言首轮工具定义列表大小与展开后调用链路）。

### AC-10：Skill 2.0 `requiredConnectors` / `requiredTools` 动态联动与旧 Skill 兼容

**关联**：FR-12, FR-C01, BR-11

- **Given**：存在旧版纯文本 Skill S1（无 `requiredConnectors`）与新版 Skill 2.0 S2（声明 `requiredConnectors: ['official_web_search']`）
- **When**：数字员工分别调用 `skill_load(S1)` 与 `skill_load(S2)`
- **Then**：S1 按既有行为正常返回正文不报错；S2 返回正文同时将该连接器下的有效工具动态挂载至当前 Run 可用工具集并可直接调用。
- **验证方式**：真机 PG 集成测试。

### AC-11：沙箱试跑接口隔离性与计费边界

**关联**：FR-13, FR-14

- **Given**：管理员或员工对新建 HTTP-to-MCP / MCP 连接器发起沙箱试跑（含 `dryRun=true` 写工具测试，以及管理端 `PLATFORM_TENANT_ID` 试跑付费工具）
- **When**：调用沙箱试跑接口
- **Then**：返回脱敏耗时、响应预览、裁剪结果与估算积分；`dryRun=true` 时外部写工具被拦截不产生真实外部副作用；管理端试跑不扣商家积分；且不在正式 `agent_sessions` 中产生会话脏数据。
- **验证方式**：真机集成测试。

### AC-12：架构解耦与工程约束门禁

**关联**：NFR-05, NFR-06, BR-12

- **Given**：969 全部代码实现完成
- **When**：运行 `pnpm check:constraints`、TypeScript 类型检查与受影响模块全量测试
- **Then**：`@lingshu/agent-runtime` 零外部 MCP/HTTP/OAuth 协议依赖；无物理外键 DDL；无内存假库；租户隔离静态与运行时守卫全绿通过。
- **验证方式**：CI / 本地脚本静态检查与自动化测试全量通过。

## 待确认事项

无阻塞待确认事项。以下二期扩展已明确排除在本期范围外，后续按需单独立项：
- 对外暴露标准 MCP Server HTTP 端点（反向输出灵枢工具）；
- OAuth 2.1 CIMD 元数据托管端点；
- 对话流自动将自定义连接器高频操作沉淀为租户 Skill。

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-10 | 初版定稿：对齐官方工具 985 计费、三层归属（含个人私有）、四阶段工具治理、三层读/写推断及自定义连接器零 Skill 按需装配 | 全文 |
| 2026-12-10 | 评审修订：落实逾额预校验最前置（① 余额/预算只读预检 → ⑤ Auth Pre-Check → ⑥ HITL → ⑧ 原子 Hold）、正交拆分 `authScope`/`authType`、明确 L3 禁降级与覆写 RBAC 隔离、补充跨连接器工具命名空间（BR-13）、`DENIED`/`EXPIRED` 收敛、无头任务统一 `AUTH_SUSPENDED` + 站内通知、970 双端同域回调及 985 `FLAT_UNIT` 计费口径对齐 | BF-02/03/04, FR-05~13, FR-C02, 第5/6/8/9节 |
