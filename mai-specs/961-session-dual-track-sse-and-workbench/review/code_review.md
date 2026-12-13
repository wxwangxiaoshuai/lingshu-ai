# Feature 961 代码评审报告（Code Review）

> 评审对象：Feature 961（Session 级双轨 SSE 实时流网关与商家端工作台升级 · L4） | 需求真源：[PRD.md](../spec/PRD.md)（AC-01 ~ AC-11） | 设计依据：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[design_review.md](../review/design_review.md) | 评审日期：2026-12-13

---

## 1. 总体结论

- **评审结论**：**有条件合并**（2026-12-13 复评更新：原 3 项阻断合并的 P1 及 P2-1、P2-2 已全部修复并通过单测/构建/门禁验证）
- **核心依据**：
  1. **架构与真机核心链路扎实**：PG `seq` 事实轨 + Redis Pub/Sub `:live` 预览轨双轨解耦、共享 `AgentSseStreamHub`（单 Pub/Sub 连接 + 503 限流）、50 条逆序窗口分页防孤立附属事件、`agent.utility` 策略与 963/962 底座 D7/D8 全量修复、旧 `runId`/`resumeRunId`/`activeRunId` 静态清零（AC-10）、`pnpm check:constraints`（U1–U5 / U7 / U8 / T1 / T2）以及 961 真机 PG 16 + Redis 7 集成测试均已通过。
  2. **原 P1-1 ~ P1-3 与 P2-1 ~ P2-2 已全部修复闭环**：崩溃恢复 `a2uiMessage` 刷新回放、运行中流式吐字点击「发送」/「发送纠偏」、`ManualReconcileCard` 非 `personalOnly` 无权与只读态锁定文案、只读态保留控制条/排队条、`WAITING` 态展示「暂停」按钮均已完成最小修复并补齐对应单测，受影响包重新构建与真机集成测试全绿。
  3. **合并成立条件（工作区混杂前置条件）**：当前工作区（`HEAD = 66dffee`，无 staged）同时包含 Feature 957 未完成的跨端 UI 改造，导致 `apps/web-merchant` 的 4 个认证页触发 `tsc` 报错。合并/提交 961 前必须剥离非 961 改动，确保全仓 `pnpm -r typecheck && pnpm -r build` 通过。

---

## 2. 范围、基线与验证证据

### 2.1 比较基线与范围界定

- **Git 基线**：`HEAD = 66dffee`（`main`），无 staged 修改；工作区共 141 个已修改文件 + 16 个未跟踪文件，其中混杂了 **Feature 961** 与 **Feature 957（跨端 UI 精修）** 等未提交变更。
- **本次评审范围**：聚焦 Feature 961（`TECH_DESIGN.md §5` T1–T7 归属文件及直接上下游），包含 `packages/shared`、`packages/db`、`packages/model-runtime`、`packages/agent-runtime`、`packages/ui`、`apps/api`、`apps/agent-worker`、`apps/job-worker`、`apps/web-merchant`、`apps/web-admin`（画廊与能力 API）。

### 2.2 已执行检查与结果

| 检查项 | 执行命令（工作目录：仓库根） | 退出码 | 实际观察 |
|---|---|---|---|
| 工程与 UI 约束门禁 | `pnpm check:constraints` | `0` | 通过（SQL: 24, TS: 950, UI: 420；T1/T2、U1–U5/U7/U8 全绿） |
| 旧路径清零检索（AC-10） | `grep -rnE "(/runs/:runId/stream\|/runs/:runId/cancel\|consumeAgentRunSse\|\bnextRunId\b\|\bresumeRunId\b\|\bactiveRunId\b\|agentRunStream\|\bcancelRun\b)" packages apps` | `0` | 业务代码引用为 **0**（仅剩注释与无关测试局部变量 `agent-zombie-sweep.test.ts:39`） |
| 后端与共享包类型检查 | `pnpm --filter @lingshu/agent-runtime --filter @lingshu/api --filter @lingshu/agent-worker --filter @lingshu/job-worker typecheck`（加全仓前半段） | `0` | `shared / db / ui / model-runtime / agent-runtime / api / agent-worker / job-worker / web-admin` 全部通过 |
| 全仓类型检查 | `pnpm -r typecheck` | `2` | 仅因 Feature 957 未完成的 `apps/web-merchant/src/pages/{InviteJoin,MerchantForgotPassword,MerchantLogin,MerchantRegister}Page.tsx` 报错；961 归属文件 0 报错 |
| 前端与共享单测（复评复跑） | `pnpm --filter @lingshu/ui test && pnpm --filter @lingshu/web-merchant test` | `0` | `ui` 20 files / 130 tests 全绿、`web-merchant` 22 files / 101 tests 全绿（含新增 P1-2 / P1-3 / P2-1 / P2-2 用例） |
| Runtime 单测与构建（复评复跑） | `pnpm --filter @lingshu/agent-runtime exec vitest run src/core/turn-recovery.test.ts src/agent-plugins.test.ts src/core/runtime-hardening.test.ts && pnpm --filter @lingshu/agent-runtime --filter @lingshu/ui typecheck && pnpm --filter @lingshu/agent-runtime --filter @lingshu/ui build` | `0` | `turn-recovery` 6/6（含新增 P1-1 用例）、`agent-plugins` 7/7、`runtime-hardening` 9/9 通过；`typecheck` 与 `build` 全绿 |
| 真机 PG+Redis 集成测试（961 核心） | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api exec vitest run test/agent-session-dual-track-sse.pg-redis.integration.test.ts`（复评重跑）及初审全套 961 集成测试 | `0` | `agent-session-dual-track-sse` 3/3 复跑全绿；初审全套（`agent-hitl-edge-cases-and-sse` 8/8、`agent-runtime` 5/5、`agent-hitl-presets-skills-replay` 4/4、`merchant-workbench-approvals` 5/5、`agent-hardening` 4/4）均通过 |
| Runtime & Job-Worker 真机测试 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/agent-runtime exec vitest run src/adapters/durable-runtime.pg-redis.integration.test.ts && pnpm --filter @lingshu/job-worker test` | `0` | `durable-runtime` 5/5、`job-worker` 5/5 通过 |

