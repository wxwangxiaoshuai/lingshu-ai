# Feature 916 代码评审与双 UI 审计报告

- **目标 Feature**：`mai-specs/916-admin-agent-observability-redesign`（管理端 Agent 观测与回放全面重构）
- **评审依据**：`spec/PRD.md`、`design/TECH_DESIGN.md`、`AGENTS.md`、`.agents/rules/12-ui-gate.md`、`.agents/skills/lingshu-ui-ux/SKILL.md`、`.agents/skills/web-design-guidelines/references/command.md`

## 1. 总体结论

- **初审结论**：需修复后复评（0 P0、6 P1、9 P2）
- **复评结论**：**通过（Approved / Ready to Merge）**——全部 6 项 P1 与关键 a11y/表单 P2 已逐项修复闭环，单文件均 ≤ 300 行，无 R1 空异常提示，受影响包编译、前端单测、本地真机 PG 集成测试（零残留）与 `pnpm check:constraints` 全绿。

## 2. P1 修复闭环清单

| 编号 | 级别 | 问题摘要 | 修复落点与验证 | 状态 |
|---|---|---|---|---|
| P1-1 | P1 | `CircuitBreakerTab.tsx`（319 行）与 `SessionReplayDetailView.tsx`（318 行）超 300 行红线 | 拆分 `CreateCircuitBreakerCard.tsx` 并精简 `SessionReplayDetailView.tsx`，全目录生产文件均 ≤ 300 行 | 已关闭 |
| P1-2 | P1 | `StepInspectorPanel.tsx` 非终态步骤暴露裸英文枚举且标绿 | 在 `observability-helpers.ts` 沉淀 `formatStepStatus`，统一 `TaskTimeline` 与 `StepInspectorPanel` 中文状态及语义色，并补单测覆盖 `WAITING`/`CANCELLED`/`NEEDS_RECONCILE` | 已关闭 |
| P1-3 | P1 | `SessionReplayListPanel.tsx` 文本检索无防抖与并发竞态保护 | 增加 280ms 防抖与 `reqSeqRef` 竞态保护，避免请求风暴与旧响应覆盖 | 已关闭 |
| P1-4 | P1 | 点击「重置」未清除 URL 中 `agentCode`/`hasError` 下钻参数 | 新增 `onResetDrillFilters` 同步清除 URL 中的 `agentCode`/`toolName`/`hasError` | 已关闭 |
| P1-5 | P1 | `SessionReplayHeaderBar.tsx`「模型日志对账」用 `Button onClick` 而非 `<Link>` | 改用 `<Button asChild><Link to={...}>` 支持 Cmd/Ctrl+Click 与中键新开标签页，并补剪贴板异常提示 | 已关闭 |
| P1-6 | P1 | `CircuitBreakerTab.tsx` 熔断确认缺提交锁（及 `handleKillRun`） | 增加 `submitting` / `killing` 并发提交锁与提交中文态 | 已关闭 |

## 3. 顺带清理的关键 P2 / `web-design-guidelines` 审计项

- `AdminAgentObservabilityPage.tsx`：生效熔断警示条包裹 `aria-live="polite"`；消除空 `catch`（R1），透传 `breakersError` 供熔断页展示。
- `ObservabilityDashboardTab.tsx`：刷新按钮补充「刷新中…」状态，积分数字统一 `.toLocaleString('zh-CN')`。
- `SessionReplayListPanel.tsx`：行操作改为 `variant="secondary"` 并加行级 `aria-label`，输入框补 `name`/`autoComplete="off"`/`spellCheck={false}`。
- `SessionConversationView.tsx`：工具胶囊按钮补 `aria-pressed` 与工具名 `aria-label`。
- `StepInspectorPanel.tsx`：可滚动 `<pre>` 容器补 `tabIndex={0}` 支持键盘滚动。
- `ForkSandboxPanel.tsx`：结果区补 `aria-live="polite"`，写操作拦截清单补展示 `actionType` 与脱敏 `args` 摘要，Textarea 补 `name`/`autoComplete="off"`。
- `admin-agent-observability.test.tsx`：补齐非终态步骤中文映射与熔断只读权限隔离回归测试（8/8 通过）。

## 4. 验收证据

- `pnpm --filter @lingshu/shared build`、`@lingshu/db build`、`@lingshu/agent-runtime build`：全部通过
- `pnpm --filter @lingshu/api exec tsc -p tsconfig.json --noEmit` & `pnpm --filter @lingshu/web-admin typecheck`：0 errors
- 本地真机 PG 集成测试 `packages/db/src/repositories/agent-session-admin.pg.integration.test.ts`：2/2 passed（`afterAll` 零残留）
- 前端单测 `apps/web-admin/src/pages/agent-observability/admin-agent-observability.test.tsx`：8/8 passed
- `pnpm check:constraints`：30/30 + UI 规范校验全绿
- 本地 PG 脏数据清理：已精准清理 `test_closure_*` 遗留 10 条会话/9 条运行/18 条审批/22 条事件记录，清理后计数归零
