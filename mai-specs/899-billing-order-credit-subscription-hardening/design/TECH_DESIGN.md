# 订单、支付、积分、订阅与定价全局缺陷修复与架构治理 技术方案

> Feature：899 | 有效需求来源：[PRD](../spec/PRD.md)（源自 [2026-12-31 深度审计报告](../../../docs/technical-debt/2026-12-31-billing-order-credit-subscription.md)） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`98b8d69` | 状态：已评审通过（详见 [design_review.md](../review/design_review.md)）

[返回需求简报](../BRIEF.md)

## 需求依据与验收

本方案严格对应 [PRD](../spec/PRD.md) 中的 FR-01 ~ FR-12、BR-01 ~ BR-06、NFR-01 ~ NFR-02 与 AC-01 ~ AC-04，按用户选定的方案 A（T1 → T6）分 6 个有序切片落地，并在每切片完成后运行对应单测与真机 PG 16 + Redis 7 集成测试。

## 1. 方案概述

### 1.1 设计目标和设计原则

- **零资金漏洞与零状态死锁**：修补 14 项 P0/P1 资金、算价、并发幂等与状态机缺陷（B-01 ~ B-14），保证所有异常分支（微信 `CLOSED`、404 无单、改价校验失败、0 点释放、迟到回执）均可对称闭环。
- **不破坏现有不变量与对外契约**：保持积分三项会计恒等式、双付独立退款隔离、历史已结案流水只读兼容、全部公开 HTTP API 路径与响应结构向后兼容。
- **复用现有成熟范式**：批处理防饥饿统一复用 `walkFrozenBatches`；时钟统一复用 PG `clock_timestamp()`；自然月锚点统一复用 `serviceMonthBoundary`（UTC+8）。

### 1.2 整体架构

本次治理横跨 `packages/billing`（纯函数与 Redis Lua）、`packages/db`（Schema/Repository/0075 索引迁移）、`packages/core-domains`（`order`/`infra/payment`/`subscription`/`credit`/`catalog-pricing`）、`apps/api` 与 `apps/job-worker`，不新增物理表、不新增外部依赖。

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
|---|---|---|---|---|
| D1：渠道 404 无单收敛语义 | `WechatPayAdapter.queryRefund` 仅在 `status === 404 && code === 'RESOURCE_NOT_EXISTS'` 返回 `NOT_FOUND`；`syncRefundStatus` 仅在 `refund.providerRefundId === null && age >= 60_000ms` 时收敛为 `FAILED(CHANNEL_REFUND_NOT_FOUND)`；`settleRefundResultLocked` 锁内二次复核 `providerRefundId === null` | 备选：适配器直接返回 `FAILED`（存在与并发 `createRefund` 竞态致双边资损） | 已评审确认 | 2.3.1 |
| D2：预约退款幂等与版本替换顺序 | `createScheduledRefundPlan` 入口先在事务内按 `idempotencyKey` 查重（已存在则校验一致性后直接返回），再校验无 `PAUSED` 段并取消旧 `SCHEDULED` 计划及清理全范围 `scopeSegmentIds` | 备选：外层加分布式锁（仍无法解决事务内先取消后查重自毁） | 已评审确认 | 2.3.2 |
| D3：952 精确退款解除 984 门禁阻断 | `subscription-refund.service.ts` 条件改为 `STANDARD_REVOKE && basePreview.effectiveLineItemIds.length > 0 && order.payableAmountMicros > order.refundedAmountMicros`，不再受 984 `creditCap=0` 阻断，同时守住已退明细与全额已退拦截 | 备选：修改 984 `creditCap` 逻辑（仍保留双轨冲突，且 984 无按月分段概念） | 已评审确认 | 2.3.2 |
| D4：自然月锚点统一 UTC+8 | 将 `packages/billing/src/domain/subscription-pricing.ts` 的 `addCalendarMonths` 统一按北京时间（UTC+8）自然月递推，**并同步将 `refund-value.ts:serviceMonthBoundary` 简化为直接调用 `addCalendarMonths`**（杜绝 UTC+16 双重偏移） | 备选：全改 UTC（与国内商家自然日认知及现有 952 退款测试背离） | 已评审确认 | 2.3.2 |
| D5：PG 事务内租约检查收敛 | 保留外部 HTTP 调用前与 PG 事务提交前各 1 次 `lease.checkpoint('remote')`，删除单事务内行锁保护下多余的中间远程 RTT 检查（符合 L1 静态门禁） | 备选：保持 9 次远程检查（Redis 抖动放大为 PG 连接池雪崩） | 已评审确认 | 2.3.1 |
| D6：Redis 净额口径与版本守卫统一 | `holdCredits` 同步 Redis 统一使用全量 `activeBuckets` 净额；`LUA_SYNC_AVAILABLE` 改严格 `newVer <= curVer return 0`（冷启动 `EXISTS==0` 放行），`reconcileAccount` 检出纯漂移（`expiredBucketsCleaned === 0`）时递增 `account.version` 后回写，且跳过正常核销的 `HIGH` 假告警 | 备选：仅改 Lua 不升版本（会导致对账纠偏静默失效） | 已评审确认 | 2.3.3 |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计（0075 索引迁移，零表结构破坏）

