# Durable Agent Runtime 持久内核、Agent 执行账本与崩溃自动接管（L1+L2）技术方案

> Feature：963 | 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-13 初版定稿） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@c24593e` | 状态：待复评（已按 [design_review.md](../review/design_review.md) 修订）

[返回需求简报](../BRIEF.md) · [代码设计附录](./CODE_DESIGN.md) · [设计评审报告](../review/design_review.md)

---

## 需求依据与验收

本方案严格承接 [PRD.md](../spec/PRD.md) 的全部功能需求（FR-01 ~ FR-08）、变更需求（CHG-01 ~ CHG-04）、业务规则（BR-01 ~ BR-09）、非功能要求（NFR-01 ~ NFR-04）与验收标准（AC-01 ~ AC-10）。

- **业务目标**：按「零历史兼容包袱、一步直达最新目标态」原则，将灵枢 Agent Runtime 升级为以 **PostgreSQL 16 为唯一热状态真源（SSOT）** 的 Durable Runtime L1+L2 底座，实现五层身份模型（`Session → Thread → Turn → Run → Step`）、三表原子提交、租约拉取调度与 `FencingToken` 防脑裂、5 步确定性崩溃接管、4 级副作用核实矩阵、私域防抖合并与 COS 纯异步冷备份。
- **不做范围**：统一 `Wait + Signal + Deadline` / Brain–Hands 异步工具 / `Steer / Pause / Resume / CANCELLING` / A2UI 异常核实卡（归属 **962 / L3**）；Session 级双轨 SSE 网关与商家端 `/workbench` 交互升级（归属 **961 / L4**）；Multi-Agent 委派与 OTel/飞轮（归属 **960 / L5**）。本次不涉及 `packages/ui`、`apps/web-admin`、`apps/desktop-agent` 及任何 UI 视觉/DOM 改动；仅对 `apps/web-merchant` 的 API 客户端与控制器做最小 TypeScript 类型编译适配（对齐新 `SendMessageReceiptDto` 与移除 `archiveVersion`，保障全仓 `typecheck` 通过）。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **PG 唯一热真源，冷热彻底物理隔离（CHG-01 / BR-07）**：在线上下文投影、检查点提交与崩溃恢复 100% 读写 PostgreSQL 16；腾讯云 COS 仅承担「> 64KB 大 Payload 同步 Spill（失败显式报错回滚）」与「静默 ≥ 30 分钟/终态会话异步冷备份（失败仅告警重试，零在线影响）」。
2. **事务外 I/O 与三表原子提交（FR-02 / 01-architecture §0.2）**：所有外部 I/O（LLM 调用、工具执行、64KB 超阈值 COS Spill、985 积分预检）必须在 PG 事务外完成；里程碑落盘时在同一 `withTenantTransaction` 内原子提交 `agent_events` + `agent_ledger_entries` + `agent_thread_states` + `agent_sessions.last_event_seq`，并前置校验 `lease_fencing_token`。
3. **租约拉取取代 HTTP 推送与 Redis 排队（FR-04 / CHG-02 / BR-08）**：彻底删除 `POST /internal/runs/dispatch`、停机 HTTP 转派与 Redis `COALESCE_NEXT` 临时排队队列；保留 `/internal/runs/fork` 供管理端 Dry-Run 沙箱使用。PG `agent_turns` 作为唯一持久化队列与租约锁真源，Redis Pub/Sub 仅作低延迟唤醒提示（辅以 2.5s 兜底轮询）。
4. **零重复调模型、零二次预冻结、零盲目重放（FR-05 / FR-06 / BR-06）**：将 LLM 调用幂等键从 `runId` 级升级为 `turnId` 级（`turn:${turnId}:llm:step:${stepSeq}`）；工具平面强制声明 4 级 `recoveryPolicy`，写工具禁止缺省落入 `SAFE_RETRY`；恢复期 L2/L3/L4 严格复用账本中的 `billing_hold_id`。
5. **四重多租户隔离与逻辑外键铁律（BR-02）**：5 张新表与 2 张升级表全部携带 `tenant_id`、零物理外键（逻辑外键全建复合索引）、启用 `FORCE RLS`、全表全列中文 `COMMENT`；跨租户认领/守护查询严格使用 `PlatformTx` 与 `*Platform` 命名，租户业务写入严格使用 `TenantTx` 与显式必填 `tenantId: TenantId`。
6. **复用优先**：直接复用 `@lingshu/db`（`createTenantScope`/`tenantWhere`/`withTenantTransaction`/`withPlatformAdminTransaction`）、`@lingshu/redis`、`@lingshu/core-domains/credit`（985 预检与 Hold 释放/提交）、`@lingshu/core-domains/file`（993 Spill 与 Zstd 冷归档）、`session-format.ts`（Session Format v4 编解码）与 `apps/job-worker` BullMQ 周期守护框架。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph API["apps/api 控制面"]
        MSG["POST /sessions/:id/messages\n(TurnIntakeService)"]
        HITL["HITL / OAuth 恢复入口\n(写入 Resume Turn)"]
        SESS["GET /sessions/:id\n(直读 PG agent_events)"]
    end

    subgraph PG["PostgreSQL 16 · 唯一热状态 SSOT"]
        T1["agent_sessions\n(last_event_seq / cold_archive_*)"]
        T2["agent_threads\n(intake_policy_json / active_turn_id)"]
        T3["agent_turns\n(queue_order / scheduled_at / lease_*)"]
        T4["agent_runs\n(turn_id / thread_id / 4维观测)"]
        T5["agent_events\n(不可变 WAL · seq 严格单调)"]
        T6["agent_ledger_entries\n(统一账本 · executionId / 4级策略)"]
        T7["agent_thread_states\n(CAS revision 结构化白板)"]
    end

    subgraph REDIS["Redis 7 · 纯加速与实时层"]
        WAKE["Pub/Sub ls:sys:agent:turn_wake\n(唤醒提示，丢消息由 PG 轮询兜底)"]
        LIVE["SSE Stream / Cancel / 熔断 / 并发槽"]
    end

    subgraph WORKER["apps/agent-worker 无状态执行面"]
        POLL["TurnPoller\n(FOR UPDATE SKIP LOCKED + 10s 续租)"]
        RECOV["TurnRecoveryEngine\n(5 步确定性恢复 + 4 级副作用矩阵)"]
        LOOP["AgentRuntimeEngine\n(里程碑三表原子提交 + Fencing 校验)"]
    end

    subgraph JOB["apps/job-worker 周期守护"]
        SWEEP["孤立 Run 观测收口\n(不抢杀可接管 Turn)"]
        COLD["COS 异步冷归档\n(静默≥30m/终态 -> .jsonl.zst)"]
    end

    COS["腾讯云 COS (993 文件中心)\n>64KB Spill + 异步冷备份"]

    MSG -->|"1. 985 只读预检\n2. 幂等+防抖写 Turn"| T3
    HITL -->|"写 Resume Turn"| T3
    MSG -->|"发布唤醒提示"| WAKE
    HITL -->|"发布唤醒提示"| WAKE
    SESS -->|"直读热事件"| T5

    WAKE -->|"低延迟唤醒"| POLL
    POLL -->|"抢占租约 / 接管过期"| T3
    POLL --> RECOV --> LOOP
    LOOP -->|"单事务原子提交"| T5
    LOOP -->|"单事务原子提交"| T6
    LOOP -->|"单事务 CAS 更新"| T7
    LOOP -.->|">64KB 事务外 Spill\n失败显式抛错"| COS

    SWEEP -->|"仅收口无租约孤立 Run"| T4
    COLD -->|"读静默会话事件"| T5
    COLD -->|"异步上传 .jsonl.zst\n失败仅告警重试"| COS
    COLD -->|"推进 cold_archived_seq"| T1
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D1：大 Payload COS Spill 阈值定稿为 64KB（UTF-8）** | 覆盖 99% 常规 LLM 决策与短工具结果，避免 PG WAL 膨胀；超 64KB 在**事务外**先上传 COS（993 `agent/payload_spill`），PG 存指针 `{ __spilled: true, fileId, byteLength, preview }`；上传失败直接抛错中止，杜绝静默降级（BR-07） | 备选 16KB 会增加正常工具结果 COS I/O；备选 256KB 会拖慢 PG WAL 复制。阈值抽为内核常量 `AGENT_DURABLE_INVARIANTS.PAYLOAD_SPILL_THRESHOLD_BYTES = 65_536` | 已拍板（解决 PRD 待确认项） | [§2.1.2](#212-数据流设计)、[CODE_DESIGN §3](./CODE_DESIGN.md#3-三表原子提交与-64kb-cos-spill) |
| **D2：跨租户租约抢占走 `PlatformTx` + 抢占后全切 `TenantTx`** | `agent-worker` 为全平台共享池，需跨租户扫描 `agent_turns`；使用 `withPlatformAdminTransaction` + `claimNextRunnableTurnPlatform` 严格遵守 `02-database-rls` 与门禁 T1/T2；一旦拿到 `turn.tenantId`，后续 Run 创建、恢复、三表提交全部落入 `withTenantTransaction(db, turn.tenantId, ...)` | 备选按租户分片轮询会引入租户注册表同步复杂度，YAGNI | 已确认 | [§2.3.3](#233-appsagent-workerpg-租约拉取调度与防脑裂)、[CODE_DESIGN §2](./CODE_DESIGN.md#2-pg-租约抢占与防脑裂仓储) |
| **D3：防抖合并幂等校验在 Thread 行锁内校验主/从请求键** | 对 `agent_turns` 建唯一索引 `(tenant_id, thread_id, client_request_id)` 覆盖首条消息；私域 `COALESCE_NEXT` 合并的后续片段记录在 `input_segments_json`（每项含 `clientRequestId`）并由 `agent_threads` `FOR UPDATE` 行锁串行化受理，查询同 Thread 下未封口/近期 Turn 即可 100% 拦截重复请求，**无需新增第 6 张请求去重表** | 代价：同一 Thread 并发发消息被行锁串行化（耗时 <5ms，单会话写并发本身即串行，零瓶颈） | 已确认 | [§2.1.1](#211-数据结构设计)、[CODE_DESIGN §4](./CODE_DESIGN.md#4-thread-受理策略与私域防抖合并) |
| **D4：HITL / OAuth 恢复入口在 963 切至 PG Turn 排队（零 HTTP 推送残余）** | CHG-02/BR-08 严禁保留 `dispatchRun` 和 Redis `COALESCE_NEXT` 队列；`agent-hitl.service.ts` 与 `capability.module.ts` 改为向 `agent_turns` 写入带 `resume_payload_json` 的 `QUEUED` Turn 并发布唤醒信号，962 上线 `signalTurn()` 后平滑收口，避免 963 留双轨或破坏现有 HITL/OAuth 测试 | 代价：963 保留 `resume_payload_json` 供现有 `resume-handler.ts` 消费，962 交付原位 `toolCallId` 回填时移除该字段（退出条件明确） | 已确认（临时过渡字段退出条件：962 L3 合并） | [§2.3.5](#235-appsapi受理改造与旧路径清理) |
| **D5：`agent_sessions` 废弃 `archive_file_id` / `archive_version`，直切 `cold_archive_file_id` / `cold_archived_seq`** | 贯彻零兼容包袱原则（CHG-01/CHG-04）；在线会话详情（`agent-session.service.ts`）与回放（`session-replay.ts`）改为直读 PG `agent_events`；热序列游标由 `last_event_seq` 唯一承载 | 需同步更新 `agent-session.repo.ts`、`agent-session.service.ts`、`session-replay.ts`、`fork-sandbox.ts` 与相关测试 | 已确认 | [§2.1.1](#211-数据结构设计)、[§2.3.6](#236-appsjob-worker孤立-run-收口与-cos-异步冷归档) |
| **D6：工具平面 `recoveryPolicy` 注册期 Fail-Fast 校验与 `onBeforeExecute` 织入点** | `ToolSpec` 新增 `recoveryPolicy?: ToolRecoveryPolicy` 与可选 `verifyHandler`；`createCoreToolPlane` 注册期校验写工具严禁缺省或声明为 `SAFE_RETRY`；`executeTool` 新增 `executionId`、`existingBillingHoldId` 与 `onBeforeExecute` 回调（在步骤 ⑧ `holdCredits` 之后、步骤 ⑨ `spec.execute()` 之前同步将 `TOOL_CALL(DISPATCHED, billingHoldId)` 落盘），计费幂等键统一升级为 `executionId` 级 | 强制所有现有外部写工具与动态连接器补齐策略声明；若 `onBeforeExecute` 触发 `TurnFencingLostError` 则立即释放刚建 Hold 并中止，严禁执行外部写调用 | 已确认（已解决 P0-3） | [§2.3.4](#234-packagesagent-runtime-与-packagesmodel-runtime5-步恢复4-级矩阵与明文存证)、[CODE_DESIGN §5](./CODE_DESIGN.md#5-5-步确定性崩溃恢复与-4-级副作用核实矩阵) |
| **D7：`model_invocation_logs` 补齐明文结构化请求/结果与 `(tenant_id, idempotency_key)` 索引** | 业务方拍板：`model_invocation_logs` 新增 `request_payload_json`（完整明文用户输入/请求体）与 `response_payload_json`（完整明文模型输出，含 `text`/`reasoningText`/`toolCalls`/`object`），**直接存储明文、不脱敏**，并建索引 `idx_minv_tenant_idem (tenant_id, idempotency_key)`；流式 `stream-pipeline.ts` 在 `yield finish` 前落盘，使步骤 3 `LlmRecoveryPort` 能 100% 精确还原 `assistantResult`（含 `toolCalls`），彻底覆盖崩溃零重复调模型 | 需同步升级 `packages/db`（`0021` 迁移 + `model-runtime.ts`）与 `packages/model-runtime` 写入管线；30 天 `purgeExpiredBodiesPlatform` 同步清理这两个明文字段 | 用户已拍板（已解决 P0-1） | [§2.1.1](#211-数据结构设计)、[§2.3.4](#234-packagesagent-runtime-与-packagesmodel-runtime5-步恢复4-级矩阵与明文存证)、[CODE_DESIGN §1](./CODE_DESIGN.md#1-数据库迁移与-drizzle-schema-核心骨架) |
| **D8：`apps/web-merchant` 纳入最小类型编译适配** | `@lingshu/shared` 升级 `SendMessageReceiptDto` 并移除 `AgentSessionDto.archiveVersion` 后，`apps/web-merchant` 直接引用该 DTO 会导致全仓 `typecheck` 失败；963 仅做 `agent-api.ts`、`useWorkbenchController.ts`、`workbench.test.tsx` 的最小编译对齐，不改 UI 视觉、组件与 DOM，完整双轨 SSE 留给 961 | 最小化影响面（3 个文件），确保 AC-10 全仓 `typecheck` 零报错 | 用户已确认（已解决 P1-1） | [§2.3.7](#237-appsweb-merchant最小类型编译适配)、[§4](#4-兼容性考量) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

迁移脚本：`packages/db/migrations/0022_durable_agent_runtime_core.sql`（承接 `0020_qianwen_provider_preset.sql`）。

1. **历史运行时数据清理（CHG-04 / BR-09）**：
   - 迁移开头执行 `TRUNCATE TABLE hitl_approvals, agent_runs, agent_sessions;`。
   - 严格**不触碰** `agent_presets`、`agent_preset_versions`、`agent_skills`、`tenant_agent_memories`。
2. **存量表升级（3 张）**：
   - **`agent_sessions`**：
     - 新增 `last_event_seq INTEGER NOT NULL DEFAULT 0`（会话公共时间线严格单调游标；`appendEventsAtomic` 推进时同步维护 `event_count = last_event_seq`，保证存量统计字段一致）
     - 新增 `cold_archive_file_id TEXT`（最近一次异步冷归档 COS 文件 ID）
     - 新增 `cold_archived_seq INTEGER NOT NULL DEFAULT 0`（已异步冷归档的最大 `seq`）
     - 删除旧列 `archive_file_id`、`archive_version`（消除在线 COS 归档语义）
     - 新增冷归档扫描索引：`idx_agent_sessions_cold_archive ON agent_sessions (last_active_at) WHERE deleted_at IS NULL AND last_event_seq > cold_archived_seq`
   - **`agent_runs`**：
     - 新增 `thread_id TEXT NOT NULL`（所属 Thread ID，`athr_*`）
     - 新增 `turn_id TEXT NOT NULL`（所属 Turn ID，`atrn_*`）
     - 保留既有唯一索引 `uq_agent_runs_tenant_idem (tenant_id, idempotency_key)`；**明确约定**每次认领/接管新建 Run 时 `idempotency_key = "${turn.id}:fencing:${turn.leaseFencingToken}"`，保证同 Turn 多次接管天然唯一、绝不触发 23505 冲突
     - 新增索引：`idx_agent_runs_tenant_turn (tenant_id, turn_id, created_at DESC)`、`idx_agent_runs_tenant_thread (tenant_id, thread_id, created_at DESC)`
   - **`model_invocation_logs`**（按用户决策 D7 补齐明文存证与恢复查询索引）：
     - 新增 `request_payload_json JSONB`（完整明文用户输入与请求参数，含 `messages`/`tools`，不脱敏）
     - 新增 `response_payload_json JSONB`（完整明文模型调用结果，含 `text`/`reasoningText`/`toolCalls`/`object`，不脱敏）
     - 新增复合索引：`idx_minv_tenant_idem ON model_invocation_logs (tenant_id, idempotency_key)`（加速崩溃恢复步骤 3 O(1) 定位）
3. **新增核心表（5 张，全部零物理外键、全列中文 `COMMENT`、`FORCE RLS`、`GRANT ... TO lingshu_app`）**：

| 表名 | 主键前缀 | 核心字段 | 关键约束与索引 |
|---|---|---|---|
| **`agent_threads`** | `athr_` | `id`, `tenant_id`, `session_id`, `parent_thread_id`, `delegation_id`, `depth`（默认 0，`CHECK (depth >= 0 AND depth <= 2)`）, `agent_code`, `preset_version`, `state_schema_version`（默认 1）, `intake_policy_json`（JSONB）, `active_turn_id`, `status`（`ACTIVE`/`COMPLETED`/`ARCHIVED`）, `created_at`, `updated_at` | `idx_agent_threads_tenant_session (tenant_id, session_id)`；部分唯一索引 `uq_agent_threads_primary_per_session ON (tenant_id, session_id) WHERE parent_thread_id IS NULL`（保证每会话唯一主 Thread）；`idx_agent_threads_tenant_parent (tenant_id, parent_thread_id) WHERE parent_thread_id IS NOT NULL` |
| **`agent_turns`** | `atrn_` | `id`, `tenant_id`, `session_id`, `thread_id`, `triggered_by`, `actor_role`, `store_id`, `trace_id`, `client_request_id`, `queue_order`（`BIGINT` 同 Thread 递增）, `scheduled_at`（`TIMESTAMPTZ`）, `input_segments_json`（JSONB 数组）, `coalesce_sealed`（`BOOLEAN DEFAULT FALSE`）, `total_input_chars`（`INTEGER DEFAULT 0`）, `execution_options_json`（JSONB：thinkingMode/connectors/skills/a2uiAction/entitlements/policy）, `resume_payload_json`（JSONB，供 963 承接 HITL/OAuth 恢复，962 移除）, `status`（8 态）, `lease_owner`, `lease_expires_at`, `lease_fencing_token`（`BIGINT DEFAULT 0`）, `retry_count`（`INTEGER DEFAULT 0`）, `max_retries`（`INTEGER DEFAULT 3`）, `error_code`, `pending_steers_json`（JSONB 默认 `[]`）, `paused_at`, `cancel_requested_at`, `finished_at`, `created_at`, `updated_at` | `uq_agent_turns_tenant_thread_req (tenant_id, thread_id, client_request_id)`；`uq_agent_turns_tenant_thread_order (tenant_id, thread_id, queue_order)`；**调度热索引** `idx_agent_turns_sched_queued ON (scheduled_at, queue_order) WHERE status = 'QUEUED'`；**过期租约接管热索引** `idx_agent_turns_sched_expired ON (lease_expires_at) WHERE status = 'RUNNING'`；`idx_agent_turns_tenant_thread_active ON (tenant_id, thread_id, queue_order) WHERE status IN ('QUEUED', 'RUNNING', 'WAITING', 'PAUSED', 'CANCELLING')` |
| **`agent_events`** | `aevt_` | `id`, `tenant_id`, `session_id`, `seq`（`INTEGER NOT NULL`）, `thread_id`, `turn_id`, `run_id`, `event_type`, `payload_json`（JSONB，>64KB 自动存 COS Spill 指针）, `ignorable`（`BOOLEAN DEFAULT FALSE`）, `surface_op_json`（JSONB）, `created_at` | **唯一单调约束** `uq_agent_events_tenant_session_seq (tenant_id, session_id, seq)`；`idx_agent_events_tenant_turn (tenant_id, turn_id, seq)`；`idx_agent_events_tenant_session_type (tenant_id, session_id, event_type, seq DESC)`（加速定位最近 `compaction/summary`） |
| **`agent_ledger_entries`** | `aldg_` | `id`（对外即 `executionId`）, `tenant_id`, `session_id`, `thread_id`, `turn_id`, `origin_run_id`, `step_seq`, `entry_kind`（5 态）, `idempotency_key`, `status`（7 态）, `recovery_policy`（4 级）, `billing_hold_id`, `tool_call_id`, `tool_name`, `wait_kind`, `signal_key`, `deadline_at`, `input_hash`, `input_json`（JSONB，用于安全重放/核实）, `result_json`（JSONB，>64KB Spill）, `evidence_refs_json`（JSONB）, `applied_at_event_seq`（`INTEGER`）, `created_at`, `updated_at` | `uq_agent_ledger_tenant_idem (tenant_id, idempotency_key)`；`idx_agent_ledger_tenant_turn_step (tenant_id, turn_id, step_seq, created_at)`；`idx_agent_ledger_tenant_signal (tenant_id, signal_key) WHERE signal_key IS NOT NULL`；`idx_agent_ledger_deadline (deadline_at) WHERE status = 'WAITING' AND deadline_at IS NOT NULL` |
| **`agent_thread_states`** | `atst_` | `id`, `tenant_id`, `thread_id`, `namespace`, `schema_version`（`INTEGER DEFAULT 1`）, `revision`（`INTEGER DEFAULT 1`）, `state_json`（JSONB）, `updated_at`, `created_at` | **唯一命名空间约束** `uq_agent_thread_states_tenant_thread_ns (tenant_id, thread_id, namespace)`；`idx_agent_thread_states_tenant_thread (tenant_id, thread_id)` |

> **Shared Branded ID 扩展（`packages/shared/src/ids.ts`）**：新增 `AgentThreadId`（`athr_`）、`AgentTurnId`（`atrn_`）、`AgentEventId`（`aevt_`）、`AgentLedgerEntryId`（`aldg_`）、`AgentThreadStateId`（`atst_`）及对应 Zod Schema 与 `IdFactory` 方法。

#### 2.1.2 数据流设计

##### 链路 A：里程碑三表原子提交与 64KB COS Spill（FR-02 / FR-07）

```mermaid
sequenceDiagram
    participant Engine as AgentRuntimeEngine
    participant Spill as PayloadSpillGuard (事务外)
    participant COS as 993 FileService / COS
    participant PG as PostgreSQL (withTenantTransaction)

    Engine->>Spill: 检查待写 events[].payload 与 ledger[].result (UTF-8 byteLength)
    alt 任一 payload > 64KB (65536 bytes)
        Spill->>COS: ingestServerStream(bizDomain='agent', bizScene='payload_spill')
        alt COS 失败/超时
            COS-->>Spill: Error
            Spill-->>Engine: 抛出 STORAGE_PROVIDER_UNAVAILABLE (中止步骤，零 PG 写入)
        else COS 成功
            COS-->>Spill: fileId
            Spill-->>Engine: 替换为 { __spilled: true, fileId, byteLength, preview }
        end
    end
    Engine->>PG: BEGIN withTenantTransaction(db, tenantId)
    PG->>PG: 1. 校验 Turn Fencing: SELECT 1 FROM agent_turns WHERE tenant_id=$1 AND id=$2 AND lease_fencing_token=$3 FOR SHARE
    alt Fencing 失配 (已被其他 Worker 接管)
        PG-->>Engine: ROLLBACK + 抛出 TurnFencingLostError (立即自杀中止)
    end
    PG->>PG: 2. 原子推进 agent_sessions.last_event_seq += N RETURNING last_event_seq
    PG->>PG: 3. 批量 INSERT agent_events (seq 严格单调连续)
    PG->>PG: 4. UPSERT/UPDATE agent_ledger_entries (含 applied_at_event_seq)
    opt 携带 threadStateMutations
        PG->>PG: 5. CAS UPDATE agent_thread_states WHERE revision = expectedRevision
        alt Revision 冲突
            PG-->>Engine: ROLLBACK + 抛出 ThreadStateConflictError
        end
    end
    PG-->>Engine: COMMIT (返回 assignedSeqs & updatedRevisions)
