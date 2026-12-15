# 总管家唯一对话工作台与数字员工团队收口 技术方案

> Feature：954 | 有效需求来源：[PRD](../spec/PRD.md)（2026-12-15 终版） | 评审修订：[design_review.md](../review/design_review.md)（P0-1、P1-1~P1-5、P2-1~P2-2 已合入） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main @ 4efaf4a` | 状态：待复评

[返回需求简报](../BRIEF.md)

## 需求依据与验收

本方案严格对齐唯一需求真源 [PRD](../spec/PRD.md) 的全部功能需求（FR-01 ~ FR-07）、业务规则（BR-01 ~ BR-06）、非功能要求（NFR-01 ~ NFR-03）、最终文案（COPY-01 ~ COPY-06）与验收标准（AC-01 ~ AC-08）：

- **工作台纯化（FR-01、FR-05、FR-06 / AC-01、AC-05、AC-06）**：`/workbench` 固定绑定 `orchestrator`（AI 经营总管家），忽略并清理旧 `agentCode` 参数；会话列表/搜索/状态筛选/执行脉搏仅归属总管家；无效或非总管家 `sessionId` 停留在总管家空态并提示「找不到这条对话」；`skillCode` 与 `approvalId` 保持原有行为；旧 `session` 参数不识别。
- **团队页后端驱动收口与管理端配置闭环（FR-02、FR-07 / AC-02、AC-07 + P0-1）**：`GET /api/v1/merchant/agent/presets` 返回全部启用中数字员工、真实三态编制准入（`INCLUDED` / `TEMP_HIRE_ALLOWED` / `DENIED`，冻结态亦按套餐编制计算而不误标全员未包含）、声明式 `interactionMode`（`orchestrator_hub` / `orchestrator_delegated` / 预留 `dedicated_workspace`）、`delegationPrompt` 与可选 `workspaceEntry`。前端零硬编码（删除 `OFFICIAL_AI_AGENT_CATALOG` 静态兜底与 `agentCode === 'orchestrator'` 分支），修复未包含员工误标，并按 `billing.view` 权限分流「了解升级」与「联系管理员升级」。同步补齐管理端 `POST/PATCH /api/v1/admin/agent/presets` 与 `web-admin` `AgentProfileModal` 对 3 个配置字段的读写、联动校验与唯一总管家不变量保护，避免出现「有库表字段、无管理入口」的半成品。
- **预填引导跳转（FR-03 / AC-03）**：点击可用专项员工「让总管家安排」通过一次性路由导航状态（`location.state`）携带后端引导语跳入 `/workbench`，切到新对话空态、写入新对话草稿并聚焦末尾（不自动发送、不扣次），消费后立即清空状态避免刷新覆盖；冻结/只读态沿用既有禁用拦截。
- **交接单与审批零报错闭环（FR-04 / AC-04）**：交接卡与交接详情居中弹窗移除「前往目标会话」及 `/workbench?session=` 链接，并在交接详情弹窗补齐 `outcome` 回传结果展示；审批视图由后端批量溯源可访问的总管家主会话 `workbenchSessionId`，有则展示「前往原会话」，无则隐藏并支持弹窗内直接拍板。
- **不做范围**：不新建 `/agents/:agentCode/chat` 换皮独立聊天页；不实现模拟面试台/专属工作室 UI；不改动按次雇佣计价、技能归属、管理端会话回放与桌面端。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **MVP 最小闭环与 SSOT 复用**：复用现有 `agent_presets`、`agent_sessions`、`hitl_approvals` 表与 `AgentCollabStage` / `AgentTeamCard` / `HandoffReceiptCard` / `HandoffDetailModal` / `ApprovalDetailModal` 组件；所有新增枚举与跨端 DTO 收口至 `packages/shared`，`apps/*` 零重复定义。
2. **数据驱动、前端零硬编码**：员工名录、三态准入、交互模式与默认引导语统一由后端接口返回；`agent_presets` 表新增 3 个轻量字段（`interaction_mode`、`delegation_prompt`、`workspace_entry`），避免在后端或前端散落 `agentCode` 白名单。
3. **纵深隔离与零死链**：工作台会话隔离同时落于数据库查询过滤（`listVisible` 按 `agentCode` 过滤）、后端单会话鉴权（`requireReadableSession` 拦截非总管家会话并返回 404「找不到这条对话」）、路由入参收口（`POST /agent/sessions` 固定 `orchestrator`）与前端防呆；审批中心后端批量溯源总管家父会话（零 N+1）。
4. **UI 规范与双 UI 门禁**：严格对照 `.agents/skills/lingshu-ui-ux/SKILL.md` 与 `docs/design/lingshu-design-v4.html`——零紫色、无硬编码 Hex、`apps/*` 仅写布局类（门禁 U4）、零原生表单控件、零抽屉（交接/审批全居中 `Modal`）、卡片动作仍限于五类契约；实现阶段纳入 `web-design-guidelines` 离线逐行审计（AC-08）。

### 1.2 整体架构

本次改动为跨 6 个工作区包的垂直收口（无新服务、无新基础设施）：

```mermaid
flowchart LR
  subgraph Shared["packages/shared (SSOT)"]
    S1["AgentInteractionMode / MerchantAgentTeamItemDto / AgentPresetDraft&ListItem"]
    S2["HitlApprovalViewDto (+workbenchSessionId)"]
  end

  subgraph DB["packages/db"]
    D1["0032 迁移: agent_presets 增 3 列 + CHECK 约束"]
    D2["agentPresetRepository (+3 字段 CRUD) / agentSessionRepository (agentCode + findByIds)"]
  end

  subgraph API["apps/api + packages/agent-runtime"]
    A1["GET /merchant/agent/presets 全量编制三态 + 交互模式"]
    A2["/merchant/agent/sessions* 路由与 Service 双层锁定 orchestrator"]
    A3["GET /merchant/agent/approvals* 批量溯源 / 交接事件三处置 canOpenTarget=false"]
    A4["POST/PATCH /admin/agent/presets 3 字段 CRUD + 唯一总管家不变量校验"]
  end

  subgraph AdminUI["apps/web-admin"]
    AD1["AgentProfileModal 交互模式 / 引导语 / 专属入口联动配置"]
    AD2["画廊 AiTeamSection 适配 onAction + unavailable 状态矩阵"]
  end

  subgraph MerchantUI["packages/ui + apps/web-merchant"]
    U1["AgentTeamCard 三态 + 声明式动作 / HandoffReceiptCard 移除跳转"]
    U2["AgentsPresetsTab 零硬编码 + 错误态不叠加空态 + 权限分流"]
    U3["WorkbenchPage 固定总管家 + 一次性预填 + HandoffDetailModal 闭环"]
    U4["ApprovalDetailModal 按 workbenchSessionId 条件回跳"]
  end

  Shared --> DB --> API
  API --> AdminUI
  API --> MerchantUI
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
| ---- | ---------- | ---------- | -------- | ---- |
| 交互模式与引导语存储及管理端闭环 | 在 `agent_presets` 表新增 `interaction_mode`（加 `CHECK` 约束）、`delegation_prompt`、`workspace_entry` 3 列，官方 Seed 写入初始值，未配置引导语时后端用 `帮我安排{name}处理这项任务：` 兜底；**同步补齐管理端 `POST/PATCH /admin/agent/presets`、唯一 `orchestrator_hub` 不变量校验与 `web-admin` `AgentProfileModal` 表单** | 需 1 个轻量增量 SQL 迁移（`0032`）与管理端基础档案表单扩展；确保自定义员工与未来 `dedicated_workspace` 可视化配置全链路闭环 | 已按 P0-1 补齐（待复评） | [§2.1.1](#211-数据结构设计)、[§2.3.5](#235-管理端数字员工-3-字段配置闭环appsapi--appsweb-admin) |
| 团队名录冻结态准入语义 | `listVisiblePresetsForMerchant` 构造 `ent` 时固定传 `canExecuteActiveAiTasks: true` 以计算**套餐编制准入态**（区分 `INCLUDED` / `TEMP_HIRE_ALLOWED` / `DENIED`）；冻结态执行拦截继续由 `createSession` / `sendMessage` 与工作台既有禁用门禁兜底 | 避免冻结/试用非活跃租户在团队页把全员误标为「未包含 + 了解升级」并破坏 AC-03 | 已按 P1-1 修正（待复评） | [§2.3.1](#231-团队名录服务appsapisrcmodulesagentagent-presetservicets) |
| 非总管家会话访问拦截口径 | 路由层与 `agent-session.service.ts` 的 `createSession` 双层移除 `agentCode` 并锁定 `orchestrator`；`requireReadableSession` 拦截 `row.agentCode !== 'orchestrator'` 抛出 404「找不到这条对话」；前端 `selectSession` 捕获 404/403 直接调用 `startNewSession()` 重置状态再提示「找不到这条对话」 | 前后端双保险，防止内部调用绕过与前端草稿槽位错位（NFR-03） | 已按 P1-5 修正（待复评） | [§2.3.2](#232-工作台总管家隔离appsapi--packagesdb) |
| 审批单总管家会话溯源策略 | 在 `agent-hitl.service.ts` 通过至多 2 次批量 `agentSessionRepository.findByIds` 查询（原会话 → `rootSessionId`/`parentSessionId`）并经 `canReadAgentSession` 校验后输出 `workbenchSessionId: SessionId \| null` | 零 N+1 查询，复用已有 `parentSessionId`/`rootSessionId` 列，无需新增表或索引；备选逐条递归查表会引发 N+1 | 推荐方案（待复评） | [§2.3.3](#233-交接单与审批中心零报错闭环appsapi--packagesagent-runtime--packagesui--appsweb-merchant) |
| 引导语传递载体 | 通过 React Router 一次性导航状态 `navigate('/workbench', { state: { prefillPrompt } })` 传递，消费后立即 `navigate(pathname + search, { replace: true, state: null })` | 不污染 URL、刷新不重填；备选 URL query 参数会在刷新/分享链接时重复覆盖草稿 | 已在 PRD 确认（FR-03） | [§2.3.4](#234-前端团队页与工作台收口packagesui--appsweb-merchant) |
| 交接卡历史数据兼容 | `HandoffReceiptCardPropsSchema`（`.strict()`）保留 `targetSessionId`/`canOpenTarget` 为可选字段以兼容已落库的历史 A2UI 事件；UI 组件与 Modal 彻底移除「前往目标会话」按钮，后端新建回执卡、`dispatchApprovedHandoffInTx` 状态更新与 `getHandoffView` 三处统一置 `canOpenTarget: false` | 避免历史会话回放触发 Zod strict 校验失败，同时杜绝审批后派发交接事件漏写 `canOpenTarget: true` | 已按 P1-4 修正（待复评） | [§2.3.3](#233-交接单与审批中心零报错闭环appsapi--packagesagent-runtime--packagesui--appsweb-merchant) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

1. **数据库迁移：`packages/db/migrations/0032_agent_preset_interaction_mode.sql`**（零物理外键，强制表/列中文 `COMMENT`）：
   - `agent_presets` 表新增 3 列：
     - `interaction_mode TEXT NOT NULL DEFAULT 'orchestrator_delegated'`：`COMMENT '商家端交互模式：orchestrator_hub-总管家主入口, orchestrator_delegated-由总管家调度, dedicated_workspace-岗位专属空间'`，并附加表级值域约束 `CONSTRAINT chk_agent_presets_interaction_mode CHECK (interaction_mode IN ('orchestrator_hub', 'orchestrator_delegated', 'dedicated_workspace'))`（P2-1）；
     - `delegation_prompt TEXT`：`COMMENT '商家端点击让总管家安排时预填的默认引导语（为空时由服务端按员工名生成兜底引导语）'`；
     - `workspace_entry JSONB`：`COMMENT '岗位专属空间入口元数据（JSON：routePath、actionLabel），仅 dedicated_workspace 模式使用'`。
   - 数据回填：
     - 将 `agent_code = 'orchestrator'` 的存量记录更新为 `interaction_mode = 'orchestrator_hub'`、`delegation_prompt = NULL`、`workspace_entry = NULL`；
     - 为其余 10 位官方员工回填 PRD `COPY-06` 定义的默认 `delegation_prompt`（仅当 `delegation_prompt IS NULL` 时更新，不覆盖人工编辑）。
   - `packages/db/src/schema/agent.ts` 同步映射上述 3 列；`packages/db/src/repositories/agent-preset.repo.ts` 扩展 `CreateAgentPresetInput`、`createPresetPlatform` 与 `updatePresetPlatform` 支持写入 3 列；`packages/db/src/seeds/agent-presets.seed.ts` 同步传入 `interactionMode` 与 `delegationPrompt` 字段。

2. **共享契约：`packages/shared/src/agent-preset.ts` & `packages/shared/src/hitl-handoff.ts`**：
   - 新增 `AGENT_INTERACTION_MODES`、`AgentInteractionModeSchema`、`AgentInteractionMode`；
   - 新增 `MERCHANT_AGENT_ACCESS_DECISIONS`（`'INCLUDED' | 'TEMP_HIRE_ALLOWED' | 'DENIED'`）、`MerchantAgentAccessDecision`；
   - 新增 `AgentWorkspaceEntrySchema` / `AgentWorkspaceEntry`（校验 `routePath` 必须以 `/` 开头且非 `//`，阻断外链或协议注入）；
   - 新增 `MerchantAgentTeamItemDto`（作为 `GET /api/v1/merchant/agent/presets` 响应项 SSOT，替代 `apps/web-merchant/src/api/agent-api.ts` 中含废弃 `locked` 字段的本地 `AgentPresetItemDto`）；
   - **管理端 DTO 扩展（P0-1）**：`AgentPresetDraft` 与 `AgentPresetListItem` 均扩展 `interactionMode?: AgentInteractionMode`、`delegationPrompt?: string | null`、`workspaceEntry?: AgentWorkspaceEntry | null`；
   - 新增 `OFFICIAL_AGENT_DELEGATION_PROMPTS` 与纯函数 `buildDefaultDelegationPrompt(agentCode, agentName)`（供后端 Seed 与兜底复用）；
   - `HitlApprovalViewDto` 新增 `readonly workbenchSessionId: SessionId | null;`。

#### 2.1.2 数据流设计

**主链路 1：团队页点击「让总管家安排」→ 工作台一次性预填**

```mermaid
sequenceDiagram
  participant U as 商家成员
  participant Team as AgentsPresetsTab (/agents)
  participant API as GET /merchant/agent/presets
  participant WB as WorkbenchPage (/workbench)

  Team->>API: 加载全量启用员工
  API-->>Team: items[{accessDecision, interactionMode, delegationPrompt, workspaceEntry}]
  U->>Team: 点击可用专项员工「让总管家安排」
  Team->>WB: navigate('/workbench', { state: { prefillPrompt } })
  WB->>WB: 校验非空字符串 -> 切新对话空态 -> 写入 '__new__' 草稿 -> 聚焦末尾
  WB->>WB: navigate(pathname+search, { replace: true, state: null }) 清理一次性状态
  Note over U,WB: 不自动发送、不产生按次雇佣扣次；冻结/只读态保持禁用提示
```

**主链路 2：审批中心溯源总管家主会话（零死链）**

```mermaid
flowchart TD
  A["审批单 approval.sessionId"] --> B["批量查 agentSessions (findByIds)"]
  B --> C{"原会话 agentCode === 'orchestrator'<br/>且当前人可读?"}
  C -->|是| D["workbenchSessionId = approval.sessionId"]
  C -->|否| E{"存在 rootSessionId 或 parentSessionId?"}
  E -->|是| F["批量查祖先会话 (findByIds)"]
  F --> G{"root/parent 为 orchestrator<br/>且当前人可读?"}
  G -->|是| H["workbenchSessionId = 命中的总管家会话 ID"]
  G -->|否| I["workbenchSessionId = null"]
  E -->|否| I
  D & H --> J["弹窗展示「前往原会话」-> /workbench?sessionId=...&approvalId=..."]
  I --> K["弹窗隐藏「前往原会话」，直接弹窗内拍板"]
```

**失败与边界路径**：
- `GET /merchant/agent/presets` 失败 → `AgentsWorkspacePage` 不再静默 `.catch` 返回空数组，展示 `InlineCallout(tone="error")` 与「重试」按钮；返回空数组 → 展示 `EmptyState`（绝不回退 `OFFICIAL_AI_AGENT_CATALOG`）。
- `/workbench?agentCode=acquisition` → 忽略 `agentCode`，`replace: true` 清理地址栏参数，身份保持 `orchestrator`。
- `/workbench?sessionId=<非总管家或不存在ID>` → 后端 `requireReadableSession` 返回 404「找不到这条对话」，前端清理 URL `sessionId`、停留在总管家空态并弹出 `toast.error('找不到这条对话')`。
- `/workbench?session=<旧参数>` → 前端只读 `sessionId`，完全忽略 `session`。

#### 2.1.3 接口设计

| 接口 / 契约 | 变更类型 | 输入 / 输出变化 | 权限与约束 |
| ----------- | -------- | --------------- | ---------- |
| `GET /api/v1/merchant/agent/presets` | 响应扩展 | 返回全部 `status = 'ACTIVE'` 且已发布（`publishedVersion !== null`）的员工，**不再过滤 `DENIED`**；固定以 `canExecuteActiveAiTasks: true` 计算套餐编制三态（P1-1）；每项结构对齐 `MerchantAgentTeamItemDto`（含 `accessDecision`、`interactionMode`、`delegationPrompt`、`workspaceEntry`，不透出内部 `reasonCode`） | `workspace.chat`（`allowFrozenReadonly: true`） |
| `GET /api/v1/merchant/agent/sessions` | 过滤收口 | 固定向 `agentSessionRepository.listVisible` 传入 `agentCode: 'orchestrator'` | `workspace.chat`（`allowFrozenReadonly: true`），租户 + 可见范围过滤不变 |
| `POST /api/v1/merchant/agent/sessions` | 入参收口 | 路由层与 Service 层双层移除 `agentCode` 入参，固定以 `'orchestrator'` 创建会话（P1-5） | `workspace.chat` |
| `GET /api/v1/merchant/agent/sessions/:sessionId`（及 `/messages`、`/stream`、`PATCH`、`archive`、`unarchive`、`DELETE`、`POST /messages`） | 隔离收口 | 统一经 `requireReadableSession` 校验：非 `orchestrator` 会话返回 `404 AGENT_SESSION_NOT_FOUND`（「找不到这条对话」） | `workspace.chat` + 租户与可见性校验 |
| `GET /api/v1/merchant/agent/approvals` & `GET /api/v1/merchant/agent/approvals/:approvalId` | 响应扩展 | `HitlApprovalViewDto` 新增 `workbenchSessionId: SessionId \| null`（后端批量溯源并校验当前用户可读性） | `workspace.chat`（`allowFrozenReadonly: true`） |
| `GET /api/v1/admin/agent/presets` & `GET /api/v1/admin/agent/presets/:agentCode` | 响应扩展 | 列表与详情 `AgentPresetListItem` 自动透出 `interactionMode`、`delegationPrompt`、`workspaceEntry`（P0-1） | `admin.agent.read` |
| `POST /api/v1/admin/agent/presets` & `PATCH /api/v1/admin/agent/presets/:agentCode` | 入参扩展与不变量校验 | 支持读写 `interactionMode`、`delegationPrompt`、`workspaceEntry`；强制校验唯一 `orchestrator_hub`、受保护总管家防误改与按模式互斥规范化（P0-1） | `admin.agent.manage` |

### 2.3 分模块详细设计

#### 2.3.1 团队名录服务（`apps/api/src/modules/agent/agent-preset.service.ts`）

- 改造 `listVisiblePresetsForMerchant(ctx)`：
  1. 保留现有并行查询（`agentPresetRepository.listPresetsPlatform(tx, { status: 'ACTIVE' })` + `loadPlanAgentPolicy(deps.db, planCode)`）；
  2. **冻结态编制准入修正（P1-1）**：构造 `ent` 时固定传 `canExecuteActiveAiTasks: true`，使 `checkAgentAccess` 专注计算当前套餐对各员工的**编制准入态**（`INCLUDED` / `TEMP_HIRE_ALLOWED` / `DENIED`），避免冻结/试用非活跃租户把全员误标为「未包含 + 了解升级」并阻断「让总管家安排」触发工作台冻结拦截（冻结态执行阻断继续由 `createSession` / `sendMessage` 与工作台既有禁用门禁兜底）；
  3. 移除 `if (access.decision === 'DENIED') continue;`；
  4. 仅过滤 `p.publishedVersion === null`（未正式发布的草稿员工不向商家展示）；
  5. 输出三态 `accessDecision`（不透出内部 `access.reasonCode`）；
  6. 透出 `interactionMode`、`delegationPrompt`（当 `interactionMode === 'orchestrator_delegated'` 时优先取 `p.delegationPrompt`，为空则调用 `buildDefaultDelegationPrompt(p.agentCode, p.name)`；`orchestrator_hub` 与 `dedicated_workspace` 返回 `null`）与 `workspaceEntry`（经 `AgentWorkspaceEntrySchema.safeParse` 兜底校验，非法或非 `dedicated_workspace` 时降级 `null`）。
- 排序保持 `orchestrator_hub` 置顶友好，原有 `isOfficial DESC, createdAt ASC` 排序不变。

#### 2.3.2 工作台总管家隔离（`apps/api` + `packages/db`）

- `packages/db/src/repositories/agent-session-visibility.ts`：`ListVisibleAgentSessionsFilter` 新增 `readonly agentCode?: string;`。
- `packages/db/src/repositories/agent-session.repo.ts`：
  - `listVisible`：若 `filter.agentCode` 存在，追加 `eq(agentSessions.agentCode, filter.agentCode)`；
  - 新增批量查询方法 `findByIds(tx: TenantTx, tenantId: TenantId, sessionIds: readonly SessionId[]): Promise<AgentSessionRow[]>`（使用 `createTenantScope(tx, tenantId)` + `inArray(agentSessions.id, uniqueIds)` + `isNull(agentSessions.deletedAt)`，供审批批量溯源复用）。
- `apps/api/src/modules/agent/merchant-agent.routes.ts`：
  - `CreateSessionBodySchema` 移除 `agentCode` 字段，调用 `createSession` 时不再透传 `agentCode`。
- `apps/api/src/modules/agent/agent-session.service.ts`：
  - **Service 签名收口（P1-5）**：`createSession` 同步移除 `agentCode` 入参并固定使用 `const agentCode = AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE`，防止内部调用或测试绕过路由约束（同步更新 `agent-hardening.test.ts` 等受影响测试）；
  - `listSessions`：向 `agentSessionRepository.listVisible` 固定传 `agentCode: AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE`；
  - `requireReadableSession`：当 `!row || row.agentCode !== AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE` 时抛 `404 AGENT_SESSION_NOT_FOUND`（消息「找不到这条对话」）。

#### 2.3.3 交接单与审批中心零报错闭环（`apps/api` + `packages/agent-runtime` + `packages/ui` + `apps/web-merchant`）

- **审批中心后端溯源（`apps/api/src/modules/agent/agent-hitl.service.ts` & `agent-projection.helpers.ts`）**：
  - 新增批量辅助函数 `resolveApprovalWorkbenchSessionIds(tx, ctx, sessionIds)`：
    1. 第 1 次批量查询 `agentSessionRepository.findByIds(tx, ctx.tenantId, uniqueSessionIds)`；
    2. 对非 `orchestrator` 的会话收集其 `rootSessionId` 与 `parentSessionId`，若非空则执行第 2 次批量查询 `findByIds`；
    3. 逐条按优先级 `原会话 → rootSession → parentSession` 命中首个满足 `agentCode === 'orchestrator' && canReadAgentSession(s, actor)` 的会话，否则映射为 `null`。
  - `listApprovals` 与 `getApproval` 均在既有 `withTenantTransaction` 内调用上述函数，结果传入 `toHitlApprovalViewDto` 填充 `workbenchSessionId`。
- **审批详情弹窗（`apps/web-merchant/src/pages/approvals/ApprovalDetailModal.tsx`）**：
  - 仅当 `approval.workbenchSessionId` 非空时渲染「前往原会话」按钮，跳转 `/workbench?sessionId=${encodeURIComponent(approval.workbenchSessionId)}&approvalId=${encodeURIComponent(approval.id)}`；为空时隐藏按钮，不触发死链。
- **交接卡与交接详情弹窗**：
  - `packages/agent-runtime/src/adapters/agent-handoff.service.ts`：**三处统一置 `canOpenTarget: false`（P1-4）**：① 新建回执卡（`#L110`）、② 审批通过派发交接时写入的 `card/state_updated` 事件（`dispatchApprovedHandoffInTx`，`#L591`）、③ `getHandoffView`（`#L655`）；
  - `packages/ui/src/ai/handoff-receipt-card.tsx`：移除「前往目标会话」`LiquidActionButton`，仅保留「查看交接单」；
  - `apps/web-merchant/src/pages/workbench/CollabInspectModals.tsx`：`HandoffDetailModal` 移除 `onOpenTargetSession` 属性与「前往目标会话」按钮，新增 `detail.outcome`（回传结果摘要与完成时间）展示区；
  - `apps/web-merchant/src/pages/WorkbenchPage.tsx`：移除传入 `HandoffDetailModal` 的 `onOpenTargetSession`。

#### 2.3.4 前端团队页与工作台收口（`packages/ui` + `apps/web-merchant` + `apps/web-admin` 画廊）

- **共享组件 `packages/ui/src/ai/agent-team-card.tsx` & `packages/ui/src/ai/digital-team.css`**：
  - `AgentTeamCardProps` 扩展为：
    - `availability: 'ready' | 'metered' | 'unavailable'`（对应文案：「随时待命」/「按次雇佣」/「未包含」）；
    - `actionLabel?: string`（默认 `'让总管家安排'`）；
    - `actionAriaLabel?: string`（默认 `${actionLabel}${name}`）；
    - `onAction?: () => void`（仅提供时渲染 `Button(variant="secondary", size="sm")`）；
    - `staticHint?: string`（无 `onAction` 时展示静态提示，如「联系管理员升级」）。
  - `digital-team.css` 新增 `.team-status.is-unavailable`（文字 `var(--color-content-muted)`，状态圆点 `::before` 改用 `tokens.css` 已有语义变量 `var(--color-content-disabled)`，零紫色、零 Hex，修正 P1-2）与 `.team-member-hint`。
  - **管理端画廊同步适配（P1-2）**：`apps/web-admin/src/gallery/sections/AiTeamSection.tsx` 同步将 `AgentTeamCard` 迁移为 `onAction`，并补充 `availability="unavailable"` 展示态，满足 UI 门禁 U5 状态矩阵且确保 `web-admin` 类型检查/构建通过。
- **团队页 `AgentsWorkspacePage.tsx` + `AgentsPresetsTab.tsx`**：
  - `AgentsWorkspacePage.tsx` 移除 `listPresets().catch(...)` 吞错逻辑，计算 `canViewBilling = Boolean(user && hasPermission(user.role, 'billing.view'))` 并传入 `AgentsPresetsTab`；**错误态与空态互斥（P1-3）**：当 `activeTab === 'agents'` 且 `errorMsg` 存在且 `presets.length === 0` 时，仅渲染错误 `InlineCallout` 与「重试」按钮，不再叠加渲染 `AgentsPresetsTab` 的「暂无可用数字员工」空态。
  - `AgentsPresetsTab.tsx` 彻底移除 `OFFICIAL_AI_AGENT_CATALOG` 与废弃字段 `locked` / `roleSummary` 依赖（P1-3）：
    - `allIncluded` 改为 `specialistAgents.length > 0 && specialistAgents.every((a) => a.accessDecision === 'INCLUDED')`；
    - 总管家 `availability` 改为 `orchestrator.accessDecision === 'TEMP_HIRE_ALLOWED' ? 'metered' : 'ready'`；
    - 总管家简介改用 `orchestrator.description` 兜底默认文案；
    - 通过纯函数 `resolveTeamCardAction(agent, canViewBilling)` 将后端下发的 `MerchantAgentTeamItemDto` 声明式映射为卡片状态与动作（支持 `orchestrator_hub` / `orchestrator_delegated` / `dedicated_workspace`）；总管家舞台主按钮改为「进入工作台」（`variant="primary"`）直达 `/workbench`。
- **工作台 `WorkbenchPage.tsx` + `useWorkbenchController.ts` + `WorkbenchComposer.tsx`**：
  - `WorkbenchPage.tsx`：
    - 固定 `activeAgentCode = 'orchestrator'`、`agentLabel = 'AI 经营总管家'`；
    - `useEffect` 检测并清理 URL 中残留的 `agentCode` 参数（`replace: true`）；
    - 消费 `location.state?.prefillPrompt`（一次性导航状态）：调用 `ctrl.applyDelegationPrefill(prompt)` 切回新对话空态、写入 `'__new__'` 草稿、递增 `focusEndToken` 触发输入框聚焦末尾（冻结/只读态下输入框保持 disabled 不强行聚焦），并立即 `navigate(location.pathname + location.search, { replace: true, state: null })`；
    - 顶上执行脉搏 `canvasPulseItems` 筛选 `s.agentCode === 'orchestrator' && s.hasActiveRun && s.id !== ctrl.activeSession?.id`，并在 `useMemo` 依赖数组补入 `ctrl.activeSession?.id`（P2-2）；
    - 单店副标题经 `buildSessionListSubtitle` 自动隐藏与 `pageAgentLabel` 相同的「AI 经营总管家」。
  - `useWorkbenchController.ts`：
    - 移除 `initialAgentCode` 参数，`createSession` 不传 `agentCode`；
    - **404/403 状态完整重置（P1-5）**：`selectSession` 捕获 404/403 或非 `orchestrator` 会话时直接调用 `startNewSession()`（统一重置 `activeSessionIdRef`、`activeSession`、URL `sessionId` 并恢复 `'__new__'` 草稿槽位），再弹出 `toast.error('找不到这条对话')`；
    - 新增 `applyDelegationPrefill(prompt: string)`。
  - `packages/ui/src/ai/ai-chat-composer.tsx` + `WorkbenchComposer.tsx`：`AiChatComposerHandle` 新增 `focusEnd()`（将光标移至文本末尾并聚焦），`WorkbenchComposer` 接收 `focusEndToken?: number` 并在未禁用时触发。

#### 2.3.5 管理端数字员工 3 字段配置闭环（`apps/api` + `apps/web-admin`）（P0-1）

- **后端路由与参数校验（`apps/api/src/modules/agent/admin-agent.routes.ts`）**：
  - `CreatePresetBodySchema` 与 `UpdatePresetBodySchema` 同步扩展：
    - `interactionMode: AgentInteractionModeSchema.optional()`
    - `delegationPrompt: z.string().trim().max(500).nullable().optional()`
    - `workspaceEntry: AgentWorkspaceEntrySchema.nullable().optional()`
- **后端服务不变量校验（`apps/api/src/modules/agent/agent-preset.service.ts`）**：
  - 新增纯函数 `normalizeAndValidatePresetInteractionConfig(target, patch)`，在 `createPreset` 与 `updatePreset`（更新前先 `findByCodePlatform` 读取现有记录合并终态，不存在抛 404）中强制校验：
    1. **总管家唯一性与防误改**：若目标为受保护总管家（`isProtected || agentCode === AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE`），`interactionMode` 锁定为 `'orchestrator_hub'`，试图修改为其他模式时抛 `422 AGENT_PRESET_PROTECTED`；非总管家试图创建或修改为 `'orchestrator_hub'` 时抛 `422 AGENT_PRESET_INVALID`（「仅系统总管家可使用总管家主入口模式」），确保总管家舞台全系统唯一；
    2. **`orchestrator_delegated` 规范化**：允许配置 `delegationPrompt`（空串标准化为 `null`，留空时由商家端自动按员工名称兜底），并自动清空 `workspaceEntry = null`；
    3. **`dedicated_workspace` 必填校验与规范化**：必须提供合法 `workspaceEntry`（`routePath` 站内相对路径 + `actionLabel`），缺失时抛 `422 AGENT_PRESET_INVALID`（「岗位专属空间模式必须配置入口路由与按钮文案」），并自动清空 `delegationPrompt = null`；
    4. 审计日志 `afterSnapshot` 记录标准化后的实际写入字段。
- **管理端 API 客户端（`apps/web-admin/src/api/capability-api.ts`）**：
  - `createPreset` 复用扩展后的 `AgentPresetDraft`；`updatePreset` 入参补齐 `interactionMode`、`delegationPrompt`、`workspaceEntry`。
- **管理端基础档案弹窗（`apps/web-admin/src/pages/agents/detail/AgentProfileModal.tsx`）**：
  - 在现有居中大弹窗（`Modal(size="lg")`）内补齐「商家端交互配置」分组（严格零原生控件、零紫色、零抽屉）：
    - **受保护总管家**（`mode === 'edit' && (preset.isProtected || preset.agentCode === 'orchestrator')`）：以只读说明展示「总管家主入口（商家端唯一日常对话工作台）」，不开放修改；
    - **其他数字员工**（新建默认 `orchestrator_delegated`，编辑回填 `preset.interactionMode`）：
      - `SelectInput` 选择交互模式：`orchestrator_delegated`（由总管家调度） / `dedicated_workspace`（岗位专属空间）；
      - 当选择 `orchestrator_delegated` 时：展示 `Textarea`「默认引导语（选填，最多 500 字）」，留空提示「留空时将自动生成：帮我安排{名称}处理这项任务：」；
      - 当选择 `dedicated_workspace` 时：展示两个 `TextInput`：「专属空间路由 *」（如 `/agents/copy-studio`，提交前校验以 `/` 开头且非 `//`）与「入口按钮文案 *」（如「打开工作室」，1~32 字）；
    - 提交时按当前模式自动规范化：切到 `orchestrator_delegated` 传 `workspaceEntry: null`，切到 `dedicated_workspace` 传 `delegationPrompt: null`，保持前后端契约一致。

---

### 2.4 供评审的代码设计（for review check）

> 以下代码均为**设计示意（未写入生产源码、未运行测试）**，用于评审关键类型契约、不变量与分支质量。

#### 1. 共享契约与兜底引导语（拟新增于 `packages/shared/src/agent-preset.ts`）

```ts
export const AGENT_INTERACTION_MODES = [
  'orchestrator_hub',
  'orchestrator_delegated',
  'dedicated_workspace',
] as const;
export const AgentInteractionModeSchema = z.enum(AGENT_INTERACTION_MODES);
export type AgentInteractionMode = z.infer<typeof AgentInteractionModeSchema>;

export const MERCHANT_AGENT_ACCESS_DECISIONS = [
  'INCLUDED',
  'TEMP_HIRE_ALLOWED',
  'DENIED',
] as const;
export type MerchantAgentAccessDecision = (typeof MERCHANT_AGENT_ACCESS_DECISIONS)[number];

export const AgentWorkspaceEntrySchema = z.object({
  routePath: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((p) => p.startsWith('/') && !p.startsWith('//'), '专属空间路由必须为站内相对路径'),
  actionLabel: z.string().trim().min(1).max(32),
});
export type AgentWorkspaceEntry = z.infer<typeof AgentWorkspaceEntrySchema>;

/** 商家端数字员工团队名录项 DTO（GET /api/v1/merchant/agent/presets 唯一契约） */
export interface MerchantAgentTeamItemDto {
  readonly agentCode: string;
  readonly name: string;
  readonly icon?: string | null;
  readonly description: string;
  readonly category: string;
  readonly accessDecision: MerchantAgentAccessDecision;
  readonly interactionMode: AgentInteractionMode;
  readonly delegationPrompt: string | null;
  readonly workspaceEntry: AgentWorkspaceEntry | null;
}

