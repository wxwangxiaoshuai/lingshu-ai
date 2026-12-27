# 管理端 Agent 观测与回放全面重构 技术方案

> Feature：916 | 有效需求来源：[PRD](../spec/PRD.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 状态：已确认（设计评审 F-01~F-08 全闭环）

## 需求依据与验收

本方案对应 [PRD](../spec/PRD.md) 中的 FR-01 ~ FR-10、BR-01 ~ BR-04、NFR-01 ~ NFR-02 与 AC-01 ~ AC-05。

## 1. 方案概述

### 1.1 设计目标和设计原则

- **复用优先、零新依赖、零 DDL 迁移**：全量复用后端已产出的观测聚合数据与会话回放数据，以及 `@lingshu/ui` 现有 V4 组件（`ChartTrend`、`SegmentedControl`、`Combobox`、`InlineCallout`、`MetricCapsule`、`Progress`、`DataTable`、`UnderlineTabs`、`Card`、`Surface`、`StatusBadge`、`AlertDialog`）。
- **严格遵守工程与 UI 门禁**：`apps/web-admin` 零原生表单控件、零颜色/字阶/圆角/阴影类（U1–U4）、零 `Drawer`、零裸 ID 替代可读名称、单文件 ≤ 300 行、单函数 ≤ 50 行、零 `any`。
- **后端契约精准收口**：补齐 `AdminTaskGraphStepDto.toolCallId`、`listAdminSessionsPlatform` 的 `toolName` / `hasActiveRun` 与 `hasError` 统一口径，全部使用 `PlatformTx`（`*Platform`）。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph WebAdmin["apps/web-admin/src/pages/agent-observability/"]
        Page["AdminAgentObservabilityPage<br/>3 Tab + 顶部熔断警示条 + URL 状态"]
        Tab1["ObservabilityDashboardTab<br/>KPI + 护航条 + ChartTrend"]
        Rank["AnomalyRankingSection<br/>异常员工/工具双榜 + 双向下钻"]
        Tab2List["SessionReplayListPanel<br/>增强筛选 + toolName 胶囊"]
        Tab2Detail["SessionReplayDetailView<br/>摘要栏 + 5:7 分栏"]
        Conv["SessionConversationView<br/>默认首屏: 对话流还原"]
        Timeline["TaskTimeline<br/>树形时间线 + Progress 耗时条"]
        Inspect["StepInspectorPanel<br/>入参/出参/报错/证据/审批"]
        Sandbox["ForkSandboxPanel<br/>输出对比 + 拦截清单 + 证据差异"]
        Tab3["CircuitBreakerTab<br/>生效列表 + Combobox 租户搜索熔断 + TTL"]
    end

    subgraph Backend["packages/shared, agent-runtime, db, apps/api"]
        Shared["agent-collab.ts<br/>AdminTaskGraphStepDto +toolCallId"]
        Proj["task-graph-projector.ts<br/>透出 e.toolCallId"]
        Routes["admin-agent.routes.ts<br/>+toolName, +hasActiveRun"]
        Repo["agent-session-admin.repo.ts<br/>toolName + hasActiveRun + hasError 对齐"]
    end

    Page --> Tab1 --> Rank
    Page --> Tab2List
    Page --> Tab2Detail
    Page --> Tab3
    Tab2Detail --> Conv
    Tab2Detail --> Timeline
    Tab2Detail --> Inspect
    Tab2Detail --> Sandbox
    Rank -->|员工/工具下钻| Tab2List
    Tab2List --> Routes --> Repo
    Proj --> Shared
```

### 1.3 关键决策

| 决策 | 推荐及理由 | 代价与备选 | 状态 |
|---|---|---|---|
| D1：3 Tab + 顶部熔断警示条 | 运行大盘、会话回放、熔断管控职责正交；任意 Tab 顶部即时可见生效熔断告警 | 备选 2 Tab + 弹窗不便于巡检多条熔断 | 已确认 |
| D2：默认首屏「对话流还原」+ `toolCallId` 精确联动 | 运维最先需要看懂真实对话与报错；透出 `toolCallId`（零迁移）确保同 Turn 多次调同一工具 1:1 定位步骤 | 历史无 `toolCallId` 时回退 `turnId + toolName` | 已确认 |
| D3：URL 参数持久化详情与下钻 | `?tab=replay&sessionId=...&tenantId=...` 刷新不丢失且可分享；兼容旧 `monitoring`/`replay` | 直达详情时仅依赖 `getSessionReplay` 返回元信息 | 已确认 |
| D4：后端 `toolName` / `hasActiveRun` / `hasError` 口径对齐 | 统一工具异常（含 `NEEDS_RECONCILE`）与 Run 异常（含 `ABORTED` 与 `tool_error_count > 0`），避免下钻后列表徽章显示「正常」的矛盾 | 大盘按 `created_at`、列表按 `last_active_at` 的轻微时间窗差异在 MVP 可接受 | 已确认 |
| D5：按租户熔断复用 `Combobox` 远程搜索 | `shouldFilter={false}` + `selectedTenantOption` 合并去重 + `reqSeqRef` 防竞态，彻底告别裸 `tn_xxx` | 复用 `GET /admin/tenants` 依赖 `admin.tenants.manage`（当前 `platform_admin` 已同时具备） | 已确认 |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 跨端契约与后端查询补强

1. **`packages/shared/src/agent-collab.ts`**：`AdminTaskGraphStepDto` 新增 `readonly toolCallId?: string | null`。
2. **`packages/agent-runtime/src/core/task-graph-projector.ts`**：`projectAdminTaskGraph` 构造 `steps` 时补齐 `toolCallId: e.toolCallId ?? null`。
3. **`packages/db/src/repositories/agent-session-admin.repo.ts`**：
   - `AdminAgentSessionListFilter` 新增 `readonly toolName?: string`、`readonly hasActiveRun?: boolean`。
   - `toolName` 非空时：
     - 配合 `hasError: true`：`EXISTS (SELECT 1 FROM agent_ledger_entries l WHERE l.tenant_id = agent_sessions.tenant_id AND l.session_id = agent_sessions.id AND l.entry_kind = 'TOOL_CALL' AND l.tool_name = $toolName AND l.status IN ('FAILED', 'NEEDS_RECONCILE'))`；
     - 否则：`EXISTS (SELECT 1 FROM agent_ledger_entries l WHERE l.tenant_id = agent_sessions.tenant_id AND l.session_id = agent_sessions.id AND l.entry_kind = 'TOOL_CALL' AND l.tool_name = $toolName)`。
   - `hasError: true`（且未指定 `toolName`）时：`EXISTS (SELECT 1 FROM agent_runs r WHERE r.tenant_id = agent_sessions.tenant_id AND r.session_id = agent_sessions.id AND (r.status IN ('FAILED', 'ABORTED') OR (r.turn_end_reason IS NOT NULL AND r.turn_end_reason <> 'COMPLETED') OR r.tool_error_count > 0))`。
   - `hasActiveRun: true` 时：`EXISTS (SELECT 1 FROM agent_turns t WHERE t.tenant_id = agent_sessions.tenant_id AND t.session_id = agent_sessions.id AND t.status IN ('QUEUED', 'RUNNING', 'WAITING', 'PAUSED', 'CANCELLING'))`。
   - 同步更新 `runStats.hasError` 的 `BOOL_OR(...)` 为与上述 `hasError` 相同条件，确保下钻命中与列表徽章一致。
4. **`apps/api/src/modules/agent/admin-agent.routes.ts`**：
   - `AdminSessionsQuerySchema` 新增 `toolName: z.string().trim().min(1).max(128).optional()` 与 `hasActiveRun` 布尔字符串转换，透传至 `listAdminSessions`。

#### 2.1.2 前端 DTO 完整补齐（`apps/web-admin/src/api/agent-observability-api.ts`）

- 补全 `AdminObservabilityResponse.summary`（中止拆解、平均步数、Token 与缓存命中、审批超时与编辑距离）与 `series`（`wastedCredits`、审批序列）。
- 补全 `AdminSessionReplayV2Dto`：`runs` 增加 `presetVersion`/`resumedFromApprovalId`/`ttftMs`/`totalDurationMs`/`wastedCredits`/`errorCode`；增加 `approvals` 与 `events` 数组定义。
- 补全 `AdminForkSandboxResultDto.dryRunIntercepts` 的 `actionType?: string` 与 `args?: unknown`。
- `listSessions` 参数新增 `toolName?: string`、`hasActiveRun?: boolean`。

### 2.2 分模块详细设计

#### 2.2.1 `observability-helpers.ts`
- `resolveAgentDisplay(agentCode, agentName)`：判定是否在 `OFFICIAL_AI_AGENT_CATALOG` 中；未登记时返回 `unregistered: true`、主名「未登记员工」、副行 `agentCode`。
- `formatDurationMs(ms)`、`formatRatePct(num, den)`（零分母返 `'—'`）、`formatRoleLabel(role)`（将 `tenant_owner`/`store_manager`/`store_operator` 映射为中文角色名，严禁裸露英文枚举或内部用户 ID）。
- **`event.type` 精确映射表（`projectConversationItems`）**：
  - `user/message` / `user/steer` → 取 `data.text` + 附件数量角标 `data.fileIds?.length`。
  - `assistant/message` → 取 `data.text`；若文本为空且含 `data.toolCalls`，不渲染空 AI 气泡（交给后续 `tool/call` 胶囊展示避免重复）。
  - `tool/call` → `data.toolName`、`data.toolCallId`、截断摘要 `data.args`；可点击联动右侧「步骤体检」。
  - `tool/result` → `data.toolName`、`data.toolCallId`、取 `data.output`；若 `data.spilledTruncated === true` 展示「载荷过大已省略，可导出 JSONL 查看」。
  - `plugin:lingshu/hitl-suspended` / `hitl-resumed` / `auth-suspended` / `auth-resumed` / `reconcile-required` / `handoff-seed` / `compliance-annotate` → 优先取 `data.summaryText ?? data.summary ?? data.message ?? data.reason`。
  - `turn/error` → 取 `data.message ?? data.error ?? data.errorCode`，红色警示呈现。
  - `a2ui/surface` → 展示轻胶囊「已生成交互卡片」而不裸打 JSON；`turn/start`、`step/start`、`step/end`、`turn/state_changed`、`card/state_updated`、`session/title` 归为技术噪音过滤。

#### 2.2.2 页面与子模块拆分（全部稳控 ≤ 260 行）
- `AdminAgentObservabilityPage.tsx`：3 Tab 主壳层 + 顶部常驻生效熔断警示条 + URL 双向同步。
- `ObservabilityDashboardTab.tsx`：工具栏 + 4 格核心 KPI + 体验质量护航条 + 4 维度 `ChartTrend` 趋势图。
- `AnomalyRankingSection.tsx`：异常数字员工榜 & 异常工具榜（块级分行防粘连、防列截断、员工/工具双向下钻）。
- `SessionReplayListPanel.tsx`：增强筛选（租户/员工/时间窗/含异常/运行中/协同/交接/Trace ID/可清除 `toolName` 胶囊/重置）+ 规范双行表格。
- `SessionReplayDetailView.tsx`：URL 直达恢复 + 顶部摘要栏 + 5:7 分栏协调（默认左侧「对话流还原」，支持切换「执行时间线」）。
- `SessionConversationView.tsx`：对话流还原视图，点击工具胶囊按 `toolCallId`（兜底 `turnId + toolName`）联动右侧步骤体检。
- `TaskTimeline.tsx`：树形执行时间线，使用 `@lingshu/ui` `Progress` 渲染相对耗时占比条（零 U4 违例）。
- `StepInspectorPanel.tsx`：步骤状态、耗时、错误码高亮、格式化脱敏入参/出参、固定证据快照、关联 HITL 审批记录（中文状态与中文角色名）。
- `ForkSandboxPanel.tsx`：证据模式、改写输入、输出对比、写操作拦截清单（含 `actionType`/`args`）、证据差异与固定证据提示。
- `CircuitBreakerTab.tsx`：生效熔断表格 + 发起熔断表单（`Combobox` 设 `shouldFilter={false}` + `selectedTenantOption` 合并去重 + `reqSeqRef` 防竞态 + 可选 TTL）。

### 2.3 本地测试脏数据清理方案

针对本地共享 PG `lingshu_ai` 中残留的 `test_closure_*` 集成测试脏数据，先按 `agent_code LIKE 'test_closure_%'` 锁定目标 `session_id` 集合，在单事务中按依赖序清理：`hitl_approvals`、`agent_handoffs`、`agent_ledger_entries`、`agent_events`、`agent_runs`、`agent_turns`、`agent_thread_states`、`agent_threads`、`agent_sessions`、`agent_presets`，并检查清理 Redis 中 `ls:sys:agent:cb:preset:test_closure_*`；清理前后均打印计数确认零误伤。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| `Combobox` 复用 `GET /admin/tenants` 依赖 `admin.tenants.manage` | 未来细化角色若仅有 `admin.agent.manage` 可能 403 | 失败时 `toast.error` 明确提示权限/错误原因，不静默空列表 | 组件测试验证错误态 |
| `events` 载荷被 Spill 截断或冷归档为空 | 对话流内容不完整 | `spilledTruncated` 给出导出提示；空 `events` 引导切换「执行时间线」 | 单测覆盖 |
| 任一文件超 300 行或触犯 U1–U4 门禁 | `pnpm check:constraints` 失败 | 按 10 个子模块拆分并用 `@lingshu/ui` `Progress` 等原语 | 运行 `pnpm check:constraints` |

## 4. 任务分解

| 任务 | 关联模块 | 变更文件 | 验收条件 |
|---|---|---|---|
| T1 | `shared`, `agent-runtime`, `db`, `api` | `agent-collab.ts`, `task-graph-projector.ts`, `agent-session-admin.repo.ts`, `admin-agent.routes.ts` | `toolCallId` 透出、`toolName`/`hasActiveRun`/`hasError` 精准对齐，真机 PG+Redis 集成测试通过 |
| T2 | `web-admin` | `agent-observability-api.ts`, `observability-helpers.ts` | 完整 DTO 与防御式事件投影纯函数 + 单测 |
| T3 | `web-admin` | `AdminAgentObservabilityPage.tsx`, `ObservabilityDashboardTab.tsx`, `AnomalyRankingSection.tsx`, `CircuitBreakerTab.tsx` | 3 Tab、顶部熔断条、大盘趋势图与双榜下钻、Combobox 租户搜索熔断（AC-01, AC-02, AC-04） |
| T4 | `web-admin` | `SessionReplayListPanel.tsx`, `SessionReplayDetailView.tsx`, `SessionConversationView.tsx`, `TaskTimeline.tsx`, `StepInspectorPanel.tsx`, `ForkSandboxPanel.tsx` | 列表增强、URL 直达、默认对话流还原、时间线/步骤体检/沙箱完整展示（AC-03） |
| T5 | 测试与验收 | `admin-agent-observability.test.tsx`, 后端集成测试, 脏数据清理 | `pnpm check:constraints`、typecheck、单测、真机集成测试、a11y 审计全绿（AC-05） |
