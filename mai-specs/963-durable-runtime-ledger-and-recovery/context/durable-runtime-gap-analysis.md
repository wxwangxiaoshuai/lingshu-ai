# 灵枢 Agent Runtime 对标 Durable Runtime 深度查缺补漏分析

> 参考文章：《为什么 Durable Runtime 正在成为 Agent 运行基础设施？》（AgentScope Durable，2026-12，来源 `https://mp.weixin.qq.com/s/_gCPCTrJRNLpJLKXXeVrHg`）
> 对照基线：`packages/agent-runtime`、`apps/agent-worker`（已交付 Feature 972 / 971 / 969 / 966 / 964）

---

## 一、 现状盘点：灵枢 Agent Runtime 已具备的扎实底座

1. **无状态多进程部署与流式网关**：`apps/api`（控制面 + `AgentSseStreamHub` + `Last-Event-ID`）与 `apps/agent-worker`（推理执行面）物理分离，通过 Redis Stream 转发实时帧。
2. **完整的 ToolPlane 10 步治理与动态能力挂载**：985 逾额预检最前置、L0~L3 分级 HITL、OAuth 2.1 挂起授权、980 合规双通道输出、`connector_load`/`skill_load` 按需挂载。
3. **初步的检查点归档与回放能力**：`session-pg-cos`（Redis 写锁 + PG 乐观版本 + COS Zstd Session Format v4 归档）、COS 脱敏时间轴回放、Dry-Run Fork 沙箱复现。
4. **并发与成本护栏**：`HarnessGuardTracker` 四重熔断（步数/时长/单轮积分/工具死循环）、Redis 并发槽位与租户/Preset 熔断、`ADMIN_KILLED` 强杀、`COALESCE_NEXT` 排队合并。

---

## 二、 深度查缺补漏：7 大核心差距与升级方向

### 差距 1：五层执行模型缺失（Session / Run 混用 Turn 语义）
- **现状证据**：`apps/agent-worker/src/run-scheduler.ts` 与 `packages/agent-runtime/src/core/engine.ts` 仅区分 `agent_sessions` 与 `agent_runs`。每次 HITL 恢复、OAuth 恢复或 `COALESCE_NEXT` 都会创建全新的 `runId`（依赖 `resumedFromApprovalId` 与 SSE `nextRunId` 串接）。
- **对标 Durable Runtime**：引入 **Session → Thread → Turn → Run → Step** 五层模型：
  - **Turn** 代表一次被持久受理的完整用户任务（`turnId` 在崩溃、审批等待、长程工具等待、跨端重连全周期内保持不变）；
  - **Run** 只是该 Turn 的一次执行尝试（崩溃接管或唤醒恢复时新建 `runId` 挂在同一 `turnId` 下）；
  - **Thread** 支持同一 Session 内主 Thread（AI 总管家）与多个子 Thread（数字员工）并行推进并共享统一会话事件线。
- **业务价值**：前端与多端（Web/桌面/企微）只需追踪稳定 `turnId`，不再追逐碎片化的 `nextRunId`；天然支撑 Multi-Agent 异步委派与客户端跨端一致视图。

### 差距 2：崩溃恢复停留在「僵尸清理」，缺少「跨实例自动接管」与「工具执行账本」
- **现状证据**：
  1. `apps/api` 通过内网 HTTP 推送派发给单个 `agent-worker`；Worker OOM/重启后，`job-worker` 仅将超时僵尸 Run 标为 `FAILED`，**不会由其他兼容实例自动认领并从最近检查点续跑**。
  2. `packages/agent-runtime/src/core/step-loop.ts:191-206` 仅在整批工具执行完毕后才写一次 COS 检查点，且缺少 `tool_executions` 账本（`callId` / `executionId` / `origin(runId, step)` / `appliedAt` / `sideEffectPolicy`）。若在调用外部写工具后崩溃，无法区分「未发出 / 发出结果未知需核实 / 已完成未应用」。
  3. `packages/agent-runtime/src/adapters/session-pg-cos.adapter.ts:66-93, 166-179` 在 COS 读写失败时会**静默降级为空事件流或跳过归档**，存在静默丢上下文风险。
  4. `apps/agent-worker/src/run-scheduler.ts:260-296` 优雅停机期间依赖 HTTP 转派 `nextRunId`，转派失败即标 `AGENT_WORKER_UNAVAILABLE`。
