# 订单、支付、积分、订阅计划与目录定价模块深度评审与技术债分析

> 范围：`packages/core-domains/src/{order,infra/payment,credit,subscription,catalog-pricing}`、`packages/billing/src/*`、`apps/api/src/modules/{order,credit,subscription,catalog-pricing}`、`packages/db/src/{schema,repositories}/{order,credit,billing,subscription-segments,refund-quote,catalog-pricing}*`、`apps/job-worker/src/worker-app.ts`
> 基线：HEAD `98b8d69`（未暂存/未跟踪改动仅位于 `docs/design/website.html` 与 `docs/design/website-assets/*`，与本次审计域零重叠）
> 日期：2026-12-31 · 请求：用户发起 `/my-analyze-debt` 深度审查 · 模板：`.agents/skills/my-analyze-debt/assets/templates/DEBT_ANALYSIS.tmpl.md`
> 覆盖：上述 5 个业务域全量生产代码、核心 DB Schema/Repository、Redis Lua 适配层、共享契约与后台定时任务
> 未覆盖：未运行真实 PG/Redis 集成测试（静态审计阶段不改库不启外部依赖）、未运行微信沙箱/生产故障注入、未审查前端页面交互与桌面端源码

---

## 结论与首要行动

本次对订单、支付、积分、订阅计划与目录定价五大核心资金/权益域进行了全链路逐文件深度审查与反例复核。结论如下：

- **总体基线健康度**：账本三项会计恒等式（`credit` 10 条写路径）、双付独立退款隔离（`isDuplicatePaymentRefund`）、订阅核心域显式 `tenantId` 隔离、`billing-quote` 历史版本快照隔离、静态门禁 `pnpm check:constraints` 均表现扎实。
- **但存在 14 项已证实的高危/中高危正确性与资金/状态机 Bug**，集中在三条高风险主干：
  1. **退款与服务段状态死锁（P0）**：微信退款 `CLOSED` 漏触发恢复钩子；退款 `SENT` 后渠道 4xx 拒单无收敛路径致额度与服务段永久锁死；预约退款幂等重试「自毁取消」；升档退款分摊漏查父支付已退/在途额致状态机永久卡在 `ACCEPTED + PAUSED`；服务段永不流转至 `COMPLETED` 且 `rescheduleSubscriptionSegments` 篡改历史/有效段。
  2. **订阅升级与退款算价资金失真（P0）**：年付首月用光当月积分被旧规则阻断 952 精确退款（剩余 11 月退 0 元）；同周期升档用单月 `PLAN_UPGRADE_DELTA` 桶归零整年补差款；升档段 `paidMicros` 丢失转入残值；预约退款取消待发计划硬编码 `LIMIT 36` 致老客退款后继续免费发分；退款重排漏同步 `planSnapshot`/`pending*` 致退高留低仍享高配权益。
  3. **订单支付与积分账本边界漏洞（P0/P1）**：`createOrder` 互斥关旧单探测到旧单已付（`compensatedPaid`）未中止建单；`settleCommit` 在已派发 `modelDispatch` 且 0 点释放时未解冻却谎报成功（锁死 24h）；`recordPendingFeeEvidence` 迟到回执 SQL `WHERE status='HELD'` 静默更新 0 行且 Zod 剥离 `lateEvidence`；`holdCredits` 写入 Redis 的净额口径排除退款暂停桶导致合法请求 402 误拒。
- **系统性技术债共确认 8 项（D-001 ~ D-008）**：驱动上述多数 Bug 反复滋生的根本原因是「新旧两套算价/状态真源并存」「后台扫描任务缺少游标与毒丸隔离」「事务行锁内高频同步远程 Redis 续租检查」「`TenantTx`/`PlatformTx` 品牌类型在 Store 边界被擦除」以及「核心服务文件过度膨胀（700~2400 行）」。
- **首要行动建议**：**优先采纳 B（MVP 紧急止血 + 契约收敛）**，分批先消除 14 项已证实的 P0/P1 资金与状态机死锁 Bug（不动表结构或仅补最小索引），再按业务演进触发条件推进 A（全局最优：统一服务段单一真源、彻底下线 984 旧退款/旧目录双轨）。

---

## 一、紧急正确性、资金与状态机 Bug 清单（独立于债务排序，须优先处置）

> 下表所列均为静态源码逐行核实（含主审直接源码复核）的真实缺陷，已排除误报。

