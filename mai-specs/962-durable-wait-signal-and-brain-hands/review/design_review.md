# 962 技术方案评审报告（Design Review）

> Feature：962（统一 Wait/Signal 挂起唤醒、Brain-Hands 解耦与运行中控制面 L3）
> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) · [CODE_DESIGN.md](../design/CODE_DESIGN.md) · [TECH_DESIGN.html](../design/TECH_DESIGN.html)
> 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-13 二轮审查定稿）
> 核验代码基线：`main@264bcdd`
> 首轮评审日期：2026-12-13 | 二轮复评日期：2026-12-13

---

## 1. 总体结论

**二轮复评结论：通过（首轮 4 项 P0 阻断缺陷、4 项 P1 重要缺陷及 3 项 P2 建议均已定点修复并经真实代码基线核验闭环，无新引入风险，可进入编码实施阶段）**

### 二轮复评依据

- **4 项 P0 阻断全部闭环**：
  1. **P0-1（已解决）**：`agent-reconcile.service.ts` `RETRY` 写入单次放行标记 `reconcileRetryApproved: true`，`turn-recovery.ts#recoverDispatchedToolCall` 在真正调用工具前先原子清除标记再跳过 L3/L4 拦截（[TECH_DESIGN §2.3.2 / §2.3.5](../design/TECH_DESIGN.md)、[CODE_DESIGN §3.2](../design/CODE_DESIGN.md)），彻底消除死循环与崩溃无限重放；
  2. **P0-2（已解决）**：挂起落账在 `evidenceRefsJson` 持久化 `{ connectorId, rawToolName }`，`TurnRecoveryDeps` 引入 `capabilityProvider`，`ensureDynamicToolLoaded` 在信号恢复、重放与步骤 4.5 剩余工具闭合前预加载动态工具并随 `recoveredDynamicTools` 注入 `pluginCtx.runToolSession`（[CODE_DESIGN §3.1 / §3.2](../design/CODE_DESIGN.md)）；
  3. **P0-3（已解决）**：`transitionStatusFenced` 强制追加 `eq(agentTurns.status, 'RUNNING')`，`markCancelling`/`markCancelled` 事务内同步递增 `leaseFencingToken + 1` 并清空租约，同时在 `packages/shared/src/agent.ts` 扩展 `TURN_PAUSED`/`ASYNC_DISPATCHED`/`TIMER_SCHEDULED` 并对齐 `mapRunEndToTurnStatus`（[CODE_DESIGN §1.2 / §6.2.1](../design/CODE_DESIGN.md)）；
  4. **P0-4（已解决）**：`assertTurnOperatorPermission` 直接引用 `@lingshu/shared` 的 `AgentSessionVisibility` 与 `UserRole`，精确对齐 `'PRIVATE'`、`'tenant_owner'`、`'store_manager'`（[CODE_DESIGN §6.1](../design/CODE_DESIGN.md)）。
- **4 项 P1 重要缺陷与 3 项 P2 建议全部闭环**：
  - **P1-1（已解决）**：D6 与 `agent-wait-deadline-sweep.handler.ts` 全部分支统一反序为「先短事务按 D2 锁序抢占终态 → 提交成功后再事务外幂等释放 Hold」，偶发释放失败由 985 `CREDIT_HOLD_EXPIRY` 兜底；
  - **P1-2（已解决）**：注册路径修正为 `modelRuntime.client.asyncOps.completionRegistry.register('AGENT_HANDS_EXECUTION', ...)`，并明确 `model_async_jobs` 自托管计费工具账本 `billingHoldId = null`，杜绝交叉释放；
  - **P1-3（已解决）**：D7、§4 与 T6 已同步全量 8 个前端源码文件 + 3 个前端单测文件最小编译适配清单（零 UI/DOM/样式变更）；
  - **P1-4（已解决）**：显式扩展 `ToolPlane.executeTool`、`HitlGatePort`、`ToolAuthGatePort`、`TempHireGatePort` 透传 `turnId`；`agent-hitl.service.ts#decideApproval` 移除「无原因拒绝跳过唤醒」旧早退分支；`expireHumanWaitDeterministicallyInTx` 幂等容忍单据已 `EXPIRED`；
  - **P2-1 / P2-2 / P2-3（已合入）**：已补充 Webhook 独立免登录路由插件说明、`cancelExecution` 同步终态就地 `signalTurn()` 收敛及 `DesktopHandsAdapter` 最薄协议层约束，T6 已补齐 4 项 P0 回归用例。

