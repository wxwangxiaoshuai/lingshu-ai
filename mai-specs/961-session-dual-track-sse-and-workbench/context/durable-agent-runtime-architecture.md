# 灵枢 AI（LingShu AI）Durable Agent Runtime v2 顶层架构设计

> **文档定位**：灵枢 AI 自研多租户 Agent Runtime 基础设施的**唯一权威顶层架构基准**（目标态，零历史兼容包袱、不留技术债），用于指导后续 4 个分层 Feature 的技术方案与编码实现。
> **配套架构评审图**：[agent-runtime.html](./agent-runtime.html)（含 7 张高清晰架构与核心流程图 · [SVG 总览](./agent-runtime-review.svg) · [DOT 图源](./agent-runtime.dot)）
> **前置基线**：已完成 W2-5a / W2-5b / 能力层底座（Feature 972 / 971 / 969 / 966 / 964）；本次为基础设施层面向「Durable Runtime + 全业务赋能」的代际压实升级。

---

## 一、架构决策简报（已拍板共识）

| 决策维度 | 最终拍板方案 | 核心理由 |
|---|---|---|
| **总体架构模式** | **多路径组合 · Workflow-first Hybrid**（经 `agent-architecture-composer` 评估） | 避免把所有业务塞进单一 ReAct 循环：确定性流程走 Workflow/BullMQ，探索型任务走有界混合流，跨天增长战役走 Durable Multi-Agent，直播/外呼硬实时走独立进程+事件交接 |
| **主控框架取舍** | **坚持自研薄主控 `@lingshu/agent-runtime`**，不引入外部通用 Agent 框架替代主循环 | 深度内建 4 重多租户隔离、985 逾额前置预检、980 双通道合规、A2UI v1.0 与 `capability-hub` 动态挂载，避免状态双写与国产模型适配摩擦 |
| **热冷存储边界** | **全量写 PostgreSQL 16（唯一热状态真源 SSOT），腾讯云 COS 仅作异步冷备份与大结果 Spill** | 彻底根治 COS 抖动时静默降级为空上下文的隐患；借助 PG 单事务 ACID 保证事件、账本与业务状态强一致 |
| **执行身份模型** | **五层模型：`Session → Thread → Turn → Run → Step`** | `Turn` 跨崩溃/审批/长程等待/换端身份不变；`Run` 专注单次执行尝试观测；`Thread` 原生支撑总管家 + 11 位数字员工并行分支 |
| **恢复核心机制** | **统一 Agent 执行账本（`agent_ledger_entries`）+ 四级副作用核实矩阵 + PG 租约拉取（`FencingToken` 防脑裂）** | 覆盖 LLM/Tool/Wait/Delegation/Compaction 全环节，崩溃接管零重复调模型、零二次扣费、零盲目重发 |
| **长程等待与执行** | **统一 `Wait + Signal + Deadline` 原语 + Brain–Hands 物理分离** | HITL / OAuth / 桌面 RPA / 异步 AIGC / Webhook / 子员工 / 人工核实统一收口；等待期立即释放 `agent-worker` 推理槽 |
| **实时流网关** | **Session 级双轨 SSE（PG `seq` 事实追平/快照 + Redis Pub/Sub 增量预览）** | 取代短命 `runId` Redis Stream（900s TTL），实现断线永不过期追平与多端 100% 画面一致 |
| **演进原则** | **零兼容包袱，直接按目标态一次做到位** | 不保留旧 `/runs/:runId/stream`、旧 COS 在线读写降级、旧纯 HTTP 推送调度与 Redis 临时排队队列，先压实 Runtime 底座再赋能业务 |

---

## 二、业务全景 × 四路径架构映射

结合 [product-architecture-blueprint.md](../product/product-architecture-blueprint.md)，灵枢全量业务能力按**时延、确定性、副作用风险**映射到 4 条清晰路径，共享同一套底座契约：