| 编号 | 级别 | 所属域 | 精确位置（文件 / 符号 / 行号） | 缺陷机制与真实后果 |
|---|---|---|---|---|
| **B-01** | **P0** | 订单/支付 | `packages/core-domains/src/order/refund.service.ts` `settleRefundResultLocked` (L119-120)；`wechat-pay.adapter.ts` `mapWechatRefundStatus` (L592-597) | 微信退款终态 `CLOSED` 映射为 `'CLOSED'`，但 `settleRefundResultLocked` 仅判断 `status === 'FAILED'` 触发 `onOrderRefundFailed`。**后果**：渠道退款关闭后，已暂停的订阅服务段永不解除暂停/顺延，且退款单已入终态无法重试补救。 |
| **B-02** | **P0** | 订单/支付 | `packages/core-domains/src/order/refund.service.ts` `createRefund` (L331-342, L465-497)、`syncRefundStatus` (L555-596)；`wechat-pay.adapter.ts` `queryRefund` (L773-789) | 调外部渠道前将 `dispatchState` 置为 `SENT`；若微信 4xx 明确拒单（如余额不足，未在微信建单），同键重试直接返回 `idempotentHit: true`（不重发），`syncRefundStatus` 查退遇微信 404 直接抛 400。**后果**：退款单永久卡死 `PENDING + SENT`，永久锁死可退额度、剥夺 `hasPaidOrder` 并锁死已暂停订阅段。 |
| **B-03** | **P0** | 订单/支付 | `packages/core-domains/src/order/order.service.ts` `createOrder` (L351-359) | 互斥组关旧单探测到 `closeRes.compensatedPaid === true`（旧单在微信已付款并刚完成补单履约）时，L359 `if (closeRes.compensatedPaid) return;` **仅退出单笔旧单 `withLock` 回调**，主流程继续 `insertOrder` 创建新单。**后果**：用户重复下单/二次支付，0 元单直接双履约。 |
| **B-04** | **P0** | 订阅/退款 | `packages/core-domains/src/subscription/refund-plan.service.ts` `createScheduledRefundPlan` (L257-297) | 在 `createRefundPlan` 按 `idempotencyKey` 查重**之前**，先将目标段上所有 `SCHEDULED` 旧预约置为 `CANCELLED`。**后果**：网络超时同 `idempotencyKey` 重试会「自毁」刚创建的预约计划并返回 `CANCELLED`；同时 L221 未拦截 `PAUSED` 段，可劫持正在退款中的服务段。 |
| **B-05** | **P0** | 订阅/退款 | `packages/core-domains/src/subscription/subscription-segment-sync.ts` `computePlanAllocations` (L185, L201-211)、`segmentRefundFraction` (L150-171) | ① `sumOrderRefundTotals` 仅查当前 `segments.map(s => s.orderId)`，漏查升档段 `segment_sources` 中引用的**父订单 `paymentId`** 已退/在途金额，导致超额分摊 → `dispatchAcceptedPlan` 触发 `REFUND_AMOUNT_EXCEEDED` 并无限 warn 死循环（计划卡死 `ACCEPTED`，服务段永久 `PAUSED`）；同一 `paymentId` 跨多段时又会重复扣减已退额导致少退。② `segmentRefundFraction` 仅以本单补差 `seg.paidMicros` 作上限再按含旧残值的 `totalContrib` 切分，丢失 `oldResidualMicros`；且漏计 `PLAN_UPGRADE_DELTA` / `PLAN_UPGRADE_YEARLY_BONUS` 消耗。 |
| **B-06** | **P0** | 订阅/退款 | `packages/billing/src/domain/segment-reschedule.ts` `rescheduleSubscriptionSegments` (L27-91)；`packages/core-domains/src/subscription/refund-plan.service.ts` `revokeSegmentsAndRescheduleInTx` (L107-174) | ① 全仓无任何任务将过期段转为 `COMPLETED`；`rescheduleSubscriptionSegments` 未跳过历史 `COMPLETED`/`REVOKED` 段，跨断档续费撤销当前段会把未来续费段倒退到半年前过期，历史上曾有 `REVOKED` 段会把当前 `ACTIVE` 段拉到 `now` 重算。② `revokeSegmentsAndRescheduleInTx` 重投影 `subscriptions` 时漏更新 `planSnapshot`/`skuCode`/`pending*`，导致退高留低后仍保留高配权益，或到期后仍执行已被退掉的降级。 |
| **B-07** | **P0** | 订阅/退款 | `apps/api/src/modules/subscription/subscription-refund.service.ts` `previewWithOrder` (L155-192)；`packages/billing/src/domain/refund-policy.ts` (L81-91) | ① `if (refundMode === 'STANDARD_REVOKE' && basePreview.allowed)` 将 952 精确退款放在 984 旧门禁后；年付首月用光当月积分时 984 算出 `creditCap=0 → allowed=false`，直接阻断 952，**剩余 11 个月未履约费用全额不可退**。② `SAME_CYCLE` 升档直退用单月 `PLAN_UPGRADE_DELTA` 桶消耗比覆盖整个周期（可达 11 月），该月用完或过期后整年补差款归零。 |
| **B-08** | **P0** | 订阅/积分 | `packages/core-domains/src/subscription/plan-refund-credit.ts` `cancelPostCutoffSchedules` (L36-38) | 取消待发积分排期调用 `listCreditSchedules(..., 36)`（含历史 `GRANTED`/`CANCELLED`，按 `period_index ASC LIMIT 36`），而非 `listPendingCreditSchedules`。**后果**：累计排期超 36 条的老客户退款后，后续未截断到的 `PENDING` 排期未被取消，继续免费发月赠积分。 |
| **B-09** | **P1** | 订阅/履约 | `packages/core-domains/src/subscription/subscription-fulfillment.service.ts` (L350-355, L387, L404-427)；`packages/db/src/repositories/subscription.repository.ts` (L274-309) | `PLAN_UPGRADE` 未拦截 `pendingEffectiveAt !== null`（已付费提前续费/预约降级），且 `updatePendingMonthlyGrantPoints` / `cancelPendingSchedulesBySubscription` 不按 `sourceOrderId` 过滤。**后果**：同周期升档把下一周期 LITE 续费单的 12 期发分全改成 PRO 造成超发资损；短转长升档直接作废已付费续费单的全部待发积分。 |
| **B-10** | **P1** | 积分/计量 | `packages/core-domains/src/catalog-pricing/metering.service.ts` `settleCommit` (L177-213)；`packages/core-domains/src/credit/credit-hold.service.ts` `releaseHold` (L320-346) | 已绑定 `modelDispatch` 的冻结单若实算 0 点调用 `releaseHold('ZERO_USAGE')`，`releaseHold` 先物化无凭据 `pendingFee` 后判 `keep_reserved` 返回 `{ status: 'HELD' }` 不释放；`settleCommit`（除 `asset.understand` 外）未校验 `rel.status === 'HELD'`，谎报 `RELEASED_ZERO_USAGE`，租户冻结积分无故锁死 24 小时。 |
| **B-11** | **P1** | 积分/审计 | `packages/core-domains/src/credit/credit-hold.service.ts` `recordPendingFeeEvidence` (L294-303)；`packages/db/src/repositories/credit.repository.ts` `updatePendingFee` (L413-420)；`credit-pending-fee.ts` (L12-17) | P1-9 迟到回执追加 `lateEvidence` 存在三重断层：① `updatePendingFee` SQL `WHERE` 硬编码 `status = 'HELD'`，非 `HELD` 态恒更新 0 行；② `pendingFeeSchema` 未声明 `lateEvidence`，Zod 默认剥离；③ `metering.service.ts:179` 限制 `hold.status === 'HELD'` 阻断迟到回执透传。 |
| **B-12** | **P1** | 积分/账本 | `packages/core-domains/src/credit/credit-hold.service.ts` `holdCredits` (L165-202) vs `credit-commit/consume/reconcile/helpers`；`credit-query.port.ts` `getSourceBatchUsage` (L249-252) | ① `holdCredits` 写入 Redis 的净额排除退款暂停桶，其余所有路径包含暂停桶，导致退款暂停取消后合法请求在 TTL 内被 Redis 直接 402 误拒，且对账持续触发 `HIGH` 级假漂移告警。② `getSourceBatchUsage` 对已过期清零（`markBucketExpired` 设 `remainingPoints=0`）的桶按 `total - remaining` 算作 100% `consumedPoints`，违背其自身注释。 |
| **B-13** | **P1** | 订单/支付 | `packages/core-domains/src/order/order.service.ts` `initiatePayment` (L173-195, L262-276)、`adjustOrderPrice` (L912-937)、`createOrder` (L494-516) | ① `initiatePayment` 预下单失败置 `FAILED` 后，同 `idempotencyKey` 重试返回 `200 OK + payParams: {}`，破坏可重试语义。② `adjustOrderPrice` 在校验 `UNPAID`/过期/原价上限**之前**就先关掉微信 `PENDING` 单，误操作返回 400 却已销毁线上扫码二维码。③ `createOrder` 带 `initialChannelCode` 并发同键重放位于锁外，次请求递增 `:2` 关停首请求刚生成的二维码。 |
| **B-14** | **P1** | 订阅/时区与算价 | `packages/billing/src/domain/subscription-pricing.ts` `addCalendarMonths` (L29-46) vs `refund-value.ts` `serviceMonthBoundary` (L35-39)；`subscription-lifecycle.jobs.ts` `runDowngradeSwitchJob` (L104-116)；`catalog.service.ts` `quotePrice` (L118-152) | ① 订阅周期按 UTC 递推、退款/重排按 UTC+8 递推，月末 16:00–23:59 UTC 下单产生 **24 小时边界错位**。② `runDowngradeSwitchJob` 切档漏更新 `currentPeriodStart` 与 `skuCode`，导致次日升档残值被腰斩约 50%。③ 试算接口 `/merchant/catalog/quote` 与下单算价在残值基准、升档补分、加油包 85 折上口径割裂。 |