新增 `packages/db/migrations/0075_billing_order_credit_indexes.sql`（纯 `CREATE INDEX IF NOT EXISTS`，遵循逻辑外键索引铁律，严禁 `FOREIGN KEY`）：
1. `idx_credit_alloc_tenant_bucket ON credit_ledger_allocations (tenant_id, bucket_id, ledger_id)` — 支撑 `hasBucketMovementAfter` 避免全租户流水扫描；
2. `idx_pay_tx_order_created ON payment_transactions (order_id, created_at DESC)` — 支撑管理端 `listTransactionsByOrderIdPlatform`；
3. `idx_refund_orders_order_created ON refund_orders (order_id, created_at DESC)` — 支撑管理端 `listRefundsByOrderIdPlatform`。

同步更新 `packages/db/src/schema/credit.ts`、`order.ts`、`refund-quote.ts`（补齐 `refund_quotes` 唯一约束声明）与 Drizzle Schema 对齐。

#### 2.1.2 接口与契约设计

- `packages/shared/src/orders.ts`：`RefundOrderDto` 补充可选 `refundPlanId`、`dispatchState`（向后兼容）。
- `packages/core-domains/src/infra/payment/wechat-pay.adapter.ts`：`WechatPayProdConfig` 支持可选 `platformPublicKeys?: Readonly<Record<string, string>>` 按 `Wechatpay-Serial` 查找公钥，回退单 `platformPublicKey`。
- `packages/core-domains/src/credit/credit-pending-fee.ts`：`pendingFeeSchema` 显式声明可选 `lateEvidence` 数组字段，防止 Zod 剥离。

### 2.3 分模块详细设计

#### 2.3.1 T1 — 订单与支付模块（`order` & `infra/payment`）

1. **`refund.service.ts`**：
   - `settleRefundResultLocked`（L120）：将 `updatedRefund.status === 'FAILED'` 扩展为 `(updatedRefund.status === 'FAILED' || updatedRefund.status === 'CLOSED')`，确保微信 `CLOSED` 同样触发 `onOrderRefundFailed`。
   - `createRefund`（L465-497）与 `syncRefundStatus`（L555-596）：`wechat-pay.adapter.ts:queryRefund` 在上游返回 404（`RESOURCE_NOT_EXISTS` 或 mock 404）时返回 `{ status: 'FAILED', providerRefundId: '', failReason: 'CHANNEL_REFUND_NOT_FOUND' }`，使 `syncRefundStatus` 可安全收敛 `PENDING + SENT` 死单并触发恢复钩子；同时减少 `createRefund` 事务内多余 `lease.checkpoint('remote')`（保留事务前、提交前关键点）。
   - `handleRefundCallback`：校验 `refund.channelCode` 归属 `adapter.channelFamily`。
