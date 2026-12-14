# 960 独立代码评审 · 2026-12-14（终评 · 结项通过）

**建议合并，允许结项。** 首轮评审的 3 项 P1 合并阻断项、1 项 P2 查询范围项以及 AC-07 跨进程 OTel/OTLP 接线均已完成修复与验证，44 项单元测试与真机集成测试（PG + Redis + 本地 OTLP/HTTP Collector）、16 项工程与 UI 约束门禁、受影响包构建/类型检查与 `docker compose --profile observability` 配置校验全部通过。

依据 standard BRIEF、PRD AC-01～10、技术设计、设计评审与测试计划。基线为 `2fdef7b` 与当前工作区（按 960 委派、交接、观测与 OTel 调用链划界，不包含并发改动中的 957 与无关 `kyb/` 变更）。终评前 `git diff HEAD` 的 SHA-1 为 `df525fef0e104c19a4f1dca8728f99f2e3a8dd07`，未跟踪文件逐个 `shasum` 汇总为 `0fcadb869a1f563d28417362ac0fe8b61f479166`。

## 阻断项与关键点终评（全部关闭）

1. **P1 · AC-01～04（已关闭）：模型端真实委派与交接贯通、拒绝语义与重放幂等。**
   - `packages/agent-runtime/src/core/engine.ts:178-187` 按 `depth < 2` 挂载 `delegate_to_agent` / `handoff_to_agent` 并收窄子线程工具；`collaboration-call.ts:6-35` 服务端独立绑定身份、租约、步号与预算；`apps/agent-worker/src/worker-app.ts:317-337` 与 `turn-poller.ts:384-390` 完成生产端口装配与透传。
   - `packages/agent-runtime/src/core/tool-plane.ts:339-368` 将 `{ ok: false }` 业务拒绝准确标为 `ok: false` 与明确 `errorCode`，杜绝拒绝报成功；`turn-recovery.ts:357-381,475-491` 聚合 `SYNC_WAIT` 结果并修复 `hasChildThreadForDelegation` 传 `delegationId`；`pg-delegation-handoff.adapter.ts:163-320` 保障同批重放幂等不误限并发、不重复推卡；`agent-turn-control.service.ts:318-342` 级联取消 `SYNC_WAIT` 子任务并收敛账本与线程指针，跳过 `ASYNC_DELEGATE`。
2. **P1 · AC-02（已关闭）：待汇总列表（`asyncInboxItems` / `asyncInboxCount`）全链路贯通。**
   - 贯通 `packages/shared/src/agent.ts:285`、`agent-session.service.ts:313-314`、`agent-session-snapshot.service.ts:259-260,440-441`、`workbench-sse-reducer.ts:32-33,226-240`、`useWorkbenchController.ts:362-366` 与 `WorkbenchPage.tsx:178`，真实 PG + Redis 集成测试与前端 reducer 单测均通过。
3. **P1 · AC-06（已关闭）：Fork 沙箱按线程、轮次与步骤精确隔离证据与答案。**
   - `packages/agent-runtime/src/adapters/fork-sandbox.ts:102-371` 精确按 `targetThreadId` + `targetTurnId` + `fromStepSeq` 切片上下文与匹配历史证据，兼容 `data.text`/`data.content` 并在缺失时明示，已以两轮同参不同版本 + 并行子线程验证 `PINNED_EVIDENCE`、`LIVE_REQUERY`、平台零扣费与原会话零篡改。
4. **P2 · AC-05（已关闭）：TaskGraph 仓储按轮次子树收敛并消除单连接并发告警。**
   - `packages/db/src/repositories/agent-task-graph.repo.ts:35-205` 支持目标 Turn 1～2 层子树收敛（含无委派 Turn）并改为单事务顺序查询。
5. **AC-07（已闭环）：跨进程 W3C `traceparent` 与 OTel GenAI OTLP/HTTP 接线 + 可选 Phoenix profile。**
   - `apps/api`（`env.ts`、`error-handler.ts`、`auth-guard.ts`、`app.ts`、`agent.service.ts`）解析/派生 `traceparent`、上报 HTTP Span 并将 `traceparent` 写入 Turn `executionOptions`；`apps/agent-worker`（`env.ts`、`worker-app.ts`、`turn-poller.ts`）派生 Turn 子 Span 并上报 `invoke_agent` Span，停机优雅 `flush`；`docker-compose.yml` 新增可选 `profiles: ["observability"]` 的单容器 Arize Phoenix。

## 终评验证记录（退出码均为 0）

- **构建与类型检查**：`@lingshu/db`、`@lingshu/agent-runtime` 执行 `pnpm build` 通过；`@lingshu/shared`、`@lingshu/db`、`@lingshu/agent-runtime`、`@lingshu/agent-worker`、`@lingshu/web-merchant`、`@lingshu/web-admin` 执行 `pnpm typecheck` 0 错误（`apps/api` 中 960 改动文件本身零类型错误；无关模块 `kyb/` 存在并发改动中的编译报错，未纳入 960 范围）。
- **门禁与配置校验**：`pnpm check:constraints`（SQL: 26, TS: 1008, UI: 457，16/16 规则与 UI 规范校验通过）、`git diff --check` 通过、`docker compose --profile observability config --services` 通过。
- **单元测试（39/39 通过）**：
  - `packages/shared`: `trace-context.test.ts` (4/4)
  - `packages/agent-runtime`: `turn-recovery.test.ts` (6/6) + `multi-agent-l5.test.ts` (8/8)
  - `packages/ui`: `delegation-handoff-cards.test.tsx` (3/3)
  - `apps/web-merchant`: `collab-inspect.test.ts` (2/2) + `workbench.test.tsx` (15/15)
  - `apps/web-admin`: `admin-agent-observability.test.tsx` (1/1)
- **真机集成测试（5/5 通过，PG + Redis 含 `afterAll` 零残留清理）**：
  - `apps/api`: `agent-collab-handoff-observability` (3/3) + `otel-traceparent-collector` (1/1)
  - `apps/agent-worker`: `pg-delegation-handoff` (1/1)
- **后续运营/演进提示（非阻断）**：长会话 TaskGraph 压测、真实登录态双端多视口/读屏走查、以及 `MonitoringAndBreakerTab.tsx` / `SessionTaskGraphDetailView.tsx` 后续按面板拆小可随运维演进跟进。
