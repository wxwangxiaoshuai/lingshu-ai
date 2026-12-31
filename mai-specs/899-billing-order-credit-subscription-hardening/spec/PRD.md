# PRD：订单、支付、积分、订阅与定价全局缺陷修复与架构治理

> 状态：已评审需求基线 | 负责人：汪小帅

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：2026-12-31 针对订单、支付、积分、订阅计划与目录定价五大核心资金与权益域完成深度静态审计（[2026-12-31-billing-order-credit-subscription.md](../../../docs/technical-debt/2026-12-31-billing-order-credit-subscription.md)），证实存在 **14 项 P0/P1 正确性与资金/状态机缺陷（B-01 ~ B-14）** 及 **8 项系统性技术债（D-001 ~ D-008）**，会导致渠道退款 `CLOSED`/4xx 拒单后服务段与额度永久死锁、年付首月用光积分被阻断退剩余 11 个月、预约退款同键重试自毁、升档退款丢失转入残值与卡死、老客退款后继续免费发分、0 分释放锁死 24h、迟到回执丢失及批处理队头饥饿。
- **目标**：按用户选定的 **方案 A（全局最优，T1 → T6）**，一次性清零全部 14 项 P0/P1 资金与状态机缺陷，消除后台定时扫描队头饥饿、PG 行锁内高频远程 Redis 续租检查与核心慢查缺索引问题，并收敛双轨算价真源、加固 `TenantTx`/`PlatformTx` 品牌类型边界与拆分/解耦高风险巨型模块。
- **成功指标**：
  - 全部 14 项 P0/P1 缺陷均有对应真机 PG 16 + Redis 7 集成测试或纯函数单测负例覆盖并通过；
  - `pnpm check:constraints` 全绿（零新增违例）；
  - 全量受影响模块构建、类型检查与真机集成测试通过，且测试数据零残留。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 商家 / 平台运维 | 支付、改价、退款（含微信 `CLOSED` 与 4xx 拒单） | 作为商家与平台运营，我希望支付与退款状态机在任何渠道终态或异常下都能闭环收敛，避免重复下单、误毁支付码或服务段永久冻结 | FR-01, FR-02, FR-03 |
| US-02 | 商家 / 平台运营 | 订阅升档、提前续费、标准退订与预约退款 | 作为商家与平台运营，我希望年付/季付/升档/多单链的退款算价、积分回收、预约重试与服务段重排 100% 精确，不发生少退、归零、权益残留或老客退款后继续免费发分 | FR-04, FR-05, FR-06, FR-07 |
| US-03 | 商家 / 财务对账 | 0 点释放、迟到回执、退款暂停与余额对账 | 作为商家与财务，我希望 0 点消费立即释放冻结、迟到回执可靠落库审计、退款暂停解除后立即恢复可用额度、过期积分不被误计为已消耗 | FR-08, FR-09 |
| US-04 | 平台研发 / 运维 | 大规模租户月末到期、高并发下单与后续迭代 | 作为平台运维与研发，我希望后台定时任务无队头饥饿、事务锁内无多余远程 Redis 往返、查询命中索引、Store 保持编译期租户隔离且定价/退款维护单真源 | FR-10, FR-11, FR-12 |

## 3. 总体业务流程

### BF-01：资金与权益闭环修复链路

**参与者与起止**：商家/管理端发起订单、支付、订阅或积分操作，经 `order` / `subscription` / `credit` / `catalog-pricing` 核心域与 `job-worker` 定时任务闭环收敛。

```mermaid
flowchart LR
    A[下单/改价/退款/预约] --> B{渠道与状态机校验}
    B -->|微信 CLOSED 或 404 无单| C[安全收敛 FAILED/CLOSED 并触发 onOrderRefundFailed]
    B -->|互斥旧单 compensatedPaid| D[中止建单返回 409 ORDER_ALREADY_PAID]
    B -->|预约退款同键重试| E[先查幂等键再替换旧约 拦截 PAUSED]
    C --> F[单真源重排与投影 subscriptions + 回收积分]
    F --> G[Redis/PG 净额一致 + 游标任务防饥饿]
```

