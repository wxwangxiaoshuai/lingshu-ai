# 统一 Wait/Signal 挂起唤醒、Brain-Hands 解耦与运行中控制面（L3）技术方案

> Feature：962 | 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-13 二轮审查定稿） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@264bcdd` | 状态：二轮复评通过

[返回需求简报](../BRIEF.md) · [代码设计附录](./CODE_DESIGN.md)

---

## 需求依据与验收

本方案严格承接 [PRD.md](../spec/PRD.md) 的全部功能需求（FR-01 ~ FR-06）、变更需求（CHG-01 ~ CHG-03）、A2UI 契约规范（UI-01 / COPY-01 ~ COPY-05）、业务规则（BR-01 ~ BR-10）、非功能要求（NFR-01 ~ NFR-04）与验收标准（AC-01 ~ AC-08）。

- **业务目标**：承接 Feature 963（L1+L2 持久内核与账本底座），按「零过渡期兼容包袱、直接落目标态」原则交付 Durable Agent Runtime v2 **L3**：
  1. 将 HITL、OAuth、异步长程 Hands、子员工、人工核实与定时器 6 类等待统一收口为 `agent_ledger_entries(status='WAITING')` + 单事务 `signalTurn()` 唤醒 + `job-worker` 统一 Deadline 守护任务；
  2. 彻底删除 `resume-handler.ts` 伪造 `user` 回执路径，实现原位 `toolCallId` 精确回填、保留同一步并行只读工具结果并闭合剩余未执行工具；
  3. 落地 Brain–Hands 物理分离协议，真实打通 `@lingshu/model-runtime` `model_async_jobs` + `job-worker` 回调闭环，并交付桌面端 WSS 异步/查证/取消适配契约与受控外部 Webhook Signal 底座；
  4. 交付 A2UI `manual_reconcile` 异常核实卡契约（严格归属 `DIRECT_API` 白名单）与三态裁决闭环；
  5. 交付运行中控制面（`Steer` / `Pause` / `Resume` / `Cancel(CANCELLING 30s 无状态核实)` / 排队 `PATCH` 编辑与 `DELETE` 撤回），清晰隔离工作台与私域 `COALESCE_NEXT`。
- **不做范围**：
  - `apps/web-merchant` 页面/交互重构、`packages/ui` 组件实现与 Session 级双轨 SSE 网关（归属紧随其后的 **Feature 961**）；仅对受删除 `resumeRunId` / `/runs/:runId/cancel` 影响的 8 个前端源码文件与 3 个前端单测文件做最小 TypeScript 编译适配（零 UI/DOM/样式变更）；
  - `apps/desktop-agent` Electron 本地 SQLite 账本与 RPA 执行器本体（归属后续桌面端 Feature）；
  - Multi-Agent `delegate_to_agent` 子 Thread 派生本体、跨会话 Handoff 与 TaskGraph（归属 **Feature 960**；962 仅提供 `SUBAGENT` `waitKind` 与 `signalKey` 唤醒协议位）。
- **代码基线核对关键发现**：
  - 真实数据库中连接器授权请求表名为 **`connector_auth_requests`**（位于 `packages/db/src/schema/capability.ts`，仓储 `capability-auth-request.repo.ts`，状态枚举 `['PENDING', 'AUTHORIZED', 'DENIED', 'EXPIRED']`），PRD 中表述为 `capability_auth_requests`，本方案及实现严格以真实表名 `connector_auth_requests` 为准。
  - `agent_turns` 已有 `pending_steers_json`、`paused_at`、`cancel_requested_at` 与 963 过渡列 `resume_payload_json`；`agent_ledger_entries` 已有 `wait_kind`、`signal_key`、`deadline_at`、`billing_hold_id`、`applied_at_event_seq`；`agent-turn.repo.ts` 的 `claimNextRunnableTurnPlatform` 已在 SQL 队首检查中包含 `PAUSED` 与 `CANCELLING`，天然满足 BR-06 队首阻塞约束。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **六类等待单一真源与单事务防死锁唤醒（FR-01 / BR-01 / NFR-02）**：所有挂起统一落 `agent_ledger_entries(status='WAITING')`；`signalTurn()` 在单次 `withTenantTransaction` 内按固定锁序（先锁 `agent_turns`，再锁 `agent_ledger_entries`）校验幂等键、推进账本状态并判定同步全齐后置 Turn 为 `QUEUED`，事务提交后再发 Redis Pub/Sub 唤醒提示，100% 杜绝并发死锁与状态竞态。
2. **统一恢复引擎取代双轨续跑（FR-02 / CHG-01 / BR-09）**：彻底删除 `resume-handler.ts`、旧 `resume_payload_json`、`resume_run_id` 与 `/runs/:runId/cancel`。`turn-poller.ts` 认领任意存在已有账本或控制标记的 Turn 时，统一经 `runDeterministicTurnRecovery` 完成信号原位回填、并行只读结果保留与剩余工具闭合，崩溃接管与信号唤醒共享同一套确定性代码。
3. **绝对无状态取消与超时收口（FR-03 / FR-06 / BR-04 / BR-07）**：严禁在 API 或 Worker 进程内使用 `setTimeout` 等待取消核实。`Cancel` 遇在途 Hands 写工具时无状态落库 `CANCELLING` 并将目标账本 `deadline_at` 收紧为 `now() + 30s`，超时统一由 `apps/job-worker` 的 `AGENT_WAIT_DEADLINE_SWEEP`（每 1 分钟，走扩展后的部分索引 `idx_agent_ledger_deadline`）捕获并降级 `NEEDS_RECONCILE`。
4. **事务外 I/O 与计费零二次预冻结（BR-02 / 01-architecture §0.2）**：所有外部调用（Hands 派发/查证/取消、Hold 结算/释放）均在 PG 事务外幂等执行；`RETRY` 严格复用原 `executionId`（`ledgerEntry.id`）与原 `billing_hold_id`；等人工类（HITL/OAuth/Reconcile）超时确定性收口、零 LLM 扣费。
5. **A2UI 五类动作防漂移（UI-01 / BR-03）**：`manual_reconcile` 归属 `lingshu.business` 服务端轨道，动作严格登记于 `A2UI_DIRECT_API_KEYS`（`'turn.reconcile_decide'`），不新增第 6 类动作、不污染 `HITL_DECISION` 与渐进授权，文案 100% 去研发化（COPY-01 ~ COPY-05）。
6. **复用优先与最小充分抽象**：复用 `@lingshu/db`（`createTenantScope` / `TenantTx` / `PlatformTx`）、`@lingshu/redis`（`createRedisLock`）、`@lingshu/model-runtime`（既有 `ModelAsyncJobCompletionRegistry` 与 `cancelAsyncModelJob`）、`@lingshu/core-domains/credit`（Hold 结算/释放）与 `apps/api` 既有 971/980 HITL 改稿校验与合规复检。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph CTRL["apps/api 控制面 & 信号入口"]
        HITL_API["POST /approvals/:id/decide\n(971改稿+980合规+单事务 signalTurn)"]
        OAUTH_API["OAuth Callback / Complete-Key\n(connector_auth_requests + signalTurn)"]
        RECON_API["POST /turns/:id/reconcile/:entryId\n(CONFIRMED_DONE / RETRY / ABORT)"]
        TURN_API["/turns/:id/{steer,pause,resume,cancel}\nPATCH / DELETE 排队消息"]
        HANDS_WH["POST /webhooks/agent-hands/:execId\n(受控签名校验 + signalTurn)"]
    end

    subgraph PG["PostgreSQL 16 · 唯一热状态 SSOT"]
        T_TURN["agent_turns\n(status / pending_steers / paused_at / cancel_requested_at)"]
        T_LEDGER["agent_ledger_entries\n(wait_kind / signal_key / deadline_at / signal_idem_keys_json)"]
        T_EVT["agent_events\n(严格 assistant.toolCalls -> tool/result 闭环)"]
        T_BIZ["hitl_approvals & connector_auth_requests\n(+ turn_id 索引，单事务强一致联动)"]
    end

    subgraph REDIS["Redis 7 · 低延迟唤醒与运行中控制提示"]
        WAKE["Pub/Sub ls:sys:agent:turn_wake"]
        TCTRL["Pub/Sub ls:{tid}:agent:turn:{turnId}:ctrl"]
    end

    subgraph BRAIN["apps/agent-worker (Brain · 无状态推理控制面)"]
        POLL["TurnPoller\n(PG 租约拉取 + 订阅 turn_wake & turn:ctrl)"]
        RECOV["runDeterministicTurnRecovery\n(原位 toolCallId 恢复 + 剩余工具闭合 + 核实卡)"]
        LOOP["StepLoop & ToolPlane\n(Step 边界消费 Steer/Pause/Cancel + ASYNC_HANDS 落账释放槽位)"]
    end

    subgraph HANDS["Hands 执行面 & apps/job-worker 守护"]
        MR_JOB["model_async_jobs\n(completionRegistry -> signalTurn)"]
        DESK["DesktopHandsAdapter\n(WSS dispatch/query/cancel 协议底座)"]
        SWEEP["AGENT_WAIT_DEADLINE_SWEEP (1m)\n(等人工确定性收口 / 30s 取消降级 / 系统类 TIMEOUT)"]
    end

    HITL_API & OAUTH_API & RECON_API & HANDS_WH -->|"单事务 signalTurn()"| T_LEDGER
    HITL_API & OAUTH_API --> T_BIZ
    TURN_API --> T_TURN
    TURN_API -->|"Cancel 时联动收敛"| T_BIZ
    TURN_API -->|"即时中断提示"| TCTRL
    T_LEDGER -->|"全齐置 QUEUED 后发提示"| WAKE

    WAKE & TCTRL --> POLL
    POLL --> RECOV --> LOOP
    LOOP -->|"挂起落 WAITING 释放槽位"| T_LEDGER
    LOOP -->|"派发异步作业"| MR_JOB
    LOOP -->|"派发桌面指令"| DESK
    MR_JOB -->|"终态回调 signalTurn()"| T_LEDGER
    SWEEP -->|"扫 idx_agent_ledger_deadline"| T_LEDGER
    SWEEP -->|"同步 EXPIRED"| T_BIZ
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D1：信号幂等键存 `agent_ledger_entries.signal_idem_keys_json`（零新表）** | FR-01 要求按 `(tenantId, ledgerEntryId, idempotencyKey)` 校验信号幂等以支持 `RETRY` 复用原 `executionId` 后再收新信号。单条账本生命周期仅产生 1~3 次信号，在行锁内检查/追加 JSONB 数组 100% 原子且零跨表 JOIN | 备选新建 `agent_signal_receipts` 表会增加新表迁移、RLS、清理脚本与仓储维护成本，YAGNI | 已确认 | [§2.1.1](#211-数据结构设计)、[CODE_DESIGN §2](./CODE_DESIGN.md#2-统一-signalturn-单事务防死锁唤醒引擎) |
| **D2：`signalTurn()` 统一锁序「先 `agent_turns` 后 `agent_ledger_entries`」** | 并发多信号同时命中同 Turn 的不同账本（如 `exec:1` 与 `exec:2`）时，若先锁账本再锁 Turn，与控制面（先锁 Turn 再锁账本）形成交叉死锁。先轻查得 `turnId`，再统一按 `agent_turns FOR UPDATE` → `agent_ledger_entries FOR UPDATE` 加锁，彻底根除死锁（NFR-02） | 需多一次轻量主键定位（命中 `idx_agent_ledger_tenant_signal` 耗时 <0.5ms），换取并发零死锁 | 已确认 | [§2.1.2](#212-数据流设计)、[CODE_DESIGN §2](./CODE_DESIGN.md#2-统一-signalturn-单事务防死锁唤醒引擎) |
| **D3：`hitl_approvals` 与 `connector_auth_requests` 新增 `turn_id` 逻辑外键** | `Cancel` 取消 `WAITING` Turn 时需同事务精确收敛该 Turn 关联的 `PENDING` 审批单（`CANCELLED`）或授权单（`EXPIRED`），同时不误伤同 Session 其他并发 Thread 的单据；并彻底删除旧 `resume_run_id` | 需在 `0023` 迁移中加列并建复合索引 `(tenant_id, turn_id)`，同步更新两表创建入口传入 `turnId` | 已确认 | [§2.1.1](#211-数据结构设计)、[§2.3.5](#235-运行中控制面与-l4-异常核实api--worker) |
| **D4：挂起时彻底取消 `closeDeferredCalls` 与假 `tool/result`，恢复期统一闭合** | 现有 `step-loop-tools.ts` 挂起时会写入假 `tool/result(PENDING_HITL_APPROVAL)` 并对后续工具写 `DEFERRED_BY_HITL`，污染对话流。改为挂起只落 `WAITING` 账本 + 卡片事件；恢复时由 `runDeterministicTurnRecovery` 原位回填并经 `RESUME_PENDING_TOOLS` 补齐同步剩余工具（FR-02） | 需将 `turn-poller.ts` 触发恢复的条件从 `if (isTakeover)` 扩展为「存在已有账本或控制标记」，一条统一代码路径同时承接崩溃接管与信号唤醒 | 已确认 | [§2.3.2](#232-原位-toolcallid-恢复与删除-resume-handlerts)、[CODE_DESIGN §3](./CODE_DESIGN.md#3-原位-toolcallid-恢复与剩余工具闭合) |
| **D5：`model_async_jobs` 通过既有 `ModelAsyncJobCompletionRegistry` 回调 `signalTurn()`** | `@lingshu/model-runtime` 已内置 `modelRuntime.client.asyncOps.completionRegistry` 终态分发机制，在 `apps/job-worker` 注册 `bizType = 'AGENT_HANDS_EXECUTION'` 监听器即可将 `SUCCEEDED/FAILED/TIMEOUT/CANCELLED` 自动桥接至 `signalTurn(exec:{executionId})`，零修改 `model-runtime` 内核表结构 | `model_async_jobs` 自身已托管其 `hold_id` 的 Commit/Release：账本仅在 `evidenceRefsJson` 记录 `modelAsyncJobId`，`agent_ledger_entries.billingHoldId` 显式置 `null`（不重复托管 Hold），彻底杜绝与 `AGENT_WAIT_DEADLINE_SWEEP` 交叉释放同一 `holdId` | 已确认 | [§2.3.4](#234-brainhands-异步协议与-model_async_jobs-真实闭环)、[CODE_DESIGN §5](./CODE_DESIGN.md#5-brainhands-协议与-model_async_jobs-回调闭环) |
| **D6：外部 Hold 释放/结算遵循「先短事务抢占终态 → 事务外幂等 I/O」** | `01-architecture §0.2` 严禁在 PG 事务内执行外部 I/O（含 Redis Lua Hold 释放/结算）。**等人工类超时与 `CANCELLING` 超时收口**必须先在短事务内锁行校验仍未终结并原子抢占终态（防止并发批准与超时扫描产生 TOCTOU 误释 Hold），提交成功后再在事务外幂等调用 `creditService.releaseHold`（失败记错误日志并由 985 `CREDIT_HOLD_EXPIRY` 兜底）；人工裁决 `CONFIRMED_DONE`/`ABORT` 持有明确裁决意图，按幂等键事务外结算/释放后再落终态 | 事务外释放偶发网络失败时依赖 985 既有的 `CREDIT_HOLD_EXPIRY` 周期回收，彻底换取零并发误释 Hold 的资金安全性 | 已确认 | [§2.3.3](#233-appsjob-worker统一-wait-deadline-守护任务)、[§2.3.5](#235-运行中控制面与-l4-异常核实api--worker) |
| **D7：`apps/web-merchant` 与 `apps/web-admin` 仅做 8 个源码文件 + 3 个单测文件的最小 TS 编译适配** | 删除 `resumeRunId` 与 `/runs/:runId/cancel` 后，为保证全仓 `pnpm typecheck` 与单测通过（AC/工程底线），仅最小调整受影响的 8 个前端源码文件与 3 个前端单测文件类型签名，严禁修改 UI 组件、视觉样式或 DOM（前端升级完整归 961） | 明确并锁死全量受影响文件（8 源码 + 3 单测），确保 962 交付即绿灯 | 已确认 | [§4 兼容性考量](#4-兼容性考量)、[§5 任务分解](#5-任务分解) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增单份数据库迁移：`packages/db/migrations/0023_durable_wait_signal_and_control.sql`（承接 `0022_durable_agent_runtime_core.sql`；严禁物理外键 DDL，全列带中文 `COMMENT`）：

1. **`agent_ledger_entries` 变更**：
   - 新增列：`signal_idem_keys_json JSONB NOT NULL DEFAULT '[]'::jsonb`（中文 COMMENT：`已消费的外部信号幂等键列表（JSON 字符串数组），支持 RETRY 复用 executionId 后再次合法接收新信号`）。
   - 新增 `CHECK` 约束：`chk_agent_ledger_wait_kind CHECK (wait_kind IS NULL OR wait_kind IN ('HITL_APPROVAL', 'OAUTH_AUTH', 'ASYNC_TOOL_HANDS', 'SUBAGENT', 'MANUAL_RECONCILE', 'TIMER'))`。
   - **重建部分索引**（覆盖 BR-04 / FR-03）：
     ```sql
     DROP INDEX IF EXISTS idx_agent_ledger_deadline;
     CREATE INDEX idx_agent_ledger_deadline
       ON agent_ledger_entries (deadline_at)
       WHERE status IN ('WAITING', 'NEEDS_RECONCILE') AND deadline_at IS NOT NULL;
     ```
2. **`agent_turns` 变更**：
   - `ALTER TABLE agent_turns DROP COLUMN IF EXISTS resume_payload_json;`（清理 963 D4 过渡字段）。
   - 复用既有列：`pending_steers_json`（类型细化为 `PendingSteerItem[]`）、`paused_at`、`cancel_requested_at`。
3. **`hitl_approvals` 变更**：
   - `ALTER TABLE hitl_approvals ADD COLUMN IF NOT EXISTS turn_id TEXT;`（中文 COMMENT：`关联 Durable Turn ID（逻辑外键，用于取消 Turn 时单事务精确收敛挂起审批单）`）。
   - `ALTER TABLE hitl_approvals DROP COLUMN IF EXISTS resume_run_id;`
   - 新增逻辑外键索引：`CREATE INDEX idx_hitl_approvals_tenant_turn ON hitl_approvals (tenant_id, turn_id) WHERE turn_id IS NOT NULL;`
4. **`connector_auth_requests` 变更**（真实表名，对应 PRD `capability_auth_requests`）：
   - `ALTER TABLE connector_auth_requests ADD COLUMN IF NOT EXISTS turn_id TEXT;`（中文 COMMENT：`关联 Durable Turn ID（逻辑外键，用于取消 Turn 时单事务精确过期挂起授权单）`）。
   - `ALTER TABLE connector_auth_requests DROP COLUMN IF EXISTS resume_run_id;`
   - 新增逻辑外键索引：`CREATE INDEX idx_conn_auth_req_tenant_turn ON connector_auth_requests (tenant_id, turn_id) WHERE turn_id IS NOT NULL;`

> **减法检查**：本次**零新增数据表**，全部复用 963 既有 5 张持久表与 2 张业务单据表，仅做 3 个必要小列调整与 1 个部分索引扩展。

#### 2.1.2 数据流设计

##### 流 1：统一 `signalTurn()` 单事务防死锁唤醒流

```mermaid
sequenceDiagram
    participant Caller as 信号源 (HITL / OAuth / Hands / Reconcile / Sweep)
    participant Repo as agentSignalRepository.signalTurn
    participant PG as PostgreSQL (TenantTx)
    participant Redis as Redis Pub/Sub (turn_wake)

    Caller->>Repo: signalTurn(tx, tenantId, { signalKey, idempotencyKey, targetStatus, resultJson, ... })
    Repo->>PG: 1. 轻查 (tenant_id, signal_key) 定位 entryId + turnId
    alt 未找到账本
        Repo-->>Caller: { applied: false, reason: 'NOT_FOUND' }
    end
    Repo->>PG: 2. SELECT ... FROM agent_turns WHERE id=turnId FOR UPDATE (固定锁序 1)
    Repo->>PG: 3. SELECT ... FROM agent_ledger_entries WHERE id=entryId FOR UPDATE (固定锁序 2)
    alt signal_idem_keys_json 已包含 idempotencyKey
        Repo-->>Caller: { applied: false, idempotentReplay: true, turnStatus }
    else 账本非 WAITING/NEEDS_RECONCILE
        Repo-->>Caller: { applied: false, reason: 'ALREADY_RESOLVED', turnStatus }
    end
    Repo->>PG: 4. 更新账本 status + result_json + evidence_refs_json + 追加 idempotencyKey
    Repo->>PG: 5. 查询同 Turn 同 step_seq 剩余 status IN ('WAITING','NEEDS_RECONCILE') 数量
    alt Turn=WAITING 且 剩余=0 且 paused_at IS NULL 且 cancel_requested_at IS NULL
        Repo->>PG: 6a. 更新 Turn -> QUEUED (scheduled_at=NOW, lease_owner=NULL)
        Repo-->>Caller: { applied: true, shouldPublishWake: true, turnStatus: 'QUEUED' }
    else Turn=CANCELLING 且 Turn 所有在途 Hands/Reconcile 已完结
        Repo->>PG: 6b. 更新 Turn -> CANCELLED (finished_at=NOW)
        Repo-->>Caller: { applied: true, shouldPublishWake: false, turnStatus: 'CANCELLED' }
    else Turn=PAUSED 或仍有其他等待项
        Repo-->>Caller: { applied: true, shouldPublishWake: false, turnStatus }
    end
    Note over Caller,Redis: 事务提交成功后，若 shouldPublishWake=true
    Caller->>Redis: publish(agentTurnWakeChannel, { tenantId, turnId })