> **历史记录（首轮评审）**：首轮评审因上述 4 项 P0 与 4 项 P1 判定「需要修改」，均已按本报告第 4 节逐项修订并同步刷新 `TECH_DESIGN.html`。

---

## 2. 审查重点与未覆盖范围

- **本次重点核验**：
  - `packages/db` 迁移 `0022`、Drizzle Schema（`agent-durable.ts` / `agent.ts` / `capability.ts`）与仓储（`agent-turn.repo.ts` / `agent-ledger.repo.ts`）；
  - `packages/agent-runtime` 恢复引擎（`turn-recovery.ts`）、工具批执行（`step-loop-tools.ts` / `step-loop.ts` / `engine.ts` / `engine-prepare.ts` / `resume-handler.ts` / `tool-plane.ts`）；
  - `apps/agent-worker/src/turn-poller.ts` 租约与状态映射；
  - `apps/api/src/modules/agent/agent-hitl.service.ts`、`packages/capability-hub/src/services/oauth21.service.ts`、`apps/job-worker/src/worker-app.ts`；
  - `@lingshu/shared` 枚举、A2UI 契约与 `apps/web-merchant` / `apps/web-admin` 受影响引用。
- **未覆盖范围**：未实际运行数据库迁移或测试（当前处于设计评审阶段）；`apps/desktop-agent` 与 Feature 961 前端页面交互不在 962 范围内，仅核查编译适配面。

---

## 3. 关键发现汇总表

| 编号 | 级别 | 类型 | 摘要 | 影响范围 | 状态 |
|---|---|---|---|---|---|
| **P0-1** | **P0** | 逻辑死循环 | `RETRY` 切回 `DISPATCHED` 命中 `turn-recovery.ts` L4 拦截，永远无法重新执行 | `turn-recovery.ts`, `agent-reconcile.service.ts` | 已解决（二轮复核） |
| **P0-2** | **P0** | 运行时必败 | 动态连接器工具 HITL/OAuth 恢复期缺少预加载，新 Worker 必报 `TOOL_NOT_FOUND` | `turn-recovery.ts`, `turn-poller.ts`, `engine.ts` | 已解决（二轮复核） |
| **P0-3** | **P0** | 并发覆写 | `cancelTurn` 未递增 `fencingToken` + `transitionStatusFenced` 未校验 `RUNNING`，在途 Worker 覆写 `CANCELLING`；缺 `TURN_PAUSED`/`ASYNC_DISPATCHED` 终态映射 | `agent-turn.repo.ts`, `turn-poller.ts`, `engine.ts`, `agent-turn-control.service.ts` | 已解决（二轮复核） |
| **P0-4** | **P0** | 契约错配 | 权限守卫误用 `OWNER`/`STORE_MANAGER` 与 `USER_PERSONAL`，与真实枚举 `tenant_owner`/`store_manager`/`PRIVATE` 错配 | `agent-turn-control.service.ts`, `agent-reconcile.service.ts` | 已解决（二轮复核） |
| **P1-1** | **P1** | 资金 TOCTOU | D6 等人工类超时「先事务外释放 Hold → 再事务内锁行」存在并发批准误释 Hold 竞态 | `agent-wait-deadline-sweep.handler.ts`, `TECH_DESIGN` D6 | 已解决（二轮复核） |
| **P1-2** | **P1** | 依赖路径/计费 | `completionRegistry` 真实路径为 `modelRuntime.client.asyncOps.completionRegistry`；需明确 `model_async_jobs` 自托管 Hold 不由 Deadline Sweep 误释 | `apps/job-worker/src/worker-app.ts`, `agent-wait-deadline-sweep.handler.ts` | 已解决（二轮复核） |
| **P1-3** | **P1** | 范围漏估 | 删除 `resumeRunId` 与 `/runs/:runId/cancel` 实际影响 8 个前端源码文件 + 3 个测试文件（非 4 个） | `apps/web-merchant`, `apps/web-admin`, T6 | 已解决（二轮复核） |
| **P1-4** | **P1** | 透传与旧路径 | 缺少 `turnId` 透传至 `HitlGatePort`/`ToolAuthGatePort`/`TempHireGatePort` 契约；`agent-hitl.service.ts` 旧「无原因拒绝早退」与「列表顺手置 EXPIRED」需同步闭环 | `tool-plane.ts`, `agent-hitl.service.ts`, `agent-wait-deadline-sweep.handler.ts` | 已解决（二轮复核） |
| **P2-1** | **P2** | 规范对齐 | `/api/v1/webhooks/agent-hands/:executionId` 偏离 `01-architecture §4` 三域前缀，需显式说明对齐既有 Webhook 插件边界 | `hands-webhook.routes.ts` | 已合入（二轮复核） |
| **P2-2** | **P2** | 延迟优化 | `cancelExecution` 同步返回 `CANCELLED`/`ALREADY_COMPLETED` 时应就地调用 `signalTurn()` 收敛（无需等 30s） | `agent-turn-control.service.ts` | 已合入（二轮复核） |
| **P2-3** | **P2** | 防过度设计 | `DesktopHandsAdapter` 与 Webhook 底座保持最薄协议层，不提前建设桌面端状态路由与重试队列 | T3, T5 | 已合入（二轮复核） |