> **其余已确认中低危缺陷**（可随同批次修复，不单占 P0 篇幅）：
> - `failPlanRefundInTx`（`refund-plan.service.ts:479-505`）加锁前读 `plan` 且忽略 `updateRefundPlanStatus` 返回值；`settlePlanRefundInTx`（L452）对空 `payableAllocations` 误判完成；`replayDueScheduledRefundPlans`（L567）无分布式锁。
> - `recover-entitlements.ts:31` 仅校 `sub.lastOrderId` 不认 `liveSegments`，阻断多单链历史单补办；`manualExtend`（`subscription-manual.service.ts:206`）覆写 `lastOrderId` 且不改服务段 `endAt`。
> - `runLifecycleExpiryJob` 无视 `PAUSED` 服务段推进为冻结，而 `recoverPausedSegmentsInTx`（`refund-plan.service.ts:654`）仅顺延 `currentPeriodEnd` 不恢复 `status`。
> - `holdExpirySweepJob`（`credit-maintenance.jobs.ts:96`）使用 Node 墙钟 `new Date()` 而非 PG `clock_timestamp()`；`LUA_SYNC_AVAILABLE`（`redis-lua-hold.adapter.ts:46`）同版本覆写与 `reconcileAccount` 未升版本竞态可造成 Redis 热闸门余额虚高（PG 行锁兜底不穿仓）。
> - `adjustCredits`（`credit-admin.service.ts:22-26, 105-133`）幂等指纹漏 `expiresAt`/`unitValueMicros`、无安全整数上限校验、负向调账未感知退款暂停；`revokeBySource`（`credit-revoke.service.ts:51`）传入 `onlyBucketIds` 时仍按整单计入 `repaidOverdraftPoints`；`meterAndConsume`（`metering.service.ts:398`）0 分计价硬编码 `costCnyMicros: 0`。
> - `subscription-segment.repository.ts`（L88/224/254/294）非原子 `SELECT-then-INSERT` 且 `appendSegmentEvent` 在咨询锁前查重易撞 `23505`；`handlePayCallback`/`handleRefundCallback` 未校验 `channelCode` 与回调路由渠道族一致；`worker-app.ts:405` 未给 `creditService` 注入 `hooks.onLowBalance` 致后台低余额预警静默失效；`createSkuAdmin`/`updateSkuAdmin` 缺失 `payload` 完整性校验与审计快照失真；`selectRefundRevokeBucketIds` 仅单遍扫描结转链且漏 `PLAN_UPGRADE_DELTA`。

---

## 二、范围、依据与验证

- **当前约束与决定**：
  - `AGENTS.md`（多租户四重隔离、整数微元、幂等键、单文件 ≤300 行、批量 I/O）
  - `.agents/rules/05-saas-security-billing.md`（双账本、Redis Lua 防穿仓、逾额预检最前置、复合聚合结算）
  - 既有全仓技术债报告 `docs/technical-debt/2026-12-17-repository-02.md`（保留关联历史发现 D8/D9/D24/D26 的复查状态）
- **代码与历史**：
  - 真实根：`d:\dev\lingshu-ai`，HEAD `98b8d69`；工作区仅 `docs/design/website*` 有未提交变更，与计费/订单/积分/订阅域无交集。
- **重点路径**：
  - 订单与支付：`apps/api/src/modules/order/*` → `packages/core-domains/src/{order,infra/payment}/*` → `packages/db/src/{schema,repositories}/order*`
  - 订阅与退款：`apps/api/src/modules/subscription/*` → `packages/core-domains/src/subscription/*` → `packages/billing/src/domain/{subscription-pricing,refund-policy,refund-value,refund-credit-scope,segment-reschedule,state-machine}.ts`
  - 积分与计量：`apps/api/src/modules/credit/*`、`apps/api/src/modules/catalog-pricing/*` → `packages/core-domains/src/{credit,catalog-pricing}/*` → `packages/billing/src/{adapters/redis-lua-hold.adapter,domain/buckets,domain/usage-metering}.ts` → `apps/job-worker/src/worker-app.ts`
- **已执行检查**：
  - 静态核验：7 路并行源码深度审计 + 主审对核心 P0/P1 证据（`refund.service.ts`、`order.service.ts`、`refund-plan.service.ts`、`subscription-segment-sync.ts`、`segment-reschedule.ts`、`plan-refund-credit.ts`、`subscription-refund.service.ts`、`credit-hold.service.ts`、`credit.repository.ts`、`credit-query.port.ts`、`redis-lua-hold.adapter.ts`、`credit-reconcile.service.ts`）直接逐行复核。
  - 静态门禁：`pnpm check:constraints`（目录 `d:\dev\lingshu-ai`，退出码 `0`，30/30 约束测试通过，UI 规范通过）。