```

##### 流 2：在途 Hands 无状态取消（`CANCELLING` 30s 核实）与降级核实流

1. `POST /turns/:turnId/cancel` 锁定 Turn 后，查询该 Turn 是否存在 `status IN ('DISPATCHED', 'WAITING') AND wait_kind = 'ASYNC_TOOL_HANDS'` 的写工具账本：
   - **无在途 Hands**：同事务将 Turn 关联 `PENDING` 的 `hitl_approvals` 置 `CANCELLED`、`connector_auth_requests` 置 `EXPIRED`，将 `WAITING` 账本置 `CANCELLED`，将 Turn 置 `CANCELLED`（并记录待释放的 `billing_hold_id` 列表，事务外幂等释放）；向 `agentTurnControlChannel(tenantId, turnId)` 发布 `CANCEL` 通知中断正在流式生成的 Worker。
   - **有在途 Hands 写工具**：同事务将 Turn 置 `CANCELLING` + `cancel_requested_at = now()`，并将所有在途 `ASYNC_TOOL_HANDS` 账本的 `deadline_at` 收紧为 `LEAST(COALESCE(deadline_at, now() + 30s), now() + 30s)`；**事务提交后**异步调用 `handsDispatchPort.cancelExecution(executionId)`（严禁在进程内 `setTimeout`）。
2. 30s 内 Hands 回报：
   - **已取消**：事务外幂等释放 `billing_hold_id` → 调 `signalTurn(targetStatus='CANCELLED')` → 若全部在途 Hands 已完结，同事务落 Turn `CANCELLED`；
   - **已不可逆完成**：事务外幂等结算 `billing_hold_id` → 调 `signalTurn(targetStatus='COMPLETED', resultJson)` 记录真实执行结果 → 同事务落 Turn `CANCELLED`。
3. 30s 失联超时：
   - `AGENT_WAIT_DEADLINE_SWEEP` 扫到该到期账本且所属 Turn 处于 `CANCELLING`：
     - 若工具 `recoveryPolicy` 为 `VERIFY_BEFORE_RETRY` 或 `MANUAL_RECONCILE`（L3/L4 写工具）→ 降级将账本置 `NEEDS_RECONCILE`、`wait_kind = 'MANUAL_RECONCILE'`、`signal_key = 'reconcile:{entryId}'`、`deadline_at = now() + 72h`（保留 Hold），写入 `manual_reconcile` A2UI 卡片事件；
     - 若工具为 L1/L2 可安全取消 → 事务外释放 Hold，账本置 `CANCELLED`，若 Turn 无其他在途条目则收敛 Turn 为 `CANCELLED`。

#### 2.1.3 接口设计

##### 1. 共享契约变更（`packages/shared`）

- **`packages/shared/src/agent-durable.ts`**：
  - `AGENT_WAIT_KINDS = ['HITL_APPROVAL', 'OAUTH_AUTH', 'ASYNC_TOOL_HANDS', 'SUBAGENT', 'MANUAL_RECONCILE', 'TIMER'] as const` 与 `WaitKind`、`WaitKindSchema`。
  - `WAIT_DEFAULT_DEADLINE_MS`：`HITL_APPROVAL: 86_400_000`（24h）、`OAUTH_AUTH: 86_400_000`（24h）、`MANUAL_RECONCILE: 259_200_000`（72h）、`ASYNC_TOOL_HANDS: 900_000`（15m）、`SUBAGENT: 900_000`（15m）、`CANCEL_VERIFY_TIMEOUT_MS: 30_000`（30s）。
  - `SignalKeys` 构造器：`hitl(id)`、`auth(id)`、`exec(entryId)`、`subagent(delegationId)`、`reconcile(entryId)`、`timer(entryId)`。
  - `PendingSteerItemSchema`：`{ steerId: z.string(), text: z.string().min(1).max(4000), actorUserId: UserIdSchema, createdAt: z.string().datetime() }`。
  - `RECONCILE_DECISIONS = ['CONFIRMED_DONE', 'RETRY', 'ABORT'] as const` 与 `ReconcileDecision`。
  - `HANDS_EXECUTION_STATUSES = ['ACCEPTED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED', 'NOT_FOUND'] as const` 与 `HandsWsMessagePayloads`（`hands.dispatch`、`hands.ack`、`hands.result`、`hands.query`、`hands.cancel`）。
- **`packages/shared/src/a2ui-actions.ts`**：
  - `A2UI_DIRECT_API_KEYS` 追加 `'turn.reconcile_decide'`。
- **`packages/shared/src/a2ui-catalog.ts`**：
  - `A2UI_BUSINESS_COMPONENTS` 追加 `'manual_reconcile'`。
  - 新增 `ManualReconcileCardPropsSchema`（`entryId: AgentLedgerEntryIdSchema`、`turnId: AgentTurnIdSchema`、`toolDisplayName: z.string()`、`summary: z.string()`、`heldCreditPoints?: z.number().int().nonnegative()`、`deadlineAt: z.string().datetime()`、`personalOnly: z.boolean()`、`resolvedState?: { decision: 'CONFIRMED_DONE' | 'RETRY' | 'ABORT' | 'EXPIRED', decidedByName?: string, decidedAt: string, note?: string }`）。
  - 移除 `HitlApprovalCardPropsSchema` / `ConnectorAuthCardPropsSchema` 中不再使用的 `resumeRunId`。
- **`packages/shared/src/agent.ts`**：
  - `AGENT_TURN_END_REASONS` 新增 `'TURN_PAUSED'`、`'ASYNC_DISPATCHED'`、`'TIMER_SCHEDULED'`，供 `engine.ts` 与 `turn-poller.ts#mapRunEndToTurnStatus` 精确映射 `TURN_PAUSED → PAUSED`、`ASYNC_DISPATCHED | TIMER_SCHEDULED → WAITING`。