2. **`order.service.ts` & `order-settlement.ts`**：
   - `createOrder`（L351-359）：互斥关旧单循环中检测 `closeRes.compensatedPaid === true` 时，直接 `throw AppError.conflict('原待支付订单已完成付款，请刷新查看', 'ORDER_ALREADY_PAID')` 中止建单。
   - `createOrder`（L494-516）：带 `initialChannelCode` 的首笔拉起固定使用 `init:${order.id}:1`（并在 `initiatePayment` 内按锁串行复用已有 `PENDING` 单），消除并发重放递增 `:2` 关停首单二维码。
   - `initiatePayment`（L173-195, L262-276）：若幂等命中 `existingTx.status === 'FAILED'` 或 `CLOSED`，拒绝返回空 `payParams: {}`，抛出明确 `409 PAYMENT_ATTEMPT_CLOSED`（提示更换新幂等键重试）；catch 块清理 `FAILED` 状态时不因再次 `checkpoint('remote')` 覆盖原错误。
   - `adjustOrderPrice`（L900-965）：先在只读/锁内校验 `paymentStatus === 'UNPAID'`、未过期、`newPayable <= originalAmountMicros`、多行单限制（`itemsSnapshot.length <= 1`），全部通过后再调用 `closeActiveTxIfExistsLocked` 关闭微信 `PENDING` 单。
   - `handlePayCallback`：校验 `payTx.channelCode` 归属 `adapter.channelFamily`；`settlePaidTransactionLocked` 校验 `payTx.orderId === order.id` 及 `payTx.amountMicros === order.payableAmountMicros`（不一致转 `CONFLICT`）。
   - `syncOrderStatus`：先查库确认 `UNPAID` 且存在 `pendingTx` 再消耗 5 秒节流配额。
3. **`wechat-pay.adapter.ts` & `public-payment.routes.ts`**：
   - 解密后校验 `mchid`/`appid`/`currency === 'CNY'`；解析 `success_time` 校验 `!Number.isNaN(d.getTime())`；`providerTransactionId` 缺失时传 `null` 而非 `''`；支持 `Wechatpay-Serial` 多公钥映射。
   - `public-payment.routes.ts` catch 块记录结构化错误日志（带 `channel`、`traceId`、`err`）。

#### 2.3.2 T2 — 订阅分段、升档与退款算价模块

1. **`packages/billing/src/domain/segment-reschedule.ts`**：
   - `rescheduleSubscriptionSegments`：跳过历史 `COMPLETED` 与**非本次撤销且位于更早时间线的历史 `REVOKED` 段**（不因历史 `REVOKED` 触发后续无关段重排，仅当遇到 `revokedSegmentIds.has(seg.segmentId)` 才将 `hasActiveRevocation = true`）；断档链条（前段 `endAt < seg.startAt` 且前段未在本批撤销）重新建立 `chainAnchor`，严禁将未来已付段拉回过去或拉动已过期段。
2. **`packages/billing/src/domain/subscription-pricing.ts` & `refund-credit-scope.ts`**：
   - `addCalendarMonths` 统一按北京时间（UTC+8）自然月递推，与 `serviceMonthBoundary` 100% 一致；
   - `selectRefundRevokeBucketIds`：改为不动点迭代（闭包收敛任意多跳/乱序结转链），并将 `PLAN_UPGRADE_DELTA` 纳入待回收范围。
3. **`packages/core-domains/src/subscription/refund-plan.service.ts` & `subscription-segment.repository.ts`**：
   - `createScheduledRefundPlan`：事务最前置按 `idempotencyKey` 查重（命中则直接返回，绝不先取消旧约）；拦截 `seg.state === 'PAUSED'` 及指向 `ACCEPTED` 计划的段；取消旧 `SCHEDULED` 计划时遍历 `oldPlan.scopeSegmentIds` 清理全部段（包括非重叠段）的 `activeRefundPlanId` 并写 `REFUND_CANCELLED` 事件（删除死函数 `cancelOverlappingScheduledPlansInTx`，统一复用修复后的 `cancelIntersectingScheduledPlans`）。
   - `failPlanRefundInTx`：加 `ensureAndLockSubscription` 锁后重读 `plan`，并对 `updateRefundPlanStatus` 返回值做乐观锁冲突检查；`settlePlanRefundInTx` 补 `needed.length > 0` 防护；`replayDueScheduledRefundPlans` 加系统级分布式锁。
   - `revokeSegmentsAndRescheduleInTx`：过滤已 `COMPLETED` 段，重投影 `subscriptions` 时同步更新 `planSnapshot`/`skuCode`/`skuVersion`/`currentPeriodStart`/`currentPeriodPaidMicros` 并清理失效的 `pending*` 字段；无保留段时清理 `pending*`。
   - `recoverPausedSegmentsInTx`：若暂停期间订阅已被到期任务推进至 `GRACE_PERIOD`/`FROZEN_READONLY`，恢复为 `ACTIVE` 并清除 `gracePeriodEnd`/`frozenAt`；`reissueSkippedGrantsOnce` 校验订阅状态；`runLifecycleExpiryJob` 跳过含 `PAUSED` 段的订阅，并在到期/切档时将已结束段推进为 `COMPLETED`。
   - `subscription-segment.repository.ts`：`upsertSegment`/`upsertSegmentSource`/`createRefundPlan` 改用原子 `onConflictDoNothing` + 回查；`appendSegmentEvent` 将幂等查重移至 `pg_advisory_xact_lock` 内部。