---

## 4. 详细评审意见与可执行动作

### P0-1：`MANUAL_RECONCILE` 选择 `RETRY` 后落入 `turn-recovery.ts` 死循环

- **证据**：
  - 方案：`TECH_DESIGN.md` §2.3.2（L273）、§2.3.5（L326）设计 `RETRY` 将账本状态切回 `DISPATCHED`（清空 `waitKind/signalKey/deadlineAt`），唤醒后由恢复步骤 3 复用原 Hold 重新执行工具。
  - 真实代码：`packages/agent-runtime/src/core/turn-recovery.ts:179-181` 中，`recoverDispatchedToolCall` 对 `policy === 'MANUAL_RECONCILE'` 直接执行 `return markNeedsReconcile('TOOL_DECLARED_MANUAL_RECONCILE')`；对 `policy === 'VERIFY_BEFORE_RETRY'`（L183-234）会先调用 `verifyExecution`，若目标端仍 `UNREACHABLE` 同样再次降级 `NEEDS_RECONCILE`。
- **触发条件与影响**：L4 不可逆写工具进入 `NEEDS_RECONCILE` 后，授权人点击「未生效，重新执行（`RETRY`）」，Worker 认领 Turn 进入步骤 3，立刻再次触发 `markNeedsReconcile`，反复推送异常核实卡并永远卡死，**AC-05 必败**。
- **可执行修正**：
  1. `agent-reconcile.service.ts` 处理 `RETRY` 时，在 `signalTurn` 写入的 `resultJson` 中记录显式单次放行标记（如 `reconcileRetryApproved: true`、`reconcileRetryBy: ctx.userId`）；
  2. `turn-recovery.ts#recoverDispatchedToolCall` 检测到 `entry.resultJson?.reconcileRetryApproved === true` 时，**先在调用工具前（或落 `DISPATCHED` 态时）清除该单次放行标记**（避免重放中途再次崩溃时无限制自动重放），然后跳过 `MANUAL_RECONCILE` / `VERIFY_BEFORE_RETRY` 拦截，直接透传原 `executionId` 与 `existingBillingHoldId` 调用 `toolPlane.executeTool`。