- **`packages/shared/src/tenant.ts`**：
  - `RedisKeys.agentTurnControlChannel(tenantId, turnId)` → `ls:${tenantId}:agent:turn:${turnId}:ctrl`；删除旧 `agentRunCancelKey` / `agentRunCancelChannel`。

##### 2. 新增/升级 HTTP API（`apps/api`，严格遵守 `/api/v1/merchant/*` 三域前缀）

| 方法与路径 | 输入（Zod 校验） | 成功响应（200） | 状态与权限约束 |
|---|---|---|---|
| `POST /api/v1/merchant/agent/turns/:turnId/steer` | `{ steerId: string(1..64), text: string(1..4000) }` | `{ turnId, turnStatus, steerId, accepted: true, idempotentReplay: boolean }` | 权限：发起人+老板/店长（同门店），私密会话仅本人（`403`）；`RUNNING/WAITING/PAUSED` 允许，`CANCELLING`/终态返 `409` |
| `POST /api/v1/merchant/agent/turns/:turnId/pause` | 无必填体 | `{ turnId, turnStatus, pausedAt }` | 同上权限；`QUEUED/RUNNING/WAITING` 允许；已 `PAUSED` 幂等返回；`CANCELLING`/终态返 `409` |
| `POST /api/v1/merchant/agent/turns/:turnId/resume` | 无必填体 | `{ turnId, turnStatus, resumed: boolean }` | 同上权限；`PAUSED` 允许（无未决等待置 `QUEUED` 唤醒，否则转 `WAITING`）；非 `PAUSED` 且活跃幂等或终态返 `409` |
| `POST /api/v1/merchant/agent/turns/:turnId/cancel` | `{ reason?: string(max 200) }` | `{ turnId, turnStatus: 'CANCELLED' \| 'CANCELLING', cancelledApprovals: number, expiredAuthRequests: number }` | 同上权限；`QUEUED` 直落 `CANCELLED`；有在途 Hands 写工具进 `CANCELLING`；已 `CANCELLING/CANCELLED` 幂等；`COMPLETED/FAILED` 返 `409` |
| `PATCH /api/v1/merchant/agent/turns/:turnId` | `{ text: string(1..8000), fileIds?: FileId[] }` | `{ turnId, turnStatus: 'QUEUED', updatedAt }` | 同上权限；仅 `SEPARATE_QUEUE` 且 `status='QUEUED' AND leaseOwner IS NULL` 允许；`COALESCE_NEXT` 或已被认领返 `409` |
| `DELETE /api/v1/merchant/agent/turns/:turnId` | 无 | `{ turnId, turnStatus: 'CANCELLED' }` | 同上权限；工作台与私域未认领 `QUEUED` 均允许（置 `CANCELLED` 且 `coalesce_sealed = true`）；已被认领返 `409` |
| `POST /api/v1/merchant/agent/turns/:turnId/reconcile/:entryId` | `{ idempotencyKey: string(1..64), decision: ReconcileDecision, externalRef?: string(max 120), note?: string(max 500) }` | `{ turnId, entryId, decision, turnStatus, applied: boolean, idempotentReplay: boolean }` | 权限：发起人+老板/店长（同门店），若 `personalOnly=true`（`USER_PERSONAL` 凭证）则**仅发起人本人**（`403`）；非 `NEEDS_RECONCILE` 幂等重放或返 `409` |
| `POST /api/v1/webhooks/agent-hands/:executionId` | Query `?token=...` + Body `{ idempotencyKey, status: 'COMPLETED' \| 'FAILED' \| 'CANCELLED', output?, errorCode?, errorMessage?, evidenceRefs? }` | `{ executionId, applied: boolean, idempotentReplay: boolean }` | 归属独立免登录签名校验 Webhook 路由插件（对齐既有 `/api/v1/webhooks/model-runtime/...`，不走 merchant/admin 会话鉴权）；零信任校验 `executionId` 账本中存储的 `callbackTokenHash`（SHA-256 恒时比较）与租户归属 |

