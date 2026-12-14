# 960 技术方案与代码设计评审报告（Design Review）

> Feature：`960-multi-agent-delegation-and-observability`
> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md)、[TECH_DESIGN.html](../design/TECH_DESIGN.html)
> 需求真源：[PRD.md](../spec/PRD.md)（2026-12-13 修订版）、[BRIEF.md](../BRIEF.md)
> 代码基线：`main@2fdef7b`（已核实） | 首评日期：2026-12-14 | **复评日期：2026-12-14**

---

## 0. 复评结论（第 2 轮，2026-12-14）

- **最新评审结论**：**通过**（首轮 3 项 P0、4 项 P1 及 3 项 P2 全部闭环清零，未引入新的阻断风险，可进入业务测试计划补齐与编码实施阶段）。
- **复核核验清单（DR-01 ~ DR-10）**：

| 编号 | 原级别 | 复核状态 | 修订落点与复核依据 |
|---|---|---|---|
| **DR-01** | P0 | **已关闭** | `TECH_DESIGN.md` D5、§2.1.2 流 2、§2.3.5 与 `CODE_DESIGN.md` §5 已拆分双上下文（`readCtx(sourceTenantId)` + `createPlatformBillingLlmAdapter(platformCtx)`），并明确按目标 `threadId` 过滤事件与 `stepSeq < fromStepSeq` 最大 `appliedAtEventSeq` 切片（兼容 `fromStepIndex`）。 |
| **DR-02** | P0 | **已关闭** | `TECH_DESIGN.md` §2.1.2 流 1、§2.3.1 与 `CODE_DESIGN.md` §2 已统一固定锁序（`agent_threads` → `agent_turns` → 账本/`async_inbox`）；新增 `drainAsyncInboxOnParentTurnFinishInTx` 在父 Turn 置终态同事务内原子消费收件箱消除 Lost Wakeup，并在 `deliverAsyncOutcomeInTx` 同步闭合父 `DELEGATION` 账本终态。 |
| **DR-03** | P0 | **已关闭** | `TECH_DESIGN.md` §2.3.1、§3 R1 与 `CODE_DESIGN.md` §2 已覆盖 `agent-wait-deadline-sweep.handler.ts` 区分主/子 Thread：子审批 24h 超期禁向主对话流写误导闭环文案，改为置子 Turn `FAILED(WAIT_TIMEOUT)` 并同事务回调共享 `deliverChildOutcomeInTx`；父 `SUBAGENT` 15m 超期同事务级联取消在途子 Turn 并下发 `CANCEL` 信号。 |
| **DR-04** | P1 | **已关闭** | `mode` 提升至 `delegate_to_agent` 批次顶层（消除混合模式歧义）；账本幂等键改为确定性坐标 `delegation:${parentTurnId}:${parentStepSeq}:${toolCallId}:${i}`，崩溃重放直接复用既有账本与子 Thread/Turn。 |
| **DR-05** | P1 | **已关闭** | `dispatchBatch` 与 `initiateHandoff` 前置门禁补齐 `tempHireGate.checkAgentAccess` 套餐/临时雇佣权益校验；已彻底删除多余的 `POST /agent/handoffs/:handoffId/approve` 独立接口，`PENDING_GATE` 统一复用 `hitl_approvals(actionType='agent.handoff')` 与 `decideApproval`（新增决策 D7）。 |
| **DR-06** | P1 | **已关闭** | `CODE_DESIGN.md` §5 与 `TECH_DESIGN.md` §2.3.5 明确 `PINNED_EVIDENCE` 精确未命中时先回退同工具快照（`TOOL_LEVEL_FALLBACK`），无历史证据时显式返回空（`PINNED_MISS_EMPTY`）并记入 `pinnedEvidenceNotices`，严禁静默穿透查库。 |
| **DR-07** | P1 | **已关闭** | `TECH_DESIGN.md` §2.3.3 与 `CODE_DESIGN.md` §4 明确冷归档已清理判定 `eventCount > 0 && eventRows.length === 0 && Boolean(coldArchiveFileId)`；Spill 载荷回读改为有界并发（并发度 5、单次上限 50），符合铁律 11。 |
| **DR-08** | P2 | **已关闭** | `CODE_DESIGN.md` 仓储方法名已全部对齐真实代码（`createPlannedOrDispatched`、`getByNamespace`、`upsertCas`）。 |
| **DR-09** | P2 | **已关闭** | `TECH_DESIGN.md` §2.1.1 与 `TECH_DESIGN.html` ER 图已补齐 `created_at / updated_at` 标准时间戳列。 |
| **DR-10** | P2 | **已关闭** | `TECH_DESIGN.md` D6 与 §2.3.8 已明确同步保留 `/observability` → `/agent-observability?tab=monitoring` 与 `/sessions` → `/agent-observability?tab=replay` 重定向。 |