### 2.3 AC 覆盖映射摘要

| AC | 核验状态 | 证据 / 缺口说明 |
|---|---|---|
| AC-01（短断线 PG `seq` 精确追平、预览无 `id`） | **通过** | `agent-session-dual-track-sse.pg-redis.integration.test.ts` 真机通过 |
| AC-02（`snapshot.reset` >200 阈值与 50 条上翻分页） | **通过** | `agent-event.repo.ts` + `agent-session-dual-track-sse.pg-redis.integration.test.ts` 真机通过 |
| AC-03（双端实时一致同步） | **通过（后端）/ 待浏览器走查** | 真机双连接集成测试通过；浏览器双标签页实操走查待补 |
| AC-04（运行中默认排队 & 插入纠偏 Steer） | **通过（复评闭环）** | P1-2 已修复：`WorkbenchComposer` 在存在 `activeTurn` 时向 `AiChatComposer` 传 `isStreaming={false}` 与 `sendLabel`，`workbench.test.tsx` 补测通过 |
| AC-05（排队原位编辑、撤回与 409 收敛） | **通过（组件+后端）** | `workbench-session-controls.test.tsx` + 后端控制面；控制器 409 单测待补（P2-4） |
| AC-06（暂停 / 继续 / `CANCELLING`） | **通过（复评闭环）** | P2-2 已修复：`WAITING` 三子态均展示「暂停」与「停止」按钮，`workbench-session-controls.test.tsx` 补测通过 |
| AC-07（异常核实卡三态、权限、409、刷新不复活） | **通过（复评闭环）** | P1-1 与 P1-3 已修复：`session-format.ts` 兼容 `a2uiMessage` 回放且去重、`ManualReconcileCard` 补齐无权/只读锁定与文案，`turn-recovery.test.ts`、`workbench-session-controls.test.tsx` 与真机集成测试全绿 |
| AC-08（非人工等待态原位感知） | **通过** | `WorkbenchTurnControlBar` 覆盖 COPY-03 / COPY-04 / COPY-07 |
| AC-09（503 限流、跨租户 404、切店防串流） | **通过** | 真机集成测试 + `workbench.test.tsx` 通过 |
| AC-10（旧路径彻底清零） | **部分通过（工作区混杂）** | 旧路径静态检索为 0；全仓 `typecheck/build` 受工作区 957 未完成文件阻塞 |
| AC-11（UI 门禁与 `web-design-guidelines` 审计） | **通过** | `pnpm check:constraints` 全绿；离线逐行审计 0 P0 / 0 P1（见 §5） |

---

## 3. 关键发现

> **P0（阻断）**：无。

### P1（重要 — 均已于 2026-12-13 复评关闭）

#### ~~P1-1~~ [已修复并验证]：`projectDisplayMessages` 遗漏 `a2ui/surface` 的 `a2uiMessage` 键，导致崩溃恢复生成的异常核实卡刷新后消失

