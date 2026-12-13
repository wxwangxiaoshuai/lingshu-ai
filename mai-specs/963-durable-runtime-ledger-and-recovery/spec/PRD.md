# PRD：Durable Agent Runtime 持久内核、Agent 执行账本与崩溃自动接管（L1+L2）

> 状态：已对齐待评审 | 负责人：wangxing | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md`
> 有效需求来源：[BRIEF.md](../BRIEF.md)、[durable-agent-runtime-architecture.md](../context/durable-agent-runtime-architecture.md)、2026-12-13 需求讨论确认

[返回需求简报](../BRIEF.md)

---

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. **状态易丢与静默降级风险**：现有 `session-pg-cos.adapter.ts` 在线读写 COS 归档，当 COS 抖动或超时时会静默降级为空事件流或跳过检查点，存在上下文静默丢失隐患。
  2. **无跨实例崩溃接管**：现有 `apps/api` 通过内网 HTTP 推送派发给单个 `agent-worker`，且排队消息暂存 Redis 临时队列；Worker 进程 OOM/重启或停机转派失败后，`job-worker` 仅将超时 Run 标为 `FAILED`，无法由其他兼容实例从断点自动续跑。
  3. **缺少执行账本与副作用护栏**：现有 `step-loop.ts` 仅在整批工具执行完毕后写检查点，缺少对 LLM 步骤与工具调用的持久账本记录；一旦进程在外部写工具执行期间崩溃，系统无法区分「未发出 / 结果未知 / 已完成未应用」，盲目重试会造成重复调模型、重复扣费或重复外部写操作。
  4. **执行身份混用与私域防抖缺失**：现有模型仅区分 `Session` 与 `Run`，缺少独立于单次执行尝试的持久 `Turn` 与多分支 `Thread` 边界，也缺少统一的私域多消息防抖合并与抗 Compaction 遗忘的结构化业务白板。
- **目标**：
  - 按「零历史兼容包袱、直接做到最新目标态」原则，落地 Durable Agent Runtime v2 的 **L1（持久状态层）+ L2（受理调度与崩溃恢复层）** 底座，使所有 Agent 执行具备强一致持久状态、跨实例自动接管、防脑裂写入与分级副作用安全兜底，为后续 L3（962）、L4（961）、L5（960）奠定唯一事实底座。
- **成功指标**：
  - 在线上下文读取、检查点提交与崩溃恢复 **100% 走 PostgreSQL 16**，COS 抖动对在线对话与恢复的影响为 **0**。
  - 任意 `agent-worker` 实例在 LLM 返回后或工具执行期间被强杀（`SIGKILL`），租约过期（30s）后由另一兼容实例自动接管续跑，**重复调模型次数 = 0、二次预冻结积分次数 = 0、不可逆写工具盲目重放次数 = 0**。
  - 双 Worker 并发竞争同一到期 Turn 或失联旧 Worker 迟到写入时，受 `FOR UPDATE SKIP LOCKED` 与单调 `lease_fencing_token` 拦截，**脑裂脏写次数 = 0**。

---

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 商家端 AI 工作台用户 | 对话执行期间后端 Worker 发生重启、发布或 OOM 崩溃 | 作为商家用户，我希望后台执行节点故障时系统能自动从断点接管续跑，而不是整轮失败要求我重发消息 | FR-01, FR-04, FR-05 |
| US-02 | 私域客服渠道（企微/私信）终端客户与商家 | 客户在 2~6 秒内连续发送多条碎片消息（文本/图片） | 作为使用灵枢私域客服的商家，我希望系统按防抖策略将客户连发消息合并为 1 个 Turn 一次回复，避免碎答和重复扣分 | FR-03 |
| US-03 | 商家老板与授权审批人 | 执行外部写操作（RPA 发布、外部连接器写接口等）瞬间发生节点崩溃 | 作为商家老板，我希望系统绝不盲目重发外部写操作或二次扣费，可查证的自动核实、不可查证的挂起待核实 | FR-05, FR-06 |
| US-04 | 平台业务与工具开发者 | 跨多轮长程任务经历上下文 Compaction | 作为业务模块开发者，我希望在同事务中原子读写结构化 `ThreadState` 白板，避免关键业务进度在摘要压缩后丢失 | FR-02, FR-07 |
| US-05 | 平台运维与审计人员 | 已结束或长期静默的历史会话归档与大对象存储 | 作为平台运维，我希望热状态全量留在 PG 保障可靠，历史静默会话由后台异步冷归档到 COS 且不干扰线上对话 | FR-02, FR-08, CHG-01 |

---

## 3. 总体业务流程

### BF-01：消息受理、持久排队与租约拉取主链路

**参与者与起止**：调用方（`apps/api` 商家端/渠道入口）→ PG 持久层 → `apps/agent-worker`；起于新消息受理请求，止于 Turn 进入终态或等待态。

```mermaid
flowchart LR
    A[接收消息请求] --> B[最前置 985 积分与账户只读预检]
    B -->|余额不足或冻结| B1[立即拒绝 不入队]
    B -->|通过| C[校验 threadId + clientRequestId 幂等]
    C -->|命中已受理| C1[直接返回原 Turn 回执]
    C -->|新请求| D{检查 Thread intakePolicy}
    D -->|SEPARATE_QUEUE 0ms| E1[写入新 QUEUED Turn scheduledAt=now]
    D -->|COALESCE_NEXT 防抖窗口内且未达上限| E2[追加片段至现有 Turn 并顺延 scheduledAt]
    D -->|COALESCE_NEXT 无可合并或达上限| E3[封口旧 Turn 并新建 Turn scheduledAt=now+debounce]
    E1 --> F[发 Redis Pub/Sub 唤醒信号]
    E2 --> F
    E3 --> F
    F --> G[空闲兼容 Worker 执行 PG FOR UPDATE SKIP LOCKED 抢占租约]
    G --> H[递增 lease_fencing_token 并启动 10s 心跳续租]
    H --> I[每步里程碑单事务原子写 Events + Ledger + ThreadState]
    I --> J[Turn 落 COMPLETED / WAITING / FAILED]