- **实施期注意事项（非阻断）**：`packages/agent-runtime/src/adapters/delegation-outcome.ts` 仅依赖 `@lingshu/db` 与 `@lingshu/shared`，确保 `apps/agent-worker` 与 `apps/job-worker` 双向复用无反向依赖；真机集成测试须重点覆盖 R1（24h 子审批超期与 15m 级联取消）、R2（父 Turn 终态临界并发零 Lost Wakeup）与 R3（Fork 双上下文零扣费及 `PINNED_EVIDENCE` 零穿透）。

---

## 1. 首轮评审总体结论（2026-12-14，历史归档）

- **评审结论**：**需要修改**（存在 3 项 P0 阻断级架构/并发缺陷、4 项 P1 重要设计缺口与 3 项 P2 建议改进）。
- **总体评价**：
  - **做得好的地方（保持现状）**：方案整体严格坚持 MVP 最小增量原则——仅新增 1 张表（`agent_handoffs`，迁移编号 `0024` 经核实无冲突）与 1 个可空 JSONB 列（`model_invocation_logs.agent_trace_json`）；充分复用 L1~L4 既有 `agent_threads`、`agent_ledger_entries`、`agent_thread_states`、`agent_sessions` 预埋字段（`spawnSource / rootSessionId / handoffId`）及 `packages/shared/src/hitl-handoff.ts` 既有 9 态防环契约；UI 侧完整对齐 Feature 957 风格基线、工作台五类动作契约与 U1~U8 门禁，无越界扩展。
  - **核心阻断原因**：对照真实代码核验后，发现三条高风险核心链路存在设计裂口——① Dry-Run Fork 沙箱未拆分「数据读取租户」与「计费隔离上下文」且未按 `threadId` 过滤多 Thread 事件流；② 异步委派（`ASYNC_DELEGATE`）存在「Lost Wakeup（丢失唤醒）」并发竞态且父 `DELEGATION` 账本终态未闭环；③ `job-worker` 人工等待 24h 超期与 `SUBAGENT` 15m 超期扫表绕过 `agent-worker`，导致父子状态断链与孤儿子任务。以上 3 项若不先在方案层补齐，实现阶段将直接触犯 BR-04/05/09 及 AC-02/03/06。

---

## 2. 关键发现清单（按优先级排序）