- **位置**：[session-format.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/session-format.ts#L255-L259)
- **复核依据**：已合并为统一读取 `evt.data['message'] ?? evt.data['a2uiMessage'] ?? evt.data['a2uiCard']` 并调用 `upsertSurfaceIntoMessages`；[turn-recovery.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/turn-recovery.test.ts#L429-L465) 已补测 L4 恢复实际写入事件回放及同 `manual_reconcile` 组件 ID 覆写去重（6/6 通过），重新构建 `@lingshu/agent-runtime` 后 `apps/api` 真机集成测试 3/3 通过。

#### ~~P1-2~~ [已修复并验证]：流式输出时 `WorkbenchComposer` 将发送按钮替换为「停止生成」，阻断点击发送排队消息或「发送纠偏」

- **位置**：[WorkbenchComposer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx#L225-L242)
- **复核依据**：存在 `props.activeTurn` 时向 `AiChatComposer` 透传 `isStreaming={false}` 与 `sendLabel={isSteerMode ? '发送纠偏' : '发送'}`；[workbench.test.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/workbench.test.tsx#L289-L364) 已补测 `RUNNING` 且流式吐字中默认发送与切换「插入纠偏」后点击「发送纠偏」触发 `onSend`（15/15 通过）。

#### ~~P1-3~~ [已修复并验证]：`ManualReconcileCard` 在非 `personalOnly` 且无权（`canDecide === false`）时未禁用操作，且只读态文案失准

- **位置**：[manual-reconcile-card.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/ai/manual-reconcile-card.tsx#L93-L100) & [L145-L148](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/ai/manual-reconcile-card.tsx#L145-L148)
- **复核依据**：已改为 `lockedByPermission = props.canDecide === false || props.readonlyMode === true`，并按 `readonlyMode`（「当前会话只读」）、`personalOnly`（「仅发起人本人可核实」）与其余无权（「仅发起人或同门店店长/老板可核实」）区分展示；[workbench-session-controls.test.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/ai/workbench-session-controls.test.tsx#L120-L202) 已补齐两个分支断言（6/6 通过）。

### P2（非阻断建议）

| 编号 | 状态 | 位置 | 问题与复核说明 |
|---|---|---|---|
| **P2-1** | **已修复并验证** | [WorkbenchComposer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx#L200-L228) | 已将 `WorkbenchTurnControlBar` 与 `WorkbenchQueueStrip`（带 `readonlyMode`）移至 `disabledReason` 分支之前，仅隐藏输入区；`workbench.test.tsx` 补测通过。 |
| **P2-2** | **已修复并验证** | [workbench-turn-control-bar.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/ai/workbench-turn-control-bar.tsx#L79-L90) | `WAITING` 分支已补充 `showPause = true`；`workbench-session-controls.test.tsx` 补测通过。 |
| **P2-3** | 保留（非阻断） | [agent-sse-hub.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-sse-hub.ts#L60-L76) | 同一频道并发首次订阅时，第二个订阅者不会等待首个订阅者的 `await pubsub.subscribe(channel)` 完成即提前返回（虽有 15s keepalive 兜底扫 PG）。建议后续按频道缓存 `subscribePromise` 供并发订阅者 `await`。 |
| **P2-4** | 保留（非阻断） | [workbench.test.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/workbench.test.tsx) | 缺少 `useWorkbenchController` 针对 961 双轨事件、409 冲突收敛与 `loadEarlierMessages` 的控制器级单测，可作为后续回归增强。 |

---

## 4. 待验证事项（合并前置条件）

1. ~~修复 P1-1 ~ P1-3 后复跑受影响测试~~（**已完成**）。
2. **隔离工作区中 Feature 957 未提交变更并验证全仓构建（合并必选）**：拆分 961 与 957 改动后，在干净的 961 分支/提交集上执行 `pnpm -r typecheck && pnpm -r build` 验证 AC-10 全绿。
3. **浏览器双标签页实操走查（业务验收）**：启动本地 `api` + `agent-worker` + `web-merchant`，在双标签页验证 AC-03（≤ 1s 同步）、AC-02（长会话滚顶锚点不跳动）与管理端 `/ui-preview` 画廊渲染。

---

## 5. UI 双 Skill 门禁审计记录（AC-11）

- **`lingshu-ui-ux`**：`pnpm check:constraints` 全绿（U1–U5 / U7 工作台零抽屉 / U8 A2UI 禁直调网络 / 文案去研发化全部达标）。
- **`web-design-guidelines` 离线逐行审计（961 变更前端文件，0 P0 / 0 P1）**：
  - `packages/ui/src/ai/manual-reconcile-card.tsx:29-45` — P2：日期时间格式化建议改用 `Intl.DateTimeFormat`；其余 `aria-hidden`、`aria-label`、`name`、`autoComplete="off"`、`spellCheck={false}`、`tabular-nums`、`AlertDialog` 确认均合规。
  - `packages/ui/src/ai/workbench-turn-control-bar.tsx` — ✓ pass（`role="status" aria-live="polite"`、`motion-safe:animate-spin`、`min-w-0 truncate`、`tabular-nums`）。
  - `packages/ui/src/ai/workbench-queue-strip.tsx` — ✓ pass（Enter/Esc 键盘操作、`aria-expanded`、`aria-label`、`autoComplete="off"`）。
  - `apps/web-merchant/src/pages/workbench/WorkbenchMessageFeed.tsx` — ✓ pass。
  - `apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx` — ✓ pass（a11y 层面无 P0/P1；交互逻辑问题已归入 P1-2 / P2-1）。