| 执行路径 | 典型业务场景 | 模式组合 | 主控进程 |
|---|---|---|---|
| **路径 1：确定性工作流** | 广告法 DFA/语义合规、计费预冻结结算、KYB 核验、定时 GEO 探针批跑、外呼时段/DNC 硬闸门 | Workflow（Prompt Chaining + Controlled Action Workflow） | `apps/api` / `apps/job-worker` |
| **路径 2：有界探索混合流** | 追爆拆解洗稿、品牌知识库问答、企微私域客服、AI 合同审查批注、单次 MCP/HTTP 连接器读写 | Workflow-first Hybrid（Agentic Island + ReAct + Evaluator-Optimizer + Controlled Action Workflow） | `apps/agent-worker` + `ToolPlane` + `HITL` |
| **路径 3：长程规划与多员工协同** | 总管家拆解跨天增长战役（追爆 → 多平台桌面 RPA 发布 → 评论截流 → 企微跟进 → 经营复盘） | Autonomous-first Hybrid（Plan-and-Execute + Orchestrator-Workers + Handoff + **Durable Runtime**） | 主 Thread（总管家）+ 子 Thread（数字员工）+ Brain–Hands |
| **路径 4：硬实时确定性闭环** | AI 数字人直播公屏毫秒级弹幕互动、AI 智能外呼多轮打断对话 | 确定性实时控制 + 异步业务事件 Handoff | 独立 `voice-gateway` / `live-worker`（**严禁塞入同步 ReAct**） |

---

## 三、L1：持久状态层与五层身份模型（PG SSOT）

所有业务表严守灵枢数据铁律：**强制 `tenant_id`、逻辑外键（禁物理外键 DDL，外键列必建索引）、`FORCE RLS`、全表全字段中文 `COMMENT`、金额/积分全整数**。

### 1. 五层身份对象与 PG 表边界

| 表名 | 演进方式 | 核心字段与职责 |
|---|---|---|
| **`agent_sessions`** | 复用升级 | 业务会话容器：`id`, `tenant_id`, `store_id`, `created_by`, `title`, `visibility_scope`, `spawn_source`, `root_session_id`, `handoff_id`, `lead_id`, **`last_event_seq`**（会话公共时间线单调游标）, **`cold_archive_file_id`**, **`cold_archived_seq`**（COS 异步冷备份指针） |
| **`agent_threads`** | **新增** | 对话分支与排队边界：`id`, `tenant_id`, `session_id`, `parent_thread_id`, `delegation_id`, `depth`（硬上限 `<= 2`）, `agent_code`, `preset_version`, `state_schema_version`（兼容接管版本）, `intake_policy_json`（工作台直通 vs 私域防抖合并）, `active_turn_id`, `status`（`ACTIVE / COMPLETED / ARCHIVED`） |
| **`agent_turns`** | **新增** | 一次被持久受理的用户任务（跨恢复/等待/多端身份不变）：`id`, `tenant_id`, `session_id`, `thread_id`, `triggered_by`, `client_request_id`（同一 Thread 幂等受理键）, `queue_order`, `scheduled_at`（支持防抖窗口、延迟重试与定时唤醒）, `input_segments_json`（合并后的多条输入片段）, `status`（8 态状态机）, `lease_owner`, `lease_expires_at`, `lease_fencing_token`（单调递增防脑裂）, `retry_count`, `max_retries`, `pending_steers_json`, `paused_at`, `cancel_requested_at`, `finished_at` |
| **`agent_runs`** | 复用升级 | 挂入新增 `turn_id` + `thread_id`：记录该 Turn 的某一次实际执行尝试及 4 维观测指标（TTFT、首步耗时、Token、Prompt Cache 命中率、消耗积分、浪费率、中止时机），管理端现有观测大盘平滑升级 |
| **`agent_events`** | **新增** | **PG 不可变事实流（WAL / 监控录像带）**：`id`, `tenant_id`, `session_id`, `seq`（会话内严格单调递增，唯一索引 `(tenant_id, session_id, seq)`）, `thread_id`, `turn_id`, `run_id`, `event_type`, `payload_json`（大结果超阈值自动 Spill 至 COS 并留文件引用）, `created_at` |
| **`agent_ledger_entries`** | **新增** | **统一 Agent 执行账本（工单账本）**：`id`（对外即 `executionId`）, `tenant_id`, `session_id`, `thread_id`, `turn_id`, `origin_run_id`, `step_seq`, `entry_kind`（`LLM_STEP / TOOL_CALL / WAIT_SIGNAL / DELEGATION / COMPACTION`）, `idempotency_key`, `status`（`PLANNED / DISPATCHED / WAITING / COMPLETED / FAILED / NEEDS_RECONCILE / CANCELLED`）, `recovery_policy`（4 级枚举）, `billing_hold_id`, `tool_call_id`, `tool_name`, `wait_kind`, `signal_key`, `deadline_at`, `input_hash`, `result_json`, `evidence_refs_json`, `applied_at_event_seq` |
| **`agent_thread_states`** | **新增** | **显式结构化进度白板**：`id`, `tenant_id`, `thread_id`, `namespace`（唯一索引 `(tenant_id, thread_id, namespace)`）, `schema_version`, `revision`（乐观锁 CAS）, `state_json`, `updated_at` |