4. **`packages/core-domains/src/subscription/subscription-segment-sync.ts` & `plan-refund-credit.ts` & `subscription-refund.service.ts`**：
   - `computePlanAllocations`：按 `[...new Set([...segments.map(s => s.orderId), ...sources.map(s => s.paymentId)])]` 查询 `sumOrderRefundTotals`，避免漏查父支付已退/在途额；同一 `paymentId` 的 `returnedMicros`/`pendingMicros` 仅归属一次（不重复扣减）；计算 `segmentRefundFraction` 时以 `totalContrib`（含 `oldResidualMicros`）为服务段总价值基数，并计入 `PLAN_UPGRADE_DELTA` 与 `PLAN_UPGRADE_YEARLY_BONUS` 实际消耗。
   - `plan-refund-credit.ts`：`cancelPostCutoffSchedules` 改调 `deps.subStore.listPendingCreditSchedules` 替代硬编码 `LIMIT 36`。
   - `subscription-refund.service.ts`：`STANDARD_REVOKE` 具备 `purchasePrices` 时不再受 `basePreview.allowed` 阻断；`SAME_CYCLE` 升档直退不再用单月 `PLAN_UPGRADE_DELTA` 桶消耗覆盖整年周期（仅按当月比例/剩余服务期合理估值）。
   - `subscription-fulfillment.service.ts` & `subscription-lifecycle.jobs.ts`：`PLAN_UPGRADE` 按 `sourceOrderId` 隔离 `updatePendingMonthlyGrantPoints`/`cancelPendingSchedulesBySubscription`（并在 `buildUpgradeQuote` 拦截已付费 `pendingEffectiveAt`）；`runDowngradeSwitchJob` 切档同步更新 `currentPeriodStart`、`skuCode`、`skuVersion` 并将旧段置 `COMPLETED`。
   - `recover-entitlements.ts` 支持 `liveSegments` 多单链补办；`subscription-manual.service.ts:manualExtend` 同步顺延当前活跃段 `endAt` 且保留 `lastOrderId` 指向原实付订单；`catalog.service.ts:quotePrice` 对齐加油包套餐折扣与升级补分口径。

#### 2.3.3 T3 — 积分账本、Redis Lua 与计量模块

1. **`metering.service.ts` & `credit-hold.service.ts`**：
   - `settleCommit` / `settleAggregatedCommit` 0 分释放前，若存在 `hold.meta.modelDispatch` 或 `pendingFee`，先调用 `recordPendingFeeEvidence` 写入 `actualPoints: 0` 凭据，再调 `releaseHold` 并强制校验 `rel.status === 'RELEASED'`（不再谎报 `RELEASED_ZERO_USAGE`）；`settleCommit` L179 放行非 `HELD` 态迟到回执透传给 `recordPendingFeeEvidence`。
   - `credit-pending-fee.ts`：`pendingFeeSchema` 显式声明 `lateEvidence`；`credit.repository.ts` 新增 `appendLatePendingFeeEvidence`（不限定 `status = 'HELD'`）供 `recordPendingFeeEvidence` 在非 `HELD` 态调用。
   - `meterAndConsume` 0 分计价返回真实 `calc.costCnyMicros`。
2. **Redis 净额与对账**：
   - `credit-hold.service.ts:holdCredits` 同步 Redis `avail` 统一使用全量 `activeBuckets` 净额（与其他路径一致），退款暂停拦截由 PG 侧权威执行；
   - `redis-lua-hold.adapter.ts:LUA_SYNC_AVAILABLE` 改用严格版本号策略或 `reconcileAccount` 在检测到漂移需要写回时递增 `version`（或仅在 `newVer > curVer` 时覆写，冷启动 `EXISTS == 0` 写入），消除并发回补虚高；`reconcileAccount` 将漂移比对放在核销判定之后，消除正常到期核销触发 `HIGH` 假告警；
   - `credit-query.port.ts:getSourceBatchUsage` 调用 `findExpiredBucketLedgerPoints` 排除已过期/已回收点数；`holdExpirySweepJob` 统一使用 PG `clock_timestamp()`；
   - `credit-admin.service.ts:adjustCredits` 补全幂等指纹、安全整数上限与退款暂停锁；`credit-revoke.service.ts:revokeBySource` 传入 `onlyBucketIds` 为空时直接早返回且局部回收不重复计入整单 `repaidOverdraftPoints`；`worker-app.ts` 注入 `creditService.hooks.onLowBalance`。