### P0-2：动态连接器工具在 HITL / OAuth 唤醒恢复期缺少预加载，必报 `TOOL_NOT_FOUND`

- **证据**：
  - 方案：`CODE_DESIGN.md` §3.2（L474-527）在 `applySignaledLedgerEntry` 中直接调用 `deps.toolPlane.executeTool({ toolName: entry.toolName, ... })`，未预加载动态连接器工具。
  - 真实代码：`apps/agent-worker/src/turn-poller.ts:242-253` 调用 `runDeterministicTurnRecovery` 时未传入 `dynamicTools`；对比拟删除的 `packages/agent-runtime/src/core/resume-handler.ts:88-96, 168-176`，旧逻辑专门通过 `capabilityProvider.resolveSingleTool(ctx, connectorId, rawToolName)` 装载动态工具。此外，`packages/agent-runtime/src/core/engine-prepare.ts:198-205` 仅预挂载 `selectedConnectorIds`，不恢复此前通过 `connector_load` / `skill_load` 动态挂载的工具。
- **触发条件与影响**：任意经 `connector_load` 挂载的外部连接器工具触发 HITL 或 OAuth 挂起后，新 Worker 接管恢复时内存中 `runToolSession` 为空，执行工具或步骤 4.5 补齐同一步剩余动态工具时 100% 报错 `TOOL_NOT_FOUND`。
- **可执行修正**：
  1. 挂起落账时在 `agent_ledger_entries.evidenceRefsJson` 持久化 `{ connectorId, rawToolName }`（从工具元数据或 `checkpointRef` 提取）；
  2. 为 `TurnRecoveryDeps` 新增可选 `capabilityProvider?: CapabilityProviderPort`；在 `applySignaledLedgerEntry` / `recoverDispatchedToolCall` 执行前，若工具不在静态 `toolPlane` 中且存在 `connectorId + rawToolName`，先调用 `capabilityProvider.resolveSingleTool` 装载进 `recoveredDynamicTools: Map<string, ToolSpec>`；
  3. 将 `recoveredDynamicTools` 随 `TurnRecoveryOutcome` 返回并在 `engine.ts` 合入 `pluginCtx.runToolSession`（必要时对同一步 `pendingToolCalls` 中未命中的动态工具也按连接器前缀/历史 `connector_load` 结果补齐挂载）。

### P0-3：`Cancel` 未推进 `leaseFencingToken` 且 `transitionStatusFenced` 未校验 `RUNNING`，存在状态覆写与终态映射缺失

- **证据**：
  - 方案：`CODE_DESIGN.md` §6.2（L828-837）`cancelTurn` 置 `CANCELLING`/`CANCELLED` 后向 Redis 发布 `CANCEL` 通知。
  - 真实代码：
    - `packages/db/src/repositories/agent-turn.repo.ts:196-210`：`transitionStatusFenced` 的 `WHERE` 仅校验 `id` 与 `leaseFencingToken`，**未校验 `status = 'RUNNING'`**；
    - `apps/agent-worker/src/turn-poller.ts:321-330`：Worker 收到 `abortCtrl.abort` 退出 `executeRun` 后，会调用 `transitionStatusFenced(targetStatus)`；
    - `apps/agent-worker/src/turn-poller.ts:81-89` 与 `packages/agent-runtime/src/core/engine.ts:420-427`：`mapRunEndToTurnStatus` 仅识别 `HITL_SUSPENDED` / `AUTH_SUSPENDED`，未识别 `TURN_PAUSED`、`ASYNC_DISPATCHED`、`TIMER_SCHEDULED`，会导致暂停或异步挂起落成 `FAILED` 或 `CANCELLED`。