```

##### 链路 B：崩溃接管与 5 步确定性恢复（FR-05 / FR-06）

1. **抢占与毒丸判断**：Worker B 通过 `claimNextRunnableTurnPlatform` 认领 `status = 'RUNNING' AND lease_expires_at < NOW()` 的过期 Turn：
   - 若 `retry_count >= max_retries`（默认 3）：事务内直接置 `status = 'FAILED'`、`error_code = 'TURN_MAX_RETRIES_EXCEEDED'`、`finished_at = NOW()`、`lease_owner = NULL`，结束。
   - 否则：递增 `retry_count += 1`、`lease_fencing_token += 1`，写入 `lease_owner = workerId`、`lease_expires_at = NOW() + 30s`，新建 `agent_runs` 挂入原 `(thread_id, turn_id)`。
2. **步骤 1（重建现场）**：查询 `agent_events` 中最近一条 `event_type = 'compaction/summary'`，提取 `coveredUntilSeq`（无则 0），仅加载 `seq > coveredUntilSeq` 的事件（遇 `__spilled: true` 按需从 993 取回正文）投影为 `loopMessages`；同时加载该 Turn 全部 `agent_ledger_entries`。
3. **步骤 2（收口 `COMPLETED` 未落事件条目）**：遍历 `status = 'COMPLETED' AND applied_at_event_seq IS NULL` 的账本：
   - `LLM_STEP`：直接取 `result_json` 补写 `assistant/message` 事件并回填 `applied_at_event_seq`，零重复调模型。
   - `TOOL_CALL / WAIT_SIGNAL / DELEGATION`：按原 `tool_call_id` 补写 `tool/result` 事件并回填 `applied_at_event_seq`。
4. **步骤 3（处置 `DISPATCHED` 在途条目）**：
   - `LLM_STEP`：查 `LlmRecoveryPort.lookupByIdempotencyKey(tenantId, entry.idempotencyKey)`（命中 `model_invocation_logs` 的 `idx_minv_tenant_idem` 索引）；若 `status === 'SUCCEEDED'` 且 `response_payload_json` 非空，直接按明文结构化结果（`text` / `reasoningText` / `toolCalls`）转 `COMPLETED` 并原子补写 `assistant/message` 事件，**100% 零重复调模型**；未完成则检查 `hold_id`（仅在存在未结算活跃 Hold 时释放）、将旧条目置 `FAILED` 并以新尝试键 `turn:${turnId}:llm:step:${stepSeq}:r${turn.retryCount}` 重算（严禁双扣）。
   - `DELEGATION`：查询 `agent_threads` 是否已存在同 `delegation_id` 子 Thread，已建则续接，未建则补派（960 完整启用，963 保证协议位闭环）。
   - `TOOL_CALL`：按 4 级 `recoveryPolicy` 处置（复用原 `billing_hold_id`，严禁二次预冻结）：
     - `SAFE_RETRY`：安全重放工具 → 写 `COMPLETED` + `tool/result`。
     - `IDEMPOTENT_REPLAY`：携带原 `executionId`（`entry.id`）与 `existingBillingHoldId` 重放/查单 → 写 `COMPLETED` + `tool/result`。
     - `VERIFY_BEFORE_RETRY`：调用 `spec.verifyHandler(ctx, { executionId, toolCallId, args })` → `COMPLETED` 直接取回并提交原 Hold（幂等键 `tool_commit:${executionId}`）；`RUNNING` 转账本 `WAITING`；`NOT_FOUND` 带原 `executionId` + 原 Hold 安全重发；`UNREACHABLE`/超时/异常降级为 `MANUAL_RECONCILE`。
     - `MANUAL_RECONCILE`：严禁调 `execute()`、严禁新开 Hold；原子提交账本 `status = 'NEEDS_RECONCILE'`（保留 `billing_hold_id`）+ 事件 `plugin:lingshu/reconcile-required`。
5. **步骤 4（检查挂起与控制态 + 尾部 `assistant` 协议收敛）**：
   - 若存在任意 `WAITING` 或 `NEEDS_RECONCILE` 账本 → Turn 落 `WAITING`；若 `paused_at` 非空 → Turn 落 `PAUSED`；若 `cancel_requested_at` 非空 → Turn 落 `CANCELLING`。以上均原子释放 `lease_owner`/`lease_expires_at` 与并发槽并结束当前 Run。
   - **尾部 `assistant/message` 收敛（解决 P0-2）**：明确 `step_seq` 语义——同一推理步的 `LLM_STEP` 与其派生的所有 `TOOL_CALL` 共享同一 `step_seq`。检查 `loopMessages` 末尾最近一条 `assistant` 消息：
     - 若该步 `LLM_STEP` 已 `COMPLETED` 且 `toolCalls` 为空 → 本 Turn 已在崩溃前产生最终答复，直接返回 `ALREADY_COMPLETED` 收敛 Turn 终态（零多余 LLM 调用）；
     - 若该步 `toolCalls` 非空 → 对比已有 `tool/result`（或已应用账本）的 `toolCallId` 集合，对缺失的 pending `toolCalls` 返回 `RESUME_PENDING_TOOLS(stepSeq, pendingToolCalls)`，先补齐执行剩余工具并落账本与 `tool/result` 事件，全部收敛后再进入 `stepSeq + 1` 续跑，杜绝 LLM API 400 `tool_call_id mismatch` 或丢失工具调用。
6. **步骤 5（无缝续跑）**：仅当步骤 4 确认所有已规划工具均已收敛且需要下一轮推理时，取已收敛的最大 `step_seq`，从 `lastStepSeq + 1` 进入 `executeAgentStepLoop` 续跑直至终态。

#### 2.1.3 接口设计

##### 1. 商家端发送消息接口契约升级（CHG-02 · `packages/shared/src/agent.ts`）

`POST /api/v1/merchant/agent/sessions/:sessionId/messages` 请求体新增可选 `threadId?: AgentThreadId`（缺省自动路由会话主 Thread），保留 `clientRequestId`（兼容字段名 `idempotencyKey` 统一收口为 `clientRequestId`，路由 Zod 校验必填）。

目标态响应 `SendMessageReceiptDto`（替换旧 `{ mode: 'DISPATCHED' | 'QUEUED', runId }`）：

```ts
export interface SendMessageReceiptDto {
  readonly sessionId: SessionId;
  readonly threadId: AgentThreadId;
  readonly turnId: AgentTurnId;
  readonly status: AgentTurnStatus; // 受理返回 'QUEUED'（若命中已受理幂等键则返回当前实际状态）
  readonly scheduledAt: string;     // ISO-8601，工作台为 now，私域防抖为窗口截止时间
  readonly coalesced: boolean;      // true 表示合并进了已有未封口防抖 Turn
  readonly segmentCount: number;    // 当前 Turn 已合并片段数（1..10）
}
```

##### 2. 新增共享枚举与常量（`packages/shared/src/agent.ts` & `errors.ts` & `tenant.ts`）

- 枚举：`AGENT_THREAD_STATUSES`、`AGENT_TURN_STATUSES`（8 态）、`AGENT_LEDGER_ENTRY_KINDS`（5 态）、`AGENT_LEDGER_ENTRY_STATUSES`（7 态）、`TOOL_RECOVERY_POLICIES`（4 级）、`THREAD_IN_FLIGHT_POLICIES`（2 态）。
- 内核常量 `AGENT_DURABLE_INVARIANTS`：
  - `LEASE_TTL_MS = 30_000`、`LEASE_RENEW_INTERVAL_MS = 10_000`
  - `FALLBACK_POLL_INTERVAL_MS = 2_500`、`DEFAULT_TURN_MAX_RETRIES = 3`
  - `PAYLOAD_SPILL_THRESHOLD_BYTES = 65_536`（64KB）
  - `COALESCE_DEFAULT_DEBOUNCE_MS = 2_500`、`COALESCE_DEFAULT_MAX_DEBOUNCE_MS = 6_000`
  - `COALESCE_MAX_SEGMENTS = 10`、`COALESCE_MAX_CHARS = 8_000`
  - `COLD_ARCHIVE_IDLE_MS = 30 * 60 * 1_000`（30 分钟）
- 错误码（`packages/shared/src/errors.ts`）：新增 `TURN_MAX_RETRIES_EXCEEDED`、`AGENT_TURN_FENCING_LOST`、`AGENT_THREAD_STATE_CONFLICT`、`AGENT_TURN_NOT_FOUND`、`AGENT_THREAD_NOT_FOUND`。
- Redis Key（`packages/shared/src/tenant.ts`）：新增 `RedisKeys.agentTurnWakeChannel()` → `ls:sys:agent:turn_wake`；删除不再使用的 `agentSessionQueue` / `agentSessionActive` 旧排队键。
- 守护任务名（`packages/shared/src/jobs.ts`）：新增 `MAINTENANCE_JOB_NAMES.AGENT_COLD_ARCHIVE = 'agent.cold-archive'`（默认 Cron `*/10 * * * *`，东八区）。

##### 3. `apps/agent-worker` 内网接口变更（CHG-02）

- **删除** `POST /internal/runs/dispatch` 及 `RunDispatchPayloadSchema`。
- **保留** `GET /healthz`、`GET /readyz`（返回当前租约执行中 `inFlight` 数）与 `POST /internal/runs/fork`（管理端 Dry-Run 沙箱）。

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `AGENT_WORKER_LEASE_TTL_MS` | `apps/agent-worker/src/config/env.ts`（可选测试覆盖，生产走默认） | `30000`（30s，对齐 BR-05） | Worker 启动 |
| `AGENT_WORKER_LEASE_RENEW_MS` | `apps/agent-worker/src/config/env.ts` | `10000`（10s，对齐 BR-05） | Worker 启动 |
| `AGENT_WORKER_POLL_INTERVAL_MS` | `apps/agent-worker/src/config/env.ts`（PG 兜底轮询周期） | `2500`（2.5s，对齐 FR-04） | Worker 启动 |
| `AGENT_WORKER_MAX_CONCURRENCY` | `apps/agent-worker/src/config/env.ts`（复用已有单实例并发上限） | `20`（已有默认） | Worker 启动 |
| 993 文件场景 `agent/payload_spill` | `packages/core-domains/file` 场景策略注册表 | 仅服务端直写、最大 20MB、`application/json` | API / Worker 启动 |

> 清理废弃配置：`apps/agent-worker/src/config/env.ts` 中用于停机转派 `nextRunId` 的自调用逻辑移除；`apps/api` 的 `AGENT_WORKER_INTERNAL_URL` 仅保留给 `forkSandbox` 使用。

### 2.3 分模块详细设计

#### 2.3.1 `packages/shared`：L1+L2 权威契约（SSOT）

- 变更文件：`ids.ts`、`agent.ts`、`errors.ts`、`tenant.ts`、`jobs.ts`、`index.ts`。
- 明确 `ThreadIntakePolicy` 类型与两套预设常量：`WORKBENCH_DEFAULT_INTAKE_POLICY`（`0ms / 0ms / SEPARATE_QUEUE`）与 `PRIVATE_DOMAIN_DEFAULT_INTAKE_POLICY`（`2500ms / 6000ms / COALESCE_NEXT`）。
- 明确 `TurnInputSegment` 结构：`{ clientRequestId, content, fileIds, receivedAtIso, triggeredBy }`，支撑多条私域碎片消息合并与精准幂等。

#### 2.3.2 `packages/db`：Schema、0021 迁移与仓储改造

- Schema：`packages/db/src/schema/agent.ts` 升级 `agentSessions`、`agentRuns`，新增 `agentThreads`、`agentTurns`、`agentEvents`、`agentLedgerEntries`、`agentThreadStates`；`packages/db/src/schema/model-runtime.ts` 为 `modelInvocationLogs` 新增 `requestPayloadJson`、`responsePayloadJson` 与 `idx_minv_tenant_idem`。
- 迁移：`packages/db/migrations/0022_durable_agent_runtime_core.sql`（含 `TRUNCATE`、`ALTER TABLE`（含 `model_invocation_logs`）、`CREATE TABLE`、全索引、中文 `COMMENT`、`FORCE RLS` + `GRANT`）。
- 新增仓储（全部遵守 `createTenantScope` / `tenantWhere` 与 `TenantTx` / `PlatformTx` 规范）：
  - `agent-thread.repo.ts`：`createPrimaryIfAbsent`、`findById`、`findPrimaryBySession`、`lockForIntake`（`FOR UPDATE`）、`updateActiveTurn`。
  - `agent-turn.repo.ts`：`intakeMessage`（含幂等查找——`COALESCE_NEXT` 次级 JSONB 扫描限定同 Thread 最近 20 条 Turn 窗口防全表扫描；防抖合并与 `sealTurn` 强制带 `WHERE status = 'QUEUED' AND coalesce_sealed = false RETURNING *`，返回 0 行降级开新 Turn 消除与 `claim` 的锁粒度竞态）、`claimNextRunnableTurnPlatform`（`PlatformTx` + Drizzle `sql` 参数化绑定 + `FOR UPDATE SKIP LOCKED` + 同 Thread 队首阻塞校验 + 兼容版本过滤 + 毒丸检测）、`renewTurnLease`、`assertFencingToken`、`transitionTurnStatus`（带 `leaseFencingToken` 校验）。
  - `agent-event.repo.ts`：`appendEventsAtomic`（原子递增 `agent_sessions.last_event_seq` 并同步更新 `event_count = last_event_seq`，批量写 `agent_events`）、`listSinceLastCompaction`、`listBySessionAfterSeq`（供详情投影与冷归档），并提供统一纯函数 `toLingshuSessionEvent()` 收口行字段到 `LingshuSessionEvent` 的映射。
  - `agent-ledger.repo.ts`：`createPlannedOrDispatched`、`updateStatusFenced`、`markAppliedFenced`、`findByTurnId`、`findByIdempotencyKey`。
  - `agent-thread-state.repo.ts`：`getByNamespace`、`listByThread`、`upsertCas`（`expectedRevision === 0` 插入，否则 `WHERE revision = expectedRevision` 更新）。
- 改造存量仓储：
  - `agent-session.repo.ts`：移除 `advanceArchivePointer`；新增 `findColdArchiveCandidatesPlatform(tx: PlatformTx, ...)` 与 `advanceColdArchivePointerPlatform(tx: PlatformTx, ...)`。
  - `agent-run.repo.ts`：`create` 强制必填 `threadId` + `turnId`；新增 `findOrphanRunningRunsPlatform(tx: PlatformTx, ...)`（仅匹配关联 Turn 已非 `RUNNING` 或 `lease_owner` 已失效的孤立 Run）。
  - `model-runtime.repository.ts`：`insert` 写入明文 `requestPayloadJson` / `responsePayloadJson`；新增租户侧 `findLatestByIdempotencyKey(tx: TenantTx, tenantId: TenantId, idempotencyKey: string)`（命中 `idx_minv_tenant_idem`）；`purgeExpiredBodiesPlatform` 同步置空 `requestPayloadJson` / `responsePayloadJson`。

#### 2.3.3 `apps/agent-worker`：PG 租约拉取调度与防脑裂

- **新建 `apps/agent-worker/src/turn-poller.ts`**，**删除旧 `run-scheduler.ts` 中的 HTTP 推送/Redis 排队/停机转派逻辑**：
  1. 启动时订阅 `RedisKeys.agentTurnWakeChannel()`，收到任意唤醒消息即调用 `triggerDrain()`（防抖合并 20ms 内突发唤醒）；同时启动 `setInterval(triggerDrain, pollIntervalMs)`（默认 2500ms）兜底。
  2. `triggerDrain()` 在 `inFlight.count() < maxConcurrency && !inFlight.isDraining()` 时循环调用 `agentTurnRepository.claimNextRunnableTurnPlatform` 认领可执行 Turn，直到无可执行任务或槽位满。
  3. 认领成功后，在 `withTenantTransaction(db, turn.tenantId, ...)` 中创建新的 `agent_runs` 记录（挂入 `turn.threadId` 与 `turn.id`，`idempotencyKey = "${turn.id}:fencing:${turn.leaseFencingToken}"`），并启动该 Turn 的 10s 心跳定时器（`renewTurnLease`）。若任意一次续租返回 `false`，立即 `abortController.abort('LEASE_FENCED')` 中止推理与工具调用。
  4. **优雅停机**：收到 `SIGTERM` 后停止 `TurnPoller` 认领新任务，等待在途 Turn 在宽限期内收尾；若超时强杀，已落盘的 PG 账本保证另一兼容实例在 30s 租约过期后自动接管，**不再需要 HTTP 转派**。

#### 2.3.4 `packages/agent-runtime` 与 `packages/model-runtime`：5 步恢复、4 级矩阵与明文存证

- **`packages/model-runtime`（D7 / P0-1）**：
  - 修改 `stream-pipeline.ts`、`runtime-pipeline.ts`、`modality-pipeline.ts`：向 `model_invocation_logs` 写入时不再对用户输入和模型输出调用 `redactPayload` 脱敏，直接存储完整明文 `requestPayloadJson`（`{ messages, tools }`）与 `responsePayloadJson`（`{ text, reasoningText, toolCalls, object }`），并同步明文填充 `redactedRequestBody` / `redactedResponseBody`；`stream-pipeline.ts` 在 `yield { type: 'finish' }` 前 `await` 写入 `model_invocation_logs`（单行插入 <3ms，容错不阻断流），确保崩溃窗口内恢复器可直接命中。
- **新建 `packages/agent-runtime/src/core/durable-types.ts`**：定义 `DurableCommitPort`、`TurnRecoveryPort`、`LlmRecoveryPort`、`ThreadStatePort`、`ToolVerifyResult`、`TurnFencingLostError`、`ThreadStateConflictError`。
- **新建 `packages/agent-runtime/src/adapters/pg-durable-store.adapter.ts`**，**彻底删除 `session-pg-cos.adapter.ts`**：
  - 实现 `DurableCommitPort.commitMilestone()`（事务外 >64KB Spill → 单事务 Fencing 校验 + Events + Ledger + ThreadState 原子提交）。
  - 实现 `loadContextFromPg()`（从最近 `compaction/summary.coveredUntilSeq` 读取 PG `agent_events`，遇 `__spilled` 指针按需从 993 回读；回读失败显式报错，绝不静默降级为空）。
- **新建 `packages/agent-runtime/src/core/turn-recovery.ts`**：实现纯编排的 5 步确定性恢复算法（含步骤 4 尾部 `assistant/message` 空 `toolCalls` 直接收口与 pending `toolCalls` 补齐分支），支持全量单元测试与真机故障注入测试。
- **升级 `packages/agent-runtime/src/core/step-loop.ts` & `step-loop-tools.ts` & `tool-plane.ts`**：
  - 每步 LLM 调用前：先落 `LLM_STEP(DISPATCHED, idempotencyKey = 'turn:${turnId}:llm:step:${stepSeq}')`（重算带 `:r${retryCount}`）；LLM 返回 `finish` 后立即原子提交 `LLM_STEP(COMPLETED, resultJson)` + `assistant/message` 事件（附 `applied_at_event_seq`）。
  - **`ToolPlane` 10 步管线精确织入（P0-3）**：
    - `ToolPlane.executeTool` 新增 `executionId: AgentLedgerEntryId`、`existingBillingHoldId?: HoldId`、`onBeforeExecute?: (meta) => Promise<void>`；
    - 保持现有步骤 ①~⑦（预检/DryRun/校验/RBAC/Auth/HITL）不变；进入步骤 ⑧ 若存在 `existingBillingHoldId` 则跳过 `holdCredits` 直接复用，否则以 `tool_hold:${executionId}` 创建 Hold；
    - 在步骤 ⑧ 拿到 `holdId` 后、步骤 ⑨ 调用 `spec.execute()` 前，**同步触发 `onBeforeExecute`** 将 `TOOL_CALL(DISPATCHED, id = executionId, billingHoldId, recoveryPolicy)` 原子落盘至 PG；若回调抛 `TurnFencingLostError`，立即释放刚建 Hold 并中止，绝不调用 `spec.execute()`；
    - `commitHold` 与 `releaseHold` 幂等键统一升级为 `tool_commit:${executionId}` / `tool_release:${executionId}`；
    - 注册期 Fail-Fast 校验：强制 `isWriteExternal === true` 的工具显式声明 `recoveryPolicy !== 'SAFE_RETRY'`。
- **清理 `packages/agent-runtime/src/coordination/` & 改造 `headless-launcher.ts`**：删除 `coalesce.ts` 及 `lua-scripts.ts` / `redis-coordinator.ts` 中的 `acquireOrEnqueue`、`finishOrDequeue`、`requeueHeadAndRelease` 等 Redis 临时排队脚本；`headless-launcher.ts` 同步改造为向 PG 写入 `agent_turns` + 发布 Wake 信号（不再调 HTTP 推送）。

#### 2.3.5 `apps/api`：受理改造与旧路径清理

- **`apps/api/src/modules/agent/agent.service.ts`**：
  - `sendMessage()` 严格按顺序执行：① A2UI 护栏与会话可写/归档/熔断校验 → ② **最前置 985 积分账户状态与余额只读预检（BR-01）** → ③ 附件确认与首条标题生成 → ④ `withTenantTransaction` 内调用 `agentTurnRepository.intakeMessage()`（幂等 + 工作台独立排队 / 私域防抖合并与 10 条/8000 字封口） → ⑤ 事务提交后 `redis.publish(RedisKeys.agentTurnWakeChannel(), turnId)` → ⑥ 返回目标态 `SendMessageReceiptDto`。
- **`apps/api/src/modules/agent/agent-session.service.ts`**：
  - `createSession` 同步在同事务创建主 `agent_threads`（默认工作台策略，私域渠道传参可指定 `COALESCE_NEXT`）。
  - `getSessionDetail` 彻底移除 `row.archiveFileId` / COS 读取，直接查询 `agentEventRepository.listBySessionAfterSeq` 投影消息列表。
- **`apps/api/src/modules/agent/agent-hitl.service.ts` & `apps/api/src/modules/capability/capability.module.ts`**：
  - 移除 `coordinator.acquireOrEnqueue` 与 `workerClient.dispatchRun`，改为在 PG 中向目标 Thread 插入带 `resume_payload_json` 的 `QUEUED` Turn 并发布 `agentTurnWakeChannel` 唤醒信号。
- **`apps/api/src/modules/agent/agent-worker.client.ts`**：删除 `dispatchRun` 接口与实现，仅保留 `forkSandbox`（供管理端 Dry-Run 沙箱）。

#### 2.3.6 `apps/job-worker`：孤立 Run 收口与 COS 异步冷归档

- **改造 `apps/job-worker/src/handlers/agent-zombie-sweep.ts`（CHG-03）**：
  - 不再检查旧 Redis 写锁，改为通过 `agentRunRepository.findOrphanRunningRunsPlatform` 仅查询「`agent_runs.status = 'RUNNING'` 且对应 `agent_turns` 已非 `RUNNING` 或已有更新的接管 Run 存在」的孤立观测记录，将其收口为 `ABORTED`（`errorCode = 'AGENT_WORKER_CRASHED'`），**绝不干扰可被兼容 Worker 接管的过期 Turn**。
- **新建 `apps/job-worker/src/handlers/agent-cold-archive.handler.ts`（FR-08 / BR-07）**：
  - 在 `apps/job-worker/src/worker-app.ts` 注册为 `MAINTENANCE_JOB_NAMES.AGENT_COLD_ARCHIVE`。
  - 每次扫描最多 50 个满足「`last_event_seq > cold_archived_seq` 且（`status = 'ARCHIVED'` 或（`last_active_at <= now() - 30m` 且无未终结 Turn））」的会话。
  - 逐会话从 PG 读取全量 `agent_events` 并经 `toLingshuSessionEvent()` 统一映射（遇 `{ __spilled: true, fileId, ... }` 指针**原样保留**，993 场景 `agent/payload_spill` 生命周期随会话保留、不被短期孤儿任务误删）→ `encodeSessionArchiveZstd` 编码为 Session Format v4 → 调 993 `fileService.ingestServerStream` 上传 COS → 推进 `cold_archive_file_id` 与 `cold_archived_seq` → 异步标记旧冷备文件删除。
  - 捕获单会话 COS 异常：仅记录结构化 `logger.warn` 并跳过当前会话，绝不抛出未捕获异常、绝不修改任何在线热状态。

#### 2.3.7 `apps/web-merchant`：最小类型编译适配（D8 / P1-1）

- 仅修改 `apps/web-merchant/src/api/agent-api.ts`、`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts` 与 `apps/web-merchant/src/pages/workbench/workbench.test.tsx`，对齐新的 `SendMessageReceiptDto`（`turnId` / `status` / `coalesced`）并移除已删除的 `archiveVersion` 字段引用，保障全仓 `pnpm typecheck` 与前端单测通过；**不改动任何 UI 组件、视觉样式、Token 或 DOM 结构**（完整 Session 双轨 SSE 切换归属 961）。

### 2.4 供评审的代码设计（for review check）

本次涉及核心 PG 五层表结构与迁移、跨租户 `FOR UPDATE SKIP LOCKED` 租约抢占与 `FencingToken` 防脑裂、三表原子提交与 64KB COS Spill、私域防抖合并算法及 5 步确定性崩溃恢复与 4 级副作用核实矩阵，完整代码骨架、状态机不变量与审查清单已拆出至同目录附录：

- **[代码设计附录：CODE_DESIGN.md](./CODE_DESIGN.md)**
  - **§1 数据库迁移与 Drizzle Schema 核心骨架**：`0022_durable_agent_runtime_core.sql` 关键 DDL、索引、`FORCE RLS` 及 `packages/db/src/schema/agent.ts` 变更。
  - **§2 PG 租约抢占与防脑裂仓储**：`claimNextRunnableTurnPlatform` SQL（含同 Thread 队首阻塞与毒丸判断）、`renewTurnLease` 与 Fencing 校验。
  - **§3 三表原子提交与 64KB COS Spill**：`createPgDurableStore.commitMilestone` 事务外 Spill + 单事务原子提交 + `ThreadState` CAS 冲突回滚。
  - **§4 Thread 受理策略与私域防抖合并**：`agentTurnRepository.intakeMessage`（985 前置预检顺序、幂等拦截、`COALESCE_NEXT` 2500ms/6000ms 与 10 条/8000 字封口边界）。
  - **§5 5 步确定性崩溃恢复与 4 级副作用核实矩阵**：`runDeterministicTurnRecovery` 完整逻辑、`LlmRecoveryPort` 与 `ToolPlane` `existingBillingHoldId` 复用机制。
  - **§6 COS 异步冷归档与孤立 Run 收口**：`agent-cold-archive.handler.ts` 与改造后的 `agent-zombie-sweep.ts`。

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R1：双 Worker 脑裂或旧 Worker 迟到写入覆盖新状态** | 账本/事件序错乱、重复执行 | 抢占时原子递增 `lease_fencing_token`；所有 PG 事件/账本/Turn 状态写入强制带 `WHERE lease_fencing_token = $current`；心跳续租失败立即 `abort('LEASE_FENCED')` | 真机 PG 16 并发抢占（≥5 Worker）+ 脑裂注入测试（AC-04） |
| **R2：事务内误做 COS Spill 或外调导致 PG 连接池耗尽** | 高并发下连接池被打满、长事务阻塞锁 | 强制在 `withTenantTransaction` **外部**完成 >64KB COS Spill 与工具/模型 I/O，PG 事务仅含纯 SQL 读写（耗时 <10ms） | Code Review 检查 + 故障注入测试（AC-02） |
| **R3：私域高并发连发消息产生防抖竞态或漏幂等** | 同一条消息合并两次或突破 10 条/8000 字上限 | 受理事务开头对 `agent_threads` 行加 `FOR UPDATE` 锁，同 Thread 严格串行化；合并前校验 `clientRequestId` 去重与条数/字数上限 | 真机 PG 16 并发连发与超限封口集成测试（AC-03） |
| **R4：L2/L3/L4 工具崩溃恢复时重复预冻结积分** | 商家积分被双扣或冻结泄漏 | `agent_ledger_entries.billing_hold_id` 在工具派发前落盘；恢复期调用 `ToolPlane` 显式透传 `existingBillingHoldId`，跳过 `hold()` 直接复用；L4 保留原 Hold 待人工裁决 | 4 级副作用桩 + 计费 Hold 计数器断言测试（AC-06） |
| **R5：删除旧 HTTP 推送后影响 HITL / OAuth / Fork 沙箱** | 审批恢复、OAuth 回调或管理端 Fork 沙箱回归失败 | 保留 `/internal/runs/fork`；HITL 与 OAuth 恢复入口同步切换为 PG Turn 排队 + Wake 信号；`session-replay.ts` 与 `agent-session.service.ts` 同步切直读 PG `agent_events` | 全仓受影响包 `typecheck` + 存量 HITL/OAuth/Replay 集成测试回归（AC-10） |
| **R6：`0021` 迁移误删配置资产或触发 T1/T2 租户隔离门禁失败** | 官方 Preset/Skill 丢失或静态门禁报错 | 迁移仅 `TRUNCATE hitl_approvals, agent_runs, agent_sessions`；所有跨租户方法严格以 `*Platform` 命名且传 `PlatformTx`；迁移测试断言 4 张资产表行数不变 | 真机迁移验证 + `pnpm check:constraints`（AC-01 / AC-10） |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| **数据库 Schema（`0020 → 0021`）** | **不向后兼容**（PRD CHG-04 明确决策：首期零历史包袱，清空运行时历史表） | `agent_sessions` 删除 `archive_file_id`/`archive_version`；`agent_runs` 新增非空 `thread_id`/`turn_id` | 先停写/执行 `0021` 迁移，再同步上线 `apps/api`、`apps/agent-worker`、`apps/job-worker` |
| **`POST /api/v1/merchant/agent/sessions/:id/messages`** | **不向后兼容**（PRD CHG-02 明确决策：直达目标态回执） | 响应由 `{ mode, runId }` 变更为 `{ sessionId, threadId, turnId, status, scheduledAt, coalesced, segmentCount }` | `apps/api`、内部测试及 `apps/web-merchant` 最小类型编译适配同步更新；商家端 `/workbench` 全量 Session 双轨 SSE 切换在 961（L4）完成 |
| **`apps/api ↔ apps/agent-worker` 内网协议** | **不向后兼容**（删除 `POST /internal/runs/dispatch`） | 旧 API 调 `/internal/runs/dispatch` 将收到 404；`/internal/runs/fork` 保持兼容 | `apps/api` 与 `apps/agent-worker` 同步发布 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约与错误码/RedisKeys/Job 定义** | `packages/shared` / D1 | **修改**：`packages/shared/src/ids.ts`、`agent.ts`、`errors.ts`、`tenant.ts`、`jobs.ts`、`index.ts` | 无 | 新增 5 个 Branded ID、6 组 L1+L2 枚举、`AGENT_DURABLE_INVARIANTS`、`SendMessageReceiptDto`、`AGENT_COLD_ARCHIVE` 任务名与单测通过 |
| **T2：五层 PG Schema、0021 迁移与仓储改造** | `packages/db` / D2, D3, D5, D7 | **新增**：`packages/db/migrations/0022_durable_agent_runtime_core.sql`、`src/repositories/agent-thread.repo.ts`、`agent-turn.repo.ts`、`agent-event.repo.ts`、`agent-ledger.repo.ts`、`agent-thread-state.repo.ts`<br>**修改**：`src/schema/agent.ts`、`src/schema/model-runtime.ts`、`src/repositories/agent-session.repo.ts`、`agent-run.repo.ts`、`model-runtime.repository.ts`、`src/index.ts` | T1 | 真机 PG 16 执行 `0021` 迁移通过（含 `model_invocation_logs` 明文 JSONB 与索引）；零物理外键、全中文 COMMENT、FORCE RLS 生效；资产表保留；`pnpm check:constraints` 通过（AC-01） |
| **T3：PG 三表原子提交、64KB COS Spill 与 ThreadState CAS** | `packages/agent-runtime` / D1, D5 | **新增**：`packages/agent-runtime/src/core/durable-types.ts`、`src/adapters/pg-durable-store.adapter.ts`<br>**修改**：`src/core/compaction.ts`、`src/adapters/session-replay.ts`、`src/adapters/fork-sandbox.ts`、`src/index.ts`<br>**删除**：`src/adapters/session-pg-cos.adapter.ts` | T2 | 单事务原子提交、异常回滚零部分写、>64KB Spill 正常与失败抛错、CAS 乐观锁与抗 Compaction 集成测试通过（AC-02、AC-08） |
| **T4：5 步确定性崩溃恢复、4 级副作用矩阵与模型明文存证** | `packages/agent-runtime`、`packages/model-runtime` / D6, D7 | **新增**：`packages/agent-runtime/src/core/turn-recovery.ts`、`src/adapters/model-recovery.adapter.ts`<br>**修改**：`packages/model-runtime/src/core/{stream-pipeline,runtime-pipeline,modality-pipeline}.ts`、`packages/agent-runtime/src/core/{types,tool-plane,engine,step-loop,step-loop-tools}.ts`、`src/adapters/{builtin-tools,read-attachment.tool,executor-facade}.ts` | T3 | `model_invocation_logs` 明文直存且按 `(tenant_id, idempotency_key)` 精确还原；`ToolPlane` 写工具注册期校验 + `onBeforeExecute` 织入 + `executionId` 幂等键；L1~L4 矩阵 + pending `toolCalls` 补齐 + 纯文本直接收口 + 零重复调模型/零二次预冻结真机测试通过（AC-05、AC-06） |
| **T5：`apps/agent-worker` PG 租约拉取调度与清理旧推送** | `apps/agent-worker`、`packages/agent-runtime` / D2 | **新增**：`apps/agent-worker/src/turn-poller.ts`<br>**修改**：`apps/agent-worker/src/worker-app.ts`、`internal-server.ts`、`config/env.ts`、`packages/agent-runtime/src/coordination/{redis-coordinator,lua-scripts}.ts`、`packages/agent-runtime/src/adapters/headless-launcher.ts`（同步切 PG Turn 受理 + Wake 信号）<br>**删除**：`apps/agent-worker/src/run-scheduler.ts`、`packages/agent-runtime/src/coordination/coalesce.ts` | T4 | 5 并发争抢唯一成功、过期接管 Fencing 防脑裂、`agent_runs.idempotency_key` 多次接管无冲突、毒丸 `TURN_MAX_RETRIES_EXCEEDED`、删除 `/internal/runs/dispatch` 真机测试通过（AC-04、AC-07） |
| **T6：`apps/api` 受理防抖改造、`apps/web-merchant` 最小编译适配** | `apps/api`、`apps/web-merchant` / D3, D4, D5, D8 | **修改**：`apps/api/src/modules/agent/{agent.service,agent-session.service,agent-hitl.service,agent-worker.client,merchant-agent.routes}.ts`、`apps/api/src/modules/capability/capability.module.ts`、`apps/web-merchant/src/{api/agent-api.ts,pages/workbench/useWorkbenchController.ts,pages/workbench/workbench.test.tsx}` | T2, T5 | 最前置 985 预检拦截、幂等键、工作台独立排队、私域 2500ms/6000ms 防抖与 10 条/8000 字封口、防抖到期与抢占并发零丢消息、详情直读 PG 真机测试通过；`apps/web-merchant` `typecheck` 与单测通过（AC-03） |
| **T7：`apps/job-worker` 孤立 Run 收口与 COS 异步冷归档** | `apps/job-worker` / D5 | **新增**：`apps/job-worker/src/handlers/agent-cold-archive.handler.ts`<br>**修改**：`apps/job-worker/src/handlers/agent-zombie-sweep.ts`、`src/worker-app.ts` | T2, T3 | COS 故障注入下在线对话与恢复 100% 正常；冷归档保留 Spill 指针、失败仅告警、恢复后成功上传 `.jsonl.zst` 并推进指针；孤立 Run 收口不误杀可接管 Turn（AC-09） |
| **T8：全仓清理验证、门禁与测试数据零残留验收** | 全仓 | 静态检索清理项 + 运行全仓 `typecheck`、`pnpm check:constraints` 与真机 PG 16 + Redis 7 集成测试套件（含评审补充的 4 项高危边界用例） | T1 ~ T7 | 旧路径零残余；全部 AC-01 ~ AC-10 真机通过；测试结束断言 PG/Redis 零脏数据残留（AC-10、NFR-04） |

> **业务测试缺口说明**：Feature 963 为核心 Runtime 底层基础设施升级，涉及 10 项高风险真机并发/故障注入验收场景及评审补充的 4 项边界用例（① `LLM_STEP(COMPLETED)` 含 2 个 `toolCalls` 在执行中途强杀后补齐剩余工具及纯文本直接收口；② 付费工具步骤 ⑧ `holdCredits` 后、步骤 ⑨ 执行中强杀验证 `billing_hold_id` 落盘与零二次预冻结；③ 私域防抖到期与 `claim` 并发不丢消息；④ 同 Turn 连续崩溃 2 次新建 `agent_runs` 不撞唯一键）。建议后续按需通过 `my-create-test-plan` 补齐端到端故障演练验收清单，与研发真机集成测试形成闭环。