#### 2.3.4 T4–T6 — 批处理防饥饿、缓存 CAS、品牌类型加固与架构收敛

1. **批处理游标与防毒丸饥饿（T4）**：
   - `order-timeout-sweep.job.ts`：引入批内失败跳过/游标推进，且 `closeExpiredOrder` 持锁后复核 `Date.now() >= order.expiresAt.getTime()`；
   - `subscription-monthly-grant.job.ts`、`subscription-lifecycle.jobs.ts`、`refund-plan.service.ts`、`credit-maintenance.jobs.ts`：将固定 `LIMIT` 单页查询改为按主键/时间游标翻页排空（复用 `walkFrozenBatches` 或带游标循环 + 上限保护），SQL 层过滤 `PAUSED`/不可处理状态；`holdExpirySweepJob` 将 `expiredCount += 1` 移至事务提交后。
   - `catalog-pricing.cache.ts`：写缓存增加基于 `version` 的 Lua CAS 保护；`createSkuAdmin`/`updateSkuAdmin` 补全 `payload` 业务校验与完整审计快照。
2. **品牌类型加固与双轨/死代码收敛（T5–T6）**：
   - 清理 `packages/billing/src/domain/plans.ts` 无调用死函数（`calculateCyclePriceMicros`/`calculateUpgradeProration`）、`refund-plan.service.ts` 死函数 `cancelOverlappingScheduledPlansInTx`、`subscription-segment-sync.ts` `void MICROS_PER_FEN`；
   - 移除 `order.types.ts` 中 `__inMemoryTx` 残留，分离 `order.repository.ts` 与 `credit.repository.ts` 中租户方法（`TenantTx` + 必填 `tenantId`）与平台方法（`*Platform` + `PlatformTx`），消除 `as TenantTx` 强转；
   - 按职责拆出 `wechat-pay-mock.adapter.ts`（与生产 v3 协议分离）、拆分 `order.service.ts` 辅助函数，降低单文件维护复杂度。

### 2.4 供评审的代码设计（for review check）

#### 关键片段 1：`rescheduleSubscriptionSegments` 跳过历史段与断档保护（`packages/billing/src/domain/segment-reschedule.ts`）
```ts
// 设计示意：仅当遇到本批 revokedSegmentIds 才触发后续同链段前移；历史 COMPLETED / 历史 REVOKED 原样保留不参与重排
let chainAnchor: Date | null = null;
let cumulativeMonths = 0;
let hasCurrentBatchRevocation = false;
let lastEffectiveEnd: Date | null = null;

for (const seg of ordered) {
  if (revokedSegmentIds.has(seg.segmentId)) {
    hasCurrentBatchRevocation = true;
    results.push({ ...seg, shifted: false, state: 'REVOKED' });
    continue;
  }
  if (seg.state === 'REVOKED' || seg.state === 'COMPLETED') {
    // 历史终态段原样保留，绝不污染当前活跃链条的 chainAnchor 或触发前移
    results.push({ ...seg, shifted: false, state: seg.state });
    continue;
  }
  // 断档检测：前序活跃段与当前段不连续且尚未发生本批撤销时，重置链起点
  if (!hasCurrentBatchRevocation && lastEffectiveEnd && seg.startAt.getTime() > lastEffectiveEnd.getTime()) {
    chainAnchor = seg.anchorAt;
    cumulativeMonths = 0;
    lastEffectiveEnd = null;
  }
  ...
}
```

#### 关键片段 2：`createScheduledRefundPlan` 先幂等查重再替换旧约（`packages/core-domains/src/subscription/refund-plan.service.ts`）
```ts
// 设计示意：1) 事务内最前置按 idempotencyKey 查重，避免重试自毁；2) 拦截 PAUSED/ACCEPTED；3) 清理旧约全部 scopeSegmentIds
const existingByKey = await segRepo.findRefundPlanByIdempotencyKey(tx, input.tenantId, input.idempotencyKey);
if (existingByKey) {
  return toRefundPlanDto(existingByKey);
}
for (const seg of segments) {
  if (seg.state === 'REVOKED' || seg.state === 'PAUSED') {
    throw AppError.conflict('已撤销或退款处理中的服务段不可预约退款');
  }
}
```