- **触发条件与影响**：
  1. Turn 存在在途 Hands 写工具，`cancelTurn` 落 `CANCELLING`（收紧 30s deadline）并推送 Redis `CANCEL`；在途 Worker 立即中断退出并调用 `transitionStatusFenced('CANCELLED')`，因 `fencingToken` 仍相等，**直接把 `CANCELLING` 覆写为 `CANCELLED`**，导致 30s 取消核实与降级 `NEEDS_RECONCILE` 彻底失效（违反 BR-07 / AC-08）。
  2. Step 边界消费到 `pausedAt` 返回 `TURN_PAUSED` 时，Worker 退出后可能将 Turn 错标为 `FAILED`。
- **可执行修正**：
  1. `agentTurnRepository.transitionStatusFenced` 强制增加 `eq(agentTurns.status, 'RUNNING')` 条件；
  2. `agentTurnRepository.markCancelling` / `markCancelled` 在事务内同步执行 `leaseFencingToken: sql\`${agentTurns.leaseFencingToken} + 1\`` 并清空 `leaseOwner` / `leaseExpiresAt`，从源头剥夺旧 Worker 写权限；
  3. 同步更新 `packages/shared/src/agent.ts` 的 `AGENT_TURN_END_REASONS`、`engine.ts` 的 `finalStatus` 映射与 `turn-poller.ts` 的 `mapRunEndToTurnStatus`，显式支持 `TURN_PAUSED → PAUSED`、`ASYNC_DISPATCHED → WAITING`、`TIMER_SCHEDULED → WAITING`。

### P0-4：权限守卫枚举值与 `@lingshu/shared` 真实枚举错配

- **证据**：
  - 方案：`TECH_DESIGN.md` §2.3.5（L318-319）与 `CODE_DESIGN.md` §6.1（L777, L785, L793-794）写成 `sessionVisibilityScope: 'TENANT_SHARED' | 'STORE_SCOPED' | 'USER_PERSONAL'`，以及 `ctx.role === 'OWNER'`、`ctx.role === 'STORE_MANAGER'`。
  - 真实代码：
    - `packages/shared/src/agent.ts:17`：`AGENT_SESSION_VISIBILITIES = ['PRIVATE', 'STORE_SHARED', 'TENANT_SHARED'] as const`（私密会话枚举为 `'PRIVATE'`）；
    - `packages/shared/src/enums.ts:57`：`USER_ROLES = ['platform_admin', 'tenant_owner', 'store_manager', 'store_operator'] as const`（老板为 `'tenant_owner'`，店长为 `'store_manager'`）。
- **触发条件与影响**：类型不兼容无法通过 `pnpm typecheck`；若被强转绕过，运行时老板/店长全被 403 拒绝，且 `PRIVATE` 私密会话防越权分支恒不触发（严重违反 BR-08 / NFR-04）。
- **可执行修正**：`assertTurnOperatorPermission` 直接引用 `@lingshu/shared` 的 `AgentSessionVisibility` 与 `UserRole`，将判断修正为 `sessionVisibilityScope === 'PRIVATE' || personalOnly === true`、`ctx.role === 'tenant_owner'`、`ctx.role === 'store_manager'`。

---

### P1-1：等人工类超时收口先事务外释放 Hold 再锁行，存在并发批准误释 Hold 的 TOCTOU 竞态

- **证据**：`TECH_DESIGN.md` D6（L102）、§2.3.3（L290）与 `CODE_DESIGN.md` §4（L640-649）采用「先事务外 `releaseHold` → 再进 `withTenantTransaction` 锁行校验」。`CODE_DESIGN.md:689` 虽在审查关注点中提出反序建议，但主设计 D6 与代码正文未改。
- **触发条件与影响**：守护任务在事务外刚释放 `billingHoldId`，并发到达的审批批准请求抢先锁行并执行工具，导致已批准执行工具的 Hold 被提前释放，产生资金不一致。
- **可执行修正**：统一修改 D6 与 §2.3.3 / `CODE_DESIGN` §4 为**「先短事务锁行抢占终态（校验仍为 `WAITING/NEEDS_RECONCILE` 且 `deadline_at <= now`，原子更新单据 `EXPIRED` + 账本 `FAILED(WAIT_TIMEOUT)` + Turn 终态）→ 事务提交成功后再在事务外幂等调用 `creditService.releaseHold`」**；若事务外释放失败则记错误日志，由 985 既有的 `CREDIT_HOLD_EXPIRY` 周期任务兜底回收。