| 编号 | 级别 | 模块/链路 | 问题摘要 | 证据位置 | 触发条件与后果 | 建议可执行动作 |
|---|---|---|---|---|---|---|
| **DR-01** | **P0** | Dry-Run Fork 沙箱 | **租户上下文冲突（`LIVE_REQUERY` 查空或误扣商家积分）+ 多 Thread 事件流未过滤** | `TECH_DESIGN.md` §2.3.5（L305-312）；`CODE_DESIGN.md` §5（L454-470）；真实代码 `packages/agent-runtime/src/adapters/fork-sandbox.ts:125-199`、`model-runtime.adapter.ts:57-66` | 现有 `executeForkSandboxRun` 将 `platformCtx(PLATFORM_TENANT_ID)` 传入 `executeRun`，且 `LlmStreamPort` 并无独立 `billingTenantId` 字段。若沿用 `PLATFORM_TENANT_ID`，`LIVE_REQUERY` 调用 `kb_search` / 租户查询会 100% 查空；若改为 `sourceTenantId`，`modelRuntime.chat.stream` 会对商家真实扣费，违背 BR-09/AC-06。此外 `agent_events` 按 `sessionId` 混排主/子 Thread，现有按 `fromStepIndex` 切片未按 `threadId` 过滤，也未定义 `fromStepSeq` 到 `appliedAtEventSeq` 的映射。 | 1. 拆分沙箱双上下文：`llmPort` 外包 `createPlatformBillingLlmAdapter`（固定 `PLATFORM_TENANT_ID` / 跳过商家计费），而只读工具与 Preset/Skill/Memory 读取使用 `sourceTenantId`；<br>2. 明确按目标 `threadId` 过滤 `agent_events`，并以账本 `stepSeq < fromStepSeq` 的最大 `appliedAtEventSeq` 作为切片锚点（兼容旧 `fromStepIndex`）。 |
| **DR-02** | **P0** | 异步委派与收件箱 | **`ASYNC_DELEGATE` 存在 Lost Wakeup 竞态 + 父 `DELEGATION` 账本终态悬空** | `TECH_DESIGN.md` §2.3.1（L267-272）、§3 R2；`CODE_DESIGN.md` §2（L191-206, L255-283）；真实代码 `packages/db/src/repositories/agent-signal.repo.ts:139-145` | ① 父 Turn 处于 `RUNNING` 末尾正提交 `COMPLETED` 时，子任务并发完工：`deliverAsyncOutcomeInTx` 见 `RUNNING` 将结果写入 `async_inbox`，父 Turn 紧接着提交 `COMPLETED` 释放 `activeTurnId`，若未在父 Turn 完结同事务内锁 `parentThread` 并消费 `async_inbox`，结果将永久滞留无人唤醒（Lost Wakeup，违反 AC-02）；<br>② `deliverAsyncOutcomeInTx` 未把父 `DELEGATION` 账本从 `DISPATCHED` 更新为 `COMPLETED/FAILED/CANCELLED`，导致并发计数虚高、TaskGraph 状态不一致，且父 Turn `CANCELLING` 检查 `inArray(status, ['DISPATCHED', ...])` 无法收敛。 | 1. 统一固定锁序「先 `FOR UPDATE` 锁 `agent_threads(parentThreadId)` → 再操作 `agent_turns` → 读写 `async_inbox`」；父 Turn 置终态（`COMPLETED/FAILED/CANCELLED`）的**同一事务**内原子检查并清空 `async_inbox` 派生汇总 Turn；<br>2. `deliverChildOutcome` 无论同步/异步均在事务内更新父 `DELEGATION` 账本终态与 `resultJson`（按 `idempotencyKey` 幂等）。 |
| **DR-03** | **P0** | 超时守护与父子联动 | **`job-worker` 扫表绕过 `agent-worker`，导致子审批 24h 超期断链、主对话流误写消息及 `SUBAGENT` 15m 超期孤儿子任务** | `TECH_DESIGN.md` §2.3.1（L263-271）、§3 R1；真实代码 `apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts:158-260` | ① 子 Thread 审批 24h 超期时，`expireHumanWaitDeterministicallyInTx` 直接把子 Turn 置 `COMPLETED` 并向共享 Session 写入「本次任务已自动结束」误导消息，**不会调用 `deliverChildOutcome` 通知父 Thread**；<br>② 父 `DELEGATION(SUBAGENT)` 15m 超期时，`job-worker` 仅把父账本置 `FAILED` 唤醒父 Turn，未级联取消仍在运行的子 Turn，形成孤儿子任务继续烧 Token/扣积分。 | 1. 在 `agent-wait-deadline-sweep.handler.ts` 区分主/子 Thread：子 Thread 人工等待 24h 超期时**不写**“本次任务已自动结束”到主对话流，改为置子 Turn `FAILED(WAIT_TIMEOUT)` 并同事务回调 `deliverChildOutcome` 通知父 Thread；<br>2. 父 `SUBAGENT` 超期时同事务级联取消在途 `childTurnId` 并下发 `CANCEL` 控制信号。 |
| **DR-04** | **P1** | 委派批量派发 | **`dispatchBatch` 混合模式判定缺陷 + 随机 `delegationId` 破坏崩溃恢复幂等性** | `CODE_DESIGN.md` §2（L99-105, L186, L200, L240） | ① `tasks` 每项自带 `mode`，但返回仅取 `tasks[0]!.mode`，混合 `SYNC_WAIT` + `ASYNC_DELEGATE` 时会导致同步任务不挂起或语义错乱；<br>② 账本 `idempotencyKey` 拼接了新生成的随机 `delegationId`，Worker 落库后崩溃重放同一 `toolCallId` 会派生重复子 Thread。 | 1. 账本幂等键改为确定性坐标 `delegation:${parentTurnId}:${parentStepSeq}:${toolCallId}:${taskIndex}`（重放先查已有记录）；<br>2. 将 `mode` 提升至 `delegate_to_agent` 批次顶层（或按 `tasks.some(t => t.mode === 'SYNC_WAIT')` 决定挂起语义）。 |
| **DR-05** | **P1** | Handoff 与权限门禁 | **缺少目标数字员工套餐权益检查（`checkAgentAccess`）+ `PENDING_GATE` 审批入口与 `hitl_approvals` 割裂** | `TECH_DESIGN.md` §2.1.3 A（L222）、§2.3.2（L284）；`CODE_DESIGN.md` §2（L182）、§3（L327-336）；真实代码 `packages/shared/src/hitl-handoff.ts:221-229, 314-321` | ① `initiateHandoff` 与 `dispatchBatch` 均未校验租户套餐是否包含目标 `toAgentCode`（或已临时雇佣），可能绕过商业化员工权益门禁；<br>② `PENDING_GATE` 既写入 `hitl_approvals` 又新增独立 `POST /agent/handoffs/:id/approve`，商家若从审批中心走通用 `POST /approvals/:id/decide` 会导致两套状态不一致。 | 1. 委派与交接前置门禁补齐目标员工套餐/临时雇佣权益检查（复用 `tempHireGate` / `loadWorkerPlanAgentPolicy`）；<br>2. **做减法**：`PENDING_GATE` 统一复用 `hitl_approvals`（`actionType = 'agent.handoff'`）与既有 `HITL_DECISION` 审批流，在审批通过回调内派发目标会话，**删除多余的 `POST /agent/handoffs/:handoffId/approve` 接口**。 |
| **DR-06** | **P1** | Fork 沙箱证据模式 | **`PINNED_EVIDENCE` 模式下查询参数微调会静默穿透回落 `LIVE_REQUERY`** | `CODE_DESIGN.md` §5（L454-464） | 运维修改 `presetVersion` / `overrideUserText` 后，模型生成的查询参数与历史略有不同，导致 `findHistoricalPinnedEvidences` 返回空并静默穿透至 `deps.base.executeTool` 实时查库，破坏确定性复现语义（BR-08/AC-06）。 | 明确 `PINNED_EVIDENCE` 未精确命中时的降级策略：优先回退同 `toolName` 的历史固定证据集，或显式返回空/标注 `PINNED_MISS_FALLBACK` 写入响应元信息，严禁静默穿透查库。 |
| **DR-07** | **P1** | 回放与导出性能边界 | **冷归档“已清理”判定条件未定义 + Spill 载荷串行回读违反铁律 11** | `TECH_DESIGN.md` §2.1.2（L201）、§2.3.3；真实代码 `packages/db/src/schema/agent.ts:63-64`、`packages/agent-runtime/src/adapters/session-replay.ts:145-151` | ① 热期内已备份 COS 的会话同样有 `coldArchiveFileId`，若仅凭非空判定会误报 `AGENT_SESSION_COLD_ARCHIVED`；<br>② 现有 `session-replay.ts` 在 `for` 循环中串行 `await fileQueryPort.getObjectBuffer`，长会话含多个 Spill 时极易超 200ms 或拖慢导出。 | 1. 精确判定冷归档已清理：`session.eventCount > 0 && eventRows.length === 0 && Boolean(session.coldArchiveFileId)`；<br>2. 回读 Spill 载荷改为有界并发（如并发度 5）并加单次数量保护。 |
| **DR-08** | **P2** | 代码设计附录一致性 | **部分仓储方法名与真实代码不一致** | `CODE_DESIGN.md` L192, L263, L269；真实代码 `agent-ledger.repo.ts:61`、`agent-thread-state.repo.ts:25, 58` | 伪代码写了 `agentLedgerRepository.create`、`agentThreadStateRepository.get` / `upsertWithCas`，实际分别为 `createPlannedOrDispatched`、`getByNamespace`、`upsertCas`。 | 修订 `CODE_DESIGN.md` 对齐真实仓储方法名，避免实施时走弯路。 |
| **DR-09** | **P2** | 数据模型细节 | **`agent_handoffs` ER 图漏标 `created_at / updated_at` 标准时间戳列** | `TECH_DESIGN.md` §2.1.1（L107-143） | 索引 `idx_agent_handoffs_tenant_root` 引用了 `created_at DESC`，但 ER 图字段列表未列出 `created_at / updated_at`。 | 在 `TECH_DESIGN.md` 与迁移脚本 `0024` 中补齐 `created_at / updated_at` 及其中文 `COMMENT`；保持不提前建 `DEF-01` 专用索引。 |
| **DR-10** | **P2** | 管理端导航兼容 | **D6 导航收口建议同时兼容 `/observability` 重定向与既有路由单测** | `TECH_DESIGN.md` §1.3 D6、§2.3.8（L351）；真实代码 `apps/web-admin/src/router/routes.tsx:167-184` | D6 仅保留了 `/sessions` 重定向至 `/agent-observability?tab=replay`，未说明原 `/observability` 占位路由的处理。 | 同步将 `/observability` 重定向至 `/agent-observability?tab=monitoring`（或明确移除并更新路由单测）。 |

