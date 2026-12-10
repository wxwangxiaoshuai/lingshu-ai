# 素材索引 — 969

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|


## 关键发现

- 972 已沉淀 ToolPlane 7步治理管线（Dry-Run/Zod/RBAC/合规/HITL/执行/Spill）、AgentToolGovernanceRegistry 与 McpToolProvider 空挂点；971 已沉淀三层 agent_skills 与 HITL 挂起恢复引擎。
- 架构分层定型：新建独立横向能力中台包 @lingshu/capability-hub（与 @lingshu/model-runtime、@lingshu/kb 平级），位于基础设施之上、Agent Runtime 之下，保持 agent-runtime 零外部协议耦合。
- 采用「专家 · 技能 · 连接器」统一心智范式：将 NATIVE、MCP（Streamable HTTP/SSE，云端禁 stdio）、HTTP-to-MCP（OpenAPI/cURL/表单声明式桥接）及预留 DESKTOP_BRIDGE 全部封装为统一 Connector 载体，向下屏蔽协议，向上归一为 ToolSpec + AgentToolGovernanceSpec。
- 连接器采用“定义层 vs 授权绑定层”分离，支持 4 级认证主体作用域：PLATFORM_SHARED、TENANT_SHARED、USER_DELEGATED（个人态 OAuth 2.1）与 EPHEMERAL。
- 完整遵循 MCP OAuth 2.1 授权规范（RFC 9728 Protected Resource Metadata + RFC 8414 自动发现、强制 PKCE S256、RFC 8707 resource 绑定、支持 Pre-registered/DCR/CIMD、Step-Up 增量授权与 URL-Mode Elicitation），Token 经 AES-256-GCM 加密存库且永不进 LLM Context。
- 运行时授权串联：工具调用触发缺失个人 Token / 401 / insufficient_scope 时，ToolPlane 捕获 AUTH_REQUIRED 并复用 971 Checkpoint 挂起恢复机制（SUSPEND_AUTH），对话流原位下发 A2UI 连接器授权卡，OAuth 回调落库后自动唤醒 Run 重放工具续跑；无头任务置 WAITING_AUTH 并通知。
- Skill 2.0 工具联动：升级 agent_skills 支持声明 requiredConnectors / requiredTools，通过 skill_load 与会话级连接器勾选实现动态按需挂载，规避 Tool Bloat 与 Prompt Cache 抖动。

## 开放问题

- 本期是否同步暴露反向标准 MCP Server HTTP 端点（供外部 Agent 反向调用灵枢工具），还是仅内部直出 ToolSpec（建议 MVP 先内部直出，保留契约）？
- HTTP-to-MCP 响应裁剪采用 JSONPath 白名单还是轻量表达式，以及单次响应体字节上限与超时默认阈值如何设定？
- 与 985 商业化套餐的联动边界：各档位（TRIAL/LITE/PRO/ENTERPRISE）允许创建的自定义连接器配额及官方付费工具 meterKey 范围。
- OAuth 2.1 客户端注册在 MVP 阶段优先覆盖 Pre-registered + RFC 9728/8414 自动发现 + DCR，CIMD 元数据托管域名及回调路径规范需在技术设计中明确。
