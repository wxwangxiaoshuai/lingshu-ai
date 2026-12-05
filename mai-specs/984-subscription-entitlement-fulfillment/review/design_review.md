# 984 订阅生命周期、商业履约与权益中心 — 技术方案评审报告

> Feature：984 | 评审对象：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) & [design/CODE_DESIGN.md](../design/CODE_DESIGN.md) | 需求依据：[spec/PRD.md](../spec/PRD.md) | 代码基线：`main@d402a6c` | 评审日期：2026-12-05

[返回需求简报](../BRIEF.md) | [技术方案](../design/TECH_DESIGN.md) | [代码设计附录](../design/CODE_DESIGN.md)

## 1. 总体结论与依据

- **当前复评结论（2026-12-05 复评）**：**通过**（首轮 5 项 P0、6 项 P1 与 4 项 P2 已全部实质闭环，无剩余阻断项，可进入编码实施与业务测试计划编排）
- **首轮结论（历史保留）**：需要修改（发现 P0 5 项、P1 6 项、P2 4 项）
- **复评核验依据**：
  - 方案整体架构清晰，严格遵守对 985/994/995/996 的单向依赖、零物理外键、三域物理隔离与 MVP 克制原则。
  - 首轮全部 P0/P1/P2 均已在 [TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md) 与 [TECH_DESIGN.html](../design/TECH_DESIGN.html) 中完成数据结构、时序、代码示意与任务分解的同步闭环，且 P0-3 已获用户确认统一对齐 996 非老板子账号口径。

### 复评闭环核验清单（2026-12-05）

| 级别与编号 | 闭环要点 | 复核证据位置 | 状态 |
|---|---|---|---|
| **P0-1** | 994 `onOrderRefunded` 支持可选 `{ afterCommit? }` 防 Redis 缓存穿仓 | `TECH_DESIGN.md` §1.1 / §2.1.2 / §2.3.2 / T4；`CODE_DESIGN.md` §4.1 | **已解决** |
| **P0-2** | 渠道 5xx/超时保留 `PENDING` + 回调非终态均执行并回填 `refund_order_id` | `TECH_DESIGN.md` §1.3 / §2.1.2 / §2.3.4 / T6；`CODE_DESIGN.md` §4.3 | **已解决** |
| **P0-3** | 子账号配额统一对齐 996（仅 `store_manager`/`store_operator`，不含 `tenant_owner`） | 用户已确认；`TECH_DESIGN.md` §1.3 / §2.3.3；`CODE_DESIGN.md` §4.2 / §5.1 | **已解决** |
| **P0-4** | `pending_effective_at` 锚定提前续费低配切换 + 过期 Add-on 同步超额冻结 | `TECH_DESIGN.md` §2.1.1 / §2.3.2 / §2.3.5 | **已解决** |
| **P0-5** | 合并单部分退款收口 + 订单自身服务期固化 + `previousAddonExpires` & `cancelled_by_order_id` | `TECH_DESIGN.md` §2.1.1 / §2.3.1 / §2.3.4；`CODE_DESIGN.md` §3.1 / §4.2 | **已解决** |
| **P1-1 ~ P1-6** | `beforeRefundCreate?`、`OrderSnapshotConflictError`、覆写 `order.tenantId`、`tx as TenantTx` + `order.paidAt` 锚点、`auth-guard` 注入 `entitlements.planCode`、统一锁序与 `DEFAULT_TRIAL_SNAPSHOT` | `TECH_DESIGN.md` §1.1 / §2.3.2 / §2.3.3 / §2.3.4 / §2.3.5 / T2-T7；`CODE_DESIGN.md` §3.2 / §4.1 / §4.3 | **已解决** |
| **P2-1 ~ P2-4** | `grant_type` 替代 `priority`、复用 994 `getAdminOrderDetail` / `listOrdersByBizRef` / 零元单直通、`jobs/run` 仅 `NODE_ENV==='test'` 注入 `now`、`PlanSpec.maxStorageGb` + `listNonOwnerIdsByStores` | `TECH_DESIGN.md` §1.1 / §2.1.1 / §2.1.3 / T3-T4；`CODE_DESIGN.md` §1.1 / §4.3 / §5.1 | **已解决** |