- **升级方向**：
  - **PG 事务级热状态 + COS 冷归档分层**：将活跃 Turn/Step/ToolExecution 账本与近期事件（WAL）落盘 PG（强一致、可事务原子提交），COS 退居异步冷归档与大 Payload Spill 存储，根治 COS 抖动丢状态问题。
  - **租约拉取式调度（Pull + Lease）**：`agent-worker` 结合通知与 PG 租约认领 `READY` Turn；原实例宕机且租约到期后，任意兼容实例（校验 `agentCode` + `presetVersion` + `stateVersion`）自动续跑，无需用户重发“继续”。
  - **幂等与外部副作用核实协议**：所有工具声明 `idempotencyMode`（`SAFE_RETRY` / `VERIFY_BEFORE_RETRY` / `MANUAL_RECONCILE`），崩溃恢复时对结果不确定的写工具走核实/人工确认，严禁盲目重放造成重复群发或重复扣费。

### 差距 3：长程异步工具与 Brain–Hands 未解耦（阻塞推理槽位）
- **现状证据**：`packages/agent-runtime/src/core/step-loop-tools.ts:235` 同步 `await deps.toolPlane.executeTool(...)` 占用 `agent-worker` 内存、会话写锁与并发槽。未来接入**桌面端多平台 RPA 发布（5~20 分钟）、异步 AIGC 视频生成（`model_async_jobs`）、批量 GEO 探针、AI 外呼批次或外部 Webhook 回调**时，同步等待必然触发超时或耗尽并发槽。
- **升级方向（统一 Durable Wait / Signal 机制）**：
  - 将现有的 `HITL_SUSPENDED`、`AUTH_SUSPENDED` 与新增的 `TOOL_SUSPENDED`（异步长程工具 / 桌面端 Hands 回调）、`SUBAGENT_SUSPENDED`、`TIMER_WAITING` 抽象为**同一套 Durable Wait/Signal 原语**（`waitKind` + `signalKey` + `deadlineAt` + `checkpoint`）。
  - **Brain–Hands 分离**：`agent-worker`（Brain）落盘 `tool_executions(executionId, WAITING)` 后立即释放并发槽；`desktop-agent`（WSS Hands）、`job-worker`（BullMQ Hands）或 `model-runtime` 异步作业完成后，凭 `executionId` 回传结果并发送 Signal，唤醒任意兼容 Brain 实例继续推理。
  - 支持多阶段可恢复工具（类 `DurableTool` 的 `phase + await(signalKey, deadline)`），适配「提交任务 → 等待回执 → 核对验收」类业务工具。

### 差距 4：HITL 与人机运行中控制面可深化
- **现状证据**：
  1. `packages/agent-runtime/src/core/resume-handler.ts:205-218` 在审批通过后，把工具执行结果拼成 `[系统续跑回执]` 作为 **`user` 角色消息**追加，而非通过 `toolCallId` 精确回填到原 `assistant.toolCalls` 对应的 `tool/result`（且 `step-loop-tools.ts:139-168` 将同一步剩余工具直接 `DEFERRED_BY_HITL` 丢弃）。
  2. 缺少运行中 **Steer（句中补充指令）** 与 **Queue 管理（排队的后续 Turn 编辑/撤回）**：当前 `COALESCE_NEXT` 只能等整轮 Run 结束才能生效，且不支持撤回/修改已排队请求。
  3. 缺少显式 **Pause / Resume** 与 **CANCELLING 核实态**：取消时直接 `AbortController.abort()`，未追踪已派发给桌面端/外部系统的工具是否真正中止。
- **升级方向**：
  - **原位 Tool Result 绑定**：恢复时将审批结果/工具结果精确关联原 `callId`（记录 `appliedAt`），保持 LLM 对话上下文语义干净且可复用同一步已完成的并行只读工具结果。
  - **区分 `Steer` 与 `Queue`**：在 Step 边界检查并注入 `Steer` 指令（让用户可随时纠正运行中的多步调研方向）；独立后续请求进入 PG 持久 Turn 队列，开始前允许编辑与撤回。
  - **补齐 `PAUSED` 与 `CANCELLING` 状态**：暂停后即便外部回调/审批到达也保持等待直至用户显式恢复；取消已发出外部写工具的 Turn 时进入 `CANCELLING`，确认 Hands 停止或已生效后再落终态。

### 差距 5：缺少显式事务级应用状态（`ThreadState`）
- **现状证据**：跨多轮的业务上下文（如当前营销战役排期 ID、已选定的发布平台矩阵、合同审查修订版本）仅隐式存在对话文本中，一旦触发两级 Compaction 极易丢失或需要 LLM 反复从摘要猜测。
- **升级方向**：引入强类型、版本化、带乐观 Revision CAS 的 **`ThreadState`**（按 `threadId + namespace` 存入 PG），允许工具或业务层在**同一数据库事务**中原子提交「工具阶段进度 + 等待信号 + 业务状态」，既防 Compaction 遗忘，也让前端/工作台直接读取结构化进度。