### 2. 三表原子提交与 COS 冷备份定位
- **单事务强一致**：每个关键里程碑（LLM 决策完成、工具进入等待、外部信号到达、委派派生、业务状态推进），均在同一 `withTenantTransaction` 内原子写入 `agent_events` + `agent_ledger_entries` + `agent_thread_states`。
- **COS 纯冷备份**：`apps/job-worker` 周期扫描 `last_event_seq > cold_archived_seq` 的已静默/终态会话，异步压缩为 Session Format v4 `.jsonl.zst` 归档至 COS（993 文件中心）。**在线对话、上下文加载、断线追平与崩溃恢复 100% 读 PG，彻底消除 COS 抖动丢状态风险。**

---

## 四、L2：受理防抖、租约调度与基于 Agent 账本的崩溃恢复

### 1. Thread 受理策略（`intakePolicy`）：兼顾老板工作台与私域客服
| 场景 | `debounceWindowMs` | `maxDebounceMs` | `inFlightPolicy` | 实际效果 |
|---|---|---|---|---|
| **商家端工作台 Thread** | `0` | `0` | `SEPARATE_QUEUE` | 零延迟响应；当前 Turn 运行/等审批时，新消息独立排队，开始前支持单独编辑/撤回；需纠正当前任务走 `Steer` |
| **企微/私信私域客服 Thread** | `2500` | `6000` | `COALESCE_NEXT` | 客户连发“在吗 / 99套餐 / 周末能用吗 / [图]”时，借助 `agent_turns.scheduled_at` 在 2.5s~6s 窗口内合并为 1 个 Turn；运行中连发的新消息合并进下一个排队 Turn，像真人一样一次答完 |

> 前置门禁铁律不变：任何消息受理前，**985 积分余额/账户状态只读预检最前置**，欠费或冻结立即拦截，不入队空转。

### 2. 调度机制：Redis 唤醒加速 + PG 租约拉取 + FencingToken 防脑裂
1. **受理落库**：`apps/api` 校验幂等键 `(threadId, clientRequestId)` 与积分预检后，写入 `agent_turns(status='QUEUED', scheduled_at=...)`，随后发 1 条轻量 Redis Pub/Sub 唤醒信号。
2. **租约抢占**：空闲 `agent-worker` 收到唤醒（或每 2~3s 低频扫 PG 兜底）执行 `SELECT ... FOR UPDATE SKIP LOCKED`，仅认领满足 `status = 'QUEUED' AND scheduled_at <= now()`（或 `status = 'RUNNING' AND lease_expires_at < now()`）、所在 Thread 队首无阻塞、且本进程兼容 `(agentCode, stateSchemaVersion)` 的 Turn；原子更新 `lease_owner`、`lease_expires_at = now + 30s`、`lease_fencing_token = lease_fencing_token + 1`。
3. **心跳与防脑裂**：运行中每 10s 续租；**每次向 PG 写账本/事件均带 `WHERE id = turnId AND lease_fencing_token = currentToken`**，旧失联 Worker 任何迟到写入都会被 PG 拦截并立即中止自身。