- **未执行 / 受阻**：
  - 未运行 PG + Redis 真机集成测试（遵守 `/my-analyze-debt` 静态取证边界，不修改受审代码或操作本地共享库）；修复阶段须按 `AGENTS.md` 铁律 #3 注入 `TEST_DATABASE_URL`/`TEST_RLS_DATABASE_URL`/`TEST_REDIS_URL` 执行全量受影响集成测试并补充负例回归。

---

## 三、已确认债务（按独立根因合并）

| ID | 根因 / 类别 | 证据定位 | 持续成本与后续变化 | 建议及排序理由 |
|---|---|---|---|---|
| **D-001** | 订阅生命周期与退款算价双轨真源分裂（TD-02 / TD-06） | `subscriptions` vs `subscription_segments`；`refund-policy.ts` (984) vs `refund-value.ts` (952)；`subscription-refund.service.ts:154-218` vs `subscription-segment-sync.ts:150-235`；`plans.ts` vs `catalog_skus` | 每次调整套餐/升级/退款/人工延期规则，必须同时修改 2~3 套平行实现并手工保持投影同步，直接导致 B-05/B-06/B-07/B-09/B-14 反复滋生 | **立即治理（最高优先）**：直接触及资金正确性与多单链核心主干 |
| **D-002** | 后台定时扫描任务固定 `LIMIT` 无游标与毒丸隔离（TD-09 / TD-11，承接旧 D8/D9） | `order-timeout-sweep.job.ts:49` (`LIMIT 50`)；`subscription-monthly-grant.job.ts:94` / `subscription-lifecycle.jobs.ts:76,172` (`LIMIT 200`)；`refund-plan.service.ts:569,591` (`LIMIT 100`)；`credit-maintenance.jobs.ts:56,98,193` (`LIMIT 200`) | 租户增长或异常单累积超过单页上限时，固定 `ORDER BY ... LIMIT` 导致队头饥饿，全平台正常租户的关单、月赠发分、预约退款回放与过期清理集体停摆；每加新任务都要重新踩坑 | **近期治理（高优先）**：已有 `walkFrozenBatches` 成熟范式可复用，改造成本低、防雪崩收益高 |
| **D-003** | PG 事务行锁内高频同步远程 Redis 续租检查（TD-09 / TD-11） | `refund.service.ts:322-450`（单事务 9 次 `checkpoint('remote')`）；`order.service.ts:166-175,266-272,360-377,926-983`；`packages/redis/src/lease.ts:133-163`（单次 2 RTT，抖动最长阻塞 5s） | 常态单次退款多出 18+ 次串行 Redis RTT；Redis 任意瞬态抖动均会放大为持有 `orders FOR UPDATE` 行锁的 PG 连接池雪崩，后续每次修改订单/退款事务都需小心翼翼维护十余处 checkpoint | **近期治理（高优先）**：改动集中、回归风险可控，显著提升并发韧性 |
| **D-004** | 外部支付/退款通道缺乏明确终态收敛与证书轮换（TD-09 / TD-01） | `refund.service.ts:465-497,555-596`；`wechat-pay.adapter.ts:51-76,599-656,750-789`；`public-payment.routes.ts:31-47`（吞异常零日志）；`order.service.ts:17-20,969`（反向耦合 Mock 与 `subscription`） | 微信平台证书轮换将触发全量回调 401；渠道 4xx 拒单或 `CLOSED` 需人工改库救火；新增支付宝等第二支付渠道时必须侵入修改 `order.service.ts` / `refund.service.ts` | **近期治理（高优先）**：生产上线前必须补齐 `Wechatpay-Serial` 多证书、回调日志与 `CLOSED`/404 收敛 |
| **D-005** | `TenantTx`/`PlatformTx` 品牌类型在 Store 边界擦除与仓储缺失前导索引（TD-05 / TD-11，承接旧 D24/D26） | `credit.store.ts:403` (`asPg`)；`order.store.ts:281-287` (`asPgTx`)；`order.repository.ts:240` (`listOrders` 可选 `tenantId`)；`credit.repository.ts:525,650,673,797,825`；`schema/credit.ts:219` 缺 `(tenant_id, bucket_id)` 索引；`schema/order.ts:107,142` 平台查单缺 `order_id` 前导索引 | 绕过 `AGENTS.md` 铁律 #7 编译期防线，后续新增管理端或商家端查询若漏传 `tenantId` 极易酿成跨租户数据泄漏；流水表增长后退款回放与管理端查单退化为全表扫描 | **中期治理（中高优先）**：当前业务入口有显式 `tenantId` 覆写未发生越权，但属于核心安全防线欠账 |
| **D-006** | 积分中心渗入上层业务特判与待核费用状态机不闭环（TD-01 / TD-08） | `credit-hold.service.ts:54,333`、`credit-commit.service.ts:27-32`、`credit.repository.ts:111,603`、`metering.service.ts:196,265-299`（散落 `asset.understand` / `kbMetering` 硬编码）；`billing-quote.service.ts:294`（遗留“临时雇佣”文案与 422 吞 DB 异常） | 每新增一个长程/复合计费能力都必须在 5+ 处核心账本与 SQL 中追加特判分支，直接导致 B-10（非 `asset.understand` 零用量释放被锁死 24h）与 B-11（迟到回执失效） | **中期治理**：先修 B-10/B-11 闭环，新增下一类长程计费场景时抽象为声明式策略 |
| **D-007** | Redis Cache-Aside 无版本保护与时钟/时区口径分裂（TD-02 / TD-09） | `catalog.service.ts:47-61,215-327`、`pricing.service.ts:43-49,133-189`（改价并发回填旧值锁 5 分钟）；`subscription-pricing.ts:29` (UTC) vs `refund-value.ts:35` (UTC+8)；`credit-maintenance.jobs.ts:96` (JS `new Date()`) vs `credit.repository.ts:422` (PG `clock_timestamp()`) | 管理员改价偶发 5 分钟旧价生效；月末夜间下单出现 24 小时边界错位；多节点时钟偏移导致 `pendingFee` 提前免单 | **近期治理（中优先）**：补丁明确、改动小，直接消除边界故障 |
| **D-008** | 核心资金服务与 Worker 装配单文件严重超标且伴随死代码（TD-08 / TD-07） | `worker-app.ts` (2398 行)、`order.service.ts` (1099 行)、`subscription-order.service.ts` (860 行)、`wechat-pay.adapter.ts` (816 行)、`refund-plan.service.ts` (760 行)、`subscription-fulfillment.service.ts` (715 行)、`refund.service.ts` (609 行)；死代码：`cancelOverlappingScheduledPlansInTx`、`plans.ts:calculateUpgradeProration`/`calculateCyclePriceMicros` | 认知与评审成本极高，同类方法在同一文件内出现防护口径漂移（如 `settlePlanRefundInTx` vs `failPlanRefundInTx`、`worker-app.ts` 漏注 `creditService.hooks`），并诱发多处死代码与缺陷版并存 | **随业务迭代渐进拆分**：不单独做纯搬砖重写，结合 B/A 方案在触及文件时按职责拆出子模块并清死代码 |