```

**流程说明**：入口严守积分只读预检最前置（BR-01）；彻底废除 `apps/api → apps/agent-worker` HTTP 推送与 Redis 排队（CHG-02）；Redis 仅作低延迟唤醒提示，PG `agent_turns` 是唯一调度队列与锁真源，Worker 辅以 2~3s 低频轮询兜底（FR-03、FR-04）。

### BF-02：Worker 崩溃后兼容实例接管与 5 步确定性恢复

**参与者与起止**：任意健康且版本兼容的 `apps/agent-worker` 实例；起于原 Worker 失联且租约 `lease_expires_at < now()`，止于 Turn 无缝续跑、挂起等待或达到重试上限落失败。

```mermaid
flowchart TD
    A[原 Worker 崩溃 租约 30s 过期] --> B[兼容 Worker 抢占过期租约]
    B --> C{retry_count >= max_retries ?}
    C -->|是| C1[标记 Turn FAILED 错误码 TURN_MAX_RETRIES_EXCEEDED]
    C -->|否| D[递增 retry_count 与 fencing_token 新建接管 Run]
    D --> E[步骤1: 从 PG agent_events 投影上下文 + 加载全部账本]
    E --> F[步骤2: 收口已 COMPLETED 未落事件的 LLM/Tool/Wait 账本]
    F --> G[步骤3: 处置在途 DISPATCHED 条目]
    G --> G1{条目类型与 recoveryPolicy}
    G1 -->|LLM_STEP| H1[查 model-runtime 幂等与 Hold: 已成复用 未成重算]
    G1 -->|L1 SAFE_RETRY| H2[自动安全重放]
    G1 -->|L2 IDEMPOTENT_REPLAY| H3[沿用原 executionId 重放或查单 复用原 Hold]
    G1 -->|L3 VERIFY_BEFORE_RETRY| H4[只读查证目标端: 已成取回/运行中等/未收到重发/失联降级L4]
    G1 -->|L4 MANUAL_RECONCILE| H5[标 NEEDS_RECONCILE 保留原 Hold 禁止重发]
    H1 --> I[步骤4: 检查是否存在 WAITING / NEEDS_RECONCILE / 暂停或取消标记]
    H2 --> I
    H3 --> I
    H4 --> I
    H5 --> I
    I -->|存在挂起或待核实| I1[Turn 落 WAITING 释放并发槽]
    I -->|全部收敛| J[步骤5: 从 lastStepSeq + 1 无缝续跑]
