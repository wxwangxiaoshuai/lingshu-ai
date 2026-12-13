# 代码评审报告：Feature 962 统一 Wait/Signal 挂起唤醒、Brain-Hands 解耦与运行中控制面（L3）

> 初审日期：2026-12-13 | 复评日期：2026-12-13 | 评审范围：工作区相对 `HEAD`（`ff4e5a9466f962f810761eaf759d9650df9f5635`）的全部变更
> 有效需求与设计依据：[BRIEF.md](../BRIEF.md)、[PRD.md](../spec/PRD.md)、[TECH_DESIGN.md](../design/TECH_DESIGN.md)

---

## 1. 总体结论（复评通过）

**结论：建议合并（所有 P0、P1-1~P1-3 及 P2 项均已修复并通过真机 PG 16 + Redis 7 全量集成验收；仅保留 P1-4 非阻断前端最小对齐随 Feature 961 同批交付）**

复评逐项核验了初审提出的全部阻断项与测试缺口：
1. **P0-1（已关闭）**：抽离 [agent-hold-settle.helper.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hold-settle.helper.ts)，优先按 985 锁价快照调 `meteringService.settleCommit(FLAT_UNIT, 1)`，无锁价快照时通过 `creditQueryPort.getHoldById` 读取原 `estimatedPoints` 调 `creditService.commitHold` 实扣；真机测试证实 `CONFIRMED_DONE` 与 `Cancel(ALREADY_COMPLETED)` 均实扣对应积分（`heldPoints === 0` 且 `availablePoints` 准确扣减）。
2. **P0-2（已关闭）**：[agent-reconcile.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-reconcile.service.ts#L93-L220) 改为单短事务按固定锁序（`Turn -> Ledger`）校验权限/状态并调用 `signalTurn()` 抢占终态，仅当 `applied === true` 时在事务外幂等结算/释放 Hold；同时对 `turn.status === 'CANCELLING' && decision === 'RETRY'` 直接返 `409 Conflict`。真机并发测试证实并发 `CONFIRMED_DONE` vs `ABORT` 仅 1 个生效且资金与账本零分裂。
3. **P1-1（已关闭）**：[agent-turn-control.repo.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/agent-turn-control.repo.ts#L131-L180) 在 `clearPausedAndMaybeQueue` 中统一处理 `PAUSED` 与携带 `pausedAt` 的 `WAITING` 态，真机测试覆盖 `RUNNING -> Pause -> WAITING -> Signal(不唤醒) -> Resume(置 QUEUED 唤醒)` 全链路通过。
4. **P1-2（已关闭）**：将 `createModelAsyncHandsAdapter` 下沉至 [model-async-hands.adapter.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/adapters/model-async-hands.adapter.ts) 供 `api` 与 `agent-worker` 共享，并在 [app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L1152-L1178) 注入 `handsDispatcher`、`creditQueryPort` 与 `meteringService`。真机 `buildApp` HTTP 测试验证 `POST /turns/:turnId/cancel` 真实触发 `handsDispatcher.cancelExecution` 并收敛终态。
5. **P1-3（已关闭）**：同步更新 3 个受 962 破坏性契约影响的既有真机集成测试，并新增 [agent-reconcile-billing-and-hands.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/agent-reconcile-billing-and-hands.pg-redis.integration.test.ts) 补齐 AC-01(`temp_hire`)、AC-03(`model_async_jobs` `completionRegistry`)、AC-04(全 4 类超时 + `TIMER`)、AC-05(真实计费 + 并发 TOCTOU)、AC-06(含私域阻塞)、AC-07(已认领 409 + 撤回不合并)、AC-08(联动取消 + HTTP + Webhook 验签)。
6. **P2-1 / P2-2 / P2-3（已关闭）**：COPY-02/04/05 已严格对齐 PRD §8 定稿文案；`CANCELLING` 态 `MANUAL_RECONCILE` 72h 超时改为调用 `markCancelled` 落 `CANCELLED`；修复两份 962 测试清理逻辑补充 `SET LOCAL app.is_platform_admin = 'true'` 突破 RLS 静默零删，并清理本地 PG 残留脏数据，验证测试后 `agent_turns` 残留数为 `0`。

---

## 2. 复评验证证据

### 2.1 全量静态与真机验证结果

| 验证项 | 命令 | 退出码 | 实际观察 |
|---|---|---|---|
| 全仓 TypeScript 类型检查 | `pnpm typecheck` | `0` | 16 包 27/27 任务全部通过 |
| 工程与 UI 静态约束门禁 | `pnpm check:constraints` | `0` | 通过（SQL: 24, TS: 922, UI: 395；16/16 约束单测全绿） |
| API Agent 真机 PG+Redis 集成测试（6 文件） | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api exec vitest run --fileParallelism=false test/agent-wait-signal-and-control.pg-redis.integration.test.ts test/agent-reconcile-billing-and-hands.pg-redis.integration.test.ts test/agent-hitl-presets-skills-replay.pg-redis.integration.test.ts test/agent-runtime.pg-redis.integration.test.ts test/agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts test/merchant-workbench-approvals.pg-redis.integration.test.ts` | `0` | **6/6 文件、33/33 用例全部通过**（含 `merchant-workbench-approvals` 5/5 全绿） |
| `capability-hub` 真机 PG+Redis 回归 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/capability-hub exec vitest run src/services/capability-billing-oauth.pg-redis.test.ts src/services/capability.pg-redis.test.ts` | `0` | **2/2 文件、8/8 用例全部通过** |
| `agent-runtime` 全量测试（含 963 真机 PG） | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/agent-runtime test` | `0` | **6/6 文件、31/31 用例全部通过**（含 `durable-runtime.pg-redis.integration.test.ts` 5/5） |
| `shared` & `web-merchant` 全量单测 | `pnpm --filter @lingshu/shared test && pnpm --filter @lingshu/web-merchant test` | `0` | `shared` 全绿、`web-merchant` 22/22 文件 100/100 通过 |
| 本地 PG 测试数据零残留核查 | `SELECT COUNT(*) FROM agent_turns`（`app.is_platform_admin = 'true'`） | `0` | 残留记录数 = `0` |

### 2.2 验收标准（AC-01 ~ AC-08）最终覆盖矩阵

| AC | 实现状态 | 真机测试覆盖状态 | 复评结论 |
|---|---|---|---|
| **AC-01**（HITL/OAuth 原位恢复 + `temp_hire` + 去 `resume-handler.ts`） | 已完成 | 已全覆盖（动态工具预加载 + `temp_hire` `stepSeq=0` + 既有 971/972 回归全绿） | 通过 |
| **AC-02**（10 并发 `signalTurn()` 幂等与全齐唤醒） | 已完成 | 已全覆盖（10 并发零死锁） | 通过 |
| **AC-03**（Brain–Hands `model_async_jobs` 闭环与槽位释放） | 已完成 | 已全覆盖（`createAgentHandsCompletionHandler` -> `signalTurn()` -> 跨 Worker 原位回填） | 通过 |
| **AC-04**（统一 Deadline 守护分类超时与 Hold 释放） | 已完成 | 已全覆盖（`HITL_APPROVAL`、`OAUTH_AUTH`、`MANUAL_RECONCILE`、`ASYNC_TOOL_HANDS`、`TIMER` 及 COPY-04/05） | 通过 |
| **AC-05**（L4 异常核实卡契约与三态裁决 + 权限） | 已完成 | 已全覆盖（真实 `CreditService` 扣费/释放、并发 TOCTOU、`CANCELLING`+`RETRY` 409、`personalOnly` 403、`RETRY` 复用 Hold） | 通过 |
| **AC-06**（`Steer` + `Pause/Resume` + 私域隔离） | 已完成 | 已全覆盖（`RUNNING->Pause->WAITING->Signal->Resume`、`WAITING`+`Steer` 不唤醒、`COALESCE_NEXT` 队首 `PAUSED` 阻塞队尾） | 通过 |
| **AC-07**（工作台/私域排队 `PATCH`/`DELETE`） | 已完成 | 已全覆盖（未认领编辑/撤回、私域 `PATCH` 409、已认领 `RUNNING` 409、撤回后新消息开新 Turn） | 通过 |
| **AC-08**（`Cancel` 30s 核实三分支 + 审批/授权联动 + Webhook） | 已完成 | 已全覆盖（`buildApp` HTTP 取消调用 `handsDispatcher`、`ALREADY_COMPLETED` 实扣积分、联动取消审批/授权单、Webhook SHA-256 验签） | 通过 |

---

## 3. 发现项关闭台账

| 编号 | 严重度 | 复评状态 | 复核依据 |
|---|---|---|---|
| **P0-1** | P0 | **已关闭** | [agent-hold-settle.helper.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hold-settle.helper.ts) + 真机测试 `P0-1 & P0-2` / `P0-1 & AC-08` 实扣积分断言通过 |
| **P0-2** | P0 | **已关闭** | [agent-reconcile.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-reconcile.service.ts#L93-L220) 先锁行抢占后事务外 I/O + `CANCELLING`+`RETRY` 返 409，真机并发测试通过 |
| **P1-1** | P1 | **已关闭** | [agent-turn-control.repo.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/agent-turn-control.repo.ts#L131-L180) 处理 `WAITING` + `pausedAt !== null`，真机测试通过 |
| **P1-2** | P1 | **已关闭** | [model-async-hands.adapter.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/adapters/model-async-hands.adapter.ts) + [app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L1152-L1178) 注入，真机 HTTP 测试通过 |
| **P1-3** | P1 | **已关闭** | 3 个既有回归测试已同步更新，新增 6 组真机集成测试，全部 6+2+6 文件全绿 |
| **P1-4** | P1（非阻断） | **挂起至 961** | 按范围留待同批前端 Feature 961 统一切换 `/turns/:turnId/cancel` 与审批回执契约（若 962 需先于 961 独立发版，需补齐 [agent-api.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/api/agent-api.ts#L153)、[ApprovalDetailDrawer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/approvals/ApprovalDetailDrawer.tsx#L57)、[useWorkbenchController.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/useWorkbenchController.ts#L566)） |
| **P2-1** | P2 | **已关闭** | [turn-recovery.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/turn-recovery.ts#L154) 与 [agent-wait-deadline-sweep.handler.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts#L189-L193) 已严格对齐 PRD §8 COPY-02/04/05 |
| **P2-2** | P2 | **已关闭** | [agent-wait-deadline-sweep.handler.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts#L236-L241) `CANCELLING` 态 72h 超时改落 `CANCELLED` |
| **P2-3** | P2 | **已关闭** | 清理本地共享 PG 15 个历史测试残留租户，并在两份 962 集成测试 `afterAll` 补充 `SET LOCAL app.is_platform_admin = 'true'`，实测跑完后 `agent_turns` 残留数为 `0` |

---

## 4. 剩余条件与后续动作

- **合并前置条件**：无阻断缺陷。若 Feature 962 与 Feature 961 同批交付，可直接结项进入 961 实施；若 962 需独立部署于 961 之前，请先补齐 P1-4 的 3 处前端最小防崩对齐。