**流程说明**：所有渠道终态与业务异常均对称回滚或明确收敛，消除任何“永久 `PENDING+SENT` / 永久 `PAUSED` / 永久 `HELD`”的悬挂态（关联 FR-01 ~ FR-12、BR-01 ~ BR-06）。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | `syncRefundStatus` 查退时微信返回 404 `RESOURCE_NOT_EXISTS` | `orderId`, `refundId` | 识别渠道明确无单并收敛本地 `PENDING + SENT` 退款单为 `FAILED`，触发 `onOrderRefundFailed` 恢复订阅服务段与可退额度 | 退款单进入终态 `FAILED`，不再永久占额或锁死服务段 | BR-01 |
| FR-10 | 后台定时任务扫描到期/待处理记录（超时关单、月赠发分、降档切换、到期处理、预约回放、冻结与桶过期） | 平台级定时触发 | 统一采用游标分页推进并跳过/隔离已暂停或不可处理记录；`replayDueScheduledRefundPlans` 加分布式锁 | 单批积压或毒丸记录不再阻塞后续正常租户 | BR-05 |
| FR-11 | 迁移执行与缓存更新 | `0075` 迁移 SQL / 改价写缓存 | 新增 `credit_ledger_allocations(tenant_id, bucket_id)`、`payment_transactions(order_id)`、`refund_orders(order_id)` 索引；目录/计价缓存写改用版本号 CAS Lua | 消除全表扫描与并发改价旧值回填 | NFR-01 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-02 | 微信退款回调/查退返回 `CLOSED`；`handlePayCallback`/`handleRefundCallback` 收到回调 | 渠道回调报文与路由参数 | `settleRefundResultLocked` 将 `CLOSED` 同样纳入 `onOrderRefundFailed`；回调层校验 `channelCode` 属于回调渠道族、校验微信 `mchid`/`appid`/`currency`/`Invalid Date`/空 `transaction_id`、支持 `Wechatpay-Serial` 多公钥，并在 `public-payment.routes.ts` 记录结构化错误日志 | 渠道关闭对称恢复业务段，回调具备跨渠道与证书轮换防护及可观测性 | BR-01 |
| FR-03 | `createOrder` 互斥关旧单、`initiatePayment` 失败同键重试、`adjustOrderPrice` 改价 | 订单/支付请求 | 旧单 `compensatedPaid === true` 直接中止建单抛 `409 ORDER_ALREADY_PAID`；`createOrder` 带 `initialChannelCode` 消除锁外竞态；`initiatePayment` 命中 `FAILED` 拒绝返回空 `200`；`adjustOrderPrice` 先校验状态/有效期/原价上限及单行限制再关微信 `PENDING` 单 | 杜绝重复建单、空支付参数与误毁有效支付码 | BR-01 |
| FR-04 | 预约退款创建/重试/失败/补派与服务段仓储写入 | 预约退款输入与渠道回调 | `createScheduledRefundPlan` 先按 `idempotencyKey` 查重再取消旧 `SCHEDULED` 计划，拦截 `PAUSED` 段并清理非重叠段标记；`failPlanRefundInTx` 锁后重读并校验乐观锁；`settlePlanRefundInTx` 防止空 `payableAllocations` 误判完成；仓储 4 处写改原子 `onConflictDoNothing` / 锁内查重 | 幂等重试不自毁、多段预约无残留指针、并发写零 500 | BR-02 |
| FR-05 | 升档退款分摊、标准退订直退、动态试算与发分取消 | 订单与服务段快照 | `computePlanAllocations` 按全部 `sources.paymentId` 查敞口且同支付不重复扣减；`segmentRefundFraction` 正确纳入 `oldResidualMicros` 与升档增量桶；`subscription-refund.service` 解除 984 对 952 的阻断并修正同周期升档直退估值；`cancelPostCutoffSchedules` 改用 `listPendingCreditSchedules`；`selectRefundRevokeBucketIds` 闭包收敛并含 `PLAN_UPGRADE_DELTA`；对齐 `/merchant/catalog/quote` 与下单算价 | 年付/升档/老客退款金额与积分回收 100% 准确 | BR-02, BR-03 |
| FR-06 | 服务段到期、退款重排、降级切档、途中升档与人工延期/补办 | 生命周期与管理端操作 | 到期段推进为 `COMPLETED`；`rescheduleSubscriptionSegments` 跳过历史 `COMPLETED`/历史 `REVOKED` 段且不倒退有效段；`revokeSegmentsAndRescheduleInTx` 同步回写 `planSnapshot`/`skuCode`/`pending*`；`runDowngradeSwitchJob` 更新 `currentPeriodStart`/`skuCode`；`PLAN_UPGRADE` 按 `sourceOrderId` 隔离发分排期并拦截已付费 `pendingEffectiveAt`；`recover-entitlements` 兼容 `liveSegments`；`manualExtend` 同步段终点且不破坏原单退款；`recoverPausedSegmentsInTx` 恢复冻结状态；统一 `addCalendarMonths` 与 `serviceMonthBoundary` 为 UTC+8 | 服务段与主订阅投影严格一致，零 24h 时区错位 | BR-02, BR-03 |
| FR-08 | 模型调用 0 点释放、`pendingFee` 迟到回执与 `meterAndConsume` 0 点计价 | 冻结单、回执与计量输入 | `settleCommit`/`settleAggregatedCommit` 0 点释放已派发单时写入 0 用量凭据并校验 `RELEASED`；`updatePendingFee` 拆分非 `HELD` 迟到回执更新、`pendingFeeSchema` 保留 `lateEvidence`、`settleCommit` 放行迟到回执；`meterAndConsume` 保留真实 `costCnyMicros` | 0 点调用立即解冻，迟到回执可靠落库审计 | BR-04 |
| FR-09 | 积分冻结/对账/调账/来源回收/批次用量查询与后台预警 | 积分读写与定时核销 | 统一 `holdCredits` 与全链路 Redis 净额口径并修复 `LUA_SYNC_AVAILABLE` 同版本覆写；`getSourceBatchUsage` 排除已过期/已回收点数；`holdExpirySweepJob` 改用 PG `clock_timestamp()`；`adjustCredits` 补全幂等指纹、安全整数上限与退款暂停保护；`revokeBySource` 局部回收隔离 `repaidOverdraftPoints`；`worker-app.ts` 注入 `creditService.hooks.onLowBalance` | 消除 402 误拒、假漂移告警与统计失真，恢复后台低余额预警 | BR-04 |
| FR-12 | 架构收敛（T5–T6）：双轨清理、Store 品牌类型与模块解耦 | `packages/billing`、`packages/core-domains`、`packages/db`、`apps/api` | 清理 `plans.ts` 死算价函数与 `refund-plan.service.ts` 死代码；恢复 `OrderStorePort`/`CreditStorePort` 的 `TenantTx`/`PlatformTx` 品牌隔离边界并移除 `__inMemoryTx`；削减 PG 事务锁内多余 `lease.checkpoint('remote')`；补全 `createSkuAdmin`/`updateSkuAdmin` 完整性校验与审计；按职责拆分高耦合热点模块并收敛 `order`/`refund` 反向依赖 | 降低长期维护成本并通过全部静态门禁 | BR-06, NFR-02 |

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | 支付/退款任何明确非成功终态（`FAILED` / `CLOSED` / 渠道 404 无单）必须对称释放占额并触发业务域恢复钩子；双付独立退款（`isDuplicatePaymentRefund`）继续严格隔离，不触碰正常订单与服务段 | FR-01, FR-02, FR-03 |
| BR-02 | 所有订阅自然月递推（服务期、续费、退款、重排）统一使用北京时间（UTC+8）锚点；`subscription_segments` 历史 `COMPLETED`/`REVOKED` 段不可被重排篡改 | FR-04, FR-05, FR-06 |
| BR-03 | 标准退订具备定价快照时直接走 952 精确服务月/季度封顶算法，不受 984 整单积分比例归零阻断；退款总额永不超过对应原支付实际剩余可退金额 | FR-05, FR-06 |
| BR-04 | 积分三项会计恒等式保持 100% 守恒；`pendingFee` 全部时钟判定统一使用 PG `clock_timestamp()` | FR-08, FR-09 |
| BR-05 | 跨租户后台定时扫描任务均须支持分页/游标推进与毒丸隔离，严禁因固定 `LIMIT` 导致全平台正常租户饥饿 | FR-10 |
| BR-06 | 严禁物理外键 DDL；全部业务表逻辑外键必须建索引；Store/Repository 保持 `TenantTx` 与 `PlatformTx` 互斥，严禁在生产代码中保留 `in-memory` 假事务类型 | FR-11, FR-12 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | 单次 `createRefund` / `order` PG 事务内最多执行 1 次提交前租约检查（不再在持 `FOR UPDATE` 行锁期间串行发起 9 次远程 Redis RTT） | 源码审查与集成测试验证 |
| NFR-02 | `pnpm check:constraints`（含 T1/T2/T3/T4/L1/B3/E1/C3）100% 通过，所有受影响包构建、类型检查与本地真机 PG 16 + Redis 7 集成测试全绿且零残留数据 | CI / 本地命令行实测 |