### 关键债务因果链简述

- **D-001（双轨真源分裂）**：`984` 早期退款策略、`952` 服务段精确退款、硬编码 `PLAN_CATALOG` 与 DB `catalog_skus`、`subscriptions` 宽表与 `subscription_segments` 分段表在多次迭代中叠加共存，未建立“服务段 + DB 目录为唯一真源、宽表仅为只读投影”的边界。下一次调整套餐/升级/退款政策时，任何漏改一轨的改动都会直接引发资金少退、多发分或权益残留。归因：当前快照，归因未知。反证：`subscriptions` 宽表供高频鉴权读快照有性能价值，应保留为受控投影而非删除，问题在于绕过投影层直接写宽表（如 `manualExtend`、`runDowngradeSwitchJob`）及两套算价函数并存。
- **D-002（批处理队头饥饿）**：`credit-reconciliation.job.ts` 与 `subscription-carryover.job.ts` 已落地 `walkFrozenBatches` 游标分页，但其余 6 个定时扫描任务仍沿用固定 `LIMIT 50/100/200` 且未过滤已跳过/异常记录。下一次月末集中到期或渠道短暂故障产生积压时，全平台正常业务会被前排毒丸永久阻断。归因：相对 `2026-12-17-repository-02.md`（D8/D9），carryover 与日对账已修复，其余 6 个任务属同类遗留债务。
- **D-003（事务锁内高频远程检查）**：为防分布式锁失租，在单个 `runInTenantTx`（持 `orders FOR UPDATE`）内连续插入多达 9 次 `lease.checkpoint('remote')`。反证：外部 HTTP 调用前与事务提交前确有必要检查租约，但事务内部每步 SQL 之间无需反复远程往返 Redis，改用入口/提交前单次校验或 `checkLocal()` 可保持同等安全语义。

---

## 四、待核验与已排除

| 候选 | 当前线索 | 缺失证据 / 排除依据 | 最小补验动作 / 适用边界 |
|---|---|---|---|
| **已排除：账本三项会计恒等式破坏** | 审查 `credit` 全部 10 条写路径 | 逐行核对 `grant/hold/release/commit/consume/refund/revoke/adjust/expire/sweep`，三项恒等式均严格守恒 | 维持现有 `verifyAccountInvariants` 回归测试 |
| **已排除：双付退款穿透商业权益回滚** | 核查 `refund.service.ts`、`subscription-refund.service.ts` 等 7 处 | 全链路均正确按 `!isDuplicatePaymentRefund` 隔离，不触碰正常订单与服务段 | 保持双付集成测试 `refund-upgrade-dual-pay.pg-redis.integration.test.ts` |
| **已排除：`billing-quote` 改价误拒有效期内锁价单** | `billing-quote.service.ts:276` | 已证实 `versionStatus` 取自不可变历史版本快照 `versionEntity.snapshot.status`，非主表当前状态 | 无须修改 |
| **已排除：订阅核心域跨租户越权** | 核查 `packages/core-domains/src/subscription/*` | 全部租户读写强制传 `tenantId: TenantId` 并走 `TenantTx`，跨租户扫描均以 `*Platform` + `PlatformTx` 隔离 | 保持 T1/T2 静态门禁 |
| **待核验：非整数分折扣金额在支付网关的舍入差额** | `catalog-pricing.ts:134` 在非整除 `discountBps` 下可能产出非 `10,000` 微元整倍数 | 需核验微信下单 `microsToFen` 截断/四舍五入策略与 `refund-value.ts:126` 是否产生 1 分对账尾差 | 构造 `discountBps = 8888` 跑单测并核对下单实付 vs 退款上限 |
| **待核验：`apps/api` 是否注入 `creditService.hooks.onLowBalance`** | 已证实 `apps/job-worker/src/worker-app.ts:405` 未注入 | 本轮未读取 `apps/api/src/app.ts` 装配点 | 检索 `apps/api/src/app.ts` 中 `createCreditService` 调用参数 |
| **待核验：`OffPeakScheduleRuleSchema` 是否拦跨午夜窗口** | `usage-metering.ts:145` 不支持 `startMin >= endMin` 跨日低谷判断 | 需核验 `packages/shared` 中对应 Zod Schema 是否已拒绝跨日配置 | 检索 `OffPeakScheduleRuleSchema` 定义并补跨日单测 |
| **待核验：`replayDueScheduledRefundPlans` 单租户异常是否阻断月赠/降档** | `worker-app.ts:1272-1285` 在月赠/降档前调用预约回放 | `replayDueScheduledRefundPlans` 内部循环有 `try/catch`，但最外层查表/加锁失败可能阻断主任务 | 审查 `worker-app.ts:1270-1300` 的异常处理边界 |

---

## 五、解决方案比较

> **治理目标与关联发现**：彻底消除 14 项已证实的 P0/P1 资金与状态机 Bug（B-01 ~ B-14），并收敛导致其反复产生的核心债务（D-001 ~ D-008）；严格保留现有会计恒等式、双付退款隔离、历史订单兼容、权限包与对外 API 契约。

