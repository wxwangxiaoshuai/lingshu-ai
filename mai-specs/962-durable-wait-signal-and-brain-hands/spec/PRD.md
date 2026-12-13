# PRD：统一 Wait/Signal 挂起唤醒、Brain-Hands 解耦与运行中控制面（L3）

> 状态：已对齐待评审 | 负责人：wangxing | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md`
> 有效需求来源：[BRIEF.md](../BRIEF.md)、[durable-agent-runtime-architecture.md](../context/durable-agent-runtime-architecture.md)、2026-12-13 需求讨论确认

[返回需求简报](../BRIEF.md)

---

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. **挂起分支分散且不可扩展**：现有 HITL 审批与 OAuth 授权各自维护独立的挂起/续跑分支与过期清扫任务（`hitl-approval-expiry.handler.ts`、`capability-auth-expire.handler.ts`），无法统一承载异步长程工具（桌面 RPA、异步 AIGC、外部 Webhook）、子员工委派、人工核实与定时器等 6 类等待场景。
  2. **伪造 `user` 回执污染上下文且丢失并行结果**：现有 `resume-handler.ts` 在审批/授权完成后通过新建 `resumeRun` 并拼接一条伪造 `user` 角色的 `[系统授权续跑回执]` / `[系统审批续跑回执]` 续跑，既破坏了 LLM 标准 `assistant.toolCalls → tool/result(toolCallId)` 对话结构，也会丢失同一步中已完成的并行只读工具结果。
  3. **长程任务占用推理槽与缺少 Brain-Hands 协议**：缺乏 Brain（`agent-worker` 推理控制面）与 Hands（异步作业/桌面端 RPA/外部回调执行面）的物理分离协议，长程异步任务无法在等待期间释放 `agent-worker` 并发槽，也缺乏标准的 `queryExecution`（L3 查证）与 `cancelExecution`（运行中取消）契约。
  4. **L4 异常核实无收口闭环、运行中缺少精细控制面**：963 已在账本中落地 `NEEDS_RECONCILE`，但尚未交付面向授权人的 A2UI「异常核实卡」契约、三态裁决闭环与超时释放 Hold 兜底；同时缺少运行中 `Steer`（句中纠偏）、`Pause / Resume`（暂停/恢复）、在途写工具安全取消（`CANCELLING`）及工作台排队消息编辑/撤回能力。
- **目标**：
  - 承接 Feature 963（L1+L2 底座），按「**零过渡期兼容包袱，直接做到最新目标态**」原则，交付 Durable Agent Runtime v2 **L3** 完整能力：统一 `Wait + Signal + Deadline` 挂起唤醒引擎、原位 `toolCallId` 恢复、Brain–Hands 异步协议、A2UI 异常核实卡契约及运行中控制面，完成后由 Feature 961（L4 双轨 SSE 与工作台升级）直接承接。
- **成功指标**：
  - 六类等待（`HITL_APPROVAL` / `OAUTH_AUTH` / `ASYNC_TOOL_HANDS` / `SUBAGENT` / `MANUAL_RECONCILE` / `TIMER`）**100%** 收口为 `agent_ledger_entries(status='WAITING')` + 统一 `signalTurn()` 单事务唤醒与 `job-worker` 统一 Deadline 扫描；旧 `resume-handler.ts` 伪造消息路径清理率 **100%**。
  - 审批、授权或异步工具唤醒后，结果精确回填至原 `toolCallId` 对应的 `tool/result` 事件，同一步已完成并行只读工具结果保留率 **100%**，重复执行次数 **= 0**。
  - `ASYNC_TOOL_HANDS` 派发落账后立即释放 `agent-worker` 并发槽，长程等待期间推理槽占用 **= 0**。
  - 并发重复回调 `signalTurn()` 100% 幂等；等人工类与 `MANUAL_RECONCILE` 超时到期后未扣减的 `billing_hold_id` 释放率 **100%**，零永久冻结积分。

---

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 商家老板 / 店长 / 授权操作员 | 对话中触发 L2/L3 HITL 审批或连接器 OAuth 授权后完成裁决/授权 | 作为商家授权人，我希望批准审批或完成授权后，原任务直接从中断的工具调用点无缝续跑，保留同一步已查好的数据，不再出现割裂的新对话或重复查数 | FR-01, FR-02, CHG-01 |
| US-02 | 商家运营 / 总管家用户 | AI 派发异步生图/视频生成或桌面端 RPA 发布等长程任务 | 作为商家运营，我希望长程任务在后台异步执行时立即释放系统并发槽，任务完成后自动唤醒总管家汇总结果并推进下一步 | FR-01, FR-04 |
| US-03 | 商家老板 / 授权人 | 外部不可逆写工具执行瞬间节点崩溃或目标端失联（L4 `NEEDS_RECONCILE`） | 作为商家老板，我希望收到清晰的「异常核实卡」，按实际结果选择「确认已生效」「未生效重发」或「放弃并退还冻结积分」；即便忘记处理，超期也会自动放弃并释放冻结积分 | FR-03, FR-05 |
| US-04 | 商家端工作台用户 | AI 正在执行长任务或在排队队列中 | 作为工作台用户，我希望在不打断重来的前提下对当前任务进行「句中纠偏（Steer）」「暂停/继续（Pause/Resume）」或安全「取消（Cancel）」，并对尚未开始的排队消息原位编辑或撤回 | FR-06, CHG-03 |
| US-05 | 私域客服运营 / 客服专员 | 企微/私信客户连续发消息，客服需人工暂停接管或对 AI 纠偏 | 作为私域客服，我希望暂停当前 AI 回复后客户新消息继续安全合并排队不乱序抢跑，且客户外部消息绝不会被当作内部 `Steer` 指令干扰 AI 执行 | FR-06 |
| US-06 | 平台运维与计费系统 | 各类审批、授权、异步任务或异常核实长时间无人响应或上游无回调 | 作为平台运维，我希望由单一后台守护任务统一扫描所有到期等待项并按类型安全收口，彻底杜绝僵尸挂起与积分长期冻结 | FR-03, CHG-02 |

---

## 3. 总体业务流程

### BF-01：统一 Wait/Signal/Deadline 挂起唤醒与原位 `toolCallId` 恢复

**参与者与起止**：`apps/agent-worker`（Brain）↔ PG 账本与事件流 ↔ 信号源（审批/OAuth/Hands/核实/定时器/`job-worker`）；起于工具或运行时触发等待，止于全部必等项收敛后原位恢复或超时收口。

```mermaid
flowchart TD
    A[Step 执行一批 toolCalls] --> B[并行执行可直执只读工具并记账 COMPLETED]
    B --> C[遇到需挂起工具: HITL / OAuth / Async Hands / Subagent / Reconcile / Timer]
    C --> D[单事务写 agent_ledger_entries WAITING + waitKind + signalKey + deadlineAt + 业务单据/A2UI]
    D --> E[Turn 置 WAITING 并立即释放 agent-worker 并发槽与内存]
    E --> F{唤醒来源}
    F -->|外部事件到达| G[调用 signalTurn: 幂等校验 + 账本 COMPLETED + 写 resultJson/evidenceRefs]
    F -->|job-worker 扫到 deadlineAt 到期| H{waitKind 分类}
    H -->|等人工类: HITL/OAuth/Reconcile| H1[同步单据 EXPIRED + 释放未扣 Hold + 确定性终态收口 不调 LLM]
    H -->|等系统类: Hands/Subagent/Timer| G2[调用 signalTurn TIMEOUT 回填错误或定时事件]
    G --> I{同批所有必等账本均已完结 且 Turn 非 PAUSED/CANCELLING?}
    G2 --> I
    I -->|否| I1[保持 WAITING 或 PAUSED 等待剩余信号或 Resume]
    I -->|是| J[同事务将 Turn 置 QUEUED + 发 Redis 唤醒]
    J --> K[任意兼容 Worker 认领 Turn 按原 toolCallId 原位回填 tool/result 保留并行只读结果]
    K --> L[注入暂存 pendingSteers 如有 后继续 StepLoop]
