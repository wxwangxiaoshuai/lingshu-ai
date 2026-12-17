# AI 总管家主动托管与定时事件驱动例行任务（Feature 946）技术方案

> Feature：946 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（Round 2 复评就绪） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@a8ce606` | 状态：Round 2 已修订（待复评）

[返回需求简报](../BRIEF.md) · [查看需求规格](../spec/PRD.md) · [供评审代码设计附录](./CODE_DESIGN.md)

## 需求依据与验收

本技术方案以 [spec/PRD.md](../spec/PRD.md) 为唯一需求与验收真源，完整承接 `FR-01` ~ `FR-07`、`UI-01` ~ `UI-04`、`BR-01` ~ `BR-10`、`NFR-01` ~ `NFR-04` 与 `AC-01` ~ `AC-11`。

- **必做闭环**：
  1. **双轨建管**（`FR-01`, `FR-07`, `AC-01`）：对话内按需加载 `sys_routine` 能力包（L2 确认卡 `RoutineConfigConfirmCard`）+ 顶栏居中大弹窗「管家设置 → 主动托管」原地切换「列表 ↔ 新建/编辑轻量表单」（0 LLM 消耗、零 Cron、最近 5 次执行记录、`AlertDialog` 删除二次确认）。
  2. **2 类 5 种主动托管与安全红线**（`FR-02`, `AC-06`）：周期例行（`BUSINESS_BRIEF` 经营简报含自然周期口径与冷启动引导、`CUSTOM_ROUTINE` 自定义周期指令含月末小月顺齐）+ 0 积分确定性阈值巡检（`CREDIT_LOW_ALERT`、`APPROVAL_EXPIRY_ALERT`、`DESKTOP_OFFLINE_ALERT`，同范围同类去重）；无人值守模式双层硬禁 L2/L3 强写操作。
  3. **幂等调度、定量余额预检与自动暂停**（`FR-03`, `AC-03`, `AC-05`, `AC-07`）：复用 `job-worker`（981）守护扫描与异步工作负载队列；`routineId + windowKey` 分布式锁 + DB 唯一约束防重；周期 AI 任务前置只读余额预检（默认最低门槛 `50` 点），不足不扣费，连续 3 次自动置为 `PAUSED_INSUFFICIENT_CREDITS`；连续 3 次系统异常自动置为 `PAUSED_ERROR`；预留 `PlanCode` 条数扩展钩子，本期执行单租户 200 / 单人 50 系统防滥用软上限。
  4. **东八区触达时段、夜间静默二次核验合并与试跑豁免**（`FR-04`, `AC-02`, `AC-04`）：复用 `compliance_tenant_policies`（`reach_start_minute` / `reach_end_minute`，东八区默认 `08:30–20:00`）；静默期周期顺延、阈值暂存并在次日窗口开启前二次核验过滤已恢复项后合并投递；人工「立即试跑」豁免静默与冷却。
  5. **纯净「管家播报」收件箱与权限联动**（`FR-05`, `FR-06`, `AC-07`, `AC-08`, `AC-09`, `AC-10`）：左侧固定置顶只读播报时间线（无底部输入框，按 `(tenantId, userId)` 物理隔离），卡片支持 `LOCAL_UI` 一键带上下文新开独立深聊草稿、`INSPECT_NAV` 直达处理与 `DIRECT_API` 一键静音/恢复；老板/店长/执行专员（`USER` 个人视角）权限矩阵隔离；成员停用/角色变更或门店冻结自动事务联动置为 `PAUSED_PERMISSION_REVOKED`；单店全程隐藏门店元素。
  6. **UI 规范与可访问性门禁**（`NFR-04`, `AC-11`）：严格遵循 `lingshu-ui-ux`（V4 视觉真源 `docs/design/lingshu-design-v4.html`）、A2UI 五类动作契约（零抽屉、零叠弹窗、零紫色、零原生表单/按钮控件、无裸 ID），通过 `pnpm check:constraints`（U1–U5、U7、U8、T1/T2）与 `web-design-guidelines` 离线逐行审计。
- **不做范围**（与 PRD §7 一致）：站外多渠道推送（企微/短信/邮件）、分钟级高频 Cron、无人值守静默执行 L2/L3 写操作、管理端跨租户托管后台、按套餐档位硬拦截激活条数。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **MVP 克制与既有资产最大复用**：
   - **触达时段**：直接复用 `packages/db/src/schema/compliance.ts` 已有的 `compliance_tenant_policies`（`reach_start_minute` 默认 `510`、`reach_end_minute` 默认 `1200`），不重复建租户时段表。
   - **领域服务与执行器归属**：沿用 Feature 947 `AgentMemoryService` 范式，将主动托管核心领域服务、调度纯函数、以及 `ProactiveRoutineExecutor`（幂等锁、余额预检、0 积分探针、简报聚合、晨间二次核验、自定义周期 Durable Turn 派发与终态回写）统一落位在 `packages/core-domains/src/agent-ops/`，通过窄端口供 `apps/api`、`apps/agent-worker` 与 `apps/job-worker` 三端共享，彻底杜绝跨 app 互引与双进程重复装配 `AgentRuntime`。
   - **调度基础设施与跨进程协作（方案 A）**：直接复用 `apps/job-worker`（981）的 `system_maintenance` 守护调度 + `async_workload` 异步队列 + `@lingshu/redis` 分布式锁，不引入第二套定时框架。`BUSINESS_BRIEF` 走确定性 SQL 聚合 + 既有 `modelRuntime` 单轮只读总结；`CUSTOM_ROUTINE` 经既有 Durable `agent_threads`/`agent_turns`（`spawnSource: 'SCHEDULED_JOB'` + `unattendedReadOnlyMode: true`）交由 `apps/agent-worker` 消费并在 Turn 终态同事务回调落库，天然复用租户云端并发槽位排队与完整只读工具面。
   - **前端组件与壳层**：沿用 947 的 `<Modal size="lg" viewport="stable" scroll="pane">`（`AiPreferenceModal` 保持极薄壳层挂载第 4 Tab「主动托管」），A2UI 新卡基于 `LiquidSurfaceFrame` + `LiquidActionButton` 封闭封装，全部交互控件复用 `@lingshu/ui`（`TextInput`、`SelectInput`、`Switch`、`SegmentedControl`、`AlertDialog`、`StatusBadge` 等），业务层严格零原生控件、零硬编码色值。
2. **四重多租户隔离与服务无状态**：
   - 所有新增表强制携带 `tenant_id`，严禁物理外键 DDL，全表全字段中文 `COMMENT`；仓储方法强制必填 `tenantId: TenantId` 并使用 `createTenantScope` / `tenantWhere`；跨租户扫描方法以 `*Platform` 命名且参数强制为 `PlatformTx`。
   - 夜间静默异常暂存、冷却态与幂等锁全部外置 PG / Redis，严禁任何进程内存状态。
3. **逾额预检最前置与安全红线双层兜底**：
   - 周期 AI 任务在进入任何 LLM / Agent 执行前，先执行只读余额预检（`availablePoints < 50` 直接拦截跳过零扣费）；3 类阈值探针纯 SQL/Port 读取，全程 0 LLM、0 积分。
   - 无人值守执行通过「前置工具剪枝 + 执行期硬闸门」双层锁死 L0/L1 只读与草稿上限。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph WebMerchant["apps/web-merchant（工作台）"]
        WB_Chat["对话流 + RoutineConfigConfirmCard"]
        WB_Inbox["左侧置顶「管家播报」只读时间线 + ProactiveBriefCard"]
        WB_Modal["居中弹窗「管家设置 → 主动托管」（列表 ↔ 表单）"]
    end

    subgraph Api["apps/api（商家端控制面）"]
        R_Routine["/agent/routines/* & /agent/broadcasts/*"]
        Api_Model["modelRuntime（BUSINESS_BRIEF 同步试跑）"]
    end

    subgraph CoreDomains["packages/core-domains（三端共享领域与执行核）"]
        S_Routine["agent-ops/ProactiveRoutineService + ScheduleDomain"]
        S_Exec["agent-ops/ProactiveRoutineExecutor（幂等/预检/简报/探针/Turn桥接）"]
        S_Org["org/team-member.store & store.store（Store层同事务联动钩子）"]
    end

    subgraph AgentWorker["apps/agent-worker（Agent 执行面）"]
        Pack_Routine["sys_routine 能力包（L1/L2）"]
        TurnPoller["turn-poller（消费 CUSTOM_ROUTINE Durable Turn + 并发槽位 + 终态回写）"]
        Runtime_Guard["AgentRuntime 无人值守白名单只读双层闸门"]
    end

    subgraph JobWorker["apps/job-worker（守护调度与异步执行）"]
        J_Sweep["PROACTIVE_ROUTINE_SWEEP（每分钟）"]
        J_Exec["PROACTIVE_ROUTINE_EXECUTE（async_workload + 租户并发限流）"]
        J_Probe["PROACTIVE_THRESHOLD_PROBE（每5分钟 · 0积分 · 分批隔离）"]
        J_Flush["PROACTIVE_MORNING_FLUSH（每5分钟 · 二次核验 · 分批隔离）"]
    end

    subgraph Infra["PG 16 + Redis"]
        DB_Tables["proactive_routines / runs / broadcast_items / quiet_alert_buffers"]
        DB_Durable["agent_sessions / agent_threads / agent_turns"]
        DB_Exist["compliance_tenant_policies / credit_accounts / hitl_approvals"]
        Redis_Lock["分布式锁（scope: tenant, autoRenew）+ 租户并发槽 + BullMQ"]
    end

    WB_Modal --> R_Routine
    WB_Inbox --> R_Routine
    WB_Chat --> Pack_Routine
    R_Routine --> S_Routine
    R_Routine -->|"试跑（探针/简报同步，自定义异步派发）"| S_Exec
    Api_Model -.->|"窄端口注入"| S_Exec
    Pack_Routine --> S_Routine
    S_Org -->|"停用/降级/门店冻结同事务联动"| S_Routine
    S_Routine --> DB_Tables
    S_Exec --> DB_Tables
    S_Exec --> DB_Exist
    S_Exec --> Redis_Lock

    J_Sweep --> DB_Tables
    J_Sweep -->|"无冒号 jobId 幂等入队"| Redis_Lock
    Redis_Lock --> J_Exec
    J_Exec --> S_Exec
    S_Exec -->|"CUSTOM_ROUTINE 写 Durable Turn + Wake"| DB_Durable
    DB_Durable --> TurnPoller
    TurnPoller --> Runtime_Guard
    TurnPoller -->|"Turn 终态同事务回写 runs & broadcasts"| S_Exec
    J_Probe --> S_Exec
    J_Flush --> S_Exec
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D1：「管家播报」采用独立只读投递表，不复用 `agent_sessions`** | 新建 `proactive_broadcast_items` 按 `(tenant_id, user_id)` 物理隔离存储结构化播报卡与 `read_at`；0 积分探针无需建会话/Turn，多人接收时 1 次 LLM 扇出 N 条播报，且天然无自由聊天污染。 | 备选：为每人建特殊 `agent_session`。代价是混入会话表过滤逻辑、探针需伪造 Turn/Event、多人推送难以共享单次执行。 | 已定稿 | [§2.1.1](#211-数据结构设计) |
| **D2：复用 `job-worker` 周期扫描 + `async_workload`，周期 AI 走「方案 A」跨进程分工** | `ProactiveRoutineExecutor` 下沉 `packages/core-domains/src/agent-ops/` 供三端复用；`BUSINESS_BRIEF` 由 `job-worker`/`api` 走确定性 SQL 聚合 + 既有 `modelRuntime` 单轮只读总结；`CUSTOM_ROUTINE` 经既有 Durable `agent_turns`（`spawnSource: 'SCHEDULED_JOB'` + `unattendedReadOnlyMode: true`）交由 `apps/agent-worker` 消费并同事务回写结果，彻底避免双进程装配 `AgentRuntime` 与跨 app 引用。 | 备选（方案 B）：在 `packages/agent-runtime` 抽离轻量无头执行工厂供 `job-worker`/`api` 同进程运行。代价是维护两套工具装配与并发排队通道。 | **用户已拍板（方案 A）** | [§2.1.2](#212-数据流设计) |
| **D3：无人值守只读安全红线采用「显式白名单 + 前置剪枝 + 执行期闸门」双层兜底** | 在 `core/types.ts` 的 `ExecuteAgentRunInput` 增加 `unattendedReadOnlyMode?: boolean`，在 `ToolSpec` 增加显式 `isReadOnly?: boolean`（**白名单放行，缺省视为非只读**）；① `engine-prepare.ts` 同步过滤 `pluginCtx.availableTools`、`runToolSession` 与 `systemPackRegistry.pruneForContext`（防 `system_pack_load` 动态加载写包）；② `core/tool-plane.ts` `executeTool` Step 4 硬拦所有不满足 `spec.isReadOnly === true && effectiveHitlLevel === 'L1_AUTO' && !spec.isWriteExternal` 的调用并返回 `TOOL_DENIED_BY_POLICY`。无人值守产生写建议时仅输出文字建议/操作指引，严禁创建悬空 `hitl_approvals`。 | 备选：黑名单仅判 `isWriteExternal` / `hitlLevel`。核实基线 `system-packs` 均未标 `isWriteExternal`，会漏放 `sys_memory_save_personal_preference`、`sys_routine_toggle_status` 等 L1 写库工具。 | 已定稿 | [§2.3.3](#233-agent-runtime-安全红线与-sys_routine-能力包) |
| **D4：桌面端在线态通过窄端口 `DesktopStatusQueryPort` 隔离（兼容当前未接入态）** | 核实基线 `packages/db/src/schema/` 尚无 `desktop_*` 物理表且 `sys-overview.pack.ts` 返回 `NOT_CONNECTED_YET`。通过窄端口抽象，未接入时简报显示「数据接入中」、离线探针静默不误报、试跑如实提示；测试可注入真实 Redis 心跳适配器完成全链路验证。 | 备选：在 946 中顺带设计并落库整个桌面端 WSS 心跳子系统。超出 946 范围，违背 MVP 原则。 | 已定稿（后续桌面端上线只需替换适配器） | [§2.3.4](#234-job-worker-调度与-0-积分探针) |
| **D5：A2UI 五类动作防漂移扩展（「深聊」归口 `LOCAL_UI: 'draft_chat'` 且限定 `business` 轨道）** | 严格不新增第 6 类动作：`LOCAL_UI.op` 增补 `'draft_chat'`（零网络请求切换新会话草稿态并预填受控简报引用），并在 `useLiquidActionDispatch` 强制校验 `catalogId === 'lingshu.business'` 且仅允许受控 `broadcastId` 引用摘要（严禁 `lingshu.basic` 自由卡片触发）；`A2UI_DIRECT_API_KEYS` 登记 `'routine.pause'`、`'routine.resume'`；`memory_manager` Modal 复用 `refId: 'routines'` 直达第 4 Tab。 | 备选：改由 `INSPECT_NAV` 路由态承载，或直接 `POST /agent/sessions` 建空会话。`LOCAL_UI: 'draft_chat'` 语义最清晰且零空会话污染。 | **用户已批准（限定 `business` 轨道）** | [§2.1.3](#213-接口设计) |
| **D6：人事/门店变动通过 `org` Store 层 `withTenantTransaction` 钩子同事务联动** | 核实 `TeamService` / `StoreService` 不持有事务，事务封装在 `packages/core-domains/src/org/team-member.store.ts` 与 `store.store.ts` 内部。新增 `packages/core-domains/src/org/proactive-revocation.port.ts`，注入 `createPgTeamMemberStore`（`updateSubAccount` / `disableSubAccount`）与 `createPgStoreDataStore`（`freezeStoreAtomic`）事务内同步执行；同步将 `apps/api/src/app.ts` 统一切换为引用 `@lingshu/core-domains/org` 的 Store，消除双份副本，100% 覆盖网页与 AI 对话双入口。 | 备选：在 Service 层另起事务或靠异步扫描兜底。均会引入“成员已停用但托管任务未暂停”的非原子窗口。 | 已定稿 | [§2.3.2](#232-核心领域服务与权限联动) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增 Schema 文件 `packages/db/src/schema/proactive-routine.ts` 及迁移脚本 `packages/db/migrations/0043_proactive_routines_and_broadcasts.sql`（严格无物理外键 DDL，全表与全字段附带中文 `COMMENT`；与仓库现有 `compliance.ts` / `agent.ts` 保持一致，所有字符串列统一采用 `text(...)`，长度限制由 Zod Schema 与落库前显式截断保障，杜绝 PG `varchar` 长度溢出回滚）。

**1. `proactive_routines`（主动托管任务配置表）**

| 字段 | 类型 | 约束 / 默认值 | 说明 |
|---|---|---|---|
| `id` | `text` | PK (`prtn_*`) | 托管任务 Branded ID |
| `tenant_id` | `text` | NOT NULL | 所属租户 ID（逻辑外键） |
| `scope` | `text` | NOT NULL | 作用域：`TENANT` / `STORE` / `USER` |
| `store_id` | `text` | NULL | 逻辑外键，`scope='STORE'` 时必填 |
| `owner_user_id` | `text` | NOT NULL | 创建人 / `USER` 视角所有者用户 ID |
| `recipient_policy` | `text` | NOT NULL, `'CREATOR_ONLY'` | 接收人策略：`CREATOR_ONLY` / `SCOPE_MANAGERS` |
| `kind` | `text` | NOT NULL | 托管大类：`SCHEDULED` / `THRESHOLD` |
| `routine_type` | `text` | NOT NULL | 场景枚举：`BUSINESS_BRIEF` / `CUSTOM_ROUTINE` / `CREDIT_LOW_ALERT` / `APPROVAL_EXPIRY_ALERT` / `DESKTOP_OFFLINE_ALERT` |
| `name` | `text` | NOT NULL | 人类可读任务名称（Zod 限制 ≤ 80 字） |
| `schedule_config_json` | `jsonb` | NULL | 周期配置：`{ cadence, dayOfWeek?, dayOfMonth?, timeHm, briefPeriod? }`（东八区，零 Cron） |
| `threshold_config_json` | `jsonb` | NULL | 阈值配置：`{ thresholdValue, thresholdUnit?, cooldownMinutes }` |
| `instruction_text` | `text` | NULL | `CUSTOM_ROUTINE` 自定义指令正文（Zod 限制 ≤ 500 字） |
| `status` | `text` | NOT NULL, `'ACTIVE'` | 状态：`ACTIVE` / `PAUSED_MANUAL` / `PAUSED_INSUFFICIENT_CREDITS` / `PAUSED_ERROR` / `PAUSED_PERMISSION_REVOKED` |
| `status_reason` | `text` | NULL | 暂停/异常原因摘要（中文，落库前截断 ≤ 200 字） |
| `consecutive_credit_skips` | `integer` | NOT NULL, `0` | 连续余额不足跳过次数（达 3 自动暂停，成功执行归零） |
| `consecutive_errors` | `integer` | NOT NULL, `0` | 连续异常失败次数（达 3 自动暂停，成功执行归零） |
| `next_run_at` | `timestamptz` | NULL | 下次计划触发时间（UTC 存储，仅 `SCHEDULED` 使用） |
| `last_run_at` | `timestamptz` | NULL | 最近一次正式执行时间 |
| `last_run_status` | `text` | NULL | 最近一次正式执行状态 |
| `last_triggered_at` | `timestamptz` | NULL | 探针最近一次正式告警时间（冷却期基准；人工试跑不更新） |
| `created_at` / `updated_at` | `timestamptz` | NOT NULL, `now()` | 审计时间戳 |
| `deleted_at` | `timestamptz` | NULL | 软删除时间戳 |

- **索引**：
  - `idx_prtn_due_scan (status, kind, next_run_at) WHERE deleted_at IS NULL AND status = 'ACTIVE'`（支撑每分钟扫描到期周期任务）
  - `idx_prtn_tenant_scope (tenant_id, scope, store_id, owner_user_id) WHERE deleted_at IS NULL`（支撑列表按权限/范围筛选与同名同范围去重）
  - `idx_prtn_tenant_owner (tenant_id, owner_user_id) WHERE deleted_at IS NULL`（支撑成员停用/降级联动暂停）
  - `idx_prtn_tenant_store (tenant_id, store_id) WHERE deleted_at IS NULL AND store_id IS NOT NULL`（支撑门店冻结联动暂停）

**2. `proactive_routine_runs`（托管任务执行历史与幂等窗口表）**

| 字段 | 类型 | 约束 / 默认值 | 说明 |
|---|---|---|---|
| `id` | `text` | PK (`prun_*`) | 执行记录 Branded ID |
| `tenant_id` | `text` | NOT NULL | 所属租户 ID |
| `routine_id` | `text` | NOT NULL | 逻辑外键，关联 `proactive_routines.id` |
| `window_key` | `text` | NOT NULL | 幂等窗口键（如 `2026-12-21T09_00_0800` / `probe_2026-12-21T09_05` / `manual_{uuid}`） |
| `trigger_mode` | `text` | NOT NULL | `SCHEDULED` / `PROBE` / `MANUAL_TEST` |
| `status` | `text` | NOT NULL | `RUNNING` / `SUCCEEDED` / `SKIPPED_CREDIT` / `SKIPPED_QUIET` / `SKIPPED_COOLDOWN` / `SKIPPED_NORMAL` / `FAILED` |
| `consumed_points` | `integer` | NOT NULL, `0` | 本次消耗整数能量点（探针与跳过固定为 `0`） |
| `summary_text` | `text` | NULL | 中文执行摘要（落库前显式截断 ≤ 400 字，供弹窗展开最近 5 条记录展示） |
| `error_message` | `text` | NULL | 脱敏后的中文失败原因（落库前显式截断 ≤ 300 字） |
| `agent_run_id` | `text` | NULL | 关联 `agent_runs.id`（仅 AI 执行时有值） |
| `started_at` / `finished_at` / `created_at` | `timestamptz` | NOT NULL / NULL / NOT NULL | 执行起止时间 |

- **索引**：
  - `uq_prun_tenant_routine_window UNIQUE (tenant_id, routine_id, window_key)`（数据库级幂等硬约束）
  - `idx_prun_tenant_routine_recent (tenant_id, routine_id, created_at DESC)`（快速读取最近 5 次执行记录）

**3. `proactive_broadcast_items`（纯净「管家播报」收件箱表）**

| 字段 | 类型 | 约束 / 默认值 | 说明 |
|---|---|---|---|
| `id` | `text` | PK (`pbc_*`) | 播报条目 Branded ID |
| `tenant_id` | `text` | NOT NULL | 所属租户 ID |
| `user_id` | `text` | NOT NULL | 接收人用户 ID（物理隔离） |
| `routine_id` | `text` | NULL | 关联托管任务 ID（晨间合并可为空或填主任务） |
| `run_id` | `text` | NULL | 关联执行记录 ID |
| `broadcast_kind` | `text` | NOT NULL | `BRIEF` / `THRESHOLD_ALERT` / `MORNING_DIGEST` / `CREDIT_SKIP` / `AUTO_PAUSED` / `PERMISSION_PAUSED` |
| `title` | `text` | NOT NULL | 播报标题（落库前显式截断 ≤ 120 字） |
| `card_payload_json` | `jsonb` | NOT NULL | `ProactiveBriefCard` 标准载荷（严格通过 Zod 校验） |
| `read_at` | `timestamptz` | NULL | 已读时间（NULL 为未读） |
| `created_at` | `timestamptz` | NOT NULL, `now()` | 投递时间 |

- **索引**：
  - `idx_pbc_tenant_user_feed (tenant_id, user_id, created_at DESC, id DESC)`（游标分页拉取播报时间线）
  - `idx_pbc_tenant_user_unread (tenant_id, user_id) WHERE read_at IS NULL`（极速统计未读角标）

**4. `proactive_quiet_alert_buffers`（夜间静默异常暂存表）**

| 字段 | 类型 | 约束 / 默认值 | 说明 |
|---|---|---|---|
| `id` | `text` | PK (`pqbf_*`) | 静默缓冲 Branded ID |
| `tenant_id` | `text` | NOT NULL | 所属租户 ID |
| `routine_id` | `text` | NOT NULL | 关联阈值托管任务 ID |
| `routine_type` | `text` | NOT NULL | 阈值类型（用于二次核验分派） |
| `scope` | `text` | NOT NULL | 作用域 |
| `store_id` | `text` | NULL | 门店 ID |
| `recipient_user_ids_json` | `jsonb` | NOT NULL | 拟接收人 ID 列表快照（次日晨间合并时仍会复检权限） |
| `first_triggered_at` | `timestamptz` | NOT NULL | 首次命中时间（供晨间卡展示） |
| `last_reading_json` | `jsonb` | NOT NULL | 最近一次读数快照 |
| `flush_after_at` | `timestamptz` | NOT NULL | 次日东八区触达窗口开启 UTC 时间 |
| `status` | `text` | NOT NULL, `'PENDING'` | `PENDING` / `FLUSHED` / `RESOLVED_SILENTLY` |
| `created_at` / `updated_at` | `timestamptz` | NOT NULL, `now()` | 审计时间 |

- **索引**：
  - `idx_pqbf_pending_flush (status, flush_after_at) WHERE status = 'PENDING'`
  - `uq_pqbf_tenant_routine_pending UNIQUE (tenant_id, routine_id) WHERE status = 'PENDING'`（同夜同任务自动合并去重）

#### 2.1.2 数据流设计

**1. 周期任务调度、租户并发保护与方案 A 跨进程执行流**

```mermaid
sequenceDiagram
    participant Sweep as job-worker: Sweep(每分钟)
    participant Queue as BullMQ: async_workload
    participant Exec as core-domains: ProactiveRoutineExecutor
    participant DB as PG(TenantTx)
    participant Credit as CreditQueryPort
    participant Model as modelRuntime(BUSINESS_BRIEF)
    participant AW as agent-worker: turn-poller(CUSTOM_ROUTINE)

    Sweep->>DB: PlatformTx 查 status=ACTIVE 且 next_run_at <= now（分批 100 条）
    loop 每条到期任务
        Sweep->>DB: 原子更新 next_run_at = 下一周期（乐观条件 next_run_at = old）
        Sweep->>Queue: enqueue(PROACTIVE_ROUTINE_EXECUTE, jobId=prtn_exec_{id}_{safeWindowKey})
    end
    Queue->>Exec: 消费单次执行任务（先检租户 cloudConcurrencyLimit 槽位，满则延迟重入队）
    Exec->>DB: 抢 Redis 锁(scope=tenant, autoRenew=true) + 校验租户/订阅/权限/静默时段
    alt 租户冻结或订阅过期
        Exec-->>DB: 静默结束，不产播报
    else 创建人失权或门店冻结
        Exec->>DB: 置 PAUSED_PERMISSION_REVOKED + 推 COPY-11 播报
    else 命中东八区静默时段（正式调度）
        Exec->>DB: 顺延 next_run_at 至次日窗口 + 记 proactive_routine_runs(SKIPPED_QUIET)
    else 余额预检 availablePoints < 50
        Exec->>Credit: getAccountSummary(ctx)（只读，零 Hold）
        Exec->>DB: consecutive_credit_skips += 1；>=3 置 PAUSED_INSUFFICIENT_CREDITS + 推 0 积分播报
    else BUSINESS_BRIEF（SQL 聚合 + modelRuntime 单轮总结）
        Exec->>Model: 确定性聚合（冷启动 0 LLM 跳过）或单轮只读总结（try/catch 兜底）
        alt 执行成功
            Exec->>DB: run=SUCCEEDED + 归零失败计数 + 扇出写 proactive_broadcast_items
        else 执行异常
            Exec->>DB: run=FAILED + consecutive_errors += 1（>=3 置 PAUSED_ERROR + 推自动暂停播报）
        end
    else CUSTOM_ROUTINE（方案 A：Durable Turn 交 agent-worker）
        Exec->>DB: 建 PRIVATE/SCHEDULED_JOB 会话 + agent_turn(unattendedReadOnlyMode=true, proactiveRoutineRun) + 发 Wake
        AW->>AW: turn-poller 按租户并发槽位认领 + 白名单只读双层闸门执行
        AW->>DB: Turn 终态同事务回调 finalizeCustomRoutineTurnInTx（更新 run/失败计数/PAUSED_ERROR + 扇出播报）
    end