| 比较项 | A · 全局最优方案（根治双轨 + 统一底座） | B · MVP 方案（优先止血 + 最小收敛） |
|---|---|---|
| **设计与关键动作** | 1. **订阅与退款单一真源化**：确立 `subscription_segments` + `catalog_skus` 为唯一真源，彻底下线 984 `evaluateSubscriptionRefundPolicy` 与硬编码 `PLAN_CATALOG` 价格分支，统一升级/试算/直退/预约退款至同一纯函数引擎；所有变更统一经 `projectSubscriptionFromSegments` 投影回 `subscriptions` 宽表。<br>2. **支付与退款状态机闭环**：补全 `CLOSED`/404 收敛、多证书 `Wechatpay-Serial` 轮换、`PaymentChannelPort` 解耦 Mock/业务域；拆分 `order.service.ts` / `refund-plan.service.ts`。<br>3. **积分与待核费用解耦**：将 `asset.understand` 等特判抽象为声明式 `PendingFeePolicy`，统一 Redis 净额口径与 PG 权威时钟，修补 `lateEvidence` 契约。<br>4. **全仓批处理与多租户基座统一**：6 个定时扫描任务全量迁移至 `walkFrozenBatches` + 毒丸退避；Store 层恢复 `TenantTx`/`PlatformTx` 品牌互斥并补齐 3 个缺失索引。 | 1. **止血 P0/P1 资金与死锁 Bug（B-01 ~ B-14）**：直接定点修复 `CLOSED` 钩子、404 收敛与人工关闭、`createOrder` `compensatedPaid` 中止、预约幂等先查后删、`computePlanAllocations` 父支付敞口与残值、`rescheduleSubscriptionSegments` 过滤与 `COMPLETED` 推进、`previewWithOrder` 解除 984 对 952 的门禁阻断、`listPendingCreditSchedules` 替代 `LIMIT 36`、升档按 `sourceOrderId` 隔离、`settleCommit` 0 分释放校验、`lateEvidence` SQL+Schema、Redis 净额口径统一、UTC+8 时区统一。<br>2. **高性价比韧性修补**：削减 PG 行锁内多余 `lease.checkpoint('remote')`、补齐 `public-payment.routes.ts` 错误日志、`worker-app.ts` 注入 `onLowBalance`、补齐 `credit_ledger_allocations(tenant_id, bucket_id)` 索引。<br>3. **不拆大文件、不下线 984 存量兜底、不重构 `PaymentChannelPort` 抽象层**。 |
| **改动与影响面** | 涉及 `packages/billing`、`packages/core-domains`、`packages/db`、`packages/shared`、`apps/api`、`apps/job-worker` 共约 35–45 个文件 + 1 个索引迁移 + 大量单测/真机集成测试重构。**非目标**：不改前端 UI、不改历史已结案账本流水。 | 聚焦定点修复约 18–22 个生产文件 + 对应回归集成测试 + 1 个可选索引迁移。**非目标**：暂不拆分巨型文件、暂不重构 `OrderStorePort`/`CreditStorePort` 泛型签名、暂不接多支付渠道抽象。 |
| **收益、代价与风险** | **收益**：根除双轨漂移、彻底消除同类 Bug 复发温床，支撑多支付渠道与高并发规模化。<br>**代价**：工期长（约 3–5 个迭代单元）、跨模块回归面大，若未分批发布易在重投影改造中引入存量老订单兼容风险。 | **收益**：以约 1/3 的改动面在 1–2 个迭代内 100% 消除全部 14 项 P0/P1 资金/死锁 Bug 及核心性能雪崩点。<br>**代价**：仍保留 `PLAN_CATALOG` 兜底、大文件体量及 `OrderStorePort`/`CreditStorePort` 强转债。 |
| **实施、验证与回滚** | 按下方 T1 → T2 → T3 → T4 → T5 → T6 顺序分 PR 渐进交付；每批均跑全量 `pnpm check:constraints` + 真机 PG/Redis 集成测试。回滚须按批独立回退，禁止回滚已修复的资金校验逻辑。 | 优先执行 T1（订单/支付 P0）→ T2（订阅/退款 P0）→ T3（积分/计量 P1）→ T4（批处理与行锁减负）；每批可独立上线验证。 |
| **剩余债务与演进** | 剩余债务极低（仅存量无 `subscription_segments` 历史老单兼容分支，待老单全部自然过期后可下线）。 | 明确保留 D-001 双轨清理、D-005 Store 品牌类型重构、D-006 声明式 `PendingFeePolicy`、D-008 大文件拆分。<br>**演进到 A 的触发条件**：① 接入支付宝/第二支付渠道前（触发 D-004/D-008）；② 新增下一个需要 `pendingFee` 的长程计费能力前（触发 D-006）；③ 套餐定价全面切 DB 驱动前（触发 D-001）。 |

**推荐：优先采用 B（MVP 紧急止血 + 最小收敛），分 4 个小闭环批次落地；待 P0/P1 归零并稳态运行后，再按上述触发条件推进 A 的架构收敛。**
- **推荐理由**：当前已证实 8 项 P0 与 6 项 P1 属于可直接造成资金损失、用户权益永久冻结或资损套利的真实缺陷，优先以最小改动面快速清零风险比一次性大重构安全得多；同时 B 方案不削弱任何校验与真机回归要求。
- **会改变推荐的条件**：若团队近期正准备接入第二支付渠道或进行大规模套餐体系改版，则建议在 T1/T2 止血后直接顺延执行 T5/T6（方案 A），避免二次返工。

---

## 六、有限偿债任务

### T1：修复订单与支付 P0 状态死锁、重复建单与回调安全（B-01/B-02/B-03/B-13、D-003/D-004）
- **关联方案与目标**：A/B 共用；消除退款终态卡死、互斥重复建单、改价误毁支付码与 PG 锁内高频 Redis RTT。
- **范围与非目标**：`packages/core-domains/src/order/{refund.service,order.service,order-settlement}.ts`、`wechat-pay.adapter.ts`、`apps/api/src/modules/order/public-payment.routes.ts` 及对应集成测试。非目标：暂不拆分 `order.service.ts` 文件结构。
- **保留行为**：支付/退款幂等键语义、双付独立退款隔离、金额微元整分校验。
- **动作与依赖**：
  1. `settleRefundResultLocked` 将 `CLOSED` 纳入 `onOrderRefundFailed` 触发条件；
  2. `wechat-pay.adapter.ts` 识别微信 `queryRefund` 404 `RESOURCE_NOT_EXISTS` 映射为明确无单状态，使 `syncRefundStatus` 可安全收敛 `PENDING + SENT` 死单（并补微信 `mchid`/`appid`/`currency`/`Invalid Date`/空 `transaction_id` 校验与 `Wechatpay-Serial` 多公钥映射）；
  3. `createOrder` 互斥关旧单遇 `compensatedPaid === true` 时中止建单并抛出 `409 ORDER_ALREADY_PAID`；将带 `initialChannelCode` 的首笔拉起纳入安全幂等锁或复用 `init:${order.id}:1`；
  4. `initiatePayment` 幂等命中 `FAILED` 交易时拒绝返回空 `200`（明确报错或允许受控重发）；`adjustOrderPrice` 先校验订单状态/有效期/原价上限（并拒绝多行单或按比例分摊）再关闭微信 `PENDING` 单；
  5. `handlePayCallback`/`handleRefundCallback` 校验 `channelCode` 与路由渠道族一致，`public-payment.routes.ts` 补结构化错误日志；将 PG 事务内多余 `lease.checkpoint('remote')` 收敛为外调前/提交前单次校验。