### 实施期防御性备忘（不阻断通过，编码时顺手落实）

1. **994 `beforeRefundCreate?` 精确落点**：在 `apps/api/src/modules/order/refund.service.ts:241-315` 中，置于幂等短路（L253）之后、`if (!isDuplicatePaymentRefund)` 常规退款分支内、`insertRefund`（L315）之前；984 实现除校验记录存在外，顺带断言 `record.orderId === order.id && record.amountMicros === amountMicros`。
2. **新购/短升长订单的服务期推算**：994 `order.store.ts:105-122` 的 `updateOrder` 不修改 `bizSnapshot`，因此 `PLAN_PURCHASE` 与 `SHORT_TO_LONG` 退款试算直接以 `start = order.paidAt ?? order.createdAt`、`end = addCalendarMonths(start, months)` 推算本单服务期（无需回写 `orders.bizSnapshot`）；`PLAN_RENEWAL`、`SAME_CYCLE` 升级与 `ADDON_PURCHASE` 直接读取下单固化的 `bizSnapshot.servicePeriodStart / End`。
3. **PRD AC-05 同步提示**：编码测试 `AC-05` 时按已确认的 P0-3（不含 `tenant_owner`）口径验收；如需保持文档文字一致，可择机用 `my-create-prd` 微调 `PRD.md` AC-05 示例人数。

---

## 2. 关键发现（按优先级排序）

### P0（阻断项：必须先修订方案）

#### P0-1：994 `onOrderRefunded` 缺少 `afterCommit` 钩子，退款回收积分后 Redis 缓存永不刷新（资损/穿仓风险）
- **证据**：
  - `apps/api/src/modules/order/order-fulfillment.registry.ts:16-21`：`onOrderPaid` 返回 `Promise<OrderPaidFulfillmentResult | void>`（支持 `afterCommit`），而 `onOrderRefunded` 仅返回 `Promise<void>`。
  - `apps/api/src/modules/order/refund.service.ts:67, 155-182`：`settleRefundResultLocked` 在 PG 事务 `SAVEPOINT` 内执行 `onOrderRefunded`，事务提交后无 `afterCommit` 调用。
  - `apps/api/src/modules/credit/credit-revoke.service.ts:139-149`：传入外部 `input.tx` 时 995 **不会**自动执行 `afterCommit()` 同步 Redis，明确要求外部事务提交后由调用方触发。
  - `TECH_DESIGN.md` §2.3.4 / `CODE_DESIGN.md` §5.2：984 在 `onOrderRefunded` 内既需调 995 `revokeBySource({ tx })`，又需在升级退款回退冻结超额门店/子账号后强踢受影响用户会话。
- **触发条件与影响**：管理员执行 `STANDARD_REVOKE` 退款成功后，995 PG 桶已回收，但 Redis `ls:{tenantId}:credit:avail` 仍保留旧余额，租户可继续通过 Redis 闸门发起 `holdCredits` 消耗已退积分造成资损；升级退款回退冻结后的员工会话亦无法在事务提交后可靠强踢。
- **可执行动作**：小幅扩展 994 `order-fulfillment.registry.ts` 与 `refund.service.ts`，让 `onOrderRefunded` 与 `onOrderPaid` 对齐支持可选返回 `{ afterCommit?: () => Promise<void> }`（完全向后兼容既有 `void` 返回值），在 `settleRefundResultLocked` PG 事务提交后容错执行。

