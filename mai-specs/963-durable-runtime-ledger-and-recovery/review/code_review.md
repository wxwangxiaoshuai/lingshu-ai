# Feature 963 代码评审报告（Code Review）

> 评审对象：Feature 963（`mai-specs/963-durable-runtime-ledger-and-recovery`）
> 有效需求来源：[PRD.md](../spec/PRD.md)（AC-01 ~ AC-10） · [TECH_DESIGN.md](../design/TECH_DESIGN.md) · [design_review.md](../review/design_review.md)
> 评审轮次：第 2 轮复评（含本地真机 PG 16 + Redis 7 全量回归与零残留核验） | 复评日期：2026-12-13
> 比较基线：`main@0ebf988` + 当前工作区变更

---

## 1. 总体结论

- **评审结论**：**通过（可合并，全部 P0/P1/P2 项均已闭环）**
- **复评核心依据**：
  - 第 1 轮暴露的 **3 项 P0 阻断缺陷（P0-1 / P0-2 / P0-3）**、**2 项 P1 阻断问题（P1-1 / P1-2）** 及 **P2-1 / P2-2** 均已全部修复并经本地真机 PG 16 + Redis 7 全量复验通过；
  - 复评过程中额外发现并一并修复了 `packages/agent-runtime/src/core/step-loop-tools.ts` 中 `SUSPEND_HITL` / `SUSPEND_AUTH` 挂起分支事件未落入 PG `agent_events` 的隐藏缺陷；
  - 已补齐 **AC-05 真机双 Worker 崩溃接管端到端测试** 与 **AC-09 COS 异步冷归档故障隔离真机测试**；
  - 全仓 `pnpm -r build`、`pnpm -r typecheck`（16/16）、`pnpm check:constraints`（SQL 22 / TS 906 / UI 394，T1/T2 与 U1~U8）以及全部受影响包真机 PG 16 + Redis 7 集成测试 100% 通过，且本地 PG 7 张运行时表核验为严格 **0 残留**。

---

## 2. 第 2 轮真机验证执行记录（PG 16 + Redis 7）

| 检查项 | 执行命令 / 范围 | 退出码 | 实际结果 |
|---|---|---|---|
| 全仓构建与旧产物清理 | `rm -rf apps/*/dist packages/*/dist && pnpm -r build` | `0` | **通过**：16/16 包全量构建成功，旧 `dist/` 残留（P2-2）已清空。 |
| 全仓 Typecheck | `pnpm -r typecheck` | `0` | **通过**：16/16 包零类型错误。 |
| 工程约束与 UI 门禁 | `pnpm check:constraints` | `0` | **通过**：SQL 22、TS 906、UI 394、T1/T2 与 U1~U8（16/16）全部通过。 |
| `@lingshu/shared` 963 单测 | `pnpm --filter @lingshu/shared exec vitest run src/agent-durable.test.ts` | `0` | **通过（3/3）**。 |
| `@lingshu/agent-runtime` 全量真机测试 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/agent-runtime test` | `0` | **通过（6/6 文件，31/31 用例）**：含 `turn-recovery.test.ts`（5/5，P0-2 精确投影断言）与 `durable-runtime.pg-redis.integration.test.ts`（5/5，含 AC-02/03/04/05/07/08 与 P1-1 修复）。 |
| `apps/agent-worker` 全量真机测试 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/agent-worker test` | `0` | **通过（2/2 文件，6/6 用例）**：`launchHeadless` 脑裂彻底修复（P0-1）。 |
| `apps/job-worker` 全量真机测试 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/job-worker test` | `0` | **通过（4/4 文件，8/8 用例）**：含新增 AC-09 `agent-cold-archive.pg-redis.integration.test.ts` 与全量守护任务 BullMQ 真机测试（P1-2）。 |
| `apps/api` 受影响 4 个核心真机套件 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api exec vitest run --fileParallelism=false test/agent-runtime.pg-redis.integration.test.ts test/agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts test/agent-hitl-presets-skills-replay.pg-redis.integration.test.ts test/merchant-workbench-approvals.pg-redis.integration.test.ts` | `0` | **通过（4/4 文件，22/22 用例）**：覆盖 429 套餐并发上限（P0-3）、工作台独立排队、HITL 审批卡落盘与脱敏回放、断连 vs 主动取消与 SSE 续流。 |
| `apps/web-merchant` 回归测试 | `pnpm --filter @lingshu/web-merchant exec vitest run src/pages/workbench/workbench.test.tsx` | `0` | **通过（13/13）**。 |
| 本地 PG 零残留核查 | 查询 `agent_sessions`/`agent_threads`/`agent_turns`/`agent_runs`/`agent_events`/`agent_ledger_entries`/`agent_thread_states` | `0` | **通过**：全部 7 张表行数为 `0`。 |

---

## 3. 验收标准（AC-01 ~ AC-10）复评覆盖矩阵