```

**流程说明**：一次 LLM Step 返回多个 `toolCalls` 时，已完成的只读工具结果保留在账本与事件流中；待等待项信号到齐后，按原 `toolCallId` 精确补齐缺失的 `tool/result`（FR-01、FR-02、FR-03），彻底告别伪造 `user` 角色消息（CHG-01）。

### BF-02：Brain–Hands 物理分离异步派发、查证与取消闭环

**参与者与起止**：`apps/agent-worker`（Brain）→ `apps/api` / `@lingshu/model-runtime` / `apps/job-worker`（Hands 调度与回调）→ PG 账本；起于长程异步工具调用，止于结果回传、取消收敛或降级 L4 核实。

```mermaid
flowchart LR
    A[Brain 校验 985 积分预检与工具门禁] --> B[预冻结 billingHoldId 并落账 WAITING ASYNC_TOOL_HANDS executionId]
    B --> C[派发至 Hands: model_async_jobs / 桌面 WSS / 外部异步]
    C --> D[Brain 释放并发槽]
    D --> E{后续事件}
    E -->|Hands 正常完成回调| F[凭 executionId 调用 signalTurn 结算 Hold 并唤醒 Brain]
    E -->|Brain 崩溃接管 L3 查证| G[调用 queryExecution executionId]
    G -->|COMPLETED| F
    G -->|RUNNING| D
    G -->|NOT_FOUND| C
    G -->|UNREACHABLE| H[降级 L4 标 NEEDS_RECONCILE 推异常核实卡]
    E -->|用户发起 Cancel| I[Turn 无状态置 CANCELLING 收紧 deadline_at 30s 并下发 cancelExecution]
    I -->|明确已取消| J[释放 Hold 落 CANCELLED]
    I -->|回报已不可逆完成| K[结算 Hold 记账后落 CANCELLED]
    I -->|失联超 30s 由 Deadline 守护捕获| H
```

**流程说明**：`executionId` 即 `agent_ledger_entries.id`，贯通派发、幂等、L3 查证、运行中取消与计费 Hold 结算全链路（FR-04、FR-05、FR-06）。

### BF-03：运行中控制面与私域 `COALESCE_NEXT` 协作

**参与者与起止**：商家内部操作员（工作台/客服端）或外部私域客户 → `apps/api` → PG `agent_turns` → `apps/agent-worker`。

```mermaid
flowchart TD
    A[控制指令到达] --> B{指令类型}
    B -->|Steer 仅内部操作员| C{Turn 状态}
    C -->|RUNNING 或 WAITING 或 PAUSED| C1[幂等追加至 pending_steers_json 下个 Step 前消费 不提前唤醒 WAITING]
    C -->|CANCELLING 或终态| C2[返回 409 拒绝]
    B -->|Pause| D[写 paused_at Worker 在最近 Step 边界落 PAUSED 释放槽位 期间 Signal 照常入账但不唤醒]
    B -->|Resume| E[清空 paused_at 若无未决 WAITING 则置 QUEUED 唤醒 否则保持 WAITING]
    B -->|排队 Edit PATCH| F{Thread 策略与状态}
    F -->|SEPARATE_QUEUE 且 QUEUED 未认领| F1[原子更新消息正文与附件]
    F -->|COALESCE_NEXT 或已被认领| F2[返回 409 拒绝编辑]
    B -->|排队撤回 DELETE| G{QUEUED 且未认领?}
    G -->|是 工作台与私域均允许| G1[置 CANCELLED 移出调度 不再吸收私域新片段]
    G -->|否| G2[返回 409 引导改走 Cancel]
    B -->|Cancel| H{有在途 Hands 写工具?}
    H -->|否| H1[同步收敛关联 HITL CANCELLED / OAuth EXPIRED 置 Turn CANCELLED 不清除后续队列]
    H -->|是| H2[置 CANCELLING 收紧 deadline_at 30s 走 BF-02 无状态取消核实]