### 3. 基于「Agent 执行账本」的 5 步确定性崩溃恢复算法
当兼容 Worker 接管过期租约（新建 `runId` 挂入原 `turnId`）时，严格执行：
1. **重建现场**：从 PG `agent_events` 投影最新历史（从最近一次 `compaction/summary` 的 `coveredUntilSeq` 起），加载该 Turn 全部 `agent_ledger_entries`。
2. **收口已完结未应用条目（零重复调模型、零二次扣费）**：
   - `LLM_STEP`（`COMPLETED` 且未落 `agent_events`）→ 直接复用账本里的模型决策继续下一步；
   - `TOOL_CALL / WAIT_SIGNAL / DELEGATION`（`COMPLETED` 且 `appliedAtEventSeq IS NULL`）→ 直接按原 `toolCallId` 原位回填 `agent_events` 并标记 `appliedAtEventSeq`。
3. **处置崩溃瞬间的在途条目（`DISPATCHED`）**：
   - `LLM_STEP` → 查 `model-runtime` 幂等键/计费 Hold：已成功则回填复用，未完成则复用/释放原 Hold 并安全重算；
   - `DELEGATION` → 查 `childThreadId` 是否已创建：已建则续接，未建则补派；
   - `TOOL_CALL` → 严格按 **四级副作用恢复矩阵** 处置：

| 恢复级别（`recoveryPolicy`） | 典型工具 | 崩溃接管行为 | 计费 Hold 处置 |
|---|---|---|---|
| **L1 `SAFE_RETRY`** | `kb_search`、查画像、查单、GEO 探针、合规检测 | 自动安全重放 | 复用或重开 |
| **L2 `IDEMPOTENT_REPLAY`** | `model_async_jobs`、BullMQ 异步任务、带幂等键 API | 沿用原 `executionId` 重放或查单取回结果 | 严禁二次预冻结，复用原 `holdId` |
| **L3 `VERIFY_BEFORE_RETRY`** | **桌面端 RPA 发布**（本地 `executionId` 账本）、企微可查接口、带 `verifyHandler` 的连接器 | 先向 Hands/目标方发起只读查证：已完成直接取回；运行中继续等；未收到安全重发；仅失联超时才降级 L4 | 复用原 `holdId` |
| **L4 `MANUAL_RECONCILE`** | 黑盒第三方 HTTP/MCP 不可逆写工具、L3 查证失联 | 标 `NEEDS_RECONCILE`，推 A2UI「异常核实卡」挂起 Turn，由授权人选择「确认已生效/未生效重发/放弃」 | 放弃时释放原 `holdId` |

4. **检查等待与控制态**：若存在 `WAITING / NEEDS_RECONCILE` → Turn 落 `WAITING` 释放槽位；若 `paused_at` 非空 → 落 `PAUSED`；若 `cancel_requested_at` 非空 → 进 `CANCELLING`。
5. **无缝续跑**：全部历史 Step 收敛完毕，从 `lastStepSeq + 1` 继续执行。

---

## 五、L3：统一 Wait/Signal、Brain–Hands 与运行中控制面

### 1. 六类等待统一收口
彻底移除分散的 HITL/OAuth 挂起特判分支，全部收敛为 `agent_ledger_entries(status='WAITING')`：
- `waitKind`：`HITL_APPROVAL` | `OAUTH_AUTH` | `ASYNC_TOOL_HANDS` | `SUBAGENT` | `MANUAL_RECONCILE` | `TIMER`
- `signalKey`：唯一唤醒键（`hitl:{id}` / `auth:{id}` / `exec:{executionId}` / `subagent:{delegationId}` / `reconcile:{entryId}` / `timer:{entryId}`）
- `deadlineAt`：由 `apps/job-worker` 统一守护任务周期扫描到期条目并触发 `TIMEOUT` 信号。
- **统一唤醒 `signalTurn(tenantId, signalKey, payload, idempotencyKey)`**：PG 单事务完成幂等校验 → 更新账本 `COMPLETED` → 写入 `result_json` 与 `evidence_refs_json` → 若同批全部必须等待条目均已齐且 Turn 未 `PAUSED` → Turn 置 `QUEUED` 并唤醒任意兼容 Worker。
- **原位 `toolCallId` 回填**：恢复执行时将审批/授权/Hands 结果精确回填至原 `assistant.toolCalls` 对应的 `tool/result` 事件，**彻底移除旧版伪造 `user` 角色 `[系统续跑回执]` 的拼接逻辑**，并保留同一步已完成的并行只读工具结果。

