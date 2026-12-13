# Session 级双轨 SSE 实时流网关与商家端工作台升级（L4） 技术方案

> Feature：961 | 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-13 定稿） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main @ ff4e5a9`（含 Feature 962 L3 本地已落地工作树） | 状态：已按首轮评审修订（待复审）

[返回需求简报](../BRIEF.md) | [产品需求规格](../spec/PRD.md) | [供评审代码设计](CODE_DESIGN.md) | [首轮评审记录](../review/design_review.md)

---

## 需求依据与验收

本方案严格承接 [PRD.md](../spec/PRD.md)（唯一需求与 AC 维护源），覆盖全部新增需求（FR-01 ~ FR-07）、变更需求（CHG-01 ~ CHG-03）、业务规则（BR-01 ~ BR-08）、非功能要求（NFR-01 ~ NFR-05）及验收标准（AC-01 ~ AC-11）：

- **核心业务目标**：彻底删除短命 `runId` Redis Stream SSE 网关与 `nextRunId` / `resumeRunId` 串流路径，交付 **Session 级双轨 SSE 实时流网关**（PG `seq` 事实轨 + Redis Pub/Sub 预览轨），升级会话详情与大长会话向上分页，同步升级 `@lingshu/ui` 与商家端 `/workbench`，实现断线永不过期追平、多端 100% 画面实时一致、运行中控制面（Steer / Pause / Resume / Cancel）、排队原位编辑撤回及异常核实卡（`ManualReconcileCard`）原位闭环。
- **UI 视觉与防漂移依据**：已加载 `.agents/skills/lingshu-ui-ux/SKILL.md` 与 `references/a2ui-patterns.md`，严格对照公用真源 `docs/design/lingshu-design-v4.html`、`packages/ui/src/tokens.css` 及静态交互原型 [spec/prototype/index.html](../spec/prototype/index.html)。所有前端组件满足三层 Token 零紫色、`apps/*` 仅布局类（U4）、零原生表单控件、画廊登记（U5）、工作台零抽屉（U7）、A2UI 禁直调网络（U8）及 `web-design-guidelines` 离线逐行审计。
- **不做范围**：Multi-Agent 主/子 Thread 委派与 `TaskGraph`（归 Feature 960 L5）、`apps/desktop-agent` 本地 SQLite 账本与 WSS 客户端、私域客服端独立工作台改造、管理端观测大盘改版。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **PG 单一事实真源（零 DDL 迁移）**：复用 Feature 963 / 962 已落地的 `agent_sessions.last_event_seq`、`agent_events(tenant_id, session_id, seq)`、`agent_turns` 与 `agent_ledger_entries`，**本 Feature 无需新增数据表或数据库迁移**。
2. **双轨职责彻底解耦**：
   - **事实轨（Committed）**：用户消息、Turn 状态流转（含排队增删改、暂停/继续/取消）、工具步骤、完整回复、A2UI 卡片、审批/授权/核实终态 100% 落 PG `agent_events`，以严格单调递增 `seq` 作为标准 SSE `id:` 字段，并通过 Session 级 Redis Pub/Sub（`:committed`）低延迟唤醒网关。
   - **预览轨（Ephemeral）**：`thinking.delta`、`text.delta`、`tool.progress` 仅经 Session 级 Redis Pub/Sub（`:live`）纯内存广播，**严禁写 PG、严禁携带 SSE `id:` 字段**，断线不补，重连永远以 PG 已提交事实为准。
3. **零历史兼容包袱（BR-08）**：直接按目标态一次性清理 `/runs/:runId/stream`、前端残留 `cancelRun`、`RedisKeys.agentRunStream*`、`consumeAgentRunSse`、`nextRunId`、`resumeRunId` 与 `activeRunId`，不留双轨代码。
4. **严格多租户隔离与连接防护**：全链路 Repository 方法强制显式 `tenantId: TenantId`；Redis 频道强制 `ls:{tenantId}:agent:session:{sessionId}:*`；`AgentSseStreamHub` 全进程共享 1 条 Pub/Sub 连接，单实例 1000 连接硬上限（503 保护）。

### 1.2 整体架构

```mermaid
flowchart LR
    subgraph Client["商家端 /workbench (单端或多端)"]
        UI["WorkbenchPage + @lingshu/ui<br/>TurnControlBar / QueueStrip / ManualReconcileCard"]
        CTRL["useWorkbenchController<br/>lastCommittedSeq去重 + rAF批合并"]
        SSE_C["consumeAgentSessionSse<br/>GET /sessions/:id/stream + Last-Event-ID"]
    end

    subgraph API["apps/api (无状态网关 + 控制面)"]
        GW["Session 双轨 SSE 网关<br/>agent-sse.gateway.ts"]
        HUB["AgentSseStreamHub<br/>单 Pub/Sub 连接 + 1000 槽位"]
        SNAP["共享会话快照投影器<br/>agent-session-snapshot.service.ts"]
        CTRL_SVC["agent / turn-control / hitl / reconcile / oauth<br/>写入 agent_events + 发 :committed"]
    end

    subgraph Worker["apps/agent-worker & apps/job-worker"]
        W_ENG["AgentRuntimeEngine + TurnPoller<br/>写 PG 事实 + 推 :live 预览 + 发 :committed"]
    end

    subgraph Infra["真实中间件"]
        PG[("PostgreSQL 16<br/>agent_sessions / agent_events<br/>agent_turns / agent_ledger_entries")]
        REDIS[("Redis 7 Pub/Sub<br/>:committed & :live")]
    end

    UI <--> CTRL
    CTRL <--> SSE_C
    SSE_C <-->|"SSE (事实带 id:seq / 预览无 id)"| GW
    CTRL -->|"REST 控制面 / 分页"| CTRL_SVC
    GW --> HUB
    GW --> SNAP
    GW -->|"seq > cursor 补读"| PG
    SNAP --> PG
    CTRL_SVC -->|"单事务写事实"| PG
    CTRL_SVC -->|"publish :committed"| REDIS
    W_ENG -->|"commitMilestone / 状态流转"| PG
    W_ENG -->|"publish :committed & :live"| REDIS
    REDIS -->|"共享 Pub/Sub 派发"| HUB
```

**复用与改动盘点**：
- **直接复用**：PG 5 新表与 2 表升级（963/962）、`agentTurnRepository` 控制面与 `agentReconcileService`（962）、`LiquidSurfaceFrame` / `LiquidActionButton` / `StepRail` / `AlertDialog`（`@lingshu/ui`）。
- **重点升级**：`AgentSseStreamHub`（支持载荷回调与双频道复用）、`agent-sse.gateway.ts`（重写为 Session 双轨网关）、`agent-session.service.ts`（抽离共享 50 条窗口快照投影 + `beforeSeq` 分页 + `manual_reconcile` 回放合并）、`RedisAgentCoordinator`（切 Session 双频道、删 Redis Stream）、`useWorkbenchController` & `sse-stream.ts`。
- **新增组件**：`@lingshu/ui` 的 `ManualReconcileCard`、`WorkbenchTurnControlBar`、`WorkbenchQueueStrip` 及画廊登记。

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D1. 控制面与卡片终态统一写入 `ignorable: true` 的 `agent_events`** | 多端实时同步依赖同一条 PG `seq` 单调事实流。将 `turn/state_changed` 与 `card/state_updated` 以 `ignorable: true` 写入 `agent_events`，既对 LLM 上下文投影（`projectHistoryWithSeqs`）100% 透明，又能保证任意两端的排队条、运行条与卡片终态 100% 顺序一致、断线可补。 | 每次控制面写操作多写入 1 行轻量 `agent_events`（< 500B）；备选是仅走 Redis Pub/Sub 广播控制态，但断线窗口会丢状态导致双端分叉。 | 已确认（满足 BR-01 / AC-03） | §2.1.2, §2.3.2 |
| **D2. 网关「先订阅双频道，再追平 PG，追平完成再放行 `:live` 预览」** | 先向共享 Hub 注册 `:committed` 与 `:live` 监听再读 PG，彻底消除追平与稳态切换窗口的漏事件竞态；在追平/发送 `snapshot.reset` 完成前丢弃早到的 `:live` 帧，避免预览帧乱序插在快照前。 | 网关内多一个布尔位 `liveReady`；备选是缓存追平期间预览帧再回放，复杂度高且已提交消息本身就在快照里。 | 已确认（满足 AC-01） | §2.3.2, `CODE_DESIGN.md#2` |
| **D3. 共享 50 条窗口投影器同时服务详情接口、`snapshot.reset` 与 `beforeSeq` 上翻** | `getSessionDetail`、`snapshot.reset` 与 `GET /sessions/:id/messages` 复用同一套 PG 逆序窗口扫描 + `projectDisplayMessages` + `mergeReplayCardStates`（含 `manual_reconcile`），确保首屏与断线重置数据结构 100% 一致，零重复逻辑。 | 需在 `agent-event.repo.ts` 新增逆序分批扫描方法（利用已有 `(tenant_id, session_id, seq)` 唯一索引）；备选是一次拉全量再切片，大长会话内存开销高。 | 已确认（满足 FR-02 / AC-02） | §2.1.1, §2.3.2 |
| **D4. 预览轨 `SseEvent.formatPreview()` 严禁输出 `id:` 行** | 标准 SSE 规范下，客户端只把带 `id:` 的帧更新为 `Last-Event-ID`。预览帧不输出 `id:` 行，既确保浏览器/自定义客户端游标永远停留在 PG 已提交 `seq`，又无需额外协议头。 | 前端 `parseSseFrame` 需允许 `id === ''` 表示预览帧，不更新 `lastEventId`。 | 已确认（满足 BR-01 / BR-02） | §2.1.3, `CODE_DESIGN.md#1` |
| **D5. `ManualReconcileCard` 归属 `lingshu.business` + `DIRECT_API: turn.reconcile_decide`** | 复用 962 已在 `@lingshu/shared` 锁死的 Schema 与白名单键，基于 `LiquidSurfaceFrame` + `LiquidActionButton` 封装，仅「放弃任务」弹居中 `AlertDialog`，严禁弹 `Drawer` 或私自 `fetch`。 | 需升级 `LiquidActionHostAdapter.directApiHandlers` 透传 `{ idempotencyKey }`、卡片经 `BusinessCardRenderContext.dispatch` 走 `allowedActionKinds` 护栏，并在 `ManualReconcileCardPropsSchema` 增加单卡 `canDecide?: boolean`（由后端按 `turn.triggeredBy` 与当前用户精确计算，杜绝复用全局审批权限）。 | 已确认（满足 BR-05 / AC-07 / U7 / U8） | §2.3.4, `CODE_DESIGN.md#4` |
| **D6. 零 DDL 迁移与全仓旧 `runId` 路径一次清零** | 复用 963/962 表与索引，不发新迁移；一次性删除 `/runs/:runId/stream`、前端残留 `cancelRun`、`consumeAgentRunSse`、`nextRunId`、`resumeRunId`、`activeRunId`。 | 需同步清理前端/组件/单测中的 `resumeRunId` 与 `activeRunId` 残留及 3 个旧 PG+Redis 集成测试文件。 | 已确认（满足 BR-08 / AC-10） | §4, §5 |
| **D7. 新增独立轻量系统策略 `agent.utility`（方案 B）+ 关思考透传** | 在 `@lingshu/shared` 与 `model-runtime.seed.ts` 幂等新增第 15 条系统内置策略 `agent.utility`（`routingMode: 'fixed'`、`requiredCapabilities: ['chat']`、`thinkingPolicy: 'off'`，零 DDL），供 Compaction 摘要、首轮语义标题及后续内部轻任务统一复用；若该策略尚未绑定模型链，自动降级回退至 `chat.default` + `complexityHint: 'fast'` + `enableThinking: false`。同步修复主循环非 `DEEP` 模式显式透传 `enableThinking: false`，彻底消除静默丢弃思考 Token 却照常扣费的浪费。 | 管理端多 1 条系统策略待运营按需绑定（空链自动平滑回退 `chat.default` 快链，不阻断既有环境）；备选是全部复用 `chat.default`，但无法与主对话独立配置和观测。 | 已确认（用户选定方案 B） | §2.3.1, §2.3.3, `CODE_DESIGN.md#6` |
| **D8. 961 同步彻底修复 963/962 与 `model-runtime` 跨层全部 6 项缺陷** | 将审查发现的 963/962 底座缺陷一次性在 961 清零：① `model-async-hands.adapter.ts` 补齐 `TRANSFERRING -> RUNNING`（删不存在的 `POLLING`）、补齐 `speech` 异步与图/视频全参数透传、按模态返回 30m/15m 真实 `timeoutMs`、取消区分 404 与网络故障；② `agent-worker` 补注 `createModelRecoveryAdapter.releaseHold`；③ `agent-worker/server.ts` 装配接通 `model-runtime`（`rewritePort`/`semanticReviewPort`）的合规服务并补齐 `asyncQueuePort`/`fileResolver`/`mediaStoragePort`/`webhookBaseUrl`；④ `agent-hands-completion.handler` 与 `hands-webhook.routes` 补写 `turn/state_changed` + `:committed` 广播并回填 `doneEvent.chargedPoints` 至 `agent_runs.consumedCredits`。 | 961 后端范围小幅增加 1 个独立任务（T3b），但可彻底消除 963/962 遗留的线上 Bug、资损与能力断链，避免带债进入 956/960。 | 已确认（用户要求全量修复） | §2.1.2, §2.3.3, §5, `CODE_DESIGN.md#6` |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计（复用 PG 表，无 DDL 变更）

直接复用 `packages/db/src/schema/agent-durable.ts` 与 `agent.ts` 既有表与索引，不新增表或字段：

- **`agent_sessions`**：读取 `last_event_seq` 作为会话事实流高水位游标。
- **`agent_events`**：复用唯一索引 `(tenant_id, session_id, seq)`，支持：
  1. 正序追平：`WHERE tenant_id = ? AND session_id = ? AND seq > lastSeq ORDER BY seq ASC LIMIT 50`
  2. 逆序窗口投影（新增 Repo 方法 `listRecentWindowBySession`）：`WHERE tenant_id = ? AND session_id = ? [AND seq < beforeSeq] ORDER BY seq DESC LIMIT batchSize`，分批累积直至收集到 `messageLimit + 1` 条展示级消息事件（`user/message` / `assistant/message`），截断并反转（正序）后，**弹出头部位于第一条展示消息之前的所有附属事件**（`plugin:lingshu/compliance-annotate`、`plugin:lingshu/hitl-suspended`、`plugin:lingshu/auth-suspended`、`a2ui/surface`），使 `oldestSeq` 严格对齐到当前窗口第一条展示消息的 `seq`，确保这些附属事件随 `beforeSeq = oldestSeq` 上翻与所属消息完整加载，不切出无主孤立事件。
  - **新增两类 `ignorable: true` 事实事件 `eventType`**（不进入 LLM Prompt，仅驱动多端实时视图）：
    - `turn/state_changed`：`{ turnId, threadId, status, waitKind?, deadlineAt?, pendingSteersCount?, errorCode?, queuedItem?: QueuedTurnViewDto, removedFromQueue?: boolean }`
    - `card/state_updated`：`{ cardKind: 'hitl_approval' | 'temp_hire_confirm' | 'connector_auth' | 'manual_reconcile', refId, status, resolvedState? }`
- **`agent_turns` & `agent_ledger_entries`**：
  - 快照投影时单事务并行查询当前主 Thread 的活跃 Turn（`status IN ('RUNNING','WAITING','PAUSED','CANCELLING')`）、排队 Turn 列表（`status = 'QUEUED'`，按 `queue_order ASC`）以及当前会话未决/已结 `MANUAL_RECONCILE` 账本条目（用于 `mergeReplayCardStates` 合并终态，防止刷新后按钮复活）。
  - **零 DDL 补齐核实终态回放字段**：在 `agent-reconcile.service.ts` 与 `agent-wait-deadline-sweep.handler.ts` 写入 `agent_ledger_entries.resultJson` 时统一落盘 `reconcileDecision`（`'CONFIRMED_DONE' | 'RETRY' | 'ABORT' | 'EXPIRED'`）、`reconcileDecidedBy`（`UserId | null`）、`reconcileDecidedAt` 与 `reconcileNote`，解决 `RETRY` 后账本 `status` 复归 `DISPATCHED`/`COMPLETED` 无法还原原决定及缺少操作人姓名的问题。

#### 2.1.2 数据流设计

**1. 事实轨与预览轨端到端写入路径**：
- **预览轨（`:live`）**：`apps/agent-worker` 中 `createStreamSink` 将 `thinking.delta` / `text.delta` / `tool.progress`（原 `step.update` 映射为预览进度）经 `coordinator.publishSessionLivePreview(tenantId, sessionId, frame)` 发布至 `ls:{tenantId}:agent:session:{sessionId}:live`，不落 PG。
- **事实轨（`:committed`）**：所有写入 `agent_events` 的入口在 PG 事务提交成功后立即调用 `coordinator.publishSessionCommitted(tenantId, sessionId, lastSeq)`：
  1. `PgDurableStore.commitMilestone`（注入可选回调 `onEventsCommitted` 由 `agent-worker` 统一触发）→ 覆盖 `user/message`、`assistant/message`、`tool/result`、`a2ui/surface`、`user/steer`、`turn/error`、`plugin:lingshu/compliance-annotate`、`plugin:lingshu/hitl-suspended`、`plugin:lingshu/auth-suspended`；
  2. `apps/agent-worker/src/turn-poller.ts` →
     - 认领 Turn 切 `RUNNING`：**必须在成功获取并发槽之后**（认领事务内）写入 `turn/state_changed` 并发 `:committed`，避免槽满退回 `QUEUED` 引发状态抖动；
     - 恢复直接挂起/终结路径、正常结束流转（`COMPLETED` / `WAITING` / `PAUSED` / `CANCELLED`）、异常 `catch` 标 `FAILED` 及 `POISON_FAILED` 全部同事务写 `turn/state_changed` 并在提交后发 `:committed`；
  3. `apps/api/src/modules/agent/agent.service.ts#sendMessage` → 入队 `QUEUED` Turn 时同事务写 `turn/state_changed`（带 `queuedItem`）并发 `:committed`；
  4. `apps/api/src/modules/agent/agent-turn-control.service.ts` → `steerTurn` / `pauseTurn` / `resumeTurn` / `cancelTurn`（含异步收到 Hands `CANCELLED`/`ALREADY_COMPLETED` 回执后的状态收敛）/ `editQueuedTurn` / `withdrawQueuedTurn` 全部在各自 PG 事务内追加 `turn/state_changed` 并在提交后发 `:committed`；
  5. `apps/api/src/modules/agent/agent-hitl.service.ts#decideApproval`、`agent-reconcile.service.ts#decideReconcile`、`packages/capability-hub/src/services/oauth21.service.ts`、`apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts`（含 `CANCELLING` 30s 超时降级 `NEEDS_RECONCILE` 时将 Turn 明确置 `WAITING`、人工等待超时、异步/定时到期 3 类路径）、**`apps/job-worker/src/handlers/agent-hands-completion.handler.ts` 与 `apps/api/src/modules/agent/hands-webhook.routes.ts`（Hands 异步终态回调唤醒 Turn 时同事务补写 `turn/state_changed` 并归因 `doneEvent.chargedPoints`）**→ 在 PG 事务内追加 `card/state_updated` / `turn/state_changed` 并在事务后发 `publishSessionCommitted`。

**2. 失败与异常恢复路径**：
- **Redis Pub/Sub 瞬断**：`:committed` 唤醒丢失时，网关在 `keepaliveIntervalMs`（15s）超时发送 `: keepalive` 后顺带执行 1 次 `listBySessionAfterSeq(cursor)` 兜底补读，确保最多 15s 自动补齐；前端重连同样凭 PG `Last-Event-ID` 100% 追平。
- **短断线 vs 长断线**：客户端重连携带 `Last-Event-ID: lastSeq`；若 `lastEventSeq - lastSeq <= 200`，按 `seq > lastSeq` 逐批精确补发；若 `> 200` 或无 `lastSeq`，直接下发 1 帧 `snapshot.reset`（含最近 50 条消息 + 活跃/排队 Turn + 未决等待项），客户端整体重置本地状态并推进 `lastCommittedSeq = snapshotSeq`。
- **并发 409 冲突**：
  - 排队 `PATCH / DELETE` 遇 409（已被 Worker 认领）：前端立即收起行内编辑态，弹 Toast（COPY-11），等待/消费 SSE `turn.state` 对齐最新状态；
  - 异常核实卡 `POST /turns/:turnId/reconcile/:entryId` 遇 409（已被他人处理或过期）：前端弹 Toast（COPY-17），主动调用 `getSessionDetail` 或由 SSE `card.state` 原地收敛卡片终态，绝不报错弹窗。

#### 2.1.3 接口设计（SSOT 契约均定义在 `@lingshu/shared`）

**1. 共享常量与 Redis Keys（`packages/shared/src/tenant.ts` & `agent-durable.ts`）**：
- `AGENT_SSE_INVARIANTS`（新增于 `packages/shared/src/agent-durable.ts`）：
  - `SNAPSHOT_GAP_THRESHOLD = 200`
  - `DEFAULT_SNAPSHOT_MESSAGE_LIMIT = 50`
  - `HISTORY_PAGE_DEFAULT_LIMIT = 30`
  - `HISTORY_PAGE_MAX_LIMIT = 50`
  - `KEEPALIVE_INTERVAL_MS = 15_000`
  - `DEFAULT_MAX_CONNECTIONS = 1000`
- `RedisKeys`（`packages/shared/src/tenant.ts`）：
  - **删除**：`agentRunStream`、`agentRunStreamNotify`
  - **新增**：
    - `agentSessionCommittedChannel(tenantId, sessionId)` → `ls:{tenantId}:agent:session:{sessionId}:committed`
    - `agentSessionLiveChannel(tenantId, sessionId)` → `ls:{tenantId}:agent:session:{sessionId}:live`

**2. Session 双轨 SSE 事件契约（`packages/shared/src/realtime.ts`）**：
- **事实轨事件（带 `id: <seq>`）**：`snapshot.reset` | `message.committed` | `a2ui.surface` | `turn.state` | `card.state` | `compliance.annotate` | `error`
- **预览轨事件（无 `id:` 行）**：`thinking.delta` | `text.delta` | `tool.progress`
- **删除**：`SseDonePayload`（含 `nextRunId`）与旧 `done` / `step.update` 语义；`SseEvent.formatPreview(event, data)` 专用于输出不带 `id:` 行的预览帧。

**3. 共享 DTO（`packages/shared/src/agent.ts` & `agent-durable.ts`）**：
- `ActiveTurnViewDto`：`{ turnId, threadId, status, waitKind: WaitKind | null, deadlineAt: string | null, pendingSteersCount: number, errorCode?: string | null }`
- `QueuedTurnViewDto`：`{ turnId, threadId, queueOrder: number, text: string, fileCount: number, fileIds: readonly FileId[], editable: boolean, createdAt: string }`（`editable = intakePolicy.inFlightPolicy === 'SEPARATE_QUEUE'`）
- `SessionSnapshotPayload`：`{ sessionId, primaryThreadId, snapshotSeq, oldestSeq: number | null, hasEarlier: boolean, messages: readonly ProjectedSessionMessage[], activeTurn: ActiveTurnViewDto | null, queuedTurns: readonly QueuedTurnViewDto[], hasPendingApproval: boolean }`
- `AgentSessionDetailDto`：**移除 `activeRunId`**，新增 `primaryThreadId`、`snapshotSeq`、`oldestSeq`、`hasEarlier`、`activeTurn`、`queuedTurns`（复用 `SessionSnapshotPayload` 字段）。
- `SessionHistoryPageDto`：`{ messages: readonly ProjectedSessionMessage[], oldestSeq: number | null, hasEarlier: boolean }`。
- 中文可读标签字典（`packages/shared/src/agent-durable.ts`）：`AGENT_TURN_STATUS_LABELS`、`RECONCILE_DECISION_LABELS`，确保前端严禁展示英文枚举（BR-06）。
- `ManualReconcileCardPropsSchema`（`packages/shared/src/a2ui-catalog.ts`）：新增可选字段 `canDecide?: boolean`，由后端在快照回放（`mergeReplayCardStates`）与实时 SSE `a2ui.surface` 投影出口按当前请求用户 `ctx` 与 `turn.triggeredBy` 精确计算（`personalOnly === true` 时仅 `ctx.userId === turn.triggeredBy` 为 `true`），严禁前端以全局审批 `canDecide` 替代单卡核实权限。

**4. HTTP / SSE 路由变更（`apps/api/src/modules/agent/merchant-agent.routes.ts`）**：

| 方法与路径 | 变更 | 权限与校验 | 响应/错误 |
|---|---|---|---|
| `GET /api/v1/merchant/agent/sessions/:sessionId/stream` | **新增** | `readAuth`（`workspace.chat`, `allowFrozenReadonly: true`）+ 会话可见性校验；query 可选 `threadId` / `lastEventId`，Header `Last-Event-ID` 优先 | `200 text/event-stream`；非法 `lastEventId` 返 `400`；跨租户/不存在返 `404`；无权返 `403`；超 1000 连接返 `503 AGENT_SSE_CAPACITY_EXCEEDED` |
| `GET /api/v1/merchant/agent/sessions/:sessionId` | **变更** | 同上 | 返回新版 `AgentSessionDetailDto`（默认最近 50 条消息 + `activeTurn` + `queuedTurns` + `hasEarlier` / `oldestSeq` / `snapshotSeq`，移除 `activeRunId`） |
| `GET /api/v1/merchant/agent/sessions/:sessionId/messages` | **新增** | 同上；query `beforeSeq`（必填正整数）、`limit`（默认 30，上限 50） | 返回 `SessionHistoryPageDto` |
| `GET /api/v1/merchant/agent/runs/:runId/stream` | **删除** | — | 彻底移除（BR-08） |
| `POST /api/v1/merchant/agent/runs/:runId/cancel` | **后端已于 962 清理，本次清理前端** | — | 清理 `apps/web-merchant/src/api/agent-api.ts#cancelRun`，统一使用 962 的 `POST /api/v1/merchant/agent/turns/:turnId/cancel` |

> 注：7 个 Turn 控制面接口（`steer` / `pause` / `resume` / `cancel` / `PATCH /turns/:turnId` / `DELETE /turns/:turnId` / `reconcile/:entryId`）已由 Feature 962 注册于 `merchant-agent-turn.routes.ts`，本 Feature 直接复用并为其补齐事实轨事件写入与 `:committed` 唤醒。

### 2.2 配置变更

无新增外部环境变量。沿用既有 `AGENT_SSE_MAX_CONNECTIONS`（默认 `1000`）；清理 `apps/agent-worker` 中仅服务于旧 Redis Stream 的 `AGENT_STREAM_TTL_SECONDS` / `AGENT_STREAM_MAXLEN` 未使用透传（环境变量定义若无其他消费方同步清理）。

### 2.3 分模块详细设计

#### 2.3.1 `packages/shared` 与 `packages/db`（契约与 PG 查询底座）
- **`packages/shared`**：
  - `src/tenant.ts`：替换 `RedisKeys` 中 run 级流键为 `agentSessionCommittedChannel` / `agentSessionLiveChannel`。
  - `src/realtime.ts`：升级 `SseEventType`、`SseEvent` 构造方法（新增 `snapshotReset`、`messageCommitted`、`turnState`、`cardState`、`formatPreview`），删除 `SseDonePayload.nextRunId`。
  - `src/agent.ts` & `src/agent-durable.ts`：定义 `ActiveTurnViewDto`、`QueuedTurnViewDto`、`SessionSnapshotPayload`、`SessionHistoryPageDto`、`AGENT_SSE_INVARIANTS`、`RECONCILE_DECISION_LABELS`；从 `AgentSessionDetailDto` 移除 `activeRunId`。
  - `src/a2ui-catalog.ts`：`ManualReconcileCardPropsSchema` 新增可选 `canDecide?: boolean`。
  - `src/model-runtime.ts`：`SYSTEM_ROUTING_PROFILE_KEYS` 新增 `AGENT_UTILITY = 'agent.utility'`（第 15 条系统内置策略，用于摘要、起标题等轻量内部任务）。
- **`packages/db`**：
  - `src/seeds/model-runtime.seed.ts`：幂等新增 `agent.utility` 系统策略 Seed（`routingMode: 'fixed'`、`requiredCapabilities: ['chat']`、`thinkingPolicy: 'off'`、`ownerModule: 'agent'`，零 DDL 迁移）。
  - `src/repositories/agent-event.repo.ts`：新增 `listRecentWindowBySession(tx, tenantId, sessionId, { beforeSeq?, messageLimit })`（显式 `tenantId` 必填，使用 `createTenantScope`，利用 `(tenant_id, session_id, seq)` 索引逆序分批扫描，截断反转后弹出头部早于首条展示消息的附属事件，使 `oldestSeq` 严格对齐首条展示消息的 `seq`）。
  - `src/repositories/agent-turn.repo.ts`：新增 `listQueuedByThread(tx, tenantId, threadId)`（`status = 'QUEUED'` 按 `queue_order ASC`）及 `findActiveWithWaitMetaBySession(tx, tenantId, sessionId)`（返回活跃 Turn 及其当前 `WAITING` / `NEEDS_RECONCILE` 账本摘要）。
  - `src/repositories/agent-ledger.repo.ts`：新增 `listReconcileEntriesBySession(tx, tenantId, sessionId)`（供 `mergeReplayCardStates` 合并 `manual_reconcile` 终态）。

#### 2.3.2 `apps/api`（共享 Hub、双轨 SSE 网关、快照投影与控制面事实广播）
- **`agent-sse-hub.ts`**：升级为支持消息载荷派发的共享 Pub/Sub Hub：
  - 移除 `readRedis` 依赖；
  - `subscribeChannel(channel)`（仅唤醒，保留 `pendingWake` 防竞态）与 `subscribeChannelPayload(channel, onMessage)`（透传 `:live` JSON 载荷）共享同一条进程级 `pubsub` 连接与 `channelListeners` 计数表，确保首订 `SUBSCRIBE`、末退 `UNSUBSCRIBE`、异常自动回滚。
- **`agent-session-snapshot.service.ts`（新增，从 `agent-session.service.ts` 抽离以控制单文件 ≤ 300 行）**：
  - 统一实现 `buildSessionSnapshot(ctx, sessionId, { messageLimit })` 与 `listSessionHistoryPage(ctx, sessionId, { beforeSeq, limit })`；
  - 扩展 `mergeReplayCardStates` 覆盖 `manual_reconcile` 卡片：
    1. 优先读取 `agent_ledger_entries.resultJson.reconcileDecision`（兼顾最新 `card/state_updated` 事件）与 `reconcileDecidedBy`（批量解析用户姓名）还原 `resolvedState`，解决 `RETRY` 后状态复归 `DISPATCHED`/`COMPLETED` 失真与操作人姓名缺失问题；
    2. 结合对应 Turn 的 `triggeredBy` 与当前请求 `ctx`，为每张 `manual_reconcile` 卡片精确计算单卡 `canDecide`（`personalOnly === true` 时仅 `ctx.userId === turn.triggeredBy` 为 `true`）；
  - 当 `agent_events` 遇 `__spilled` 载荷时，按需通过 `fileQueryPort.getObjectBuffer` 回读（与现有逻辑一致）。
- **`agent-sse.gateway.ts`（重写）**：
  - 实现 `streamSessionDualTrack`：参数校验 → 申请连接槽（503 保护）→ 先订阅 `:committed` & `:live` → `reply.hijack()` → 读 `agent_sessions.last_event_seq` 判定走 `snapshot.reset`（无 `lastSeq` 或缺口 `> 200`）还是 PG `seq > lastSeq` 追平 → 置 `liveReady = true` → 稳态循环（`:committed` 唤醒读 PG 顺序转发 + `:live` 实时透传无 `id:` 帧 + 15s `: keepalive` 与兜底扫 PG）→ 断开清理。
  - `loadEventsAfterSeq` 返回 `{ frames, nextCursor, hasMore }`，按原始 PG 行最大 `seq` 单调推进 `cursor`，避免一批 50 行全为内部忽略事件时提前中断导致延迟。
  - 实现纯函数 `mapDurableEventToSseFrames(row, resolvedPayload, lookup)`，将 PG `agent_events` 行精确映射为前端消费的 `message.committed` / `a2ui.surface`（对 `manual_reconcile` 按当前连接用户 `ctx` 注入单卡 `canDecide`）/ `turn.state` / `card.state` / `compliance.annotate`（源事件名为 `plugin:lingshu/compliance-annotate`）/ `error`。
- **控制面与信号服务补齐事实轨广播**：
  - `agent.service.ts#sendMessage`、`agent-turn-control.service.ts`（6 个写方法，且 `cancelTurn` 异步收到 Hands `CANCELLED`/`ALREADY_COMPLETED` 回执后同步补写 `turn/state_changed` + `:committed`）、`agent-hitl.service.ts#decideApproval`、`agent-reconcile.service.ts#decideReconcile`（同时在 `resultJson` 落盘 `reconcileDecision`/`reconcileDecidedBy`/`reconcileDecidedAt`/`reconcileNote`）、`apps/api/src/modules/capability/capability.module.ts`（替换原 `publishAuthCardStatus` 写旧 `runStreamNotify` 为落 `card/state_updated` + 发 `:committed`），均在事务内写事实事件、事务后发 `publishSessionCommitted`。
  - `agent.service.ts` 删除 `getRunForStream` 与 `markClientDisconnected`（`Session` 级长连接断连不再标记单次 Run 断连）。

#### 2.3.3 `packages/agent-runtime` & `apps/agent-worker` & `apps/job-worker`
- **`packages/agent-runtime/src/core/session-format.ts`**：
  - 升级 `projectDisplayMessages`：支持 `a2ui/surface` 事件挂载至最近一条 `assistant` 消息（无前置消息时创建占位 `assistant` 消息）；对 `manual_reconcile` 卡片按组件 `id`（`reconcile_${entryId}`）做**同卡覆盖去重**，防止裁决/超时追加新 `surfaceId` 时刷新渲染出两张重复核实卡。
- **`packages/agent-runtime/src/coordination/redis-coordinator.ts`**：
  - **删除** `appendStreamEvent`、`refreshStreamTtl`；
  - **新增** `publishSessionLivePreview(tenantId, sessionId, frame)`（`PUBLISH ls:{tenantId}:agent:session:{sessionId}:live`）与 `publishSessionCommitted(tenantId, sessionId, lastSeq)`（`PUBLISH ls:{tenantId}:agent:session:{sessionId}:committed`）。
- **`packages/agent-runtime/src/adapters/executor-facade.ts`**：
  - `createStreamSink` 改为仅向 `:live` 频道发布 `thinking.delta`、`text.delta`、`tool.progress`（`emitA2ui` / `emitComplianceAnnotate` 已通过 `commitMilestone` 落 PG 事实轨，无需再走临时预览流重复发帧，避免前端双倍渲染！）。
- **`packages/agent-runtime/src/adapters/pg-durable-store.adapter.ts`**：
  - `commitMilestone` 支持可选 `onEventsCommitted?: (tenantId, sessionId, lastSeq) => Promise<void>` 钩子，事务提交后自动发布 `:committed` 唤醒，一处收口所有 Runtime 里程碑事实通知。
- **`apps/agent-worker/src/turn-poller.ts`**：
  - 删除末尾旧 `coordinator.appendStreamEvent({ event: 'done', ... })`；
  - 认领 Turn 切 `RUNNING` 的 `turn/state_changed` 必须在**成功拿到并发槽之后**的事务内写入（避免槽满退回 `QUEUED` 引发抖动）；
  - 补齐全部终态与挂起跃迁（恢复直接挂起/终结、正常结束 `COMPLETED/WAITING/PAUSED/CANCELLED`、异常 catch 标 `FAILED`、`POISON_FAILED`）的同事务 `turn/state_changed` 落库与 `:committed` 发布。
- **`apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts`**：
  - `downgradeHandsEntryToReconcileInTx`（`CANCELLING` 30s 超时降级 `NEEDS_RECONCILE`）：将 Turn 状态从 `CANCELLING` 明确转为 `WAITING`，同事务写 `turn/state_changed` 并在提交后发布 `:committed`；
  - 人工等待超时（含 `MANUAL_RECONCILE` 超时 `EXPIRED`，在 `resultJson` 落盘 `reconcileDecision: 'EXPIRED'` 与 `reconcileDecidedBy: null`）：同事务追加 `card/state_updated` + `turn/state_changed` 并发 `:committed`；
  - 异步/定时到期唤醒：同事务追加 `turn/state_changed` 并发 `:committed`。
- **963 / 962 跨层缺陷全量闭环修复（D7 / D8）**：
  - **`packages/agent-runtime/src/adapters/model-async-hands.adapter.ts`**：
    1. 修复 `mapModelJobStatusToHandsStatus` 漏映射 `'TRANSFERRING' -> 'RUNNING'`（删除不存在的 `'POLLING'`）；
    2. 扩展 `dispatchExecution` 支持 `mediaKind: 'image' | 'video' | 'asr' | 'tts'`，补齐 `modelRuntime.speech.submitTranscribeJob` / `submitSynthesizeJob` 与图/视频完整可选参数透传（`size` / `aspectRatio` / `quality` / `n` / `referenceImages` / `durationSeconds` / `firstFrame` 等）；
    3. 按模态在返回值中附带 `timeoutMs`（`video` / `asr` 对齐 `model-runtime` 的 `1_800_000ms` 即 30 分钟，其余沿用 `900_000ms`），同步升级 `step-loop-tools.ts` 优先消费 `dispatchResult.timeoutMs` 写入 `agent_turns.deadline_at`，消除 15m vs 30m 超时错配；
    4. `cancelExecution` 区分 `AppError` 404（`MODEL_ASYNC_JOB_NOT_FOUND` → 返回 `'NOT_FOUND'`）与瞬时网络异常（返回 `'UNREACHABLE'`）。
  - **`packages/agent-runtime/src/core/step-loop.ts`、`compaction.ts`、`adapters/model-runtime.adapter.ts`、`adapters/async-title.ts`**：
    1. 主循环 `step-loop.ts` 显式透传 `enableThinking: scope.policy.thinkingMode === 'DEEP'`（非 `DEEP` 明确关思考，杜绝静默丢弃仍扣费）；
    2. `compaction.ts` 与 `async-title.ts` 统一优先调用 `SYSTEM_ROUTING_PROFILE_KEYS.AGENT_UTILITY`（`enableThinking: false`）；当 `agent.utility` 尚未绑定模型链（抛空链/不可用配置错误）时，自动降级回退至 `chat.default` + `complexityHint: 'fast'` + `enableThinking: false`。
  - **`apps/agent-worker/src/server.ts` & `worker-app.ts`**：
    1. `worker-app.ts` 装配 `createModelRecoveryAdapter` 时注入 `releaseHold` 回调（委托 `meteringService.releaseHold` / `creditService.releaseHold`），崩溃恢复发现滞留 `holdId` 即时释放；
    2. `server.ts` 复用 `@lingshu/model-runtime` 适配器构造并注入带 `rewritePort`（`compliance.rewrite`）与 `semanticReviewPort`（`compliance.semantic_review`）的真实 `complianceGuard`（消除 worker 内无 LLM 语义改写/复核的断链）；
    3. `server.ts` 初始化 `createModelRuntime` 时补齐 `asyncQueuePort`、`fileResolver`、`mediaStoragePort` 与 `webhookBaseUrl`，保障 worker 侧完整异步媒资/语音派发与转存能力。
  - **`apps/job-worker/src/handlers/agent-hands-completion.handler.ts` & `apps/api/src/modules/agent/hands-webhook.routes.ts`**：
    1. `signalTurn` 成功唤醒 Turn 后同事务追加 `turn/state_changed` 并在事务后发布 `:committed`；
    2. `agent-hands-completion.handler.ts` 将 `doneEvent.chargedPoints`（若 `> 0`）同事务原子累加至对应 `agent_runs.consumed_credits`，保证工作台「本轮消耗」与账本一致。

#### 2.3.4 `packages/ui` 与 `apps/web-admin` 画廊
- **新增 `packages/ui/src/ai/manual-reconcile-card.tsx`**：
  - 基于 `<LiquidSurfaceFrame>` + `<Button>` + `<AlertDialog>`（居中弹窗，严禁 `Drawer`），符合 U1–U5 / U7 / U8；状态徽标使用合法色阶 `<StatusBadge tone="orange">需人工核实</StatusBadge>`。
  - 状态矩阵：待核实（有权）/ 待核实（`personalOnly=true` 且单卡 `canDecide === false` 无权禁用）/ 折叠备注展开态 / 放弃任务 `AlertDialog` 确认态 / 提交中 Loading / 错误原位提示 / 4 种终态原地收敛（`CONFIRMED_DONE` / `RETRY` / `ABORT` / `EXPIRED`）。
  - 接收来自 `BusinessCardRenderContext` 的 `onDispatch`（即 `ctx.dispatch`）触发 `DIRECT_API: turn.reconcile_decide`，确保经过 `a2ui-renderer.tsx` 对 `spec.allowedActionKinds` 的护栏校验。
  - 在 `packages/ui/src/ai/a2ui-business-cards.tsx` 注册 `registerA2UIBusinessCard('manual_reconcile', { allowedActionKinds: ['DIRECT_API', 'LOCAL_UI'], ... })`。
- **新增 `packages/ui/src/ai/workbench-turn-control-bar.tsx`**：
  - 空闲返回 `null`；支持 7 种状态（`RUNNING` / `WAITING_EXTERNAL` / `WAITING_TIMER` / `WAITING_HUMAN` / `PAUSED` / `CANCELLING` / `RECONNECTING` / `DISCONNECTED`），严格对齐 PRD COPY-02 ~ COPY-09 与 `aria-live="polite"`。
- **新增 `packages/ui/src/ai/workbench-queue-strip.tsx`**：
  - 空队列返回 `null`；支持默认展示（≤ 2 条）、折叠展开（`排队中 · N 条`）、原地行内编辑（`<Input>` + Enter 保存 / Esc 取消）、撤回按钮与加载禁用态，严格对齐 COPY-10。
- **升级与清理 `packages/ui/src/ai/liquid-action-button.tsx`**：
  - 升级 `LiquidActionHostAdapter.directApiHandlers` 签名为 `(payload: Record<string, unknown>, meta?: { readonly idempotencyKey?: string }) => Promise<unknown>`（向后兼容既有 1 参 handler），在 `case 'DIRECT_API'` 透传 `{ idempotencyKey: action.idempotencyKey }`；
  - 从 `LiquidActionHostAdapter.onHitlDecide` 返回类型中移除 `resumeRunId`。
- **登记画廊**：在 `packages/ui/src/index.ts` 导出三组件，在 `apps/web-admin/src/gallery/registry.ts` 登记状态矩阵预览项。

#### 2.3.5 `apps/web-merchant`（Session 长连接工作台）
- **`apps/web-merchant/src/api/sse-stream.ts`**：
  - 删除 `consumeAgentRunSse` 与 410 分支；
  - 新增 `consumeAgentSessionSse`：订阅 `GET /api/v1/merchant/agent/sessions/:sessionId/stream`，自动带 `credentials: 'include'`、`X-Store-Id`、`Last-Event-ID`（仅事实轨帧推进游标，预览轨 `id === ''` 不更新游标）；指数退避重连 `800 / 1500 / 2500 / 5000ms`（上限 6 次后回调 `onDisconnected` 展示手动「重新连接」按钮）；遇 503 走退避重试并透传状态；遇 401/403/404 立即终止。
- **`apps/web-merchant/src/api/agent-api.ts`**：
  - 删除 `cancelRun`；新增 `listSessionMessages`、`steerTurn`、`pauseTurn`、`resumeTurn`、`cancelTurn`、`editQueuedTurn`、`withdrawQueuedTurn`、`decideReconcile`。
- **`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`**：
  - 彻底移除 `subscribedRunRef`、`subscribeRun`、`nextRunId`、`resumeRunId` 与 `settleConnectorRun`；
  - 选中会话即建立 Session 级长连接 `subscribeSession(sessionId)`（首次建连可直接凭 SSE 首帧 `snapshot.reset` 填充画布，或先拉 `getSessionDetail` 拿到 `snapshotSeq` 再带 `Last-Event-ID: snapshotSeq` 建连——推荐**先 `getSessionDetail` 渲染首屏 + 立即带 `Last-Event-ID: detail.snapshotSeq` 建连 SSE**，既兼容现有测试同步拿到首屏，又能让断线重连 100% 走 `Last-Event-ID` 精确追平或 `snapshot.reset`！）；
  - 维护 `lastCommittedSeqRef` 幂等去重；`text.delta` / `thinking.delta` 经 `rAF` 批合并写入 `streaming` 预览态，收到 `message.committed` 后清空预览缓冲；
  - 切会话或 `currentStoreId` 变化瞬间 `stopSse()`（`AbortController.abort()`）并清空 `streaming` 预览缓冲（BR-07）；
  - 注入 `directApiHandlers['turn.reconcile_decide']`：接收 `(payload, meta)` 并使用 `meta?.idempotencyKey` 调用 `merchantAgentApi.decideReconcile`，遇 409 轻提示 COPY-17 并立即触发快照对齐，遇其他错误抛回卡片内原位展示；
  - 管理输入框发送模式 `composerMode: 'queue' | 'steer'`：空闲时隐藏切换；活跃 Turn 存在时默认 `'queue'`，切至 `'steer'` 发送成功后自动复位为 `'queue'`。
- **`WorkbenchMessageFeed.tsx` & `WorkbenchComposer.tsx`**：
  - `WorkbenchMessageFeed`：顶部新增 `hasEarlier` 滚顶自动加载/「加载更早消息」锚点，加载前记录 `prevScrollHeight`，prepend 后恢复 `scrollTop = nextScrollHeight - prevScrollHeight` 保持视口不跳动；原位在 `StepRail` 下方渲染非人工等待态与 `CANCELLING` 轻量状态胶囊（COPY-03 / COPY-04 / COPY-07）。
  - `WorkbenchComposer`：在输入框正上方依次组合 `<WorkbenchTurnControlBar />` 与 `<WorkbenchQueueStrip />`；存在活跃 Turn 时在底部工具栏展示「排入下一条 / 插入纠偏」轻量模式切换胶囊（COPY-12）。
- **清理关联端 `resumeRunId`**：同步清理 `apps/web-merchant/src/api/capability-api.ts`、`apps/web-merchant/src/pages/agents/oauth-popup.ts`、`apps/web-merchant/src/pages/approvals/ApprovalDetailDrawer.tsx`、`apps/web-merchant/src/pages/workbench/ApprovalInspectModal.tsx` 及 `apps/web-admin/src/api/capability-api.ts`。

### 2.4 供评审的代码设计（for review check）

本次涉及跨 5 个子系统的核心双轨 SSE 协议、共享 Pub/Sub Hub、PG 窗口投影与前端单调去重状态机，详细代码骨架与审查问题已拆分至同目录附录 [**CODE_DESIGN.md**](CODE_DESIGN.md)，评审重点索引如下：

| 评审模块 | 对应真实文件（新增/修改） | 核心审查点 | 附录位置 |
|---|---|---|---|
| **1. 双轨 SSE 协议与共享 DTO** | `packages/shared/src/realtime.ts`、`tenant.ts`、`agent.ts`、`agent-durable.ts` | 事实轨带 `id: seq` vs 预览轨无 `id:` 隔离；`activeRunId`/`nextRunId` 彻底清除 | [CODE_DESIGN.md §1](CODE_DESIGN.md#1-双轨-sse-协议与共享-dto-packagesshared) |
| **2. 共享 Pub/Sub Hub 与双轨网关** | `apps/api/src/modules/agent/agent-sse-hub.ts`、`agent-sse.gateway.ts` | 先订后追平防竞态、`liveReady` 防乱序、200 阈值切换 `snapshot.reset`、1000 连接 503 保护、15s 兜底扫 PG | [CODE_DESIGN.md §2](CODE_DESIGN.md#2-共享-hub-与-session-双轨-sse-网关-appsapi) |
| **3. 50 条窗口分页与卡片终态合并** | `packages/db/src/repositories/agent-event.repo.ts`、`apps/api/src/modules/agent/agent-session-snapshot.service.ts` | 显式 `tenantId` 必填、逆序分批扫描不漏紧邻 `a2ui/surface`、`manual_reconcile` 终态回放防复活 | [CODE_DESIGN.md §3](CODE_DESIGN.md#3-pg-窗口分页与共享快照投影-packagesdb--appsapi) |
| **4. 异常核实卡与工作台控制条** | `packages/ui/src/ai/manual-reconcile-card.tsx`、`workbench-turn-control-bar.tsx`、`workbench-queue-strip.tsx` | 五类动作防漂移（`DIRECT_API`）、U7 零抽屉（仅 `AlertDialog`）、U8 禁直调网络、`personalOnly` 只读禁用 | [CODE_DESIGN.md §4](CODE_DESIGN.md#4-lingshuui-三组件骨架-packagesuisrcai) |
| **5. Session SSE 客户端与工作台状态机** | `apps/web-merchant/src/api/sse-stream.ts`、`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts` | `lastCommittedSeq` 单调去重、预览无 `id:` 不污染游标、`rAF` 批合并、切店/切会话防串流、409 优雅收敛 | [CODE_DESIGN.md §5](CODE_DESIGN.md#5-session-sse-客户端与工作台状态机-appsweb-merchant) |
| **6. `agent.utility` 策略与 963/962 底座缺陷闭环** | `model-async-hands.adapter.ts`、`step-loop.ts`、`compaction.ts`、`async-title.ts`、`agent-worker/server.ts`、`worker-app.ts`、`agent-hands-completion.handler.ts` | `TRANSFERRING` 映射、30m 超时对齐、`releaseHold` 注入、worker 合规 LLM 端口与异步媒资端口装配、`agent.utility` 空链回退与 `chargedPoints` 归因 | [CODE_DESIGN.md §6](CODE_DESIGN.md#6-agentutility-策略与-963962-底座缺陷闭环-d7--d8) |

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R1. 追平窗口漏帧或预览帧乱序**（建连读取 PG 快照瞬间 Worker 提交新事件或推送 `:live` 帧） | 前端漏消息或流式内容与快照重复闪烁 | 网关严格执行「先订阅 `:committed` & `:live` → 读 PG 追平/发快照 → 置 `liveReady = true` 再透传预览」；前端收到 `message.committed` 立即清空同 Turn 预览缓冲并按 `lastCommittedSeq` 幂等去重 | 真机 PG + Redis 并发写入压测（AC-01） |
| **R2. Redis Pub/Sub 瞬断导致事实唤醒丢失** | 在线连接短时未收到最新事实事件 | 网关每 15s `: keepalive` 超时后顺带执行一次 `listBySessionAfterSeq(cursor)` 兜底补读；客户端断线重连 100% 凭 `Last-Event-ID` 读 PG | 模拟跳过 Redis Publish 后验证 15s 内自动补齐 |
| **R3. 逆序窗口扫描在消息与紧邻附属事件之间截断** | 首屏首条或上翻边界出现无主 `a2ui/surface` / `plugin:lingshu/compliance-annotate` 孤立事件，导致合规批注丢失或卡片与原消息拆散 | `listRecentWindowBySession` 逆序截断并反转后，弹出头部位于第一条展示消息之前的全部附属事件，使 `oldestSeq` 严格对齐首条展示消息的 `seq`，让附属事件随 `beforeSeq = oldestSeq` 上翻与所属消息完整加载 | PG 分页边界单测与集成测试（AC-02） |
| **R4. 旧 `runId` / `resumeRunId` 清理遗漏引发编译或运行时回归** | 审批中心、OAuth 弹窗或旧集成测试报错 | 全仓 `grep` 清零核查，同步更新 `ApprovalDetailDrawer`、`oauth-popup`、`web-admin/capability-api` 及 3 个旧集成测试套件 | `pnpm -r typecheck && pnpm -r build` + 全仓静态检索（AC-10） |
| **R5. UI 门禁违规（颜色类泄漏、原生控件、抽屉或直调 fetch）** | 违反灵枢 UI 宪章导致合入阻塞 | 所有视觉类与表单控件严格封装在 `packages/ui/src/ai/`，`apps/web-merchant` 仅写布局类；实施后强制执行 `pnpm check:constraints` + `web-design-guidelines` 离线逐行审计 | 自动化门禁 + 离线逐行审计（AC-11） |

---

## 4. 兼容性考量

本 Feature 严格执行顶层架构「**零历史兼容包袱，直接按目标态一次性清理**」原则（BR-08），无外部第三方 API 调用方依赖旧 SSE 路径，均为仓内前后端协同发版：

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| `apps/web-merchant` ↔ `apps/api` | **不向后兼容（有意破坏性清理）** | 删除 `/runs/:runId/stream`、前端残留 `cancelRun`、`AgentSessionDetailDto.activeRunId`、`nextRunId`、`resumeRunId`；旧前端若未同步升级将无法建立 SSE 流 | 需同批配套发版：先部署 `apps/agent-worker` & `apps/job-worker`（开始发 `:committed` & `:live`）→ 部署 `apps/api`（启用 Session 双轨网关）→ 发布 `apps/web-merchant` & `apps/web-admin` |
| `apps/agent-worker` ↔ PG `agent_events` | **100% 兼容** | 新增 `turn/state_changed` 与 `card/state_updated` 均标记 `ignorable: true`，不影响既有 `projectHistoryWithSeqs` 与冷归档 | 零数据库迁移，无需停机 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1. 共享契约与 Redis Key 升级** | `packages/shared` / D1, D4, D5, D6 | 修改 `packages/shared/src/tenant.ts`、`realtime.ts`、`agent.ts`、`agent-durable.ts`、`a2ui-catalog.ts` 及对应 `.test.ts` | 无 | 导出双轨 SSE 事件与 `formatPreview`、Session 快照/分页 DTO、中文标签字典、`ManualReconcileCardPropsSchema.canDecide`；删除 `agentRunStream*`、`nextRunId`、`activeRunId`；`packages/shared` 单测与 `typecheck` 全绿 |
| **T2. PG 窗口分页与回放查询补齐** | `packages/db` / D3, D6 | 修改 `packages/db/src/repositories/agent-event.repo.ts`、`agent-turn.repo.ts`、`agent-ledger.repo.ts` | T1 | 实现 `listRecentWindowBySession`（含弹出头部早于首条展示消息的附属事件、对齐 `oldestSeq`）、`listQueuedByThread`、`findActiveWithWaitMetaBySession`、`listReconcileEntriesBySession`（全量显式 `tenantId`）；通过 T1/T2 租户约束检查 |
| **T3. Worker / Runtime 切换双轨发布与投影修复** | `packages/agent-runtime`, `apps/agent-worker`, `apps/job-worker` / D1, D6 | 修改 `session-format.ts`、`redis-coordinator.ts`、`executor-facade.ts`、`pg-durable-store.adapter.ts`、`turn-poller.ts`、`agent-wait-deadline-sweep.handler.ts`、`engine-helpers.ts`、`fork-sandbox.ts` | T1, T2 | `projectDisplayMessages` 支持 `a2ui/surface` 并按 `reconcile_${entryId}` 去重防双卡；删除旧 Redis Stream `XADD`/`refreshStreamTtl`；预览帧走 `:live` Pub/Sub；`turn-poller` 拿槽后写 `RUNNING` 并补齐挂起/失败/`POISON_FAILED` 事件；`job-worker` 补齐 3 类超时事件（含 `CANCELLING`→`WAITING` 与 `resultJson.reconcileDecision`）；单测全绿 |
| **T3b. `agent.utility` 策略与 963/962 底座全量缺陷闭环修复** | `packages/shared`, `packages/db`, `packages/agent-runtime`, `apps/agent-worker`, `apps/job-worker`, `apps/api` / D7, D8 | 修改 `packages/shared/src/model-runtime.ts`、`packages/db/src/seeds/model-runtime.seed.ts`、`packages/agent-runtime/src/adapters/{model-async-hands.adapter.ts,model-runtime.adapter.ts,async-title.ts}`、`packages/agent-runtime/src/core/{step-loop.ts,step-loop-tools.ts,compaction.ts}`、`apps/agent-worker/src/{server.ts,worker-app.ts}`、`apps/job-worker/src/handlers/agent-hands-completion.handler.ts`、`apps/api/src/modules/agent/hands-webhook.routes.ts` | T1, T2 | 幂等 Seed 第 15 条系统策略 `agent.utility`；摘要与标题优先走 `agent.utility`（空链自动回退 `chat.default` + `fast` + 关思考），主循环非 `DEEP` 显式传 `enableThinking: false`；`model-async-hands.adapter` 修复 `TRANSFERRING -> RUNNING`、补齐 `speech` 与图/视频全参数及 30m `timeoutMs`、取消区分 404；`agent-worker` 补注 `releaseHold`、合规 LLM `rewritePort`/`semanticReviewPort` 及 `model-runtime` 异步端口；Hands 回调补发 `turn/state_changed` + `:committed` 并累加 `doneEvent.chargedPoints` 至 `agent_runs.consumedCredits`；补齐定向单测与真机回归 |
| **T4. Session 双轨 SSE 网关、快照投影与控制面广播** | `apps/api` / D1, D2, D3, D5, D6 | 新增 `apps/api/src/modules/agent/agent-session-snapshot.service.ts`；修改 `agent-sse-hub.ts`、`agent-sse.gateway.ts`、`merchant-agent.routes.ts`、`agent.service.ts`、`agent-session.service.ts`、`agent-turn-control.service.ts`、`agent-hitl.service.ts`、`agent-reconcile.service.ts`、`capability.module.ts` | T1, T2, T3 | 上线 `GET /sessions/:id/stream` 与 `GET /sessions/:id/messages`；升级 `GET /sessions/:id`；删除 `/runs/:runId/stream`；网关按 `plugin:lingshu/compliance-annotate` 映射并按原始 PG `seq` 推进 `cursor`；`cancelTurn` Hands 回执补发 `turn/state_changed`；`agent-reconcile` 落盘 `reconcileDecision`/`reconcileDecidedBy`；快照与 SSE 按 `turn.triggeredBy` 精确计算单卡 `canDecide`；真机 PG 16 + Redis 7 集成测试覆盖 AC-01~03/05/06/09 及 3 项高危边界（核实→刷新仅 1 张已决卡带姓名、分页边界无孤立附属事件、连接 503/跨租户 404/双连接 ≤ 1s 同步），测试数据零残留 |
| **T5. `@lingshu/ui` 三组件沉淀与画廊登记** | `packages/ui`, `apps/web-admin` / D5 | 新增 `packages/ui/src/ai/manual-reconcile-card.tsx`、`workbench-turn-control-bar.tsx`、`workbench-queue-strip.tsx` 及单测；修改 `a2ui-business-cards.tsx`、`liquid-action-button.tsx`、`packages/ui/src/index.ts`、`a2ui-renderer.test.tsx`、`connector-auth-card.test.tsx`、`apps/web-admin/src/gallery/registry.ts` | T1 | `directApiHandlers` 透传 `{ idempotencyKey }`；`ManualReconcileCard` 经 `ctx.dispatch` 走 `allowedActionKinds` 护栏且用 `tone="orange"`；清理 `a2ui-renderer.test.tsx`/`connector-auth-card.test.tsx` 中 `resumeRunId`；三组件覆盖 PRD 状态矩阵与文案 COPY-02 ~ COPY-17；画廊渲染与 `pnpm check:constraints`（U1–U5 / U7 / U8）全绿 |
| **T6. 商家端工作台双轨接入与旧路径清零** | `apps/web-merchant`, `apps/web-admin` / D4, D5, D6 | 修改 `apps/web-merchant/src/api/sse-stream.ts`、`sse-stream.test.ts`、`agent-api.ts`、`capability-api.ts`、`pages/agents/oauth-popup.ts`、`oauth-popup.test.ts`、`ConnectorOAuthCallbackPage.test.tsx`、`pages/approvals/ApprovalDetailDrawer.tsx`、`pages/workbench/useWorkbenchController.ts`、`WorkbenchMessageFeed.tsx`、`WorkbenchComposer.tsx`、`ApprovalInspectModal.tsx`、`workbench.test.tsx`、`apps/web-admin/src/api/capability-api.ts` | T4, T5 | 接入 `consumeAgentSessionSse`、上翻分页锚点锁定、多端同步、默认排队/插入纠偏双模式、排队原位编辑撤回（含 409）、异常核实卡 `DIRECT_API`（验证共享会话老板看他人 `personalOnly=true` 卡禁用、运营看本人 `personalOnly=true` 卡可提交且携带 `reconcile_${entryId}_${decision}`）；清理 `agent-api.ts` 中 `activeRunId`/`cancelRun` 及测试文件残留；覆盖 AC-04 ~ AC-08；旧 `runId`/`resumeRunId`/`activeRunId` 引用全仓清零（AC-10） |
| **T7. 全量验证、旧集成测试迁移与 UI 离线逐行审计** | 全仓 / AC-01 ~ AC-11 | 修改 `apps/api/test/agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts`、`apps/api/test/agent-hitl-presets-skills-replay.pg-redis.integration.test.ts`、`apps/api/test/agent-runtime.pg-redis.integration.test.ts` | T1 ~ T6 | 迁移上述 3 个旧集成测试文件移除 `agentRunStream`/`activeRunId` 依赖；全仓 `typecheck` / `build` / 受影响单测与真机 PG+Redis 集成测试全绿；执行 `pnpm check:constraints`；离线直读 `.agents/skills/web-design-guidelines/references/command.md` 对所有变更前端文件逐行审计并清零 P0/P1（AC-11） |