#### P0-2：984 退款异常兜底与 994 5xx/超时保留 `PENDING` 语义冲突，导致异步退款回调漏回滚
- **证据**：
  - `apps/api/src/modules/order/refund.service.ts:384-397`：调支付渠道退款抛错时，994 仅对明确非重试 4xx（`isExplicit4xx`）置 `FAILED`，网络超时/5xx 刻意保留 `PENDING` 待异步回调或 `syncRefundStatus` 确认。
  - `CODE_DESIGN.md` §4.2（`createSubscriptionRefund` `catch` 分支）：不区分错误类型直接调用 `markRefundRecordFailedIfPending` 将 `subscription_refund_records.rollback_status` 置为 `FAILED`。
- **触发条件与影响**：渠道退款网络超时（994 保持 `PENDING`）后实际渠道退款成功并异步回调 `onOrderRefunded` 时，984 预落库记录已被误标 `FAILED` 且未绑定 `refund_order_id`，可能导致漏回滚或重放冲突。
- **可执行动作**：
  1. 仅在 `err instanceof AppError && !err.retryable && err.httpStatus >= 400 && err.httpStatus < 500` 时将 `subscription_refund_records` 标为 `FAILED`；超时/5xx 保持 `PENDING`。
  2. `onOrderRefunded` 只要 `rollbackStatus !== 'ROLLED_BACK' && rollbackStatus !== 'SKIPPED_GOODWILL'`，即按 `refundMode` 执行回滚/跳过并回填 `refund_order_id = refund.id`。

#### P0-3：984 子账号配额 `maxSubAccounts` 统计口径与 996 真实代码直接冲突（需确认口径）
- **证据**：
  - **996 现存权威口径（不含 `tenant_owner`）**：`packages/db/src/repositories/user.repository.ts:151-163`（`countActiveSubAccounts` 仅统计 `role IN ('store_manager', 'store_operator') AND status = 'ACTIVE'`）；`apps/api/src/modules/team/team-member.store.ts:58-60, 80-89` 与 `packages/billing/src/domain/plans.ts:32`（体验版 `maxSubAccounts = 1`）。
  - **984 方案与 PRD AC-05 写法（含 `tenant_owner`）**：`CODE_DESIGN.md` §5.2 `disableExcessSubAccountsDesc` 用全量 `activeUsers.length - maxSubAccounts` 计算超额；`PRD.md:281-285`（AC-05）示例按“1 老板 + 4 子账号 = 5 人 > 3 → 停用 2 个子账号”。
- **触发条件与影响**：商家在 996 合法满额创建子账号（如 `STARTER` 下 1 老板 + 3 子账号）时，984 会在降级冻结或 Add-on 退款门禁中误判超额 1 人，导致误停用合法子账号或误阻断合法退款。
- **可执行动作**：统一对齐 996 既定口径——`maxSubAccounts` 仅统计非老板活跃子账号（`store_manager` / `store_operator`），修订 `CODE_DESIGN.md` §5.2 与 `TECH_DESIGN.md` §2.3.3；**需产品负责人确认**同步校正 `PRD.md` AC-05 示例人数（如 Given 改为 1 老板 + 5 子账号 → 停用 2 个，或 4 子账号 → 停用 1 个）。

#### P0-4：FR-15 预约降级切换与提前续费存在状态机黑洞，且提前续费移除 Add-on 漏了到期倒序冻结
- **证据**：
  - `PRD.md:132`（FR-15）与 `TECH_DESIGN.md` §2.3.5 要求 `runDowngradeSwitchJob` 扫描 `status = 'PENDING_DOWNGRADE' AND current_period_end <= now` 且“已有新周期承接”的记录切换为 `ACTIVE`。
  - `TECH_DESIGN.md` §2.3.2（`PLAN_RENEWAL` 履约）直接写“顺延周期、清除 `pendingPlanCode`、置 `ACTIVE`”，但表结构中无任何字段区分“已提前续费低配待切换”与“未续费已到期”。
  - `TECH_DESIGN.md` §2.3.5（`runLifecycleExpiryJob`）将过期 Add-on 置 `EXPIRED` 后仅刷新快照，未处理因续费移除 Add-on 到期导致的门店/子账号超额冻结（遗漏 `BR-09`）。