- **变更/移除的既有 API**：
  - `POST /api/v1/merchant/agent/approvals/:approvalId/decide`：响应移除 `resumeRunId`，直接返回 `{ approvalId, status, turnId, turnStatus, signalApplied, preferenceCreatedId? }`；
  - `GET /api/v1/merchant/connectors/oauth/callback`、`POST /api/v1/merchant/connectors/auth-requests/:authRequestId/complete-key`、`POST /api/v1/merchant/connectors/auth-requests/:authRequestId/cancel`：移除 `resumeRunId`，返回目标态 `{ authRequestId, status, turnId, turnStatus, signalApplied }`；
  - **彻底删除** `POST /api/v1/merchant/agent/runs/:runId/cancel`。

### 2.2 配置变更

无新增外部环境变量或配置中心项。超时时长（24h / 72h / 15m / 30s）与扫描批次上限（200）统一作为类型安全常量定义在 `packages/shared/src/agent-durable.ts` 的 `WAIT_DEFAULT_DEADLINE_MS` 与 `AGENT_DURABLE_INVARIANTS` 中，工具声明可在 `ToolSpec.defaultTimeoutMs` 按需覆写。

### 2.3 分模块详细设计

#### 2.3.1 `packages/db`：信号唤醒仓储、控制面仓储与迁移

- **新增 `packages/db/src/repositories/agent-signal.repo.ts`**：
  - `signalTurn(tx: TenantTx, tenantId: TenantId, input: SignalTurnInput): Promise<SignalTurnResult>`：实现 D2 固定锁序、D1 幂等键数组校验、账本状态跃迁、同步等待齐备判定与 `WAITING→QUEUED` / `CANCELLING→CANCELLED` 自动收敛。
- **扩展 `packages/db/src/repositories/agent-ledger.repo.ts`**：
  - 新增 `listOverdueWaitEntriesPlatform(tx: PlatformTx, now: Date, limit: number)`：命中 `idx_agent_ledger_deadline`，按 `deadline_at ASC` 取最多 200 条到期记录（含 `WAITING` 与 `NEEDS_RECONCILE`）。
  - 新增 `findBySignalKey(tx: TenantTx, tenantId: TenantId, signalKey: string)` 与 `tightenHandsDeadlinesForCancel(tx: TenantTx, tenantId: TenantId, turnId: AgentTurnId, deadlineAt: Date)`。
- **扩展 `packages/db/src/repositories/agent-turn.repo.ts`**：
  - **强化 `transitionStatusFenced` 防并发覆写**：`WHERE` 条件强制增加 `eq(agentTurns.status, 'RUNNING')`，杜绝已切 `CANCELLING`/`CANCELLED`/`PAUSED` 的 Turn 被退出中的旧 Worker 覆写；
  - 新增控制面原子方法：`appendPendingSteer`（幂等去重 `steerId`）、`consumePendingSteersFenced`（原子读取并清空 `pending_steers_json`）、`markPaused`、`clearPausedAndMaybeQueue`、`markCancelling` / `markCancelled`（事务内同步递增 `leaseFencingToken = leaseFencingToken + 1` 并清空 `leaseOwner` / `leaseExpiresAt`，从源头剥夺在途旧 Worker 写权限）、`editQueuedTurn`（校验 `intakePolicy.inFlightPolicy === 'SEPARATE_QUEUE'` 且 `status='QUEUED' AND leaseOwner IS NULL`）、`withdrawQueuedTurn`（置 `CANCELLED` + `coalesceSealed = true`）。
- **扩展 `hitl-approval.repo.ts` 与 `capability-auth-request.repo.ts`**：
  - 写入时持久化 `turnId`，移除 `resumeRunId` 读写；新增 `cancelPendingByTurnId(tx, tenantId, turnId)`（`hitl_approvals` 置 `CANCELLED`）与 `expirePendingByTurnId(tx, tenantId, turnId)`（`connector_auth_requests` 置 `EXPIRED`）；新增按 ID 置 `EXPIRED` 供统一 Deadline 守护任务调用。

#### 2.3.2 `packages/agent-runtime`：原位 `toolCallId` 恢复与删除 `resume-handler.ts`

