# 商家端多会话 AI 工作台与审批中心技术方案

> Feature：967 | 有效需求来源：[PRD.md](../spec/PRD.md)（`standard`） | Profile：`standard` | 模板：[TECH_DESIGN.tmpl.md](../../_templates/TECH_DESIGN.tmpl.md) | 代码基线：`main @ 643debd` | 状态：已按 [design_review.md](../review/design_review.md)（F-01 ~ F-06）修订，待复评

[返回需求简报](../BRIEF.md) · [查看供评审代码附录](CODE_DESIGN.md)

## 需求依据与验收

本方案严格承接 [PRD.md](../spec/PRD.md) 中已定稿的全部功能需求（FR-01 ~ FR-14、FR-CHG-01 ~ FR-CHG-03）、业务规则（BR-01 ~ BR-11）、非功能要求（NFR-01 ~ NFR-05）及 11 条验收标准（AC-01 ~ AC-11），同时严格对齐：

- 视觉与交互规范真源：[lingshu-ui-ux SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md)、[a2ui-patterns.md](../../../.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md)、[lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html) 及静态高保真原型 [prototype/index.html](../spec/prototype/index.html)。
- 后端既有底座：972（`merchant-agent.routes.ts` / `agent.service.ts` / `agent-session.service.ts` / `agent-sse.gateway.ts`）、971（`merchant-agent-governance.routes.ts` / `agent-hitl.service.ts` / `agent-memory.service.ts` / `agent-skill.service.ts`）、993（通用文件直传 `fileScenePolicyRegistry`）、980（`merchantComplianceApi`）。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **MVP 最小闭环与零冗余扩展**：直接复用 972/971/993/980 后端底座与 `@lingshu/ui` 现有 L1/L2 组件（`Modal`、`Drawer`、`DataTable`、`Tabs`、`Switch`、`StepRail`、`TextMark`、`AiReasoningBlock`、`AiMarkdown`、`FileUploader` 等），**不新增数据库表或 DDL 迁移**，仅通过 7 项向后兼容的后端最小增量契约补齐可读投影、直传场景、技能清单、轻量角标与动作续聊闭环。
2. **AI-Native 单轴液态画布 + 工作台零抽屉（BR-11）**：`/workbench` 保持 `max-w-[760px]` 单一居中文档流与智能粘底滚动，所有内置业务卡与 A2UI 动态组件托管于统一 `LiquidSurfaceFrame` 原生生长与原地收敛（单卡单态单操作栏）；聊天工作台内严禁侧滑抽屉，重型操作（「AI 偏好」、首屏待拍板快审、附件大图、收敛卡 Diff 详情）统一使用居中 `Modal`。
3. **5 类预置操作组件与四层防漂移体系（BR-08 / F-02）**：遵循 [a2ui-patterns.md §5](../../../.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md) 落地「四层防漂移架构」：① `@lingshu/shared` 新增 `a2ui-actions.ts` 锁死 5 类动作判别联合类型 `LiquidActionSpec`（`LOCAL_UI`、`INSPECT_NAV`、`AGENT_CONTINUE`、`DIRECT_API`、`HITL_DECISION`）、白名单 `A2UI_DIRECT_API_KEYS` 与 `ALLOWED_MERCHANT_ROUTE_PREFIXES`；② `@lingshu/ui` 封闭式封装 `LiquidSurfaceFrame`（唯一 `footerActions` 槽位）、`LiquidActionButton` + `useLiquidActionDispatch()` 与受 `A2UIBusinessComponentName` 约束的 `registerA2UIBusinessCard`；③ `scripts/constraints/ui-rules.mjs` 新增 L3 静态门禁 **U7（工作台零抽屉）** 与 **U8（A2UI 禁直调底层网络）**；④ 同步固化至 `a2ui-patterns.md` 与 `AGENTS.md`，**并明确约束：后续如遇超出这 5 类的交互场景，必须先与用户讨论确认后再实现，严禁自行发挥**。`lingshu.basic` 仅限前 3 类且复用 `validateA2UIMessage` + `evaluateA2UIActionGuard` 双端护栏；高危动作与业务卡仅限服务端 `lingshu.business`。
4. **双 UI 门禁与工程红线（NFR-03 / NFR-04）**：
   - `apps/web-merchant` 业务代码**零颜色/字阶/圆角/阴影类（U4）**、**零原生 `<button>/<input>/<select>/<option>/<textarea>`**、**零紫粉色值（U1–U3）**、**零外部竞品品牌名**；所有视觉原语与新增对话/A2UI 组件全部沉淀至 `@lingshu/ui` 并登记画廊 `apps/web-admin/src/gallery/registry.ts`（U5）。
   - 任务分解强制包含 `web-design-guidelines` 离线逐行审计（`.agents/skills/web-design-guidelines/references/command.md`），P0/P1 清零。