```

**2. 0 积分阈值探针与次日晨间二次核验合并流（分批 + 单租户错误隔离）**

- `PROACTIVE_THRESHOLD_PROBE`（每 5 分钟）按 `batchSize = 50` 租户/批分页拉取有 `ACTIVE` 阈值任务的租户，每个租户包裹独立 `try/catch`（单租户异常仅打带 `tenantId`/`traceId` 的结构化日志，不中断同批其余租户），跳过冻结/过期租户：
  1. 校验正式冷却期（`last_triggered_at + cooldownMinutes > now` 则跳过，不写运行表避免垃圾日志）。
  2. 批量拉取该租户所需探针数据（余额 / 临期审批 / `DesktopStatusQueryPort`），0 LLM 判定是否命中。
  3. 命中后检查东八区触达时段：
     - **窗口内**：写 `proactive_routine_runs(PROBE, SUCCEEDED, consumedPoints=0)`，扇出写 `proactive_broadcast_items(THRESHOLD_ALERT)`，更新 `last_triggered_at = now`。
     - **静默期**：UPSERT `proactive_quiet_alert_buffers`（`flush_after_at` 设为下一个东八区窗口起始时刻），不投递、不打扰。
- `PROACTIVE_MORNING_FLUSH`（每 5 分钟）同样按 `batchSize = 50` 租户/批分页拉取 `status = 'PENDING' AND flush_after_at <= now` 的缓冲行，单租户独立 `try/catch` 隔离，二次调用探针核验当前实时状态：
  - 已恢复：更新为 `RESOLVED_SILENTLY`，静默清理；
  - 仍有效：按权限过滤接收人，以 `(tenantId, userId)` 聚合成 1 条 `MORNING_DIGEST`（「晨间经营提醒（N 项待关注）」，`COPY-07`）投递至 `proactive_broadcast_items`，同步更新对应任务的 `last_triggered_at` 与缓冲行 `FLUSHED`。

#### 2.1.3 接口设计

**1. 商家端 REST API（`apps/api/src/modules/agent/merchant-agent-routine.routes.ts`）**

所有接口强制走商家端鉴权中间件（注入 `TenantContext`），权限底线 `workspace.chat`，内部由 `ProactiveRoutineService` 按角色/作用域细剪：

| 方法与路径 | 权限与幂等约束 | 请求核心字段 | 响应核心字段 |
|---|---|---|---|
| `GET /agent/routines` | `workspace.chat` | `?scopeFilter=ALL\|TEAM\|MINE` | `{ items: ProactiveRoutineDto[], isSingleStore: boolean, reachWindow: { startHm, endHm } }` |
| `POST /agent/routines` | `workspace.chat`；专员禁 `CREDIT_LOW_ALERT` 与 `TENANT`/`STORE` | `CreateProactiveRoutineInput`（含 `overwriteRoutineId?` 用于去重确认覆盖） | `201 { routine, adjustedQuietHint? }`；若同范围同类巡检已存在且未传 `overwriteRoutineId`，返回 `409 ROUTINE_DUPLICATE_PROBE` + `{ existingRoutine }` |
| `PATCH /agent/routines/:routineId` | 仅创建人或同范围高权管理者 | `UpdateProactiveRoutineInput` | `200 { routine, adjustedQuietHint? }` |
| `POST /agent/routines/:routineId/pause` | 兼作 `DIRECT_API: 'routine.pause'`；软删除/不存在返回 `404 ROUTINE_NOT_FOUND` | `{ reason? }` | `200 { routine }`（幂等，已暂停返回当前态）；历史播报卡点击已删除任务时前端 Toast 友好提示「该托管任务已删除」 |
| `POST /agent/routines/:routineId/resume` | 兼作 `DIRECT_API: 'routine.resume'`；复检余额/权限；软删除返回 `404 ROUTINE_NOT_FOUND` | `{}` | `200 { routine }`；余额仍 < 50 返回 `402 BILLING_INSUFFICIENT_CREDITS`；失权返回 `403` |
| `POST /agent/routines/:routineId/test-run` | 豁免静默时段与冷却期；不影响 `next_run_at` / `last_triggered_at` | `{}` | 阈值探针与 `BUSINESS_BRIEF` 同步返回 `200 { mode: 'SYNC', run, triggered, summaryText, broadcastId? }`；`CUSTOM_ROUTINE` 派发 Durable Turn 后返回 `202 { mode: 'ASYNC_DISPATCHED', run, triggered: true, summaryText }`，执行完成后自动投递播报 |
| `DELETE /agent/routines/:routineId` | 软删除 | - | `200 { deleted: true }` |
| `GET /agent/routines/:routineId/runs` | 有权查看该任务 | `?limit=5`（上限 20） | `{ items: ProactiveRoutineRunDto[] }` |
| `GET /agent/broadcasts/summary` | 严格按 `ctx.userId` | - | `{ unreadCount, activeRoutineCount, pausedAttentionCount, reachWindow: { startHm, endHm } }` |
| `GET /agent/broadcasts` | 严格按 `ctx.userId` | `?cursor=&limit=20` | `CursorResult<ProactiveBroadcastItemDto>` |
| `POST /agent/broadcasts/mark-read` | 严格按 `ctx.userId` | `{ upToId? }` | `200 { markedCount }` |

**2. A2UI 共享契约变更（`packages/shared/src/a2ui-actions.ts` & `a2ui-catalog.ts`）**

- `A2UI_DIRECT_API_KEYS` 新增：`'routine.pause'`、`'routine.resume'`。
- `LiquidActionSpecSchema` 中 `LOCAL_UI.op` 新增：`'draft_chat'`（用户已批准，严格零网络请求，仅将前端视图切回新普通对话草稿态并预填受控引用上下文），载荷限定 `{ broadcastId: string; briefTitle: string; briefSummary: string; routineId?: string }`；并在 `packages/ui/src/ai/liquid-action-button.tsx` 的 `LiquidActionProvider`（`useLiquidActionDispatch`）中强制校验 `catalogId === 'lingshu.business'`，严禁 `lingshu.basic` 自由卡片触发。同步更新 `.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md` §5.1 记录该已批准扩展。
- `A2UI_BUSINESS_COMPONENTS` 新增 2 张 `server_only` 卡片：
  - `'routine_config_confirm'`（`RoutineConfigConfirmPropsSchema`）：承载 `mode: 'CREATE' | 'UPDATE' | 'DELETE'`、任务名、中文频次、下次执行 `.mono`、作用域/接收人（单店隐藏）、算力与安全说明、可选静默顺延/去重提示条、关联 `approvalId`。
  - `'proactive_brief'`（`ProactiveBriefPropsSchema`）：承载 `broadcastKind`、标题、时间戳 `.mono`、副元信息（如 `0 积分巡检`）、可选 3 列指标条、要点/预警读数/晨间合并列表、及严格归口 5 类动作的底部操作栏声明。

### 2.2 配置变更

本方案无新增环境变量或外部密钥配置，复用现有数据库、Redis、BullMQ 与 `compliance_tenant_policies` 配置；业务规则常量统一收口在 `packages/shared/src/proactive-routine.ts`：

| 常量项 | 当前用途与来源 | 默认值 | 生效时机 |
|---|---|---|---|
| `PROACTIVE_ROUTINE_LIMITS.MIN_CREDIT_ENTRY_POINTS` | 周期 AI 任务只读余额前置最低准入门槛 | `50`（积分点） | 编译期常量，调度执行前只读校验 |
| `PROACTIVE_ROUTINE_LIMITS.MAX_CONSECUTIVE_CREDIT_SKIPS` | 连续余额不足自动暂停阈值 | `3` 次 | 调度执行期 |
| `PROACTIVE_ROUTINE_LIMITS.MAX_CONSECUTIVE_ERRORS` | 连续系统异常自动暂停阈值 | `3` 次 | 调度执行期 |
| `PROACTIVE_ROUTINE_LIMITS.TENANT_SOFT_MAX` / `USER_SOFT_MAX` | 系统级防滥用软上限 | `200` / `50` 条 | 创建任务时校验 |
| `PROACTIVE_ROUTINE_LIMITS.MIN_COOLDOWN_MINUTES` | 阈值探针最小冷却期 | `60` 分钟 | 创建/编辑任务时校验 |

---

### 2.3 分模块详细设计

#### 2.3.1 共享契约与数据库层（`packages/shared` + `packages/db`）

- **`packages/shared/src/proactive-routine.ts`**：定义全部枚举、Zod Schema、中文展示名映射、文案辅助常量与 DTO，作为前后端、Worker 与 A2UI 的唯一真源。
- **`packages/db/src/repositories/proactive-routine.repository.ts`**：
  - 租户侧方法全部接收 `(tx: TenantTx, tenantId: TenantId, ...)` 并使用 `createTenantScope(tx, tenantId)` / `tenantWhere(...)`，确保编译期与运行时 `TenantIsolationViolationError` 守卫 100% 通过。
  - 平台守护扫描方法明确以 `*Platform` 后缀命名且接收 `tx: PlatformTx`：`findDueScheduledRoutinesPlatform`、`listActiveThresholdRoutinesPlatform`、`listPendingMorningBuffersPlatform`。

#### 2.3.2 核心领域服务、执行核与人事门店联动（`packages/core-domains`）

- **`proactive-schedule.domain.ts`**（纯函数模块）：
  - 固定采用东八区偏移 `+08:00`（`TZ_OFFSET_MS = 8 * 60 * 60 * 1000`）进行日历拆解与拼接，彻底消除容器宿主机时区差异。
  - 月末小月顺齐：`targetDay = Math.min(dayOfMonth, daysInMonth(year, month))`（2 月 31 号 → 2 月 28/29 号）。
  - 触达时段预检：给定 `timeHm` 与 `[reachStartMinute, reachEndMinute]`，若落在区间外则返回 `{ inWindow: false, adjustedTimeHm: formatHm(reachStartMinute) }`，供确认卡与表单直接渲染 `COPY-03`。
- **`proactive-routine.service.ts`**：
  - 权限剪枝：复用 `hasPermission(ctx.role, 'billing.view')` 判断 `CREDIT_LOW_ALERT` 资格；`store_operator` 强制锁定 `scope = 'USER'`、`recipientPolicy = 'CREATOR_ONLY'`。
  - 同类巡检去重：创建 `THRESHOLD` 任务时查询同 `(tenantId, routineType, scope, storeId ?? null, scope==='USER' ? userId : null)` 的非删除任务；存在且未显式覆盖时抛出 `ROUTINE_DUPLICATE_PROBE`（携带既有任务摘要），引导用户更新原配置。
  - 套餐扩展钩子：`evaluatePlanRoutineQuota(planCode, activeCount)` 默认返回放行，为未来按档位限制预留单一收敛点。
  - 已删除任务容错：`pause`/`resume` 查无记录或 `deletedAt != null` 时抛出 `AppError.notFound('该托管任务已删除', 'ROUTINE_NOT_FOUND')`。
- **`proactive-routine.executor.ts` & `proactive-brief.aggregator.ts` & `proactive-probe.runner.ts`**（三端共享执行核，杜绝跨 app 引用）：
  - 下沉至 `packages/core-domains/src/agent-ops/`，通过窄端口（`CreditQueryPort`、`DesktopStatusQueryPort`、`BriefSummaryModelPort`、`CustomRoutineTurnDispatchPort`、`TenantConcurrencySlotPort`）隔离具体进程实现，供 `apps/api`、`apps/job-worker` 与 `apps/agent-worker` 共同复用。
  - **幂等锁与异常状态机**：分布式锁使用合法目标 `{ scope: 'tenant', tenantId, resource: ... }` + `ttlMs: 60_000` + `autoRenew: true` + `waitTimeoutMs: 0`；静默期顺延同步记录 `proactive_routine_runs(status='SKIPPED_QUIET')`；AI/模型执行包裹完整 `try/catch`，异常落库 `FAILED`（脱敏截断 `errorMessage`）、递增 `consecutive_errors` 并在正式调度 `>= 3` 时置为 `PAUSED_ERROR` 并推送 `AUTO_PAUSED` 播报。
  - **方案 A 跨进程执行**：
    - `BUSINESS_BRIEF`：确定性 SQL 聚合（新租户全零指标跳过 LLM 直接 0 积分输出冷启动引导卡）+ `BriefSummaryModelPort`（复用 `modelRuntime`）单轮只读总结；
    - `CUSTOM_ROUTINE`：由 `CustomRoutineTurnDispatchPort` 在租户事务内创建 `spawnSource: 'SCHEDULED_JOB'`、`visibilityScope: 'PRIVATE'` 的独立会话与 Durable `agent_turn`（`executionOptionsJson` 写入 `unattendedReadOnlyMode: true` 与 `proactiveRoutineRun: { routineId, runId, triggerMode }`）并发送 Redis Wake；由 `apps/agent-worker` 的 `turn-poller.ts` 按租户 `cloudConcurrencyLimit` 并发槽位认领执行，并在 Turn 终态同事务回调 `finalizeCustomRoutineTurnInTx` 更新 `run`/`consecutive_errors`/`PAUSED_ERROR` 并扇出播报。
- **人事与门店变动同事务联动（`packages/core-domains/src/org/`）**：
  - 新增 `packages/core-domains/src/org/proactive-revocation.port.ts` 定义极薄回调端口 `ProactiveRoutineRevocationPort`（`revokeOnMemberChangeInTx`、`revokeOnStoreFrozenInTx`）。
  - 核实 `TeamService` / `StoreService` 不持有事务，事务封装在 Store 层：将可选 `proactiveRevocation?: ProactiveRoutineRevocationPort` 注入 `packages/core-domains/src/org/team-member.store.ts`（`createPgTeamMemberStore` 的 `updateSubAccount` / `disableSubAccount` 事务内）与 `packages/core-domains/src/org/store.store.ts`（`createPgStoreDataStore` 的 `freezeStoreAtomic` 事务内），在用户状态/角色/门店变更或门店冻结 SQL 之后同事务暂停失权任务并写入 `PERMISSION_PAUSED` 播报（`COPY-11`）。
  - 同步收口 `apps/api/src/app.ts` 改用 `@lingshu/core-domains/org` 的 `createPgStoreDataStore` / `createPgTeamDataStore`（并将 `apps/api/src/modules/store/store.store.ts`、`apps/api/src/modules/team/team-member.store.ts` 转为薄 re-export 或移除冗余副本），确保网页操作与 AI 对话（`sys_store_team`）100% 共享同一事务钩子。

#### 2.3.3 Agent Runtime 无人值守白名单红线与 `sys_routine` 能力包（`packages/agent-runtime` + `apps/agent-worker`）

- **双层无人值守白名单只读安全红线（`packages/agent-runtime/src/core/`）**：
  - **类型契约（`core/types.ts`）**：
    - `ExecuteAgentRunInput` 新增 `readonly unattendedReadOnlyMode?: boolean`；
    - `ToolSpec` 新增显式白名单标记 `readonly isReadOnly?: boolean`（**白名单放行，缺省视为非只读**；仅允许明确标注 `isReadOnly: true` 的只读工具在无人值守下运行，彻底堵死 `sys_memory_save_personal_preference`、`sys_routine_toggle_status` 等未标 `isWriteExternal` 的 L1 写库工具漏防）。
  - **公共判定纯函数**（`core/tool-plane.ts` 导出）：
    - `isAllowedInUnattendedReadOnlyMode(spec, effectiveHitlLevel)` 严格要求：`spec.isReadOnly === true && effectiveHitlLevel === 'L1_AUTO' && !spec.isWriteExternal`（其中 `effectiveHitlLevel = override ?? spec.dynamicGovernance?.hitlLevel ?? spec.hitlLevel ?? 'L1_AUTO'`）。
  - **第一层（前置剪枝：`core/system-capability-pack.ts` & `core/engine-prepare.ts`）**：
    - `prunePacksForContext` / `SystemCapabilityPackRegistry.pruneForContext` 增加可选参数 `options?: { readonly unattendedReadOnlyMode?: boolean }`；开启时仅保留通过 `isAllowedInUnattendedReadOnlyMode` 的只读工具，自动剔除所有写工具及无只读工具的按需包（防止 `createSystemPackLoadTool` 动态加载写能力包）；
    - `engine-prepare.ts` 同步过滤 `pluginCtx.availableTools` 与 `pluginCtx.runToolSession`（仅保留白名单只读工具，如标注 `isReadOnly: true` 的 `kb_search`、`skill_load`、`sys_overview_*`、`sys_routine_list`）。
  - **第二层（执行期硬闸门：`core/tool-plane.ts`）**：
    - `executeTool` 入参新增 `readonly unattendedReadOnlyMode?: boolean`；
    - 在 Step 4（执行前）校验 `if (input.unattendedReadOnlyMode && !isAllowedInUnattendedReadOnlyMode(spec, effectiveLevel))` → 直接返回 `failOutcome(startedAt, 'TOOL_DENIED_BY_POLICY', '当前为无人值守主动任务模式，仅允许只读分析工具，禁止任何写操作或审批挂起', false)`。
  - **BR-03 建议口径**：无人值守场景若识别到需要执行的写动作，仅在最终播报文本中输出建议与操作指引，**严禁创建悬空 `hitl_approvals` 审批单**。
  - **既有只读工具白名单补齐**：为既有只读系统工具（`kb_search`、`skill_load`、`sys_overview_*`、`sys_routine_list` 等）显式标注 `isReadOnly: true`。
- **`apps/agent-worker/src/turn-poller.ts` 接入**：
  - 从 `turn.executionOptionsJson` 读取 `unattendedReadOnlyMode === true` 透传至 `deps.executor.executeRun(...)`；
  - 在 `if (isTerminal)` 事务块内（紧跟 `agentHandoffRepository` 之后）检测 `opts['proactiveRoutineRun']`，调用 `proactiveRoutineExecutor.finalizeCustomRoutineTurnInTx(tx, ctx, ...)` 原子落库执行结果与播报。
- **`sys_routine` 能力包（`apps/agent-worker/src/system-packs/sys-routine.pack.ts`）**：
  - `preload: false`、`requiredPermissions: ['workspace.chat']`、`minPlanCode: 'TRIAL'`。
  - 6 个工具：
    - L1：`sys_routine_list`（`isReadOnly: true`）、`sys_routine_toggle_status`（`isReadOnly: false`）、`sys_routine_run_now`（`isReadOnly: false`）
    - L2 确认：`sys_routine_propose_create`、`sys_routine_propose_update`、`sys_routine_propose_delete`（均为 `isReadOnly: false`，在 `system-pack-governance.ts` 登记 `hitlLevel: 'L2_INLINE_CONFIRM'`，并通过 `createSysRoutineCardBuilders` 生成专用 `routine_config_confirm` 卡片）。
  - 审批通过回调由既有 `hitl_approvals` 恢复链路调用 `ProactiveRoutineService` 落库，并将服务端计算落库的 **`{ routineId, routineName, nextRunAtIso }`** 回传至审批裁决响应及 `card/state_updated` 载荷，由 `RoutineConfigConfirmCard` 原地格式化为 `COPY-04`（`已启用「{routineName}」 · 下次执行 {nextRunAt}`），杜绝前端本地推算偏差。

#### 2.3.4 `job-worker` 调度适配与 0 积分探针（`apps/job-worker`）

- 在 `packages/shared/src/jobs.ts` 注册：
  - `MAINTENANCE_JOB_DEFINITIONS` 新增 `PROACTIVE_ROUTINE_SWEEP`（`*/1 * * * *`）、`PROACTIVE_THRESHOLD_PROBE`（`*/5 * * * *`）、`PROACTIVE_MORNING_FLUSH`（`*/5 * * * *`），时区均为 `Asia/Shanghai`。
  - `ASYNC_WORKLOAD_JOB_NAMES` 新增 `PROACTIVE_ROUTINE_EXECUTE`。
- `apps/job-worker/src/handlers/proactive/` 下仅放薄调度 Handler（`sweep`、`execute`、`threshold-probe`、`morning-flush`），核心业务逻辑全部委托 `packages/core-domains/src/agent-ops/ProactiveRoutineExecutor`，并在 `apps/job-worker/src/worker-app.ts` 注入既有 `modelRuntime`、`RedisAgentCoordinator`（租户并发槽）、`DistributedLockPort` 与 `DesktopStatusQueryPort`。
- **BullMQ `jobId` 合法化**：入队 `PROACTIVE_ROUTINE_EXECUTE` 时严禁包含 `:`，统一采用 `prtn_exec_${routineId}_${normalizeWindowKey(windowKey)}`（`normalizeWindowKey` 将 `:`/`+`/空白替换为 `_`）。
- **租户云端并发上限排队保护（`FR-03`）**：
  - `CUSTOM_ROUTINE` 经 `apps/agent-worker` 的 `turn-poller.ts` 天然受 `ctx.entitlements.cloudConcurrencyLimit` 租户并发槽位排队保护（槽满自动 `requeueFenced`）；
  - `BUSINESS_BRIEF` 在 `PROACTIVE_ROUTINE_EXECUTE` 消费入口先调用 `acquireTenantConcurrencySlot(tenantId, entitlements.cloudConcurrencyLimit)`，槽满时通过 BullMQ `delayMs: 3_000 + randomJitter` 延迟重入队，**不写 `FAILED`、不递增 `consecutive_errors`**。
- **分批扫描与单租户错误隔离（铁律 11）**：
  - `PROACTIVE_THRESHOLD_PROBE` 与 `PROACTIVE_MORNING_FLUSH` 按 `batchSize = 50` 租户/批分页处理；单租户逻辑包裹独立 `try/catch`，异常仅记录带 `tenantId` / `traceId` 的结构化日志并继续处理后续租户。
- **`BUSINESS_BRIEF` 自然周期统计与冷启动引导**：
  - 统计口径：日报（昨日 `00:00–23:59`）、周报（上自然周周一至周日）、月报（上自然月）。
  - 数据源聚合（全量按权限与作用域过滤）：可用能量点与周期消耗（`credit_accounts` + 流水）、待办审批数（`hitl_approvals`）、知识库更新数（`kb_documents`）、桌面端在线情况（`DesktopStatusQueryPort`，未接入显示「数据接入中」）。
  - **新租户冷启动判定**：当周期消耗、待办审批、知识库更新均为 0 时，跳过 LLM 零积分输出 2~3 条可点击的冷启动引导卡（如上传首份门店知识库、配置店铺经营画像），避免输出空洞零报表。
- **人工「立即试跑」执行通道**：
  - `apps/api` 的 `POST /agent/routines/:routineId/test-run` 直接调用共享 `packages/core-domains/src/agent-ops/ProactiveRoutineExecutor`（`triggerMode: 'MANUAL_TEST'`, `bypassQuietWindow: true`, `bypassCooldown: true`, `windowKey: 'manual_' + uuid`），不更新 `next_run_at` 与 `last_triggered_at`：
    - 阈值探针：毫秒级纯数据检测，同步返回 `200 { mode: 'SYNC', run, triggered, summaryText, broadcastId? }`（未命中返回 `COPY-10`，命中投递播报并返回 `broadcastId`）；
    - `BUSINESS_BRIEF`：复用 `apps/api` 既有 `modelRuntime` 单轮总结，同步返回 `200 { mode: 'SYNC', run, triggered: true, summaryText, broadcastId }`；
    - `CUSTOM_ROUTINE`：派发 Durable `agent_turn` 交 `apps/agent-worker` 执行，立即返回 `202 { mode: 'ASYNC_DISPATCHED', run, triggered: true, summaryText: '已提交至 AI 总管家后台试跑，完成后将自动投递至「管家播报」' }`。

#### 2.3.5 前端工作台与 UI 组件（`packages/ui` + `apps/web-merchant`）

严格遵循 `lingshu-ui-ux`（V4 真源 `docs/design/lingshu-design-v4.html`）、A2UI 五类动作契约与 `web-design-guidelines`：

1. **新增 2 张 A2UI 业务卡（`packages/ui/src/ai/`）**：
   - `RoutineConfigConfirmCard`（`routine-config-confirm-card.tsx`）：`LiquidSurfaceFrame` 壳层，纯白底 + `1px outline` + `rounded-lg` + `p-5`，头部最多 1 个 `StatusBadge`（`L2 需确认`），键值对摘要展示中文频次、下次执行 `.mono`、作用域/接收人（单店隐藏）、算力与安全说明，按需展示 `InlineCallout`（静默顺延 `COPY-03` 或同类去重提示），唯一底部操作栏 `HITL_DECISION`（取消 / 确认并启用或删除），确认后消费服务端回传的 `nextRunAtIso` 原地收敛为 `COPY-04` 且刷新不复活。
   - `ProactiveBriefCard`（`proactive-brief-card.tsx`）：`LiquidSurfaceFrame` 壳层，支持 3 列等宽指标条（经营简报）、当前值/阈值对比（预警）、有效异常列表（晨间合并 `COPY-07`）与跳过/自动暂停文案（`COPY-05`/`COPY-06`/`COPY-11`）；底部唯一操作栏严格按场景组合 `LOCAL_UI('draft_chat')`（受 `catalogId === 'lingshu.business'` 强守卫）、`INSPECT_NAV`、`DIRECT_API('routine.pause' | 'routine.resume')`（若对应任务已删除返回 `404 ROUTINE_NOT_FOUND`，Toast 友好提示「该托管任务已删除」）。
   - 在 `packages/ui/src/ai/a2ui-business-cards.tsx` 注册并在 `apps/web-admin/src/gallery/registry.ts` 登记（门禁 U5），补齐状态矩阵与键盘测试。
2. **左侧置顶「管家播报」与纯净收件箱（`apps/web-merchant/src/pages/workbench/`）**：
   - `WorkbenchSidebarPanel.tsx`：在「新对话」按钮下方加固定不可删/归档的「管家播报」入口（`COPY-01`），有未读时展示品牌蓝角标（≤ 99+）；选中进入 `ProactiveBroadcastView.tsx`；在窄屏（`< 640px`）下选中「管家播报」时自动调用既有 `onCollapse` 收起侧栏轨道，并在播报顶栏左侧保留返回侧栏入口按钮，避免遮挡播报内容。
   - `ProactiveBroadcastView.tsx`：顶栏展示 `COPY-02` 运行摘要（`.mono`）+ 右侧「管理托管」按钮（`pausedAttentionCount > 0` 时带极轻暖橙提示点，点击直达弹窗第 4 Tab）；主体为 `max-w-[760px]` 时间线渲染 `ProactiveBriefCard`（按日期分隔），进入即调 `POST /agent/broadcasts/mark-read` 清未读；**底部无自由聊天输入框**；点击「围绕简报深聊」经 `LOCAL_UI: 'draft_chat'` 切回新对话草稿态并预填受控简报摘要上下文。
3. **居中弹窗「管家设置 → 主动托管」（`AiPreferenceModal.tsx` 极薄挂载）**：
   - 鉴于 `AiPreferenceModal.tsx` 已有 633 行，本次严格控制膨胀：`AiPreferenceModal.tsx` 仅将标题与顶栏触发按钮更名为「管家设置」并做极薄第 4 Tab（`routines`「主动托管」）路由挂载，**不向 `AiPreferenceModal.tsx` 新增业务状态与接口逻辑**，保持 `<Modal size="lg" viewport="stable" scroll="pane">`，严禁抽屉与弹窗叠弹窗。
   - `ProactiveRoutinesTab.tsx`：列表视图（多店管理者显示 `SegmentedControl` 筛选、顶部「+ 新建托管」`variant="primary"` 与「让总管家代配」；每行含可读名称、`StatusBadge`、中文规则与下次执行 `.mono`、`Switch` 启停/「重新启用」、「编辑」「立即试跑」（`CUSTOM_ROUTINE` 202 异步态 Toast 轻提示后台试跑中）、「最近记录」折叠展开 5 条明细、「删除」唤起 `AlertDialog` 二次确认；空态展示 `COPY-08`）。
   - `ProactiveRoutineForm.tsx`：弹窗内原地切换子视图（顶部 `← 返回列表`），5 选 1 场景卡片（专员隐藏积分余额预警）、任务名称、零 Cron 频次/阈值表单（`TextInput` / `SelectInput` / `Textarea`）、多店范围与接收人（单店隐藏）、底部实时预览下次执行 `.mono` 与东八区时段提示 + `variant="primary"`「保存并启用」。

---

### 2.4 供评审的代码设计（for review check）

本次涉及跨 7 个子系统的核心数据结构、东八区调度算法、无人值守白名单只读双层安全红线、三端共享执行器与方案 A Durable Turn 桥接、幂等锁/异常处理/并发排队状态机、以及 A2UI 五类动作契约扩展。为保持主文清晰可读，完整代码骨架、状态机不变量与待审问题统一收口在同目录附录 **[CODE_DESIGN.md](./CODE_DESIGN.md)**，涵盖：

1. **SSOT 枚举、常量与 A2UI 契约增量**（`packages/shared/src/proactive-routine.ts`、`a2ui-actions.ts`、`liquid-action-button.tsx` `business` 轨道强校验）
2. **东八区调度计算、月末顺齐与触达时段校验纯函数**（`packages/core-domains/src/agent-ops/proactive-schedule.domain.ts`）
3. **双层无人值守白名单只读安全红线**（`packages/agent-runtime/src/core/types.ts`、`system-capability-pack.ts`、`engine-prepare.ts`、`tool-plane.ts`）
4. **三端共享周期任务执行核（合法租户锁、`try/catch` 状态机、`SKIPPED_QUIET`、并发槽排队、方案 A Durable Turn 派发与终态回写）**（`packages/core-domains/src/agent-ops/proactive-routine.executor.ts`）
5. **人事/门店变动 Store 层同事务联动暂停端口**（`packages/core-domains/src/org/proactive-revocation.port.ts`、`team-member.store.ts`、`store.store.ts`）

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R1：多实例 `job-worker` 并发扫描导致重复投递** | 商家在同一调度窗口收到多条重复播报或重复扣费 | 三重幂等：① `Sweep` 乐观条件更新 `next_run_at`；② 无冒号 BullMQ `jobId` 去重 + 租户级 `autoRenew` Redis 分布式锁；③ `proactive_routine_runs(tenant_id, routine_id, window_key)` 数据库唯一索引兜底。 | PG + Redis 真机并发集成测试（AC-07） |
| **R2：无人值守自定义指令通过 Prompt 注入诱导写操作（含 L1 写库工具）** | 静默改库（写入记忆/启停任务）或越权外发，触碰 BR-03 红线 | 白名单双层硬防线：`ToolSpec.isReadOnly === true` 白名单（缺省非只读）；`system-capability-pack.ts` + `engine-prepare.ts` 前置剔除非只读工具与写能力包 + `tool-plane.ts` Step 4 执行期硬拦截返回 `TOOL_DENIED_BY_POLICY`。 | Agent Runtime 安全红线集成测试（AC-06） |
| **R3：桌面端在线态尚未落库导致 `DESKTOP_OFFLINE_ALERT` 报错或假告警** | 探针周期报错或给未绑定设备的商家刷屏假预警 | 通过 `DesktopStatusQueryPort` 隔离；未接入/未绑定时返回 `NOT_CONNECTED_YET`，探针静默不误报、试跑如实提示、简报展示「数据接入中」。 | 单元测试 + 注入模拟端口集成测试（AC-03/04） |
| **R4：人事降级/停用或门店冻结后，已入队任务仍执行或网页入口遗漏联动** | 离职/降级员工或冻结门店仍收到敏感数据播报 | 双重保障：① `core-domains/org` Store 层 `withTenantTransaction` 内同步置为 `PAUSED_PERMISSION_REVOKED`，且 `apps/api` 统一复用同一份 Store 消除双副本；② `Execute`/`MorningFlush` 执行前二次校验创建人与接收人实时权限并过滤。 | 状态联动真机集成测试（AC-07/08） |
| **R5：整点高峰单租户集中触发周期任务挤占全局 `async_workload`** | 拖慢其他租户 KB 向量化与简报投递 | 租户级 `cloudConcurrencyLimit` 并发槽保护：`CUSTOM_ROUTINE` 复用 `agent-worker` `turn-poller` 并发槽排队；`BUSINESS_BRIEF` 消费前检并发槽，槽满延迟重入队且不计入 `consecutive_errors`。 | 并发槽位限流集成测试（FR-03） |
| **R6：前端新增卡片与弹窗违背 V4 视觉或 A2UI 约束** | 引入原生控件、硬编码色值、抽屉、越界动作或自由卡片滥用 `draft_chat` | 全部组件落 `@lingshu/ui` 并登记 `registry.ts`，`draft_chat` 强制校验 `catalogId === 'lingshu.business'`，执行 `pnpm check:constraints`（U1–U5/U7/U8）与 `web-design-guidelines` 离线逐行审计。 | 静态门禁全绿 + 审计报告（AC-11） |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| **数据库迁移 `0043`** | 完全向后兼容（仅新增 4 张表与索引，不改写任何既有表结构） | 无 | 先执行 `pnpm db:migrate` 再发布 `api` / `agent-worker` / `job-worker` |
| **947 弹窗 `AiPreferenceModal`** | 向下兼容既有 3 Tab 与 `memory_manager` `INSPECT_NAV` 协议（`refId` 扩展 `'routines'`） | 无（仅标题从「画像与偏好」统一为「管家设置」并新增极薄第 4 Tab 挂载） | `web-merchant` 与 `api` 同批发布即可 |
| **A2UI 协议与旧客户端** | 新增 2 张 `lingshu.business` 卡与受 `business` 轨道限定的 `LOCAL_UI: 'draft_chat'`；旧客户端遇未知卡自动降级为纯文本摘要（`a2ui-patterns.md` §4） | 无阻断性变更 | 建议先发 `packages/shared` + `api` / `worker`，再发 `web-merchant` |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约、队列/ID 与 A2UI 扩展** | `packages/shared`、UI 规范（D5） | 新增 `packages/shared/src/proactive-routine.ts`；修改 `index.ts`、`ids.ts`、`system-capability-pack.ts`、`jobs.ts`、`a2ui-actions.ts`、`a2ui-catalog.ts`、`tenant.ts`；同步更新 `.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md` §5.1 | 无 | 类型编译全绿，枚举/Schema/白名单与 PRD §8 逐项一致 |
| **T2：数据库 Schema、迁移 `0043` 与多租户仓储** | `packages/db`（D1） | 新增 `packages/db/src/schema/proactive-routine.ts`（全字符串列 `text`）、`packages/db/migrations/0043_proactive_routines_and_broadcasts.sql`、`packages/db/src/repositories/proactive-routine.repository.ts`；修改 `schema/index.ts`、`repositories/index.ts` | T1 | 迁移可执行、无物理外键、全中文 COMMENT、`pnpm check:constraints`（T1/T2）通过 |
| **T3：东八区调度纯函数、共享执行核与 Store 层人事联动** | `packages/core-domains`（D2, D4, D6） | 新增 `packages/core-domains/src/agent-ops/proactive-schedule.domain.ts`、`proactive-routine.service.ts`、`proactive-routine.executor.ts`、`proactive-brief.aggregator.ts`、`proactive-probe.runner.ts`、`desktop-status.port.ts`、`packages/core-domains/src/org/proactive-revocation.port.ts`；修改 `agent-ops/index.ts`、`org/team-member.store.ts`、`org/store.store.ts`、`org/index.ts` | T2 | 单测覆盖月末顺齐、触达时段、权限矩阵、同类去重、合法租户锁与 `try/catch` 状态机、Store 层同事务联动（AC-02/07/08/10） |
| **T4：Agent Runtime 白名单红线、`turn-poller` 回调与 `sys_routine` 能力包** | `packages/agent-runtime`, `apps/agent-worker`（D2, D3） | 修改 `packages/agent-runtime/src/core/types.ts`、`core/system-capability-pack.ts`、`core/engine-prepare.ts`、`core/tool-plane.ts`、`core/system-pack-governance.ts`；为既有只读工具标注 `isReadOnly: true`；修改 `apps/agent-worker/src/turn-poller.ts`、`worker-app.ts`；新增 `apps/agent-worker/src/system-packs/sys-routine.pack.ts`；修改 `system-packs/index.ts` | T3 | 无人值守禁所有非白名单工具（含 L1 写库与 L2/L3）集成测试通过（AC-06）；`CUSTOM_ROUTINE` Turn 终态回写生效；对话建管 L2 确认卡透传 `nextRunAtIso` 收敛 `COPY-04`（AC-01） |
| **T5：`job-worker` 薄调度 Handler 与并发槽/分批隔离装配** | `apps/job-worker`（D2, D4） | 新增 `apps/job-worker/src/handlers/proactive/`（`sweep`、`execute`、`threshold-probe`、`morning-flush` 薄封装）；修改 `apps/job-worker/src/worker-app.ts` | T3, T4 | PG + Redis 真机集成测试覆盖无冒号 `jobId` 幂等、租户并发槽重入队、余额预检、连续 3 次暂停、0 积分探针分批隔离、晨间二次核验（AC-03/04/05/07） |
| **T6：商家端 API 路由与 `org` Store 统一收口** | `apps/api`（D2, D6） | 新增 `apps/api/src/modules/agent/merchant-agent-routine.routes.ts`；修改 `apps/api/src/modules/agent/index.ts`、`apps/api/src/app.ts`（统一复用 `@lingshu/core-domains/org` Store 注入 `ProactiveRoutineRevocationPort`）及依赖注入装配 | T3, T5 | REST 接口 + 同步/202 异步试跑豁免 + 已删任务 `404` 容错 + 网页/对话双入口人事门店联动 + 跨租户/跨用户隔离集成测试通过（AC-01/03/08） |
| **T7：A2UI 新业务卡、`draft_chat` 轨道守卫与画廊登记** | `packages/ui`, `apps/web-admin`（D5） | 修改 `packages/ui/src/ai/liquid-action-button.tsx`（`draft_chat` 限定 `lingshu.business`）；新增 `packages/ui/src/ai/routine-config-confirm-card.tsx`、`proactive-brief-card.tsx`；修改 `packages/ui/src/ai/a2ui-business-cards.tsx`、`packages/ui/src/index.tsx`、`apps/web-admin/src/gallery/registry.ts` | T1 | 4 态单测 + `basic` 轨道阻断 `draft_chat` 单测 + 键盘测试 + U5 画廊门禁通过 |
| **T8：工作台「管家播报」收件箱与「管家设置」第 4 Tab** | `apps/web-merchant` | 修改 `WorkbenchPage.tsx`、`WorkbenchSidebarPanel.tsx`（含窄屏 `< 640px` 自动收起与返回入口）、`useWorkbenchController.ts`、`AiPreferenceModal.tsx`（仅极薄第 4 Tab 挂载）、`api/agent-api.ts`；新增 `ProactiveBroadcastView.tsx`、`ProactiveRoutinesTab.tsx`、`ProactiveRoutineForm.tsx` | T6, T7 | 前端交互测试覆盖播报收件箱、窄屏协同、一键深聊、弹窗列表/表单/执行记录/202 试跑提示/已删任务 Toast/删除确认、单店降噪（AC-01/09/10） |
| **T9：静态门禁与 `web-design-guidelines` 离线逐行审计** | 全仓质量门禁 | 运行 `pnpm check:constraints`（U1–U5/U7/U8/T1/T2）与 `.agents/skills/web-design-guidelines/references/command.md` 离线逐行审计 | T8 | 门禁全绿、P0/P1 可访问性缺陷清零（AC-11） |