### P1-2：`modelRuntime.completionRegistry` 路径错误与自托管 Hold 边界未隔离

- **证据**：
  - 方案：`TECH_DESIGN.md` §2.3.4（L308）、`CODE_DESIGN.md` §5（L724）写 `modelRuntime.completionRegistry.register(...)`。
  - 真实代码：`packages/model-runtime/src/index.ts:306` 与 `packages/model-runtime/src/types.ts:871` 导出路径为 **`modelRuntime.client.asyncOps.completionRegistry`**。
  - 同时 `TECH_DESIGN.md` §2.3.3（L296）对 `ASYNC_TOOL_HANDS` 超时提及“释放未消费 Hold（若工具非自托管 Hold）”，但 `agent_ledger_entries` 仅存 `billingHoldId`，未定义区分口径。
- **可执行修正**：
  1. 注册入口修正为 `modelRuntime.client.asyncOps.completionRegistry.register('AGENT_HANDS_EXECUTION', ...)`；
  2. 明确边界：凡由 `model_async_jobs` 自托管计费的异步工具，账本仅在 `evidenceRefsJson` 记录 `modelAsyncJobId`，`agent_ledger_entries.billingHoldId` 置 `null`（不重复托管 Hold），杜绝 `AGENT_WAIT_DEADLINE_SWEEP` 与 `model-runtime` 交叉释放同一 `holdId`。

### P1-3：前端最小编译适配影响范围漏估（实际 8 个源码文件 + 3 个测试文件）

- **证据**：`TECH_DESIGN.md` 范围（L20）、D7（L103）、§4（L370）、T6（L383）称仅影响 4 个前端 API 客户端文件。经全仓 grep 核实，直接引用 `resumeRunId` 或 `/runs/:runId/cancel` 的共有 **8 个源码文件 + 3 个单测文件**：
  - `apps/web-merchant/src/api/agent-api.ts`、`apps/web-merchant/src/api/capability-api.ts`
  - `apps/web-merchant/src/pages/agents/oauth-popup.ts`（+ `oauth-popup.test.ts`）
  - `apps/web-merchant/src/pages/agents/ConnectorOAuthCallbackPage.tsx`（+ `ConnectorOAuthCallbackPage.test.tsx`）
  - `apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`（+ `workbench.test.tsx`）
  - `apps/web-merchant/src/pages/workbench/ApprovalInspectModal.tsx`
  - `apps/web-merchant/src/pages/approvals/ApprovalDetailDrawer.tsx`
  - `apps/web-admin/src/api/capability-api.ts`
- **可执行修正**：更新 D7、§4 与 T6 的变更清单为上述完整文件列表（仍严守零 UI/DOM/样式修改边界，仅做最小 TS 类型与单测编译适配）。

### P1-4：`turnId` 透传链未落接口契约，且 `agent-hitl.service.ts` 两处旧逻辑需同步收口

- **证据**：
  - `packages/agent-runtime/src/core/tool-plane.ts` 当前 `executeTool` 与 `HitlGatePort` / `ToolAuthGatePort` / `TempHireGatePort` 入参均仅有 `sessionId`、`runId`，不含 `turnId`，无法直接落库 `hitl_approvals.turn_id` 与 `connector_auth_requests.turn_id`（D3）；
  - `apps/api/src/modules/agent/agent-hitl.service.ts:488-495` 存在「`REJECTED` 且无原因时跳过唤醒直接返回 `resume: { mode: 'NONE' }`」的旧早退分支，若不移除会导致原 Turn 永久卡死 `WAITING`；
  - `apps/api/src/modules/agent/agent-hitl.service.ts:224-229, 325-330` 会在查询/裁决时顺手将过期审批单置 `EXPIRED`，`expireHumanWaitDeterministicallyInTx` 若要求单据必为 `PENDING` 才收敛 Turn，会漏收口该类 Turn。