- **触发条件与影响**：
  1. 提前续费低配时，若支付当下即切 `planCode` 会提前剥夺当期高配权益（违反 `BR-09`）；若保留 `PENDING_DOWNGRADE` 但顺延了 `current_period_end`，原到期日不会被 `runDowngradeSwitchJob` 命中。
  2. 商家续费时移除部分 Add-on，原 Add-on 到期变 `EXPIRED` 后，存量超额门店/子账号未被自动冻结。
- **可执行动作**：
  1. `subscriptions` 表增加 `pending_effective_at TIMESTAMPTZ`、`pending_billing_cycle TEXT`、`pending_plan_snapshot JSONB`、`pending_order_id TEXT`：未续费预约时 `pending_effective_at = NULL`（到期进 `GRACE_PERIOD`）；提前续费低配时保持当期 `planCode` 不变、顺延 `current_period_end` 并写 `pending_effective_at = oldPeriodEnd`，由 `runDowngradeSwitchJob` 按 `status = 'PENDING_DOWNGRADE' AND pending_effective_at <= now` 精准切换并倒序冻结。
  2. `runLifecycleExpiryJob` 在将到期 Add-on 置 `EXPIRED` 并刷新快照后，若活跃门店/子账号超出新上限，同步调用 996 倒序冻结并在事务提交后强踢受影响会话。

#### P0-5：合并单部分退款与短升长退款回滚存在资损/不变量破坏漏洞
- **证据**：
  - `CODE_DESIGN.md` §4.2 支持 `targetLineItemIds` 部分退款，但未剔除该订单已 `ROLLED_BACK` 的历史 `lineItemIds`；`onOrderRefunded` 若对仅退 Add-on 的合并单按 `order.id` 调 995 `revokeBySource`，会误回收主套餐积分；若仅退主套餐却保留同单 Add-on，会破坏 Co-termination（`BR-08`）。
  - `CODE_DESIGN.md` §4.2 时间比例折算直接读取 `subscriptions` 当前周期，当订单是**尚未生效的提前续费单**或**首购单之后又续费顺延了 `currentPeriodEnd`** 时，剩余天数计算失真。
  - `CODE_DESIGN.md` §3.2 `upgradeContext.previousSnapshot` 未记录短升长前被顺延 Add-on 的原 `expiresAt`，且 `subscription_credit_schedules` 缺 `cancelled_by_order_id`，导致 `FR-13` 升级退款回退原 Add-on 到期日与恢复原月度发分计划无法落地。
- **可执行动作**：
  1. `SubscriptionOrderBizSnapshot` 固化本单自身服务期 `servicePeriodStart / servicePeriodEnd`，退款试算严格按本单服务期计算。
  2. 明确合并单 `STANDARD_REVOKE` 规则：允许单退 Add-on 行（仅撤销该 Add-on 顺延，**不调 995 `revokeBySource`**）；退主套餐行强制连带撤销同单 Add-on 顺延；试算前置过滤已 `ROLLED_BACK` 的 `lineItemIds`。
  3. `upgradeContext.previousSnapshot` 增加 `previousAddonExpires: Array<{ addonId, expiresAt }>`；`subscription_credit_schedules` 增加 `cancelled_by_order_id TEXT` 以支持升级退款精准恢复原未发计划。

---

### P1（重要项：建议本次方案一并修正）

#### P1-1：994 管理端裸退款接口可能绕过 984 `RefundPolicyRegistry` 与配额阻断门禁
- **证据**：`apps/api/src/modules/order/admin-order.routes.ts:138-150` 直接暴露 `POST /api/v1/admin/orders/:orderId/refunds` 调用 `refundService.createRefund`。
- **触发条件与影响**：管理员误从订单中心直接对 `bizDomain === 'subscription'` 的常规订单发起退款，将绕过 984 Add-on 配额阻断门禁，且回调时查不到 `subscription_refund_records`。
- **可执行动作**：在 `OrderFulfillmentHandler` 增加可选前置校验钩子 `beforeRefundCreate?(ctx)`（业务无关，与 `onOrderPaid`/`onOrderRefunded` 同构），994 `createRefund` 对非 `isDuplicatePaymentRefund` 常规退款调用该钩子；984 实现中校验 `(tenantId, idempotencyKey)` 对应的 `subscription_refund_records` 已存在，否则抛 `REFUND_NOT_ALLOWED` 提示必须经订阅商业退款入口发起。

