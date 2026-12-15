# Agent Runtime Harness 配置与数字员工能力编排闭环 技术方案

> Feature：953 | 有效需求来源：[PRD.md](../spec/PRD.md)（已确认定稿） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@288a41f` | 状态：已按评审意见修订（待复评）

[返回需求简报](../BRIEF.md) · [产品规格 PRD](../spec/PRD.md) · [代码设计附录](CODE_DESIGN.md)

## 需求依据与验收

本方案以 [PRD.md](../spec/PRD.md) 为唯一需求与验收真源，完整覆盖全部新增需求（FR-01~FR-08）、变更需求（CHG-01）、业务规则（BR-01~BR-12）、非功能要求（NFR-01~NFR-02）、已确认产品决策（PRD §11）与 14 项验收标准（AC-01~AC-14）。

- **核心闭环**：管理端独立详情页 `/agents/:agentCode`（「版本与能力编排 → 对话试跑 → 版本对比」）打通 11 项 Harness 护栏、8 类内置与协同工具、分工具协同目标白名单、外部连接器开关、真实动作源分级 HITL 覆写（精确 + 连接器通配 + 类别通配）、全平台单草稿静默自动保存、平台租户真实多轮对话试跑（含原位 HITL 审批）与路由就绪发布门禁。
- **不做范围**：不向商家端开放 Preset/Harness 覆盖；不在本需求内精配 11 位官方员工 Prompt；不改造商家端聊天工作台（留待 954）；不改动 960 历史商家会话 Fork 回放。
- **契约口径对齐说明**：PRD 个别条款中将 L2 简写为 `L2_CONFIRM`，全仓 SSOT（`packages/shared/src/hitl-handoff.ts`）真实枚举值为 `L2_INLINE_CONFIRM`，本方案严格沿用 `HITL_LEVELS = ['L1_AUTO', 'L2_INLINE_CONFIRM', 'L3_STRONG_APPROVAL']`，不引入别名；为避免仅具 `admin.agent.read` 的只读审计员直调 `GET /api/v1/admin/model-gateway/profiles`（`admin.model_gateway.read` 守卫）触发 403，本方案在 `admin-agent.routes.ts` 下新增由 `admin.agent.read` 守卫的 `GET /api/v1/admin/agent/chat-routing-profiles`，经只读 `modelRoutingQueryPort` 聚合返回对话类路由摘要。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **MVP 最小充分闭环**：优先复用现有底座——`agent_presets` / `agent_preset_versions` 表、`agent-preset.service.ts`、`streamSessionDualTrack` 双轨 SSE、`AgentSseStreamHub`、`agent-hitl.service.ts`、Redis Pub/Sub `publishTurnWake` 唤醒链路与 `@lingshu/ui` 组件库，仅在真实缺口处增量演进，不引入独立沙箱进程或额外缓存中间件。
2. **契约单一事实来源（SSOT）**：11 项 Harness 策略强 Zod Schema、8 类内置/协同工具字典、HITL 覆写键校验与层级匹配纯函数统一沉淀在 `@lingshu/shared`，前后端与 Runtime 零重复定义。
3. **写时强校验 + 运行时兜底**：API 写接口对 Harness 策略、工具码、协同白名单与 HITL 键执行严格 Zod 校验（越界/未知键直接 422），同时 Runtime 保留 `resolveHarnessRunPolicy` 钳制与硬红线兜底。
4. **物理三域隔离与租户安全**：平台试跑能力独立挂载在 `/api/v1/admin/agent/presets/:agentCode/test-*`，强制鉴权 `admin.agent.manage` 并硬编码 `tenantId = PLATFORM_TENANT_ID`、按操作者 `createdBy === admin.userId` 隔离写操作与 HITL 审批，严禁复用 `/api/v1/merchant/agent/*` 入口，严禁读写任何商业租户数据或凭据。
5. **UI 规范硬门禁（`lingshu-ui-ux` v4 + `web-design-guidelines`）**：
   - 严格遵循三层 Token（`packages/ui/src/tokens.css`）、零紫色、圆角/字阶/投影阶梯与零原生表单控件；
   - 全面复用 `@lingshu/ui` 现有导出：`Modal`、`AlertDialog`、`Tabs`、`Accordion`、`SelectInput`、`Combobox`、`Switch`、`Checkbox`、`RadioGroup`、`TextInput`、`Textarea`、`FormField`、`StatusBadge`、`Tag`、`InlineCallout`、`VersionDiffTable`、`SplitCompareLayout`、`AgentMechaIconPicker`、`HitlApprovalCard`、`WorkbenchMessageStream`、`AiChatComposer`、`StepRail`；
   - 仅新增 1 个共享展示原语 `TextLineDiff`（用于 Prompt 行级增删高亮 Diff）并按 U5 登记画廊 `apps/web-admin/src/gallery/registry.ts`；
   - 编码完成后执行全仓 `pnpm check:constraints`（U1–U5、T1–T2、L3）与 `web-design-guidelines` 离线逐行审计（P0/P1 清零）。

### 1.2 整体架构

```mermaid
flowchart TB
  subgraph AdminUI["apps/web-admin (/agents/:agentCode)"]
    T1["Tab1 版本与能力编排<br/>单草稿静默自动保存 + 高级治理"]
    T2["Tab2 对话试跑<br/>双轨SSE + HITL原位审批 + 配置快照"]
    T3["Tab3 版本对比<br/>中文分区Diff + TextLineDiff"]
    PM["基础档案 Modal / 发布与灰度确认"]
  end

  subgraph AdminAPI["apps/api (/api/v1/admin/agent/*)"]
    PS["agent-preset.service<br/>单草稿锁/乐观锁/路由门禁/缓存递增"]
    TS["admin-agent-test.service<br/>PLATFORM_TENANT_ID 试跑会话/消息/SSE/HITL"]
    HC["hitl-action-catalog<br/>内置治理 + 平台连接器快照聚合"]
  end

  subgraph Shared["packages/shared (SSOT)"]
    SH1["HarnessRunPolicyInputSchema (11项)"]
    SH2["AGENT_BUILTIN_TOOL_CATALOG (8类)"]
    SH3["resolveHitlActionOverride (3级通配)"]
  end

  subgraph Data["packages/db + Redis"]
    PG["PostgreSQL<br/>agent_presets / agent_preset_versions<br/>agent_sessions / hitl_approvals"]
    RD["Redis<br/>preset缓存版本号 + SSE Pub/Sub + TurnWake"]
  end

  subgraph Worker["apps/agent-worker + packages/agent-runtime"]
    PR["db-preset-resolver<br/>平台试跑支持 DRAFT/DISABLED"]
    EP["engine / engine-prepare<br/>memoryEnabled + keepRecentMessages<br/>allowedTools 协同门禁"]
    HG["db-hitl-gate<br/>3级通配解析 + 硬红线防降级"]
    CG["delegation / handoff<br/>4步协同目标校验"]
  end

  T1 & PM --> PS
  T1 --> HC
  T2 --> TS
  T3 --> PS
  PS & TS --> PG
  PS & TS --> RD
  RD -. "publishTurnWake" .-> Worker
  Worker --> PG
  PS & TS & Worker --> Shared
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D1：全平台单草稿原子保证 + 版本号单调递增** | 在 `agent_preset_versions` 增加部分唯一索引 `WHERE status = 'DRAFT'` + `create_idempotency_key` 唯一索引，并在 `agent_presets` 增加 `max_allocated_version`；所有版本写操作先 `SELECT ... FOR UPDATE` 锁 `agent_presets` 行。删除草稿直接物理删除，不复用版本号。 | 备选：对 `agent_preset_versions` 做软删除 `deleted_at`。代价是所有查询与唯一索引都要叠加 `deleted_at IS NULL`。主表维护 `max_allocated_version` 更简洁且天然串行化同员工并发写。 | 已定稿（对齐 BR-12、AC-14） | [§2.1.1](#211-数据结构设计)、[CODE_DESIGN §2](CODE_DESIGN.md#2-db-schema-与单草稿并发仓储) |
| **D2：草稿静默自动保存 + 乐观锁修订号（`config_revision`）** | `agent_preset_versions` 新增 `config_revision`（初始 1，仅内容实质变化时自增），`PATCH` 必传 `expectedRevision`；值未变化时幂等返回 200 不递增 `config_revision` 且不改 `updated_at`。冲突返回 `409 AGENT_PRESET_VERSION_CONFLICT` 及服务端最新快照。 | 备选：用 `updated_at` 时间戳做乐观锁。代价是毫秒精度碰撞与语义不如整型修订号清晰；`config_revision` 同时可复用为旧试跑会话只读判定依据。 | 已定稿（对齐 AC-09、AC-11、AC-14） | [§2.1.3](#213-接口设计)、[CODE_DESIGN §4](CODE_DESIGN.md#4-管理端-preset-服务与乐观锁防冲突) |
| **D3：草稿修改后旧试跑会话只读与待审批失效** | `agent_sessions` 新增 `preset_config_revision` 与 `preset_snapshot_json`（仅平台试跑会话写入）。草稿内容更新或删除时，在同事务中将对应 `(agentCode, version)` 在 `PLATFORM_TENANT_ID` 下的 `PENDING` 审批置为 `CANCELLED`；发送消息或提交审批前核对 `session.presetConfigRevision === currentVersion.configRevision`，不等即返 `409 AGENT_TEST_SESSION_STALE`。 | 备选：仅前端对比时间戳禁用输入。代价是无法防并发接口绕过与旧审批误执行，服务端事务内原子失效更可靠。 | 已定稿（对齐 PRD §11-3、AC-11） | [§2.1.2](#212-数据流设计)、[CODE_DESIGN §5](CODE_DESIGN.md#5-平台试跑会话与原位-hitl-服务) |
| **D4：平台试跑物理独立入口 + 复用底层会话/SSE/HITL 引擎（无副作用分支）** | 新增 `/api/v1/admin/agent/presets/:agentCode/test-*` 端点，强制 `admin.agent.manage` 与 `PLATFORM_TENANT_ID` + `createdBy === admin.userId` 操作者绑定，底层直接复用 `agentTurnRepository.intakeMessage`、`streamSessionDualTrack`、`agentHitlService.decideApproval`。针对 `decideApproval` 增加仅限内部调用的 `platformTestMode: true` 分支（二次断言 `PLATFORM_TENANT_ID` + `admin.agent.manage` + `approval.requestedBy === admin.userId`，跳过商家业务权限检查与渐进授权/自动放行写回），保持 `TenantContext` 与 `ROLE_PERMISSIONS.platform_admin` 纯净。 | 备选：复写一套轻量同步对话循环，或向 `platform_admin` 注入商家权限。前者与线上 Durable Turn / 双轨 SSE / HITL 恢复分叉，后者破坏平台/租户权限隔离。 | 已定稿（对齐 BR-08、BR-09、AC-03、AC-06、AC-11） | [§2.1.3](#213-接口设计)、[CODE_DESIGN §5](CODE_DESIGN.md#5-平台试跑会话与原位-hitl-服务) |
| **D5：分级 HITL 覆写 3 级通配、硬红线防降级与卡片来源透传** | 在 `@lingshu/shared` 沉淀纯函数 `resolveHitlActionOverride`，按 `精确 > connector.{id}.* > connector.write.* > 工具默认` 解析并返回 `matchSource` / `matchedKey`；在 `AgentToolGovernanceSpec` 与 `DynamicToolGovernanceSnapshot` 正式新增可选 `isHardRedline?: boolean`（缺省按 `hitlLevel === 'L3_STRONG_APPROVAL'` 且动态工具 `allowAutoApproveOverride === false` 判定硬红线）禁止覆写降级；同步扩展 `.strict()` 的 `A2UI_BUSINESS_COMPONENT_SCHEMAS.hitl_approval` 与 `HitlApprovalCard` 展示命中来源。 | 备选：仅支持精确匹配，或前端反查配置表推导来源。无法满足通配管控与运行态实时真源展示（FR-04、AC-13）。 | 已定稿（对齐 BR-06、AC-03、AC-13） | [§2.3.1](#231-共享契约层packagesshared)、[CODE_DESIGN §1](CODE_DESIGN.md#1-共享契约与纯函数packagesshared) |
| **D6：详情页路由 `/agents/:agentCode` 与侧栏高亮** | 在 `apps/web-admin/src/App.tsx` 注册 `/agents/:agentCode`（对齐 PRD 路径），列表页保持 `/agent-templates`，侧栏导航通过 `/agents/` 前缀匹配高亮「数字员工」项，面包屑返回 `/agent-templates` 并补齐单测。 | 备选：把列表页路由整体改为 `/agents`。改动范围波及现有导航书签与测试，按最小变更原则仅新增详情路由。 | 已定稿（零破坏性） | [§2.3.5](#235-管理端前端appsweb-admin--packagesui) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增单份迁移脚本 `packages/db/migrations/0028_agent_preset_closure.sql`（严禁物理外键 `FOREIGN KEY` / `REFERENCES`，全字段强制中文 `COMMENT`）：

1. **`agent_presets` 增量字段**：
   - `max_allocated_version INTEGER NOT NULL DEFAULT 0`：已分配的最大版本号，创建新版本时在行锁下原子 `+1`，确保删除草稿后版本号严格单调递增不复用（迁移时按现有 `MAX(version)` 回填）。
2. **`agent_preset_versions` 增量字段与索引**：
   - `delegate_target_codes JSONB DEFAULT NULL`：多员工协同委派目标白名单（`string[] | null`，`NULL` 表示不限，非空数组表示严格白名单）。
   - `handoff_target_codes JSONB DEFAULT NULL`：跨会话业务移交目标白名单（`string[] | null`，`NULL` 表示不限，非空数组表示严格白名单）。
   - `last_tested_at TIMESTAMPTZ DEFAULT NULL`：平台试跑最近一次成功发起轮次的时间；写回该字段时**不更新 `updated_at`**（AC-11）。
   - `config_revision INTEGER NOT NULL DEFAULT 1`：乐观锁与配置修订号，仅当版本配置发生实质变更时自增 1。
   - `create_idempotency_key TEXT DEFAULT NULL`：创建草稿幂等键，配合部分唯一索引防止弱网重试或自动派生重复建版。
   - 部分唯一索引 `uq_agent_preset_versions_single_draft ON agent_preset_versions (agent_code) WHERE status = 'DRAFT'`：数据库级兜底“每位员工全平台最多 1 份草稿”。
   - 部分唯一索引 `uq_agent_preset_versions_create_idem ON agent_preset_versions (agent_code, create_idempotency_key) WHERE create_idempotency_key IS NOT NULL`。
3. **`agent_sessions` 增量字段**：
   - `preset_config_revision INTEGER DEFAULT NULL`：创建平台试跑会话时记录的版本 `config_revision`，用于判定草稿修改后旧试跑会话是否失效只读。
   - `preset_snapshot_json JSONB DEFAULT NULL`：创建平台试跑会话时固化的轻量只读配置快照（路由中文名与 Key、工具列表、协同白名单、11 项 Harness 策略、HITL 覆写条数），供历史试跑会话精确回显当时的配置（AC-11）。商业租户会话保持 `NULL`，零存储开销。

#### 2.1.2 数据流设计

##### 1. 单草稿静默自动保存与自动派生流（FR-05, BR-12, AC-09, AC-14）

```mermaid
sequenceDiagram
  actor Admin as 平台管理员
  participant UI as Tab1 编排表单
  participant API as admin-agent.routes
  participant SVC as agent-preset.service
  participant PG as PostgreSQL

  alt 当前为正式版且无草稿（首次有效修改）
    Admin->>UI: 修改 Prompt / 路由 / 工具 / 护栏
    UI->>UI: 文本450ms防抖(避开IME组词) / 开关立即触发
    UI->>API: POST /presets/:code/versions { cloneFromVersion, createIdempotencyKey, ...fields }
    API->>SVC: createVersion
    SVC->>PG: SELECT agent_presets FOR UPDATE
    alt 已有其他草稿
      SVC-->>API: 409 AGENT_PRESET_DRAFT_EXISTS { draftVersion }
      API-->>UI: 保留本地输入 + 提示冲突
    else 无草稿（或命中相同 createIdempotencyKey）
      SVC->>PG: max_allocated_version + 1 & INSERT DRAFT (rev=1)
      SVC-->>API: 201 { versionRow }
      API-->>UI: 无缝切到新草稿并保持输入焦点
    end
  else 当前为未灰度草稿（原地编辑）
    Admin->>UI: 连续修改或批量应用 HITL 规则
    UI->>API: PATCH /presets/:code/versions/:ver { expectedRevision, ...fields }
    API->>SVC: updateDraftVersion
    SVC->>PG: SELECT agent_presets FOR UPDATE + 校验 status=DRAFT & rev=expectedRevision
    alt 修订号不匹配 / 已转灰度或发布
      SVC-->>API: 409 AGENT_PRESET_VERSION_CONFLICT { latestVersion }
      API-->>UI: 保留本地输入 + 提示重新加载核对差异
    else 语义值无变化
      SVC-->>API: 200（不改 updated_at / config_revision）
    else 有实质变更
      SVC->>PG: UPDATE version (rev+1, updated_at=now)
      SVC->>PG: CANCEL 该版 PLATFORM_TENANT_ID 的 PENDING 试跑审批
      SVC->>SVC: bumpPresetCache(agentCode)
      SVC-->>API: 200 { versionRow }
      API-->>UI: 静默更新本地 revision（无 Toast 打断）
    end
  end
```

##### 2. 平台真实对话试跑与原位 HITL 审批流（FR-06, BR-08~BR-10, AC-03, AC-06, AC-11）

1. **创建试跑会话**：管理员在 Tab 2 选定目标 `presetVersion` → `POST /api/v1/admin/agent/presets/:agentCode/test-sessions` → 在 `PLATFORM_TENANT_ID` 下创建 `agent_sessions`（写入 `agentCode`、`presetVersion`、`presetConfigRevision`、`presetSnapshotJson`、`createdBy = admin.userId`）。
2. **发起试跑轮次**：`POST .../test-sessions/:sessionId/messages` → 校验会话归属 `PLATFORM_TENANT_ID` + `agentCode` + `createdBy === admin.userId` → 校验当前版本仍存在且 `configRevision === session.presetConfigRevision`（否则 409 `AGENT_TEST_SESSION_STALE`，文案 COPY-14） → 跳过商业余额/套餐门禁 → 写 `agent_turns` + `agent_events` → 同事务外/内独立更新 `agent_preset_versions.last_tested_at = now`（**仅改 `last_tested_at`，不改 `updated_at`**） → 发布 Redis `publishSessionCommitted` + `publishTurnWake`。
3. **Worker 真实执行**：`agent-worker` 抢占 Turn → `db-preset-resolver` 识别 `PLATFORM_TENANT_ID + pinnedVersion` 允许解析 `DRAFT` 及 `DISABLED` 员工（若 `pinnedVersion` 已被删则直接报错不回退正式版） → `prepareRunContext` 执行 `memoryEnabled` 与 `keepRecentMessages` → `engine` 按 `allowedTools` 与 `allowExternalConnectors` 挂载工具，并经 `collaboration-call.ts` 将 `agentCode`、`delegateTargetCodes`、`handoffTargetCodes`、`hitlActionOverrides` 透传给协同适配器（平台试跑跳过协同积分余额与套餐预检） → `db-hitl-gate` 与 `agent-handoff.service` 均按 3 级优先级解析覆写（平台试跑跳过 `progressiveTrust` 查询与自动降级），若命中 `L2_INLINE_CONFIRM`/`L3_STRONG_APPROVAL` 则挂起并推送含 `hitlMatchSource` 与 `hitlMatchedKey` 的 `hitl_approval` A2UI 卡片。
4. **原位 HITL 决策**：管理员在 Tab 2 卡片点击批准/修改参数后批准/拒绝 → `POST .../test-approvals/:approvalId/decide` → 校验 `tenantId === PLATFORM_TENANT_ID`、`requestedBy === admin.userId`（防其他运营接管）、所属试跑会话未过期（`presetConfigRevision` 一致） → 以内部选项 `{ platformTestMode: true }` 委托 `agentHitlService.decideApproval`（跳过商家权限检查与渐进授权/自动放行写回）写 `agent_signals` 并发布 `publishTurnWake` 恢复执行。

#### 2.1.3 接口设计

所有接口均在 `/api/v1/admin/agent/*` 下注册，严格区分 `admin.agent.read`（只读）与 `admin.agent.manage`（写与试跑）。

| 方法与路径 | 权限 | 请求契约要点 | 响应与错误码要点 |
|---|---|---|---|
| `GET /api/v1/admin/agent/presets/:agentCode` | `read` | 路径参数 `agentCode` | 返回 `AgentPresetDto`（含最新 `publishedVersion`、`canaryVersion`、关联套餐摘要），供详情页直达刷新加载 |
| `POST /api/v1/admin/agent/presets` | `manage` | 扩展 `allowExternalConnectors`、`delegateTargetCodes`、`handoffTargetCodes`、`harnessPolicy`（11 项强校验）、`hitlActionOverrides`（合法键强校验）；`modelProfileKey` 校验为 `CHAT` 类型 | `201` 返回 `{ preset, version }`；越界/非法键/非 `CHAT` 路由返回 `422` 字段级错误 |
| `POST /api/v1/admin/agent/presets/:agentCode/versions` | `manage` | 统一作为新建、克隆与正式版首次修改自动派生草稿的唯一端点；新增 `allowExternalConnectors`、`delegateTargetCodes`、`handoffTargetCodes`、`createIdempotencyKey?`、`cloneFromVersion?` | 原子检查无现有 `DRAFT`（已存在返 `409 AGENT_PRESET_DRAFT_EXISTS` 并附 `draftVersion`；命中同 `createIdempotencyKey` 幂等返回），`201` 返回新草稿（含 `configRevision: 1`） |
| `PATCH /api/v1/admin/agent/presets/:agentCode/versions/:version` | `manage` | **新增**：`expectedRevision`（必填）+ 全量可编辑配置字段（全部强 Zod 校验） | 仅允许未灰度 `DRAFT`；`CANARY` 返 `409 AGENT_PRESET_VERSION_LOCKED`；`PUBLISHED`/`ARCHIVED` 返 `409 AGENT_PRESET_VERSION_IMMUTABLE`；修订号不等返 `409 AGENT_PRESET_VERSION_CONFLICT`（附服务端最新快照）；无实质差异返 `200` 且不改 `updatedAt`/`configRevision` |
| `DELETE /api/v1/admin/agent/presets/:agentCode/versions/:version` | `manage` | **新增**：query/body 可选 `expectedRevision` | 仅允许未灰度 `DRAFT`；校验修订号后删除草稿并失效其待审批试跑卡片；`200 { deletedVersion }` |
| `POST /api/v1/admin/agent/presets/:agentCode/versions/:version/publish` | `manage` | 扩展可选 `expectedRevision`、`expectedPublishedVersion` | 前置路由就绪校验：路由停用/非 `CHAT` 返 `422 AGENT_PRESET_ROUTING_UNAVAILABLE`；修订或正式版基准变更返 `409 AGENT_PRESET_VERSION_CONFLICT`；成功归档原正式版（若目标原为灰度则清灰度，否则保留原灰度），递增缓存版本号 |
| `POST /api/v1/admin/agent/presets/:agentCode/versions/:version/canary` | `manage` | 沿用现有带 `:version` 路由；开启传 `{ canaryPercent, canaryTenantIds?, expectedRevision? }`；关闭传 `{ disable: true, canaryPercent: 0, cloneToDraft?: boolean }` | 无正式版直接拦 `422 AGENT_PRESET_PUBLISH_REQUIRED_BEFORE_CANARY`；已有其他灰度拦 `409 AGENT_PRESET_CANARY_ALREADY_ACTIVE`；开启前做路由就绪校验；`disable: true` 归档原灰度版，若 `cloneToDraft: true` 且无草稿则同事务克隆新草稿；`200` 返回 `{ preset: AgentPresetDto, clonedDraftVersion?: AgentPresetVersionDto }` |
| `GET /api/v1/admin/agent/chat-routing-profiles` | `read` | 无 | **新增**：由 `admin.agent.read` 守卫，经 `modelRoutingQueryPort` 返回全部 `CHAT` 类模型路由摘要（`profileKey`、`displayName`、`description`、`status`、`capabilitiesSummary`），确保只读审计员无 `admin.model_gateway.read` 也可正常查看中文路由名 |
| `GET /api/v1/admin/agent/hitl-action-catalog` | `read` | 无 | **新增**：返回 `{ builtinActions, connectorGroups, categoryWildcards }`（聚合平台已启用连接器 `toolsSnapshot`） |
| `GET /api/v1/admin/agent/presets/:agentCode/test-sessions` | `manage` | query `presetVersion?` | **新增**：列出当前管理员在 `PLATFORM_TENANT_ID` 下该员工的试跑会话（含 `presetVersion`、`presetConfigRevision`、`isStale`、`presetSnapshot`） |
| `POST /api/v1/admin/agent/presets/:agentCode/test-sessions` | `manage` | `{ presetVersion, title? }` | **新增**：创建平台试跑会话，锁定 `presetConfigRevision` 与 `presetSnapshot` |
| `DELETE /api/v1/admin/agent/presets/:agentCode/test-sessions/:sessionId` | `manage` | 路径参数 | **新增**：删除本人创建的平台试跑会话 |
| `GET /api/v1/admin/agent/presets/:agentCode/test-sessions/:sessionId/messages` | `manage` | query `beforeSeq?`, `limit?` | **新增**：返回历史消息、配置快照、待审批卡状态及 `isStale` 标记 |
| `POST /api/v1/admin/agent/presets/:agentCode/test-sessions/:sessionId/messages` | `manage` | `{ content, thinkingMode?, idempotencyKey? }` | **新增**：校验未过期后发起真实对话并更新 `last_tested_at`（不改 `updated_at`），返 `202 { turnId, sessionId }` |
| `GET /api/v1/admin/agent/presets/:agentCode/test-sessions/:sessionId/stream` | `manage` | query `lastEventId?` / Header `Last-Event-ID` | **新增**：复用 `streamSessionDualTrack` 推送双轨 SSE |
| `POST /api/v1/admin/agent/presets/:agentCode/test-turns/:turnId/cancel` | `manage` | 路径参数 | **新增**：停止本人平台试跑轮次生成 |
| `POST /api/v1/admin/agent/presets/:agentCode/test-approvals/:approvalId/decide` | `manage` | 复用 `DecideApprovalBodySchema` | **新增**：校验平台身份、`requestedBy === admin.userId`、会话未过期后提交原位 HITL 决策并唤醒恢复 |

---

### 2.2 配置变更

无新增环境变量或外部配置项。沿用现有 `DATABASE_URL`、`REDIS_URL`、模型网关路由配置与连接器快照表。

---

### 2.3 分模块详细设计

#### 2.3.1 共享契约层（`packages/shared`）

- **`packages/shared/src/agent.ts`**：
  - `AGENT_HARNESS_CEILINGS` 补充 `keepRecentMessages: { default: 6, min: 2, max: 30 }`。
  - `HarnessRunPolicyInput` 与 `ResolvedHarnessRunPolicy` 补充 `memoryEnabled`（默认 `true`）与 `keepRecentMessages`（默认 `6`）。
  - 新增 `DEFAULT_HARNESS_RUN_POLICY` 常量与严格 `HarnessRunPolicyInputSchema`（`.strict()`，拒绝未知键与越界数值，所有字段返回中文可读错误文案）。
  - 新增 `AGENT_BUILTIN_TOOLS`（8 类工具码数组）、`AgentBuiltinToolCodeSchema` 与 `AGENT_BUILTIN_TOOL_CATALOG`（含中文名、分类 `CORE | CONNECTOR | COLLABORATION`、一句话说明）。
- **`packages/shared/src/hitl-handoff.ts`**：
  - 新增 `isValidHitlActionOverrideKey(key)` 与 `HitlActionOverrideKeySchema`：正则初筛 `^[a-z][a-z0-9._*-]{1,127}$`，并严格限定 `*` 仅能唯一出现在 `connector.write.*` 或 `connector.<connectorId>.*` 末尾。
  - 新增 `HitlActionOverrideMapSchema`（`z.record(HitlActionOverrideKeySchema, HitlLevelSchema)`）、`HitlOverrideMatchSourceSchema` 与中文展示字典 `HITL_MATCH_SOURCE_LABELS`（`EXACT -> '精确规则'`、`CONNECTOR_WILDCARD -> '连接器范围'`、`CATEGORY_WILDCARD -> '全局范围'`、`TOOL_DEFAULT -> '工具默认'`）。
  - 新增纯函数 `resolveHitlActionOverride(actionType, overrides, opts?)`，返回 `{ level, matchSource, matchedKey }`，优先级固定为 `EXACT > CONNECTOR_WILDCARD > CATEGORY_WILDCARD > TOOL_DEFAULT`。
  - 新增 `BUILTIN_HITL_ACTION_CATALOG`（含 `agent.handoff`）与 `HITL_CATEGORY_WILDCARD_CATALOG`（含 `connector.write.*`）。
- **`packages/shared/src/a2ui-catalog.ts`**：
  - `A2UI_BUSINESS_COMPONENT_SCHEMAS.hitl_approval`（`.strict()`）新增可选字段 `hitlMatchSource: HitlOverrideMatchSourceSchema.optional()` 与 `hitlMatchedKey: z.string().max(128).nullable().optional()`，确保强校验通过且向后兼容商家端既有审批卡。
- **`packages/shared/src/errors.ts`**：
  - 补充错误码：`AGENT_PRESET_DRAFT_EXISTS`、`AGENT_PRESET_VERSION_LOCKED`、`AGENT_PRESET_VERSION_IMMUTABLE`、`AGENT_PRESET_VERSION_CONFLICT`、`AGENT_PRESET_ROUTING_UNAVAILABLE`、`AGENT_PRESET_PUBLISH_REQUIRED_BEFORE_CANARY`、`AGENT_PRESET_CANARY_ALREADY_ACTIVE`、`AGENT_TEST_SESSION_STALE`。
- **`packages/shared/src/agent.ts`（`AgentPresetVersionDto` 唯一落点）**：
  - `AgentPresetVersionDto` 补充 `delegateTargetCodes: readonly string[] | null`、`handoffTargetCodes: readonly string[] | null`、`lastTestedAt: string | null`、`configRevision: number`。

#### 2.3.2 数据库与仓储层（`packages/db`）

- **`packages/db/migrations/0028_agent_preset_closure.sql`** 与 **`packages/db/src/schema/agent.ts`**：按 §2.1.1 补齐字段、索引与全中文 `COMMENT`。
- **`packages/db/src/repositories/agent-preset.repo.ts`**：
  - 新增 `lockPresetByCodePlatform(tx, agentCode)`（`SELECT ... FROM agent_presets WHERE agent_code = $1 AND deleted_at IS NULL FOR UPDATE`）。
  - `createVersionPlatform` 补齐持久化 `allowExternalConnectors`、`delegateTargetCodes`、`handoffTargetCodes`、`createIdempotencyKey`，并同步递增 `agent_presets.max_allocated_version`。
  - 新增 `findDraftVersionPlatform(tx, agentCode)`、`findVersionByCreateIdempotencyKeyPlatform(tx, agentCode, key)`、`updateDraftVersionPlatform(tx, input)`、`deleteDraftVersionPlatform(tx, agentCode, version)`、`touchVersionLastTestedAtPlatform(tx, agentCode, version, testedAt)`（**仅更新 `last_tested_at`，显式不改 `updated_at`**）。
- **`packages/db/src/repositories/agent-session.repo.ts` & `hitl-approval.repo.ts`**：
  - `agentSessionRepository.create` 支持写入可选 `presetConfigRevision`、`presetSnapshotJson`。
  - `hitlApprovalRepository` 新增 `cancelPendingByPresetVersion(tx, tenantId, agentCode, presetVersion, reason)`：在平台试跑租户下批量取消该版本旧试跑会话中全部 `PENDING` 审批，并记录失效原因。

#### 2.3.3 运行时与 Worker 层（`packages/agent-runtime` & `apps/agent-worker`）

- **`packages/agent-runtime/src/ports/extension-ports.ts` & `core/tool-governance-registry.ts`**：
  - `ResolvedAgentPreset` 补充 `delegateTargetCodes: readonly string[] | null`、`handoffTargetCodes: readonly string[] | null`。
  - `AgentToolGovernanceSpec` 与 `DynamicToolGovernanceSnapshot` 正式新增可选字段 `readonly isHardRedline?: boolean`；硬红线判定规则统一为：动态工具 `dynGov.isHardRedline === true || (dynGov.hitlLevel === 'L3_STRONG_APPROVAL' && dynGov.allowAutoApproveOverride === false)`，静态工具 `staticSpec.isHardRedline === true || staticSpec.hitlLevel === 'L3_STRONG_APPROVAL'`。
  - 扩展协同端口入参：`DelegationDispatchInput` 新增 `parentAgentCode: string`、`delegateTargetCodes?: readonly string[] | null`；`InitiateHandoffInput` 新增 `handoffTargetCodes?: readonly string[] | null`、`hitlActionOverrides?: Readonly<Record<string, HitlLevel>>`。
- **`packages/agent-runtime/src/adapters/db-preset-resolver.ts`**：
  - `resolve(ctx, agentCode, opts)`：
    - 当 `ctx.tenantId === PLATFORM_TENANT_ID && opts?.pinnedVersion !== undefined` 时，允许解析 `status === 'DISABLED'` 的员工及任意状态（含 `DRAFT`）的指定版本，且若该版本不存在直接抛 `AGENT_PRESET_VERSION_NOT_FOUND`（**不回退 `publishedVersion`**，满足 AC-09）。
    - 商业租户逻辑保持不变（要求 `ACTIVE`，老会话 `pinnedVersion` 缺失时回退 `publishedVersion`）。
  - 返回 `delegateTargetCodes`、`handoffTargetCodes`。
- **`packages/agent-runtime/src/core/engine.ts` & `engine-prepare.ts` & `collaboration-call.ts`**：
  - `engine.ts`：
    - `allowExternalConnectors === false` 时从 `effectiveAllowedTools` 强制过滤掉 `connector_load`；`true` 时若存在 `capabilityProvider` 自动补充 `connector_load`。
    - 移除 `handoff_to_agent` / `delegate_to_agent` 无条件挂载：仅当 `preset.allowedTools` 显式包含对应工具码且满足 `collab && !input.dryRun`（且委派深度 `< 2`）及子任务交集约束时挂载。
    - 将 `policy`、`preset.allowExternalConnectors`、`preset.delegateTargetCodes`、`preset.handoffTargetCodes`、`preset.hitlActionOverrides` 传入 `prepareRunContext` 与 `pluginCtx.state`。
  - `collaboration-call.ts`：`bindCollaborationCall` 从 `run` / `run.state` 读取并透传 `parentAgentCode`、`delegateTargetCodes`、`handoffTargetCodes`、`hitlActionOverrides` 给 `delegation.dispatchBatch` 与 `handoff.initiateHandoff`。
  - `engine-prepare.ts`：
    - `policy.memoryEnabled === false` 时跳过 `deps.memorySlot.buildMemorySummary`，不查库、不注入 L3 记忆块。
    - `compactHistoryIfNeeded` 优先使用 `policy.keepRecentMessages`（覆盖 `deps.keepRecentMessages`）。
    - `allowExternalConnectors === false` 时跳过外部连接器目录注入。
- **`packages/agent-runtime/src/adapters/db-hitl-gate.ts` & `core/tool-plane.ts` & `adapters/agent-handoff.service.ts`**：
  - `db-hitl-gate.ts`：
    - 统一调用 `@lingshu/shared` 的 `resolveHitlActionOverride(actionType, input.hitlActionOverrides, { defaultLevel, isExternalWrite: dynGov?.isWriteExternal, isHardRedline })`，硬红线禁止覆写降级（BR-06）。
    - 当 `input.ctx.tenantId === PLATFORM_TENANT_ID` 时，**跳过 `tenantAgentMemoryRepository.findProgressiveTrust` 查询与 L2 渐进授权降级**，并强制 `allowAutoApproveOverride = false`，确保平台试跑 100% 忠实反映当前版本配置。
    - 更新 `buildHitlApprovalA2uiCard` 接受并写入可选 `hitlMatchSource` 与 `hitlMatchedKey`，同步记录在 `hitl_approvals.checkpointRef` 中，供试跑界面与审计核验命中来源（AC-13）。
  - `agent-handoff.service.ts`：
    - 当 `ctx.tenantId === PLATFORM_TENANT_ID` 时，**跳过 `deps.creditQueryPort.getAccountSummary(ctx)` 积分余额预检**（BR-09）。
    - 执行 4 步协同目标校验（防自调 → `handoffTargetCodes` 白名单 → 目标启用且有正式版 → 非平台租户校验套餐权益）。
    - 替换硬编码审批判断，接入 `resolveHitlActionOverride('agent.handoff', input.hitlActionOverrides, { defaultLevel, isHardRedline: false })`：`L1_AUTO` 跳过门禁直达交接，`L2_INLINE_CONFIRM`/`L3_STRONG_APPROVAL` 按覆写等级落库审批单并在 `checkpointRef` 与 A2UI 卡片写入 `hitlMatchSource` / `hitlMatchedKey`。
- **`apps/agent-worker/src/adapters/pg-delegation-handoff.adapter.ts` & `worker-app.ts` & `turn-poller.ts`**：
  - `pg-delegation-handoff.adapter.ts`：
    - 当 `ctx.tenantId === PLATFORM_TENANT_ID` 时，**跳过 `deps.creditQueryPort.getAccountSummary(ctx)` 积分余额预检**（BR-09）。
    - 协同目标校验严格按 BR-04 四步顺序执行：
      1. `targetAgentCode === parentAgentCode` → 拒绝（防自调）；
      2. 读取父版本 `delegateTargetCodes` / `handoffTargetCodes`，非 `null` 且不包含目标 → 拒绝（白名单拦截）；
      3. `presetResolver.exists(ctx, targetAgentCode)`（`ACTIVE` 且有 `publishedVersion`） → 拒绝；
      4. 若 `ctx.tenantId !== PLATFORM_TENANT_ID`，执行 `checkAgentAccess` 套餐权益校验（平台试跑跳过步骤 4）。
    - **清理 L190-193 过时的协同工具强制注入逻辑**：子任务 `narrowedTools` 严格按 `intersectTools(childAllowed, [], input.parentAllowedTools)` 计算。
  - `tempHireGate` 与 `turn-poller.ts`：识别 `ctx.tenantId === PLATFORM_TENANT_ID` 时跳过临时雇佣门禁与商业余额预检；不在 `turn-poller.ts` 重复调用 `presetResolver.resolve`，由 `engine.ts` 已解析的 `scope.policy` 在执行指标持久化时（`persistRunMetrics`）同步记录实际生效的 `maxSteps` / `maxRunCredits`（避免单轮双查）。

#### 2.3.4 管理端 API 服务层（`apps/api`）

- **`apps/api/src/modules/agent/agent-preset.service.ts`**：
  - 注入只读 `modelRoutingQueryPort`（调用 `modelGatewayService.listProfiles()` 或按 `profileKey` 查询单条策略，严禁跨模块直查表）。
  - 写操作（`createVersion`、`updateDraftVersion`、`deleteDraftVersion`、`publishVersion`、`configureCanary`）全部在 `withPlatformAdminTransaction` 内先执行 `lockPresetByCodePlatform(tx, agentCode)` 行锁串行化。
  - 实现配置语义深比较纯函数 `isPresetVersionConfigEqual(a, b)`（集合类数组排序去重后比较），无实质变更时直接返回 200 且不写库。
  - 草稿更新或删除成功时，在同事务中调用 `hitlApprovalRepository.cancelPendingByPresetVersion(tx, PLATFORM_TENANT_ID, agentCode, version, ...)`，并在事务提交后递增 `RedisKeys.agentPresetVersionCache(agentCode)`。
- **`apps/api/src/modules/agent/agent-hitl.service.ts`**：
  - `decideApproval(ctx, approvalId, input, opts?: { readonly platformTestMode?: boolean })` 新增仅限内部调用的平台试跑分支：当 `opts?.platformTestMode === true` 时，强制二次断言 `ctx.tenantId === PLATFORM_TENANT_ID && hasPermission(ctx.role, 'admin.agent.manage') && approval.requestedBy === ctx.userId`；跳过商家业务权限校验（`approval.requiredPermission` 与 `lead.handoff`）、跳过 `agent.temp_hire` 扣费、跳过 `updateProgressiveTrustInTx` / `writeHitlPreferenceMemoryInTx` / `autoApproveFuture` 写回，确保零商业权限耦合且零渐进授权污染。
- **`apps/api/src/modules/agent/admin-agent-test.service.ts`（新增）**：
  - 封装平台试跑会话 CRUD、消息发送（含 `isStale` 拦截与 `touchVersionLastTestedAtPlatform`）、停止生成、原位 HITL 审批决策（校验 `requestedBy === admin.userId` 与 `isStale`，并以 `{ platformTestMode: true }` 调用 `agentHitlService.decideApproval`）。
  - 复用 `agentTurnRepository.intakeMessage`、`createRedisAgentCoordinator`、`streamSessionDualTrack`、`agentHitlService.decideApproval`，不复制底层状态机。
- **`apps/api/src/modules/agent/admin-agent.routes.ts`**：
  - 注册 §2.1.3 全部管理端路由、`GET /api/v1/admin/agent/chat-routing-profiles`（`admin.agent.read`）与 `GET /api/v1/admin/agent/hitl-action-catalog`（`admin.agent.read`）。

#### 2.3.5 管理端前端（`apps/web-admin` & `packages/ui`）

- **共享组件库（`packages/ui`）**：
  - 新增 `packages/ui/src/text-line-diff.tsx`（导出 `TextLineDiff`，纯前端行级 LCS Diff 展示组件，使用语义 Token `surface-subtle` / `status-success` / `status-danger` 与等宽行号，零硬编码色值），并在 `apps/web-admin/src/gallery/registry.ts` 登记状态矩阵与单测（满足 U5）。
  - 扩展 `packages/ui/src/ai/hitl-approval-card.tsx` 与 `packages/ui/src/ai/a2ui-business-cards.tsx`：新增可选 props `hitlMatchSource?: HitlOverrideMatchSource` 与 `hitlMatchedKey?: string | null`，当有值时在审批卡元信息区展示中文命中来源标签（`HITL_MATCH_SOURCE_LABELS`）与等宽规则键，未传时保持既有视觉不变（AC-13）。
- **管理端路由与列表页（`apps/web-admin`）**：
  - `apps/web-admin/src/App.tsx` 新增路由 `/agents/:agentCode` → `<AdminAgentDetailPage />`（守卫 `['admin.agent.read']`）。
  - `AdminDigitalEmployeesPage.tsx`：移除旧 `AgentVersionsDrawer`；点击行或「能力编排」导航至 `/agents/:agentCode`；新建弹窗改为居中 `Modal`（含 `AgentMechaIconPicker`、中文对话路由选择器、8 类工具勾选与外部连接器开关），**创建成功后自动跳转 `/agents/:agentCode`**（CHG-01、AC-12）。
- **独立详情页 `apps/web-admin/src/pages/agents/detail/`（按职责拆分，每文件 ≤ 300 行）**：
  - `AdminAgentDetailPage.tsx`：页头档案摘要（3D 头像、中文名、次行等宽 `agentCode`、领域、启停开关、正式版/灰度徽章、只读关联套餐胶囊、「编辑基础档案」居中 `Modal`、按状态显示的草稿入口）+ 3 Tab 容器（`版本与能力编排 → 对话试跑 → 版本对比`）+ 跨 Tab 自动保存协调器（`flushPendingSave()`）。
  - `useDraftAutoSave.ts`：封装单草稿自动保存状态机（文本 450ms 防抖 + `compositionstart/end` 中文组词守卫；开关/选项/批量规则立即保存；顺序队列防旧响应覆盖新值；切换版本/Tab/试跑/对比/发布前强制 `flush` 等待最新结果；409 冲突保留本地输入并弹出差异重载提示；无草稿编辑正式版自动调用创建草稿并无缝切焦点）。
  - `AgentProfileModal.tsx`：居中 `Modal` 复用 `AgentMechaIconPicker`（11 套官方形象 + 48–2048px ≤2MB 正方形上传校验与处理中禁保存）、名称/只读编码/领域/简介实时计数/启停影响提示、未保存关闭二次确认（AC-12）。
  - `VersionOrchestrationTab.tsx`：左侧版本列表 + 右侧吸顶操作条（按草稿/灰度锁定/正式版/历史版显隐按钮）+ 常规编排区（中文 `CHAT` 路由选择器含未绑定提示与「前往模型网关」入口、Prompt、5 核心内置工具、2 协同工具及排除自身且标异常状态的白名单 `Combobox`、外部连接器开关、技能绑定）+ 默认折叠「高级运行治理」`Accordion`（带 `已自定义 N 项 / 全部默认` 徽章、「恢复护栏默认值」、3 组 11 项护栏表单与分级 HITL 覆写表）。
  - `HitlRuleBatchModal.tsx`：按 AC-13 实现跨组搜索保留选择、独立范围规则组、组内全选仅选中当前匹配未配置项、审批等级三选一（默认 `L2_INLINE_CONFIRM`）、一次添加 N 条与已有规则逐条/批量改级和确认移除。
  - `AgentTestRunTab.tsx`：顶部版本选择器 + 试跑会话切换/新建/删除 + 草稿修改未重测/旧会话只读横幅（COPY-08、COPY-14）；左主栏复用 `WorkbenchMessageStream` + `StepRail` + `HitlApprovalCard`（展示命中来源、实际等级、连接器与影响，原位批准/改参/拒绝）+ 底部中文结束状态/步数/路由档位/耗时 + `AiChatComposer`（思考模式切换 + 停止生成）；右侧轻量配置快照栏（窄屏下移）。无 `admin.agent.manage` 时展示 COPY-11 空态。
  - `AgentVersionCompareTab.tsx`：双版本选择器 + 一键对调 + 「仅看差异 / 查看全部」 + 顶部变更摘要胶囊（集合类无序比较、HITL 按变更动作数统计）+ 复用 `VersionDiffTable` 展示中文前后值（零裸 JSON）+ `TextLineDiff` 展示 Prompt 行级 Diff。
  - `PublishAndCanaryModals.tsx`：灰度配置 `Modal`（比例 0–100%、白名单、关闭灰度归档及无草稿时可选「关闭并新建草稿」）与发布/回滚 `AlertDialog`（内嵌相对最新正式版变更摘要、试跑时效提醒、未绑定模型强警告、停用路由直接阻断与保留中灰度例外提示）。

---

### 2.4 供评审的代码设计（for review check）

本次变更涉及跨 6 个包/应用的核心契约、数据库并发锁、运行态门禁与前端自动保存状态机，已将完整可评审代码骨架、类型签名、SQL 迁移与审查要点单独沉淀至同目录附录：

- **[代码设计附录（CODE_DESIGN.md）](CODE_DESIGN.md)**
  - **§1 共享契约与纯函数（`packages/shared`）**：11 项严格 `HarnessRunPolicyInputSchema`、8 类 `AGENT_BUILTIN_TOOL_CATALOG`、HITL 通配键校验与 3 级优先级解析纯函数 `resolveHitlActionOverride`。
  - **§2 DB Schema 与单草稿并发仓储（`packages/db`）**：`0028_agent_preset_closure.sql` DDL（零物理外键 + 部分唯一索引 + 全中文注释）与 `agentPresetRepository` 原子锁/草稿增删改/试跑时间独立写回。
  - **§3 运行时与协同门禁（`packages/agent-runtime` & `apps/agent-worker`）**：`prepareRunContext` 记忆开关与压缩保留条数、`engine.ts` 工具挂载门禁、4 步协同目标校验、`db-preset-resolver` 平台试跑解析与 `db-hitl-gate` 3 级通配 + 硬红线防降级。
  - **§4 管理端 Preset 服务与乐观锁（`apps/api`）**：单草稿创建/更新冲突防护、语义相等短路径、路由就绪前置校验、灰度前置正式版与关闭归档流程。
  - **§5 平台试跑会话与原位 HITL 服务（`apps/api`）**：`PLATFORM_TENANT_ID` 隔离、`createdBy` 操作者防接管、`presetConfigRevision` 旧会话只读拦截与待审批批量失效。
  - **§6 管理端前端自动保存与 3 Tab 状态协调（`apps/web-admin`）**：`useDraftAutoSave` 防抖/IME/顺序队列/409 冲突恢复与 `flushPendingSave` 切换守卫。

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R1：两名管理员并发编辑同一员工草稿或同时从正式版派生草稿** | 产生多份草稿或静默覆盖他人配置 | DB 部分唯一索引 `uq_agent_preset_versions_single_draft` + `agent_presets FOR UPDATE` 行锁 + `config_revision` 乐观锁 + `create_idempotency_key`；冲突返回 `409` 并保留本地输入供核对 | 真机 PG 并发竞争集成测试（AC-09、AC-14） |
| **R2：平台试跑污染商业租户数据、借用商家连接器凭据或扣减商家积分** | 资金/数据越权风险 | 物理独立 `/api/v1/admin/agent/presets/:code/test-*` 入口，硬编码 `PLATFORM_TENANT_ID`，不接收任何外部 `tenantId`；工具执行仅使用平台凭据，缺授权明确提示；操作者维度校验 `requestedBy === admin.userId` | 真机 PG + Redis 集成测试覆盖跨租户与跨操作者拒绝（AC-06、AC-11） |
| **R3：草稿修改后旧试跑会话中的待审批卡被误点恢复，执行与当前草稿不符的外部写入** | 误执行旧配置外部动作 | 草稿更新/删除同事务取消该版本平台试跑的 `PENDING` 审批；消息发送与审批提交均强校验 `session.presetConfigRevision === version.configRevision`，不等即 409 拦截 | 真机集成测试验证修改草稿后旧审批失效与旧会话只读（AC-11、PRD §11-3） |
| **R4：HITL 覆写配置错误降级系统硬红线，或通配符语法滥用导致误放行** | 高风险外部写入绕过审批 | `HitlActionOverrideKeySchema` 仅允许精确键、`connector.{id}.*` 与 `connector.write.*`；`db-hitl-gate` 对 `isHardRedline` 工具强制禁止覆写降级 | `@lingshu/shared` 与 `@lingshu/agent-runtime` 单元 + 集成测试（AC-03、AC-13） |
| **R5：删除草稿后版本号回退复用，导致历史试跑或审计指向歧义** | 历史追溯混乱 | `agent_presets.max_allocated_version` 单调递增，删除草稿不回退计数器；`db-preset-resolver` 在平台试跑查无 `pinnedVersion` 时直接报错不静默回退正式版 | 真机 PG 集成测试（AC-09、AC-14） |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| **后端 API + DB 迁移** | 向后兼容新增可空列与默认值；无存量数字员工兼容包袱（BR-11） | `harnessPolicy` 从宽松 `z.record` 收紧为 11 项严格校验，旧非法载荷将返回 422；`delegate_to_agent`/`handoff_to_agent` 需显式加入 `allowedTools` | 先执行 `0028_agent_preset_closure.sql`，再发 `api` / `agent-worker` / `web-admin`，随后按新契约重建数字员工 |
| **商家端既有会话（`web-merchant`）** | 100% 兼容，商家端接口与套餐/积分预检顺序零变更（AC-11） | 无；已开启会话继续沿用绑定的 `presetVersion` | 无需商家端发版 |
| **960 历史回放 Fork** | 与平台试跑正交，无冲突 | 无 | 无需变更 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约、A2UI Schema 与 HITL 解析纯函数** | `packages/shared`（D5） | 修改 `src/agent.ts`、`src/hitl-handoff.ts`、`src/a2ui-catalog.ts`、`src/errors.ts`；新增单测 `src/agent-harness.test.ts`、`src/hitl-override.test.ts` | 无 | 11 项强 Zod Schema、8 类工具字典、`AgentPresetVersionDto` 扩展、HITL 键校验与 3 级解析纯函数、`hitl_approval` 严格 Schema 扩展 `hitlMatchSource`/`hitlMatchedKey`；单测覆盖越界、非法通配、优先级与硬红线防降级（AC-01~AC-03, AC-13） |
| **T2：DB 迁移与单草稿并发仓储** | `packages/db`（D1, D2, D3） | 新增 `migrations/0028_agent_preset_closure.sql`；修改 `src/schema/agent.ts`、`src/repositories/agent-preset.repo.ts`、`src/repositories/agent-session.repo.ts`、`src/repositories/hitl-approval.repo.ts`；新增真机仓储测试 | T1 | 零物理外键 + 全中文注释；部分唯一索引、版本号单调递增、`last_tested_at` 独立写回、批量取消旧试跑审批；真机 PG 测试通过（AC-05, AC-09, AC-14） |
| **T3：Runtime 与 Worker 运行态闭环** | `packages/agent-runtime`、`apps/agent-worker`（D4, D5） | 修改 `ports/extension-ports.ts`、`core/tool-governance-registry.ts`、`core/collaboration-call.ts`、`adapters/db-preset-resolver.ts`、`adapters/db-hitl-gate.ts`、`adapters/agent-handoff.service.ts`、`core/engine.ts`、`core/engine-prepare.ts`、`core/tool-plane.ts`、`apps/agent-worker/src/worker-app.ts`、`turn-poller.ts`、`adapters/pg-delegation-handoff.adapter.ts`；补齐单测与真机集成测试 | T1, T2 | `memoryEnabled`/`keepRecentMessages` 生效；协同工具受 `allowedTools`、`collaboration-call.ts` 透传与 4 步校验管控并清理过时强注入；`agent.handoff` 接入 `resolveHitlActionOverride`；HITL 3 级通配 + 硬红线防降级 + 平台试跑跳过渐进授权与协同积分预检；`buildHitlApprovalA2uiCard` 透传命中来源（AC-01~AC-03, AC-06, AC-13） |
| **T4：管理端 Preset 治理与平台试跑 API** | `apps/api`（D1~D4） | 修改 `modules/agent/agent-preset.service.ts`、`modules/agent/agent-hitl.service.ts`、`modules/agent/admin-agent.routes.ts`、`app.ts`；新增 `modules/agent/admin-agent-test.service.ts`；新增真机 PG+Redis 集成测试（`modules/agent/admin-agent-preset.integration.test.ts`、`admin-agent-test-run.integration.test.ts`） | T2, T3 | 单草稿自动派生/原地 PATCH/DELETE、乐观锁 409、路由就绪门禁、先发布再灰度/关闭归档、只读 `chat-routing-profiles` 与 HITL 动作目录、平台试跑全套接口含 `platformTestMode` 无副作用 HITL 审批与跨租户/跨操作者拒绝；真机测试全绿且数据零残留（AC-01~AC-07, AC-09~AC-11, AC-14） |
| **T5：共享行级 Diff 与审批卡来源展示** | `packages/ui`、`apps/web-admin`（U4, U5） | 新增 `packages/ui/src/text-line-diff.tsx` 及单测；修改 `packages/ui/src/index.tsx`、`packages/ui/src/ai/hitl-approval-card.tsx`、`packages/ui/src/ai/a2ui-business-cards.tsx`、`apps/web-admin/src/gallery/registry.ts` | T1 | `TextLineDiff` 零硬编码色值并登记画廊；`HitlApprovalCard` 支持可选 `hitlMatchSource`/`hitlMatchedKey` 展示且向后兼容商家端；通过 U1–U5 门禁（AC-13） |
| **T6：管理端独立详情页与 3 Tab 实现** | `apps/web-admin`（D6） | 修改 `App.tsx`、`api/capability-api.ts`、`pages/agents/AdminDigitalEmployeesPage.tsx`；删除 `pages/agents/AgentVersionsDrawer.tsx`、`AgentPresetFormDrawer.tsx`；新增 `pages/agents/detail/`（`AdminAgentDetailPage.tsx`、`useDraftAutoSave.ts`、`AgentProfileModal.tsx`、`VersionOrchestrationTab.tsx`、`HitlRuleBatchModal.tsx`、`AgentTestRunTab.tsx`、`AgentVersionCompareTab.tsx`、`PublishAndCanaryModals.tsx`）及前端单测（含侧栏 `/agents/` 前缀高亮单测） | T1, T4, T5 | 列表跳转与新建自动跳转 `/agents/:agentCode`；只读审计员经 `chat-routing-profiles` 正常展示中文路由名；单草稿静默自动保存、批量 HITL 规则、平台对话试跑含原位审批、结构化版本对比与发布确认摘要（AC-04~AC-07, AC-09~AC-14） |
| **T7：全仓门禁、离线 UI 审计与端到端验收** | 全仓 | 无新增业务文件；运行 `pnpm check:constraints`、真机 PG+Redis 测试、`web-design-guidelines` 离线逐行审计（按 `file:line` 输出并清零 P0/P1） | T1~T6 | U1–U5 / T1–T2 / L3 全绿，P0/P1 清零，AC-01~AC-14 全部核验通过 |