| AC | 状态 | 第 2 轮证据 |
|---|---|---|
| AC-01（迁移/RLS/清理） | **已通过** | 真机 `0022_durable_agent_runtime_core.sql` 幂等迁移 + PG 元数据核验 + `pnpm check:constraints`（SQL 22）全绿，已消除与 `0021_model_runtime_unified_provider_contract.sql` 重号。 |
| AC-02（三表原子/64KB Spill） | **已通过** | `durable-runtime.pg-redis.integration.test.ts` 真机通过（70KB Spill 回读、COS 故障 fail-closed、CAS 冲突回滚）。 |
| AC-03（排队/私域防抖/积分预检/并发限流） | **已通过** | PG 私域 10 片段封口与幂等真机通过；`apps/api` 真机通过 0 积分 402、工作台独立排队串行、429 `AGENT_CONCURRENCY_LIMITED`。 |
| AC-04（并发抢占与 FencingToken） | **已通过** | 5 并发抢占、租约过期接管递增 `fencingToken`、`AGENT_TURN_FENCING_LOST` 拦截、以及 `headless-launcher.ts` 原子认领均真机通过。 |
| AC-05（5 步崩溃恢复零重复调模型） | **已通过** | 修复 P0-2 字段契约后，新增真机双 Worker 崩溃接管端到端测试（`durable-runtime.pg-redis.integration.test.ts`）验证零重复调模型、账本收口且 PG `agent_events` 展示正文完整。 |
| AC-06（4 级副作用矩阵与防双扣） | **已通过** | `turn-recovery.test.ts` 验证 L2 零二次预冻结、L4 `NEEDS_RECONCILE` 保留原 `billing_hold_id` 且恢复写回 `tool/result.output` 投影完整。 |
| AC-07（毒丸上限 `max_retries`） | **已通过** | `durable-runtime.pg-redis.integration.test.ts` 真机验证超限自动落 `FAILED(TURN_MAX_RETRIES_EXCEEDED)`。 |
| AC-08（CAS 白板与抗 Compaction） | **已通过** | 真机验证 revision 0→1 与并发冲突全事务回滚。 |
| AC-09（COS 异步冷归档与故障隔离） | **已通过** | 新增 `apps/job-worker/src/handlers/agent-cold-archive.pg-redis.integration.test.ts` 真机验证 COS 异常告警隔离、恢复后上传 `.jsonl.zst`、推进 `cold_archived_seq` 且保留 Spill 指针。 |
| AC-10（旧路径清理与全仓门禁） | **已通过** | 旧路径与旧 `dist/` 产物已清空，`build` / `typecheck` / `check:constraints` 及受影响真机集成测试 100% 通过。 |

---

## 4. 第 1 轮问题关闭追踪表

| 编号 | 级别 | 修复摘要与验证位置 | 状态 |
|---|---|---|---|
| **P0-1** | P0 阻断 | `agent-turn.repo.ts` 新增 `claimForHeadlessExecution`；`headless-launcher.ts` 同事务原子认领 Turn 推进 `fencingToken` 并移除 `publishTurnWake`，消除与 `TurnPoller` 双执行脑裂；`apps/agent-worker` 6/6 真机通过。 | **已关闭** |
| **P0-2** | P0 阻断 | `turn-recovery.ts` 将补写字段修正为 `text` / `output` 对齐 `session-format.ts`；`turn-recovery.test.ts` 与 AC-05 真机测试新增 `loopMessages` 与 `projectDisplayMessages` 非空精确断言。 | **已关闭** |
| **P0-3** | P0 阻断 | `agent-turn.repo.ts` 新增 `countActiveThreadsByTenant` / `requeueFenced`；`agent.service.ts` 入口精确拦截跨会话超限返回 `429 AGENT_CONCURRENCY_LIMITED`；`turn-poller.ts` 执行前调用 `acquireConcurrencySlot`（满槽安全退回 `QUEUED`）、心跳同步 `renewLockAndSlot`、`finally` 按持有态释放。 | **已关闭** |
| **P1-1** | P1 重要 | `durable-runtime.pg-redis.integration.test.ts` 修正表名为 `storage_files`、在 `afterEach`/`afterAll` 中注入 `app.is_platform_admin` 穿过 RLS 清理全部测试表，并显式断言 `takeover*.turn.id === receipt.turnId`。 | **已关闭** |
| **P1-2** | P1 重要 | 对齐 4 个 `apps/api` 真机测试与 `apps/job-worker` 集成测试至 963 新契约（`recoveryPolicy`、`SendMessageReceiptDto`、PG `TurnPoller` 消费者、守护任务断言与 RLS 零残留清理），全部 100% 通过。 | **已关闭** |
| **P2-1** | P2 建议 | `agent-event.repo.ts` 新增 `patchEventPayload`，`pg-durable-store.adapter.ts` 支持 `eventPayloadPatches`，`step-loop.ts`/`engine.ts` 将 `finalizeTurnOutput` 合规注解、`BUFFER_BEFORE_SEND` 审改文本、`usagePoints` 与 `turn/end` 原子落盘 PG；顺带补齐 `step-loop-tools.ts` 中 `SUSPEND_HITL`/`SUSPEND_AUTH` 挂起事件落盘 PG。 | **已关闭** |
| **P2-2** | P2 建议 | 已清理并全量重建 `apps/*/dist` 与 `packages/*/dist`。 | **已关闭** |
| **P1-3** | P1 重要 | 已将 `0021_durable_agent_runtime_core.sql` 顺延重命名为 `0022_durable_agent_runtime_core.sql`，同步更新 `BRIEF.md`/`TECH_DESIGN.md`/`CODE_DESIGN.md`/`TECH_DESIGN.html`，并在真机 PG 16 复跑 `pnpm --filter @lingshu/db migrate` 与 `pnpm check:constraints` 通过。 | **已关闭** |

> **存量非 963 项说明**：第 1 轮记录的 `@lingshu/shared/src/model-runtime.test.ts`（2 项）与 `apps/api/test/capability-routes-hitl-replay.pg-redis.integration.test.ts:202`（`CONNECTOR_SSRF_BLOCKED`）属其他并行模块存量问题，不归属且不阻断 Feature 963 合并。