```

**流程说明**：失联旧 Worker 若在接管后仍尝试提交任何账本或事件，其携带的旧 `lease_fencing_token` 会被 PG 条件更新直接拒绝，旧 Worker 收到冲突后立即自杀中止（FR-04、FR-05、FR-06）。

---

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 数据库迁移与运行时初始化 | PG 16 数据库（承接 `0020` 之后新建 `0021` 迁移） | 落地五层执行身份模型：升级 `agent_sessions`（新增 `last_event_seq`、`cold_archive_file_id`、`cold_archived_seq`）、升级 `agent_runs`（挂入 `thread_id`、`turn_id`）；新增 `agent_threads`、`agent_turns`、`agent_events`、`agent_ledger_entries`、`agent_thread_states` 五张表。所有表严格落实 `tenant_id`、逻辑外键+索引、`FORCE RLS` 与全表全字段中文 `COMMENT`（BR-02）。 | 新 Schema、迁移脚本与带显式必填 `tenantId` 的仓储方法就绪 | CHG-04, BR-02 |
| FR-02 | Agent 执行推进到任意关键里程碑（LLM 决策落盘、工具派发/完成/失败、Compaction 摘要、白板变更） | 当前 `TenantContext`、`leaseFencingToken`、待写事件/账本/白板变更 | 在单次 `withTenantTransaction` 内原子提交 `agent_events`（会话内严格单调 `seq`）+ `agent_ledger_entries` + `agent_thread_states`（如涉及）+ 同步更新 `agent_sessions.last_event_seq`。单条事件或账本结果的 `payload` 超过大对象阈值时，先上传至 COS（993 文件中心）并在 PG 记录文件引用；若 COS Spill 写入失败，必须显式报错中止该步（BR-07）。 | 三表强一致落库；无部分写入；超阈值大载荷安全外置且失败不静默 | FR-01, FR-07, BR-03, BR-07 |
| FR-03 | 用户或私域渠道向指定 Session/Thread 提交消息 | `sessionId`、可选 `threadId`（缺省路由主 Thread）、消息内容与附件、`clientRequestId` | 1. 最前置执行 985 积分账户只读预检（BR-01）；<br>2. 校验 `(tenantId, threadId, clientRequestId)` 幂等键，重复请求直接返回原 Turn 回执；<br>3. 读取 `agent_threads.intake_policy_json`：工作台默认 `debounceWindowMs=0, maxDebounceMs=0, inFlightPolicy=SEPARATE_QUEUE`（立即落独立 `QUEUED` Turn）；私域客服默认 `debounceWindowMs=2500, maxDebounceMs=6000, inFlightPolicy=COALESCE_NEXT`（窗口内合并消息片段至 `input_segments_json` 并顺延 `scheduled_at`，单 Turn 合并达 10 条片段或 8000 字符上限时立即封口并开启新 Turn，BR-04）；<br>4. 事务提交后发轻量 Redis Pub/Sub 唤醒信号。 | PG 持久落库 `agent_turns`（含 `queue_order`、`scheduled_at`、`input_segments_json`），返回最新目标态受理回执（含 `sessionId`、`threadId`、`turnId`、`status`、`scheduledAt`） | FR-01, CHG-02, BR-01, BR-04 |
| FR-04 | `agent-worker` 空闲收到 Redis 唤醒信号或触发 2~3s 低频兜底轮询 | Worker 标识 `workerId`、本进程支持的 `(agentCode, stateSchemaVersion)` 能力集合、空闲并发槽位 | 执行 PG `SELECT ... FOR UPDATE SKIP LOCKED` 认领可调度 Turn：满足「(`status='QUEUED' AND scheduled_at <= now()`) 或 (`status='RUNNING' AND lease_expires_at < now()`)」、所在 Thread 队首无未终结阻塞 Turn、且兼容当前 Worker 版本。认领时原子写入 `lease_owner`、`lease_expires_at = now() + 30s`、递增 `lease_fencing_token`（接管过期租约时同步检查并递增 `retry_count`）。运行期间每 10s 续租；每次向 PG 写账本/事件均校验 `WHERE id = turnId AND lease_fencing_token = currentToken`，校验失败立即中止当前 Run。 | 同一 Turn 同一时刻仅被 1 个兼容 Worker 持有；失联旧 Worker 迟到写入 100% 被拦截 | FR-01, FR-05, BR-03, BR-05 |
| FR-05 | 兼容 Worker 认领了租约过期的 `RUNNING` Turn | 目标 `turnId`、新递增的 `lease_fencing_token` | 若 `retry_count >= max_retries`（默认 3），直接将 Turn 置 `FAILED`（错误码 `TURN_MAX_RETRIES_EXCEEDED`）并结束；否则新建 `agent_runs` 挂入原 `turnId`，严格按 5 步执行确定性恢复：<br>1. 从 PG `agent_events` 最近一次 `compaction/summary` 的 `coveredUntilSeq` 起重建上下文，加载该 Turn 全部 `agent_ledger_entries`；<br>2. 收口已 `COMPLETED` 但未应用至 `agent_events` 的 `LLM_STEP / TOOL_CALL / WAIT_SIGNAL / DELEGATION` 账本，复用结果并回填 `applied_at_event_seq`；<br>3. 处置 `DISPATCHED` 在途条目：`LLM_STEP` 查 `model-runtime` 幂等键/Hold（已成复用、未成释放/复用重算），`DELEGATION` 查子 Thread 存在性续接或补派，`TOOL_CALL` 按 FR-06 四级矩阵处置；<br>4. 检查是否存在 `WAITING` / `NEEDS_RECONCILE` / `paused_at` / `cancel_requested_at`，命中则落对应状态并释放槽位；<br>5. 全部收敛后从 `lastStepSeq + 1` 无缝续跑。 | 跨实例断点续跑成功，零重复调模型、零二次预冻结、历史已完结步骤不丢失 | FR-02, FR-04, FR-06, BR-05, BR-06 |
| FR-06 | 崩溃恢复遇到 `entry_kind='TOOL_CALL'` 且 `status='DISPATCHED'` 的在途账本，或工具注册声明恢复策略 | 工具注册元信息（`recoveryPolicy`、可选 `verifyHandler`）与账本记录（`id` 即 `executionId`、`billing_hold_id`、`input_hash`） | 工具平面强制每个工具显式声明 4 级 `recoveryPolicy`（缺省不允许静默当作可重试写工具）：<br>- **L1 `SAFE_RETRY`**：只读无副作用工具，自动安全重放；<br>- **L2 `IDEMPOTENT_REPLAY`**：带幂等键异步任务/接口，沿用原 `executionId` 重放或查单，复用原 `billing_hold_id`；<br>- **L3 `VERIFY_BEFORE_RETRY`**：可查证写工具，先调用 `verifyHandler(executionId)` 只读核实（已完成直接取回结果、运行中转 `WAITING`、未收到则安全重发、查证失联超时则降级 L4）；<br>- **L4 `MANUAL_RECONCILE`**：不可逆黑盒写工具，严禁自动重放，账本标 `NEEDS_RECONCILE`，保留原 `billing_hold_id`，Turn 挂起在 `WAITING` 并写入待核实事件。 | 外部写工具零盲目重发，计费 Hold 零重复预冻结，L4 状态在 PG 账本与 Turn 上可精确查询 | FR-05, BR-06 |
| FR-07 | 工具或 Runtime 内部读写跨多轮结构化业务进度 | `tenantId`、`threadId`、`namespace`、`schemaVersion`、`expectedRevision`、`stateJson` | 提供基于 `agent_thread_states` 的强类型读写与 CAS 乐观锁更新能力（唯一键 `(tenant_id, thread_id, namespace)`），支持在单次 `withTenantTransaction` 内与 `agent_events` / `agent_ledger_entries` 原子提交；Revision 冲突返回明确并发冲突错误；Compaction 压缩历史消息时不得清除 `agent_thread_states`。 | 跨轮业务状态抗 Compaction 持久化，支持并发安全更新 | FR-01, FR-02 |
| FR-08 | `apps/job-worker` 周期守护任务触发 | PG 中满足「会话已进入终态（`ARCHIVED` 或无活跃未终结 Turn 且 `last_active_at <= now() - 30m`）且 `last_event_seq > cold_archived_seq`」的会话 | 按批次查询待归档会话，读取 PG `agent_events` 编码为 Session Format v4 `.jsonl.zst`，经 993 文件中心异步上传至 COS，成功后原子推进 `agent_sessions.cold_archive_file_id` 与 `cold_archived_seq`（并标记旧冷备文件待清理）。若 COS 不可用或超时，仅记录结构化告警日志并在下个周期自动重试，绝不修改在线状态或影响在线执行。 | 历史静默会话异步冷归档至 COS，冷热彻底解耦 | FR-01, CHG-01, BR-07 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| CHG-01 | 在线加载会话上下文或保存执行检查点 | `tenantId`、`sessionId`、新事件流 | **原行为**：`session-pg-cos.adapter.ts` 同步读写 COS，COS 读失败静默降级为空事件流、写失败跳过检查点。<br>**本次行为**：彻底删除在线 COS 读写与静默降级逻辑；上下文加载与检查点持久化全部直接面向 PG `agent_events` / `agent_ledger_entries` / `agent_thread_states`；COS 仅服务于 FR-08 纯异步冷备份与 FR-02 大对象 Spill。 | 彻底消除 COS 抖动丢上下文缺陷 | FR-02, FR-08, BR-07 |
| CHG-02 | `apps/api` 受理消息与 `apps/agent-worker` 接收任务 | `POST /api/v1/merchant/agent/sessions/:sessionId/messages` 请求及内部调度链路 | **原行为**：`apps/api` 通过 `agent-worker.client.ts` HTTP 推送派发单次 Run，并发消息塞入 Redis `COALESCE_NEXT` 临时队列，`agent-worker` 停机排空期间通过 HTTP 转派 `nextRunId`。<br>**本次行为**：**不保留任何旧兼容兜底**，彻底删除 HTTP 推送派发、停机 HTTP 转派与 Redis 临时排队队列；`POST /messages` 直接按 FR-03 写入 PG `agent_turns` 并返回新目标态回执（`sessionId`、`threadId`、`turnId`、`status`、`scheduledAt`）；`agent-worker` 全面切换为 FR-04 PG 租约拉取调度。 | 调度面彻底无单点、零双轨历史包袱 | FR-03, FR-04, BR-08 |
| CHG-03 | `apps/job-worker` 定时守护任务巡检异常运行态 | `agent_runs` / `agent_turns` 运行态记录 | **原行为**：`agent-zombie-sweep.ts` 将超时运行中的 `agent_runs` 直接一刀切标为 `FAILED` 结束。<br>**本次行为**：普通租约过期 Turn 交由 FR-04/FR-05 兼容 `agent-worker` 自动抢占接管；守护任务仅对已无对应活跃租约的孤立 `RUNNING` `agent_runs` 记录做观测状态收口（标 `ABORTED`/`FAILED` 并记录原因，不抢杀可接管的 Turn），同时注册 FR-08 COS 异步冷备份守护任务。 | 僵尸 Run 观测数据准确且不干扰崩溃自动接管 | FR-04, FR-05, FR-08 |
| CHG-04 | 执行 `0021` 数据库迁移 | 现有开发/测试库中的 `agent_*` 与 `hitl_approvals` 表数据 | **原行为**：无 `agent_threads`/`agent_turns` 等表。<br>**本次行为**：按「历史数据全部删除」决策，迁移脚本直接清空存量运行时历史表数据（`agent_sessions`、`agent_runs`、`hitl_approvals`），**严格保留**平台/租户资产配置表（`agent_presets`、`agent_preset_versions`、`agent_skills`、`tenant_agent_memories`），再应用五层新表结构与约束。 | 零脏历史包袱，新表结构与非空外键列干净一致 | FR-01, BR-09 |

---

## 5. UI 视觉与交互（按需）

本 Feature（963）为纯后端与 Agent Runtime 内核基础设施升级，不涉及 `packages/ui`、`apps/web-*` 或 `apps/desktop-agent` 的界面与文案改动，本节省略。（商家端 `/workbench` 对接新 Turn/Session 流式契约与异常核实卡交互分别在 962 / 961 交付。）

---

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **逾额预检最前置铁律**：任何消息在落库 `agent_turns` 或合并进防抖窗口前，必须最前置执行 985 积分账户状态（是否冻结）与余额只读预检；校验不通过立即拒绝，严禁先入队空转或等待 Worker 拉取后才报错。 | FR-03 |
| BR-02 | **多租户隔离与数据库铁律**：新增 5 张表及升级的 2 张表必须包含 `tenant_id`、逻辑外键（**严禁 `FOREIGN KEY` / `REFERENCES` DDL**）且逻辑外键列必建索引、启用 `FORCE RLS`、全表全字段中文 `COMMENT`、金额/积分字段全整数；所有 Repository 方法强制显式必填 `tenantId: TenantId`，事务统一走 `withTenantTransaction`（管理端跨租户巡检/归档走 `withPlatformAdminTransaction`）。 | FR-01, FR-02, FR-08 |
| BR-03 | **单调序与防脑裂不变式**：同一 Session 内 `agent_events.seq` 必须严格单调递增且具备唯一约束 `(tenant_id, session_id, seq)`；同一 Turn 每次租约抢占必须原子递增 `lease_fencing_token`，所有运行期账本/事件提交必须携带当前 `lease_fencing_token` 条件校验。 | FR-02, FR-04 |
| BR-04 | **私域防抖合并边界**：`COALESCE_NEXT` 策略下，默认防抖窗口 `2500ms`、最长等待 `6000ms`；单个 Turn 的 `input_segments_json` 最多合并 **10 条片段**或累计 **8000 字符**，触发任一上限立即封口当前 Turn（不再吸收后续消息），新消息自动创建下一个 Turn；每条新消息均需通过 BR-01 预检与幂等校验。 | FR-03 |
| BR-05 | **租约时长与毒丸保护**：租约默认 TTL 为 `30s`，心跳续租间隔 `10s`；同一 Turn 因崩溃被自动接管的 `max_retries` 默认为 `3`，超过上限不再接管，直接置 `FAILED`（错误码 `TURN_MAX_RETRIES_EXCEEDED`）并释放槽位。 | FR-04, FR-05 |
| BR-06 | **4 级副作用与计费 Hold 铁律**：恢复在途 `DISPATCHED` 条目时，L2/L3/L4 严禁二次发起积分预冻结（必须复用原 `billing_hold_id`）；L4（及 L3 查证失联降级为 L4）严禁自动重放，必须将账本置 `NEEDS_RECONCILE`、保留原 `billing_hold_id` 并将 Turn 置 `WAITING`。 | FR-05, FR-06 |
| BR-07 | **冷热存储边界与 Spill 强一致**：在线运行、上下文投影与崩溃恢复严禁依赖 COS 归档读取；COS 异步冷备份失败仅告警重试不影响在线链路；大 Payload 触发 COS Spill 写入失败时必须显式抛错中止当前步骤，严禁静默截断或降级为空。 | FR-02, FR-08, CHG-01 |
| BR-08 | **零兼容包袱清理红线**：963 直接切至目标态，严禁在代码库保留旧 HTTP 推送调度客户端/接口、Redis 临时 `COALESCE_NEXT` 排队队列、旧 `POST /messages` 兼容分支及 `session-pg-cos.adapter.ts` 的 COS 在线静默降级分支。 | CHG-01, CHG-02 |
| BR-09 | **历史数据清理边界**：`0021` 迁移仅清理运行时历史数据（`agent_sessions`、`agent_runs`、`hitl_approvals`），严禁误删平台与租户配置资产（`agent_presets`、`agent_preset_versions`、`agent_skills`、`tenant_agent_memories`）。 | CHG-04 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **崩溃接管时效**：Worker 进程被 `SIGKILL` 后，在 `leaseTTL (30s) + 轮询间隔 (≤3s)` 内由另一兼容 Worker 完成租约接管并启动恢复。 | 本地真机 PG 16 + Redis 7 双 Worker 集成测试（可注入缩短租约配置加速断言，并校验默认常量为 30s/10s） |
| NFR-02 | **高并发抢占零重复**：多个 Worker 并发收到同一唤醒信号或同时扫描到同一到期 Turn 时，PG `FOR UPDATE SKIP LOCKED` 保证至多 1 个 Worker 抢占成功。 | 真机 PG 16 并发竞态集成测试（≥ 5 并发争抢同一 Turn） |
| NFR-03 | **COS 故障隔离**：模拟 COS 服务完全不可用（超时/500），普通在线对话（非大对象 Spill）与崩溃恢复 100% 正常完成，冷备份任务记录告警且不抛出未捕获异常。 | 真机集成测试 + 故障注入 Stub |
| NFR-04 | **测试数据零残留**：所有本地真机 PG 16 + Redis 7 集成测试与验证脚本在 `afterAll`/`finally` 中彻底清理产生的测试租户、会话、Thread、Turn、Event、账本、白板及 Redis Key。 | 测试结束断言零残留 |

---

## 7. 范围与边界（Scope）

- **包含**：
  - L1 持久状态层：五层身份模型 PG Schema 与 `0021` 迁移（FR-01、CHG-04）、三表原子提交与大 Payload COS Spill（FR-02）、`agent_thread_states` CAS 白板（FR-07）、COS 纯异步冷备份任务（FR-08、CHG-01）。
  - L2 受理调度与恢复层：Thread `intakePolicy` 受理与私域防抖合并（FR-03）、Redis 唤醒 + PG 租约拉取 + `FencingToken` 防脑裂（FR-04、CHG-02）、5 步确定性崩溃接管恢复（FR-05）、4 级副作用核实框架（FR-06）、`job-worker` 孤立 Run 观测收口改造（CHG-03）。
  - `@lingshu/shared` 新增 L1+L2 权威枚举、Branded ID（`ThreadId`、`TurnId`、`LedgerEntryId`、`EventId`）与目标态 DTO 契约。
- **不包含**：
  - 统一 `Wait + Signal + Deadline` 唤醒（`signalTurn()`）、原位 `toolCallId` 替换旧 `resume-handler`、Brain–Hands 异步执行协议、`Steer / Pause / Resume / CANCELLING`、排队编辑撤回与 A2UI 异常核实卡契约 → 归属 **Feature 962（L3）**。
  - Session 级双轨 SSE 网关（`snapshot.reset` + PG `seq` 追平 + Redis Pub/Sub 增量预览）、彻底删除 `/runs/:runId/stream` 与商家端 `/workbench` 升级 → 归属 **Feature 961（L4）**。
  - Multi-Agent `delegate_to_agent` 主/子 Thread 委派、跨会话 9 态 Handoff、TaskGraph、证据固定、OTel GenAI 与飞轮导出 → 归属 **Feature 960（L5）**。
- **依赖**：
  - 已交付的 `@lingshu/db`（PG 16 + `FORCE RLS`）、`@lingshu/redis`、`@lingshu/billing` / 985 积分中心（只读预检与 Hold/Commit/Release）、993 通用文件中心（COS Spill 与异步冷归档）、981 `apps/job-worker`（BullMQ 守护任务托管）。

---

## 8. 研发资源（按需）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 权威架构文档 | [durable-agent-runtime-architecture.md](../context/durable-agent-runtime-architecture.md) | L1~L5 顶层表结构、状态机、恢复算法与清理清单真源 | 已核验 |
| RES-02 | 差距分析基线 | [durable-runtime-gap-analysis.md](../context/durable-runtime-gap-analysis.md) | 对照现有源码定位旧债务位置 | 已核验 |
| RES-03 | 现有 Schema 与契约 | `packages/db/src/schema/agent.ts`、`packages/shared/src/agent.ts` | 升级与清理的现有代码基线 | 已核验 |

### 业务枚举与预置数据（按需）

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `AgentThreadStatus` | `ACTIVE` / `COMPLETED` / `ARCHIVED` | 活跃 / 已完成 / 已归档 | 默认 `ACTIVE` |
| `AgentTurnStatus`（8 态） | `QUEUED` / `RUNNING` / `WAITING` / `PAUSED` / `CANCELLING` / `COMPLETED` / `FAILED` / `CANCELLED` | 排队中 / 执行中 / 等待中 / 已暂停 / 取消中 / 已完成 / 已失败 / 已取消 | 受理默认 `QUEUED`；963 完整落库 8 态枚举，其中 `PAUSED`/`CANCELLING` 触发入口在 962 补齐，963 恢复步骤 4 预支持状态识别 |
| `AgentLedgerEntryKind`（5 态） | `LLM_STEP` / `TOOL_CALL` / `WAIT_SIGNAL` / `DELEGATION` / `COMPACTION` | 模型推理步 / 工具调用 / 等待信号 / 子员工委派 / 上下文压缩 | 必填，无默认值 |
| `AgentLedgerEntryStatus`（7 态） | `PLANNED` / `DISPATCHED` / `WAITING` / `COMPLETED` / `FAILED` / `NEEDS_RECONCILE` / `CANCELLED` | 已规划 / 已派发在途 / 等待外部结果 / 已完成 / 已失败 / 待人工核实 / 已取消 | 新建默认 `PLANNED` |
| `ToolRecoveryPolicy`（4 级） | `SAFE_RETRY` / `IDEMPOTENT_REPLAY` / `VERIFY_BEFORE_RETRY` / `MANUAL_RECONCILE` | L1 安全重放 / L2 幂等重放 / L3 先查证后决定 / L4 人工核实 | 所有工具显式声明，写工具严禁缺省落入 `SAFE_RETRY` |
| `ThreadInFlightPolicy`（2 态） | `SEPARATE_QUEUE` / `COALESCE_NEXT` | 独立排队（工作台） / 窗口与运行中合并（私域客服） | 工作台默认 `SEPARATE_QUEUE`（`debounceWindowMs=0`），私域默认 `COALESCE_NEXT`（`2500ms / max 6000ms`） |

---

## 9. 验收标准（Acceptance Criteria）

### AC-01：五层 PG Schema 迁移、RLS 隔离与历史数据清理

**关联**：FR-01, CHG-04, BR-02, BR-09

- **Given**：本地真机 PostgreSQL 16 已执行至 `0020` 迁移，库中存在历史 `agent_sessions`/`agent_runs`/`hitl_approvals` 记录及官方 `agent_presets`/`agent_skills` 数据。
- **When**：执行 `0021` 迁移并以非超管应用角色（`lingshu_app`）运行约束检查与跨租户查询。
- **Then**：
  1. 5 张新表与 2 张升级表全部创建成功，零物理外键（`FOREIGN KEY`/`REFERENCES`），全表全字段具备中文 `COMMENT`，逻辑外键列均建索引，全部启用 `FORCE RLS`；
  2. 存量 `agent_sessions`、`agent_runs`、`hitl_approvals` 已清空，而 `agent_presets`、`agent_preset_versions`、`agent_skills`、`tenant_agent_memories` 数据完整保留；
  3. 租户 A 无法读取或修改租户 B 的 Thread/Turn/Event/Ledger/ThreadState，`pnpm check:constraints`（含 T1/T2 门禁）通过。
- **验证方式**：真机 PG 16 迁移执行 + SQL 元数据断言 + 跨租户隔离集成测试 + `pnpm check:constraints`。

### AC-02：三表单事务原子提交与大 Payload COS Spill 强一致

**关联**：FR-02, FR-07, BR-03, BR-07

- **Given**：活跃 Turn 持有有效 `lease_fencing_token`，执行到某里程碑需同时写 `agent_events`、`agent_ledger_entries`、`agent_thread_states`。
- **When**：① 正常提交；② 事务中途注入数据库异常；③ 单条事件载荷超过 Spill 阈值且 COS 写入正常；④ 超阈值且注入 COS 写入失败。
- **Then**：
  1. 正常提交后三表同时可见，`agent_events.seq` 严格递增且与 `agent_sessions.last_event_seq` 一致；
  2. 异常回滚后三表零部分写入；
  3. 超阈值且 COS 正常时，PG 存 COS 文件引用、原文完整可取回；
  4. 超阈值且 COS 失败时，步骤显式失败并回滚，严禁静默降级为空载荷。
- **验证方式**：真机 PG 16 事务与故障注入集成测试。

### AC-03：工作台独立排队、私域防抖合并与最前置积分预检

**关联**：FR-03, CHG-02, BR-01, BR-04

- **Given**：准备两个 Thread：Thread A 为工作台策略（`0ms + SEPARATE_QUEUE`），Thread B 为私域策略（`2500ms / 6000ms + COALESCE_NEXT`）。
- **When**：
  1. 欠费或冻结租户发送消息；
  2. 同一 `clientRequestId` 并发重发 2 次；
  3. 向 Thread A 连续发送 2 条消息；
  4. 向 Thread B 在 2 秒内连发 3 条消息，以及连续发送超过 10 条（或累计超过 8000 字）消息。
- **Then**：
  1. 欠费/冻结请求被最前置预检立即拒绝，PG `agent_turns` 无新增记录；
  2. 重复 `clientRequestId` 幂等返回同一 `turnId`，不产生重复 Turn；
  3. Thread A 生成 2 个独立 `QUEUED` Turn（按 `queue_order` 顺序执行）；
  4. Thread B 前 3 条合并为 1 个 Turn 的 `input_segments_json` 且 `scheduled_at` 顺延（不超过首条 + 6000ms）；触发 10 条或 8000 字上限后立即封口并开启新 Turn。
- **验证方式**：真机 PG 16 + Redis 7 集成测试。

### AC-04：租约拉取并发抢占与 FencingToken 防脑裂

**关联**：FR-04, CHG-02, BR-03, NFR-02

- **Given**：存在 1 个到期可执行 Turn，同时启动多个兼容 `agent-worker` 争抢。
- **When**：5 个 Worker 并发执行认领；认领成功后模拟原 Worker 卡顿至租约过期，由 Worker B 接管并递增 `lease_fencing_token`，随后原 Worker A 尝试提交迟到的账本/事件写入。
- **Then**：
  1. 初始并发抢占中仅有 1 个 Worker 成功认领该 Turn；
  2. Worker B 接管后，原 Worker A 的迟到写入被 PG `lease_fencing_token` 校验拒绝，Worker A 收到冲突后立即中止本地执行，PG 无脏数据覆盖。
- **验证方式**：真机 PG 16 + Redis 7 并发与脑裂注入集成测试。

### AC-05：Worker 强杀后跨实例 5 步确定性崩溃恢复（零重复调模型）

**关联**：FR-05, BR-05, NFR-01

- **Given**：Worker A 正在执行一个多步 Turn，已完成第 1 步 `LLM_STEP` 并将决策写入 `agent_ledger_entries(COMPLETED)`（尚未写入 `agent_events` 或尚未进入第 2 步）。
- **When**：模拟强杀 Worker A，待租约过期后由兼容 Worker B 自动接管该 Turn。
- **Then**：
  1. Worker B 新建 `agent_runs` 挂入原 `turnId`，`retry_count` 递增 1；
  2. Worker B 直接复用账本中已完成的第 1 步 LLM 决策补写 `agent_events` 并继续第 2 步直至 `COMPLETED`；
  3. 整个 Turn 对 LLM 驱动的真实调用次数未因第 1 步崩溃而重复发生。
- **验证方式**：真机 PG 16 + Redis 7 + Mock LLM 计数器集成测试。

### AC-06：4 级副作用恢复矩阵与计费 Hold 防双扣

**关联**：FR-05, FR-06, BR-06

- **Given**：构造 4 个在途 `TOOL_CALL(status='DISPATCHED')` 崩溃场景，分别绑定 L1 `SAFE_RETRY`、L2 `IDEMPOTENT_REPLAY`、L3 `VERIFY_BEFORE_RETRY`（分别模拟查证「已完成 / 未收到 / 失联超时」）、L4 `MANUAL_RECONCILE`，且均带有初始 `billing_hold_id`。
- **When**：触发兼容 Worker 接管恢复。
- **Then**：
  1. L1 自动安全重放完成；
  2. L2 沿用原 `executionId` 查单/重放，复用原 `billing_hold_id`，积分预冻结调用次数不增加；
  3. L3 先调用 `verifyHandler`：已成直接取回、未收到重发、失联超时降级 L4；
  4. L4（含 L3 降级）严禁调用工具执行，账本准确置 `NEEDS_RECONCILE`，保留原 `billing_hold_id`，Turn 准确挂起为 `WAITING`。
- **验证方式**：真机 PG 16 + Redis 7 集成测试（配合四类工具桩与计费 Hold 计数断言）。

### AC-07：崩溃接管毒丸上限保护

**关联**：FR-05, BR-05

- **Given**：某 Turn 的 `max_retries = 3`，已连续崩溃接管达到上限。
- **When**：租约再次过期触发 Worker 扫描认领。
- **Then**：不再创建新的执行尝试，Turn 直接置为 `FAILED` 且错误码为 `TURN_MAX_RETRIES_EXCEEDED`，并发槽位释放。
- **验证方式**：真机 PG 16 集成测试。

### AC-08：`agent_thread_states` CAS 白板与抗 Compaction 持久化

**关联**：FR-07, FR-02

- **Given**：某 Thread 已写入命名空间 `campaign_plan` 的 `ThreadState`（`revision = 1`）。
- **When**：① 两个并发请求均携带 `expectedRevision = 1` 更新该命名空间；② 该 Thread 触发上下文 Compaction。
- **Then**：① 仅 1 个更新成功并将 `revision` 推进至 `2`，另一个返回乐观锁冲突错误；② Compaction 完成后 `agent_thread_states` 中 `campaign_plan` 数据完整无损。
- **验证方式**：真机 PG 16 并发与 Compaction 集成测试。

### AC-09：COS 纯异步冷备份与在线 COS 故障零影响

**关联**：FR-08, CHG-01, BR-07, NFR-03

- **Given**：存在已静默 ≥ 30 分钟且 `last_event_seq > cold_archived_seq` 的会话。
- **When**：① 注入 COS 不可用故障，执行在线对话与崩溃恢复，并触发冷备份任务；② 恢复 COS 可用，再次触发冷备份任务。
- **Then**：
  1. COS 不可用期间，在线对话（非大对象 Spill）与崩溃恢复 100% 正常完成；冷备份任务记录结构化告警且不破坏 PG 状态；
  2. COS 恢复后，冷备份任务成功上传 Session Format v4 `.jsonl.zst` 并推进 `cold_archive_file_id` 与 `cold_archived_seq`。
- **验证方式**：真机 PG 16 + Redis 7 + COS Stub 故障注入集成测试。

### AC-10：旧路径彻底清理与全仓质量门禁

**关联**：CHG-01, CHG-02, CHG-03, BR-08, NFR-04

- **Given**：963 代码实现完成。
- **When**：静态检索清理项并执行全仓门禁与真机集成测试。
- **Then**：
  1. 代码库中不再存在 `session-pg-cos.adapter.ts` 的 COS 在线静默降级分支、旧 HTTP 推送调度客户端/停机转派逻辑及 Redis 临时 `COALESCE_NEXT` 排队队列；
  2. 受影响包 `typecheck`、`pnpm check:constraints` 及本地真机 PG 16 + Redis 7 集成测试全部通过，且测试数据零残留。
- **验证方式**：静态检查 + `typecheck` + `pnpm check:constraints` + 真机集成测试。

---

## 待确认事项

| 问题/假设 | 来源 | 影响的编号/范围 | 是否阻塞 | 决策人/状态 |
|---|---|---|---|---|
| `agent_events` 与 `agent_ledger_entries` 大 Payload 自动 Spill 到 COS 的精确字节阈值（建议 `64KB`） | `context/_INDEX.md` | FR-02 | 否（技术设计阶段拍板） | 待技术设计定稿 |

---

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-13 | 初版定稿：对齐 963 L1+L2 范围、零兼容直达目标态、历史运行时数据全清、私域防抖上限、崩溃重试上限与 L4 兜底口径 | 全文 |