export function buildDefaultDelegationPrompt(agentCode: string, agentName: string): string {
  const official = OFFICIAL_AGENT_DELEGATION_PROMPTS[agentCode as OfficialAiAgentCode];
  if (official) return official;
  return `帮我安排${agentName}处理这项任务：`;
}
```

- **审查重点**：`routePath` 增加 `!p.startsWith('//')` 防开放重定向；`MerchantAgentTeamItemDto` 不含 `locked` 与内部 `reasonCode`（BR-03、BR-05）。

#### 2. 审批单总管家会话批量溯源（拟新增于 `apps/api/src/modules/agent/agent-projection.helpers.ts`）

```ts
/**
 * 批量溯源审批单可回跳的总管家主会话 ID（零 N+1，严守多租户与会话可见性）：
 * - 优先命中审批原会话（本身即 orchestrator 且当前用户可读）；
 * - 否则溯源 rootSessionId → parentSessionId，命中首个可读 orchestrator 会话；
 * - 均不满足时返回 null，前端隐藏「前往原会话」并在弹窗内直接完成审批。
 */
export async function resolveApprovalWorkbenchSessionIds(
  tx: TenantTx,
  ctx: Pick<TenantContext, 'tenantId' | 'userId' | 'role' | 'storeId'>,
  sessionIds: readonly (string | null | undefined)[],
): Promise<ReadonlyMap<string, SessionId | null>> {
  const uniqueIds = [...new Set(sessionIds.filter((v): v is string => Boolean(v)))] as SessionId[];
  const result = new Map<string, SessionId | null>();
  if (uniqueIds.length === 0) return result;

  const actor = { userId: ctx.userId, role: ctx.role, storeId: ctx.storeId };
  const primaryRows = await agentSessionRepository.findByIds(tx, ctx.tenantId, uniqueIds);
  const byId = new Map(primaryRows.map((r) => [r.id, r]));

  const ancestorIds = new Set<SessionId>();
  for (const row of primaryRows) {
    if (row.agentCode === AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE) continue;
    if (row.rootSessionId && !byId.has(row.rootSessionId)) ancestorIds.add(row.rootSessionId as SessionId);
    if (row.parentSessionId && !byId.has(row.parentSessionId)) ancestorIds.add(row.parentSessionId as SessionId);
  }
  if (ancestorIds.size > 0) {
    const ancestorRows = await agentSessionRepository.findByIds(tx, ctx.tenantId, [...ancestorIds]);
    for (const r of ancestorRows) byId.set(r.id, r);
  }

  for (const sid of uniqueIds) {
    const primary = byId.get(sid);
    if (!primary) {
      result.set(sid, null);
      continue;
    }
    const candidates = [
      primary,
      primary.rootSessionId ? byId.get(primary.rootSessionId) : undefined,
      primary.parentSessionId ? byId.get(primary.parentSessionId) : undefined,
    ];
    const matched = candidates.find(
      (c): c is AgentSessionRow =>
        Boolean(c) &&
        c.agentCode === AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE &&
        canReadAgentSession(c, actor),
    );
    result.set(sid, matched ? (matched.id as SessionId) : null);
  }
  return result;
}
```

- **审查重点**：单页审批列表最多 2 次 `IN (...)` 批量查询；所有候选会话均过 `canReadAgentSession`，防止通过审批单越权跳进无权查看的总管家会话（NFR-03）。

#### 3. 声明式团队卡动作解析（拟新增于 `apps/web-merchant/src/pages/agents/team-card-rules.ts`）

```ts
export type TeamCardActionSpec =
  | {
      readonly availability: 'ready' | 'metered';
      readonly actionLabel: string;
      readonly actionAriaLabel: string;
      readonly navigation:
        | { readonly type: 'workbench_prefill'; readonly prompt: string | null }
        | { readonly type: 'route'; readonly path: string };
    }
  | {
      readonly availability: 'unavailable';
      readonly actionLabel?: string;
      readonly actionAriaLabel?: string;
      readonly navigation?: { readonly type: 'route'; readonly path: '/settings/billing' };
      readonly staticHint?: string;
    };

