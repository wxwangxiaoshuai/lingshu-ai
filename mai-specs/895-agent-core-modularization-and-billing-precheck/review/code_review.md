# Feature 895 代码评审报告

> 评审角色：资深软件架构师（`code-review` + `lingshu-ui-ux` + `web-design-guidelines` 离线逐行审计） | 日期：2027-01-01 | 最终结论：**APPROVE（0 P0 / 0 P1）**

[返回需求简报](../BRIEF.md) · [技术方案](../design/TECH_DESIGN.md)

## 一、总体结论

- **初评结论**：`REQUEST_CHANGES`（0 P0 / 2 P1 / 3 P2）。
- **复评结论**：**`APPROVE`**（全部 2 项 P1 与 2 项可修复 P2 已精准修复并通过构建、L3 静态门禁与真机 PG 16 + Redis 7 回归验证）。

## 二、发现与闭环台账

| 编号 | 级别 | 位置与问题摘要 | 修正闭环 | 状态 |
| --- | --- | --- | --- | --- |
| CR-01 | P1 | `viral-draft.service.ts` `prepareRenderJob` `catch` 查库失败时 `.catch(() => null)` 与无记录混为一谈，可能 `forceCancel` 误释放并发获胜者 Hold | 引入 `lookupOk` 布尔区分，仅在 `lookupOk && (!winner || winner.holdId !== hold.holdId)` 时释放 Hold，查库失败交由后台过期兜底 | 已关闭 |
| CR-02 | P1 | `geo-probe.service.ts` `coldStartDiagnose` & `triggerProbe` 先 `settleCloudProbeHold` 再在 `try/catch` 外落库，落库失败导致已扣分且探针永久 `PENDING` | 将结果落库事务移入 `try` 块且置于 `settleCloudProbeHold` 之前，并引入 `coldResultsPersisted`/`probeResultsPersisted` 守卫 | 已关闭 |
| CR-03 | P2 | `viral-draft.service.ts` `retryDeconstructTask` 外部 AI 失败时仍覆写 `status: 'DRAFTING'` | `aiFailed === true` 时跳过 `updateTask` 写事务，释放 Hold 后直接返回原任务 `found` | 已关闭 |
| CR-04 | P2 | `useWorkbenchController.ts` 409 分支漏调 `onRefreshBadgeRef`；`hitl-approval-card.tsx` L2 `autoApproveFuture` Checkbox 未在 `conflictSyncing` 态禁用 | 已补调 `void onRefreshBadgeRef.current()` 并为 Checkbox 增加 `disabled={isActionDisabled}` | 已关闭 |
| CR-05 | P2 | 3 个拆分后主文件行数（`tool-plane.ts` 499、`agent-hitl.service.ts` 483、`agent-session-snapshot.service.ts` 624）略高于 ≤ 380 行理想目标，但已削减 53%–59% 且边界清晰 | 接受现状避免过度碎片化，记录真实行数基线 | 已确认接受 |

## 三、`web-design-guidelines` 离线逐行审计结论

- `packages/ui/src/ai/hitl-approval-card.tsx`：`role="status"`、`aria-live="polite"`、规范省略号 `…`、合法语义 Token（`bg-surface-subtle text-content-muted border border-hairline`）、全按钮与 Checkbox 禁用联动——**0 P0 / 0 P1，PASS**。
- `packages/ui/src/ai/liquid-action-button.tsx`：**PASS**。
- `apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`：**PASS**。