1. **彻底删除 `packages/agent-runtime/src/core/resume-handler.ts`**：
   - 移除 `ExecuteAgentRunInput.resumeContext` / `authResumeContext` 及 `engine.ts` / `engine-prepare.ts` / `index.ts` 中全部引用。
   - 保留 `temp_hire` 准入判定逻辑，内聚为 `engine-prepare.ts` 中的轻量函数 `evaluateTempHireGate`：若需临时雇佣审批，在 `stepSeq = 0` 单事务写 `hitl_approvals(turnId)` + `agent_ledger_entries(entryKind='WAIT_SIGNAL', status='WAITING', waitKind='HITL_APPROVAL', signalKey='hitl:{approvalId}', deadlineAt=now+24h, stepSeq=0, toolCallId=null)` + `temp_hire_confirm` A2UI 卡片事件，然后挂起 Turn 返回 `HITL_SUSPENDED`。
2. **挂起阶段重构（`step-loop-tools.ts` & `tool-plane.ts`）**：
   - 删除 `closeDeferredCalls` 以及挂起时写入假 `tool/result(PENDING_HITL_APPROVAL / PENDING_AUTH)` 的逻辑。
   - 显式扩展 `ToolPlane.executeTool`、`HitlGatePort`（`HitlEvaluateInput`）、`ToolAuthGatePort`、`TempHireGatePort` 透传 `turnId?: AgentTurnId`（Durable 模式下必填），保证落库 `hitl_approvals.turn_id` 与 `connector_auth_requests.turn_id`（D3）。
   - 遇到以下任意挂起时，仅对当前 `tc` 写入 `agent_ledger_entries(status='WAITING', waitKind, signalKey, deadlineAt, toolCallId=tc.toolCallId, toolName=tc.toolName, inputJson, billingHoldId, evidenceRefsJson)`（若已有 `DISPATCHED` 账本则转为 `WAITING`；若为动态连接器工具，在 `evidenceRefsJson` 持久化 `{ connectorId, rawToolName }` 供跨 Worker 恢复期预加载）与对应 A2UI/状态事件，随即返回挂起原因释放并发槽：
     - `SUSPEND_HITL` → `waitKind = 'HITL_APPROVAL'`, `signalKey = 'hitl:{approvalId}'`, `deadlineAt = now + 24h`；
     - `AUTH_SUSPENDED` → `waitKind = 'OAUTH_AUTH'`, `signalKey = 'auth:{authRequestId}'`, `deadlineAt = now + 24h`；
     - `ASYNC_DISPATCHED`（工具声明 `executionMode: 'ASYNC_HANDS'`）→ `waitKind = 'ASYNC_TOOL_HANDS'`, `signalKey = 'exec:{executionId}'`, `deadlineAt = now + (spec.defaultTimeoutMs ?? 15m)`；若由 `model_async_jobs` 自托管计费，`billingHoldId` 置 `null` 并在 `evidenceRefsJson` 记录 `modelAsyncJobId`；
     - `TIMER_SCHEDULED` → `waitKind = 'TIMER'`, `signalKey = 'timer:{entryId}'`, `deadlineAt = scheduledWakeAt`。
   - 同一步在 `tc` 之前已执行成功的并行只读工具（`l1Calls`）已经写入 `COMPLETED` 账本与 `tool/result` 事件并标记 `appliedAtEventSeq`；`tc` 之后未执行的工具留在 `LLM_STEP.resultJson.toolCalls` 中等待恢复期闭合。
3. **统一确定性恢复与信号应用（`turn-recovery.ts`）**：
   - `TurnRecoveryDeps` 新增可选 `capabilityProvider?: CapabilityProviderPort`；`TurnRecoveryOutcome` 各续跑分支新增可选 `recoveredDynamicTools?: ReadonlyMap<string, ToolSpec>`（在 `engine.ts` 合入 `pluginCtx.runToolSession`），并新增终态分支 `{ action: 'TERMINATE_TURN', targetStatus: 'COMPLETED' | 'CANCELLED' | 'FAILED', errorCode?: string }`（用于 `temp_hire` 拒绝、HITL 无原因静默拒绝等确定性收口）。
   - **动态连接器工具预加载**：在 `applySignaledLedgerEntry`、`recoverDispatchedToolCall` 执行前，以及步骤 4.5 收集 `remainingToolCalls` 时，若目标工具不在静态 `toolPlane` 中，从 `entry.evidenceRefsJson`（或同 Turn 历史 `connector_load` 结果）提取 `{ connectorId, rawToolName }` 并调用 `capabilityProvider.resolveSingleTool(ctx, connectorId, rawToolName)` 装载进 `recoveredDynamicTools`，杜绝跨 Worker 恢复时报 `TOOL_NOT_FOUND`。
   - **步骤 2 扩展（处理已收到信号但 `appliedAtEventSeq IS NULL` 的账本条目）**：
     - **`stepSeq === 0 && waitKind === 'HITL_APPROVAL'`（`agent.temp_hire`）**：
       - `APPROVED` → 仅标记 `appliedAtEventSeq = lastEventSeq`（绝不写孤立 `tool/result`），继续进入 `Step 1` 以原始 `inputSegmentsJson` 推理；
       - `REJECTED` → 写入静默拒绝系统事件，返回 `TERMINATE_TURN('COMPLETED')`。
     - **`waitKind === 'HITL_APPROVAL'`（工具级，有 `toolCallId`）**：
       - `APPROVED / APPROVED_WITH_EDITS` → 预加载动态工具（如需）→ 从 `entry.resultJson` 提取 `{ decidedBy, decidedByRole, effectiveArgs, approvalId }`，构造签注上下文调用 `toolPlane.executeTool({ ..., turnId, dynamicTools: recoveredDynamicTools, skipHitlApprovalId: approvalId, rawArgs: effectiveArgs, executionId: entry.id, existingBillingHoldId: entry.billingHoldId })`；若二次触发 `AUTH_SUSPENDED` / `SUSPEND_HITL` / `ASYNC_DISPATCHED`，直接落新 `WAITING` 账本并返回 `SUSPEND_TURN('WAITING')`；成功/失败则原位写 `tool/result(toolCallId)` 并标记 `appliedAtEventSeq`；
       - `REJECTED` → 若 `decisionReason` 非空，写 `tool/result(ok=false, code='HITL_REJECTED', reason)` 交 LLM 调整；若为空，按 971 静默收口返回 `TERMINATE_TURN('COMPLETED')`。
     - **`waitKind === 'OAUTH_AUTH'`**：
       - `AUTHORIZED` → 预加载动态工具（如需）→ 重新走完整 `toolPlane.executeTool`（含 `turnId` / HITL / 计费 / 执行），原位回填 `tool/result`（或触发二次挂起）；
       - `DENIED` → 回填 `tool/result(ok=false, code='AUTH_DENIED')` 并标记 `appliedAtEventSeq`。
     - **`waitKind === 'MANUAL_RECONCILE'`**：
       - `CONFIRMED_DONE` / `ABORT` → 按原 `toolCallId` 原位回填成功/放弃 `tool/result` 并标记 `appliedAtEventSeq`（若 Turn 处于 `CANCELLING` 则返回 `TERMINATE_TURN('CANCELLED')`）；
       - `RETRY` → 状态已在裁决时切回 `DISPATCHED`（沿用原 `executionId` 与 `billingHoldId`，并在 `resultJson` 写入单次放行标记 `reconcileRetryApproved: true`），由步骤 3 消费该单次放行标记后重新执行。
     - **`waitKind === 'ASYNC_TOOL_HANDS' | 'SUBAGENT' | 'TIMER'`**：
       - 有 `toolCallId` 直接原位回填 `tool/result`；无 `toolCallId` 的 `TIMER` 写入 `system/timer_fired` 事件并标记 `appliedAtEventSeq`。
   - **步骤 3 扩展（`recoverDispatchedToolCall` 单次重放放行 + `markNeedsReconcile` 推核实卡）**：
     - 检测到 `entry.resultJson?.reconcileRetryApproved === true` 时，**先在调用工具前将 `reconcileRetryApproved` 清除写回账本（单次消费，防重放中途再次崩溃引发无限重放）**，随后跳过 `MANUAL_RECONCILE` 与 `VERIFY_BEFORE_RETRY` 拦截，预加载动态工具（如需）并透传原 `executionId` 与 `existingBillingHoldId` 调用 `toolPlane.executeTool`（绝不二次预冻结）。
     - 账本置 `NEEDS_RECONCILE` 时，同步写入 `waitKind = 'MANUAL_RECONCILE'`、`signalKey = 'reconcile:{entryId}'`、`deadlineAt = now + 72h`，并同事务写入 `a2ui/surface` 事件（`manual_reconcile` 卡片，含 COPY-01~03 中文可读工具名、暂扣积分、`personalOnly` 标记）。
   - **步骤 4.5 剩余工具闭合**：
     - 收集当前最新 `LLM_STEP.resultJson.toolCalls` 中尚未有 `appliedAtEventSeq !== null` 的全部 `toolCallId`，补齐其可能依赖的动态连接器工具，若非空则返回 `RESUME_PENDING_TOOLS(stepSeq, remainingToolCalls, recoveredDynamicTools)` 交 `step-loop.ts` 补齐，确保所有 `toolCallId` 100% 闭合后再进入下一步 LLM 推理。
