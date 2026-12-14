# 960: Multi-Agent 异步委派、事件 Handoff 与 TaskGraph/OTel 观测飞轮（L5）技术方案

> Feature：960-multi-agent-delegation-and-observability | 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-13 修订版）与 [BRIEF.md](../BRIEF.md) | Profile：`standard` | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@2fdef7b` | 状态：复评通过（2026-12-14）

[返回需求简报](../BRIEF.md) | [查看产品规格 PRD](../spec/PRD.md) | [查看代码设计附录](./CODE_DESIGN.md)

## 需求依据与验收

本技术方案严格以 [PRD.md](../spec/PRD.md) 为唯一需求与验收维护源，完整覆盖：
- **功能需求**：`FR-01` ~ `FR-12`（含变更需求 `FR-11` 管理端既有观测与回放接口升级）；
- **视觉与交互**：`UI-01` ~ `UI-03`，强制对齐 Feature 957 冻结设计系统（[PAGE_PATTERNS.md](../../957-cross-portal-ui-refinement/spec/PAGE_PATTERNS.md)、[WORKBENCH_UI.md](../../957-cross-portal-ui-refinement/spec/WORKBENCH_UI.md)）、[lingshu-ui-ux/SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md) 及 [a2ui-patterns.md](../../../.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md)；
- **业务规则与非功能**：`BR-01` ~ `BR-12`、`NFR-01` ~ `NFR-04`；
- **验收标准**：`AC-01` ~ `AC-10`（含 4 项暂缓演进底座预留 `DEF-01` ~ `DEF-04`）。

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **MVP 最小增量，最大化复用 L1~L4 既有底座**：
   - 全案仅新增 **1 张 PG 表**（`agent_handoffs`）和 **1 个增量 JSONB 列**（`model_invocation_logs.agent_trace_json`）；
   - 委派账本直接复用 `agent_ledger_entries(entry_kind='DELEGATION', wait_kind='SUBAGENT')` 与 `agent_threads(parent_thread_id, delegation_id, depth)`；
   - 异步待汇总收件箱与跨会话交接背景直接复用 `agent_thread_states`（`namespace = 'async_inbox' | 'handoff_context'`，CAS `revision` 乐观锁）；
   - Turn 级 `TaskGraph` 由 PG 热表实时批量投影（零图数据库、零额外冗余表）；
   - 管理端观测、熔断、强杀与沙箱复现直接复用并升级已有 `admin-agent.routes.ts`、`agent-ops.service.ts`、`session-replay.ts`、`fork-sandbox.ts`。
2. **硬约束零妥协**：
   - **多租户四重隔离**：新增 `agent_handoffs` 强制 `tenant_id`、`FORCE RLS`、零物理外键、全表全字段中文 `COMMENT`；租户侧仓储强制 `TenantTx` + 显式必填 `tenantId` + `createTenantScope`；管理端跨租户方法统一 `*Platform` + `PlatformTx`；
   - **逾额预检最前置 & 并行预算防穿仓**：`delegate_to_agent` 与 `handoff_to_agent` 在派生任何子 Thread / 新会话前先执行积分余额与套餐并发权益只读预检，并为每个子 Thread 切分不突破父 Turn 剩余预算的 `maxRunCredits`；
   - **UI 零漂移与 957 风格对齐**：严格遵守 `tokens.css` 语义原语（U1~U4）、工作台五类动作契约与零抽屉（U7）、A2UI 业务卡禁直调网络（U8）、画廊登记（U5）、全端可读名称优先（禁裸 ID 替代业务名），并在任务分解中纳入 `web-design-guidelines` 离线逐行审计。
3. **不在本期范围**：商家端独立交接列表页（DEF-01）、管理端独立 Eval/样本集后台（DEF-02）、独立全局 OTel 火焰图大盘（DEF-03）、商家端手动转后台异步切换按钮（DEF-04）。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Merchant["商家端 apps/web-merchant + packages/ui"]
        WB["工作台画布<br/>协同任务卡 · 交接回执卡 · 异步收件箱胶囊"]
        MOD["居中 Modal<br/>subagent_result · handoff_detail · async_inbox_preview"]
    end

    subgraph Admin["管理端 apps/web-admin"]
        OBS["Agent 观测与回放<br/>Tab1 监控与熔断 · Tab2 回放与沙箱"]
    end

    subgraph API["apps/api 控制面与 BFF"]
        MR["merchant-agent-turn/delegation/handoff routes"]
        AR["admin-agent.routes 升级<br/>sessions检索 · TaskGraph · Fork · Export"]
        SSE["Session 双轨 SSE 网关<br/>PG seq 事实 + Redis Pub/Sub"]
    end

    subgraph Worker["apps/agent-worker + packages/agent-runtime"]
        ENG["Runtime Engine & StepLoop"]
        DEL["delegate_to_agent<br/>SYNC_WAIT / ASYNC_DELEGATE"]
        HND["handoff_to_agent<br/>9态防环 + JEV 边界快检"]
        EVD["Evidence Pinning<br/>查询证据快照固定"]
        FRK["Dry-Run Fork 沙箱<br/>PINNED_EVIDENCE / LIVE_REQUERY"]
        OTL["W3C traceparent + OTel GenAI 桥接"]
    end

    subgraph Infra["PG 16 + Redis + JobWorker + ModelRuntime"]
        PG["PG 热表 SSOT<br/>agent_threads/turns/events/ledger/states + agent_handoffs"]
        MRL["model-runtime<br/>JEV 快检 + model_invocation_logs.agent_trace_json"]
        JW["apps/job-worker<br/>Wait/Handoff 超时守护 + COS 冷归档"]
    end

    WB -->|"DIRECT_API / INSPECT_NAV / HITL"| MR
    WB <-->|"双轨 SSE"| SSE
    OBS --> AR
    MR --> PG
    AR --> PG
    AR -->|"Internal RPC"| FRK
    ENG --> DEL & HND & EVD & OTL
    DEL & HND & EVD --> PG
    ENG --> MRL
    OTL -.->|"traceparent + agentTrace"| MRL
    JW --> PG
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D1：异步收件箱复用 `agent_thread_states`** | 复用已有 `agent_thread_states(namespace='async_inbox')` + CAS `revision` 存待汇总子任务列表，零新增表、天然受租户隔离与冷热边界管辖。 | 备选：新建 `agent_async_inbox` 表。代价：多维护 1 张表与迁移脚本；单 Thread 收件箱上限 ≤ 20 条，JSONB + CAS 足够可靠。 | 已确认（MVP 最简） | [§2.1.1](#211-数据结构设计) / [CODE_DESIGN §2](./CODE_DESIGN.md#2-主子-thread-委派与异步收件箱) |
| **D2：Turn 级 `TaskGraph` 纯 PG 实时投影** | 直接通过 5~6 条走复合索引的并行查询聚合 `turns / threads / runs / ledger / handoffs / approvals`，内存 O(N) 组装并按 `merchant / admin` 视角裁剪。 | 备选：异步物化 `agent_task_graphs` 表。代价：引入双写一致性与回填复杂度；单 Turn ≤ 5 子 Thread、≤ 100 账本行，实时投影 P95 < 50ms 远优于 200ms 目标。 | 已确认 | [§2.3.3](#233-turn-级-taskgraph-双端实时投影) / [CODE_DESIGN §4](./CODE_DESIGN.md#4-turn-级-taskgraph-双端投影) |
| **D3：子员工审批 24h 超时顺延联动** | 子 Thread 落 `WAITING(HITL_APPROVAL / OAUTH_AUTH)` 时，同事务同步顺延父 Thread 对应 `DELEGATION` 账本 `deadlineAt = MAX(deadlineAt, expiresAt)`。 | 备选：在 `job-worker` 扫表时临时查子 Thread 状态跳过超时。代价：扫表热路径变重且易遗漏状态边界；写入时同步顺延最直观且与 `job-worker` 解耦。 | 已确认（BR-05） | [§2.3.1](#231-session-内主子-thread-委派与级联控制) / [CODE_DESIGN §2](./CODE_DESIGN.md#2-主子-thread-委派与异步收件箱) |
| **D4：轻量 W3C `traceparent` + OTel GenAI 桥接** | 在 `@lingshu/shared` 内建零重依赖 W3C `traceparent` 编解码与轻量 OTLP/HTTP 异步批量导出器（未配 `OTEL_EXPORTER_OTLP_ENDPOINT` 时降级为 Pino 日志）。 | 备选：引入全套 `@opentelemetry/sdk-node` 自动探针。代价：新增 15+ npm 依赖、启动慢且易与 Fastify/Pino/Drizzle 冲突，违背铁律 10 克制依赖。 | 已确认（NFR-02） | [§2.3.6](#236-w3c-traceparent-与-otel-genai-全链路追踪) / [CODE_DESIGN §6](./CODE_DESIGN.md#6-w3c-traceparent-与-otel-genai-桥接) |
| **D5：Dry-Run Fork 单分支有界 + 双上下文隔离** | 锁定单个目标 `threadId` + `fromStepSeq`（按账本 `appliedAtEventSeq` 精确切片），`maxSteps=6` / `60s` 超时；拆分「源租户只读上下文」与「平台计费 LLM 适配层」；`PINNED_EVIDENCE` 严禁静默穿透查库；父 Thread 遇 `delegate_to_agent` 复用原历史子任务结果。 | 备选：沙箱内递归重跑全部子 Thread 或共用 `PLATFORM_TENANT_ID` 上下文。代价：递归易超时放大，单上下文会导致 `LIVE_REQUERY` 查空或误扣商家积分。 | 已确认（BR-08/09） | [§2.3.5](#235-证据固定与-dry-run-fork-沙箱升级) / [CODE_DESIGN §5](./CODE_DESIGN.md#5-证据固定与-dry-run-fork-沙箱) |
| **D6：管理端「Agent 观测与回放」导航收口** | 在 `web-admin`「运营与风控」分组下将原未实现的 `/observability` 与 `/sessions` 收口为统一双 Tab 页 `/agent-observability`（标题「Agent 观测与回放」），同步保留 `/observability` → `/agent-observability?tab=monitoring` 与 `/sessions` → `/agent-observability?tab=replay` 兼容重定向。 | 备选：拆成两个独立页面。代价：割裂“监控发现异常 → 下钻会话回放 → 沙箱复现”闭环，且与 PRD UI-03 双 Tab 约定不符。 | 已确认（UI-03） | [§2.3.8](#238-双端-ui-与-feature-957-视觉对齐) |
| **D7：Handoff `PENDING_GATE` 统一复用 `hitl_approvals`** | 无 `lead.handoff` 权限时写入 `hitl_approvals(actionType='agent.handoff')`，复用既有 `POST /approvals/:id/decide`（`HITL_DECISION`）审批闭环，不新增独立 `handoffs/:id/approve` 接口，避免审批中心与工作台双入口状态割裂。 | 备选：新增 `POST /agent/handoffs/:id/approve` 独立接口。代价：商家从审批中心决策时无法同步推进 `agent_handoffs` 状态，增加双套权限/幂等维护成本。 | 已确认（DR-05 减法） | [§2.3.2](#232-跨会话-9-态防环业务事件-handoff) / [CODE_DESIGN §3](./CODE_DESIGN.md#3-跨会话-9-态防环-handoff-闭环) |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

本次迁移脚本编号为 **`packages/db/migrations/0024_multi_agent_handoffs_and_trace.sql`**，严禁任何物理外键 DDL，全表全字段带中文 `COMMENT` 与 `FORCE RLS`。

```mermaid
erDiagram
    agent_sessions ||--o{ agent_threads : "session_id (逻辑外键)"
    agent_threads ||--o{ agent_threads : "parent_thread_id (depth <= 2)"
    agent_threads ||--o{ agent_turns : "thread_id"
    agent_turns ||--o{ agent_ledger_entries : "turn_id (DELEGATION / TOOL_CALL)"
    agent_threads ||--o{ agent_thread_states : "thread_id (async_inbox / handoff_context)"
    agent_sessions ||--o{ agent_handoffs : "source_session_id / target_session_id / root_session_id"
    agent_runs ||--o{ model_invocation_logs : "trace_id + agent_trace_json"

    agent_handoffs {
        text id PK "交接单ID hnd_xxx"
        text tenant_id "租户ID (FORCE RLS)"
        text store_id "门店ID (可空)"
        text source_session_id "源会话ID"
        text source_thread_id "源Thread ID"
        text source_turn_id "源Turn ID"
        text target_session_id "目标会话ID (派发后写入)"
        text target_thread_id "目标首Thread ID"
        text root_session_id "根会话ID (防环血缘)"
        text parent_handoff_id "上游交接单ID"
        text root_trace_id "根链路TraceId"
        text handoff_type "DELEGATION/LEAD_TRANSFER/ESCALATION/RESULT_RETURN"
        text status "9态状态机 CREATED..CANCELLED"
        int hop_count "当前跳数 1..5"
        jsonb visited_agents_json "已访问员工编码数组"
        text from_agent_code "发起数字员工编码"
        text to_agent_code "接收数字员工编码"
        text triggered_by "发起用户ID"
        text approval_id "PENDING_GATE 关联审批单ID"
        text idempotency_key "幂等键"
        jsonb packet_json "4段式脱敏交接包"
        jsonb outcome_json "终态回执摘要"
        timestamptz expires_at "交接单过期时间"
        timestamptz accepted_at "目标受理时间"
        timestamptz completed_at "终态完成时间"
        timestamptz created_at "创建时间"
        timestamptz updated_at "更新时间"
    }
```

1. **新增表 `agent_handoffs`**（定义于 `packages/db/src/schema/agent-durable.ts`）：
   - 索引（全部显式创建）：
     - `uq_agent_handoffs_tenant_idem`：`UNIQUE (tenant_id, idempotency_key)`；
     - `idx_agent_handoffs_tenant_root`：`(tenant_id, root_session_id, created_at DESC)`（血缘链与环路/跳数查验）；
     - `idx_agent_handoffs_tenant_source`：`(tenant_id, source_session_id, created_at DESC)`（源会话卡片与 TaskGraph 投影）；
     - `idx_agent_handoffs_tenant_target`：`(tenant_id, target_session_id)`（目标会话冷启动背景查询）；
     - `idx_agent_handoffs_status_expires`：`(status, expires_at) WHERE status IN ('CREATED', 'PENDING_GATE', 'DISPATCHED', 'ACCEPTED')`（`job-worker` 超时扫表）。
   - RLS 策略：复用既有 `app.current_tenant_id` / `app.is_platform_admin` 双模隔离策略 + `FORCE ROW LEVEL SECURITY`。
2. **既有表增量列 `model_invocation_logs.agent_trace_json`**：
   - 列定义：`agent_trace_json JSONB`（中文注释：`Agent 链路对账标识（sessionId/threadId/turnId/runId/stepSeq/agentCode）`）；
   - 部分索引：`idx_minv_agent_turn ON model_invocation_logs ((agent_trace_json->>'turnId')) WHERE agent_trace_json IS NOT NULL`。
3. **复用既有多态字段结构约定（零 DDL）**：
   - `agent_ledger_entries.evidence_refs_json`：扩展结构化键 `pinnedEvidences: EvidenceRefItem[]`（保留既有 `connectorId` / `personalOnly` / `externalJobId` 键，完全向后兼容）；
   - `agent_ledger_entries.input_json`（当 `entry_kind = 'DELEGATION'`）：存 `{ delegationId, mode: 'SYNC_WAIT' | 'ASYNC_DELEGATE', toAgentCode, goal, contextSummary, childThreadId, childTurnId, maxRunCredits, retryOfDelegationId? }`；
   - `agent_thread_states(namespace = 'async_inbox')`：`stateJson = { items: AsyncInboxItem[] }`（按 `delegationId` 去重，上限 20 条）；
   - `agent_thread_states(namespace = 'handoff_context')`：`stateJson = { handoffId, fromAgentCode, fromAgentName, handoffType, brief, refs, hopCount, rootSessionId }`。

#### 2.1.2 数据流设计

##### 流 1：主/子 Thread 同步与异步委派 + 子审批顺延 + 零打断收件箱

```mermaid
sequenceDiagram
    participant U as 商家工作台
    participant P as 父 Thread (总管家)
    participant DB as PG 16 (SSOT)
    participant C as 子 Thread (数字员工)
    participant SSE as Session 双轨 SSE

    U->>P: 下达复合指令
    P->>DB: 1. 积分余额 & 套餐并发预检 + depth<=2 + 并发<=5
    P->>DB: 2. 单事务落 DELEGATION 账本 + 子Thread/Turn + 协同卡事件
    DB-->>SSE: 推送 delegation_task_graph 卡片
    alt SYNC_WAIT
        P->>DB: 父 Turn 置 WAITING(SUBAGENT, deadline=15m)，释放槽位
    else ASYNC_DELEGATE
        P-->>U: 先回复已安排后台协同，父 Turn 正常完结
    end
    C->>C: 权限收窄后执行子任务
    opt 子员工触发 L2/L3 HITL 审批
        C->>DB: 子 Turn 落 WAITING(HITL_APPROVAL, 24h) + 顺延父 DELEGATION deadline 至 24h
        DB-->>SSE: 原位推送子员工审批卡至主对话流
        U->>DB: 商家原位审批
        DB->>C: signalTurn 唤醒子 Thread 续跑
    end
    C->>C: 可选 JEV 轻量质量快检 (3s 超时降级)
    alt SYNC_WAIT 完工
        C->>DB: signalTurn(subagent:<delegationId>)
        Note over DB: 同批全齐 -> 父 Turn 置 QUEUED 唤醒汇总
    else ASYNC_DELEGATE 完工
        C->>DB: 固定锁序(先锁父Thread→再锁Turn)更新父DELEGATION终态
        alt 父空闲
            DB->>P: 创建轻量汇总 Turn(QUEUED) 唤醒
        else 父 RUNNING / WAITING / PAUSED
            DB->>DB: CAS 写入 async_inbox，不打断当前执行/审批
            DB-->>SSE: 推送 async_inbox 轻胶囊
            Note over DB: 父 Turn 置终态同事务内锁父Thread原子清空 async_inbox 派生汇总 Turn（防 Lost Wakeup）
        end
    end
```

##### 流 2：管理端 Dry-Run Fork 沙箱确定性复现流

```mermaid
flowchart LR
    A["运维发起 Fork<br/>threadId + fromStepSeq + evidenceMode"] --> B["PlatformTx 按目标 threadId 过滤事件<br/>按 stepSeq 对应 appliedAtEventSeq 切片"]
    B --> C{"是否已冷归档清理?<br/>(eventCount>0 && events=0 && coldArchiveFileId!=null)"}
    C -->|是| D["返回 422 AGENT_SESSION_COLD_ARCHIVED"]
    C -->|否| E["构造双上下文沙箱引擎<br/>源租户只读上下文 + 平台计费LLM包装层<br/>dryRun=true · maxSteps=6 · timeout=60s"]
    E --> F{"工具调用拦截器"}
    F -->|写工具 / 外部推送 / Handoff| G["100% 硬拦截记入 dryRunIntercepts<br/>零外部调用 · 零扣费"]
    F -->|delegate_to_agent| H["复用原历史子任务 resultJson<br/>严禁递归派发"]
    F -->|查询工具 + PINNED_EVIDENCE| I["精确/同工具回放历史 pinnedEvidences<br/>未命中显式标空，严禁穿透查库"]
    F -->|查询工具 + LIVE_REQUERY| J["源租户只读重查 + 计算 evidenceDiffs"]
    G & H & I & J --> K["脱敏汇总原结果 vs 沙箱结果<br/>写平台审计日志并返回"]
```

#### 2.1.3 接口设计

##### A. 商家端新增/变更接口（挂于 `/api/v1/merchant`，权限 `workspace.chat` + `assertTurnOperatorPermission`）

| 方法与路径 | 用途 | 核心入参 / 出参 | 错误与幂等约束 |
|---|---|---|---|
| `GET /agent/sessions/:sessionId/turns/:turnId/task-graph` | 商家端获取某 Turn 的 `TaskGraph`（用于协同卡刷新与子结果弹窗） | Query: 无；Res: `MerchantTaskGraphDto`（含 `depth=2` 压平轻附属摘要，不含 `runId`/原始堆栈） | 校验会话可见性；404 会话/Turn 不存在 |
| `POST /agent/delegations/:delegationId/retry` | `DIRECT_API: delegation.retry` 补跑单条失败/超时子任务 | Body: `{ idempotencyKey }`；Res: `{ delegationId, retryTurnId, status: 'QUEUED' }` | 仅允许 `FAILED`/`CANCELLED` 终态重试；积分预检最前置；按 `idempotencyKey` 幂等 |
| `POST /agent/delegations/:delegationId/cancel` | `DIRECT_API: delegation.cancel` 单点取消运行中子任务 | Body: `{ idempotencyKey, reason? }`；Res: `{ delegationId, turnStatus }` | 仅在途子 Turn 可取消；若为 `SYNC_WAIT` 则自动向父 Turn 投递 `CANCELLED` 信号 |
| `GET /agent/handoffs/:handoffId` | 商家端「查看交接单」居中 Modal 详情 | Res: `HandoffViewDto`（可读员工名、中文状态、4 段交接包、状态时间线、`hopCount/5`、目标会话跳转权限标记） | 校验源/目标会话可见性；敏感字段脱敏 |

> **注（DR-05 减法）**：`PENDING_GATE` 态跨员工交接不再新增独立 `/approve` 接口，统一写入 `hitl_approvals(actionType = 'agent.handoff')` 并复用既有 `POST /api/v1/merchant/approvals/:id/decide`（`HITL_DECISION`）审批闭环，保证工作台原位审批与审批中心状态单一事实源。

##### B. 管理端新增/升级接口（挂于 `/api/v1/admin`，只读 `admin.agent.read`，高敏 `admin.agent.manage`）

| 方法与路径 | 新增/变更 | 核心入参 / 出参 | 权限与审计 |
|---|---|---|---|
| `GET /agent/sessions` | **新增（FR-10）** | Query: `tenantKeyword?`, `tenantId?`, `storeId?`, `agentCode?`, `status?`, `hasDelegation?`, `hasHandoff?`, `hasError?`, `traceId?`, `sessionId?`, `from`, `to` (≤ 30d), `page`, `pageSize`；Res: `PagedResult<AdminAgentSessionListItemDto>`（批量补齐可读 `tenantName / storeName / creatorName / agentName`） | `admin.agent.read` |
| `GET /agent/sessions/:sessionId/replay` | **变更（FR-11）** | Query: `tenantId`, `turnId?`；Res: 升级返回 `SessionReplayV2Dto`（含 `coldArchived` 标记、可读名称元信息、`taskGraphsByTurn`、`handoffs` 血缘链、`evidencesByEntryId`、`traceIds`） | `admin.agent.read` + 写审计日志 |
| `POST /agent/sessions/:sessionId/fork` | **变更（FR-11）** | Body: `{ tenantId, turnId?, threadId?, fromStepSeq, evidenceMode: 'PINNED_EVIDENCE' \| 'LIVE_REQUERY', presetVersion?, thinkingMode?, overrideUserText? }`（兼容旧字段 `fromStepIndex`）；Res: `ForkSandboxRunV2Result`（含 `originalSummary`, `forkOutput`, `dryRunIntercepts`, `evidenceDiffs`, `estimatedCredits`） | `admin.agent.manage` + 写审计日志 |
| `GET /agent/sessions/:sessionId/export` | **新增（FR-12）** | Query: `tenantId`, `format=jsonl`；Res: `application/x-ndjson` 脱敏流（100% 掩码手机号/身份证/营业执照/银行卡/密钥） | `admin.agent.manage` + 写审计日志 |
| `GET /agent/observability` | **变更（FR-11）** | 保持既有 4 维指标与趋势序列，新增 `topAnomalies`（异常数字员工排行 + 异常工具排行，带可读名与下钻过滤键） | `admin.agent.read` |
| `GET /agent/circuit-breakers` | **新增（UI-03）** | 列出当前 Redis 中已激活的熔断开关列表（全局/租户/员工，补齐可读名称），配合既有 `GET/PUT /agent/circuit-breaker` | `admin.agent.read` |

##### C. SSOT 共享契约新增枚举（`packages/shared`）

- `a2ui-actions.ts`：
  - `A2UI_DIRECT_API_KEYS` 新增 `'delegation.retry'`, `'delegation.cancel'`；
  - `LIQUID_INSPECT_MODAL_KINDS` 新增 `'subagent_result'`, `'handoff_detail'`, `'async_inbox_preview'`；
- `a2ui-catalog.ts`：
  - `A2UI_BUSINESS_COMPONENTS` 新增 `'delegation_task_graph'`, `'handoff_receipt'` 及对应严格 Zod Props Schema；
- `agent-durable.ts`：
  - `CardStateEventPayload.cardKind` 新增 `'delegation_task_graph' | 'handoff_receipt'`；
  - 新增 `SessionSnapshotPayload.asyncInboxCount` 与 `asyncInboxItems` 轻量字段，保证刷新/重连后待汇总胶囊 100% 还原。

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `OTEL_EXPORTER_OTLP_ENDPOINT` | 可选 OTLP/HTTP Traces 上报端点（`apps/api`、`apps/agent-worker`、`apps/job-worker` 环境变量） | 缺失或空字符串时静默降级为 Pino 结构化日志，零报错、零网络外发 | 进程启动加载 |
| `OTEL_SERVICE_NAME` | OTel `service.name` 资源属性 | 按进程默认 `lingshu-api` / `lingshu-agent-worker` / `lingshu-job-worker` | 进程启动加载 |

### 2.3 分模块详细设计

#### 2.3.1 Session 内主/子 Thread 委派与级联控制（`packages/agent-runtime` + `apps/agent-worker` + `apps/api`）

- **工具与端口**：在 `packages/agent-runtime/src/adapters/builtin-tools.ts` 仅当 `threadDepth < 2` 时挂载 `delegate_to_agent`（从源头防止 `depth = 2` 孙员工继续委派），批次顶层统一声明 `mode: 'SYNC_WAIT' | 'ASYNC_DELEGATE'`（禁止同批混用同步与异步），实际持久化与唤醒委托给 `DelegationDispatchPort`（由 `apps/agent-worker` 注入 PG + Redis 实现）。
- **前置门禁、确定性幂等与预算切分（BR-01~03 / DR-04 / DR-05）**：
  1. **聚合积分与目标员工权益只读预检最前置**：计算 `requiredMinCredits = tasks.length * AGENT_DELEGATION_INVARIANTS.MIN_CHILD_ESTIMATE_CREDITS`（默认 10 点/子任务），调用 `creditQueryPort.checkAvailable` 并逐项校验目标 `toAgentCode` 的套餐/临时雇佣访问权限（复用 `tempHireGate` / `loadWorkerPlanAgentPolicy`）；积分不足返回 `quotaBlocked` + `credit_insufficient` 卡片，员工无权返回 `AGENT_ACCESS_DENIED`；
  2. **深度与并发上限**：校验 `parentThread.depth + 1 <= 2` 且 `activeDelegationsInTurn + tasks.length <= 5`；超限返回结构化 `DELEGATION_LIMIT_EXCEEDED`，由总管家自动降级为串行或自办；
  3. **确定性幂等键防崩溃重复派发**：`DELEGATION` 账本使用确定性坐标 `idempotencyKey = delegation:${parentTurnId}:${parentStepSeq}:${toolCallId}:${taskIndex}`；写入前/冲突时按 `idempotencyKey` 查回既有账本及已生成的 `delegationId / childThreadId / childTurnId`，保证 Worker 崩溃重放不派生重复子 Thread；
  4. **并行预算防穿仓**：读取父 Turn 剩余预算 `remaining = Math.max(0, parentMaxRunCredits - parentConsumedCredits)`，按权重或均分切分每个子 Turn 的 `maxRunCredits`（总和严格 `<= remaining`）；
  5. **权限严格收窄**：子 Turn `executionOptionsJson.narrowedAllowedTools` = `子 Preset allowedTools ∩ 租户套餐工具 ∩ 父 Thread 当前可用工具`，在 `engine-prepare.ts` 加载子 Turn 工具池时强制求交集，严禁越权。
- **子员工触发 HITL/OAuth 原位浮出与 24h 超时顺延（FR-03 / BR-05）**：
  - `step-loop-tools.ts` 在子 Thread（`durableCtx.parentThreadId != null`）落 `HITL_APPROVAL` / `OAUTH_AUTH` 时：
    1. 审批卡 `payload` 注入 `delegationId`、`subagentName`（可读员工名），事件写入共享 `sessionId` 的 `agent_events` 公共时间线，经 Session 双轨 SSE 自动原位浮出到主对话流；
    2. 同事务更新父 Thread 对应 `DELEGATION` 账本 `deadlineAt = GREATEST(deadlineAt, approvalExpiresAt)`（24h），并在 `delegation_task_graph` 卡片下发 `card/state_updated` 标橙色「待确认」与锚点。
- **子 Turn 完工回调、父账本终态闭环与防 Lost Wakeup 收件箱（FR-02 / BR-04 / BR-07 / DR-02）**：
  - 抽取公共事务级协作模块 `packages/agent-runtime/src/adapters/delegation-outcome.ts`（供 `apps/agent-worker` 与 `apps/job-worker` 共同调用），**全局固定锁序**：`FOR UPDATE` 先锁 `agent_threads(parentThreadId)` → 再锁 `agent_turns` → 读写 `agent_ledger_entries` / `agent_thread_states(async_inbox)`：
    - 若子 Turn 为 `COMPLETED` 且非降级模式，先在事务外调用 JEV（`jev.score` / `jev.noul`，3s 超时降级）检查产物是否跑题/为空，结果附在 `qualityCheck` 元信息；
    - **`SYNC_WAIT`**：调用 `agentSignalRepository.signalTurn(tx, tenantId, { signalKey: SignalKeys.subagent(delegationId), idempotencyKey: 'child_done:' + childTurnId, targetStatus, resultJson })`，同批子任务全齐后父 Turn 自动置 `QUEUED` 唤醒汇总；
    - **`ASYNC_DELEGATE`**：在固定锁序事务内先按 `delegationId` 幂等将父 `DELEGATION` 账本从 `DISPATCHED` 更新为 `COMPLETED / FAILED / CANCELLED` 并落库 `resultJson`（确保并发计数、TaskGraph 状态与父 Turn `CANCELLING` 收敛一致）；再检查父 Thread 活跃 Turn：空闲则幂等创建父汇总 Turn（`QUEUED`）；处于 `RUNNING / WAITING / PAUSED` 则 CAS 写入父 Thread `agent_thread_states(namespace='async_inbox')` 并推 `async_inbox/updated` 事件；
    - **父 Turn 终态原子消费收件箱（消除 Lost Wakeup）**：任意父 Turn 在置终态（`COMPLETED / FAILED / CANCELLED`）释放 `activeTurnId` 的**同一事务**内，按固定锁序锁 `parentThread` 并原子检查 `async_inbox`；若非空则同事务 CAS 清空 `items: []` 并派生汇总 Turn（`QUEUED`），事务提交后发布 `turn_wake`；
    - **补跑重试（`retryOfDelegationId`）**：补跑子 Turn 完工后，在父 Thread 幂等创建一条轻量补充汇总 Turn（`triggeredBy = retryActorUserId`），绝不修改已完结父 Turn 状态。
- **`job-worker` 超时守护与父子联动（BR-05 / BR-12 / DR-03）**：
  - 扩展 `apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts`：
    1. **子 Thread 人工等待 24h 超期（分支 2）**：查询 `agent_threads` 判断 `thread.parentThreadId !== null`；子 Thread 超期时**不向共享 Session 主对话流写**“本次任务已自动结束”误导文本，改为将子 Turn 置 `FAILED(WAIT_TIMEOUT)` 并在**同一事务**内调用公共 `deliverChildOutcomeInTx` 通知父 Thread（`SYNC_WAIT` 走 `signalTurn`，`ASYNC_DELEGATE` 走账本终态更新 + 收件箱/空闲唤醒）；
    2. **父 `DELEGATION(SUBAGENT)` 15m 超期（分支 3）**：将父账本置 `FAILED(WAIT_TIMEOUT)` 唤醒父 Turn 的**同一事务**内，读取 `entry.inputJson.childTurnId`，对仍在途（`QUEUED / RUNNING / WAITING / PAUSED`）的子 Turn 级联置 `CANCELLING / CANCELLED`，并在事务提交后向子 Turn 发布 `CANCEL` 控制信号，杜绝孤儿子任务继续烧 Token。
- **父子级联控制（BR-12）**：
  - 扩展 `apps/api/src/modules/agent/agent-turn-control.service.ts` 的 `cancelTurn`：若父 Turn 存在在途 `DELEGATION` 账本且 `mode === 'SYNC_WAIT'`，同事务批量标记对应子 Turn 取消并下发 Hands 取消；跳过 `mode === 'ASYNC_DELEGATE'` 并在响应中返回 `skippedAsyncDelegations` 计数提示商家。
  - `Pause` 不中断已派出子任务，但 `signalTurn` 既有逻辑已保证父 Turn `pausedAt !== null` 时仅入账不唤醒，天然满足 BR-12。

#### 2.3.2 跨会话 9 态防环业务事件 Handoff（`packages/db` + `packages/agent-runtime` + `apps/api` + `apps/job-worker`）

- **内置工具与服务**：新增 `handoff_to_agent` 内置工具 + `apps/api/src/modules/agent/agent-handoff.service.ts`（同时供 `agent-worker` 通过 Port 调用）+ `packages/db/src/repositories/agent-handoff.repo.ts`。
- **防环、跳数、权限与 JEV 快检（BR-06 / BR-07）**：
  1. 可选 JEV 边界快检：`LEAD_TRANSFER` 场景调用 `modelRuntime.jev.choice`（选项 `['TRANSFER', 'STAY']`，3s 超时或未配置时降级放行），若判定 `STAY` 则返回工具结果提示留在原会话；
  2. 积分余额与目标员工权益只读预检最前置（BR-01 / DR-05）：校验最低可用积分，并复用 `tempHireGate` / `loadWorkerPlanAgentPolicy` 校验租户是否拥有 `toAgentCode` 套餐或临时雇佣权益；
  3. 沿 `rootSessionId` 查询历史 `agent_handoffs` 推导 `hopCount = prevHopCount + 1` 与 `visitedAgents`，调用 `@lingshu/shared` 既有 `validateHandoffGuard(packet)`：若成环或 `hopCount > 5`，落库 `status = 'REJECTED'` 并向源会话推送暖橙态 `handoff_receipt` 卡片（`COPY-06`），提示转为人工跟进；
  4. 权限门禁（复用 `hitl_approvals`，D7 / DR-05）：若触发人无 `lead.handoff` 权限（如 `store_operator`）且非租户预设自动线索规则，则同事务创建 `hitl_approvals(actionType = 'agent.handoff', checkpointRef = { handoffId })` 并落库 `agent_handoffs(status = 'PENDING_GATE', approvalId)`；店长/老板通过既有 `POST /approvals/:id/decide`（`HITL_DECISION`）审批时，在 `agent-hitl.service.ts` 强校验 `lead.handoff` 权限（禁 `APPROVED_WITH_EDITS`），批准后同事务推进 `PENDING_GATE -> DISPATCHED` 并派发目标新会话，拒绝后推进 `PENDING_GATE -> REJECTED`；
  5. 原子派发：单事务插入/更新 `agent_handoffs(status='DISPATCHED')` → 创建目标新 `agent_sessions`（`spawnSource='HANDOFF'`, `parentSessionId`, `rootSessionId`, `handoffId`, `agentCode=toAgentCode`）→ 创建目标首 `agent_threads` → 写入 `agent_thread_states(namespace='handoff_context')` → 创建目标首轮 `agent_turns(QUEUED)` → 在源会话写入 `handoff_receipt` 卡片事件；事务外发布 Redis `turn_wake`。
- **状态推进与超时**：目标首轮 Turn 被 Worker 认领时推进 `DISPATCHED -> ACCEPTED`，首轮 Turn 终态推进 `ACCEPTED -> COMPLETED / FAILED`；`apps/job-worker` 在既有 `agent-wait-deadline-sweep.handler.ts` 中新增 `sweepExpiredHandoffs` 周期扫描到期交接单置 `EXPIRED`。

#### 2.3.3 Turn 级 TaskGraph 双端实时投影（`packages/db` + `apps/api`）

- 新增 `packages/db/src/repositories/agent-task-graph.repo.ts`：
  - 提供租户侧 `queryTurnTaskGraph(tx: TenantTx, tenantId, sessionId, turnId)` 与管理端 `querySessionTaskGraphsPlatform(tx: PlatformTx, tenantId, sessionId, turnId?)`；
  - **批量零 N+1**：按 `(tenantId, sessionId)` 一次性批量查出 `threads`、`turns`、`runs`、`ledgerEntries`、`handoffs`、`approvals`（全走现有 `(tenant_id, session_id)` 复合索引），内存按 `parentThreadId / delegationId` 构树，单 Turn 查询 ≤ 6 条 SQL，满足 `NFR-01`（P95 ≤ 200ms）；
  - **双视角裁剪函数**（纯函数，位于 `packages/agent-runtime/src/core/task-graph-projector.ts`）：
    - `projectMerchantTaskGraph`：隐藏 `runId` / `threadId` / 原始堆栈，将 `depth=2` 孙任务压平为所属子员工步骤的 `nestedSummary` 单行文本（如 `↳ 已协同 内容合规官 复核通过`），统一注入可读员工名称；
    - `projectAdminTaskGraph`：保留完整技术观测字段（`runId`、`stepSeq`、`entryKind`、`errorCode`、`evidenceCount`、`traceId`、`handoffLineage`）并对内容执行 `redactSensitiveData`；
  - **冷归档精确判定与 Spill 有界并发（DR-07）**：
    - `session-replay.ts` 精确判定“冷归档已清理”：`coldArchivedPurged = session.eventCount > 0 && eventRows.length === 0 && Boolean(session.coldArchiveFileId)`（热期内已备份 COS 但 PG 事件尚在时不误报 `422 AGENT_SESSION_COLD_ARCHIVED`）；
    - 回读 COS Spill 载荷改为有界并发（并发度 `SPILL_FETCH_CONCURRENCY = 5`）并设单次上限（`MAX_SPILL_FETCH_PER_REPLAY = 50`，超出返回脱敏摘要占位），严守铁律 11 避免长会话串行慢读。

#### 2.3.4 证据固定（Evidence Pinning）（`packages/agent-runtime`）

- 在 `packages/agent-runtime/src/core/evidence-pinning.ts` 定义纯函数 `extractPinnedEvidences(toolName, rawOutput, capturedAt)`：
  - 针对 `kb_search`（提取 `documentId`、`documentTitle`、`chunkId` + 内容 SHA-256 前 16 位作 `versionOrHash`、前 240 字作 `snippetDigest`）、画像/单据只读查询及外部只读连接器（按结果列表/对象摘要哈希固定）；
  - 在 `step-loop-tools.ts` 提交工具 `COMPLETED` 账本时，将 `pinnedEvidences` 合并写入 `agent_ledger_entries.evidence_refs_json`；超 64KB 自动复用 `pg-durable-store.adapter.ts` 的 COS Spill 机制。

#### 2.3.5 Dry-Run Fork 沙箱升级（`packages/agent-runtime` + `apps/agent-worker` + `apps/api`）

- 升级 `packages/agent-runtime/src/adapters/fork-sandbox.ts`：
  - **多 Thread 精确过滤与切片锚点（DR-01）**：
    - 按目标 `threadId`（缺省为会话主 Thread）过滤 `agent_events`（历史无 `threadId` 事件归属主 Thread）；
    - 以目标 Thread 账本中 `stepSeq < fromStepSeq` 的最大 `appliedAtEventSeq` 作为事件切片锚点（向后兼容旧字段 `fromStepIndex`）；若命中 `coldArchivedPurged` 直接返回 `422 AGENT_SESSION_COLD_ARCHIVED`。
  - **沙箱双上下文隔离（DR-01 / BR-09）**：
    - `llmPort` 外包 `createPlatformBillingLlmAdapter(deps.llmPort, platformCtx)`：固定使用 `PLATFORM_TENANT_ID` 上下文发起模型推理，100% 跳过商家真实计费与配额扣减；
    - 引擎 `executeRun` 上下文 `readCtx` 保持 `tenantId = input.sourceTenantId`（只读工具、`kb_search`、Preset/Skill/Memory/TenantProfile 读取均命中真实源租户数据），配合只读 `ArchiveStore`、`NoopMetricsRecorder` 与 `dryRun = true` 保证零商家表写入、零生产 COS 改动。
  - **工具拦截与 `PINNED_EVIDENCE` 零穿透保证（DR-06 / BR-08 / BR-09）**：
    - 写工具 / 外部推送 / 桌面端 / `handoff_to_agent`：100% 硬拦截，零外部 I/O、零计费，写入 `dryRunIntercepts`；
    - `delegate_to_agent`：匹配历史同 `stepSeq` 或 `toAgentCode` 的 `DELEGATION` 账本直接返回历史子任务摘要，严禁递归派生子 Thread；
    - 查询工具：
      - `PINNED_EVIDENCE`：先按 `(toolName, normalizedArgs)` 精确匹配历史 `pinnedEvidences`；未精确命中时降级回退同 `toolName` 的历史固定证据集并记 `TOOL_LEVEL_FALLBACK`；若历史无该工具证据则显式返回空并记 `PINNED_MISS_EMPTY` 至 `pinnedEvidenceNotices`，**严禁静默穿透查库**；
      - `LIVE_REQUERY`：使用 `readCtx`（源租户）调用底层只读工具并将新命中项与历史 `pinnedEvidences` 按 `sourceId` + `versionOrHash` 对比输出 `evidenceDiffs`；
  - 强制 `policy.maxSteps = 6`、`maxRunDurationMs = 60_000`、`dryRun = true`；
  - 返回结构包含 `originalOutput`（截断脱敏的原 Turn 输出）、`forkOutput`、`evidenceDiffs`、`dryRunIntercepts`、`pinnedEvidenceNotices`、`estimatedCredits`（按模拟 Token 估算，零实扣）。

#### 2.3.6 W3C `traceparent` 与 OTel GenAI 全链路追踪（`packages/shared` + `packages/agent-runtime` + `packages/model-runtime` + `apps/*`）

- 新增 `packages/shared/src/trace-context.ts`：
  - `parseTraceparent` / `formatTraceparent` / `createChildSpanContext`（严格 W3C Trace Context Level 1：`00-<32hex>-<16hex>-01`）；
  - `createOtelGenAiTracer(opts)`：遵循 OTel GenAI Semantic Conventions（`gen_ai.system`、`gen_ai.operation.name`、`lingshu.tenant_id`、`lingshu.session_id`、`lingshu.thread_id`、`lingshu.turn_id`、`lingshu.run_id`、`lingshu.step_seq`、`lingshu.entry_kind`、`lingshu.agent_code`、`lingshu.consumed_credits`）；未配置 `OTEL_EXPORTER_OTLP_ENDPOINT` 时静默降级为 Pino `debug` 日志，配置后通过原生 `fetch` 异步批量上报 OTLP/HTTP JSON（fire-and-forget + 超时 2s 丢弃，永不阻塞主链路）。
- **跨进程贯通与 `agentTrace` 对账**：
  - `apps/api` 请求插件读取/生成 `traceparent` 挂入 `req.tenantContext.traceparent`；创建 Turn 时写入 `agent_turns.executionOptionsJson.traceparent`；
  - `apps/agent-worker` 认领 Turn 时还原 `traceparent`；调用 `modelRuntime.chat.stream` / `chat.invoke` / `jev.*` 时传入 `agentTrace: { sessionId, threadId, turnId, runId, stepSeq, agentCode }`；
  - `packages/model-runtime` 的 `runtime-pipeline.ts` 与 `stream-pipeline.ts` 将 `agentTrace` 写入 `model_invocation_logs.agent_trace_json`；
  - `apps/job-worker` 异步作业载荷与桌面端 WSS `hands.dispatch` 透传 `traceparent`。

#### 2.3.7 脱敏只读 `SessionDatasetExportPort`（`packages/agent-runtime` + `apps/api`）

- 新增 `packages/agent-runtime/src/ports/dataset-export.port.ts` 与 `packages/agent-runtime/src/adapters/session-dataset-export.adapter.ts`；
- **强脱敏管线**（增强 `redactSensitiveData`，抽取至 `packages/agent-runtime/src/core/redaction.ts` 共用）：
  - 正则覆盖：中国大陆手机号、18 位身份证号、18 位统一社会信用代码/营业执照号（`[0-9A-HJ-NPQRTUWXY]{2}\d{6}[0-9A-HJ-NPQRTUWXY]{10}`）、16~19 位银行卡号、Bearer Token / `sk-` / `ls_live_` / `ls_test_` / `whsec_` / `AKID` 等密钥；
  - 敏感键名覆盖：`password` / `token` / `secret` / `authorization` / `apikey` / `accesskey` / `mobile` / `phone` / `idcard` / `licenseNo` / `bankCard` / `customerName` / `contactName` / `realName`；
- **JSONL 输出结构**：每条 Turn 1 行 JSON，包含 `{ schemaVersion: 1, exportedAt, sessionMeta, turnId, traceId, taskGraph, messages, pinnedEvidences, hitlEditDiffs, candidateLabels }`，其中 `candidateLabels` 自动推导 `FIRST_PASS` / `HUMAN_EDITED` / `TOOL_FAILED` / `HITL_REJECTED` / `HAS_DELEGATION` / `HAS_HANDOFF`。

#### 2.3.8 双端 UI 与 Feature 957 视觉对齐（`packages/ui` + `apps/web-merchant` + `apps/web-admin`）

严格遵循 `lingshu-ui-ux/SKILL.md`、`a2ui-patterns.md` 与 Feature 957 冻结设计系统（浅云冷灰底板、极细冷灰描边、深海蓝主标题、`760px` 阅读列、紧凑钮 `28px/13px`、零紫色、零 Emoji、等宽数字、零原生表单控件、U1~U8 门禁）：
- **`packages/ui/src/ai/`**：
  1. `delegation-task-graph-card.tsx`：包裹在 `LiquidSurfaceFrame`，内部复用 `StepRail`；顶部展示 `COPY-01 / COPY-02`（等宽数字）；`depth=2` 孙任务渲染为单行浅灰轻附属摘要；所有按钮走 `LiquidActionButton`（`LOCAL_UI` 折叠/锚点、`INSPECT_NAV` 居中 Modal `subagent_result`、`DIRECT_API` `delegation.retry / delegation.cancel`、`AGENT_CONTINUE` 继续优化）；
  2. `handoff-receipt-card.tsx`：包裹在 `LiquidSurfaceFrame`，顶部 `{fromAgentName} → {toAgentName}` + 状态胶囊，底部左次 `INSPECT_NAV(handoff_detail)` + 右主 `INSPECT_NAV(routePath)`；成环拦截呈暖橙态；
  3. `async-inbox-capsule.tsx`：工作台输入区上方单行轻胶囊（`COPY-03`），点击走 `INSPECT_NAV(async_inbox_preview)`；
  4. 以上新增组件全部登记到 `apps/web-admin/src/gallery/registry.ts`（U5 门禁）并补充状态矩阵与键盘可访问性测试。
- **`apps/web-merchant`**：
  - `useWorkbenchController.ts`：注册 `delegation.retry` / `delegation.cancel` 处理器；处理 `async_inbox/updated` 事件；新增 3 个居中 `Modal`（`SubagentResultModal`、`HandoffDetailModal`、`AsyncInboxPreviewModal`，严禁 Drawer，U7）；
  - `HitlApprovalCard`：支持展示发起子员工可读名称与无权只读态；
  - `WorkbenchSidebarPanel.tsx`：对 `spawnSource === 'HANDOFF'` 的会话展示轻量「交接 · {员工名}」胶囊；目标会话消息流顶部渲染可折叠交接背景条。
- **`apps/web-admin`**：
  - 新增 `apps/web-admin/src/pages/agent-observability/` 目录：
    - `AdminAgentObservabilityPage.tsx`（双 Tab：`运行监控与熔断` / `会话回放与沙箱`）；
    - `MonitoringAndBreakerTab.tsx`（4 格 KPI 胶囊，零调用显 `—` 不显 `100%`；异常员工/工具排行表点击下钻 Tab 2；熔断开关面板配 `AlertDialog` 二次确认）；
    - `SessionReplayListPanel.tsx`（租户/门店/员工可读名称为主行、`sessionId` 置次行等宽小字、操作列 `sticky: 'right'`）；
    - `SessionTaskGraphDetailView.tsx`（同屏双栏：顶栏面包屑 + `traceId` 复制 + 跳转 `/llm-gateway?tab=invocations&traceId=...` + 导出脱敏 JSONL + 运行中强杀 `AlertDialog`；左栏 Turn 级 TaskGraph 时间线 + Handoff 血缘链；右栏「步骤与证据」结构化中文表单 + 「沙箱复现」对照工作区）。
  - 路由接入 `apps/web-admin/src/router/routes.tsx` 与 `App.tsx`：在「运营与风控」分组注册 `/agent-observability`（「Agent 观测与回放」，`admin.agent.read`），并将 `/observability` 重定向至 `/agent-observability?tab=monitoring`、`/sessions` 重定向至 `/agent-observability?tab=replay`（同步更新既有路由单测）。

### 2.4 供评审的代码设计（for review check）

本次涉及跨 7 个子系统的核心契约、状态机、事务边界与防漂移护栏，完整的可评审代码骨架已拆入同目录附录 **[CODE_DESIGN.md](./CODE_DESIGN.md)**，按模块组织并标注了现存/拟新增路径、核心不变量与 Review 检查点：
1. **SSOT 契约与动作白名单**（`packages/shared`）：[CODE_DESIGN §1](./CODE_DESIGN.md#1-ssot-契约与五类动作白名单)
2. **主/子 Thread 委派、审批 24h 顺延与异步收件箱**（`packages/agent-runtime` + `apps/agent-worker`）：[CODE_DESIGN §2](./CODE_DESIGN.md#2-主子-thread-委派与异步收件箱)
3. **跨会话 9 态防环 Handoff 事务与仓储**（`packages/db` + `apps/api`）：[CODE_DESIGN §3](./CODE_DESIGN.md#3-跨会话-9-态防环-handoff-闭环)
4. **Turn 级 TaskGraph 双端投影与冷归档判定**（`packages/db` + `packages/agent-runtime`）：[CODE_DESIGN §4](./CODE_DESIGN.md#4-turn-级-taskgraph-双端投影)
5. **证据固定与 Dry-Run Fork 沙箱零副作用拦截**（`packages/agent-runtime`）：[CODE_DESIGN §5](./CODE_DESIGN.md#5-证据固定与-dry-run-fork-沙箱)
6. **W3C `traceparent` / OTel GenAI 桥接与强脱敏样本导出**（`packages/shared` + `packages/agent-runtime`）：[CODE_DESIGN §6](./CODE_DESIGN.md#6-w3c-traceparent-与-otel-genai-桥接)

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R1：子员工审批等待 > 15 分钟被误杀 / 24h 超期与 `SUBAGENT` 超期父子断链** | 24h 内审批通过时父 Turn 已超时失败；或子审批 24h 超期写错主对话流、父 15m 超期留下孤儿子任务 | 子 Thread 落 `WAITING(HITL/OAuth)` 同事务顺延父 `DELEGATION` `deadlineAt` 至 24h；`job-worker` 区分主/子 Thread，子 24h 超期置 `FAILED` 并回调 `deliverChildOutcomeInTx`，父 `SUBAGENT` 超期同事务级联取消在途子 Turn | 真机 PG 集成测试覆盖 `now + 20m` 不超时、子审批 24h 超期唤醒父汇总、父 15m 超期级联取消子 Turn |
| **R2：异步子任务并发完工丢失更新或 Lost Wakeup** | 多路子员工同时完工覆盖收件箱项，或父 Turn 完结临界窗口内收件箱永久无人消费 | 固定锁序（先锁父 `agent_threads` → 再锁 `agent_turns` → 读写账本/`async_inbox`）；CAS `revision` 重试 + 按 `delegationId` 去重；父 Turn 置终态同事务原子检查并清空 `async_inbox` 派生汇总 Turn；同步更新父 `DELEGATION` 账本终态 | 并发真机集成测试验证 5 路并行回报零丢失、父 Turn 完结临界并发回报零 Lost Wakeup |
| **R3：Dry-Run Fork 沙箱查空、穿透查库、意外写副作用或误扣商家积分** | `LIVE_REQUERY` 查不到源租户数据，`PINNED_EVIDENCE` 静默穿透，或误扣商家积分 | 五重防护：双上下文隔离（源租户只读 `readCtx` + `PLATFORM_TENANT_ID` 计费 LLM 包装层）+ `dryRun=true` + 写工具/`handoff_to_agent` 硬拦截 + `delegate_to_agent` 复用历史 + `PINNED_EVIDENCE` 未命中严禁穿透查库 | 真机 PG + Redis 集成测试断言写 Adapter 调用 0 次、商家积分零变化、`LIVE_REQUERY` 命中真实源租户知识库、`PINNED_EVIDENCE` 改参不穿透 |
| **R4：脱敏样本导出泄露手机号/证件/营业执照/密钥** | 数据合规与隐私事故 | 统一强脱敏管线 `redactSensitiveData` 覆盖正则 + 键名黑名单，并在出口层二次扫描断言 | 自动化正反例安全单测 + 含真实格式敏感数据的 PG 导出集成测试 |
| **R5：跨租户会话检索或 TaskGraph 查询退化为 N+1 / 全表扫** | 管理端列表慢或单 Turn 投影超 200ms | 会话列表强制时间窗 `<= 30 天` + 批量 `IN` 补齐租户/门店/用户/员工名称；TaskGraph 走 `(tenant_id, session_id)` 复合索引批量查 6 表 | 真实 PG 16 基准测试验证 NFR-01（P95 ≤ 200ms） |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| **PG 迁移 `0024` vs 旧版 `api / agent-worker`** | 完全向前兼容：仅新增 `agent_handoffs` 表与可空列 `model_invocation_logs.agent_trace_json` | 无破坏性变更 | 先执行 PG 迁移 `0024`，再滚动发布 `agent-worker` → `job-worker` → `api` → `web-admin` / `web-merchant` |
| **管理端 `POST /agent/sessions/:id/fork` 升级** | 向后兼容：同时接受旧字段 `fromStepIndex` 与新字段 `fromStepSeq` / `evidenceMode`（默认 `PINNED_EVIDENCE`） | 无破坏性变更 | 无严格顺序依赖 |
| **商家端历史会话（961/962/963 产生）** | 完全兼容：无子 Thread 的单线程 Turn 正常投影为单节点 TaskGraph；`async_inbox` 缺省为空 | 历史会话回放无影响 | 无需数据回填 |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：SSOT 契约、W3C Trace 与 OTel 桥接** | `packages/shared` / D4 | 修改 `ids.ts`, `agent-durable.ts`, `hitl-handoff.ts`, `a2ui-actions.ts`, `a2ui-catalog.ts`, `index.ts`；新增 `trace-context.ts`, `trace-context.test.ts` | 无 | 新增枚举/Schema/ID 工厂及 W3C `traceparent` 与 OTel 静默降级单测通过 |
| **T2：DB Schema、迁移 `0024` 与核心仓储** | `packages/db` / D1, D2 | 修改 `schema/agent-durable.ts`, `schema/model-runtime.ts`, `index.ts`；新增 `migrations/0024_multi_agent_handoffs_and_trace.sql`, `repositories/agent-handoff.repo.ts`, `repositories/agent-task-graph.repo.ts`, 扩展 `repositories/agent-observability.repo.ts` 与 `repositories/agent-session.repo.ts`（管理端分页检索） | T1 | 迁移真机可执行；`pnpm check:constraints`（T1/T2 租户隔离门禁）全绿；仓储集成测试通过 |
| **T3：Runtime 委派、证据固定、TaskGraph 投影、Fork 沙箱与导出底座** | `packages/agent-runtime`, `packages/model-runtime` / D1~D5 | 新增 `core/evidence-pinning.ts`, `core/task-graph-projector.ts`, `core/redaction.ts`, `ports/delegation-handoff.port.ts`, `ports/dataset-export.port.ts`, `adapters/delegation-outcome.ts`, `adapters/session-dataset-export.adapter.ts`；修改 `adapters/builtin-tools.ts`, `core/step-loop-tools.ts`, `core/engine-prepare.ts`, `adapters/session-replay.ts`（冷归档精确判定 + Spill 有界并发）, `adapters/fork-sandbox.ts`（双上下文 + threadId 过滤 + PINNED 零穿透）, `adapters/model-runtime.adapter.ts`；修改 `packages/model-runtime` 落库 `agent_trace_json` | T1, T2 | 证据固定、TaskGraph 双视角、Dry-Run Fork 双上下文零副作用与零穿透、Spill 有界并发、强脱敏导出及 `agentTrace` 对账单测与真机集成测试通过（AC-05/06/07/09） |
| **T4：Worker 委派/Handoff 调度、异步收件箱与 JobWorker 超时守护** | `apps/agent-worker`, `apps/job-worker` / D1, D3 | 新增 `apps/agent-worker/src/adapters/pg-delegation-handoff.adapter.ts`；修改 `apps/agent-worker/src/worker-app.ts`（含父 Turn 终态原子消费 `async_inbox` 防 Lost Wakeup）, `internal-server.ts`；修改 `apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts`（子审批 24h 超期联动 + 父 `SUBAGENT` 15m 超期级联取消子 Turn + Handoff 超时扫表） | T2, T3 | 真机 PG + Redis 集成测试覆盖同步/异步委派、确定性幂等键、套餐权益校验、审批 24h 顺延与超期联动、父 Turn 完结防 Lost Wakeup、9 态防环 Handoff（AC-01~04） |
| **T5：API 控制面（商家端委派/交接 + 管理端观测/检索/回放/Fork/导出）** | `apps/api` / D2, D5, D7 | 新增 `modules/agent/agent-handoff.service.ts`, `modules/agent/agent-delegation.service.ts`, `modules/agent/merchant-agent-collab.routes.ts`；修改 `modules/agent/agent-hitl.service.ts`（复用 `decideApproval` 处理 `actionType='agent.handoff'`）, `modules/agent/agent-turn-control.service.ts`（BR-12 级联取消）, `modules/agent/agent-ops.service.ts`, `modules/agent/admin-agent.routes.ts`, `modules/agent/agent-session-snapshot.service.ts`, 请求 `traceparent` 中间件 | T2, T3, T4 | 权限、幂等、审计日志、`hitl_approvals` 审批推进 Handoff、级联取消、管理端会话检索/回放/Fork/导出真机 PG + Redis 集成测试通过（AC-03/05/06/08/09） |
| **T6：`@lingshu/ui` 业务卡沉淀与商家端工作台接入** | `packages/ui`, `apps/web-merchant` / UI-01, UI-02 | 新增 `packages/ui/src/ai/delegation-task-graph-card.tsx`, `handoff-receipt-card.tsx`, `async-inbox-capsule.tsx` 及单测；登记 `apps/web-admin/src/gallery/registry.ts`；修改 `apps/web-merchant/src/pages/workbench/`（控制器、SSE Reducer、3 个居中 Modal、侧栏交接标识与目标会话背景条、子审批卡展示） | T1, T5 | 957 风格对齐、五类动作收口、零抽屉（U7）、禁直调网络（U8）、画廊登记（U5）及组件交互测试通过（AC-01~04/10） |
| **T7：管理端「Agent 观测与回放」双 Tab 页面与双 UI 审计收口** | `apps/web-admin` / UI-03, D6 | 新增 `apps/web-admin/src/pages/agent-observability/`（主页面、监控与熔断 Tab、会话检索列表、TaskGraph 详情与沙箱复现对照区、API 客户端与单测）；修改 `router/routes.tsx`, `App.tsx` | T5, T6 | 管理端双 Tab 全流程测试通过（AC-08）；执行 `pnpm check:constraints` 全绿 + `web-design-guidelines` 离线逐行审计 P0/P1 清零（AC-10） |

> **测试计划缺口说明**：Feature 960 尚无 `test/TEST_PLAN.md`，本次新增了多员工并行委派、子审批 24h 顺延、异步零打断收件箱、9 态防环 Handoff、Dry-Run Fork 沙箱与脱敏导出等高风险业务链路，建议设计评审通过后补充业务测试计划（可由主编排者安排 `my-create-test-plan`）。
