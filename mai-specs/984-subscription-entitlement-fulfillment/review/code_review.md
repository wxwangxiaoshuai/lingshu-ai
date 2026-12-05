# 984 订阅生命周期、商业履约与权益中心 — 代码评审报告

> Feature：984 | 有效需求来源：[spec/PRD.md](../spec/PRD.md) | 技术方案：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) | 方案评审：[review/design_review.md](design_review.md) | 复评日期：2026-12-06 | 比较基线：`HEAD@d402a6c` + 当前工作区

[返回需求简报](../BRIEF.md) | [技术方案](../design/TECH_DESIGN.md) | [方案评审](design_review.md)

---

## 1. 总体结论与依据

- **当前复评结论（2026-12-06 复评）**：**建议合并**（首轮 4 项 P1 与 2 项 P2 已全部实质闭环并通过真库回归验收，无剩余阻断项；仅保留 1 项非阻断演进项 P2-3）
- **首轮结论（历史保留）**：修改后重新审查（发现 P1 4 项、P2 3 项）
- **复评核验依据**：
  - 整体架构、单向依赖、零物理外键、`0010` 迁移幂等清洗、994 `beforeRefundCreate`/`afterCommit` 钩子、996 非老板子账号口径对齐、全仓去 KYB 化枚举归零及前端 3 文件 UI 门禁全部合规。
  - 首轮全部 P1（P1-1 ~ P1-4）及 P2-1、P2-2 均已完成最小精准修复并经真实 PostgreSQL + Redis 回归测试验证（`subscription.pg-redis.integration.test.ts` 9/9、`subscription.http.test.ts` 2/2、`order-center.http.test.ts` 10/10、`@lingshu/shared` 19/19、`@lingshu/billing` 33/33、`pnpm check:constraints` 全绿）。

### 复评闭环核验清单（2026-12-06）

| 级别与编号 | 闭环要点 | 源码与测试复核证据 | 状态 |
|---|---|---|---|
| **P1-1** | Add-on 持久化月标价 `monthlyUnitPriceMicros` 防续费/短升长低价资损 | `subscription.types.ts:116`、`subscription-order.service.ts:449`、`subscription-manual.service.ts:93`、`subscription-fulfillment.service.ts:634-635`；`subscription.pg-redis.integration.test.ts` 回归用例断言 `unitPriceMicros === 99_000_000` 及续费 1 月实付 `99_000_000` | **已关闭** |
| **P1-2** | 提前续费禁直接升档（409 `SUBSCRIPTION_UPGRADE_NOT_ALLOWED`）+ 仅恢复续费触发倒序冻结 | `subscription-order.service.ts:514-520`、`subscription-fulfillment.service.ts:593`；回归用例断言提前续费传 `GROWTH` 返回 409 | **已关闭** |
| **P1-3** | `PLAN_RENEWAL`（`previousPeriodEnd` 一致性）与 `ADDON_PURCHASE`（正式生效态）前提冲突校验 | `subscription-fulfillment.service.ts:143-154` 统一抛 `OrderSnapshotConflictError` | **已关闭** |
| **P1-4** | 984 全部 6 处同 `TenantTx` 内并发 `Promise.all` 改为顺序 `await` | `entitlement-sync.service.ts:68-69`、`subscription-fulfillment.service.ts:594-603`、`subscription-refund.service.ts:430-440`、`subscription-lifecycle.jobs.ts`、`subscription.repository.ts:555-596` | **已关闭** |
| **P2-1** | 三大守护任务循环体加单租户 `try/catch` 隔离与 `failedCount` 统计 | `subscription-lifecycle.jobs.ts` 三任务循环体均已隔离 | **已关闭** |
| **P2-2** | 同周期升级（`SAME_CYCLE`）退款还原剩余 `PENDING` 月度计划基数 | `subscription-order.service.ts:396`、`subscription-refund.service.ts:379-382`；回归用例验证退回 `STARTER` 后下月发放 `15,000` 点 | **已关闭** |
| **P2-3** | `manualExtend` 仅靠 `lastOrderId` 判重 | 非阻断 MVP 可接受项，记录待后续演进加固 | **已知保留** |

---

## 2. 范围与证据核对