5. **批量 I/O 与人类可读优先（铁律 11 / BR-09）**：所有列表/详情的可读名称（发起人、审批人、门店、数字员工）通过单次 `inArray` 批量投影补齐，严禁 N+1 查询，前端界面严禁裸 ID 替代业务名称。
6. **不做范围（严格对齐 PRD §7）**：不实现 968 `/agents` 页面、连接器快选器具体弹窗、自定义连接器向导、`connector_auth` OAuth 回调页、租户 Skill 2.0 编辑器、管理端 Agent 观测台、语音对话与移动端 App；但为 968 明确预留输入框左下角 `composerLeadingSlot` 扩展槽位与 `A2UIBusinessCardRegistry` 注册点。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph WebMerchant["apps/web-merchant（业务编排与页面层，零视觉类/零原生表单）"]
        Shell["MerchantAppShell + MerchantSessionProvider\n(30s 轻量角标轮询 / 切店联动)"]
        WB["WorkbenchPage (/workbench)\n会话轨道 + 液态首屏 + 单轴流 + 意图组装器 + AI偏好 Modal"]
        AP["ApprovalsPage (/approvals)\n待我审批 / 全部记录 / 自动授权规则 + 640px 详情抽屉"]
        ApiClient["agent-api.ts + sse-stream.ts\n(fetch ReadableStream SSE + Last-Event-ID 续流)"]
    end

    subgraph SharedUI["packages/ui（@lingshu/ui 视觉原语与 A2UI 底座，登记画廊 U5）"]
        A2UIEngine["A2UISurfaceRenderer\n(LiquidSurfaceFrame + Basic 16原语 + Business 7卡 + 扩展注册表)"]
        ChatKit["WorkbenchStreamPrimitives\n(ComplianceHighlightedText / StepRail / AiReasoningBlock / AiMarkdown增强)"]
        CoreUI["既有 L1/L2 组件\n(Modal / Drawer / DataTable / Tabs / Switch / Button / TextMark)"]
    end

    subgraph SharedContract["packages/shared（SSOT 契约）"]
        Schemas["a2ui.ts / a2ui-catalog.ts / a2ui-actions.ts / agent.ts / hitl-handoff.ts\n+ 新增 agent-labels.ts（中文标签与动作名称映射）"]
    end

    subgraph Backend["apps/api + packages/core-domains + packages/agent-runtime + apps/agent-worker（7 项最小增量）"]
        AgentApi["merchant-agent.routes.ts\n+ selectedSkillCodes / a2uiAction\n+ 会话列表/详情可读投影与审批终态合并"]
        GovApi["merchant-agent-governance.routes.ts\n+ pending-count / approvals 筛选排序分页可读投影\n+ decideApproval 返回 preferenceCreatedId\n+ skills 官方+租户启用清单 / progressive-trust 可读投影"]
        FilePolicy["packages/core-domains/src/file/file-scene-policy.registry.ts\n+ agent/chat_attachment (CLIENT_PRESIGN)"]
        Runtime["session-format.ts + worker\n+ user/message.selectedSkillCodes + assistant/message.usagePoints"]
    end

    WB --> A2UIEngine & ChatKit & CoreUI & ApiClient
    AP --> A2UIEngine & CoreUI & ApiClient
    Shell --> ApiClient
    ApiClient -->|REST + SSE| AgentApi & GovApi & FilePolicy
    AgentApi --> Runtime
    A2UIEngine & ApiClient & AgentApi & GovApi --> Schemas
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D-01：SSE 传输选型** | 使用基于 `fetch` + `ReadableStream` 的轻量 SSE 客户端（~95 行，零新依赖），支持 `credentials: 'include'`、自定义 `X-Store-Id` 与 `Last-Event-ID` 请求头、401/403 统一拦截、**410 `AGENT_STREAM_EXPIRED` 短路回拉 `getSessionDetail` 同步归档快照**、忽略 `: keepalive` 注释帧及 ≤ 3s 指数退避重连。 | 备选：浏览器原生 `EventSource`。`EventSource` 无法自定义 `X-Store-Id` 头且不支持精细 HTTP 状态码分类，无法满足多店租户鉴权与 401/403/410 处理。 | 已确定 | §2.1.2 / [CODE_DESIGN.md](CODE_DESIGN.md#m3) |
| **D-02：历史回放审批终态合并** | 在 `getSessionDetail` 复用既有 `connector_auth` 合并模式（零 COS 写锁冲突），并发查询本会话 `hitl_approvals` 与 `agent_runs`，按 `approvalId` 覆盖回放卡片终态（`resolvedStatus / decidedByName / decidedAt / decisionReason / editDiff`），避免刷新后旧按钮复活。 | 备选：前端打开会话后再二次拉全量审批单拼接。增加前端瀑布流请求且易闪烁。 | 已确定 | §2.3.1 / [CODE_DESIGN.md](CODE_DESIGN.md#m1) |
| **D-03：可读名称批量投影（严守 `TenantTx`/`PlatformTx` 互斥）** | 新增共享只读投影助手 `resolveAgentDisplayNames(db, tx, tenantId, ids)`：在 `user.repository.ts` / `store.repository.ts` 补齐 `findByIds` 走 `TenantTx` 单次 `inArray` 查用户与门店；数字员工名优先查 `OFFICIAL_AI_AGENT_CATALOG`，未命中时经 `withPlatformAdminTransaction` 独立调用 `agentPresetRepository.listPresetsPlatform`（严禁在 `TenantTx` 中查平台表），**零 DB Schema 迁移、零 N+1 查询、严守铁律 7 与 T1/T2 门禁**。 | 备选：在 `hitl_approvals` / `agent_sessions` 冗余写姓名列。需改表迁移且改名后易漂移。 | 已确定 | §2.3.1 / [CODE_DESIGN.md](CODE_DESIGN.md#m1) |
| **D-04：`GET /agent/skills` 向后兼容扩展** | 为 `GET /agent/skills` 增加可选参数 `includeOfficial=true&enabledOnly=true`：不传参数时保持既有行为（返回租户私有技能，兼容现有测试与 968 私有技能管理）；传 `includeOfficial=true&enabledOnly=true` 时合并返回平台/行业（按租户行业匹配）+ 租户已启用技能（同名租户覆盖非锁定平台技能）。 | 备选：直接改默认返回值。会破坏已有 971 集成测试对 `listTenantSkills` 仅返回 `TENANT` 层的断言。 | 已确定 | §2.1.3 / §2.3.1 |
| **D-05：桌面端离线信号源（MVP 降级）** | 当前代码库尚未上线桌面端设备心跳接口。首屏脉搏带预留 `desktopOffline` 状态插槽（当前默认 `false`，不造假数据/假接口）；对话流 `hitl_approval` 卡片支持消费后端下发的 `desktopOffline?: boolean`（如命中则灰化主按钮并展示「桌面端离线 · 查看重连指引」跳转 `/settings/desktop`）。 | 备选：硬编码 mock 桌面端离线接口。违反「严禁伪造假状态」与 MVP 原则。待桌面端网关 Feature 上线后接入真实心跳接口即可（触发条件：桌面端状态 API 上线）。 | 已确定 | §2.3.3 |
| **D-06：侧栏审批角标轮询承载** | 在 `MerchantSessionProvider` 内挂载轻量 `useApprovalBadgePolling` Hook：仅对具备 `content.publish` 或 `lead.handoff` 权限的老板/店长启用；30s 间隔轮询 `GET /api/v1/merchant/agent/approvals/pending-count`，`document.hidden` 自动暂停，`visibilitychange` 切回及 `refreshPendingApprovalCount()`（任意审批裁决后调用）立即刷新。 | 备选：引入全局常驻 SSE。消耗长连接配额，违反 NFR-02。 | 已确定 | §2.3.4 |
| **D-07：`compliance_rewrite` 卡片的 `DIRECT_API` 闭环** | 复用既有 `merchantComplianceApi.rewrite` / `check` / `submitFeedback` 作为白名单 `handlerKey`，改写/复检全部在卡片原位更新；全字段 `PASS` 后显露「复制改写后全文」（`LOCAL_UI`）与「按此版本继续执行」（`AGENT_CONTINUE`，经 `sendMessage + a2uiAction` 回传改写后文本续聊）。 | 备选：新建专用 Agent 合规改写接口。重复造轮子，980 既有接口已完备且带静态进化库回流。 | 已确定 | §2.3.2 |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

**零数据库 DDL 变更**：完全复用 972/971 既有表（`agent_sessions`、`agent_runs`、`hitl_approvals`、`agent_skills`、`tenant_agent_memories`、`agent_presets`、`users`、`stores`）。

仅在 `@lingshu/shared` 与 `@lingshu/agent-runtime` 做**向后兼容的 DTO 与事件字段增量**：

1. **会话归档与回放投影（`packages/shared/src/agent.ts` & `packages/agent-runtime/src/core/session-format.ts`）**：
   - `ProjectedSessionMessage` 新增 2 个可选字段：
     - `selectedSkillCodes?: readonly string[]`（用户消息气泡回显已选技能胶囊）
     - `usagePoints?: number`（助手回复底部展示本轮消耗积分，与实时 `done.usagePoints` 一致）
   - `AgentSessionDto` 新增可读与轨道状态字段（全为可选以兼容旧调用方，后端 967 必返）：
     - `agentName?: string`、`createdByName?: string`、`storeName?: string | null`
     - `canWrite?: boolean`（服务端基于 `canWriteAgentSession` 计算，前端直用，杜绝前后端权限口径分叉）
     - `hasActiveRun?: boolean`、`hasPendingApproval?: boolean`
2. **A2UI 审批卡回放终态扩展（`packages/shared/src/a2ui-catalog.ts`）**：
   - `hitl_approval` 与 `temp_hire_confirm` Props 增加可选只读字段 `resolvedState`（供回放态覆盖，不破坏运行期生成校验）与 `desktopOffline?: boolean`（仅 `hitl_approval`）：
     ```ts
     resolvedState?: {
       status: HitlApprovalStatus; // APPROVED | APPROVED_WITH_EDITS | REJECTED | EXPIRED | CANCELLED
       decidedByName?: string | null;
       decidedAt?: string | null;
       decisionReason?: string | null;
       editDiff?: HitlEditDiff | null; // { changes: readonly { field: string; before: unknown; after: unknown }[] }
     }
     ```
3. **审批单可读投影与改稿 Diff SSOT（`packages/shared/src/hitl-handoff.ts`）**：
   - 新增 `HitlEditDiffSchema`（`z.object({ changes: z.array(z.object({ field: z.string(), before: z.unknown(), after: z.unknown() })) })`），与后端 `agent-hitl.service.ts` 真实落库格式 `{ changes: [...] }` 严格对齐，供 `resolvedState.editDiff` 与 Diff 渲染组件复用（F-04）。
   - 新增 `HitlApprovalViewDto`（在 `HitlApprovalRow` 字段基础上叠加可读与权限投影）：
     - `requestedByName: string`、`decidedByName: string | null`、`storeName: string | null`、`agentName: string`、`actionLabel: string`
     - `authScope: 'TENANT' | 'USER_PERSONAL'`（从 `checkpointRef.authScope` 提取，默认 `'TENANT'`）
     - `estimatedCreditPoints: number | null`（从 `checkpointRef.estimatedCreditPoints` 提取）
     - `editableFields: readonly HitlEditableField[]`（从 `checkpointRef.editableFields` 提取，用于审批中心详情抽屉原位改稿）
     - `canDecide: boolean`、`cannotDecideReason?: string`（服务端综合角色、门店、`requiredPermission` 与 `USER_PERSONAL` 规则计算）
4. **渐进授权规则可读投影 DTO（`packages/shared/src/agent.ts`）**：
   - `ProgressiveTrustViewDto`：在 `TenantAgentMemoryRow` 基础上附加 `agentName: string`、`storeName: string | null`、`actionLabel: string`、`upgradedByName: string | null`。
5. **前端中文标签与动作名 SSOT（新增 `packages/shared/src/agent-labels.ts`）**：
   - 统一导出 `AGENT_VISIBILITY_LABELS`、`AGENT_THINKING_MODE_LABELS`、`HITL_LEVEL_LABELS`、`HITL_APPROVAL_STATUS_LABELS`、`AGENT_MEMORY_CATEGORY_LABELS`、`AGENT_MEMORY_SOURCE_LABELS`、`HITL_ACTION_TYPE_LABELS`（如 `content.publish` → `对外发布内容`、`agent.temp_hire` → `临时雇佣数字员工` 等，未知项优雅兜底）及 `AGENT_TOOL_STEP_LABELS`（将底层工具名映射为商家可读中文步骤名，杜绝裸露英文 toolName）。
6. **五类前端交互组件 SSOT 契约（新增 `packages/shared/src/a2ui-actions.ts`，F-02）**：
   - 导出 `LIQUID_ACTION_KINDS`（`'LOCAL_UI' | 'INSPECT_NAV' | 'AGENT_CONTINUE' | 'DIRECT_API' | 'HITL_DECISION'`）与判别联合类型 `LiquidActionSpec`（及对应 Zod Schema）；
   - 导出白名单 `DIRECT_API` 动作键 `A2UI_DIRECT_API_KEYS`（967 先登记 `'compliance.rewrite'` / `'compliance.check'`）；
   - 导出站内路由白名单 `ALLOWED_MERCHANT_ROUTE_PREFIXES` 与守卫纯函数 `isAllowedMerchantPath(path)`，统一收口在 `@lingshu/shared`。

#### 2.1.2 数据流设计

**1. 聊天发送、SSE 续流与排队合并主链路**

```mermaid
sequenceDiagram
    participant U as 商家用户
    participant WB as WorkbenchPage
    participant SSE as sse-stream.ts (fetch)
    participant API as apps/api
    participant W as agent-worker

    U->>WB: 输入目标 + /技能 + 附件 + 发送
    alt 空态首条消息
        WB->>API: POST /agent/sessions (agentCode, visibilityScope)
        API-->>WB: 201 { id: sessionId }
    end
    WB->>API: POST /agent/sessions/:id/messages (content, fileIds, selectedSkillCodes, a2uiAction?, thinkingMode, idempotencyKey)
    alt 正常派发
        API-->>WB: 202 { mode: 'DISPATCHED', runId }
        WB->>SSE: 订阅 GET /agent/runs/:runId/stream (X-Store-Id, credentials)
        SSE-->>WB: step.update / thinking.delta / text.delta / a2ui.surface / compliance.annotate
        Note over WB,SSE: 断网/刷新 → ≤3s 携带 Last-Event-ID 重连续流；若遇 410 过期则短路回拉 getSessionDetail 同步快照
        SSE-->>WB: done { usagePoints, turnEndReason, nextRunId? }
        opt 存在 nextRunId（排队合并）
            WB->>SSE: 无缝续订 GET /agent/runs/:nextRunId/stream
        end
    else 同会话运行中排队合并
        API-->>WB: 202 { mode: 'QUEUED', activeRunId, queuePosition }
        WB->>U: 展示轻提示「上一轮正在执行，已自动排队接力」并保持订阅 activeRunId
    end
```

**2. HITL 原位 / 集中审批与行内改稿二次复检失败路径**

- 用户点击「确认执行」/「微调并批准」/「驳回」→ 前端生成 UUID `idempotencyKey` → `POST /api/v1/merchant/agent/approvals/:approvalId/decide`。
- **分支 A（合规复检未通过 422 `COMPLIANCE_BLOCKED`）**：后端返回 `meta.hits`（违规片段与法规依据），前端**保留编辑态与用户已输入内容**，在问题字段下方原位标红展示中文原因与替换建议。
- **分支 B（并发冲突 409 `HITL_APPROVAL_ALREADY_DECIDED` / `HITL_APPROVAL_EXPIRED`）**：前端 Toast 提示并立即调用 `GET /agent/approvals/:id` 刷新最新终态，原地收敛卡片并同步刷新角标。
- **分支 C（裁决成功 200）**：
  - 立即调用 `refreshPendingApprovalCount()` 刷新侧栏角标。
  - 若在 `/workbench`：卡片原地收敛为一行完成态；勾选了 `rememberPreference` 时，前端透传可选 `preferenceSummary`（未填则后端基于 `editDiff.changes` 自动兜底生成中文改稿偏好摘要，确保不静默丢弃），服务端返回 `preferenceCreatedId` 供收敛条展示「已沉淀至 AI 偏好 · 查看」并直达高亮定位（F-03）；若 `resume.mode === 'DISPATCHED'`，立即自动订阅 `resume.runId` 的 SSE 流续跑。
  - 若在 `/approvals` 详情抽屉：列表同步更新，若开启连续清零且存在下一条待审单，平滑切换至下一条。

#### 2.1.3 接口设计（FR-CHG-03：7 项后端最小增量契约）

所有商家端路由均挂载在 `/api/v1/merchant` 前缀下，复用 `requireMerchantAuth` 鉴权与 `ApiResult.ok` 统一信封。

| # | 接口 / 位置 | 增量变更内容 | 权限与兼容说明 |
|---|---|---|---|
| 1 | `registerAgentFileScenePolicies`（`packages/core-domains/src/file/file-scene-policy.registry.ts`） | 在共享 `packages/core-domains` 既有注册点直接注册 `bizDomain: 'agent', bizScene: 'chat_attachment'`（一处修改同时覆盖 `apps/api` 与 `apps/agent-worker`，F-06），`uploadMode: 'CLIENT_PRESIGN'`，`accessLevel: 'PRIVATE'`，`requiredPermissions: ['workspace.chat']`，允许 MIME：`image/jpeg`, `image/png`, `image/webp`, `application/pdf`, `application/vnd.openxmlformats-officedocument.wordprocessingml.document`, `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, `text/csv`, `text/markdown`, `text/plain`，`maxSizeBytes: 20 * 1024 * 1024`（图片 10MB 由前端即时校验与场景策略双重兜底）。 | 纯新增场景，不影响既有 `session_archive` |
| 2 | `POST /api/v1/merchant/agent/sessions/:sessionId/messages` | 请求体新增可选：`selectedSkillCodes: z.array(z.string().trim().min(1).max(64)).max(10).optional()`、`a2uiAction: A2UIUserActionSchema.optional()`。服务端对 `a2uiAction` 必调 `evaluateA2UIActionGuard`（拦截注入/高危写域，抛 422/403），合法后随 `workerClient.dispatchRun` 与 `QUEUE_COALESCE` 队列载荷透传至 `agent-worker`；Worker 将 `selectedSkillCodes` 写入 `user/message` 事件并注入本轮 Skill 提示，将 `a2uiAction` 序列化为受控结构化上下文供 Agent 续聊。 | 完全向后兼容（字段均为可选） |
| 3 | `GET /api/v1/merchant/agent/skills` | 新增可选查询参数 `includeOfficial?: 'true' \| 'false'`、`enabledOnly?: 'true' \| 'false'`。当 `includeOfficial=true` 时，并行读取平台/行业层（按当前租户行业匹配）与租户层技能，按 `skillCode` 合并（非锁定平台技能允许租户同名覆盖），当 `enabledOnly=true` 时仅返回 `enabled=true` 的项，每项附带 `scope`（`PLATFORM`/`INDUSTRY`/`TENANT`）供 `/` 技能菜单区分「官方 / 租户」。 | 不传参时行为与原接口 100% 一致 |
| 4 | `GET /api/v1/merchant/agent/approvals`、`GET /approvals/:approvalId` & `POST /approvals/:approvalId/decide` | 列表新增查询参数：`storeId?: StoreId`（仅老板生效）、`keyword?: string`（匹配 `title` / `summary`）、`sort?: 'created_desc' \| 'expires_asc'`（默认 `created_desc`，待我审批传 `expires_asc` 实现临期置顶）、`page?: number`（默认 1）、`pageSize?: number`（默认 20，最大 100）；返回新增 `total`、`page`、`pageSize`（同时保留 `items`）；列表与详情每项统一返回 `HitlApprovalViewDto`（含批量投影的 `requestedByName / decidedByName / storeName / agentName / actionLabel / authScope / estimatedCreditPoints / editableFields / canDecide / cannotDecideReason`）。`decide` 在 `rememberPreference === true` 且未显式传 `preferenceSummary` 时，基于 `editDiff.changes` 自动兜底生成中文偏好摘要并返回 `preferenceCreatedId?: TenantAgentMemoryId \| null`（F-03）。 | 保留 `items` 与原 `limit` 兼容旧调用；`preferenceCreatedId` 为纯增量返回字段 |
| 5 | **新增** `GET /api/v1/merchant/agent/approvals/pending-count` | `chatReadAuth`（`workspace.chat`, `allowFrozenReadonly: true`）。返回 `{ pendingCount: number }`：服务端仅统计 `status = 'PENDING' AND expires_at > NOW()` 且**当前用户有权裁决**的单据（自动过滤门店、角色权限及他人 `USER_PERSONAL` 单；`store_operator` 无审批权直接返回 `0`）。 | 专供 30s 轻量角标与首屏脉搏计数 |
| 6 | `GET /api/v1/merchant/agent/sessions` & `GET /api/v1/merchant/agent/sessions/:sessionId` | 1）列表与详情通过 `resolveAgentDisplayNames` 批量补充 `agentName / createdByName / storeName / canWrite`；列表批量查询当前页 `sessionId` 的活跃 Run（Redis `MGET`）与待审 `PENDING` 审批（PG `inArray`）以填充 `hasActiveRun / hasPendingApproval`；2）`getSessionDetail` 并发查询本会话 `hitl_approvals`，在 COS 归档回放后合并 `hitl_approval` / `temp_hire_confirm` 卡片的 `resolvedState`（含 `decidedByName`）；`projectDisplayMessages` 投影 `selectedSkillCodes` 与 `usagePoints`。 | 纯增量字段，完全向后兼容 |
| 7 | `GET /api/v1/merchant/agent/progressive-trust` | 批量投影补充 `agentName / storeName / actionLabel / upgradedByName`，返回 `ProgressiveTrustViewDto[]`。 | 纯增量字段，完全向后兼容 |

---

### 2.2 配置变更

无新增环境变量或外部配置项。复用现有环境变量与常量（`AGENT_MEMORY_TOKEN_BUDGET = 1000`、`HITL_PROGRESSIVE_TRUST_THRESHOLD = 5`、`HITL_DEFAULT_TTL_MS = 24h`）。

---

### 2.3 分模块详细设计

#### 2.3.1 后端增量模块（`apps/api` + `packages/db` + `packages/agent-runtime` + `apps/agent-worker`）

1. **批量可读名称投影助手与仓储补齐（新增 `apps/api/src/modules/agent/agent-projection.helpers.ts`，F-01）**：
   - 在 `packages/db/src/repositories/user.repository.ts` 与 `store.repository.ts` 分别新增 `findByIds(tx: TenantTx, tenantId: TenantId, ids)`（空数组早返回 `[]`，非空用 `tenantWhere(table, tenantId, inArray(table.id, ids))`）。
   - `resolveAgentDisplayNames(db, tx, tenantId, { userIds, storeIds, agentCodes })`：用户与门店在 `TenantTx` 内单次 `inArray` 批量查询；数字员工名优先查 `OFFICIAL_AI_AGENT_CATALOG`，若有未命中（租户/自定义预设）再在租户事务外经 `withPlatformAdminTransaction(db, ...)` 调用 `agentPresetRepository.listPresetsPlatform`，严守 `TenantTx`/`PlatformTx` 互斥红线与 T1/T2 隔离门禁。
   - `evaluateCanDecideApproval(ctx, row)`：纯函数，复刻 `loadAndAuthorizeApproval` 逻辑（门店范围 + `USER_PERSONAL` 仅发起人 + `hasPermission(ctx, row.requiredPermission)`），输出 `{ canDecide, cannotDecideReason }`，同时供 `listApprovals`、`getApproval` 与 `pending-count` 复用，**单一事实来源防口径漂移**。
2. **审批改稿偏好沉淀闭环（`apps/api/src/modules/agent/agent-hitl.helpers.ts` & `agent-hitl.service.ts`，F-03）**：
   - `writeHitlPreferenceMemoryInTx` 改为返回创建的 `TenantAgentMemoryId | null`；当 `rememberPreference === true` 且 `input.preferenceSummary` 缺失/为空时，基于 `editDiff.changes` 自动兜底生成简明中文偏好摘要（如 `将「标题」从「… 」调整为「…」`），杜绝静默 `return` 丢数据。
   - `decideApproval` 返回体补充 `preferenceCreatedId?: TenantAgentMemoryId | null`。
3. **`hitlApprovalRepository` 增量（`packages/db/src/repositories/hitl-approval.repo.ts`）**：
   - 扩展 `list` 支持 `keyword`（`ilike` 匹配 `title` / `summary`）、`sort`（`expires_asc` 按 `asc(expiresAt)`、`created_desc` 按 `desc(createdAt)`）及 `offset` 分页 + 同条件 `count`。
   - 新增 `listBySession(tx, tenantId, sessionId)`（供 `getSessionDetail` 合并回放终态）与 `listPendingBySessionIds(tx, tenantId, sessionIds)`（供 `listSessions` 批量标记 `hasPendingApproval`）。
   - 新增 `listActivePendingForCount(tx, tenantId, { storeId })`（仅查轻量投影列 `id, storeId, requestedBy, requiredPermission, checkpointRef`，由 `evaluateCanDecideApproval` 精确过滤计数，免全字段扫描）。
4. **Worker 与 Runtime 最小增量**：
   - `apps/api/src/modules/agent/agent-worker.client.ts`、`apps/agent-worker/src/internal-server.ts`、`apps/agent-worker/src/run-scheduler.ts`、`packages/agent-runtime/src/core/types.ts`、`packages/agent-runtime/src/core/engine-prepare.ts`：
     - 透传 `selectedSkillCodes` 与 `a2uiAction`。
     - 写 `user/message` 事件时落盘 `selectedSkillCodes`；写 `assistant/message` 事件时落盘本轮 `usagePoints`（取已结算或估算积分，与 `done.usagePoints` 同源）。
     - 若存在 `selectedSkillCodes`，在 Skill 注入阶段优先加载用户显式点选的已启用技能正文；若存在 `a2uiAction`，将其格式化为只读结构化用户意图段附加到当前轮上下文。

#### 2.3.2 `@lingshu/ui` A2UI v1.0 渲染底座与工作台原语（`packages/ui/src/ai/`）

严格遵循 `lingshu-ui-ux v4` 零紫色与画廊登记（U5）：所有视觉类均收敛在 `packages/ui` 内，并逐一登记至 `apps/web-admin/src/gallery/registry.ts`。

1. **统一液态容器与 5 类预置动作封闭封装（`packages/ui/src/ai/a2ui-renderer.tsx` & `liquid-action-button.tsx`，F-02）**：
   - `LiquidSurfaceFrame`：托管 4 态（`skeleton` / `streaming` / `interactive` / `converged`）与**唯一底部操作栏槽位 `footerActions`**（从结构上杜绝卡片套卡片与双排操作栏），锁定骨架最小高度防 CLS，≤ 280ms 块级淡入；收敛态折叠为单行事实摘要 + 轻操作链接。
   - **`LiquidActionButton` + `useLiquidActionDispatch()`**：业务卡不再散写任意 `onClick` 调后端，统一声明 `@lingshu/shared` 的判别联合类型 `LiquidActionSpec`（5 类动作），由唯一 Dispatcher 托管 Track 检查、`evaluateA2UIActionGuard`、幂等键生成、防连点锁、409 终态刷新、SSE 续订与角标刷新：
     - `LOCAL_UI`：`LocalCopyButton`（一键复制 + 1.5s `✓ 已复制`）、`Tabs` 切换、折叠开关，零网络请求。
     - `INSPECT_NAV`：强制经 `@lingshu/shared` 的 `isAllowedMerchantPath(path)` 校验白名单站内路由；工作台内强制仅唤起居中 `Modal`，严禁唤起 `Drawer`。
     - `AGENT_CONTINUE`：自动采集卡内 `formValues` → `evaluateA2UIActionGuard` 前端预检 → 自动生成 `idempotencyKey` → 调用 `onAgentContinue(action, readableIntent)` → 本地锁定 `triggered=true`（显示「已触发」防连点）。
     - `DIRECT_API`：仅 `lingshu.business` 允许，按白名单 `A2UI_DIRECT_API_KEYS`（`compliance.rewrite` / `compliance.check`）派发，框架统一托管 Loading、原位错误提示与卡片刷新。
     - `HITL_DECISION`：仅 `lingshu.business` 允许，强绑定 `approvalId` + `idempotencyKey`（支持传入 `preferenceSummary`），409 自动刷新终态，提交成功后原地收敛并接管 `resumeRunId` SSE 与角标刷新。
   - **双轨渲染与受控注册表**：
     - `lingshu.basic`：实现全部 16 个受控原语（`Column / Row / Card / Divider / Tabs / Text / Heading / Badge / Metric / Table / List / Callout / Button / TextField / Select / Checkbox`），支持 RFC 6901 JSON Pointer 数据绑定解析（`resolveJsonPointer(dataModel, path)`）。
     - `lingshu.business`：开放式注册表 `registerA2UIBusinessCard(cardName: A2UIBusinessComponentName, spec)` 强制受 `@lingshu/shared` 联合类型与 `allowedActionKinds` 约束，默认注册本次 7 张卡片并预留 968 `connector_auth` 外部注册点：
       1. `step_rail`（复用 `StepRail`）
       2. `hitl_approval`（独立组件 `HitlApprovalCard`，支持预览态 / 原位变形微调态 / 原位变形驳回态 / 已收敛态，严格「单卡单态单操作栏」）
       3. `temp_hire_confirm`（LITE 临时雇佣确认卡，等宽积分 + 单会话范围 + 升级引导）
       4. `credit_insufficient`（算力不足卡，可用/所需积分 + 「前往充值」主按钮）
       5. `compliance_rewrite`（多字段单卡收敛：顶部红/橙/绿摘要 + 锚点跳转 + `PASS` 字段默认折叠 + `TextMark` 原文高亮 + AI 一键改写全篇/单字段改写/失焦二次 DFA 复检 + 全部通过后显露「复制全文」`LOCAL_UI` 与「按此版本继续执行」`AGENT_CONTINUE`）
       6. `content_preview`（渠道标识 + 标题/正文 + 合规徽标 + 一键复制）
       7. `lead_handoff`（来源/目标员工可读名称 + 交接摘要 + 状态）
     - 未知组件、校验失败或主版本不兼容：原位渲染安全纯文本摘要卡片，绝不抛出未捕获异常。
2. **合规尾帧高亮文本组件（`packages/ui/src/ai/compliance-highlighted-text.tsx`）**：
   - 基于 UTF-16 `start/end` 区间将正文切片（处理重叠区间防越界），违规片段复用既有 `TextMark`（`BLOCK` → `danger`，`WARN` → `warning`），点击/悬停通过 `Popover` 展示中文法规依据与建议替换词，底部附聚合合规摘要条。
3. **`AiMarkdown` 轻量增强（`packages/ui/src/ai/ai-markdown.tsx`）**：
   - 核实并补齐代码块/文案块单块一键复制按钮与表格外层 `overflow-x-auto` 安全横向滚动（防 1000px 视口撑破文档流）。
4. **单轴工作台基础原语（`packages/ui/src/ai/workbench-primitives.tsx`）**：
   - 因 `apps/web-merchant` 严禁写颜色/字阶/圆角/阴影类（门禁 U4），将工作台特有的沉浸式布局与视觉容器（左侧可折叠会话轨道 `WorkbenchSidebar`、会话项状态呼吸点 `SessionListItem`、渐隐顶栏 `WorkbenchHeader`、智能粘底文档流 `WorkbenchMessageStream` 含「↓ 回到最新」胶囊、意图组装器外壳 `IntentComposerShell` 含顶部胶囊区 + 左下角 `leadingSlot` + 右下角主按钮、首屏「此刻需关注」脉搏带 `PulseStrip`）全部封装在 `@lingshu/ui` 并登记画廊。
5. **L3 零 Token 静态防漂移门禁（`scripts/constraints/ui-rules.mjs` & `ui-rules.test.mjs`，F-02）**：
   - **U7（工作台零抽屉门禁）**：在 `apps/web-merchant/src/pages/workbench/**` 与 `packages/ui/src/ai/**` 中，禁止导入或渲染 `Drawer`（仅允许 `Modal` / `AlertDialog`；`/approvals` 审批中心不在该目录，不受影响）。
   - **U8（A2UI 禁直调底层网络）**：在 `packages/ui/src/ai/**` 中，禁止出现 `fetch(`、`apiClient`、`window.open(`、`window.location`，强制所有网络与导航副作用走 5 类动作契约与宿主 Dispatcher 注入。

#### 2.3.3 商家端 `/workbench` 多会话 AI 工作台（`apps/web-merchant/src/pages/workbench/`）

目录拆分（每文件严格 ≤ 300 行，遵循铁律 10）：
- `WorkbenchPage.tsx`：顶层容器，统筹 URL 参数（`?agentCode=`、`?sessionId=&approvalId=`）、门店切换防呆（监听 `currentStoreId` 变化，刷新会话列表与偏好范围；若当前打开会话属于其他门店，自动切回新门店空态工作台）与三区布局。
- `useWorkbenchController.ts`：会话列表状态机、草稿按 `sessionId` 内存暂存（`Map<string, ComposerDraft>`）、后台会话未读完成红点（`unreadSessionIds: Set<string>`，当后台正在监听或轮询的会话完成且非当前会话时点亮，点入即消）、SSE 流订阅与断线 ≤ 3s 自动 `Last-Event-ID` 续流、排队 `done.nextRunId` 自动续订、`approvalId` 锚点平滑滚动。
- `WorkbenchSidebarPanel.tsx`：新建对话、搜索防抖、状态筛选（全部 / 进行中 / 待处理 / 已归档）、游标分页「加载更多」、重命名弹窗、单多店可见性切换（单店折叠为「仅自己可见 / 团队共享」，非老板映射 `STORE_SHARED` 防 403）、归档/恢复、删除二次确认（运行中禁用）。
- `WorkbenchEmptyCanvas.tsx`：移除旧 4 张 ERP 导航卡；渲染动态时段问候 + 居中意图组装器 + 「此刻需关注」液态脉搏带（老板/店长待审批条点击唤起**居中 `Modal` 快审**、进行中任务一键续流、算力归零/冻结前置「前往充值」、桌面端离线预留槽位）+ 角色自适应 3–4 个结构化意图启动器（点击填入输入框并聚焦）。
- `WorkbenchComposer.tsx`：一体化意图组装器，支持：
  - `/` 触发官方+租户已启用 Skill 浮层菜单（`↑/↓` + `Enter` + `Esc`），选中呈可移除胶囊，发送经 `selectedSkillCodes` 透传；
  - 拖拽文件 + `Ctrl/⌘+V` 粘贴图片，**前端即时校验格式与大小**（图片 `jpg/png/webp` ≤ 10MB、文档 `pdf/docx/xlsx/csv/md/txt` ≤ 20MB，单条 ≤ 10 个），通过后调用 `fileApi.presign({ bizDomain: 'agent', bizScene: 'chat_attachment', ... })` → `PUT` 直传 → `fileApi.confirm`；
  - 左下角独立保留 `leadingSlot`（供 968 零改动挂接连接器快选器，发送时预留透传 `selectedConnectorIds`）；
  - 深度思考开关（`AUTO` / `DEEP`）；发送 / 停止生成按钮；只读会话态（已归档或老板审计他人 `PRIVATE` 会话）与租户冻结态替换为柔和提示条。
- `WorkbenchMessageFeed.tsx`：单轴居中文档流（`max-w-[760px]`），智能粘底滚动（用户向上滚动超过 80px 暂停自动粘底并浮现「↓ 回到最新」）；用户气泡（技能胶囊 + 附件胶囊点击居中 Modal 预览大图 + 悬停「复制 / 填入重发」）；AI 无外框文档流（`AiReasoningBlock` + 工具中文步骤轨 + `ComplianceHighlightedText` / `AiMarkdown` + `A2UISurfaceRenderer` + 底部「复制内容」/ 本轮积分 `usagePoints` / 失败原位「重试」）。
- `AiPreferenceModal.tsx`：工作台顶栏「AI 偏好」**居中 `Modal`（`size="lg"`）**，展示 1000 Token 注入容量估算条（按中文≈1.5 Token、英文≈0.25 Token 估算）、4 类中文筛选胶囊、来源标签、适用员工、单多店范围与三角色严格权限控制（老板读写 `TENANT`/`STORE`；店长 `TENANT` 只读、读写所属 `STORE` 且单店新建自动落 `STORE`；执行专员全只读）；支持从审批收敛条「已沉淀至 AI 偏好 · 查看」直达并高亮最新项。
- `ApprovalInspectModal.tsx`：工作台内通用的**居中 `Modal`**，复用审批中心的结构化字段 Diff 与只读/快审视图，服务于首屏「待拍板」快审与历史收敛卡「查看详情 / 改稿对比」，彻底贯彻工作台零抽屉原则。

#### 2.3.4 商家端 `/approvals` 审批中心与侧栏角标（`apps/web-merchant/src/pages/approvals/` & `session/`）

1. **路由权限放宽（FR-CHG-01）**：
   - `apps/web-merchant/src/router/routes.tsx`：将 `/approvals` 的 `requiredPermissions` 从 `['content.publish', 'lead.handoff']` 调整为 `['workspace.chat']`。
   - `apps/web-merchant/src/App.tsx`：移除 `approvals` 的 `MerchantComingSoonPage` 占位，挂载 `<ApprovalsPage />`。
2. **侧栏角标轻量轮询（FR-13 / NFR-02）**：
   - 在 `MerchantSessionProvider`（`apps/web-merchant/src/session/merchant-session.tsx`）新增 `refreshPendingApprovalCount: () => Promise<void>` 与真实 `pendingApprovalCount` 状态：
     - 仅当 `user` 具备审批权限（`hasAnyPermission(user.role, ['content.publish', 'lead.handoff'])`）时启用；执行专员恒为 `0` 且不发请求。
     - 30s `setInterval` 轮询 `GET /api/v1/merchant/agent/approvals/pending-count`；监听 `visibilitychange`，`document.hidden` 时跳过请求，切回可见立即触发单次刷新；门店切换（`currentStoreId` 变化）或任意审批裁决后主动调用 `refreshPendingApprovalCount()`。
   - `buildMerchantNav`（`apps/web-merchant/src/layout/merchant-nav.ts`）角标上限格式化：`> 99` 显示 `'99+'`，`0` 不显示。
3. **审批中心页面（`apps/web-merchant/src/pages/approvals/`）**：
   - `ApprovalsPage.tsx`：按角色分流——老板/店长展示「待我审批（带计数）」「全部记录」「自动授权规则」三 Tab；执行专员仅展示「我发起的审批」只读视图。
   - `ApprovalsTableSection.tsx`：筛选栏（状态、多店才显门店下拉、关键词、刷新）+ `DataTable`（主行动作标题 + 次行发起人可读姓名、多店才显所属门店、数字员工可读名称、HITL 等级徽标、预计积分等宽数字、分级剩余有效期倒计时 `>1h` 显小时/`<1h` 暖橙显分钟、操作列 `sticky: 'right'`）+ `Pagination`。「待我审批」默认传 `sort=expires_asc` 临期置顶。
   - `ApprovalDetailDrawer.tsx`：640px 右侧 `Drawer`（审批中心属传统集中处理视图，按 PRD UI-02 保留 640px 抽屉）：顶部展示标题、状态、「上一条 / 下一条」待审切换与「前往原会话」（`/workbench?sessionId=...&approvalId=...`）；中部复用 `HitlApprovalCard` 核心原位改稿/合规复检/确认逻辑或只读态结构化字段 Diff（旧值删除线 → 新值高亮，零裸 JSON）；`USER_PERSONAL` 非本人单据禁用操作按钮并展示 CPY-06 提示；裁决完成后刷新列表与角标，待审态自动切入下一条。
   - `ProgressiveTrustTab.tsx`：消费 `GET /api/v1/merchant/agent/progressive-trust`，展示数字员工可读名、动作中文名、多店才显门店名、原样通过次数（等宽数字）、当前状态与 `Switch` 开关（开启自动执行前弹轻量 `AlertDialog` 确认影响，关闭即刻调用 `PUT /agent/progressive-trust` 撤回）。

---

### 2.4 供评审的代码设计（for review check）

因本 Feature 涉及后端增量投影、SSE 续流状态机、A2UI v1.0 双轨安全渲染底座与 5 类预置动作契约，核心骨架与代表性逻辑完整拆分为同目录代码设计附录 **[CODE_DESIGN.md](CODE_DESIGN.md)**，评审重点索引如下：

| 评审模块 | 关键不变量 / 风险点 | 附录锚点 |
|---|---|---|
| **M1：后端批量可读投影、`pending-count` 权限口径与偏好沉淀闭环** | `TenantTx`（`userRepository/storeRepository.findByIds`）与 `PlatformTx`（`agent_presets`）严格分离；`evaluateCanDecideApproval` 统一三处口径；`editDiff` 对齐 `HitlEditDiffSchema`；`decideApproval` 兜底 `preferenceSummary` 并返回 `preferenceCreatedId` | [CODE_DESIGN.md §M1](CODE_DESIGN.md#m1) |
| **M2：A2UI v1.0 四层防漂移底座与 5 类动作统一分发器** | `@lingshu/shared` `LiquidActionSpec` 判别联合类型 + `A2UI_DIRECT_API_KEYS`；`LiquidSurfaceFrame` 单 `footerActions` 槽位 + `LiquidActionButton` 统一护栏；受控 `registerA2UIBusinessCard`；未知组件与主版本不兼容降级不白屏 | [CODE_DESIGN.md §M2](CODE_DESIGN.md#m2) |
| **M3：`fetch` ReadableStream SSE 客户端与智能粘底续流** | `Last-Event-ID` 3s 内自动续流、忽略 `: keepalive`、**410 `AGENT_STREAM_EXPIRED` 短路回拉 `getSessionDetail` 快照**、`done.nextRunId` 无缝接力、401/403 统一拦截、用户上滑暂停自动粘底 | [CODE_DESIGN.md §M3](CODE_DESIGN.md#m3) |
| **M4：单多店可见性/偏好权限防 403 与切店防呆** | 单店非老板「团队共享」强制映射 `STORE_SHARED`；店长偏好新建单店自动落 `STORE`；多店切换门店时跨店会话自动回空态 | [CODE_DESIGN.md §M4](CODE_DESIGN.md#m4) |

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R-01：高频 `text.delta` 导致长会话（≥50 轮）卡顿或重排抖动** | 滚动掉帧、输入延迟 | 流式增量在 React state 中仅更新当前活跃消息对象，历史消息使用 `React.memo` 隔离；对 `text.delta` 采用 `requestAnimationFrame` 批合并（每帧最多一次 state flush）。 | 前端单测验证批合并 + 50 轮对话浏览器实测 |
| **R-02：审批并发双击或多人同时处理同一审批单** | 重复派发或状态冲突 | 前端提交强制携带唯一 `idempotencyKey` 并立即禁用按钮；后端已有分布式锁 + 乐观状态跃迁；前端捕获 409 `HITL_APPROVAL_ALREADY_DECIDED` / `EXPIRED` 后自动刷新终态并收敛卡片。 | 后端真机集成测试 + 前端 409 恢复单测 |
| **R-03：单店非老板角色误传 `TENANT_SHARED` 或店长误传 `scope: 'TENANT'` 触发 403** | 正常交互报错 | 将可见性与偏好范围映射逻辑抽为纯函数 `resolveSessionVisibilityForSubmit` / `resolveMemoryDefaultScope`，由单测覆盖 3 角色 × 单/多店 6 种组合。 | 前端单测矩阵 + 真机多角色实测 |
| **R-04：新增 `@lingshu/ui` 组件遗漏画廊登记、工作台误用 `Drawer` 或业务层误写视觉类/原生表单** | 触发 `pnpm check:constraints` U1–U5 + U7/U8 门禁失败 | 所有视觉样式与原生表单收口在 `packages/ui`，工作台交互严格走 5 类动作契约（超界必先与用户讨论）；开发完毕立即执行 `pnpm check:constraints`（含 U7/U8）与 `web-design-guidelines` 离线逐行审计。 | 自动化门禁脚本 + 逐行审计清单 |
| **R-05：`GET /agent/skills` 扩展破坏既有 971 测试断言** | 既有后端集成测试失败 | 新增 `includeOfficial` / `enabledOnly` 可选参数，缺省保持原仅返 `TENANT` 行为；并在真机 PG+Redis 跑完整个 `apps/api` agent 集成测试套件验证回归。 | 真机 PG+Redis 集成测试全绿 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| `apps/api` ↔ 既有 972/971 调用方与测试 | **完全向后兼容**。所有新增请求字段（`selectedSkillCodes`、`a2uiAction`、`includeOfficial`、`storeId`/`keyword`/`sort`/`page`）与返回投影字段均为可选/增量，既有字段语义不变。 | 无 breaking change | 建议先发 `packages/shared` + `apps/agent-worker` + `apps/api`，再发 `apps/web-merchant`（或单体同发） |
| `apps/api` ↔ 历史 COS 会话归档（Session Format v4） | **完全向后兼容**。历史存档中无 `selectedSkillCodes` / `usagePoints` 时，`projectDisplayMessages` 返回 `undefined`，前端优雅省略；`getSessionDetail` 通过 DB `hitl_approvals` 动态覆盖历史审批卡终态，不改写旧 COS 归档。 | 无 breaking change | 无需数据迁移 |
| `apps/web-merchant` ↔ 未来 968（连接器与专家工作台） | **前向预留**。`WorkbenchComposer` 预留 `leadingSlot` 与 `selectedConnectorIds` 透传；`A2UISurfaceRenderer` 预留 `registerA2UIBusinessCard('connector_auth', ...)`；`/workbench?agentCode=` 路由参数即刻生效。 | 无 breaking change | 968 上线时零改动挂接 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约、5 类动作 SSOT 与中文标签** | D-02, D-03, BR-09, F-02, F-04 | 修改：`packages/shared/src/agent.ts`, `packages/shared/src/hitl-handoff.ts`（新增 `HitlEditDiffSchema`）, `packages/shared/src/a2ui-catalog.ts`, `packages/shared/src/index.ts`<br>新增：`packages/shared/src/agent-labels.ts`, `packages/shared/src/a2ui-actions.ts`（`LiquidActionSpec`、`A2UI_DIRECT_API_KEYS`、`ALLOWED_MERCHANT_ROUTE_PREFIXES`、`isAllowedMerchantPath`） | 无 | 导出增量 DTO、`HitlEditDiffSchema`、回放 `resolvedState` Schema、5 类动作判别联合类型与全部中文标签字典；`pnpm --filter @lingshu/shared test` 通过 |
| **T2：后端 7 项最小增量契约与真机测试** | FR-CHG-03, D-02, D-03, D-04, F-01, F-03, F-06 | 修改：`packages/db/src/repositories/user.repository.ts`, `packages/db/src/repositories/store.repository.ts`, `packages/db/src/repositories/hitl-approval.repo.ts`, `packages/core-domains/src/file/file-scene-policy.registry.ts`, `packages/agent-runtime/src/core/session-format.ts`, `packages/agent-runtime/src/core/types.ts`, `packages/agent-runtime/src/core/engine-prepare.ts`, `apps/api/src/modules/agent/merchant-agent.routes.ts`, `apps/api/src/modules/agent/merchant-agent-governance.routes.ts`, `apps/api/src/modules/agent/agent.service.ts`, `apps/api/src/modules/agent/agent-session.service.ts`, `apps/api/src/modules/agent/agent-hitl.helpers.ts`, `apps/api/src/modules/agent/agent-hitl.service.ts`, `apps/api/src/modules/agent/agent-memory.service.ts`, `apps/api/src/modules/agent/agent-skill.service.ts`, `apps/api/src/modules/agent/agent-worker.client.ts`, `apps/agent-worker/src/internal-server.ts`, `apps/agent-worker/src/run-scheduler.ts`<br>新增：`apps/api/src/modules/agent/agent-projection.helpers.ts` | T1 | 7 项契约、`userRepository/storeRepository.findByIds`、`TenantTx`/`PlatformTx` 分离投影、`decideApproval` 偏好兜底与 `preferenceCreatedId` 返回全部落地；注入本地真实 PG + Redis 连接串跑通既有与新增集成测试（含 `pending-count`、可读投影、终态合并、偏好沉淀、`a2uiAction` 护栏拦截、技能合并、`chat_attachment` 直传），测试数据零残留 |
| **T3：`@lingshu/ui` A2UI v1.0 渲染底座、工作台原语、U7/U8 门禁与画廊登记** | D-07, BR-08, BR-11, NFR-03, F-02 | 新增：`packages/ui/src/ai/a2ui-renderer.tsx`, `packages/ui/src/ai/liquid-action-button.tsx`, `packages/ui/src/ai/a2ui-basic-primitives.tsx`, `packages/ui/src/ai/a2ui-business-cards.tsx`, `packages/ui/src/ai/hitl-approval-card.tsx`, `packages/ui/src/ai/compliance-rewrite-card.tsx`, `packages/ui/src/ai/compliance-highlighted-text.tsx`, `packages/ui/src/ai/workbench-primitives.tsx`, `packages/ui/src/ai/a2ui-renderer.test.tsx`<br>修改：`packages/ui/src/ai/ai-markdown.tsx`, `packages/ui/src/index.tsx`, `apps/web-admin/src/gallery/registry.ts`, `apps/web-admin/src/gallery/`（对应画廊展示块）, `scripts/constraints/ui-rules.mjs`, `scripts/constraints/ui-rules.test.mjs` | T1 | 实现 `LiquidSurfaceFrame`（单 `footerActions` 槽位）、`LiquidActionButton` + `useLiquidActionDispatch()` 5 类动作封闭分发、16 个 Basic 原语、7 张 Business 卡与受控注册表、合规尾帧高亮；新增导出 100% 登记画廊并带状态/安全/降级单测；U7/U8 静态门禁及单测通过 |
| **T4：商家端 Agent API、SSE 续流客户端与侧栏角标轮询** | D-01, D-06, FR-13, NFR-01, NFR-02, F-05 | 新增：`apps/web-merchant/src/api/agent-api.ts`, `apps/web-merchant/src/api/sse-stream.ts`, `apps/web-merchant/src/api/sse-stream.test.ts`, `apps/web-merchant/src/session/use-approval-badge.ts`<br>修改：`apps/web-merchant/src/session/merchant-session.tsx`, `apps/web-merchant/src/layout/merchant-nav.ts`, `apps/web-merchant/src/router/routes.tsx` | T2 | `fetch` SSE 解析器支持 `Last-Event-ID` 3s 重连、忽略 `: keepalive`、410 `AGENT_STREAM_EXPIRED` 短路回拉 `getSessionDetail` 快照与 `done.nextRunId`；`/approvals` 权限放宽至 `workspace.chat`；老板/店长 30s 静默轮询 + 隐藏暂停 + 99+ 格式化，专员不请求 |
| **T5：商家端 `/workbench` 多会话 AI 工作台与「AI 偏好」Modal** | FR-01~09, FR-14, D-05, BR-04, BR-10, BR-11 | 修改：`apps/web-merchant/src/pages/WorkbenchPage.tsx`<br>新增：`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`, `WorkbenchSidebarPanel.tsx`, `WorkbenchEmptyCanvas.tsx`, `WorkbenchComposer.tsx`, `WorkbenchMessageFeed.tsx`, `AiPreferenceModal.tsx`, `ApprovalInspectModal.tsx`, `workbench-rules.ts`, `workbench.test.tsx` | T3, T4 | 完成多任务会话轨道、液态首屏与脉搏带、意图组装器（`/` 技能、拖拽/粘贴附件前置校验、968 `leadingSlot`）、单轴智能粘底流、5 类动作闭环、AI 偏好居中 Modal、单多店折叠与切店防呆、全异常降级 |
| **T6：商家端 `/approvals` 审批中心与自动授权规则** | FR-10~12, FR-CHG-01, FR-CHG-02 | 新增：`apps/web-merchant/src/pages/approvals/ApprovalsPage.tsx`, `ApprovalsTableSection.tsx`, `ApprovalDetailDrawer.tsx`, `ProgressiveTrustTab.tsx`, `approvals.test.tsx`<br>修改：`apps/web-merchant/src/App.tsx` | T3, T4 | 完成老板/店长三 Tab（临期置顶 + 连续下一条清零）与执行专员「我发起的审批」只读视图、640px 详情抽屉与结构化 Diff、个人授权禁代批、渐进授权一键撤回 |
| **T7：双 UI 门禁、离线逐行审计与全链路验收** | NFR-03, NFR-04, NFR-05, AC-01~11, F-02 | 测试与审计核验（无业务功能新增） | T5, T6 | 1）`pnpm check:constraints`（L3 + U1–U5 + U7/U8）全绿；2）离线直读 `.agents/skills/web-design-guidelines/references/command.md` 对所有新增/修改 UI 文件逐行审计并输出 `file:line` 清单，P0/P1 清零；3）本地真机 PG+Redis+API+Worker 启动并在 1000/1280/1440/1920 视口逐条核验 AC-01~AC-11 |