- **验证与退出**：新增真机 PG+Redis 集成测试覆盖 `CLOSED` 恢复、4xx 拒单+404 查退收敛、`compensatedPaid` 中止、改价失败不毁二维码，全量 `order-center.integration.test.ts` 通过。
- **风险与回滚**：若 `Wechatpay-Serial` 配置变更引发验签异常，可先降级回退单公钥兜底；禁止回滚 `CLOSED` 恢复与 `compensatedPaid` 拦截（异常时应暂停入口并前滚修复）。
- **负责人 / 决定**：待确认（未授权实施）。

### T2：修复订阅分段、升档与退款算价 P0 资金与状态机缺陷（B-04/B-05/B-06/B-07/B-08/B-09/B-14、D-001）
- **关联方案与目标**：A/B 共用；消除退款算价归零/少退、预约自毁、服务段复活、老客退款后继续免费发分及升档污染续费。
- **范围与非目标**：`packages/billing/src/domain/{segment-reschedule,refund-credit-scope,subscription-pricing}.ts`、`packages/core-domains/src/subscription/{refund-plan.service,subscription-segment-sync,plan-refund-credit,subscription-fulfillment.service,subscription-lifecycle.jobs}.ts`、`apps/api/src/modules/subscription/{subscription-refund.service,recover-entitlements,subscription-manual.service}.ts`、`apps/api/src/modules/catalog-pricing/catalog.service.ts`、`packages/db/src/repositories/{subscription.repository,subscription-segment.repository}.ts`。非目标：MVP 阶段暂不彻底删除 `refund-policy.ts`。
- **保留行为**：952 精确分数分摊与不超原支付实付总额的底线约束。
- **动作与依赖**：
  1. `createScheduledRefundPlan` 先查 `idempotencyKey`（或原子 `onConflictDoNothing`）再取消旧 `SCHEDULED` 计划，同时拦截 `PAUSED` 段并清理非重叠旧段的 `activeRefundPlanId`；修复 `subscription-segment.repository.ts` 4 处 `SELECT-then-INSERT` 竞态；
  2. `computePlanAllocations` 收集全部 `sources.map(s => s.paymentId)` 查敞口并避免同支付跨段重复扣减；`segmentRefundFraction` 正确计入 `oldResidualMicros` 及 `PLAN_UPGRADE_DELTA`/`PLAN_UPGRADE_YEARLY_BONUS`；
  3. `subscription-refund.service.ts` 解除 984 `basePreview.allowed` 对 952 精确退款的前置阻断，修正同周期升档直退按整周期与剩余月正确估值；
  4. `rescheduleSubscriptionSegments` 跳过历史 `COMPLETED`/历史 `REVOKED` 段且不倒退有效段；在生命周期任务中将已到期段推进为 `COMPLETED`；`revokeSegmentsAndRescheduleInTx` 同步回写 `planSnapshot`/`skuCode`/`pending*`；`runDowngradeSwitchJob` 同步更新 `currentPeriodStart`/`skuCode`；
  5. `plan-refund-credit.ts` 改用 `listPendingCreditSchedules` 替代 `LIMIT 36`；`selectRefundRevokeBucketIds` 改不动点/BFS 闭包收敛并纳入 `PLAN_UPGRADE_DELTA`；
  6. `PLAN_UPGRADE` 校验 `pendingEffectiveAt` 或按 `sourceOrderId` 隔离 `updatePendingMonthlyGrantPoints` / `cancelPendingSchedulesBySubscription`；统一 `addCalendarMonths` 与 `serviceMonthBoundary` 时区为 UTC+8；对齐 `/merchant/catalog/quote` 与下单算价；修复 `failPlanRefundInTx` 锁后重读与乐观锁校验、`recover-entitlements` 支持 `liveSegments`。
- **验证与退出**：新增单测与真机集成测试覆盖年付首月用完积分退剩 11 月、跨断档撤销段、同键重试预约、父支付已部分退的升档退款、>36 条排期退款、月末 23:00 UTC 下单；全量 `packages/billing` 与 `apps/api/src/modules/subscription/*.test.ts` 通过。
- **风险与回滚**：服务段重排与退款算价变更影响资金，须先在预发/真机测试库用代表性多单链场景跑通对比；异常时暂停自动退款派发转人工复核，禁止回滚到会少退/卡死的旧逻辑。
- **负责人 / 决定**：待确认。

### T3：修复积分账本、Redis 净额一致性与待核费用闭环（B-10/B-11/B-12、D-006/D-007）
- **关联方案与目标**：A/B 共用；消除 0 点释放锁死 24h、迟到回执丢失、退款暂停取消后 402 误拒及过期桶统计失真。
- **范围与非目标**：`packages/core-domains/src/credit/{credit-hold.service,credit-reconcile.service,credit-query.port,credit-admin.service,credit-revoke.service,credit-pending-fee,credit-maintenance.jobs}.ts`、`packages/core-domains/src/catalog-pricing/metering.service.ts`、`packages/db/src/repositories/credit.repository.ts`、`packages/billing/src/adapters/redis-lua-hold.adapter.ts`、`apps/job-worker/src/worker-app.ts`。
- **保留行为**：三项会计恒等式与 Redis-PG 双层防穿仓语义。
- **动作与依赖**：
  1. `settleCommit`/`settleAggregatedCommit` 0 分释放前若已绑定 `modelDispatch`，显式写入 0 用量凭据（或检查 `rel.status === 'RELEASED'`），杜绝未释放却谎报成功；
  2. `credit.repository.ts:updatePendingFee` 拆分 `appendLatePendingFeeEvidence`（不限 `status = 'HELD'`），`pendingFeeSchema` 显式声明 `lateEvidence` 字段，`metering.service.ts:179` 放行非 `HELD` 态迟到回执透传；
  3. 统一 `holdCredits` 与其他路径同步 Redis `avail` 的口径（或在退款暂停变更时主动递增账户版本并同步 Redis）；`reconcileAccount` 在 PG 锁内或同步后对比漂移，并修复 `LUA_SYNC_AVAILABLE` 同版本覆写竞态；
  4. `getSourceBatchUsage` 结合 `findExpiredBucketLedgerPoints` 排除已过期/已回收点数；`holdExpirySweepJob` 统一使用 PG `clock_timestamp()`；
  5. `adjustCredits` 补全幂等指纹、安全整数上限与退款暂停保护；`revokeBySource` 在 `onlyBucketIds` 为空或局部子集时正确隔离 `repaidOverdraftPoints`；`meterAndConsume` 保留真实 `costCnyMicros`；`worker-app.ts` 注入 `creditService.hooks.onLowBalance`。