## 7. 范围与边界（Scope）

- **包含**：FR-01 ~ FR-12，覆盖 T1–T6 全部 Bug 修复、索引迁移 `0075`、双轨与死代码清理、品牌类型加固及真机回归测试。
- **不包含**：前端页面 UI 改造（零前端改动）；历史已结案账本流水或已完结历史订单的数据回刷；新增支付宝等第二支付渠道的完整商业接入。
- **依赖**：本地 PostgreSQL 16（`5432`）与 Redis 7（`6379`）真机环境（已确认在线）。

## 9. 验收标准（Acceptance Criteria）

### AC-01：订单与支付状态机闭环（T1）
**关联**：FR-01, FR-02, FR-03, BR-01
- **Given**：存在常规订阅退款单或互斥组待支付订单
- **When**：① 微信退款返回 `CLOSED`；② 渠道拒单后查退返回 404；③ 互斥关旧单探测到 `compensatedPaid === true`；④ `initiatePayment` 失败后同键重试；⑤ `adjustOrderPrice` 传入超原价金额
- **Then**：① `CLOSED` 触发 `onOrderRefundFailed` 恢复服务段；② 404 收敛为 `FAILED` 释放占额；③ 中止建单抛 `409 ORDER_ALREADY_PAID`；④ 不返回空 `payParams: {}`；⑤ 校验失败不销毁微信 `PENDING` 单；跨渠道回调被拒绝且异常写入结构化日志
- **验证方式**：`order-center.integration.test.ts` 与新增真机 PG+Redis 负例测试