---

## 3. UI 门禁与 957 风格核查结果

对照 `.agents/skills/lingshu-ui-ux/SKILL.md`、`a2ui-patterns.md` 及 Feature 957 冻结规范：
- **五类动作与 U7/U8**：新增 `delegation.retry / delegation.cancel`（`DIRECT_API`）与 `subagent_result / handoff_detail / async_inbox_preview`（`INSPECT_NAV` 居中 Modal），严格收口于既有五类动作，零 Drawer、零业务卡直调网络。
- **视觉与可访问性**：明确遵守零紫色、语义原语（U1~U4）、新增 `@lingshu/ui` 组件登记画廊（U5）、零调用显示 `—`、可读名称优先、宽表操作列 `sticky: 'right'`，并在 T7 纳入 `web-design-guidelines` 离线逐行审计。**UI 设计本身无阻断缺陷**。

---

## 4. 决策分类：必须补齐 / 可删减 / 保持现状

- **本次必须补齐（复评前置）**：`DR-01`（Fork 双上下文与多 Thread 事件过滤）、`DR-02`（异步收件箱防 Lost Wakeup 锁序与父账本闭环）、`DR-03`（`job-worker` 子审批 24h 与 `SUBAGENT` 15m 超期联动）、`DR-04`（确定性幂等键与批次模式）、`DR-05`（目标员工套餐权益检查）、`DR-06`（`PINNED_EVIDENCE` 未命中策略）、`DR-07`（冷归档精确判定与 Spill 有界并发）。
- **建议删减（MVP 减法）**：
  - 删除 `POST /agent/handoffs/:handoffId/approve` 独立接口（`DR-05`），统一复用既有 `hitl_approvals` 与 `HITL_DECISION` 审批流，减少双入口状态割裂与前端适配成本。
- **保持现状**：
  - 仅新增 1 表 1 列的精简数据模型（D1/D2）、轻量 W3C `traceparent` + OTel GenAI 桥接（D4）、单分支有界 Fork 沙箱（D5）、管理端双 Tab 收口（D6）以及全部 UI 设计方案。

---

## 5. 业务测试缺口回传

- **缺口现状**：Feature 960 尚无 `test/TEST_PLAN.md`（`TECH_DESIGN.md` 末尾已标注）。
- **依据与影响**：本次引入多线程并发委派、异步收件箱 Lost Wakeup 边界、子审批 24h 顺延与超期联动、9 态防环 Handoff、Dry-Run Fork 双模式零副作用与强脱敏导出等高风险链路，仅靠单元/开发自测容易遗漏跨进程竞态与 UI 状态矩阵。
- **建议动作**：待本方案完成上述 P0/P1 修订并通过复评后，由编排者安排调用 `my-create-test-plan` 补齐 `test/TEST_PLAN.md`（重点覆盖 AC-01~AC-10 及 DR-01~DR-03 回归场景）。