- **验证与退出**：运行 `packages/billing/src/credit-gate.pg-redis.integration.test.ts` 与 `apps/api/src/modules/credit/*.pg-redis.integration.test.ts` 并新增 0 点释放、迟到回执落库、退款暂停解除后即时扣费、过期桶 `consumedPoints` 负例测试。
- **风险与回滚**：可按子项独立回退（如 `onLowBalance` 钩子）；禁止回滚 `lateEvidence` 与 `ZERO_USAGE` 释放校验。
- **负责人 / 决定**：待确认。

### T4：消除后台定时任务队头饥饿与补齐核心查询索引（D-002、D-005 索引部分、D-007 缓存部分）
- **关联方案与目标**：A/B 共用；防止租户增长或毒丸单导致全平台关单/发分/回放/过期清理停摆，补齐慢查索引与防改价缓存旧值回填。
- **范围与非目标**：`order-timeout-sweep.job.ts`、`subscription-monthly-grant.job.ts`、`subscription-lifecycle.jobs.ts`、`refund-plan.service.ts`、`credit-maintenance.jobs.ts`、`catalog-pricing.cache.ts`、`packages/db/src/schema/{credit,order}.ts` + 新迁移 SQL。
- **动作与依赖**：
  1. 将 6 个固定 `LIMIT` 扫描任务改造为基于游标分页（复用 `walkFrozenBatches`）+ 过滤不可处理状态/毒丸退避，并为 `replayDueScheduledRefundPlans` 加系统级分布式锁；
  2. 新增迁移补齐 `credit_ledger_allocations(tenant_id, bucket_id)` 索引及 `payment_transactions(order_id)` / `refund_orders(order_id)` 索引；
  3. `catalog-pricing.cache.ts` 写缓存改用带 `version` 单调递增校验的 Lua CAS，并在 `createSkuAdmin`/`updateSkuAdmin` 补全 `payload` 校验与完整审计快照。
- **验证与退出**：构造 201+ 条到期/暂停混合数据验证游标全覆盖不饥饿；`EXPLAIN` 核对新索引命中；并发改价+读缓存测试确认不回填旧版。
- **风险与回滚**：新索引迁移可单独 `DROP INDEX CONCURRENTLY` 回退，无破坏性表结构变更。
- **负责人 / 决定**：待确认。

### T5（仅方案 A）：订阅/退款/目录彻底单一真源化与 Store 品牌类型加固（D-001/D-005）
- **关联方案与目标**：仅 A；下线 984 旧退款与硬编码 `PLAN_CATALOG` 价格分支，恢复 `OrderStorePort`/`CreditStorePort` 的 `TenantTx`/`PlatformTx` 编译期互斥。
- **范围与非目标**：依赖 T1–T4 稳定运行后执行；新增单测验证类型负例（`PlatformTx` 禁传租户仓储）。
- **负责人 / 决定**：待确认（可延后至下次套餐改版或新增支付渠道前触发）。

### T6（仅方案 A）：核心巨型文件拆分与 `PendingFeePolicy` / `PaymentChannelPort` 抽象解耦（D-004/D-006/D-008）
- **关联方案与目标**：仅 A；剥离 `order.service.ts`/`refund.service.ts` 对 `MOCK_WECHAT_*` 与 `subscription` 的耦合，按 ≤300 行拆分超大服务文件与 `worker-app.ts` 装配模块，将 `asset.understand` 特判抽象为声明式策略。
- **负责人 / 决定**：待确认（触发条件：接入第二支付渠道或新增下一类长程计费场景前）。

---

## 七、下一步选择

- **A（全局最优）**：按 T1 → T2 → T3 → T4 → T5 → T6 完整推进，先清零全部 14 项 P0/P1 Bug，再彻底完成双轨下线、品牌类型加固与大文件解耦（推荐在近期有接入多支付渠道或套餐改版计划时选用）。
- **B（MVP，推荐）**：聚焦执行 T1 → T2 → T3 → T4，以最小改动面优先清零全部 14 项 P0/P1 资金/状态机死锁 Bug、消除后台任务队头饥饿并补齐关键索引，保留 T5/T6 按明确触发条件演进。
- **C（暂缓治理 / 先补证）**：暂不修改代码，优先针对第四节 4 项「待核验」及高危项（B-01 ~ B-08）编写只读复现验证用例在真机 PG+Redis 跑出实测失败证据后再排期修复。

选择状态：用户已选择 **A（全局最优方案，T1 → T6）**（来源：2026-12-31 对话交互选项） · 下一阶段范围与授权：待用户确认是否直接授权按 T1 → T6 分批实施，或先创建 Feature 细化设计后再编码。

---

## 八、复查与知识回流

- **复查触发**：T1–T4 任一批次合并后；或接入第二支付渠道、调整套餐/退款规则、新增 `pendingFee` 计费场景前。
- **旧发现状态（对照 `docs/technical-debt/2026-12-17-repository-02.md`）**：
  - `D8`（月赠结转饥饿）、`D9`（日对账首批固定）：已通过 `walkFrozenBatches` 解决，但同类根因仍存在于其余 6 个后台扫描任务中（已归入 **D-002**）。
  - `D24`（积分事务边界）、`D26`（账本分摊缺 `bucket_id` 索引）：证据仍有效，已并入 **D-005** 并在 `order.store.ts` 发现同类边界擦除与缺失索引。
- **授权后建议回流位置**：
  - `.agents/rules/05-saas-security-billing.md`：补充「支付/退款终态（含 `CLOSED`/404）全量对称恢复」与「统一 UTC+8 计费自然月锚点、PG `clock_timestamp()` 权威时钟」条款；
  - `scripts/constraints/`：在 T2 静态门禁中扩展拦截 `as TenantTx` 强转擦除品牌类型的写法；
  - 真机回归测试集：将 B-01 ~ B-14 全部沉淀为 `*.pg-redis.integration.test.ts` 负例断言。
