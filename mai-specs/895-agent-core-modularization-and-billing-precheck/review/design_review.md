# Feature 895 独立架构评审报告（PRD & 技术方案）

> 评审角色：首席架构师（`architecture-review`） | 日期：2027-01-01 | 状态：**全部 P0/P1/P2 已采纳修正，复核通过**

[返回需求简报](../BRIEF.md) · [技术方案](../design/TECH_DESIGN.md)

## 一、评审结论

- **初评结论**：需要修改（4 P0 / 5 P1 / 3 P2）。
- **复核结论**：**通过**（全部 4 P0 + 5 P1 + 3 P2 已逐项修正并回写至 [PRD.md](../spec/PRD.md) 与 [TECH_DESIGN.md](../design/TECH_DESIGN.md)）。

## 二、发现与闭环台账

| 编号 | 级别 | 发现摘要 | 修正闭环 | 状态 |
| --- | --- | --- | --- | --- |
| P0-1 | P0 | `apps/api/src/modules/viral/viral.module.ts:59-64` 漏修 `creditGate`，REST API 仍绕过 `FROZEN` 与退款暂停桶 | 在 `@lingshu/core-domains/viral` 抽取公共 `createViralCreditGateAdapter(creditQueryPort)`，API 与 Worker 统一复用 | 已修正 |
| P0-2 | P0 | `MeteringService.settleCommit` 无 `idempotencyKey`，`releaseHold` 字段为 `failureReason` 且需传 `forceCancel: true` 防 409 | 修正 `GeoCreditDeductPort` 与 `createGeoMeteringCreditAdapter` 签名，显式传 `failureReason` + `forceCancel: true` | 已修正 |
| P0-3 | P0 | `prepareRenderJob` 并发幂等竞态下 `catch` 可能误释放获胜者 Hold；其他方法缺 `holdHandled` 防双释放 | `prepareRenderJob` `catch` 释放前复查 DB 确认未被已落库任务绑定；全方法引入 `holdHandled` 守卫 | 已修正 |
| P0-4 | P0 | `retryDeconstructTask` 缺失独立幂等键，静态 `taskId` 会阻断同一任务第二次重试 | 扩展 `retryDeconstructTask(ctx, taskId, opts?: { idempotencyKey?: string })`，缺省生成独立 `attemptKey` | 已修正 |
| P1-1 | P1 | `createLegalAuthorityService` 有 4 处生产装配点（含 `job-worker` 2 处），且参数类型需为 `Pick<CreditQueryPort, 'getSpendableSummary'>` | 全部 4 处装配点统一注入 `creditQuery` 并对齐类型签名 | 已修正 |
| P1-2 | P1 | `geo-probe` `CLOUD_LIGHT` Hold 须避开 `TRIAL` 免费首诊与幂等 `deduped` 路径 | 明确在 `sub.planCode !== 'TRIAL'` 且 `!deduped` 后、进入 `cloudSearch` 前建 Hold，异常闭合 `FAILED` 并释冻 | 已修正 |
| P1-3 | P1 | `generateDrafts` 将 LLM 与合规移出事务后，写事务需二次校验 `task` 存在性与撤权 | 拆为「只读事务 1 → 事务外 AI + 合规 → 短写事务 2 二次校验并落库」 | 已修正 |
| P1-4 | P1 | `text-content-secondary` 非合法 Token；`LiquidActionHostAdapter.onHitlDecide` 缺 `conflictSynced`；按钮需全量禁用并兼容 `plain` | 改为 `text-content-muted`；同步更新 `liquid-action-button.tsx` 类型；`conflictSyncing` 切回 `preview` 并禁用全按钮 | 已修正 |
| P1-5 | P1 | 明确与既有 `agent-hitl.helpers.ts`/`agent-projection.helpers.ts` 单向依赖边界，`wiring/*` 禁止互引 | 已在技术方案 §1.2 与 §2.3 明确定义单向依赖约束 | 已修正 |
| P2-1~3 | P2 | `viral-draft` 抽私有 Hold 守卫、`mapPackDeps.creditPrecheck` 顺手对齐 `getSpendableSummary`、修正行数基线 | 已全部纳入实施范围与方案文档 | 已采纳 |