- **可执行修正**：
  1. 在 T3/T5 显式扩展 `ToolPlane.executeTool`、`HitlGatePort`、`ToolAuthGatePort`、`TempHireGatePort` 透传 `turnId`；
  2. `agent-hitl.service.ts#decideApproval` 移除「无原因拒绝跳过唤醒」的早退分支，所有裁决均在单事务内调用 `signalTurn()`；
  3. `expireHumanWaitDeterministicallyInTx` 同步业务单据为 `EXPIRED` 时按幂等处理（单据已为 `EXPIRED` 时照常推进账本与 Turn 收口）。

---

### P2 建议项

- **P2-1（规范说明）**：`POST /api/v1/webhooks/agent-hands/:executionId` 虽对齐既有 `/api/v1/webhooks/model-runtime/...`，但与 `01-architecture §4` 三域前缀约定存在表观差异，建议在 §2.1.3 补充说明其归属独立免登录签名校验 Webhook 路由插件，防止后续静态检查误判。
- **P2-2（收敛延迟）**：将 `CODE_DESIGN.md:882` 审查关注点 2 直接合入 §2.3.5 与 §6.2 正文：当 `handsDispatcher.cancelExecution` 同步返回 `CANCELLED` 或 `ALREADY_COMPLETED`（如 `ModelAsyncHandsAdapter`）时，在事务外立即就地调用 `signalTurn()`，无需等待 30s Deadline 扫描。
- **P2-3（减法约束）**：962 不改 `apps/desktop-agent`，`DesktopHandsAdapter` 与 `hands-webhook.routes.ts` 保持最薄协议适配层，不提前建设桌面端在线路由表或复杂重发队列。

---

## 5. 行动分类清单（二轮复评收口）

- **已全部补齐并复核通过**：P0-1、P0-2、P0-3、P0-4、P1-1、P1-2、P1-3、P1-4、P2-1、P2-2、P2-3，且 T6 已纳入 4 项 P0 回归集成用例。
- **实施期保持克制**：`DesktopHandsAdapter` 与 `hands-webhook.routes.ts` 仅保留最薄协议层与单测，不扩建桌面端路由设施；前端 8 源码 + 3 单测严格仅做最小 TS 编译对齐，零 UI/DOM/样式修改。
- **可进入下一步**：建议直接按 `TECH_DESIGN.md` 任务分解（T1 → T6）进入编码实现与本地真机 PG 16 + Redis 7 集成验收。

---

## 6. 测试缺口回传（供 T6 集成测试补齐）

方案 T6 已覆盖 AC-01 ~ AC-08，无需单开测试计划，但建议在 T6 真机 PG 16 + Redis 7 集成测试中补充以下 4 项回归用例，直接锁死本次发现的 P0 风险：

1. **P0-1 回归**：L4 `MANUAL_RECONCILE` 工具入 `NEEDS_RECONCILE` → 调 `reconcile(RETRY)` → 验证新 Worker 真正重新执行一次工具并闭合（不死循环、零二次预冻结）；
2. **P0-2 回归**：经 `connector_load` 动态挂载的外部连接器工具触发 HITL/OAuth → 跨 Worker 唤醒恢复执行并补齐同一步剩余动态工具；
3. **P0-3 回归**：`CANCELLING` 期间模拟在途 Worker 收到 `CANCEL` 中断退出，验证 `transitionStatusFenced` 不会将 `CANCELLING` 覆写为 `CANCELLED`；
4. **P0-4 回归**：覆盖 `tenant_owner` / `store_manager`（同店 vs 跨店） / `store_operator` 与 `PRIVATE` 会话控制面权限矩阵。