4. **Step 边界控制面消费（`step-loop.ts` & `pg-durable-store.adapter.ts`）**：
   - `DurableCommitPort` 新增 `checkTurnControlAndConsumeSteers(ctx, turnId, fencingToken)`：在每个 Step 开始前与 `executeToolCallsBatch` 结束后执行；
   - 优先级顺序：`cancelRequestedAt`（中止并收敛） > `pausedAt`（安全落 `PAUSED` 释放槽位） > `pendingSteersJson`（原子消费写入 `user/steer` 事件并作为一条新指令追加到 `loopMessages`，即时纠偏下一步推理）。

#### 2.3.3 `apps/job-worker`：统一 Wait Deadline 守护任务

- 新增 `apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts`，注册为 `MAINTENANCE_JOB_DEFINITIONS` 中的 `AGENT_WAIT_DEADLINE_SWEEP`（Cron `* * * * *`，每 1 分钟；分布式非阻塞锁 `ls:sys:lock:agent_wait_deadline_sweep`，TTL 55s）。
- 彻底删除 `hitl-approval-expiry.handler.ts` 与 `capability-auth-expire.handler.ts` 及其注册项（CHG-02）。
- 单批最多扫描 200 条到期账本，逐条按以下 4 类分支独立处理（单条异常记录结构化错误日志，不阻断批次）：
  1. **等人工类（`HITL_APPROVAL` / `OAUTH_AUTH` / `MANUAL_RECONCILE`）**：
     - **先短事务抢占终态（消除 TOCTOU 误释 Hold 竞态）**：进入 `withTenantTransaction(db, tenantId)`，按 D2 固定锁序锁定 Turn 与账本 → 再次校验账本仍处于 `WAITING/NEEDS_RECONCILE` 且 `deadline_at <= now`（否则直接返回 `{ expired: false }` 跳过）→ 幂等更新业务单据 `hitl_approvals.status = 'EXPIRED'` 或 `connector_auth_requests.status = 'EXPIRED'`（单据已为 `EXPIRED` 时照常推进）→ 账本置 `FAILED(WAIT_TIMEOUT)` → 写入确定性系统收口事件（COPY-04 / COPY-05；若为 `MANUAL_RECONCILE` 同步追加卡片终态 `EXPIRED` 事件）→ Turn 直接置终态（`COMPLETED`，`finished_at = now`，**零 LLM 调用**）→ 写入 `audit_logs`，并返回 `{ expired: true, billingHoldId }`；
     - **事务提交成功后再在事务外释放 Hold**：仅当 `expired === true && billingHoldId` 非空时，在事务外幂等调用 `creditService.releaseHold(ctx, { holdId: billingHoldId, idempotencyKey: 'wait_timeout_release:' + entry.id })`；若释放失败则记结构化错误日志，由 985 既有 `CREDIT_HOLD_EXPIRY` 周期任务兜底回收。
  2. **`CANCELLING` 30s 取消核实超时**（`turn.status === 'CANCELLING'` 且 `waitKind === 'ASYNC_TOOL_HANDS'`）：
     - 若 `recoveryPolicy` 为 `VERIFY_BEFORE_RETRY` 或 `MANUAL_RECONCILE`：同事务将账本降级为 `NEEDS_RECONCILE`（`waitKind = 'MANUAL_RECONCILE'`、`signalKey = 'reconcile:{entryId}'`、`deadlineAt = now + 72h`，**保留 Hold**），写入 `manual_reconcile` A2UI 卡片事件；
     - 若为 L1/L2 可安全取消：先在短事务内调 `signalTurn(targetStatus='CANCELLED')` 原子抢占取消态（若 Turn 无其他在途条目则同步置 `CANCELLED`），提交成功且 `applied === true` 且 `entry.billingHoldId` 非空时，再在事务外幂等释放 Hold（失败由 `CREDIT_HOLD_EXPIRY` 兜底）。
  3. **等系统/异步类（`ASYNC_TOOL_HANDS` / `SUBAGENT`）**：
     - 先在短事务内调用 `signalTurn(tx, tenantId, { signalKey, idempotencyKey: 'deadline_timeout:' + entry.id, targetStatus: 'FAILED', resultJson: { ok: false, errorCode: 'WAIT_TIMEOUT', message: '异步任务执行超时' } })`；事务提交成功后，若 `applied === true` 且 `entry.billingHoldId` 非空（注：`model_async_jobs` 自托管计费工具的 `billingHoldId` 恒为 `null`，不会触发重复释放）则在事务外幂等释放 Hold，若 `shouldPublishWake` 为 true 则发布 Redis 唤醒交 LLM 处理。
  4. **`TIMER`**：
     - 调用 `signalTurn(tx, tenantId, { signalKey, idempotencyKey: 'timer_fired:' + entry.id, targetStatus: 'COMPLETED', resultJson: { firedAt: now.toISOString() } })` → 提交后发布 Redis 唤醒。

#### 2.3.4 Brain–Hands 异步协议与 `model_async_jobs` 真实闭环

- **`packages/agent-runtime/src/ports/hands-dispatch.port.ts`**：
  - 定义 `HandsDispatchPort`：`dispatchExecution(ctx, req)`、`queryExecution(ctx, executionId)`、`cancelExecution(ctx, executionId)`。
  - `ToolSpec` 扩展：`executionMode?: 'SYNC' | 'ASYNC_HANDS'`（默认 `'SYNC'`）、`defaultTimeoutMs?: number`、`displayName?: string`（中文可读名称，用于 `manual_reconcile` 卡片 COPY-02，缺省回退安全中文描述，严禁裸露英文函数名）。
- **`model_async_jobs` 真实闭环（`packages/agent-runtime` + `apps/job-worker`）**：
  - 在 `apps/agent-worker` 中提供内置异步媒体/语音工具适配（或统一 `ModelAsyncHandsAdapter`），调用 `modelRuntime.client.media / speech` 提交异步作业时透传 `bizType: 'AGENT_HANDS_EXECUTION'`、`bizRefId: executionId`、`idempotencyKey: executionId`，返回 `{ kind: 'ASYNC_DISPATCHED', jobId, billingHoldId: null }`（`model_async_jobs` 自托管计费 Hold，账本仅在 `evidenceRefsJson` 记录 `modelAsyncJobId`，`billingHoldId` 置 `null` 防重复释放）；
  - `step-loop-tools.ts` 落 `WAITING(ASYNC_TOOL_HANDS, signalKey='exec:{executionId}')` 后立即结束本次 Run 并释放 `agent-worker` 并发槽；
  - `apps/job-worker/src/worker-app.ts` 启动时向 **`modelRuntime.client.asyncOps.completionRegistry`** 注册 `AGENT_HANDS_EXECUTION` 终态处理器：作业到达 `SUCCEEDED / FAILED / TIMEOUT / CANCELLED` 时，构建 `SignalTurnInput`（`signalKey = 'exec:' + job.bizRefId`，`idempotencyKey = 'model_job:' + job.id + ':' + job.status`），在 `withTenantTransaction` 中调 `agentSignalRepository.signalTurn` 并发布 `agentTurnWakeChannel`；
  - `ModelAsyncHandsAdapter` 实现 `queryExecution(executionId)`（按 `(tenantId, bizRefId)` 查 `model_async_jobs` 映射到 `HandsExecutionStatus`）与 `cancelExecution(executionId)`（调用 `modelRuntime.client.asyncOps.cancelJob`）。
- **桌面端 WSS 协议适配与受控 Webhook Signal 底座（保持最薄协议层）**：
  - `DesktopHandsAdapter` 面向 `DesktopHandsGatewayPort` 实现 `dispatchExecution / queryExecution / cancelExecution`，遵循 `@lingshu/shared` 的 `hands.dispatch / ack / result / query / cancel` 契约；962 不改 `apps/desktop-agent`，不提前建设桌面端在线路由表或重发队列；
  - `apps/api/src/modules/agent/hands-webhook.routes.ts` 挂入 `/api/v1/webhooks/agent-hands/:executionId`（对齐既有 `/api/v1/webhooks/model-runtime/...` 独立免登录 Webhook 插件）：按 `executionId` 查账本中的 `callbackTokenHash`（SHA-256 `timingSafeEqual`）与 `tenantId`，校验通过后在租户事务内调 `signalTurn()` 并发布 Redis 唤醒。

#### 2.3.5 运行中控制面与 L4 异常核实（`apps/api` + `apps/agent-worker`）

1. **权限校验公共守卫（`assertTurnOperatorPermission`，满足 BR-08）**：
   - 直接引用 `@lingshu/shared` 的 `AgentSessionVisibility` 与 `UserRole` 枚举，加载 `agent_turns` 与所属 `agent_sessions`：
     - 若 `session.visibilityScope === 'PRIVATE'` 或（核实场景）`entry.resultJson?.personalOnly === true` → **仅允许 `turn.triggeredBy === ctx.userId`**，否则抛 `403 FORBIDDEN`；
     - 否则允许 `turn.triggeredBy === ctx.userId` 或（`ctx.role === 'tenant_owner'` 覆盖全租户门店，或 `ctx.role === 'store_manager'` 且 `session.storeId === ctx.storeId`），其余一律抛 `403 FORBIDDEN`。