### 2. Brain–Hands 物理分离协议
- **Brain（`apps/agent-worker`）**：负责推理、ToolPlane 10 步治理、账本记账与信号编排。派发长程工具时先落 `WAITING(ASYNC_TOOL_HANDS, executionId)`，**立即释放并发槽与内存**。
- **Hands（独立执行端）**：
  - `apps/desktop-agent`：经 WSS 接收带 `executionId` 的指令，先落本地 SQLite/文件幂等账本并 ACK，执行完毕回传结果触发 `signalTurn()`；支持 Brain 发起 `queryExecution(executionId)`（供 L3 核实）与 `cancelExecution(executionId)`（供 `CANCELLING`）。
  - `apps/job-worker` / `@lingshu/model-runtime` 异步作业 / 外部 Webhook：完成后同样凭 `executionId` 回调 `signalTurn()`。

### 3. 运行中控制面
- **`Steer`（句中纠偏）**：写入 `agent_turns.pending_steers_json`（幂等 `steerId`），Worker 在每个 Step 前与工具批结束后检查消费，注入上下文即时纠偏。
- **`Pause / Resume`**：`Pause` 在最近 Step 边界生效并释放槽位；暂停期间到达的外部 Signal 正常入账，但 Turn 保持 `PAUSED` 直至显式 `Resume`。
- **`Cancel`**：排队中直接 `CANCELLED`；运行中若存在已发往 Hands 的在途写工具，先进入 `CANCELLING` 向 Hands 下发取消并核实终态后再落 `CANCELLED`。

---

## 六、L4：Session 级双轨 SSE 实时流网关

彻底删除旧 `/runs/:runId/stream`（900s 过期 Redis Stream）与 `nextRunId` 串流逻辑，全面升级为 **Session 级双轨 SSE**：

- **统一入口**：`GET /api/v1/merchant/agent/sessions/:sessionId/stream?threadId=<可选>`，重连带标准头 `Last-Event-ID: <seq>`。
- **事实轨道（Committed · PG SSOT）**：
  - 首次进入或 `lastEventSeq - lastSeq > 200` → 下发 1 帧 `snapshot.reset`（当前会话投影 + 活跃 Turn/等待项 + `ThreadState` + `snapshotSeq`），随后继续推送 `seq > snapshotSeq` 的新提交事件；
  - 短暂断线 → 直接从 PG `agent_events` 补读 `seq > lastSeq`，**永不过期，PC/手机/多同事打开同一会话 100% 一致**。
- **预览轨道（Ephemeral · Redis Pub/Sub）**：
  - `text.delta`、`thinking.delta`、`tool.progress` 经 `ls:{tenantId}:agent:session:{sessionId}:live` 实时广播，**不写 PG、断线不补**，重连直接以 PG 已提交完整消息为准。
- **网关防护**：保留进程级 `AgentSseStreamHub` 单 Pub/Sub 连接复用与单实例 1000 连接硬上限（503 保护）。

---

## 七、L5：多员工异步委派、Handoff、观测治理与自进化飞轮

### 1. 多员工协同双模式
- **Session 内主/子 Thread 委派（`delegate_to_agent`）**：
  - 先落 `DELEGATION` 账本再同事务建子 Thread + 子 Turn；硬限制 `depth <= 2`、单次并发 `<= 5`；权限严格收窄（子 Preset 工具 ∩ 租户套餐权益，绝不提权）；
  - `SYNC_WAIT`：父 Turn 挂起 `WAITING(SUBAGENT)` 等全部子任务完工后统一汇总；
  - `ASYNC_DELEGATE`：父 Turn 先回复老板，子 Thread 完工后将「结论 + 产物引用 + `evidenceRefs`」幂等投递回父 Thread——**父空闲则自动唤醒汇总，父在等审批（`WAITING`）或 `PAUSED` 则暂存收件箱，绝不打断审批**。