### AC-02：订阅分段、升档与退款算价精确性（T2）
**关联**：FR-04, FR-05, FR-06, BR-02, BR-03
- **Given**：年付首月用光积分、跨断档续费、同周期升档、父支付曾部分退款、累计发分排期 >36 条、月末 23:00 UTC 下单等场景
- **When**：执行预约退款创建与同键重试、标准退订试算与执行、升档履约、降级切档与退款重排
- **Then**：① 同键重试不自毁预约且拦截 `PAUSED`；② 父支付已退额精确纳入分摊且 `oldResidualMicros` 不丢失；③ 年付首月用光当月积分仍可退剩余 11 个月；④ `rescheduleSubscriptionSegments` 不篡改历史 `COMPLETED`/`REVOKED` 段且重投影同步 `planSnapshot`/`pending*`；⑤ >36 条排期退款全部取消待发计划；⑥ 升档不污染其他 `sourceOrderId` 发分；⑦ UTC+8 时区完全一致
- **验证方式**：`packages/billing` 单测 + `apps/api/src/modules/subscription/*.pg-redis.integration.test.ts` 真机测试

### AC-03：积分账本、Redis 净额与待核费用闭环（T3）
**关联**：FR-08, FR-09, BR-04
- **Given**：已绑定 `modelDispatch` 的冻结单、已释放待核单收到迟到回执、存在退款暂停桶与过期桶的租户
- **When**：执行 0 点 `settleCommit`、迟到 `recordPendingFeeEvidence`、退款暂停解除后立即 `holdCredits`、`getSourceBatchUsage`、`adjustCredits`、`revokeBySource(onlyBucketIds)`
- **Then**：① 0 点调用立即解冻为 `RELEASED`；② 迟到回执可靠落库且可累计多条；③ 退款暂停解除后合法请求不被 Redis 误拒 402；④ 过期桶不计入 `consumedPoints`；⑤ `holdExpirySweepJob` 使用 PG `clock_timestamp()`；⑥ 局部回收不重复计入 `repaidOverdraftPoints`
- **验证方式**：`packages/billing/src/credit-gate.pg-redis.integration.test.ts` + `apps/api/src/modules/credit/*.pg-redis.integration.test.ts`

### AC-04：后台任务防饥饿、索引、缓存与架构收敛（T4–T6）
**关联**：FR-10, FR-11, FR-12, BR-05, BR-06, NFR-01, NFR-02
- **Given**：超过单页上限（>200）的到期/暂停混合数据、并发改价与读缓存、全仓静态约束检查
- **When**：执行 6 个后台定时扫描任务、执行 `0075` 迁移、运行 `pnpm check:constraints` 与受影响包构建/测试
- **Then**：① 毒丸/暂停记录不阻塞后续正常租户；② 3 个新索引生效；③ 改价并发不回填旧版缓存；④ 清理死代码与 `__inMemoryTx`，恢复品牌类型边界并降低行锁内远程 RTT；⑤ 全部约束检查、构建、类型检查与真机集成测试全绿且零残留数据
- **验证方式**：真机集成测试 + `pnpm check:constraints` + `pnpm build` / `typecheck`

## 待确认事项

无（用户已明确选择方案 A 全局最优 T1–T6 并授权 `/my-auto-feature` 自动推进）。