2. **HITL 审批与 OAuth 回调单事务改造（CHG-01）**：
   - `apps/api/src/modules/agent/agent-hitl.service.ts#decideApproval`：完整保留 971 行内改稿 JSON Schema / Zod 校验、980 按渠道 DFA 合规复检、5 次原样批准渐进授权与改稿偏好记忆落库（`preferenceCreatedId`）；**移除旧「`REJECTED` 且无原因时跳过唤醒直接返回 `resume: { mode: 'NONE' }`」的早退分支**，所有裁决统一在**同一 `withTenantTransaction` 内调用 `agentSignalRepository.signalTurn(tx, tenantId, { signalKey: SignalKeys.hitl(approvalId), idempotencyKey: body.idempotencyKey, targetStatus: 'COMPLETED', resultJson: { decision, decidedBy, decidedByRole, effectiveArgs, decisionReason, approvalId } })`**；事务提交后若 `shouldPublishWake` 则发 Redis 唤醒（无原因拒绝由 `turn-recovery.ts` 消费后确定性静默收口 Turn）。
   - `packages/capability-hub/src/services/oauth21.service.ts` & `apps/api/src/modules/capability/capability.module.ts`：`handleOAuthCallback` / `completeApiKeyAuthRequest` / `cancelAuthRequest` 在同一租户事务内更新 `connector_auth_requests` 状态并调用 `signalTurn(SignalKeys.auth(authRequestId))`，彻底移除 `dispatchAuthResume` 新建 Turn 逻辑。
3. **L4 异常核实服务（`apps/api/src/modules/agent/agent-reconcile.service.ts`）**：
   - 校验权限（含 `personalOnly`）与账本状态（`NEEDS_RECONCILE`），校验幂等键；
   - `CONFIRMED_DONE`：事务外幂等结算 `billingHoldId`（`idempotencyKey = 'reconcile_commit:' + entryId`）→ 事务内调 `signalTurn(targetStatus='COMPLETED', resultJson={ ok: true, confirmedByReconcile: true, externalRef, note })` + 写 `manual_reconcile` 卡片终态事件 + 写 `audit_logs`；
   - `RETRY`：**不重新冻结、复用原 `billingHoldId` 与原 `executionId`** → 事务内调 `signalTurn(targetStatus='DISPATCHED', clearWaitMeta=true, resultJson={ reconcileRetryApproved: true, reconcileRetryBy: ctx.userId, note })` + 写卡片终态事件 + 写 `audit_logs`（单次放行标记 `reconcileRetryApproved` 在恢复期执行前立即清除）；
   - `ABORT`：事务外幂等释放 `billingHoldId`（`idempotencyKey = 'reconcile_release:' + entryId`）→ 事务内调 `signalTurn(targetStatus='FAILED', resultJson={ ok: false, errorCode: 'RECONCILE_ABORTED', note })` + 写卡片终态事件 + 写 `audit_logs`。
4. **运行中控制面服务（`apps/api/src/modules/agent/agent-turn-control.service.ts`）与 `apps/agent-worker`**：
   - 完整实现 `steerTurn` / `pauseTurn` / `resumeTurn` / `cancelTurn` / `editQueuedTurn` / `withdrawQueuedTurn`，全部遵循 BR-05 / BR-06 / BR-07 / BR-08 与 §2.1.3 状态矩阵；`cancelTurn` 在事务外异步调用 `handsDispatcher.cancelExecution` 时，若目标适配器同步返回 `CANCELLED` 或 `ALREADY_COMPLETED`（如 `ModelAsyncHandsAdapter`），立即就地调用 `signalTurn()` 收敛 Turn，无需等待 30s 超时扫描；
   - `apps/agent-worker/src/turn-poller.ts` & `packages/agent-runtime/src/core/engine.ts`：
     - 认领 Turn 后，只要 `isTakeover || hasLedger || turn.pausedAt || turn.cancelRequestedAt`，统一执行 `runDeterministicTurnRecovery`（传入 `capabilityProvider` 并将 `recoveredDynamicTools` 注入 `pluginCtx.runToolSession`）；
     - 更新 `engine.ts` 的 `finalStatus` 映射与 `turn-poller.ts#mapRunEndToTurnStatus`：`TURN_PAUSED → 'PAUSED'`、`HITL_SUSPENDED | AUTH_SUSPENDED | ASYNC_DISPATCHED | TIMER_SCHEDULED → 'WAITING'`；
     - 订阅 `RedisKeys.agentTurnControlChannel(tenantId, turnId)`，收到 `CANCEL` 时调用 `abortCtrl.abort('USER_ABORTED')`（与 `run-scope.ts` `USER_ABORTED` 信号对齐，加快中断在途 LLM 流；因 `markCancelling`/`markCancelled` 已递增 `leaseFencingToken` 且 `transitionStatusFenced` 强制校验 `status = 'RUNNING'`，旧 Worker 退出绝不会覆写 `CANCELLING`）；
     - 修复 `inFlight.register(taskKey, () => abortCtrl.abort('WORKER_SHUTDOWN'), p)` 使优雅停机能正确中止运行中 Turn。

### 2.4 供评审的代码设计（for review check）

因本次变更横跨 `packages/shared`、`packages/db`、`packages/agent-runtime`、`apps/api`、`apps/agent-worker`、`apps/job-worker` 6 个子系统，包含单事务防死锁 `signalTurn()`、原位 `toolCallId` 恢复引擎、统一 Deadline 守护任务、Brain–Hands 协议与运行中控制面 6 组高风险核心逻辑，完整代码骨架与审查问题单独沉淀于同目录代码附录 **[CODE_DESIGN.md](./CODE_DESIGN.md)**，评审索引如下：