- **跨会话事件 Handoff**：复用 `@lingshu/shared` 9 态防环 Handoff 契约，获客 Agent 产出《线索交接单》写入目标 Thread 初始 `agent_thread_states` 并创建首轮 Turn，靠 `rootSessionId` + `handoffId` 保持全链路血缘。

### 2. 全链路观测、确定性回放与飞轮
1. **Turn 级实时 `TaskGraph`**：直接由 `agent_turns` / `agent_runs` / `agent_ledger_entries` / 子 `agent_threads` 投影，双端共用（商家端协同任务卡 + 管理端运维排障）。
2. **证据固定（Evidence Pinning）**：`kb_search` 与外部查询工具在 `evidence_refs_json` 固定 `{ sourceType, sourceId, versionOrHash, snippetDigest }`，支撑崩溃重试与管理端 Dry-Run Fork 的确定性复现（可选切换实时重查对比）。
3. **W3C `traceparent` + OTel GenAI 追踪**：贯通 `api → agent-worker → model-runtime → capability-hub → job-worker / desktop-agent`，打标 `tenant_id / session_id / thread_id / turn_id / entry_kind / consumed_credits`。
4. **飞轮只读端口 `SessionDatasetExportPort`**：基于 PG 全量事件、账本与 HITL 改稿 Diff 脱敏导出 Good/Bad Case，零侵入支撑后续自动化 Eval 与 `Session → Skill` 候选提炼。

---

## 八、零技术债清理清单与 4 个演进 Feature 拆解

### 必须彻底删除的旧路径（严禁留双轨垃圾）
- 删除 `session-pg-cos.adapter.ts` 中「COS 读写失败静默降级为空事件流 / 跳过检查点」逻辑（改为纯异步冷备份任务）。
- 删除 `apps/api → apps/agent-worker` 纯 HTTP 推送调度与 Redis 临时 `COALESCE_NEXT` 排队队列（改为 PG 租约拉取 + `agent_turns` 持久队列）。
- 删除 `resume-handler.ts` 中将审批/授权结果伪造成 `user` 角色消息的拼接逻辑（改为统一 `signalTurn()` + 原位 `toolCallId` 回填）。
- 删除 `/runs/:runId/stream` 短命 Redis Stream 网关与前端 `nextRunId` 串流逻辑（改为 Session 级双轨 SSE）。

### 4 个分层交付 Feature 路线（先压实 Runtime，再全面赋能业务）

| 顺位 | Feature 编号与 Slug | 覆盖层级 | 核心交付与验收里程碑 |
|---|---|---|---|
| **1** | **`963-durable-runtime-ledger-and-recovery`** | **L1 + L2** | PG 5 新表 + 2 表升级迁移；统一 Agent 执行账本；租约拉取调度 + `FencingToken`；5 步确定性崩溃接管 + 4 级副作用核实框架；私域防抖/合并 `intakePolicy`；COS 退居异步冷备份；真机模拟 Worker 强杀接管验收 |
| **2** | **`962-durable-wait-signal-and-brain-hands`** | **L3** | 统一 `Wait + Signal + Deadline` 原语与 `job-worker` 统一超时扫表；原位 `toolCallId` 回填恢复；Brain–Hands 异步工具协议（对接 `model_async_jobs` / `job-worker` + 桌面端账本契约）；`Steer / Pause / Resume / CANCELLING` / 排队编辑撤回 + A2UI 异常核实卡契约 |
| **3** | **`961-session-dual-track-sse-and-workbench`** | **L4** | Session 级双轨 SSE 网关（`snapshot.reset` + PG `seq` 永不过期追平 + Redis Pub/Sub 增量预览）；彻底清理旧 `runId` Stream；商家端 `/workbench` 同步升级（多端一致重连、排队编辑撤回、等待态/核实卡原位交互） |
| **4** | **`960-multi-agent-delegation-and-observability`** | **L5** | `delegate_to_agent` 主/子 Thread 同步与异步委派；9 态防环跨会话 Handoff 闭环；Turn `TaskGraph` 双端实时投影；证据固定与确定性 Fork 沙箱；W3C `traceparent` / OTel GenAI 与 `SessionDatasetExportPort` |