### 差距 6：多 Agent 异步委派与 Handoff 尚未在 Runtime 层闭环
- **现状证据**：`agent_sessions` 已为 W2-6 预留 `parentSessionId` / `rootSessionId`，但缺少父子 Thread 委派协议、子任务结果投递队列、父 Thread 处于 HITL 等待时的通知暂存与去重机制。
- **升级方向**：在 Durable Runtime 层内建 **Delegation 协议**：
  - 支持同步等待（父 Turn `WAITING_SUBAGENT`）与异步委派（父 Turn 先答复用户，子 Thread 在后台运行，完成后以幂等通知唤醒父 Thread 汇总）；
  - 兼容**事件驱动业务 Handoff**（如获客 Agent 产出标准化《线索交接单》→ 触发 `lead/captured` → 路由至私域销售 Thread），全链路保留 `rootSessionId` / `delegationId` 谱系。

### 差距 7：观测、回放确定性与治理飞轮的深层升级
- **现状证据**：已有 `agent_runs` 四维指标、COS 脱敏时间轴回放、Dry-Run Fork 与 Redis 熔断，但仍缺深层生产可观测与自进化基础设施。
- **升级方向**：
  1. **Turn 级 `TaskGraph`（任务执行图）**：统一暴露 Turn → Runs → Steps → LLM Calls → Tool Executions → Child Threads → 阻塞原因（等谁审批/等哪个桌面端/等哪个子员工），供商家端进度卡与管理端排障直查。
  2. **OpenTelemetry GenAI 跨进程全链路追踪**：贯通 `api → agent-worker → model-runtime → capability-hub → job-worker / desktop-agent`，补齐每一步的延迟分布、Token/积分归因与工具成功率。
  3. **证据固定（Evidence Pinning）保障回放与重试确定性**：参考文章 §3.6，在 `tool/result` 或 Step 快照中固定当时实际命中的 KB 切片 ID/版本指纹与连接器返回摘要，避免隔日重试或 Fork 复现时因知识库更新导致不可复现。
  4. **多端一致的事件流协议（Snapshot + Committed Cursor vs Ephemeral Delta）**：当前 Redis Stream 按 `runId` 存储且 900s 过期；演进为按 `Session/Thread` 的「已提交事件游标 + 快照重置（SnapshotReset）」机制，流式 Delta 仅作在线预览，断线或换端重连 100% 一致。
  5. **Session → Skill 与 Eval 数据飞轮**：基于 `TaskGraph` + HITL 改稿 Diff + 业务结果回流，自动沉淀 Eval 用例集与候选 `Skill`（走 A2UI 确认上架）。

---

## 三、 建议分期演进路线（兼容现有契约，平滑迭代）

| 演进阶段 | 目标定位 | 核心交付项 | 赋能业务 |
|---|---|---|---|
| **Phase A（P0 止血与契约奠基）** | 消除静默丢状态隐患，补齐耐用内核骨架 | ① PG 活跃 Turn/ToolExecution 账本 + COS 降级改为显式容错；② 统一 `Turn` 身份与 `Durable Wait/Signal` 原语（收敛 HITL/Auth/异步工具等待）；③ 修复 Resume 原位 `toolCallId` 绑定 | 稳固现有 AI 总管家工作台与审批流，消除线上重启/COS 抖动风险 |
| **Phase B（P1 Durable 核心与 Brain–Hands）** | 崩溃自动接管 + 长程工具解耦 + 运行中控制 | ① `agent-worker` PG 租约拉取与跨实例自动续跑；② Brain–Hands 异步工具协议对接 `desktop-agent`（WSS）与 `model_async_jobs` / `job-worker`；③ `Steer` / `Pause` / `CANCELLING` 与队列管理；④ `ThreadState` 事务级业务状态 | 直接赋能 **Phase 1 追爆内容 + 桌面端多平台 RPA 发布 + GEO 异步探针** |
| **Phase C（P2 Multi-Agent 与观测治理飞轮）** | 释放 11 位数字员工并行协同与自进化闭环 | ① Session 多 Thread 异步委派与事件 Handoff；② Turn `TaskGraph` + OTel GenAI 全链路追踪 + 证据固定；③ Session/Thread 级 Snapshot+Cursor 多端一致事件流；④ Session → Skill / Eval 飞轮 | 支撑 **总管家 + 多数字员工协同、全网评论截流、私域接力与 Phase 2~3 外呼/直播事件联动** |