| 模块 | 评审重点 | 代码附录定位 |
|---|---|---|
| **共享契约与迁移 DDL** | `0023` 迁移索引覆盖、`WaitKind` / `SignalKeys`、`manual_reconcile` A2UI 契约与 `A2UI_DIRECT_API_KEYS` | [CODE_DESIGN §1](./CODE_DESIGN.md#1-迁移-ddl-与-packagesshared-契约) |
| **统一 `signalTurn()` 引擎** | 固定锁序防死锁、JSONB 幂等键支持 `RETRY` 重入、`PAUSED` / `CANCELLING` / 多等待全齐判定 | [CODE_DESIGN §2](./CODE_DESIGN.md#2-统一-signalturn-单事务防死锁唤醒引擎) |
| **原位 `toolCallId` 恢复** | `temp_hire` 准入级零孤立 `tool/result`、工具级 HITL/OAuth/Reconcile 恢复、并行只读保留与剩余工具闭合 | [CODE_DESIGN §3](./CODE_DESIGN.md#3-原位-toolcallid-恢复与剩余工具闭合) |
| **统一 Deadline 守护任务** | 跨租户扫描 `PlatformTx` + 单条切 `TenantTx`、事务外释放 Hold、4 类超时分类收口（含 30s 取消降级） | [CODE_DESIGN §4](./CODE_DESIGN.md#4-统一-wait-deadline-守护任务) |
| **Brain–Hands 与 `model_async_jobs`** | `HandsDispatchPort`、`ASYNC_HANDS` 落账释放槽位、`completionRegistry` 桥接 `signalTurn()` | [CODE_DESIGN §5](./CODE_DESIGN.md#5-brainhands-协议与-model_async_jobs-回调闭环) |
| **控制面与 L4 异常核实** | 权限边界守卫、`Steer/Pause/Resume/Cancel` 状态跃迁、Step 边界消费 `pending_steers_json` | [CODE_DESIGN §6](./CODE_DESIGN.md#6-运行中控制面与-l4-异常核实闭环) |

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **并发多信号命中同 Turn 不同账本发生 PG 死锁**（如 `exec:1` 与 `exec:2` 同时回调，或回调与 `Cancel` 并发） | 部分回调事务报错回滚，唤醒延迟 | D2 强制所有涉及 Turn + Ledger 的事务统一锁序：先 `FOR UPDATE agent_turns(turnId)`，再 `FOR UPDATE agent_ledger_entries(entryId)` | AC-02 10 并发 `Promise.all` 真机 PG 集成测试 |
| **超时扫描先释放 Hold 与并发审批批准产生 TOCTOU 误释** | 已批准执行工具的 Hold 被提前释放，资金不一致 | D6 反转顺序为「先短事务锁行抢占终态 → 提交成功后再事务外幂等释放 Hold」；事务外释放偶发失败由 985 `CREDIT_HOLD_EXPIRY` 周期兜底回收 | 单测 + 真机并发异常注入测试 |
| **同一步多工具中存在混合并行+挂起+后续工具，恢复后 `tool_call_id` 不闭合或动态工具丢失** | 模型调用 400 或动态连接器工具 `TOOL_NOT_FOUND` | D4 挂起绝不写假 `tool/result`，且动态工具持久化 `{ connectorId, rawToolName }` 至 `evidenceRefsJson`；恢复期经 `capabilityProvider.resolveSingleTool` 预加载并注入 `runToolSession`，对齐 `LLM_STEP.resultJson.toolCalls` 补齐剩余工具 | AC-01 混合 3 工具与动态连接器跨 Worker 恢复真机集成测试 |
| **`RETRY` 复用 `executionId` 后二次信号被旧幂等拦截或命中 L4 恢复死循环** | 重试永远卡死在 `NEEDS_RECONCILE` 或 `WAITING` | D1 按 `(tenantId, ledgerEntryId, idempotencyKey)` 校验；`RETRY` 写入单次放行标记 `reconcileRetryApproved: true`，`recoverDispatchedToolCall` 执行前清除标记并跳过 L3/L4 拦截直调 `toolPlane.executeTool` | AC-05 `NEEDS_RECONCILE -> RETRY -> COMPLETED` 真机集成测试 |
| **删除 `resumeRunId` / `/runs/:runId/cancel` 导致未升级前端编译报错** | 全仓 `pnpm typecheck` 失败 | D7 同步对 8 个受影响前端源码文件 + 3 个前端单测文件做最小类型编译适配，不触碰任何 UI 组件与样式 | 全仓 `pnpm typecheck` + `pnpm check:constraints` |

---

## 4. 兼容性考量

按项目首期研发「零历史兼容包袱、一步直达目标态」原则（CHG-01 ~ CHG-03 / BR-09），本次不保留旧双轨接口或兼容适配层：

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| `apps/api` ↔ `apps/agent-worker` | 需同步发版（共享 `agent_turns` 去 `resume_payload_json`、`agent_ledger_entries` 新 `signal_idem_keys_json` 与 `agentTurnControlChannel`） | 移除 `resume-handler.ts` 与 `resume_payload_json` | 先执行 `0023` DB 迁移，再同步发布 `api` / `agent-worker` / `job-worker` |
| `apps/api` ↔ `apps/job-worker` | 需同步发版 | 旧 `AGENT_HITL_APPROVAL_EXPIRY` / `CAPABILITY_AUTH_REQUEST_EXPIRY` 停用，由 `AGENT_WAIT_DEADLINE_SWEEP` 统一接管（启动时清理旧 BullMQ repeatable key） | 与 `api` 同批发布 |
| `apps/api` ↔ `apps/web-merchant` / `apps/web-admin` | 契约破坏性升级（961 紧随承接完整工作台 UI） | 移除审批/授权接口响应中的 `resumeRunId` 与旧 `POST /runs/:runId/cancel`；962 仅对 8 个前端源码文件（`web-merchant/src/api/{agent-api,capability-api}.ts`、`pages/agents/{oauth-popup.ts,ConnectorOAuthCallbackPage.tsx}`、`pages/workbench/{useWorkbenchController.ts,ApprovalInspectModal.tsx}`、`pages/approvals/ApprovalDetailDrawer.tsx`、`web-admin/src/api/capability-api.ts`）及 3 个单测文件（`oauth-popup.test.ts`、`ConnectorOAuthCallbackPage.test.tsx`、`workbench.test.tsx`）做最小 TS 编译对齐，零 UI/DOM/样式修改 | 962 合入后全仓 `typecheck` 与单测通过，961 紧随完成工作台完整交互升级 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约与 A2UI 异常核实卡定义** | `packages/shared` (UI-01, FR-01/04/05/06) | 修改：`packages/shared/src/agent.ts`、`agent-durable.ts`、`a2ui-actions.ts`、`a2ui-catalog.ts`、`jobs.ts`、`tenant.ts`、`capability.ts` | 无 | 新增 `WaitKind` / `SignalKeys` / `HandsWs` / `PendingSteerItem` / `ReconcileDecision` / `manual_reconcile` 卡片 Schema、`turn.reconcile_decide` 白名单与 `AGENT_TURN_END_REASONS`（`TURN_PAUSED`/`ASYNC_DISPATCHED`/`TIMER_SCHEDULED`）；`pnpm check:constraints` 通过 |
| **T2：DB 迁移与信号/控制面仓储** | `packages/db` (D1, D2, D3, BR-01/04) | 新增：`packages/db/migrations/0023_durable_wait_signal_and_control.sql`、`packages/db/src/repositories/agent-signal.repo.ts`<br>修改：`schema/{agent-durable,agent,capability}.ts`、`repositories/{agent-ledger,agent-turn,hitl-approval,capability-auth-request}.repo.ts`、`repositories/index.ts` | T1 | 迁移真机执行通过；`signalTurn()` 固定锁序防死锁；`transitionStatusFenced` 校验 `RUNNING` 且 `markCancelling`/`markCancelled` 递增 `leaseFencingToken`；`idx_agent_ledger_deadline` 覆盖 `NEEDS_RECONCILE`；T1/T2 静态门禁全绿 |
| **T3：原位 `toolCallId` 恢复与删除 `resume-handler.ts`** | `packages/agent-runtime` (D4, FR-02, CHG-01) | 删除：`packages/agent-runtime/src/core/resume-handler.ts`<br>新增：`packages/agent-runtime/src/ports/hands-dispatch.port.ts`、`adapters/desktop-hands.adapter.ts`（最薄协议层）<br>修改：`ports/extension-ports.ts`、`core/{types,durable-types,engine,engine-prepare,step-loop,step-loop-tools,turn-recovery,tool-plane}.ts`、`adapters/{pg-durable-store.adapter,session-replay}.ts`、`index.ts` | T1, T2 | `resume-handler.ts` 彻底删除；`turnId` 透传至 `HitlGatePort`/`ToolAuthGatePort`/`TempHireGatePort`；挂起零假 `tool/result`；动态工具恢复期预加载；`RETRY` 单次放行标记防死循环；保留并行只读工具并闭合剩余工具；Step 边界消费 `Steer/Pause/Cancel` |
| **T4：Brain–Hands 异步 `model_async_jobs` 闭环与统一 Deadline 守护** | `apps/job-worker` + `apps/agent-worker` (D5, D6, FR-03/04, CHG-02) | 新增：`apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts`、`apps/agent-worker/src/adapters/model-async-hands.adapter.ts`<br>删除：`apps/job-worker/src/handlers/{hitl-approval-expiry,capability-auth-expire}.handler.ts`<br>修改：`apps/job-worker/src/worker-app.ts`、`apps/agent-worker/src/{turn-poller,worker-app}.ts` | T2, T3 | `AGENT_WAIT_DEADLINE_SWEEP` 先短事务抢占终态再事务外释放 Hold、支持幂等单据过期与 30s 取消降级；`modelRuntime.client.asyncOps.completionRegistry` 桥接 `signalTurn()`（自托管 Hold 账本 `billingHoldId=null`）；`turn-poller` 支持 `TURN_PAUSED`/`ASYNC_DISPATCHED`/`TIMER_SCHEDULED` 映射（AC-03, AC-04） |
| **T5：API 控制面、L4 异常核实、Webhook 与 HITL/OAuth 单事务改造** | `apps/api` + `packages/capability-hub` (FR-05/06, CHG-01/03) | 新增：`apps/api/src/modules/agent/{merchant-agent-turn.routes,agent-turn-control.service,agent-reconcile.service,hands-webhook.routes}.ts`<br>修改：`apps/api/src/modules/agent/{agent-hitl.service,agent.service,merchant-agent.routes,merchant-agent-governance.routes,agent.module}.ts`、`apps/api/src/modules/capability/{capability.module,merchant-capability.routes}.ts`、`packages/capability-hub/src/services/oauth21.service.ts` | T2, T3, T4 | 新增 7 个 Turn 控制面/核实/Webhook 端点；删除 `/runs/:runId/cancel`；权限守卫对齐 `tenant_owner`/`store_manager`/`PRIVATE`；HITL 移除无原因拒绝早退分支并与 `signalTurn()` 单事务提交；`cancelExecution` 同步终态就地收敛；越权 403 与状态冲突 409 全覆盖 |
| **T6：前端最小编译适配与全链路真机集成验收** | `apps/web-merchant` / `apps/web-admin` + 真机集成测试 (D7, AC-01~AC-08, BR-10) | 修改：8 个前端源码文件 + 3 个前端单测文件（最小 TS 编译适配，零 UI 变更）<br>新增：覆盖 AC-01 ~ AC-08 及 4 项回归用例（L4 `RETRY` 不死循环、动态连接器工具跨 Worker 恢复、`CANCELLING` 旧 Worker 退出不覆写、控制面权限矩阵）的真实 PG 16 + Redis 7 集成测试 | T1 ~ T5 | AC-01 ~ AC-08 与 4 项关键回归用例全部在本地真机 PG 16 + Redis 7 跑通且零残留脏数据；全仓 `pnpm typecheck` 与 `pnpm check:constraints` 全部通过 |