```

**流程说明**：外部私域客户消息永远只走 L2 `COALESCE_NEXT` 合并入队，绝不转化为内部 `Steer`（BR-05）；`Pause` 阻塞队首确保后续已合并的私域 Turn 不抢跑（FR-06）。

---

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 任意执行路径需要挂起等待外部事件（HITL、OAuth、异步 Hands、子员工、人工核实、定时器），或外部信号到达需唤醒 Turn | 挂起：`tenantId`、`turnId`、`stepSeq`、`waitKind`、`signalKey`、`deadlineAt`、可选 `toolCallId`/`billingHoldId`；<br>唤醒：`tenantId`、`signalKey`、`payload`、`idempotencyKey` | 1. **统一挂起**：在单次 `withTenantTransaction` 内写入 `agent_ledger_entries(status='WAITING', waitKind, signalKey, deadlineAt)`（或将既有 `TOOL_CALL` 账本转为 `WAITING`）与配套事件，将 Turn 置 `WAITING` 并释放 `agent-worker` 租约与并发槽；<br>2. **统一唤醒 `signalTurn()`**：在单次 `withTenantTransaction` 内按 `(tenantId, signalKey)` 锁定对应 `WAITING` / `NEEDS_RECONCILE` 账本，并按 `(tenantId, ledgerEntryId, idempotencyKey)` 校验信号幂等（支持 `RETRY` 复用原 `executionId` 后再次合法接收新信号，而非限制同一 `signalKey` 终身只触发一次）→ 更新账本为 `COMPLETED`（或 `FAILED`/`CANCELLED`）并写入 `resultJson` 与 `evidenceRefsJson` → 判定同 Turn 同 `stepSeq` 下是否所有必须等待项均已完结；<br>3. 若全部齐备且 Turn 当前**非 `PAUSED`、非 `CANCELLING`、非终态**，同事务将 Turn 置 `QUEUED`（`scheduled_at = now()`、`lease_owner = NULL`），事务提交后发送 Redis 唤醒通知；若 Turn 处于 `PAUSED`，仅入账不唤醒；若幂等键已处理或账本已非等待态，安全幂等返回。 | 六类等待共用同一套 PG 账本与单事务唤醒引擎，并发重复信号零重复唤醒、零状态竞态，支持 `RETRY` 安全重入 | FR-02, FR-03, BR-01, BR-02, BR-06 |
| FR-02 | `agent-worker` 认领由 `signalTurn()` 唤醒的 `QUEUED` Turn（或执行中途一批多工具中部分工具进入等待后恢复） | Turn 历史 `agent_events`、当前 `stepSeq` 全部 `agent_ledger_entries`（含已完结只读工具与刚收到信号的等待条目） | 1. 识别当前 `stepSeq` 中已 `COMPLETED`（或 `FAILED`）但 `appliedAtEventSeq IS NULL` 的账本条目，按类型精确恢复：<br>   - **工具级 HITL（有 `toolCallId`）**：批准/改稿批准用裁决人签注上下文（`decidedBy`/`decidedByRole`）与最终 `effectiveArgs` 执行工具，结果按原 `toolCallId` 写入 `tool/result` 事件并回填 `appliedAtEventSeq`（若执行期间触发二次挂起如 OAuth/配额/二次 HITL，直接落新 `WAITING` 账本并早退）；拒绝且带原因则回填 `tool/result(ok=false, code='HITL_REJECTED', reason)` 交 LLM 调整方案，无原因则按 971 静默收口策略收敛 Turn；<br>   - **会话准入级 HITL（`agent.temp_hire`，`stepSeq = 0` 且无 `toolCallId`）**：批准后完成临时雇佣扣费授权，标记账本已应用，**直接以本 Turn 原始 `input_segments_json` 进入 Step 1 正常推理（绝不写入孤立 `tool/result`，也无需伪造 `user/message`）**；拒绝则直接将 Turn 确定性收口为终态；<br>   - **OAuth 授权完成 / 拒绝**：授权成功则重新走完整 `executeTool`（含 HITL/计费/执行）并按原 `toolCallId` 回填 `tool/result`；拒绝/取消则回填 `tool/result(ok=false, code='AUTH_DENIED')`；<br>   - **Hands 异步结果 / Reconcile 核实结果 / Subagent / Timer**：按原 `toolCallId` 直接回填 `tool/result`（无 `toolCallId` 的 `TIMER` 写系统定时唤醒事件）并标记 `appliedAtEventSeq`；<br>2. 同一步（`stepSeq`）中在挂起前已完成的并行只读工具结果已落账并回填事件，恢复时**严格保留、绝不重跑**；若同一步 `assistant.toolCalls` 中在挂起项之后仍有尚未执行的剩余工具（如 `[T1 已完, T2 挂起, T3 未执行]`），须在挂起项恢复后一并补齐剩余工具的执行与 `tool/result` 回填，确保该步所有 `toolCallId` 100% 闭合后再进入下一步 LLM 推理；<br>3. 若 `pending_steers_json` 存在待消费纠偏指令，在进入下一次 LLM 推理前合并注入上下文并清空已消费项。 | 对话历史保持严格合法的 `assistant.toolCalls → tool/result(toolCallId)` 结构，准入级审批零 400 mismatch，零伪造 `user` 消息，并行只读工具零重复执行 | FR-01, FR-05, CHG-01, BR-03 |
| FR-03 | `apps/job-worker` 周期守护任务触发（建议每 1 分钟扫描，带分布式非阻塞锁防多实例并发重扫） | PG 中 `agent_ledger_entries` 满足 `status IN ('WAITING', 'NEEDS_RECONCILE') AND deadline_at IS NOT NULL AND deadline_at <= now()` 的到期批次（单批上限 200）；需补轻量迁移将 `idx_agent_ledger_deadline` 部分索引扩展覆盖 `NEEDS_RECONCILE` | 按 `waitKind`（及 `CANCELLING` 取消核实超时）分类执行幂等超时收口（每条独立短事务，单条失败不阻断批次）：<br>1. **等人工类（`HITL_APPROVAL` 默认 24h、`OAUTH_AUTH` 默认 24h、`MANUAL_RECONCILE` 默认 72h）**：同步将关联业务单据（`hitl_approvals` / `capability_auth_requests`）收敛为 `EXPIRED`（如适用）→ 释放未扣减的 `billing_hold_id`（幂等）→ 将账本置 `FAILED`（错误码 `WAIT_TIMEOUT`）→ 写入确定性系统收口事件并将 Turn 直接置终态（**绝不唤醒 LLM 消耗额外推理积分**），记录结构化审计日志；<br>2. **`CANCELLING` 在途 Hands 30s 核实超时**：若所属 Turn 处于 `CANCELLING` 且该 Hands 账本 30s 内未回报终态，L3/L4 写工具账本降级置 `NEEDS_RECONCILE`（刷新 72h 核实 `deadline_at`、保留 Hold）并推送异常核实卡；L1/L2 可安全取消工具直接置 `CANCELLED` 并释放 Hold 收敛 Turn；<br>3. **等系统/异步类（`ASYNC_TOOL_HANDS` 按工具声明默认 15m、`SUBAGENT` 默认 15m）**：调用 `signalTurn()` 投递 `TIMEOUT` 失败结果（如有未决 Hold 且确认未消费则按策略释放或留待核实），原位回填 `tool/result(ok=false, code='WAIT_TIMEOUT')` 并唤醒 Turn 交由 LLM 决定降级或汇报；<br>4. **`TIMER`（按设定唤醒时间）**：调用 `signalTurn()` 投递 `TIMER_FIRED` 正常信号唤醒 Turn 继续执行。 | 六类等待与取消核实超时均由统一守护任务带索引高效收口，等人工类超时零额外 LLM 扣费，未决积分 Hold 100% 自动释放 | FR-01, FR-05, FR-06, CHG-02, BR-04 |
| FR-04 | 长程异步工具被调用、Hands 完成回调、Brain 崩溃 L3 查证或运行中取消 | 工具声明（`executionMode: 'ASYNC_HANDS'`、`recoveryPolicy`、`defaultTimeoutMs`）、`executionId`（即 `ledgerEntry.id`）、Hands 回调载荷 | 1. **统一协议契约（`@lingshu/shared`）**：定义 Brain–Hands 异步执行协议与桌面端 WSS 契约（`hands.dispatch`、`hands.ack`、`hands.result`、`hands.query`、`hands.cancel`）及统一 `HandsExecutionStatus`（`ACCEPTED / RUNNING / COMPLETED / FAILED / CANCELLED / NOT_FOUND`）；<br>2. **真实闭环打通（`model_async_jobs` + `job-worker`）**：接入 `@lingshu/model-runtime` 异步 AIGC/语音作业引擎，工具派发提交作业后立即落 `WAITING(ASYNC_TOOL_HANDS, signalKey='exec:{executionId}')` 释放 `agent-worker` 并发槽；当 `job-worker` 轮询或 Webhook 感知作业终态时，自动调用 `signalTurn()` 回传结果、结算原 `billing_hold_id` 并唤醒 Turn；<br>3. **桌面端 Hands Brain 侧适配器与外部 Webhook 底座**：在 `packages/agent-runtime` 与 `apps/api` 交付 `HandsDispatchPort`（支持派发、L3 `queryExecution(executionId)`、运行中 `cancelExecution(executionId)`）及受控外部 Webhook 回调 `SignalTurnPort`（含租户隔离与签名/幂等校验），供后续桌面端与第三方连接器直接对接。 | Brain 与 Hands 物理分离：异步工具零占推理槽，AIGC 异步作业端到端闭环可用，桌面端与 Webhook 协议底座完备可测 | FR-01, FR-06, BR-02, BR-07 |
| FR-05 | 崩溃恢复遇到 L4 `MANUAL_RECONCILE` 工具、L3 查证目标端失联、或 `CANCELLING` 取消核实超时 30s | 挂起的 `agent_ledger_entries(status='NEEDS_RECONCILE')` 及授权人提交的核实裁决请求 | 1. **A2UI 异常核实卡契约（`@lingshu/shared`）**：在 `lingshu.business` 注册 `manual_reconcile` 业务卡 Schema，严守五类动作契约，在 `A2UI_DIRECT_API_KEYS` 登记 `turn.reconcile_decide`（归属 `DIRECT_API`，不污染 `hitl_approvals` 与渐进授权）；账本进入 `NEEDS_RECONCILE` 时自动写入 72h `deadlineAt` 与 `manual_reconcile` A2UI 卡片事件；<br>2. **核实裁决接口**：新增 `POST /api/v1/merchant/agent/turns/:turnId/reconcile/:entryId`（必填 `idempotencyKey`、`decision: 'CONFIRMED_DONE' | 'RETRY' | 'ABORT'`、可选 `externalRef` / `note`）；<br>3. **权限校验**：仅允许「发起人本人 + 老板/店长（同门店范围）」裁决；若对应工具涉及 `USER_PERSONAL` 个人凭证，则**仅发起人本人**可裁决，越权返回 `403`；<br>4. **三态执行**：<br>   - `CONFIRMED_DONE`：结算原 `billing_hold_id`（幂等），调 `signalTurn()` 原位回填成功结果（附人工核实凭证/备注）并唤醒续跑；<br>   - `RETRY`：复用原 `executionId` 与 `billing_hold_id`（严禁二次预冻结），调 `signalTurn()` 标记重放并唤醒重新执行该工具；<br>   - `ABORT`：幂等释放原 `billing_hold_id`，调 `signalTurn()` 原位回填「人工确认放弃」失败结果交 LLM 收尾（若 Turn 处于 `CANCELLING` 则直接收敛为 `CANCELLED`）；<br>5. 所有裁决写入 `audit_logs` 并记录卡片终态，重复提交返回幂等或 `409`。 | L4 不可逆写工具异常具备完整人机核实闭环，动作契约 100% 合规，计费 Hold 零重复冻结、零悬空 | FR-01, FR-03, FR-06, BR-03, BR-04, BR-08 |
| FR-06 | 商家内部操作员对运行中、等待中、暂停中或排队中的 Turn 发起实时控制指令 | `tenantId`、`turnId`、操作员身份（权限校验）、指令载荷与 `idempotencyKey` | 交付目标态 Turn 控制面接口与内核消费机制（权限：发起人本人 + 老板/店长，私密会话仅本人）：<br>1. **`POST /api/v1/merchant/agent/turns/:turnId/steer`（句中纠偏）**：`RUNNING / WAITING / PAUSED` 态均可幂等追加至 `pending_steers_json`（携带 `steerId`、`text`、`actorUserId`、`createdAt`），`WAITING` 态**不提前唤醒等待项**；Worker 在每个 Step 前与工具批结束后原子消费并注入上下文；`CANCELLING` / 终态返回 `409`；<br>2. **`POST /api/v1/merchant/agent/turns/:turnId/pause`（暂停）**：写入 `paused_at`；`RUNNING` 时 Worker 在最近 Step 边界安全落 `PAUSED` 并释放槽位；`WAITING` 时保留等待账本且标记 `paused_at`（期间外部 Signal 照常入账但不唤醒）；<br>3. **`POST /api/v1/merchant/agent/turns/:turnId/resume`（恢复）**：清空 `paused_at`；若已无未决 `WAITING / NEEDS_RECONCILE` 账本则同事务置 `QUEUED` 唤醒，否则转回 `WAITING` 继续等剩余信号；<br>4. **`POST /api/v1/merchant/agent/turns/:turnId/cancel`（取消）**：<br>   - `QUEUED`：直接置 `CANCELLED`；<br>   - `WAITING(HITL_APPROVAL / OAUTH_AUTH)`（无在途 Hands）：同事务将关联的 `PENDING` 审批单（`hitl_approvals`）置 `CANCELLED`、授权请求（`capability_auth_requests`）置 `EXPIRED`（严格匹配两表各自既有枚举）、释放未扣 Hold、账本置 `CANCELLED` 并落 Turn `CANCELLED`（绝不遗留孤儿待审批单）；<br>   - 存在已派发未终结的 Hands 写工具：无状态落库置 `CANCELLING` + `cancel_requested_at = now()` 并将目标 Hands 账本 `deadline_at` 收紧为 `now() + 30s`（**严禁在 API/Worker 进程内 `setTimeout`**），异步下发 `cancelExecution`；Hands 明确取消则释放 Hold 落 `CANCELLED`，回报已不可逆完成则结算 Hold 记账后落 `CANCELLED`，失联超 30s 则由 FR-03 统一 Deadline 守护任务捕获并将 L3/L4 写工具降级为 `NEEDS_RECONCILE` 推送异常核实卡（待核实后落 `CANCELLED`）；<br>   - 取消当前 Turn **不清除**同 Thread 后续排队 Turn；<br>5. **排队编辑与撤回**：`PATCH /api/v1/merchant/agent/turns/:turnId` 仅允许 `SEPARATE_QUEUE`（工作台）且 `status='QUEUED' AND leaseOwner IS NULL` 的 Turn 修改文本/附件（私域 `COALESCE_NEXT` 或已被认领返回 `409`）；`DELETE /api/v1/merchant/agent/turns/:turnId` 对工作台与私域均允许撤回尚未认领的 `QUEUED` Turn（原子置 `CANCELLED`，且后续私域新消息不再并入已取消 Turn）。 | 运行中任务可控、可纠偏、可暂停、无状态安全取消且无孤儿审批单，工作台排队可改可撤，私域防抖队列与控制面边界清晰不冲突 | FR-01, FR-03, FR-04, FR-05, CHG-03, BR-05, BR-06 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| CHG-01 | HITL 审批裁决（`POST /api/v1/merchant/agent/approvals/:approvalId/decide`）或连接器 OAuth/API Key 授权完成回调 | 审批裁决请求 / OAuth 回调参数 / API Key 提交请求 | **原行为**：写入 `resumePayload`（`HitlResumeContext` / `AuthResumeContext`）新建 `resumeRunId`，由 `resume-handler.ts` 拼接伪造 `user` 角色回执续跑。<br>**本次行为**：**不做任何过渡期接口兼容**，彻底删除 `packages/agent-runtime/src/core/resume-handler.ts` 及旧 `resumeContext` / `authResumeContext` / `resumeRunId` 字段与续跑分支；<br>1. **HITL 裁决**：完整保留 971 既有行内改稿 JSON Schema 校验、980 按渠道 DFA 合规复检、5 次原样批准渐进授权与改稿偏好记忆落库（`preferenceCreatedId`），并与 `signalTurn()` 合并在**同一 PG 事务**内原子提交（杜绝审批单已更新但 Turn 卡死 `WAITING`）；<br>2. **OAuth / API Key 回调**：单 `authRequestId` 精确调用 `signalTurn()` 唤醒对应 Turn（同连接器下其他等待项后续自动复用已落库凭证）；<br>3. 所有相关接口直接返回目标态回执（`turnId`、`turnStatus`、`signalApplied` 及 `preferenceCreatedId` 等业务字段）。 | 零双轨历史包袱，审批/授权与业务单据单事务强一致并入 L3 统一 Signal 体系，为 961 直连扫清障碍 | FR-01, FR-02, BR-01, BR-09 |
| CHG-02 | `apps/job-worker` 周期超时清扫任务调度 | `hitl_approvals` 与 `capability_auth_requests` 超时记录 | **原行为**：`hitl-approval-expiry.handler.ts` 与 `capability-auth-expire.handler.ts` 各自独立扫业务表更新状态，与 `agent_ledger_entries` / `agent_turns` 脱节。<br>**本次行为**：收编为 FR-03 统一 `AGENT_WAIT_DEADLINE_SWEEP` 守护任务主驱动（扫描 `agent_ledger_entries` 到期等待项并同步收敛关联 `hitl_approvals` / `capability_auth_requests` + 释放 Hold + 收口 Turn），彻底消除孤立僵尸 `WAITING` Turn 与双套定时清扫。 | 超时治理单一真源，业务单据、执行账本与计费 Hold 强一致收敛 | FR-03, BR-04 |
| CHG-03 | 客户端发起取消正在执行的任务 | 原 `POST /api/v1/merchant/agent/runs/:runId/cancel` 请求 | **原行为**：按 `runId` 触发内存 AbortController 中断单次 Run，不感知跨实例 Turn 状态与在途 Hands 写工具。<br>**本次行为**：**不做过渡期兼容**，废弃旧按 `runId` 取消接口，统一切换为 FR-06 的 `POST /api/v1/merchant/agent/turns/:turnId/cancel`（跨实例通过 PG `cancel_requested_at` + Redis 信号协同，并执行在途 Hands 30s 取消核实）。 | 取消控制面全量升级为 Turn 级无状态跨实例安全取消 | FR-06, BR-09 |

---

## 5. A2UI 契约与文案规范（按需）

> **边界说明**：本 Feature（962）**不修改 `apps/web-merchant`、`apps/desktop-agent` 与 `packages/ui` 组件实现**（前端工作台渲染与交互升级归属 Feature 961，桌面端本地账本归属后续桌面端 Feature），故本阶段不产出静态 HTML 原型。但 962 在 `@lingshu/shared` 定义 A2UI「异常核实卡（`manual_reconcile`）」与动作契约，须严格遵守 `.agents/skills/lingshu-ui-ux/SKILL.md` 及 `.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md` 的五类动作防漂移、零紫色与去研发化文案规范。

### UI-01：A2UI 异常核实卡契约（`manual_reconcile`，`lingshu.business`）

- **动作归属**：严格归入 `DIRECT_API`，白名单键 `turn.reconcile_decide`，对应 `POST /api/v1/merchant/agent/turns/:turnId/reconcile/:entryId`（不新增第 6 类动作、不扩展 `HITL_DECISION`、不触发渐进授权）。
- **核心 Props 字段**：
  - `entryId`（`aldg_*`，即 `executionId`）、`turnId`（`atrn_*`）、`toolDisplayName`（中文可读工具/动作名称，**严禁裸露英文 `toolName` 或内部表名**）
  - `summary`（中文业务操作摘要，说明原计划执行什么动作、为何需要核实）
  - `heldCreditPoints`（当前暂扣积分整数，可选）
  - `deadlineAt`（ISO-8601，72h 自动放弃兜底时间）
  - `personalOnly`（布尔：若为 `USER_PERSONAL` 凭证则仅发起人可操作）
  - `resolvedState`（可选终态对象：`{ decision: 'CONFIRMED_DONE' | 'RETRY' | 'ABORT' | 'EXPIRED', decidedByName?, decidedAt, note? }`，用于刷新回放原地收敛，严禁刷新后复活按钮）
- **交互约束（供 961 承接）**：单卡单态单操作栏，3 个明确动作按钮：「确认已生效」（可选填备注/外部单号）、「未生效，重新执行」、「放弃本次操作」；裁决成功后原地收敛为单行结果摘要。

---

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **多租户绝对隔离与单事务强一致**：所有 `signalTurn()`、账本更新、控制面读写与超时收口必须显式传入必填 `tenantId: TenantId`（守护任务跨租户扫描使用 `*Platform` + `PlatformTx`，单条业务处置切回租户隔离边界）；`agent_ledger_entries`、`agent_events`、`agent_turns` 与关联业务单据状态更新必须在同一 PG 事务内原子提交。 | FR-01, FR-03, FR-05, FR-06 |
| BR-02 | **计费预检最前置与零二次预冻结**：任何重试（`RETRY`）或异步唤醒延续原工具执行，必须复用原 `agent_ledger_entries.billing_hold_id`，严禁重复调用预冻结；`CONFIRMED_DONE` 幂等结算原 Hold；`ABORT` / 等人工类超时 / 明确取消必须幂等释放原 Hold；985 积分只读预检仍在每轮新推理/工具派发最前置执行。 | FR-02, FR-03, FR-04, FR-05 |
| BR-03 | **A2UI 五类动作防漂移与去研发化**：`manual_reconcile` 卡片仅允许服务端 `lingshu.business` 轨道下发，动作严格登记于 `A2UI_DIRECT_API_KEYS`（`turn.reconcile_decide`）；面向商家的摘要、核实提示与错误文案禁止暴露底层工具英文函数名、数据库表名或堆栈。 | FR-05 |
| BR-04 | **超时分类收口、索引覆盖与资金防冻结**：`HITL_APPROVAL`（24h）、`OAUTH_AUTH`（24h）、`MANUAL_RECONCILE`（72h）超时后直接确定性收敛 Turn 并释放未扣减 Hold，**禁止额外调用 LLM 产生扣费**；`ASYNC_TOOL_HANDS`（默认 15m，可按工具配置）、`SUBAGENT`（默认 15m）与 `TIMER` 超时/到期后通过 `signalTurn()` 唤醒 Turn 由 LLM 处理。数据库需将 `idx_agent_ledger_deadline` 部分索引扩展覆盖 `status IN ('WAITING', 'NEEDS_RECONCILE')`，禁止全表扫描。 | FR-03 |
| BR-05 | **私域 `COALESCE_NEXT` 与控制面信任边界**：外部私域客户消息只走 L2 `COALESCE_NEXT` 合并进入队列，绝不转化为 `Steer`；`PATCH` 排队编辑仅允许 `SEPARATE_QUEUE` 且未认领的 `QUEUED` Turn，对 `COALESCE_NEXT` 返回 `409`；`DELETE` 排队撤回对工作台与私域未认领 `QUEUED` Turn 均开放，撤回置 `CANCELLED` 且不吸收后续新片段。 | FR-06 |
| BR-06 | **`PAUSED` 优先于 Signal 唤醒且阻塞同 Thread 后续队列**：Turn 处于 `PAUSED`（`paused_at IS NOT NULL`）期间，外部 Signal 正常入账更新 `agent_ledger_entries` 为 `COMPLETED`，但严禁将 Turn 置 `QUEUED`；同时队首 `PAUSED` Turn 阻塞同 Thread 后续 `QUEUED` Turn 不被抢占，直至显式 `Resume` 或 `Cancel`。 | FR-01, FR-06 |
| BR-07 | **Brain–Hands 幂等与无状态取消核实上限**：所有 Hands 派发必须携带 `executionId`（即 `agent_ledger_entries.id`）作为全链路幂等键；运行中 `Cancel` 存在在途 Hands 写工具时先无状态落库 `CANCELLING` 并将目标账本 `deadline_at` 收紧为 `now() + 30s`（严禁进程内 `setTimeout`），异步下发 `cancelExecution`；30s 失联超时后由统一 Deadline 守护任务将 L3/L4 写工具降级为 `NEEDS_RECONCILE` 交人工核实，严禁静默丢单或直接退费。 | FR-03, FR-04, FR-06 |
| BR-08 | **核实与控制面权限边界**：Turn 控制面（`Steer / Pause / Resume / Cancel / Edit / Delete`）与 `manual_reconcile` 裁决仅允许「发起人本人 + 老板/店长（同门店范围）」；私密会话（`USER_PERSONAL`）或使用 `USER_PERSONAL` 凭证的工具异常核实，**仅发起人本人**可操作，跨角色/跨门店一律返回 `403`。 | FR-05, FR-06 |
| BR-09 | **零过渡期兼容与旧代码清零**：彻底删除 `resume-handler.ts`、旧 `resumeContext`/`authResumeContext`/`resumeRunId` 续跑逻辑及旧 `/runs/:runId/cancel` 端点；不保留双轨兜底代码，所有相关 API 直接切换至目标态契约（961 紧随承接）。 | CHG-01, CHG-02, CHG-03 |
| BR-10 | **全环境真实中间件与零测试残留**：所有集成验收必须在本地真实 PostgreSQL 16 + Redis 7 运行，严禁新增内存假库替代；测试产生的临时租户、会话、账本、审批单、异步作业及 Redis Key 必须在测试结束后彻底清理。 | FR-01 ~ FR-06 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **唤醒低延迟**：`signalTurn()` 提交事务并发布 Redis 唤醒后，空闲兼容 `agent-worker` 在 500ms 内认领续跑（无 Redis 唤醒时依赖 PG 2.5s 兜底轮询）。 | 本地真机 PG 16 + Redis 7 集成测试测量 |
| NFR-02 | **高并发信号幂等**：对同一 `(tenantId, signalKey)` 并发发起 10 次带相同或不同 `idempotencyKey` 的 `signalTurn()`，账本仅生效 1 次，Turn 仅被唤醒 1 次，无死锁、无重复 `tool/result`。 | 真机 PG 并发 `Promise.all` 集成测试 |
| NFR-03 | **无状态槽位释放**：进入 `WAITING` / `PAUSED` 后，原 `agent-worker` 立即释放内存上下文、并发槽与租约（`lease_owner = NULL`），重启所有 Worker 后由新实例 100% 正常接管唤醒。 | 跨实例模拟重启真机集成测试 |
| NFR-04 | **安全防越权与日志脱敏**：外部 Webhook 回调与控制面接口均校验租户归属与权限；结构化日志携带 `traceId / tenantId / turnId / executionId`，严禁打印凭证、Token 或聊天原文。 | 静态门禁 + 负向越权集成测试 |

---

## 7. 范围与边界（Scope）

- **包含**：
  - 六类 `waitKind` 统一 `WAITING` 账本与 `signalTurn()` 单事务唤醒引擎（FR-01）；
  - 原位 `toolCallId` 精确回填恢复与并行只读工具结果保留，彻底删除 `resume-handler.ts`（FR-02、CHG-01）；
  - `apps/job-worker` 统一 Wait Deadline 守护任务并收编旧 HITL/OAuth 过期任务（FR-03、CHG-02）；
  - Brain–Hands 异步协议契约、真实打通 `@lingshu/model-runtime` `model_async_jobs` 异步回调闭环、Brain 侧桌面端异步/查证/取消适配器与受控 Webhook Signal 底座（FR-04）；
  - A2UI `manual_reconcile` 异常核实卡契约（`@lingshu/shared`）与 `POST /turns/:turnId/reconcile/:entryId` 三态裁决闭环（FR-05）；
  - 运行中控制面（`Steer`、`Pause`、`Resume`、`Cancel/CANCELLING`、排队 `PATCH` 编辑与 `DELETE` 撤回）及与私域 `COALESCE_NEXT` 的边界规则（FR-06、CHG-03）。
- **不包含**：
  - `apps/web-merchant` 页面改动、`packages/ui` 组件实现与 Session 级双轨 SSE 网关（归属紧随其后的 **Feature 961**）；
  - `apps/desktop-agent` Electron 客户端本地 SQLite 幂等账本与 RPA 执行器实现（归属后续桌面端 Feature）；
  - Multi-Agent `delegate_to_agent` 子 Thread 派生本体、跨会话 Handoff 与 TaskGraph（归属 **Feature 960**；962 仅预留 `SUBAGENT` `waitKind` 与 `signalKey` 唤醒协议位）。
- **依赖**：
  - Feature 963（L1+L2 持久表结构、`PgDurableStore`、`TurnPoller`、`turn-recovery.ts`）已交付并验收通过；
  - `@lingshu/model-runtime` `model_async_jobs`（Feature 977）、`@lingshu/capability-hub` OAuth 2.1（Feature 969）、971 HITL 审批表与 985 积分预冻结/释放能力均已就绪。

---

## 8. 研发资源（按需）

### 业务枚举与协议约定

#### 1. 六类 `waitKind`、`signalKey` 与超时策略

| `waitKind` | `signalKey` 格式 | 默认 Deadline | 到期后处理策略 | 关联单据/持仓 |
|---|---|---|---|---|
| `HITL_APPROVAL` | `hitl:{approvalId}` | 24 小时 | 同步 `hitl_approvals=EXPIRED` + 释放 Hold + 确定性终态收口（不调 LLM） | `hitl_approvals` |
| `OAUTH_AUTH` | `auth:{authRequestId}` | 24 小时 | 同步 `capability_auth_requests=EXPIRED` + 释放 Hold + 确定性终态收口（不调 LLM） | `capability_auth_requests` |
| `MANUAL_RECONCILE` | `reconcile:{entryId}` | 72 小时 | 自动按「超时放弃」收口 + 释放原 `billing_hold_id` + 记审计日志（不调 LLM） | `agent_ledger_entries` |
| `ASYNC_TOOL_HANDS` | `exec:{executionId}` | 默认 15 分钟（工具可覆写） | `signalTurn(TIMEOUT)` 回填 `tool/result(ok=false)` 唤醒 LLM | `model_async_jobs` / Hands |
| `SUBAGENT` | `subagent:{delegationId}` | 默认 15 分钟 | `signalTurn(TIMEOUT)` 回填 `tool/result(ok=false)` 唤醒 LLM（960 消费） | 子 `agent_threads` |
| `TIMER` | `timer:{entryId}` | 业务指定唤醒时刻 | `signalTurn(TIMER_FIRED)` 正常唤醒 LLM 继续执行 | 无 |

#### 2. 异常核实裁决枚举（`ReconcileDecision`）

| 枚举值 | 含义 | Hold 处置 | Turn 后续行为 |
|---|---|---|---|
| `CONFIRMED_DONE` | 人工确认外部操作已生效 | 幂等结算原 Hold | 原位回填成功结果并唤醒继续推理 |
| `RETRY` | 人工确认未生效，重新派发 | 复用原 Hold（禁二次预冻结） | 唤醒后沿用原 `executionId` 重放该工具 |
| `ABORT` | 放弃本次操作 | 幂等释放原 Hold | 原位回填放弃结果交 LLM 收尾（若 `CANCELLING` 则直接落 `CANCELLED`） |

#### 3. 新增/升级控制面与核实 API 清单（`apps/api`）

| 方法与路径 | 用途 | 核心状态约束 |
|---|---|---|
| `POST /api/v1/merchant/agent/turns/:turnId/steer` | 句中纠偏 | `RUNNING / WAITING / PAUSED` 允许；`CANCELLING`/终态返 `409` |
| `POST /api/v1/merchant/agent/turns/:turnId/pause` | 暂停执行 | `QUEUED / RUNNING / WAITING` 允许；已 `PAUSED` 幂等返回；`CANCELLING`/终态返 `409` |
| `POST /api/v1/merchant/agent/turns/:turnId/resume` | 恢复执行 | `PAUSED` 允许；非 `PAUSED` 幂等或返 `409` |
| `POST /api/v1/merchant/agent/turns/:turnId/cancel` | 取消任务 | `QUEUED` 直落 `CANCELLED`；有在途 Hands 进 `CANCELLING` 30s 无状态核实；已 `CANCELLING / CANCELLED` 幂等返回；`COMPLETED / FAILED` 返 `409` |
| `PATCH /api/v1/merchant/agent/turns/:turnId` | 编辑排队消息 | 仅 `SEPARATE_QUEUE` 且 `QUEUED` 未认领允许；私域或已认领返 `409` |
| `DELETE /api/v1/merchant/agent/turns/:turnId` | 撤回排队消息 | 工作台与私域未认领 `QUEUED` 均允许；已认领返 `409` |
| `POST /api/v1/merchant/agent/turns/:turnId/reconcile/:entryId` | L4 异常核实裁决 | 仅 `NEEDS_RECONCILE` 允许；幂等重放或已终态返 `409` |

### 最终文案（供服务端下发事件与 A2UI 卡片使用，去研发化）

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | `manual_reconcile` 卡片标题 | 需要你核实一次未确认的操作 | 固定文案 |
| COPY-02 | `manual_reconcile` 卡片摘要 | 执行「{toolDisplayName}」时服务短暂中断，系统无法确认外部是否已生效。为避免重复执行或误扣积分，请核实后选择处理方式。 | `{toolDisplayName}` 为中文可读名称 |
| COPY-03 | `manual_reconcile` 三个动作按钮 | `确认已生效` / `未生效，重新执行` / `放弃本次操作` | 固定文案 |
| COPY-04 | `HITL_APPROVAL` / `OAUTH_AUTH` 超时收口提示 | 等待确认已超过 24 小时，本次任务已自动结束，未产生的积分冻结已退回。 | 固定文案 |
| COPY-05 | `MANUAL_RECONCILE` 72h 超时收口提示 | 异常核实已超过 72 小时未处理，系统已自动放弃该操作并退回暂扣积分。 | 固定文案 |

---

## 9. 验收标准（Acceptance Criteria）

### AC-01：HITL 审批与 OAuth 授权原位 `toolCallId` 恢复及并行工具结果保留

**关联**：FR-01, FR-02, CHG-01, BR-01

- **Given**：LLM 在单步返回 2 个并行 `toolCalls`（只读工具 A `call_ro_1` + 需 L2 HITL 审批的写工具 B `call_wr_2`），工具 A 执行成功落账，工具 B 触发审批挂起（Turn 落 `WAITING`，Worker 释放槽位）。
- **When**：授权人调用 `POST /approvals/:id/decide` 批准（含行内改稿参数），触发 `signalTurn()` 唤醒任意兼容 Worker。
- **Then**：
  1. 响应直接返回新目标态 `turnId` / `turnStatus`（无 `resumeRunId`），且 971 改稿合规复检、渐进授权、偏好记忆落库与 `signalTurn()` 在单事务内原子生效；
  2. 工具 A `call_ro_1` 绝不重复执行，原结果保留；
  3. 工具 B 按改稿后参数执行，并将结果原位写入 `tool/result(toolCallId='call_wr_2')`；
  4. 另验证 `agent.temp_hire`（`stepSeq = 0`，无 `toolCallId`）批准后直接以原 Turn 输入进入 Step 1 推理、不产生孤立 `tool/result`；
  5. `agent_events` 中**不存在**任何伪造的 `user/message` `[系统*续跑回执]`，且 `resume-handler.ts` 已从代码库彻底移除。
- **验证方式**：真机 PG 16 + Redis 7 集成测试 + 静态检查 `resume-handler.ts` 不存在。

### AC-02：统一 `signalTurn()` 并发幂等与多等待项全齐唤醒

**关联**：FR-01, NFR-02, NFR-03

- **Given**：某 Turn 在同一步挂起了 2 个独立等待项（如 `exec:1` 与 `exec:2`），Turn 状态为 `WAITING`。
- **When**：
  1. 先对 `exec:1` 并发发起 10 次 `signalTurn()`；
  2. 再对 `exec:2` 发起 `signalTurn()`。
- **Then**：
  1. `exec:1` 仅生效 1 次，且因 `exec:2` 仍为 `WAITING`，Turn 保持 `WAITING` 不提前唤醒；
  2. `exec:2` 到达后，同事务将 Turn 置 `QUEUED` 并唤醒 Worker，最终仅生成 1 份 `exec:1` 与 1 份 `exec:2` 的 `tool/result`。
- **验证方式**：真机 PG 并发集成测试。

### AC-03：Brain–Hands 异步 AIGC 作业真实闭环与槽位释放

**关联**：FR-04, BR-02, BR-07, NFR-03

- **Given**：Agent 调用接入 `model_async_jobs` 的异步生图/语音工具，预冻结 `billingHoldId`。
- **When**：工具提交异步作业后，账本落 `WAITING(ASYNC_TOOL_HANDS, signalKey='exec:{executionId}')`；随后模拟 `job-worker` 轮询/回调感知作业完成并触发 `signalTurn()`。
- **Then**：
  1. 提交作业后原 `agent-worker` 立即释放 `lease_owner` 与并发槽；
  2. 作业完成回调后，同一 `billingHoldId` 幂等结算（零二次预冻结），Turn 被唤醒并在另一 Worker 实例上按原 `toolCallId` 原位回填结果继续汇报。
- **验证方式**：真机 PG 16 + Redis 7 全链路集成测试（含双 Worker 实例接管）。

### AC-04：统一 Deadline 守护任务分类超时收口与积分释放

**关联**：FR-03, CHG-02, BR-04

- **Given**：PG 中同时存在 4 条已过期等待账本：`HITL_APPROVAL`（>24h，含未扣 Hold）、`OAUTH_AUTH`（>24h）、`MANUAL_RECONCILE`（>72h，含未扣 Hold）、`ASYNC_TOOL_HANDS`（>15m）。
- **When**：执行 `job-worker` 统一 `AGENT_WAIT_DEADLINE_SWEEP` 守护任务。
- **Then**：
  1. `HITL_APPROVAL`、`OAUTH_AUTH`、`MANUAL_RECONCILE` 对应业务单据同步为 `EXPIRED`（如适用），未扣 Hold 100% 释放，Turn 直接确定性收敛终态，**调用 LLM 次数 = 0**；
  2. `ASYNC_TOOL_HANDS` 通过 `signalTurn(TIMEOUT)` 原位回填超时错误并唤醒 Turn 由 LLM 处理；
  3. 重复执行守护任务幂等无副作用。
- **验证方式**：真机 PG 16 + Redis 7 集成测试。

### AC-05：L4 异常核实卡契约合规与三态裁决闭环（含权限校验）

**关联**：FR-05, BR-02, BR-03, BR-08

- **Given**：某 L4 写工具在 `DISPATCHED` 阶段崩溃被接管标为 `NEEDS_RECONCILE`，携带 `billingHoldId` 并生成 `manual_reconcile` A2UI 卡片（动作键 `turn.reconcile_decide`）。
- **When**：分别验证：无权同事调用裁决、`USER_PERSONAL` 凭证由店长代核实、授权人依次在 3 个场景下选择 `CONFIRMED_DONE`、`RETRY`、`ABORT`。
- **Then**：
  1. 无权同事与非本人代核实 `USER_PERSONAL` 均返回 `403`；
  2. `CONFIRMED_DONE` 结算原 Hold 并原位回填成功结果唤醒续跑；
  3. `RETRY` 复用原 `executionId` 与原 `billingHoldId` 重放（零二次预冻结）；
  4. `ABORT` 释放原 Hold 并回填放弃结果；
  5. `pnpm check:constraints` 全部通过（五类动作契约零越界）。
- **验证方式**：真机 PG 16 + Redis 7 集成测试 + `pnpm check:constraints`。

### AC-06：`Steer` 句中纠偏与 `Pause / Resume` 协同（含 `WAITING` 与私域合并隔离）

**关联**：FR-06, BR-05, BR-06

- **Given**：
  - 场景 A：工作台 Turn 处于 `RUNNING` 或 `WAITING`；
  - 场景 B：私域 `COALESCE_NEXT` Thread 的队首 Turn 处于 `RUNNING`，客户连发 3 条新消息。
- **When**：
  1. 场景 A 中操作员发送 `Steer`；Turn 处于 `WAITING` 时验证不提前唤醒，待外部 Signal 到达后再进入下一 Step；
  2. 场景 A 中操作员调用 `Pause`，期间到达外部 Signal，随后调用 `Resume`；
  3. 场景 B 中客服调用 `Pause`，期间客户继续发消息。
- **Then**：
  1. `WAITING` 态收到 `Steer` 仅暂存不提前唤醒，Signal 到达唤醒后在下一 Step 前注入上下文并清空已消费项；
  2. `PAUSED` 期间到达的 Signal 正常将账本置 `COMPLETED`，但 Turn 保持 `PAUSED` 直至 `Resume` 才置 `QUEUED` 唤醒；
  3. 场景 B 中外部客户消息全部走 `COALESCE_NEXT` 合并至队尾 `QUEUED` Turn，**绝不写入 `pending_steers_json`**，且在队首 `PAUSED` 期间后续合并 Turn 绝不抢跑。
- **验证方式**：真机 PG 16 + Redis 7 集成测试。

### AC-07：工作台与私域排队消息编辑/撤回边界

**关联**：FR-06, BR-05

- **Given**：工作台（`SEPARATE_QUEUE`）和私域（`COALESCE_NEXT`）各有一条未认领的 `QUEUED` Turn，以及一条已被 Worker 认领为 `RUNNING` 的 Turn。
- **When**：分别发起 `PATCH`（编辑）与 `DELETE`（撤回）。
- **Then**：
  1. 工作台未认领 `QUEUED` Turn `PATCH` 修改文本/附件成功、`DELETE` 撤回置 `CANCELLED` 成功；
  2. 私域 `COALESCE_NEXT` `QUEUED` Turn 调用 `PATCH` 返回 `409`（禁止篡改客户原文），调用 `DELETE` 撤回置 `CANCELLED` 成功且后续新客户消息开启新 Turn 不并入已取消 Turn；
  3. 已被认领的 `RUNNING` Turn 调用 `PATCH` 或 `DELETE` 均返回 `409`。
- **验证方式**：真机 PG 16 + Redis 7 集成测试。

### AC-08：`Cancel` 在途 Hands 写工具 30s 核实与三分支收口

**关联**：FR-04, FR-06, CHG-03, BR-07

- **Given**：
  - 场景 A：Turn 正在等待已派发至 Hands 的 L3/L4 写工具（`WAITING(ASYNC_TOOL_HANDS)`），且同 Thread 队尾另有 1 条排队中的 `QUEUED` Turn；
  - 场景 B：Turn 正在等待 HITL 审批（`WAITING(HITL_APPROVAL)`），关联 1 条 `PENDING` `hitl_approvals` 审批单。
- **When**：授权人分别对场景 A（模拟 Hands 回报「已取消」「已不可逆完成」「失联超过 30s」）与场景 B 调用 `POST /turns/:turnId/cancel`。
- **Then**：
  1. 场景 A 中 Turn 无状态落库 `CANCELLING` 并将 Hands 账本 `deadline_at` 收紧至 `now() + 30s`，异步下发 `cancelExecution(executionId)`；
  2. 回报「已取消」→ 释放 Hold，Turn 落 `CANCELLED`；
  3. 回报「已不可逆完成」→ 结算 Hold 并记录结果，Turn 落 `CANCELLED`；
  4. 失联超 30s → 由统一 Deadline 守护任务捕获，账本降级标 `NEEDS_RECONCILE`（刷新 72h 核实期、保留 Hold）并推送异常核实卡，待人工核实后收口；
  5. 场景 B 中同事务将关联 `hitl_approvals` 置 `CANCELLED`（若为 OAuth 则将 `capability_auth_requests` 置 `EXPIRED`）并释放未扣 Hold，审批中心无孤儿待审批单；
  6. 上述任何分支均**不删除**同 Thread 队尾排队中的 `QUEUED` Turn。
- **验证方式**：真机 PG 16 + Redis 7 集成测试（Mock Hands 端三分支覆盖）。

---

## 待确认事项

无（2026-12-13 需求讨论已全部对齐拍板）。

---

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-13 | 初版定稿（基于 Durable Agent Runtime v2 L3 架构基准与 2026-12-13 需求讨论确认） | FR-01~FR-06, CHG-01~CHG-03, BR-01~BR-10, AC-01~AC-08 |
| 2026-12-13 | 依据代码对照审查（RV-01~RV-06）修订：修正 `aldg_*`/`atrn_*` 前缀、补齐 `NEEDS_RECONCILE` 索引扩展要求、区分 `agent.temp_hire` 准入级 HITL、补齐取消审批/授权单联动与审批单事务原子性、明确 `CANCELLING` 30s 无状态 Deadline 机制与 `RETRY` 信号幂等口径 | FR-01~FR-03, FR-06, CHG-01, UI-01, BR-04, BR-07, AC-01, AC-08 |
| 2026-12-13 | 依据二轮审查（R2-01~R2-04）修订：分表精确对齐 `hitl_approvals=CANCELLED` / `capability_auth_requests=EXPIRED`、补齐同一步挂起项之后未执行剩余工具的闭合规则、补齐 `Pause`/`Cancel` 幂等与边界态语义、同步 BF-02/BF-03 流程图 | BF-02, BF-03, FR-02, FR-06, §8 API 清单, AC-08 |