/** 纯函数：完全由后端下发的 MerchantAgentTeamItemDto + 权限决定卡片状态与入口（零 agentCode 硬编码） */
export function resolveTeamCardAction(
  agent: MerchantAgentTeamItemDto,
  canViewBilling: boolean,
): TeamCardActionSpec {
  if (agent.accessDecision === 'DENIED') {
    if (canViewBilling) {
      return {
        availability: 'unavailable',
        actionLabel: '了解升级',
        actionAriaLabel: `了解升级${agent.name}`,
        navigation: { type: 'route', path: '/settings/billing' },
      };
    }
    return { availability: 'unavailable', staticHint: '联系管理员升级' };
  }

  const availability = agent.accessDecision === 'TEMP_HIRE_ALLOWED' ? 'metered' : 'ready';
  if (agent.interactionMode === 'dedicated_workspace' && agent.workspaceEntry) {
    return {
      availability,
      actionLabel: agent.workspaceEntry.actionLabel,
      actionAriaLabel: `${agent.workspaceEntry.actionLabel}${agent.name}`,
      navigation: { type: 'route', path: agent.workspaceEntry.routePath },
    };
  }
  return {
    availability,
    actionLabel: '让总管家安排',
    actionAriaLabel: `让总管家安排${agent.name}`,
    navigation: { type: 'workbench_prefill', prompt: agent.delegationPrompt },
  };
}
```

- **审查重点**：前端纯函数零 `agentCode` 分支；天然支持单元测试验证 AC-02 与 AC-07（配置 `dedicated_workspace` 即切换渲染与路由）。

#### 4. 管理端交互模式不变量校验与规范化（拟新增于 `apps/api/src/modules/agent/agent-preset.service.ts`）（P0-1）

```ts
export interface PresetInteractionConfig {
  readonly interactionMode: AgentInteractionMode;
  readonly delegationPrompt: string | null;
  readonly workspaceEntry: AgentWorkspaceEntry | null;
}