#### 关键片段 3：`updatePendingFee` 拆分迟到回执持久化（`packages/db/src/repositories/credit.repository.ts`）
```ts
// 设计示意：HELD 态主字段更新保持 eq(status, 'HELD')；迟到回执使用独立方法仅追加 lateEvidence 不改 status/expiresAt
async appendLatePendingFeeEvidence(
  tx: TenantTx, tenantId: TenantId, holdId: HoldId, lateEvidence: readonly Record<string, unknown>[],
) {
  await tx.update(creditHolds).set({
    meta: sql`jsonb_set(${creditHolds.meta}, '{pendingFee,lateEvidence}', ${JSON.stringify(lateEvidence)}::jsonb, true)`,
    updatedAt: new Date(),
  }).where(and(eq(creditHolds.tenantId, tenantId), eq(creditHolds.id, holdId)));
}
```

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| `addCalendarMonths` 切至 UTC+8 可能影响既有单测中硬编码的 UTC 期望时间 | 现有单测断言失败 | 逐一核对 `packages/billing` 与 `subscription` 单测，确认预期符合北京时间自然月 | 运行全量 `packages/billing` 与 `subscription` 测试 |
| `0075` 索引迁移与存量表并发锁 | 本地测试库数据量小无阻塞，生产应使用 `CONCURRENTLY` 或低峰执行 | SQL 使用 `CREATE INDEX IF NOT EXISTS`，迁移幂等可重放 | 本地真机执行迁移并跑 `EXPLAIN` |
| Store 品牌类型拆分触及多处调用方 | 编译报错 | 按包顺序先改 `packages/db` → `packages/core-domains` → `apps/api` → `apps/job-worker`，全量 `typecheck` 兜底 | `pnpm build` + `pnpm check:constraints` |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版 |
|---|---|---|---|
| 商家端 / 管理端 HTTP API | 完全向后兼容（仅增加 `RefundOrderDto` 可选字段、修正错误状态码语义） | 无 breaking change | 无需前端配套发版 |
| 微信支付 v3 回调 | 向后兼容：`platformPublicKeys` 缺省回退单 `platformPublicKey` | 无 breaking change | 可平滑灰度 |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1** | 订单与支付（D1/D5） | `refund.service.ts`, `order.service.ts`, `order-settlement.ts`, `wechat-pay.adapter.ts`, `public-payment.routes.ts`, `orders.ts` | 无 | AC-01 全部通过 |
| **T2** | 订阅分段、升档与退款（D2/D3/D4） | `segment-reschedule.ts`, `subscription-pricing.ts`, `refund-credit-scope.ts`, `refund-plan.service.ts`, `subscription-segment-sync.ts`, `plan-refund-credit.ts`, `subscription-fulfillment.service.ts`, `subscription-lifecycle.jobs.ts`, `subscription-refund.service.ts`, `recover-entitlements.ts`, `subscription-manual.service.ts`, `catalog.service.ts`, `subscription.repository.ts`, `subscription-segment.repository.ts` | T1 | AC-02 全部通过 |
| **T3** | 积分账本、Redis Lua 与计量（D6） | `metering.service.ts`, `credit-hold.service.ts`, `credit-reconcile.service.ts`, `credit-query.port.ts`, `credit-admin.service.ts`, `credit-revoke.service.ts`, `credit-pending-fee.ts`, `credit-maintenance.jobs.ts`, `credit.repository.ts`, `redis-lua-hold.adapter.ts`, `worker-app.ts` | T2 | AC-03 全部通过 |
| **T4** | 批处理防饥饿、0075 索引与缓存 CAS | `0075_billing_order_credit_indexes.sql`, `schema/{credit,order,refund-quote}.ts`, `order-timeout-sweep.job.ts`, `subscription-monthly-grant.job.ts`, `catalog-pricing.cache.ts`, `catalog.service.ts` | T1–T3 | AC-04 批处理/索引/缓存通过 |
| **T5–T6** | 双轨清理、品牌类型加固与热点拆分 | `plans.ts`, `order.types.ts`, `order.store.ts`, `credit.store.ts`, `order.repository.ts`, `credit.repository.ts`, `wechat-pay-mock.adapter.ts` | T1–T4 | `pnpm check:constraints` + 全量构建/真机测试通过 |