### 2.1 变更范围与基线
- **Git 基线**：`HEAD@d402a6c`（未提交工作区变更，涵盖 `packages/shared`、`packages/db`、`packages/billing`、`apps/api`、以及 `apps/web-merchant`/`apps/web-admin` 3 个既有枚举同步文件）。
- **已验证证据**：
  - 全仓静态检索 `KYB_TRIAL` / `\bUNVERIFIED\b` / `TRIAL_KYB_990` / `认证体验版` 在 `apps/` 与 `packages/*/src` 归零（保留 `TENANT_UNVERIFIED` 供 993 KYB 门禁）。
  - 真实 PG 执行 `pnpm --filter @lingshu/db migrate` 两次幂等通过。
  - `@lingshu/shared`（19/19）、`@lingshu/billing`（33/33）、`@lingshu/api` 984 及关联测试（7 文件 44/44 串行通过）、`pnpm check:constraints`（SQL: 10, TS: 384, UI: 187 + UI 规则 8/8）全部通过。
- **前端 UI 门禁审查（双 Skill 核查）**：
  - 仅变更 [TenantsPage.tsx:257](../../../apps/web-admin/src/pages/TenantsPage.tsx#L257)、[tenant-labels.ts:5-6](../../../apps/web-admin/src/pages/tenant-labels.ts#L5-L6)、[merchant-session.tsx:120,134-135](../../../apps/web-merchant/src/session/merchant-session.tsx#L120-L135)，纯枚举值与文案同步，零原生控件、零紫色、零 a11y 退化。

### 2.2 验收条件覆盖度核对
| AC | 覆盖状态 | 证据 |
|---|---|---|
| AC-01 ~ AC-10 | 已覆盖 | `subscription.pg-redis.integration.test.ts`（8/8）、`subscription.http.test.ts`（2/2）、`@lingshu/billing` 单测（33/33） |
| 评审边界 P0-1 / P0-3 / P0-4 / P1-1 | 已覆盖 | 退款后 Redis 余额即刻归零、非老板子账号口径、提前续费低配切换、裸退款拦截均已有真库断言 |
| 评审边界 P0-2（5xx 保留 `PENDING` 后异步补回滚）& P0-5（升级退款全量回退与单退合并单 Add-on） | **待补真库用例** | 代码已实现主路径，但集成测试未覆盖同周期升级退款还原计划基数（引出下方 P2-2）与 5xx 异步补回滚 |

---

## 3. 关键发现（按优先级排序）

### P1（阻断合并：必须修复后复评）

#### P1-1：Add-on 落库 `unit_price_micros` 误存首期折算价，导致续费与短升长升级严重低价资损
- **位置**：[subscription-fulfillment.service.ts:618](../../../apps/api/src/modules/subscription/subscription-fulfillment.service.ts#L618)（关联 [subscription-order.service.ts:440-441](../../../apps/api/src/modules/subscription/subscription-order.service.ts#L440-L441)、[subscription.types.ts:107-122](../../../apps/api/src/modules/subscription/domain/subscription.types.ts#L107-L122)）
- **问题机制与触发条件**：
  - 商家在当前周期仅剩 1 天时增购 `ADDON_EXTRA_STORE`（月单价 99 元），Co-termination 首期折算实付 `payAmountMicros = 3,300,000`（3.3 元）。
  - `insertAddonsIdempotent` 第 618 行将 `unitPriceMicros` 写为 `Math.trunc(line.payAmountMicros / Math.max(1, line.quantity))`（即 3.3 元/月）。
  - 后续商家执行续费（`buildRenewalQuote`）或短升长升级（`buildUpgradeQuote`）时，直接读取 `addon.unitPriceMicros * quantity * cycleMonths`，会按 **3.3 元/月** 而非 **99 元/月** 收费！
- **变更归因 / 证据状态 / 是否阻断**：984 新增；静态代码确证；**阻断合并（直接资金损失）**。
- **最小修复**：在 `SubscriptionOrderLineItem` 中补充可选字段 `monthlyUnitPriceMicros?: number`（`buildAddonQuote` 写入 `quote.monthlyUnitPriceMicros`，`manualActivate` 写入 `addonSku.basePriceMicros`）；`insertAddonsIdempotent` 优先取 `line.monthlyUnitPriceMicros ?? Math.trunc(line.payAmountMicros / Math.max(1, line.quantity))`。
- **复验方式**：在 `subscription.pg-redis.integration.test.ts` 中断言剩余天数不足整月增购 Add-on 后，`activeAddons[0].unitPriceMicros === 99_000_000`，且续费 1 个月 Add-on 实付为 `99_000_000`。

#### P1-2：提前续费传入高配套餐 `targetPlanCode` 未拦截，可免费白嫖当期剩余天数高配权益；且提前续费不应触发当下倒序冻结
- **位置**：[subscription-order.service.ts:472-502](../../../apps/api/src/modules/subscription/subscription-order.service.ts#L472-L502)、[subscription-fulfillment.service.ts:483-502,579-594](../../../apps/api/src/modules/subscription/subscription-fulfillment.service.ts#L483-L502)
- **问题机制与触发条件**：
  - 商家处于 `ACTIVE`（`STARTER` 年付剩余 300 天），调用 `POST /orders/renewal` 传 `targetPlanCode: 'FLAGSHIP', billingCycle: 'MONTHLY'`。
  - `buildRenewalQuote` 未校验提前续费不允许升档；履约执行 `subscription-fulfillment.service.ts:484-501` 时，直接把 `sub.planCode` 立即改为 `FLAGSHIP` 且 `currentPeriodEnd` 顺延 1 个月——商家只付 1 个月钱，却免费白嫖当期剩余 300 天的 `FLAGSHIP` 全部配额与 AI 能力！
  - 此外，第 579 行 `if (params.bizType === 'PLAN_RENEWAL')` 未区分 `period.isAdvanceRenewal`，在提前续费支付当下也执行了超额冻结检查。
- **变更归因 / 证据状态 / 是否阻断**：984 新增；静态代码确证；**阻断合并（商业套利漏洞）**。
- **最小修复**：
  1. 在 `buildRenewalQuote` 中，当 `renewalPeriod.isAdvanceRenewal && PLAN_CODE_RANKS[targetPlanCode] > PLAN_CODE_RANKS[sub.planCode]` 时抛出 409 `SUBSCRIPTION_UPGRADE_NOT_ALLOWED`（提示通过途中升级入口补差升档）。
  2. `subscription-fulfillment.service.ts:579` 仅在 `!isAdvanceRenewal`（宽限/冻结恢复立即生效）时执行倒序冻结。
- **复验方式**：新增负向断言：提前续费传更高档位返回 409 `SUBSCRIPTION_UPGRADE_NOT_ALLOWED`。

#### P1-3：`assertFulfillmentPreconditionOrThrowConflict` 漏检 `PLAN_RENEWAL` 与 `ADDON_PURCHASE` 快照前提冲突
- **位置**：[subscription-fulfillment.service.ts:114-143](../../../apps/api/src/modules/subscription/subscription-fulfillment.service.ts#L114-L143)
- **问题机制与触发条件**：
  - `design_review.md` P1-2 要求对 `PLAN_RENEWAL` 同样做快照前提校验；当前仅校验了 `TRIAL_PACK_PURCHASE`、`PLAN_PURCHASE`、`PLAN_UPGRADE`。
  - 若 `exclusiveGroup` 并发两笔续费单，旧单渠道补单已推进 `currentPeriodEnd`，新单到达时未比对 `sub.currentPeriodEnd.toISOString() === renew.previousPeriodEnd`，会造成双倍顺延周期；`ADDON_PURCHASE` 若回调时订阅已变 `FROZEN_READONLY`/`ARCHIVED`，仍会写入 `ACTIVE` Add-on。
- **变更归因 / 证据状态 / 是否阻断**：984 新增；与 `design_review.md` P1-2 偏差；**阻断合并**。
- **最小修复**：在 `assertFulfillmentPreconditionOrThrowConflict` 中补充：
  - `PLAN_RENEWAL`：校验 `snapshot.renewalContext` 存在且 `sub.currentPeriodEnd.toISOString() === snapshot.renewalContext.previousPeriodEnd`，否则抛 `OrderSnapshotConflictError`。
  - `ADDON_PURCHASE`：校验 `sub.status === 'ACTIVE' || sub.status === 'PENDING_DOWNGRADE'`，否则抛 `OrderSnapshotConflictError`。
- **复验方式**：单测或集成测试构造 `currentPeriodEnd` 已漂移的 `PLAN_RENEWAL` 回调，验证进入 994 `CONFLICT`。

#### P1-4：同一 `TenantTx`（单 pg Client）内使用 `Promise.all` 并发发 SQL，触发 pg 废弃警告且升级 pg@9 会直接失败
- **位置**：
  - [entitlement-sync.service.ts:62-65](../../../apps/api/src/modules/subscription/entitlement-sync.service.ts#L62-L65)
  - [subscription-fulfillment.service.ts:580-587](../../../apps/api/src/modules/subscription/subscription-fulfillment.service.ts#L580-L587)
  - [subscription-refund.service.ts:426-433](../../../apps/api/src/modules/subscription/subscription-refund.service.ts#L426-L433)
  - [subscription-lifecycle.jobs.ts:168-171,288-295](../../../apps/api/src/modules/subscription/subscription-lifecycle.jobs.ts#L168-L171)
- **问题机制与触发条件**：实测运行集成测试时 Node 已输出 `DeprecationWarning: Calling client.query() when the client is already executing a query is deprecated and will be removed in pg@9.0`。
- **变更归因 / 证据状态 / 是否阻断**：984 新增；实测运行已观测到警告；**建议本次一并修复（改动 10 行，消除隐患）**。
- **最小修复**：上述 5 处将同一 `tx` 上的 `Promise.all([...])` 改为顺序 `await`。

---

### P2（建议优化，非阻断）

#### P2-1：三大守护任务循环体缺少单租户级 `try/catch` 故障隔离
- **位置**：[subscription-lifecycle.jobs.ts:60,137,231](../../../apps/api/src/modules/subscription/subscription-lifecycle.jobs.ts#L60)
- **影响**：批次内若单租户出现异常，会中断整个扫描循环，阻断剩余租户的按月发分、预约降级或到期冻结。
- **建议**：参照 `order-timeout-sweep.job.ts:50-60`，逐租户 `try/catch` 记录 `logger.warn` 并累计 `failedCount`，继续处理后续租户。

#### P2-2：同周期升级（`SAME_CYCLE`）退款未还原剩余 `PENDING` 月度计划的 `grantPoints` 基数
- **位置**：[subscription-refund.service.ts:361-380](../../../apps/api/src/modules/subscription/subscription-refund.service.ts#L361-L380)
- **影响**：同周期升级将剩余 `PENDING` 月度计划基数由旧套餐（如 15,000）调高至新套餐（如 45,000）；若该升级单退款，当前只调了 `restoreSchedulesCancelledByOrder`（仅对 `SHORT_TO_LONG` 有效），漏了把未发 `PENDING` 计划基数调回旧套餐 `monthlyGrantPoints`。
- **建议**：在 `upgradeMode === 'SAME_CYCLE'` 的退款回滚分支，同步调用 `updatePendingMonthlyGrantPoints(pgTx, order.tenantId, sub.id, prevMonthlyGrantPoints)`。

#### P2-3：`manualExtend` 仅依赖 `sub.lastOrderId === extendRefId` 判重
- **位置**：[subscription-manual.service.ts:166](../../../apps/api/src/modules/subscription/subscription-manual.service.ts#L166)
- **影响**：若人工延期后又发生续费/升级覆写了 `lastOrderId`，再次重放原人工延期幂等键将无法命中短路。本期 MVP 可接受，后续演进建议通过 `audit_logs` 或专用人工操作流水表唯一索引加固。

---

## 4. 待验证事项与业务测试缺口

1. **修复 P1-1 ~ P1-4 与 P2-1/P2-2 后补验**：
   - Add-on 非整月增购后 `unitPriceMicros` 保持月标价（99 元）且续费按月标价计费；
   - 提前续费传入高配套餐返回 409 `SUBSCRIPTION_UPGRADE_NOT_ALLOWED`；
   - `PLAN_RENEWAL` 并发快照冲突抛 `OrderSnapshotConflictError`；
   - 升级退款（同周期 + 短升长）完整回退计划基数与 Add-on 到期日；
   - 消除测试输出中 pg `Calling client.query() when the client is already executing a query` 警告。
2. **业务测试计划缺口回传**：本 Feature 仍无 `mai-specs/984-subscription-entitlement-fulfillment/test/TEST_PLAN.md`，建议修复上述问题并复评通过后，由编排者按需安排 `my-create-test-plan` 补齐业务验收用例。