/**
 * 校验并规范化数字员工的商家端交互模式配置：
 * 1) 受保护总管家锁定 orchestrator_hub，禁止修改；
 * 2) 非总管家禁止设为 orchestrator_hub（保证总管家主入口全系统唯一）；
 * 3) orchestrator_delegated 允许选填 delegationPrompt 并清空 workspaceEntry；
 * 4) dedicated_workspace 必填合法 workspaceEntry 并清空 delegationPrompt。
 */
export function normalizeAndValidatePresetInteractionConfig(
  target: { readonly agentCode: string; readonly isProtected: boolean },
  current: PresetInteractionConfig,
  patch: Partial<PresetInteractionConfig>,
): PresetInteractionConfig {
  const isOrchestrator =
    target.isProtected || target.agentCode === AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
  const nextMode = patch.interactionMode ?? current.interactionMode;

  if (isOrchestrator) {
    if (patch.interactionMode !== undefined && patch.interactionMode !== 'orchestrator_hub') {
      throw AppError.of({
        code: 'AGENT_PRESET_PROTECTED',
        httpStatus: 422,
        message: '系统核心总管家的交互模式锁定为总管家主入口，不可修改',
      });
    }
    return { interactionMode: 'orchestrator_hub', delegationPrompt: null, workspaceEntry: null };
  }

  if (nextMode === 'orchestrator_hub') {
    throw AppError.of({
      code: 'AGENT_PRESET_INVALID',
      httpStatus: 422,
      message: '仅系统总管家可使用总管家主入口模式',
    });
  }

  if (nextMode === 'dedicated_workspace') {
    const rawEntry = patch.workspaceEntry !== undefined ? patch.workspaceEntry : current.workspaceEntry;
    const parsed = AgentWorkspaceEntrySchema.safeParse(rawEntry);
    if (!parsed.success) {
      throw AppError.of({
        code: 'AGENT_PRESET_INVALID',
        httpStatus: 422,
        message: '岗位专属空间模式必须配置合法的站内路由与入口按钮文案',
      });
    }
    return {
      interactionMode: 'dedicated_workspace',
      delegationPrompt: null,
      workspaceEntry: parsed.data,
    };
  }

  const rawPrompt = patch.delegationPrompt !== undefined ? patch.delegationPrompt : current.delegationPrompt;
  const trimmedPrompt = rawPrompt?.trim() ?? '';
  return {
    interactionMode: 'orchestrator_delegated',
    delegationPrompt: trimmedPrompt.length > 0 ? trimmedPrompt : null,
    workspaceEntry: null,
  };
}
```

- **审查重点**：`createPreset`（以 `orchestrator_delegated` 为默认基线）与 `updatePreset`（基于 `findByCodePlatform` 现有行合并终态）共用同一纯函数，既防总管家误改与多总管家冲突，又杜绝切换模式后残留脏字段。

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| -------------- | ---- | -------- | -------- |
| 历史 A2UI 交接卡事件已落库含 `canOpenTarget`/`targetSessionId`，若从 Zod `.strict()` Schema 删除字段会导致旧会话回放失败 | 历史对话加载崩溃 | `HandoffReceiptCardPropsSchema` 保留该两字段为 optional，仅在 UI 组件与新生成事件（含 `dispatchApprovedHandoffInTx` 状态更新）中统一置 `canOpenTarget: false` | `packages/shared/src/a2ui-hitl-handoff.test.ts` 与会话回放测试 |
| 现有后端单测/集成测试曾直接调用 `POST /merchant/agent/sessions` 或 `createSession` 传入非 `orchestrator` `agentCode` | 既有测试因契约收口失败 | 在 T3 中同步盘点并更新受影响的 `agent-hardening.test.ts` 等测试用例，使其对齐新单总管家契约 | 运行真实 PG + Redis 集成测试全绿 |
| 管理端误将总管家改为非 `orchestrator_hub` 或将普通员工设为 `orchestrator_hub` / `dedicated_workspace` 未填路由 | 商家端工作台入口混乱或路由报错 | 后端 `normalizeAndValidatePresetInteractionConfig` 强制拦截（422），前端 `AgentProfileModal` 对受保护总管家只读展示并对必填字段联动校验 | T3 管理端真机集成测试 + T7 `AgentProfileModal` 单测 |
| `useEffect` 消费 `location.state.prefillPrompt` 后清理 state 时，若依赖数组处理不当可能导致 StrictMode 双执行丢失预填或循环重定向 | 预填闪烁/丢失或刷新重填 | 用 `prefillPrompt` 字符串非空判断 + 一次性 `navigate(..., { replace: true, state: null })` 清理，`applyDelegationPrefill` 幂等写入 `'__new__'` 草稿 | 前端路由与刷新回归单测（AC-03） |
| 商家端新增 `AgentTeamCard` 第三态样式若引入不存在的 Token 或紫系，会触发视觉异常或门禁 U1–U4 失败 | 圆点透明或 `pnpm check:constraints` 失败 | `.team-status.is-unavailable::before` 使用 `tokens.css` 已有语义变量 `var(--color-content-disabled)`，`apps/*` 零视觉类，画廊 `AiTeamSection` 补齐三态矩阵 | `pnpm check:constraints` + `web-design-guidelines` 离线审计 |

---

## 4. 兼容性考量

项目处于首期全仓研发阶段（遵循 `01-architecture.md` §5 零历史兼容原则），前后端与共享包同仓同步发布：

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| ----------------- | -------------- | -------------------------- | ------------------------ |
| `packages/db` 迁移 `0032` → `apps/api` | 向后兼容（新增列均有默认值/可空，CHECK 约束与默认值对齐，先跑迁移再启 API） | 无 | 先执行数据库迁移 `0032`，再发布 `apps/api`、`apps/web-admin` 与 `apps/web-merchant` |
| 旧收藏链接 `/workbench?agentCode=xxx` | 自动平滑收口 | 忽略并清理 `agentCode`，留在总管家工作台 | 无需用户操作 |
| 旧链接 `/workbench?session=xxx` | 不再作为会话编号 | 忽略 `session` 参数，停留在总管家工作台 | 站内已全部清除，符合 BR-06 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| ---- | ------------- | -------------------------- | -------- | ---------------- |
| T1：共享契约与枚举 SSOT | FR-02、FR-04、FR-07、BR-05、P0-1 | 修改：`packages/shared/src/agent-preset.ts`、`packages/shared/src/hitl-handoff.ts`、`packages/shared/src/index.ts` | 无 | 新增 `AgentInteractionMode`、`MerchantAgentTeamItemDto`、`buildDefaultDelegationPrompt`，扩展 `AgentPresetDraft` 与 `AgentPresetListItem` 3 字段，`HitlApprovalViewDto` 增 `workbenchSessionId`；`pnpm --filter @lingshu/shared typecheck` 通过 |
| T2：数据库迁移、Schema 与仓储扩展 | FR-01、FR-02、FR-04、FR-07、P0-1、P2-1 | 新增：`packages/db/migrations/0032_agent_preset_interaction_mode.sql`<br>修改：`packages/db/src/schema/agent.ts`、`packages/db/src/seeds/agent-presets.seed.ts`、`packages/db/src/repositories/agent-preset.repo.ts`、`packages/db/src/repositories/agent-session-visibility.ts`、`packages/db/src/repositories/agent-session.repo.ts` | T1 | 迁移含中文 `COMMENT`、零物理外键与 `CHECK` 值域约束；`createPresetPlatform` / `updatePresetPlatform` 支持 3 列；`listVisible` 支持 `agentCode` 过滤；新增 `findByIds` 租户作用域批量查询 |
| T3：后端商家侧收口与管理端 3 字段 CRUD 闭环 | FR-01、FR-02、FR-04、FR-06、NFR-03、P0-1、P1-1、P1-4、P1-5 | 修改：`apps/api/src/modules/agent/agent-preset.service.ts`、`apps/api/src/modules/agent/admin-agent.routes.ts`、`apps/api/src/modules/agent/agent-session.service.ts`、`apps/api/src/modules/agent/merchant-agent.routes.ts`、`apps/api/src/modules/agent/agent-hitl.service.ts`、`apps/api/src/modules/agent/agent-projection.helpers.ts`、`packages/agent-runtime/src/adapters/agent-handoff.service.ts`；更新受影响测试如 `agent-hardening.test.ts` | T2 | 商家团队名录固定 `canExecuteActiveAiTasks: true` 返回全量编制三态；会话路由与 Service 双层锁定 `orchestrator`；审批返回 `workbenchSessionId`；交接三处统一置 `canOpenTarget: false`；管理端 `POST/PATCH /admin/agent/presets` 支持 3 字段并校验唯一 `orchestrator_hub` / `dedicated_workspace` 必填；**真机 PG+Redis 集成测试（含冻结态团队名录与管理端 3 字段校验用例）全绿且测试数据零残留** |
| T4：`@lingshu/ui` 组件与管理端画廊适配 | UI-01、UI-02、FR-02、FR-03、FR-04、P1-2 | 修改：`packages/ui/src/ai/agent-team-card.tsx`、`packages/ui/src/ai/digital-team.css`、`packages/ui/src/ai/handoff-receipt-card.tsx`、`packages/ui/src/ai/ai-chat-composer.tsx`、`packages/ui/src/ai/agent-mecha.test.tsx`、`packages/ui/src/ai/delegation-handoff-cards.test.tsx`、`apps/web-admin/src/gallery/sections/AiTeamSection.tsx` | T1 | `AgentTeamCard` 支持 `unavailable`（圆点用 `--color-content-disabled`）与 `onAction` / `staticHint`；`HandoffReceiptCard` 移除「前往目标会话」；`AiChatComposer` 支持 `focusEnd()`；画廊 `AiTeamSection` 迁移 `onAction` 并补齐 `unavailable` 状态矩阵；组件单测与 `web-admin` typecheck 全绿 |
| T5：管理端数字员工基础档案 3 字段配置界面 | P0-1、UI 门禁 | 修改：`apps/web-admin/src/api/capability-api.ts`、`apps/web-admin/src/pages/agents/detail/AgentProfileModal.tsx` | T3、T4 | `AgentProfileModal` 支持查看/创建/编辑 `interactionMode`、`delegationPrompt`、`workspaceEntry`，受保护总管家交互模式只读展示，联动显隐与提交规范化完整，零原生控件、零紫色、居中 `Modal` |
| T6：商家端团队页、工作台与审批弹窗改造 | FR-01 ~ FR-07、UI-01、UI-02、P1-3、P1-5、P2-2 | 新增：`apps/web-merchant/src/pages/agents/team-card-rules.ts`<br>修改：`apps/web-merchant/src/api/agent-api.ts`、`apps/web-merchant/src/pages/agents/AgentsWorkspacePage.tsx`、`apps/web-merchant/src/pages/agents/AgentsPresetsTab.tsx`、`apps/web-merchant/src/pages/WorkbenchPage.tsx`、`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`、`apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx`、`apps/web-merchant/src/pages/workbench/CollabInspectModals.tsx`、`apps/web-merchant/src/pages/approvals/ApprovalDetailModal.tsx` | T3、T4 | 团队页零硬编码、移除 `locked`/`roleSummary`、错误态不叠加空态；工作台固定总管家+清理 `agentCode`+一次性预填+脉搏隔离（含 `useMemo` 依赖）+`selectSession` 异常调用 `startNewSession()`；交接弹窗展示回传结果且无跳转；审批弹窗按 `workbenchSessionId` 条件回跳 |
| T7：双端前端测试、约束门禁与 `web-design-guidelines` 离线审计 | AC-01 ~ AC-08、NFR-01、NFR-02、P0-1、P1-3 | 新增/修改：`apps/web-merchant/src/pages/agents/agents-workspace.test.tsx`、`apps/web-merchant/src/pages/workbench/workbench.test.tsx`、`apps/web-merchant/src/pages/workbench/collab-inspect.test.ts`、`apps/web-merchant/src/pages/approvals/approvals.test.tsx`、`apps/web-admin/src/pages/agents/detail/agent-profile-modal.test.tsx` | T5、T6 | AC-01 ~ AC-07 + 团队页失败态不叠加空态 + 管理端 `AgentProfileModal` 3 字段联动表单单测全绿；`pnpm check:constraints` 全绿；完成商家端与管理端本次变更的 `web-design-guidelines` 离线逐行审计（P0/P1 清零）与 1000/1280/1440/<640 宽度检查 |