#### P1-2：994 `exclusiveGroup` 遇渠道已付补单后仍继续建新单，984 `onOrderPaid` 缺快照冲突校验
- **证据**：`apps/api/src/modules/order/order.service.ts:301-343, 349`（关闭旧 `exclusiveGroup` 单若触发 `compensatedPaid` 补单履约，外层仍会创建新单）；`order-settlement.ts:184-185`（994 专门捕获 `OrderSnapshotConflictError` 将冲突单转入 `CONFLICT`）。
- **可执行动作**：984 在 `onOrderPaid` 执行 `PLAN_UPGRADE`/`PLAN_PURCHASE`/`TRIAL_PACK_PURCHASE`/`PLAN_RENEWAL` 前，校验当前订阅关键状态与 `bizSnapshot` 前提一致，不一致时抛出 `OrderSnapshotConflictError` 复用 994 冲突处置闭环。

#### P1-3：管理端调用 995 `getSourceBatchUsage` / `revokeBySource` 必须覆写 `tenantId = order.tenantId`
- **证据**：`apps/api/src/plugins/auth-guard.ts:251-256` 中管理端 `adminCtx.tenantId` 为 `'tn_platform'`；`credit-query.port.ts:151-153` 与 `credit-revoke.service.ts:17` 直接按 `ctx.tenantId` 过滤与开租户事务。
- **可执行动作**：`SubscriptionRefundService` 调 995 前必须显式构造 `{ ...adminCtx, tenantId: order.tenantId }`，并在方案与代码设计中标注为硬约束。

#### P1-4：`OrderTxHandle` 与 `CreditTxHandle` 判别联合不兼容 + 995 `reqFp` 含 `expiresAt` 毫秒重放冲突
- **证据**：`order.types.ts:95` 与 `credit.types.ts:19` 事务联合类型不直接兼容；`credit-inflow.service.ts:207-217` 将 `expiresAt.toISOString()` 纳入幂等指纹 `reqFp`，若重放履约时用 `new Date()` 计算 `expiresAt` 将触发 `BILLING_IDEMPOTENCY_CONFLICT`。
- **可执行动作**：994 回调入口收窄 `tx as TenantTx`；所有履约周期与积分到期时间锚定 `order.paidAt ?? order.createdAt`，严禁重放路径以 `new Date()` 漂移。

#### P1-5：`auth-guard.ts` 尚未向 `TenantContext.entitlements` 注入 `planCode`
- **证据**：`apps/api/src/plugins/auth-guard.ts:203-209` 构造 `req.tenantContext` 未填充 `entitlements`，而 `PRD.md` FR-CHG-03 要求供 985 `TenantContext.entitlements` 直接消费。
- **可执行动作**：在 T7 顺带于 `auth-guard.ts` 通过 `resolveTenantQuota(identity.tenant.entitlementsSnapshot)` 注入 `entitlements: { planCode }`。

#### P1-6：守护任务锁序与 `auth.repository.ts` 初始快照补齐
- **证据**：`TECH_DESIGN.md` §2.3.5 `runMonthlyGrantJob` 未明确先对 `subscriptions` 行加 `FOR UPDATE` 再读 `subscription_credit_schedules`（与升级更新计划基数存在并发竞态）；`packages/db/src/repositories/auth.repository.ts:38-44` `DEFAULT_TRIAL_SNAPSHOT` 缺 `subscriptionStatus: 'INACTIVE'`、`maxStorageGb`、`enabledAgents`、`canExecuteActiveAiTasks: false`。
- **可执行动作**：统一所有写事务锁序为 `subscriptions (FOR UPDATE) -> subscription_credit_schedules -> credit_accounts`；T2 同步补全 `DEFAULT_TRIAL_SNAPSHOT`。

