# 948: AI 总管家插件化能力底座、全局自省与首批系统操作闭环 技术方案

> Feature：948 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（[BRIEF.md](../BRIEF.md)） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@6d6032e` | 状态：复评通过（待编码实施）

[返回需求简报](../BRIEF.md) · [查看需求规格（PRD）](../spec/PRD.md) · [查看供评审代码设计（CODE_DESIGN）](./CODE_DESIGN.md)

## 需求依据与验收

本技术方案以 [spec/PRD.md](../spec/PRD.md) 为唯一需求与验收来源，完整覆盖以下需求与验收标准：

- **新增功能需求**：FR-01（`SystemCapabilityPack` 插件化注册与渐进式加载双轨底座）、FR-02（动静分离全局自省与轻量经营脉搏）、FR-03（全员可用知识库花名册与 `kb_search` 受控范围收窄）、FR-04（基于 `agent_thread_states` 的多步规划白板）、FR-05（`sys_overview` 全域只读自省包）、FR-06（`sys_kb` 知识库对话治理包）、FR-07（`sys_approval` 审批对话办理包）、FR-08（`sys_nav` 权限感知页面深链导航包）。
- **变更需求**：FR-C01（`kb_search` 参数向后兼容扩展）、FR-C02（总管家装配升级与专项员工边界保持）、FR-C03（`submitDocument` 受控复用同租户 `chat_attachment`）、FR-C04（`/knowledge`、`/approvals` 等目标页支持白名单 URL query 落位）。
- **UI 与交互规格**：UI-01（`plan_board`）、UI-02（`kb_ingest_summary`）、UI-03（`kb_chunk_edit_confirm`）、UI-04（复用 `HitlApprovalCard`）、UI-05（`deep_link_nav`），视觉对照 [lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html) 与 [spec/prototype/index.html](../spec/prototype/index.html)。
- **核心规则与验收**：BR-01 ~ BR-09、NFR-01 ~ NFR-03、AC-01 ~ AC-09。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

- **核心用户路径**：商家在 `/workbench` 与 AI 总管家对话时，首轮即可感知经营脉搏与团队/知识库状态；在对话流内原位完成「多步任务规划 → 查错切片并 L2 对比微调生效」「随口记 FAQ / 甩附件入库」「原位办审批」「权限感知深链直达」闭环，无需反复跳转后台菜单。
- **MVP 与高复用原则**：
  1. **复用 Durable Runtime v2 既有机制**：动态工具挂载复用 `mountDynamicToolsIntoRun` + `pluginCtx.runToolSession`；L2 审批复用 `ToolPlane` 10 步治理管线与 `agent_approvals`；异步轨契约复用 `ToolSpec.executionMode: 'SYNC' | 'ASYNC_HANDS'` 与 `AsyncHandsDispatchMarker`；规划白板复用 `agent_thread_states`（CAS revision）。
  2. **复用 `@lingshu/kb` 与 `agent-hitl.service` 领域真源**：知识库花名册零改表直接投影自 `knowledge_bases`；写操作全部复用 `assertCanWriteKb`、`submitQaBatch`、`submitDocument`、`overrideDocument`、`updateChunk`、`mountPlatformKb`、`unmountPlatformKb`、`deleteDocument`、`retryFailedDocument`；审批列表与权限分流复用 `evaluateCanDecideApproval` 与 `buildHitlApprovalA2uiCard`。
  3. **最小 Schema 增量**：仅在 `agent_skills` 表新增 `required_system_packs`（`jsonb DEFAULT '[]' NOT NULL`）一列以支持 `system_ops` 技能自动联动解锁 Pack；其余全零改表。
  4. **严格遵守 UI 与安全红线**：遵循 `.agents/skills/lingshu-ui-ux/SKILL.md` 与 `a2ui-patterns.md`——三层 Token（零紫色、除 `tokens.css` 外零十六进制）、业务层零原生表单/按钮控件、工作台零抽屉、所有新增卡片包裹 `LiquidSurfaceFrame` 且动作 100% 收口于五类预置契约（`LOCAL_UI` / `INSPECT_NAV` / `AGENT_CONTINUE` / `DIRECT_API` / `HITL_DECISION`），新增 `@lingshu/ui` 组件全部登记管理端画廊，并在任务分解中强制纳入 `web-design-guidelines` 离线逐行审计。
- **明确不做范围**：947 其余系统写操作包、946 主动托管定时巡检、945 开放式执行插件生态、管理端运维总管家、超 15 库 JEV 路由/评测集。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph WebMerchant["apps/web-merchant (/workbench & 目标页)"]
        WB[WorkbenchPage + useWorkbenchController]
        A2UI[A2UISurfaceRenderer + 4 张新业务卡 + HitlApprovalCard]
        DEEP["/knowledge /approvals /agents /settings<br/>白名单 Query 落位"]
    end

    subgraph Shared["packages/shared (SSOT)"]
        PACK_TYPES["SystemCapabilityPackCode / PlanBoardState<br/>MerchantDeepLinkRegistry"]
        CATALOG["a2ui-catalog.ts<br/>新增 4 张 Business Card Schema"]
    end

    subgraph Runtime["packages/agent-runtime"]
        REG["SystemCapabilityPackRegistry<br/>权限+套餐前置剪枝 / system_pack_load"]
        INTRO["OrchestratorIntrospectionPlugin<br/>静态层(Layer3) + 动态脉搏(Layer5)"]
        KB_TOOL["kb_search 受控收窄<br/>法定作用域 ∩ 模型请求范围"]
        PLAN["plan_write / plan_step_update<br/>agent_thread_states(namespace=plan_board)"]
        TP["CoreToolPlane (10 步治理)<br/>ToolA2uiResultMarker + 自定义 L2 卡片构建"]
    end

    subgraph Worker["apps/agent-worker (组合装配)"]
        P_OV["sys_overview (preload, L0)"]
        P_NAV["sys_nav (preload, L0)"]
        P_KB["sys_kb (on-demand, L0/L1/L2)"]
        P_APP["sys_approval (on-demand, L0 + HitlCard)"]
    end

    subgraph Domain["packages/kb + packages/db + packages/core-domains"]
        KBS["KbManagementService + KbSearchService<br/>assertCanWriteKb / chat_attachment 受控转接"]
        DB["agent_thread_states / knowledge_bases<br/>agent_approvals / audit_logs / agent_skills"]
    end

    WB <-->|SSE Committed + Preview| Runtime
    WB --> A2UI
    A2UI -->|INSPECT_NAV| DEEP
    Runtime --> Shared
    Worker --> REG
    REG --> P_OV & P_NAV & P_KB & P_APP
    P_KB --> KBS
    P_APP & P_OV & PLAN --> DB
    KBS --> DB
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D1：工具侧产出 A2UI 业务卡机制与 L2 卡片解耦** | 新增轻量标记 `ToolA2uiResultMarker`（`__a2uiSurfaces`），由 `CoreToolPlane` 剥离并挂到 `ToolExecutionOutcome.emittedA2uiCards`，在 `step-loop-tools.ts` 统一 `sink.emitA2ui` + 写入 `a2ui/surface` 持久化事件并随 `commitMilestone` 落盘；L2 自定义卡片不污染跨进程纯声明式 `AgentToolGovernanceSpec`，改为在 Worker 侧 `createDbHitlGateAdapter` 注入可选 `customCardBuilders` Map（用于 `kb_chunk_edit_confirm`） | 备选：让 LLM 自己输出 `<a2ui>` JSONL（违反 `lingshu.business` 防伪造红线），或在共享 `AgentToolGovernanceSpec` 挂异步 `buildHitlCard`（破坏 `apps/api` 零 I/O 复用）。`customCardBuilders` 注入保持跨进程契约纯净 | 已对齐（遵循 A2UI 双轨安全护栏，修复 F-03/F-06） | [2.3.1](#231-systemcapabilitypack-底座与-a2ui-产出通道)、[CODE_DESIGN §1](./CODE_DESIGN.md#1-packagesagent-runtime-系统能力包底座与-a2ui-通道) |
| **D2：动静分离上下文注入落点** | 静态自省（角色/门店形态/套餐/员工花名册/剪枝后能力包目录）及全员知识库花名册写入 `pluginCtx.systemPromptExtras`（Layer 3，`cacheable: true`）；动态脉搏（待审批数/失败文档数/积分健康态/活跃白板摘要）新增 `FiveLayerAssembleInput.dynamicTailHints` 放入 Layer 5，严格保证 Layers 1–3 字节级稳定吃 Prompt Cache | 备选：拼进 Layer 3 会导致每轮脉搏数字变动击穿前缀缓存。新增 `dynamicTailHints` 改动极小（<15 行）且完全向后兼容 | 已对齐（满足 NFR-01） | [2.3.2](#232-动静分离全局自省与全员知识库花名册)、[CODE_DESIGN §2](./CODE_DESIGN.md#2-动静分离全局自省与-kb_search-范围收窄) |
| **D3：`system_ops` 技能声明 `requiredSystemPacks` 的存储方式** | 在 `agent_skills` 表新增 `required_system_packs jsonb NOT NULL DEFAULT '[]'`（镜像现有 `required_connectors` / `required_tools`），并在 `skill_load` 返回与 `maybeMountToolsFromMetaOutput` 中联动解锁总管家有权使用的目标 Pack | 备选：塞进 `content` Markdown frontmatter 解析。但现有 `agent_skills` 已有结构化 `required_connectors`/`required_tools` 列，保持同构可避免解析脆弱性且方便管理端表单编辑 | 已对齐（单列兼容迁移，无破坏） | [2.1.1](#211-数据结构设计)、[CODE_DESIGN §1](./CODE_DESIGN.md#1-packagesagent-runtime-系统能力包底座与-a2ui-通道) |
| **D4：`chat_attachment` 转入知识库的边界控制** | 在 `KbManagementService` 抽取统一文件校验 helper `resolveConfirmedKbUploadFile`，并在 `submitDocument` 与 `overrideDocument`（当 `body.storageFileId` 非空时）同步支持仅服务端内部可选参数 `options?: { allowChatAttachment?: boolean }`（不暴露给 HTTP DTO），开启时校验文件归属同租户、状态 `CONFIRMED`、场景为 `agent/chat_attachment`、MIME 与体积满足 `KB_CONSTANTS`，再复用既有 SHA-256 409 查重与入队流程 | 备选：服务端先把 COS 文件复制一份为 `kb/document`。但复制产生双倍存储与额外网络 I/O；受控场景白名单零拷贝且不放开外部 HTTP 接口 | 已对齐（满足 FR-C03，修复 F-05） | [2.3.4](#234-首批-4-个标杆能力包appsagent-workersrcsystem-packs)、[CODE_DESIGN §4](./CODE_DESIGN.md#4-sys_kb-chat_attachment-受控转接与切片-l2-hitl) |
| **D5：规划白板持久化与前端三轨视觉收口** | 白板状态写入 `agent_thread_states[namespace='plan_board']`（CAS revision，冲突最多重试 3 次），同时以固定 `surfaceId = srf_plan_${planId}` 发送 `plan_board` 卡片帧原地更新；前端 `WorkbenchMessageFeed` 检测到本轮存在 `plan_board` 时，将常规 `StepRail` 默认折叠为单行紧凑脉搏，杜绝三轨堆叠 | 备选：新建 `agent_plans` 表。复用 `agent_thread_states` 零改表且天然支持跨轮/挂起恢复 | 已对齐（满足 FR-04、UI-01、BR-08） | [2.3.3](#233-多步任务规划白板与三轨视觉收口)、[CODE_DESIGN §3](./CODE_DESIGN.md#3-规划白板-cas-持久化与-sse-原位更新) |
| **D6：切片微调 L2 确认复用 `HITL_DECISION` 与防双重扣费** | `ToolSpec` 新增 `billingOwnership?: 'TOOL_PLANE' \| 'DOWNSTREAM_SERVICE'`（缺省 `'TOOL_PLANE'`）。`sys_kb_update_chunk` / `sys_kb_ingest_attachment` / `sys_kb_override_document` 声明 `meterKey: 'kb.ingest'` 且 `billingOwnership: 'DOWNSTREAM_SERVICE'`：`CoreToolPlane` 仅在 Step 1 执行只读 `preCheckQuota`（保证逾额预检最前置与 HITL 预估积分展示），**跳过 Step 8 Hold 与 Step 10 Commit**，由 `KbManagementService` / `kb-ingest` 唯一扣费；`sys_kb` L2 声明式治理契约下沉 `@lingshu/agent-runtime` 供 `api`/`worker` 共享注册，跨 Worker 恢复经 `evidenceRefsJson.systemPackCode` 重装工具，`kb_chunk_edit_confirm` 复用 `HitlApprovalResolvedStateSchema` 完成多端收敛与刷新回放 | 备选：走 `DIRECT_API` 自建审批接口，或在 `ToolPlane` 与 `KbManagementService` 重复扣费。`billingOwnership` 显式区分计量归属，零双重扣费且完整复用 `agent_approvals` + `HITL_DECISION` 闭环 | 已对齐（满足 FR-06、BR-04、BR-05，修复 F-01/F-03/F-08） | [2.3.1](#231-systemcapabilitypack-底座与-a2ui-产出通道)、[2.3.4](#234-首批-4-个标杆能力包appsagent-workersrcsystem-packs)、[CODE_DESIGN §4](./CODE_DESIGN.md#4-sys_kb-chat_attachment-受控转接与切片-l2-hitl) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

1. **数据库唯一增量迁移（`packages/db`）**：
   - 表 `agent_skills`（[packages/db/src/schema/agent.ts](../../../packages/db/src/schema/agent.ts#L227-L251)）新增一列：
     - `required_system_packs jsonb NOT NULL DEFAULT '[]'::jsonb` — 中文 `COMMENT`：`技能执行依赖的系统能力包代码列表（仅总管家 system_ops 技能生效，加载技能时自动联动解锁）`。
   - 其余表（`knowledge_bases`、`agent_thread_states`、`agent_approvals`、`audit_logs`）**零结构变更**。

2. **共享领域与协议数据结构（`packages/shared`）**：
   - `packages/shared/src/system-capability-pack.ts`（新增）：
     - `SYSTEM_CAPABILITY_PACK_CODES = ['sys_overview', 'sys_nav', 'sys_kb', 'sys_approval'] as const` 与 `SystemCapabilityPackCodeSchema`。
     - `PLAN_STEP_STATUSES = ['pending', 'in_progress', 'waiting_approval', 'completed', 'failed', 'skipped'] as const` 与 `PlanStepStatusSchema`。
     - `PlanBoardStepSchema`：`{ stepId, title, ownerLabel, status, summary?, errorMessage? }`。
     - `PlanBoardStateSchema`：`{ planId, goal, steps, updatedAtIso, collapsedByDefault? }`（持久化于 `agent_thread_states[namespace='plan_board']`）。
     - `MERCHANT_DEEP_LINK_REGISTRY`（白名单页面注册表）：维护 14 个商家端逻辑页面键（如 `knowledge_list`、`knowledge_detail`、`knowledge_platform`、`approvals_pending`、`approvals_all`、`agents_team`、`agents_skills`、`agents_connectors`、`settings_stores`、`settings_team`、`settings_compliance`、`settings_billing`、`settings_desktop`、`settings_kyb`）的 `routePath`、`label`、`requiredPermissions`（空数组表示全员可见）、`suggestedRole`、`allowedQueryKeys` 与 `buildMerchantDeepLink(pageKey, query?)` 纯函数（内部强制经 `isAllowedMerchantPath` 校验）。
   - `packages/shared/src/permissions.ts`（变更）：
     - 补导出 `hasAllPermissions(role: UserRole, permissions?: readonly PermissionCode[]): boolean`（与现有 `hasAnyPermission` 对称，供 `SystemCapabilityPack` 权限前置剪枝使用）。
   - `packages/shared/src/a2ui-catalog.ts`（变更）：
     - `A2UI_BUSINESS_COMPONENTS` 增量追加 4 项：`plan_board`、`kb_ingest_summary`、`kb_chunk_edit_confirm`、`deep_link_nav`。
     - 对应 4 个 `.strict()` Zod Schema：`PlanBoardCardPropsSchema`、`KbIngestSummaryCardPropsSchema`、`KbChunkEditConfirmCardPropsSchema`（其 `resolvedState` 直接复用既有 `HitlApprovalResolvedStateSchema.optional()`）、`DeepLinkNavCardPropsSchema`（详见 [CODE_DESIGN §5](./CODE_DESIGN.md#5-packagesshared-新增-a2ui-业务卡契约与深链白名单)）。
   - `packages/shared/src/agent-durable.ts`（变更）：
     - `CardStateEventPayload.cardKind` 联合类型增量追加 `'kb_chunk_edit_confirm'`，以便 `POST /approvals/:id/decide` 推送的 `card.state` SSE 与刷新水合能原位收敛切片微调确认卡。

#### 2.1.2 数据流设计

1. **Turn 初始化与权限前置剪枝流（FR-01 / FR-02 / FR-03）**：
   - `prepareRunContext`（`packages/agent-runtime/src/core/engine-prepare.ts`）执行顺序：
     1. 判定 `isOrchestrator`；
     2. **全员知识库花名册与 `kb_search` 作用域**：当 `kbScope.mode !== 'NONE'`，调用 `kbRosterPort.listAuthorizedKbs(ctx, kbScope, isOrchestrator)` 查询 `knowledge_bases` 现有字段（最多 10 个，按 `docCount DESC, updatedAt DESC` 截断），格式化为紧凑花名册写入 `pluginCtx.systemPromptExtras`（总管家视角额外标注 `[可写]`/`[只读]`，复用 `canRoleWriteKb` 纯函数）；无论 `ALL`/`EXPLICIT_IDS`/`SCOPED`，均用新版 `createScopedKbSearchTool(kbSearchPort, kbScope)` 覆写 `runToolSession.get('kb_search')`，确保支持受控 `kbIds`/`bizScopes` 收窄。
     3. **总管家专属装配（仅 `isOrchestrator === true`）**：
        - 调用 `systemPackRegistry.pruneForContext(ctx, tenantPlanCode)` 按 `ROLE_PERMISSIONS[ctx.role]` ∩ `PLAN_CODE_RANKS[planCode] >= PLAN_CODE_RANKS[minPlanCode]` 剪枝；
        - 将 `preload: true` 的 Pack（`sys_overview`、`sys_nav`）工具、`system_pack_load` 元工具以及 `plan_write` / `plan_step_update` 挂载至 `pluginCtx.runToolSession` 与 `pluginCtx.availableTools`；
        - 按需 Pack（`sys_kb`、`sys_approval`）仅将 1 行目录摘要（含 `packCode`、中文名、职责、执行模式）写入静态 Layer 3；
        - 通过 `OrchestratorIntrospectionPlugin.assembleContext` 并行加载静态自省（角色权限边界、单/多店形态、套餐、员工花名册）放入 Layer 3（总预算 ≤ 800 Token），并将轻量动态脉搏（按权限裁剪的待审批数、失败文档数、积分健康态、活跃 `plan_board` 摘要）放入 `pluginCtx.dynamicTailHints`（Layer 5）。
2. **按需加载与 `system_ops` 技能联动流**：
   - 模型调用 `system_pack_load({ packCodes })` 或 `skill_load({ skillCode })`（命中带 `requiredSystemPacks` 的 `system_ops` 技能）→ `maybeMountToolsFromMetaOutput` 对请求的 `packCodes` 再次按 `pruneForContext` 过滤 → 将授权通过的 Pack 工具通过 `mountDynamicToolsIntoRun` 合入本轮 `runToolSession` + `availableTools`，并在工具输出中返回该 Pack 的 `usageGuide` 与 `mountedTools`；无权 Pack 返回 `deniedPacks` 原因。
3. **切片原位微调 L2 HITL 闭环、跨 Worker 恢复与防双重扣费（FR-06 / UI-03）**：
   - 模型调用 `sys_kb_update_chunk({ kbId, chunkId, content, reason })` → `CoreToolPlane` 10 步管线：
     - **Step 1（逾额预检最前置）**：`toolBillingGate.preCheckQuota('kb.ingest')`，积分不足直接拦截并返回 `credit_insufficient` 卡，不进入 HITL；
     - **Step 4（权限与对象级作用域）**：校验 `kb.manage` + `assertCanWriteKb`（拦截 `PLATFORM_SHARED` 及店长跨店/写 `TENANT_GLOBAL`）；
     - **Step 6（L2 HITL 挂起）**：Worker 侧 `createDbHitlGateAdapter` 命中 `customCardBuilders.get('sys_kb_update_chunk')` 查询库名、文档标题、切片位置与原切片文本，生成 A2UI v1.0 `kb_chunk_edit_confirm` 业务卡并落库 `agent_approvals`（`PENDING`）；同时 `step-loop-tools.ts` 在 `WAITING` 账本的 `evidenceRefsJson` 写入 `{ systemPackCode: 'sys_kb', rawToolName: 'sys_kb_update_chunk' }` 挂起当前 Turn；
     - **人工裁决与行内微调**：用户在对话流点击「确认更新切片」（或微调正文后确认）→ `HITL_DECISION` → `POST /approvals/:id/decide`（校验跨进程共享注册表中的 `sys_kb_update_chunk` 声明式 `AgentToolGovernanceSpec`）→ 写入 `card/state_updated`（`cardKind: 'kb_chunk_edit_confirm'`，携带标准 `HitlApprovalResolvedState`）实时收敛多端卡片并唤醒 Worker；
     - **跨 Worker 恢复与单一扣费**：新 Worker 的 `ensureDynamicToolLoaded` 读取 `evidenceRefsJson.systemPackCode`，经权限+套餐复核重装 `sys_kb` 工具 → `executeApprovedTool` 因 `billingOwnership: 'DOWNSTREAM_SERVICE'` **跳过 Step 8 Hold / Step 10 Commit** → 调用 `kbManagementService.updateChunk`（内部唯一执行 `kb.ingest` 预冻结与结算）重算向量生效 + 写入 `audit_logs`（标注「AI 总管家代操作」）。

#### 2.1.3 接口设计

1. **运行时新增/变更工具清单（全部经 `CoreToolPlane` 治理）**：

| 工具名 | 所属 Pack / 模块 | 挂载方式 | HITL / 风险 | 必需权限 | 关键输入 / 输出与 A2UI 卡片 |
|---|---|---|---|---|---|
| `system_pack_load` | 核心元工具（仅总管家） | 预载 | L0 只读 | `workspace.chat` | 入 `{ packCodes: SystemCapabilityPackCode[] }`；出 `{ mountedPacks, mountedTools, usageGuides, deniedPacks }` |
| `kb_search`（升级） | 内置全员工具 | 预载 | L0 只读 | `workspace.chat` | 增量可选 `kbIds?: string[]`, `bizScopes?: KbBizScopeCategory[]`；服务端强制与 `EffectiveKbSearchScope` 取交集 |
| `plan_write` | 规划白板（仅总管家） | 预载 | L1 内部写 | `workspace.chat` | 入 `{ goal, steps: [{ stepId, title, ownerLabel }] }`；CAS 写 `agent_thread_states[namespace='plan_board']` + 产出 `plan_board` 卡 |
| `plan_step_update` | 规划白板（仅总管家） | 预载 | L1 内部写 | `workspace.chat` | 入 `{ planId, stepId, status, summary?, errorMessage? }`；CAS 更新白板 + 原地更新同 `surfaceId` 的 `plan_board` 卡 |
| `sys_overview_snapshot` | `sys_overview` | 预载 | L0 只读 | `workspace.chat`（子维度按权裁剪） | 入 `{ dimensions: ('billing'\|'kb'\|'capabilities'\|'org'\|'desktop')[] }`；无 `billing.view` 省略积分、无 `team.manage` 省略全员表，全带可读名 |
| `sys_nav_open` | `sys_nav` | 预载 | L0 只读 | `workspace.chat` + 目标页权限 | 入 `{ pageKey, query?, reason, ctaLabel? }`；有权产出 `deep_link_nav` 卡，无权返回 `{ allowed: false, suggestedRole }`（不产出卡片） |
| `sys_approval_list` | `sys_approval` | 按需 | L0 只读 | `workspace.chat`（角色分流） | 入 `{ status?: 'PENDING'\|'ALL', storeId?, limit? }`；按角色分流查询，最多产出 5 张标准 `hitl_approval` 卡；超 5 条附 1 张 `/approvals?status=PENDING` `deep_link_nav` 卡 |
| `sys_approval_detail` | `sys_approval` | 按需 | L0 只读 | `workspace.chat`（对象越权拦截） | 入 `{ approvalId }`；返回可读摘要与 `canDecide` 状态，绝不提供批/驳写工具 |
| `sys_kb_list` | `sys_kb` | 按需 | L0 只读 | `workspace.chat` | 列出可见知识库（含可读名、类型、`canWrite` 标记）与近期文档解析状态 |
| `sys_kb_diagnose_search` | `sys_kb` | 按需 | L0 只读 | `workspace.chat` | 入 `{ query, kbIds?, topK? }`；返回命中切片 ID、召回分、原切片文本、所属库名与文档标题，支持答错溯源 |
| `sys_kb_analytics_zero_hit` | `sys_kb` | 按需 | L0 只读 | `kb.manage` | 入 `{ days?: number }`；复用 `getMerchantAnalyticsOverview` 返回零命中盲区问题 |
| `sys_kb_platform_catalog` | `sys_kb` | 按需 | L0 只读 | `kb.manage` | 复用 `listPlatformCatalog` 返回同行业可挂载官方库清单 |
| `sys_kb_add_qa` | `sys_kb` | 按需 | L1 自动写 | `kb.manage` + `assertCanWriteKb` | 入 `{ kbId, items: [{ question, answer }] }`；复用 `submitQaBatch` + 写 `audit_logs` + 产出 `kb_ingest_summary` 卡（`INGESTED`） |
| `sys_kb_ingest_attachment` | `sys_kb` | 按需 | L1 自动写 | `kb.manage` + `assertCanWriteKb` | 入 `{ kbId, fileId, title? }`；声明 `meterKey: 'kb.ingest'` + `billingOwnership: 'DOWNSTREAM_SERVICE'`（Step 1 只读预检，由 `kb-ingest` 唯一扣费）→ 受控转接 `chat_attachment` 调 `submitDocument`；409 重复返回冲突文档可读名引导转 L2 覆盖；成功产出 `kb_ingest_summary` 卡（`PROCESSING`） |
| `sys_kb_retry_document` | `sys_kb` | 按需 | L1 自动写 | `kb.manage` + `assertCanWriteKb` | 入 `{ kbId, docId }`；复用 `retryFailedDocument` + 写 `audit_logs` |
| `sys_kb_mount_platform` | `sys_kb` | 按需 | L1 自动写 | `kb.manage`（仅 `tenant_owner`） | 入 `{ platformKbId }`；复用 `mountPlatformKb`（行业正交隔离）+ 写 `audit_logs` |
| `sys_kb_update_chunk` | `sys_kb` | 按需 | **L2 HITL** | `kb.manage` + `assertCanWriteKb` | 声明 `meterKey: 'kb.ingest'` + `billingOwnership: 'DOWNSTREAM_SERVICE'`（Step 1 只读预检，`updateChunk` 唯一扣费）→ 挂起产出 `kb_chunk_edit_confirm` 卡（支持行内编辑 `content`）；批准后重算向量 + 写 `audit_logs` |
| `sys_kb_override_document` | `sys_kb` | 按需 | **L2 HITL** | `kb.manage` + `assertCanWriteKb` | 声明 `meterKey: 'kb.ingest'` + `billingOwnership: 'DOWNSTREAM_SERVICE'` → 挂起产出 `hitl_approval` 卡；批准后经 `allowChatAttachment` 安全校验调 `overrideDocument` + 写 `audit_logs` |
| `sys_kb_create_kb` | `sys_kb` | 按需 | **L2 HITL** | `kb.manage` | 入 `{ name, bizScope, description, scope }`；挂起确认后调 `createMerchantKb` + 写 `audit_logs` |
| `sys_kb_unmount_platform` | `sys_kb` | 按需 | **L2 HITL（硬红线禁降级）** | `kb.manage`（仅 `tenant_owner`） | `isHardRedline: true`（禁止渐进降级为 L1）；挂起确认后调 `unmountPlatformKb` + 写 `audit_logs` |
| `sys_kb_delete_document` | `sys_kb` | 按需 | **L2 HITL（硬红线禁降级）** | `kb.manage` + `assertCanWriteKb` | `isHardRedline: true`（禁止渐进降级为 L1）；挂起确认后调 `deleteDocument` + 写 `audit_logs` |

2. **前端白名单 Deep Link Query 契约（FR-C04）**：
   - `/knowledge`：`?kbId=<kbId>&tab=kbs|platform|sandbox|analytics&subView=DOCS|QA`（非法或不在可见列表中的 `kbId` 静默回退默认首项）。
   - `/approvals`：`?tab=pending|all|trust&status=PENDING|APPROVED|REJECTED&approvalId=<id>`（非法值静默回退默认态）。
   - `/agents`：沿用现有 `?tab=agents|skills|connectors&openId=<id>`。
   - `/settings/*`：直接使用白名单子路由（`/settings/stores`、`/settings/team`、`/settings/compliance`、`/settings/billing`、`/settings/desktop`、`/settings/kyb`）。

---

### 2.2 配置变更

无新增外部环境变量或密钥配置。上下文预算（静态自省 ≤ 800 Token、知识库花名册上限 10 条、单轮审批卡片上限 5 张、白板 CAS 冲突重试 3 次）均以代码内显式常量管理。

---

### 2.3 分模块详细设计

#### 2.3.1 `SystemCapabilityPack` 底座与 A2UI 产出通道

- **新增文件**：
  - `packages/agent-runtime/src/core/system-capability-pack.ts`：定义 `SystemCapabilityPack`、`SystemCapabilityPackRegistry`、`createSystemCapabilityPackRegistry`、`prunePacksForContext`、`createSystemPackLoadTool`、`ToolA2uiResultMarker` / `isToolA2uiResultMarker`。
  - `packages/agent-runtime/src/core/system-pack-governance.ts`：定义零 I/O、零 Worker 依赖的 `sys_kb` L2 工具纯声明式 `AgentToolGovernanceSpec`（`sys_kb_update_chunk`、`sys_kb_override_document`、`sys_kb_create_kb`、`sys_kb_unmount_platform`、`sys_kb_delete_document`；后两项设 `isHardRedline: true` 禁止渐进降级），供 `apps/api` 与 `apps/agent-worker` 共享注册到 `AgentToolGovernanceRegistry`（保证 `APPROVED_WITH_EDITS` 行内微调校验通过）。
- **关键改动**：
  - `packages/agent-runtime/src/core/types.ts`：`ToolSpec` 新增 `readonly billingOwnership?: 'TOOL_PLANE' | 'DOWNSTREAM_SERVICE'` 与 `readonly systemPackCode?: SystemCapabilityPackCode`；`ToolExecutionOutcome` 新增 `readonly emittedA2uiCards?: readonly A2UIV1Message[]`。
  - `packages/agent-runtime/src/core/tool-plane.ts`：
    1. Step 1 只读 `preCheckQuota` 对任意带 `spec.meterKey` 的工具生效；Step 8 `holdCredits` 与 Step 10 `commitHold` 仅在 `spec.billingOwnership !== 'DOWNSTREAM_SERVICE'` 时执行，彻底杜绝下游服务已计费导致的双重扣费；
    2. 在 `executeWithBillingAndResilience` 捕获 `isToolA2uiResultMarker(rawResult)` 并剥离 `__a2uiSurfaces` 到 `emittedA2uiCards`；保留 `isAsyncHandsDispatchMarker` 完整路径以支持未来 945 异步 Pack。
  - `packages/agent-runtime/src/core/step-loop-tools.ts`：
    1. 在 `maybeMountToolsFromMetaOutput` 中将 `system_pack_load` 与 `skill_load` 的 `requiredSystemPacks` 挂载逻辑置于 `!capabilityProvider` 早退判断之前（解耦外部连接器提供方依赖，修复 F-07）；
    2. 在 `extractDynamicConnectorEvidence`（扩展为动态工具元信息提取）中同步记录 `dynSpec.systemPackCode` 到 `evidenceRefsJson`，支撑按需 Pack 跨 Worker 恢复；
    3. 工具成功返回 `outcome.emittedA2uiCards` 时，逐张调用 `await sink.emitA2ui(card)`、写入 `deps.pushEvent('a2ui/surface', { message: card }, { ignorable: true })`，并随 `durableStore.commitMilestone` 一并落盘（保持 `bindAppliedToEventIndex` 精确指向 `tool/result` 事件索引），保证刷新回放不丢卡。
  - `packages/agent-runtime/src/core/turn-recovery-signals.ts`：在 `ensureDynamicToolLoaded` 与 `preloadDynamicToolsForPendingCalls` 中增加 `evidenceRefsJson.systemPackCode`（及历史 `system_pack_load`/`skill_load` 账本）分支，经当前租户权限与套餐二次剪枝后重装按需 Pack 工具至 `recoveredDynamicTools`。
  - `packages/agent-runtime/src/adapters/db-hitl-gate.ts`：
    1. `createDbHitlGateAdapter` 依赖项新增可选 `customCardBuilders?: ReadonlyMap<string, HitlCustomCardBuilder>`（按 `toolName` 命中），不修改共享 `AgentToolGovernanceSpec`；命中时调用自定义构建器（如 `sys_kb_update_chunk` → `kb_chunk_edit_confirm`），否则回退 `buildHitlApprovalA2uiCard`；
    2. `buildHitlApprovalA2uiCard` 增量支持透传 `canDecide?: boolean` 与 `cannotDecideReason?: string`（与 `a2ui-catalog.ts` 对齐）。
  - `apps/api/src/modules/agent/agent-hitl.service.ts`（L537）与 `apps/api/src/modules/agent/agent-session-snapshot.service.ts`（L113、L364）：
    1. `agent-hitl.service.ts` 对 `approval.actionType === 'sys_kb.update_chunk'` 输出 `cardKind: 'kb_chunk_edit_confirm'`（携带标准 `HitlApprovalResolvedState`）；
    2. `agent-session-snapshot.service.ts` 在 `mergeReplayCardStates` 纳入 `kb_chunk_edit_confirm`；同时扫描窗口消息内 `hitl_approval` / `kb_chunk_edit_confirm` / `temp_hire_confirm` 的 `approvalId`，对不在 `sessionApprovals` 的跨会话审批 ID 批量调用 `hitlApprovalRepository.findByIds(tx, ctx.tenantId, extraIds)` 合入水合，并按当前访问者经 `evaluateCanDecideApproval` 回填 `canDecide` / `cannotDecideReason`。
- **异步双轨对齐**：`SystemCapabilityPack` 显式声明 `executionMode: 'sync' | 'async_hands'`；`async_hands` Pack 的工具强制 `ToolSpec.executionMode = 'ASYNC_HANDS'` 且必须走 `HandsDispatchPort` 返回 `AsyncHandsDispatchMarker`（948 首批 4 包均为 `sync`，契约层一次对齐）。

#### 2.3.2 动静分离全局自省与全员知识库花名册

- **新增文件**：
  - `packages/agent-runtime/src/plugins/orchestrator-introspection.plugin.ts`：实现 `AgentHarnessPlugin`（`assembleContext` 钩子），通过只读 Port（`OrchestratorIntrospectionPort`）采集两层上下文：
    - **静态层（Layer 3）**：操作人角色中文名与核心权限摘要、单/多店形态（单店自动省略门店切换语境，多店注入当前门店可读名）、当前套餐档位、数字员工精简花名册（可读名 + 职责 + `INCLUDED`/`TEMP_HIRE_ALLOWED`/`DENIED`）、经权限+套餐剪枝后的可用 `SystemCapabilityPack` 清单（标注已预载/按需加载）。严格执行字符/Token 预算守卫（总预算 ≤ 800 Token）。
    - **动态尾注层（Layer 5，`pluginCtx.dynamicTailHints`）**：仅在操作人具备对应权限时注入待审批数（需 `content.publish` 或 `lead.handoff`）、解析失败文档数（需 `kb.manage`）、积分健康态（仅提示「充足 / 偏低 / 耗尽」，需 `billing.view`，无该权限绝不注入任何积分信息），以及当前线程若存在未完成 `plan_board` 时的轻量进度锚点。
  - `packages/agent-runtime/src/ports/kb-roster.port.ts`：定义 `KbRosterPort`（零改表读取 `knowledge_bases` 现有字段 `id/name/bizScope/description/docCount/scope/storeId`）。
- **关键改动**：
  - `packages/agent-runtime/src/core/context.ts`：`FiveLayerAssembleInput` 新增 `readonly dynamicTailHints?: readonly string[]`，拼入 `layer5TailNote`，零影响 `stablePrefixHash`。
  - `packages/agent-runtime/src/adapters/builtin-tools.ts`：升级 `createScopedKbSearchTool` 参数增加 `kbIds?: string[]` 与 `bizScopes?: KbBizScopeCategory[]`，实现纯函数 `intersectKbSearchScope(authorizedScope, requestedKbIds, requestedBizScopes)` 保证服务端强交集——特别地，在 `SCOPED` 模式下当 `effectiveBiz.length === 0` 时，若 `reqIds` 非空则严格截断为 `reqIds ∩ authorized.platformKbIds`（交集为空直接返回 `{ empty: true }`），绝不放宽至租户自有库。
  - `packages/kb/src/services/kb-search.service.ts`（L205–210）：修复 `skipOwnForScopedPlatformOnly` 判定，只要 `!isPlatformCaller && input.bizScopes !== undefined && input.bizScopes.length === 0`，无论调用方是否传 `input.kbIds` 均强制跳过租户自有库检索，消除 `SCOPED` 空业务域 + 显式 `kbIds` 跨库越权漏洞（修复 F-02）。
  - `packages/agent-runtime/src/core/engine-prepare.ts`：在 `kbScope.mode !== 'NONE'` 时，为总管家与专项员工统一注入知识库花名册（最多 10 个，超限提示可调 `sys_kb_list`）并始终覆写带范围交集保护的 `kb_search`。

#### 2.3.3 多步任务规划白板与三轨视觉收口

- **新增文件**：
  - `packages/agent-runtime/src/adapters/plan-board-tools.ts`：提供 `createPlanBoardTools({ durableStore, threadStateRepo, threadId })`，实现 `plan_write` 与 `plan_step_update`：
    - 写入 `agent_thread_states`（`namespace = 'plan_board'`），采用读取当前 `revision` → `upsertCas` → 409 冲突重试（最多 3 次）保证并发安全；
    - 每次变更通过 `ToolA2uiResultMarker` 产出固定 `surfaceId = srf_plan_${planId}` 的标准 A2UI v1.0 帧（首次为 `[createSurface, updateComponents]`，更新为 `[updateComponents]`），经 `a2ui/surface` 持久化落盘；全部步骤为 `completed`/`skipped` 时设 `collapsedByDefault: true`。
- **前端三轨收口**：
  - `apps/web-merchant/src/pages/workbench/WorkbenchMessageFeed.tsx`：检查当前 Turn（流式或历史消息）的 `a2uiSurfaces` 是否包含 `plan_board`；若包含，则常规 `StepRail` 默认折叠为单行紧凑脉搏（支持点击展开），禁止 `plan_board` 与 `StepRail` / `DelegationTaskGraphCard` 同时展开堆叠。
  - `apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts`：`applyA2uiSurfaceEvent` 对相同 `surfaceId` 的 `plan_board` 帧按顺序追加给 `reduceA2UISurfaces` 自然归并，同时 `applyCardStateEvent` 增量支持 `kb_chunk_edit_confirm` 的 `resolvedState` 原位收敛。

#### 2.3.4 首批 4 个标杆能力包（`apps/agent-worker/src/system-packs/`）

所有 Pack 在 `apps/agent-worker/src/system-packs/` 下按能力分文件组织，通过工厂显式注入依赖（零反射 DI），并统一挂载到 `buildAgentWorkerApp` 的 `SystemCapabilityPackRegistry`：

1. **`sys-overview.pack.ts`（`sys_overview`，`preload: true`）**：
   - 注册 `sys_overview_snapshot`，内部按请求 `dimensions` 并行调用只读数据源：`CreditQueryPort.getAccountSummary`（需 `billing.view`）、`kbRepository` 统计与失败文档列表、`listVisibleConnectors` + `skillCatalog.resolveForTenant`、门店/成员只读汇总（`store_manager` 锁本店，无 `team.manage` 省略全员明细）、桌面端在线态（当前 `DesktopHandsGatewayPort` 为契约桩，明确返回 `{ status: 'NOT_CONNECTED_YET', label: '数据接入中' }` 符合 UI 文案规范）。全部对象输出带可读名称。
2. **`sys-nav.pack.ts`（`sys_nav`，`preload: true`）**：
   - 注册 `sys_nav_open`，调用 `@lingshu/shared` 的 `MERCHANT_DEEP_LINK_REGISTRY` 与 `hasAnyPermission` 校验目标页权限与白名单 query；有权限时通过 `ToolA2uiResultMarker` 产出 `deep_link_nav` 卡片；无权限时返回纯文本原因与建议联系角色（`COPY-08`），绝不产出无效跳转卡。
3. **`sys-approval.pack.ts`（`sys_approval`，`preload: false`）**：
   - 仅注册 `sys_approval_list` 与 `sys_approval_detail`（**严禁任何审批写工具**）。
   - 复用 `apps/api/src/modules/agent/agent-projection.helpers.ts` 中的 `evaluateCanDecideApproval`（抽取或下沉至 `@lingshu/agent-runtime` 共享 helper，避免 `apps/*` 互引！）实现完全一致的角色可见性分流与 `USER_PERSONAL` 禁代批规则。
   - `sys_approval_list` 将前 5 条可展示待审批记录经 `evaluateCanDecideApproval` 计算 `canDecide` / `cannotDecideReason` 后转换为标准 `hitl_approval` 业务卡产出（避免他人 `USER_PERSONAL` 审批单暴露无效按钮），并由 `agent-session-snapshot.service.ts` 跨会话批量水合确保刷新后终态不复活；超过 5 条时追加 1 张指向 `/approvals?status=PENDING` 的 `deep_link_nav` 卡。
4. **`sys-kb.pack.ts`（`sys_kb`，`preload: false`）**：
   - **目标库防误写三态规则**（写入 `usageGuide` + 工具校验）：① 仅 1 个可写库或用户明确指定时直接 L1 落库；② 多可写库归属歧义时提示模型先向用户确认目标库；③ 操作人无任何可写库时直接引导新建门店库。
   - **写操作统一审计包装**：`withOrchestratorAudit(tx, ctx, { action, targetType, targetId, kbName, docTitle, sessionId, turnId })` 写入 `audit_logs`，固定携带 `source: 'ORCHESTRATOR_SYSTEM_PACK'`、`sourceLabel: 'AI 总管家代操作'`。
   - **`chat_attachment` 受控转接（`packages/kb/src/services/kb-management.service.ts`）**：抽取 `resolveConfirmedKbUploadFile` helper，在 `submitDocument` 与 `overrideDocument`（当 `body.storageFileId` 非空时）统一支持内部可选参数 `options?: { allowChatAttachment?: boolean }`，开启时允许复用同租户已确认的 `agent/chat_attachment` 文件并强制校验 MIME 白名单、文件体积上限与 SHA-256 409 重复检测（命中 409 时返回冲突文档可读名引导转 L2 覆盖，绝不静默覆盖）。
   - **切片原位微调（`sys_kb_update_chunk`）与防双重扣费**：声明 `meterKey: 'kb.ingest'`、`billingOwnership: 'DOWNSTREAM_SERVICE'`、`hitlLevel: 'L2_INLINE_CONFIRM'`；Worker 侧通过 `customCardBuilders` 注入 `kb_chunk_edit_confirm` 卡片构建器（展示库名、文档标题、切片位置、修改前后文本、权限感知的预计积分），批准后经 `evidenceRefsJson.systemPackCode` 跨 Worker 恢复，跳过 ToolPlane 重复扣费并调用 `kbManagementService.updateChunk` 唯一扣费、重算向量生效。

#### 2.3.5 前端 A2UI 卡片、目标页深链落位与画廊登记

- **`packages/ui/src/ai/` 新增 4 张业务卡**（全部包裹 `LiquidSurfaceFrame`，动作全部经 `LiquidActionButton` 派发，严禁任何 `fetch`/`window.open`/`Drawer`/原生表单按钮/紫色或十六进制）：
  1. `plan-board-card.tsx`（`PlanBoardCard`）：竖向步骤轨（`1px hairline` 连线 + 语义状态圆点）+ 顶部等宽进度 `done/total` + 折叠切换（`LOCAL_UI` `op: 'toggle'`）+ 失败单步内联「重试此步 / 跳过继续」（`AGENT_CONTINUE`）。
  2. `kb-ingest-summary-card.tsx`（`KbIngestSummaryCard`）：绿标 `已入库` / 科技蓝标 `解析入库中` + 目标知识库可读名 + Q&A/文件预览 + 唯一底部操作栏（左 `AGENT_CONTINUE`「查看解析进度 / 补充一条」，右 `INSPECT_NAV`「前往知识库查看」）。
  3. `kb-chunk-edit-confirm-card.tsx`（`KbChunkEditConfirmCard`）：对象定位头部（库名 + 文档标题 + 切片定位 + `L2 需确认`）+ 复用 `TextLineDiff` 呈现前后对比 + 点击「微调内容」（`LOCAL_UI`）原地展开 `@lingshu/ui` `Textarea`（单层聚焦环，无抽屉）+ 唯一底部操作栏（`HITL_DECISION` 驳回 / 确认更新切片，主按钮 `variant="primary"`）+ 确认后原地收敛为 `已更新切片并重新生效 · {kbName} / {docTitle}`。
  4. `deep-link-nav-card.tsx`（`DeepLinkNavCard`）：紧凑白底 `1px outline` 横条卡（页面语义图标 + 目标页名与上下文标签 + 理由 + 右侧 `INSPECT_NAV` 按钮）。
- **注册与画廊**：
  - 在 `packages/ui/src/ai/a2ui-business-cards.tsx` 注册上述 4 张卡片及各自 `allowedActionKinds`；
  - 在 `packages/ui/src/index.tsx` 导出 4 个组件；
  - 在 `apps/web-admin/src/gallery/registry.ts` 的 `covers` 中登记 4 个组件，并在画廊页补充多态矩阵（默认/加载/微调/收敛/失败/窄窗）。
- **目标页白名单 Query 落位（`apps/web-merchant`）**：
  - `apps/web-merchant/src/pages/knowledge/MerchantKnowledgePage.tsx`：首次挂载读取 `useSearchParams()` 的 `kbId`、`tab`、`subView`；校验通过后自动选中对应 Tab 与知识库，非法/无权 `kbId` 静默回退默认项。
  - `apps/web-merchant/src/pages/approvals/ApprovalsPage.tsx`：首次挂载读取 `useSearchParams()` 的 `tab`、`status`、`approvalId`；校验通过后自动设置筛选与选中态，非法值静默回退。

---

### 2.4 供评审的代码设计（for review check）

因本次涉及跨 6 个子系统的核心契约、权限剪枝、范围交集、CAS 持久化与 L2 HITL 卡片构建，完整的可评审代码骨架、变更前后语义与 Review 审查清单已拆分至同目录代码附录：[CODE_DESIGN.md](./CODE_DESIGN.md)。

**主文评审重点索引**：
- [§1 `SystemCapabilityPack` 注册/剪枝、`ToolA2uiResultMarker` 与 `skill_load` 联动](./CODE_DESIGN.md#1-packagesagent-runtime-系统能力包底座与-a2ui-通道)
- [§2 动静分离自省插件与 `kb_search` 授权范围安全交集](./CODE_DESIGN.md#2-动静分离全局自省与-kb_search-范围收窄)
- [§3 规划白板 CAS 持久化与同 `surfaceId` 原地更新](./CODE_DESIGN.md#3-规划白板-cas-持久化与-sse-原位更新)
- [§4 `sys_kb` `chat_attachment` 受控转接、409 防覆盖与切片 L2 确认卡](./CODE_DESIGN.md#4-sys_kb-chat_attachment-受控转接与切片-l2-hitl)
- [§5 `@lingshu/shared` 新增 4 张 A2UI 业务卡契约与深链白名单](./CODE_DESIGN.md#5-packagesshared-新增-a2ui-业务卡契约与深链白名单)

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R1：跨角色/跨店越权操作或信息泄露**（专员或店长伪造工具调用、读取积分、跨店写品牌通用库） | 高（多租户与 RBAC 安全红线） | 双重防线：Turn 初始化按 `ROLE_PERMISSIONS ∩ PlanCode` 前置剪枝 + 工具执行层二次 `assertPermission` / `assertCanWriteKb` / `TenantTx`；`kb_search` 强制交集截断 | 真机 PG+Redis 权限矩阵集成测试（覆盖 `tenant_owner` / `store_manager` / `store_operator` 正反例）+ `pnpm check:constraints`（T1/T2） |
| **R2：动态脉搏混入静态层导致 Prompt Cache 失效**（每轮待审批数变化改变 `stablePrefixHash`） | 中（LLM 推理成本与首字延迟上升） | 动态脉搏严格走 `FiveLayerAssembleInput.dynamicTailHints`（Layer 5），不进入 Layers 1–3；单测断言脉搏数值变化时 `stablePrefixHash` 保持不变 | `@lingshu/agent-runtime` 单元测试断言 `stablePrefixHash` 稳定性与 ≤ 800 Token 上限 |
| **R3：`sys_kb` 逾额预检滞后或双重扣费**（跳过预检先弹 L2 卡，或 ToolPlane 与 `KbManagementService` 重复扣费） | 高（违反全局铁律 #8、BR-04 与资金准确红线） | `sys_kb_update_chunk` / `sys_kb_ingest_attachment` / `sys_kb_override_document` 声明 `meterKey: 'kb.ingest'` + `billingOwnership: 'DOWNSTREAM_SERVICE'`：Step 1 只读 `preCheckQuota` 保持最前置，Step 8 Hold / Step 10 Commit 跳过，由 `KbManagementService` / `kb-ingest` 唯一扣费 | 真机集成测试：① 余额不足租户触发 `sys_kb_update_chunk` 直接返回 `credit_insufficient` 且未创建 `agent_approvals`；② 余额充足执行 1 次操作后核对积分流水仅产生 **1 笔** `kb.ingest` 扣减 |
| **R4：审批共享逻辑跨 `apps/*` 互引违反架构约束**（`apps/agent-worker` 直接引用 `apps/api`） | 中（违反 Monorepo 依赖边界） | 将纯函数 `evaluateCanDecideApproval` 与角色审批筛选规则下沉至 `packages/agent-runtime/src/adapters/approval-policy.ts`，由 `apps/api` 与 `apps/agent-worker` 共同引用 | `pnpm check:constraints` 与构建依赖检查 |
| **R5：规划白板并发更新或刷新后状态不同步**（快速连续步骤更新触发 CAS 409 或刷新复活按钮） | 中（工作台交互错乱） | `upsertCas` 冲突最多重试 3 次；`plan_board` 固定 `surfaceId` 原地更新；历史回放按终态渲染，已完成/失败已重试步骤锁定按钮 | 前端组件单测 + 真机端到端刷新回放测试 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| **DB Schema（`agent_skills.required_system_packs`）** | 向后兼容（`NOT NULL DEFAULT '[]'::jsonb`） | 无 breaking change；旧版 Worker 忽略新列 | 先执行 DB 迁移，再发 `api` / `agent-worker` |
| **`kb_search` 工具参数扩展** | 向后兼容（`kbIds`、`bizScopes` 均为可选） | 不传新参数时行为与存量完全一致 | 无需停机，随 Worker 平滑发布 |
| **A2UI `lingshu.business` 新增 4 张卡片** | 向后兼容（`catalogVersion: '1.0'`，未知组件按 A2UI v1.0 隔离降级为纯文本摘要） | 若先发 Worker 后发前端，旧版前端会降级显示卡片摘要文本而不白屏 | 建议先发 `packages/ui` + `apps/web-merchant`，再发 `apps/agent-worker` |
| **旧版 `/knowledge`、`/approvals` 路由访问** | 向后兼容（不带 query 时保持原默认视图） | 无 breaking change | 独立平滑上线 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约、深链注册表与 DB 迁移** | D3, D5, BR-09, F-06 | 新增 `packages/shared/src/system-capability-pack.ts`；修改 `packages/shared/src/permissions.ts`（补导出 `hasAllPermissions`）、`a2ui-catalog.ts`（4 张新卡，其中 `kb_chunk_edit_confirm.resolvedState` 复用 `HitlApprovalResolvedStateSchema`）、`agent-durable.ts`、`index.ts`；修改 `packages/db/src/schema/agent.ts` + 新增 Drizzle 迁移 SQL（带中文 COMMENT）；在 `packages/db` 的 `hitlApprovalRepository` 补齐带 `tenantId` 的 `findByIds` | 无 | 4 张新业务卡 Zod Schema、深链白名单与 `hasAllPermissions` 单测通过；迁移 SQL 无外键且本地 PG 迁移成功 |
| **T2：`SystemCapabilityPack` 底座、防双重扣费、A2UI 落盘与跨 Worker 恢复** | D1, D3, D6, F-01, F-03, F-06, F-07, F-08 | 新增 `packages/agent-runtime/src/core/system-capability-pack.ts`、`core/system-pack-governance.ts`；修改 `types.ts`、`tool-plane.ts`（`billingOwnership` + `ToolA2uiResultMarker`）、`step-loop-tools.ts`（系统包前置挂载 + `systemPackCode` 证据 + `a2ui/surface` 落盘）、`turn-recovery-signals.ts`（按 `systemPackCode` 恢复）、`db-hitl-gate.ts`（`customCardBuilders` + `canDecide` 透传）、`db-skill-catalog.ts`；修改 `apps/api/src/modules/agent/{agent-hitl.service.ts,agent-session-snapshot.service.ts}`（`kb_chunk_edit_confirm` 收敛 + 跨会话审批卡水合） | T1 | 权限+套餐剪枝、防双重扣费、`a2ui/surface` 持久化、按需 Pack 跨 Worker 恢复、行内微调 `APPROVED_WITH_EDITS` 与跨会话审批水合单测/集成测试通过 |
| **T3：动静分离自省插件、全员知识库花名册与 `kb_search` 受控收窄** | D2, FR-02, FR-03, FR-C01, F-02 | 新增 `packages/agent-runtime/src/plugins/orchestrator-introspection.plugin.ts`、`ports/kb-roster.port.ts`；修改 `core/context.ts`、`core/engine-prepare.ts`、`adapters/builtin-tools.ts`、`packages/kb/src/services/kb-search.service.ts`（修复 `SCOPED` 空 `bizScopes` + 显式 `kbIds` 越权） | T1, T2 | `stablePrefixHash` 缓存稳定性单测、≤ 800 Token 截断单测、`kb_search` 授权交集与 `SCOPED` 跨库越权负例单测通过 |
| **T4：多步规划白板工具与 CAS 持久化** | D5, FR-04, AC-04, F-06 | 新增 `packages/agent-runtime/src/adapters/plan-board-tools.ts`；修改 `core/engine-prepare.ts`（注入活跃白板尾注与挂载白板工具） | T1, T2 | `plan_write` / `plan_step_update` CAS 并发重试与标准 A2UI v1.0 固定 `surfaceId` 更新单测 + 真机 PG 集成测试通过 |
| **T5：`@lingshu/kb` `chat_attachment` 受控转接与审批策略下沉** | D4, R4, FR-C03, FR-07, F-05 | 修改 `packages/kb/src/services/kb-management.service.ts`（抽取 `resolveConfirmedKbUploadFile`，`submitDocument` 与 `overrideDocument` 同步生效）；新增 `packages/agent-runtime/src/adapters/approval-policy.ts` 并重构 `apps/api/src/modules/agent/agent-projection.helpers.ts` 复用之 | T1 | `submitDocument` 与 `overrideDocument` 的 `chat_attachment` 同租户/MIME/体积/409 防覆盖单测与真机测试通过；无 `apps/*` 互引 |
| **T6：首批 4 个标杆能力包实现与 Worker 装配** | D1, D4, D6, FR-05~08, F-01, F-03, F-04, F-08 | 新增 `apps/agent-worker/src/system-packs/{sys-overview,sys-nav,sys-approval,sys-kb,index}.pack.ts`、`apps/agent-worker/src/introspection-adapter.ts`；修改 `apps/agent-worker/src/worker-app.ts`（注册共享 `sys_kb` 治理契约与 `customCardBuilders`） | T2, T3, T4, T5 | 4 包全量权限矩阵、逾额预检最前置且防双重扣费（1 笔 `kb.ingest`）、切片 L2 行内微调跨 Worker 恢复、跨会话审批卡回放、`audit_logs` 审计与无越权本地真机 PG+Redis 集成测试通过（零数据残留） |
| **T7：工作台 4 张 A2UI 业务卡、三轨收口、深链落位与画廊登记** | D5, D6, UI-01~05, FR-C04, AC-04~09 | 新增 `packages/ui/src/ai/{plan-board-card,kb-ingest-summary-card,kb-chunk-edit-confirm-card,deep-link-nav-card}.tsx`；修改 `a2ui-business-cards.tsx`、`packages/ui/src/index.tsx`；修改 `apps/web-merchant/src/pages/workbench/{WorkbenchMessageFeed.tsx,workbench-sse-reducer.ts}`、`knowledge/MerchantKnowledgePage.tsx`、`approvals/ApprovalsPage.tsx`；修改 `apps/web-admin/src/gallery/registry.ts` 及画廊演示 | T1 | 组件状态矩阵与键盘交互单测通过；三轨收口与白名单 query 落位生效；`pnpm check:constraints`（U1–U5/U7/U8/T1/T2）全绿 |
| **T8：UI 离线逐行审计与端到端业务验收准备** | NFR-03, AC-09 | 执行 `.agents/skills/web-design-guidelines/references/command.md` 离线逐行审计并修复全部 P0/P1；复核业务测试缺口 | T6, T7 | `web-design-guidelines` P0/P1 清零；全套真机集成测试与前端单测全绿 |