---

### P2（建议与 MVP 简化项）

1. **精简 `subscription_credit_schedules` 字段**：移除恒为 `2` 的 `priority` 列，改为 `grant_type TEXT NOT NULL DEFAULT 'MONTHLY_GRANT'`（`'MONTHLY_GRANT' | 'YEARLY_BONUS'`）并纳入 `idempotency_key`，干净承载提前续费年付时在 `newPeriodStart` 同时触发的“第 1 期月赠（1 个月有效）+ 年付额外赠分（12 个月有效）”。
2. **复用 994 既有能力做减法**：
   - 管理端退款查单直接复用 `orderService.getAdminOrderDetail(orderId)`（`order.service.ts:863`），不额外扩展 `OrderQueryPort`；
   - `TRIAL_PACK` 限购次数直接通过下单设 `bizRefId = skuCode` + 复用 `orderQueryPort.listOrdersByBizRef` 统计；
   - 零元单 `order.service.ts:405` 已自动直通 `ZERO_AMOUNT`，无需在 984 额外传 `initialChannelCode`。
3. **收窄 `POST /admin/subscriptions/jobs/run` 的 `now` 注入边界**：仅 `NODE_ENV === 'test'` 允许覆盖 `now`，防止非测试环境误操作污染真实账期。
4. **类型与端口细节补齐**：`packages/billing/src/domain/plans.ts:10-23` 的 `PlanSpec` 需补充 `maxStorageGb`（供 `buildTenantEntitlementsSnapshot` 使用）；`apps/api/src/modules/store/store-query.port.ts:10` 需明确新增批量 `listNonOwnerIdsByStores` 或在调用处循环复用 `listNonOwnerIdsByStore`。

---

## 3. 行动清单汇总

| 类别 | 事项 | 负责人/阶段 |
|---|---|---|
| **必须补齐（修订方案后复评）** | P0-1（994 `onOrderRefunded` 返回 `afterCommit`）、P0-2（5xx/超时保留 `PENDING`）、P0-3（子账号口径对齐 996 + 确认 AC-05）、P0-4（`pending_effective_at` 锚点 + 到期 Add-on 超额冻结）、P0-5（合并单部分退款边界 + 订单服务期固化 + 升级回滚还原计划/Add-on） | 设计修订（`my-create-design`） |
| **建议一并修正** | P1-1（994 `beforeRefundCreate` 防绕过）、P1-2（`OrderSnapshotConflictError` 校验）、P1-3（管理端覆写 `order.tenantId`）、P1-4（锚定 `order.paidAt` 防 `reqFp` 漂移）、P1-5（`auth-guard` 注入 `entitlements.planCode`）、P1-6（统一锁序与初始快照） | 设计修订（`my-create-design`） |
| **可以简化/删减** | 去掉 `subscription_credit_schedules.priority` 改 `grant_type`；复用 994 `getAdminOrderDetail` / `listOrdersByBizRef` / 零元单自动直通 | 设计修订（`my-create-design`） |
| **保持现状** | 保留 `TENANT_UNVERIFIED` 专供 993 KYB 门禁；保留 `subscription_refund_records` 独立在 984 不污染 994 表结构；沿用 `server.ts` `setInterval` + 系统分布式锁 | 保持不变 |

---

## 4. 业务测试缺口回传

- 本 Feature 尚无业务测试计划（`mai-specs/984-subscription-entitlement-fulfillment/test/`）。待上述 P0/P1 修订复评通过后，建议编排者调用 `my-create-test-plan` 补齐重点边界用例：**退款回收积分后 Redis 立即生效防穿仓（P0-1）、渠道退款超时后异步回调补回滚（P0-2）、提前续费低配到原周期末才切换并倒序冻结（P0-4）、合并单单退 Add-on 不误回收主套餐积分（P0-5）、以及绕过 984 直调 994 裸退款接口被拦截（P1-1）**。
