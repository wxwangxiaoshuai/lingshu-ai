# 业务测试计划：994 独立支付与订单中心模块

> Feature：994 | 有效需求来源：[PRD.md](../spec/PRD.md)（AC-01 ~ AC-07、FR-01 ~ FR-10、BR-01 ~ BR-09、NFR-01 ~ NFR-05） | 代码基线：`main@e15cccd`（叠加 994 工作区实现与 `0006_payment_order_center.sql`） | 当前状态：已完成真实环境业务验收（TC-01 ~ TC-09 全部通过）

[返回需求简报](../BRIEF.md) | [查看产品需求规格（PRD）](../spec/PRD.md) | [查看技术方案](../design/TECH_DESIGN.md) | [查看设计评审报告](../review/design_review.md)

---

## 范围与依据

- **本次工作说明**：Feature 994 技术方案已通过三轮终审（[design_review.md](../review/design_review.md)），尚未进入编码实现阶段；本次仅制定端到端业务测试计划与验收前置清单，不启动服务、不执行测试、不修改生产或测试代码。
- **有效需求来源**：[PRD.md](../spec/PRD.md) 全量业务需求（FR-01 ~ FR-10、CHG-01 ~ CHG-02）、业务规则（BR-01 ~ BR-09）、非功能指标（NFR-01 ~ NFR-05）与验收标准（AC-01 ~ AC-07）。
- **高风险边界依据**：[TECH_DESIGN.md](../design/TECH_DESIGN.md) 与 [design_review.md](../review/design_review.md) 识别并闭环的 8 项资金与并发高风险点，重点纳入端到端验收：
  1. 持 `orderId` 非可重入锁关旧单遇渠道已支付转补单无自死锁（P0-1）；
  2. 合法付款回调延迟（`paidAt <= expiresAt` 且未关闭）正常履约 vs 真超时（`paidAt > expiresAt` 或已 `CLOSED`）入 `CONFLICT`（P0-2）；
  3. 欠费只读租户（`FROZEN_READONLY`）续费放行 vs 平台风控冻结（`isFrozen`）拦截（P1-1）；
  4. `createOrder` 预下单失败后幂等重放自动补拉首笔支付（P1-2）；
  5. `ZERO_AMOUNT` 零元单原子落库与结算（P1-3）；
  6. 同步退款终态直调无锁内层防自死锁（P1-4）；
  7. 任意 `NODE_ENV` 下 `WECHAT_PAY_MODE=prod` 缺任一必填配置启动 fail-fast 与生产模拟路由物理 404（P2-1）；
  8. `createPrepay` 失败释放 `PENDING` 槽位与滞后回调安全兜底（P2-2）。
- **测试边界**：本模块为纯后端基础设施与领域服务（`packages/shared`、`packages/db`、`apps/api`），通过进程级领域 Port、HTTP 三域 API、公开回调端点与后台任务入口验证；**不包含**前端收银台/订单 UI、具体积分/订阅算价（`995`）与 KYB 实名认证（`993`）。

---

## 已有测试覆盖

> 说明：994 编码实现与迁移（`0006_payment_order_center.sql`）已完成，下表汇总当前版本（`main@e15cccd` + 工作区 994 变更）的自动化测试入口与 2026-12-02 实际执行结果。

| 需求 / 业务行为 | 已有测试或入口 | 覆盖范围及结果依据 | 仍需补验的部分 |
|---|---|---|---|
| 全仓静态硬约束（无物理外键、全表全字段中文注释、禁 `any`/`console.log`/裸 `throw new Error()`、SSOT 枚举）（CHG-02, NFR-02, NFR-05） | [check-constraints.mjs](file:///d:/dev/lingshu-ai/scripts/check-constraints.mjs)（`pnpm check:constraints`） | **通过（退出码 0）**：SQL: 6（含 `0006_payment_order_center.sql`）、TS: 150、UI: 64 全量合规 | 无 |
| 共享契约、Branded ID、RBAC 权限与日志脱敏（CHG-01, NFR-03） | [shared.test.ts](file:///d:/dev/lingshu-ai/packages/shared/src/shared.test.ts)（`pnpm --filter @lingshu/shared test`） | **通过（8/8）**：覆盖 994 状态/渠道枚举、`admin.orders.manage`、Order/Tx/Refund Branded ID（≤32）与支付敏感字段脱敏 | 无 |
| 分布式锁互斥、异常释放与 Watchdog（BR-03, NFR-01） | [redis.test.ts](file:///d:/dev/lingshu-ai/packages/redis/src/redis.test.ts)（`pnpm test`） | **通过（4/4）**：内存锁单测通过；真 Redis 7 并发串行与 5 秒节流已由真库集成测试与独立验收脚本验证 | 无 |
| PG16 `lingshu_app` 非超管 `FORCE RLS` 硬隔离（CHG-02, NFR-02） | [rls.integration.test.ts](file:///d:/dev/lingshu-ai/packages/db/src/rls.integration.test.ts)（`pnpm --filter @lingshu/db test`） | **通过（5/5，`@lingshu/db` 合计 7/7）**：`lingshu_app`（`rolsuper=false, rolbypassrls=false`）真库验证 `orders`、`payment_transactions`、`refund_orders` 跨租户 SELECT/UPDATE/DELETE/INSERT 拦截 | 无 |
| API 全链路单测与真库高并发集成测试（FR-01 ~ FR-10、BR-01 ~ BR-09） | [order-center.test.ts](file:///d:/dev/lingshu-ai/apps/api/src/order-center.test.ts)（10 tests）、[order-center.integration.test.ts](file:///d:/dev/lingshu-ai/apps/api/src/order-center.integration.test.ts)（1 test）（`pnpm --filter @lingshu/api test`） | **通过（28/28）**：覆盖 TC-01 ~ TC-09 逻辑与 PG16 + Redis 7 真库 10 并发回调、T1/T2 双付、SAVEPOINT 回滚、5s 节流、5 并发退款回调；其余 TC-01 ~ TC-08 真库分支由独立验收脚本补齐验证 | 无（本次验收已补全真库全分支验证） |

---

## 待验业务用例

### TC-01：业务无关下单、价格三元组、幂等补拉、互斥分组与零元单直通闭环

- **关联需求**：AC-01, FR-01, FR-05, BR-01, BR-02, BR-05, NFR-01（含评审 P1-2、P1-3）
- **前提与数据**：
  - PG16 + Redis 7 测试环境就绪，已完成 `0006_payment_order_center.sql` 迁移；
  - 租户 A（正常 `ACTIVE` 状态）具备有效 `TenantContext`；
  - 已向 `OrderFulfillmentRegistry` 动态注册测试业务桩 `(bizDomain='test_domain', bizType='TEST_PLAN')`（记录 `onOrderPaid` 与 `afterCommit` 执行次数）。
- **操作步骤**：
  1. 调用 `OrderService.createOrder` 使用未注册的 `(bizDomain='test_domain', bizType='UNKNOWN')` 下单；
  2. 调用 `createOrder` 传入不一致价格三元组（`original=1,000,000`、`discount=100,000`、`payable=800,000`）或微信渠道非分整倍金额（`payable=10,500` 微元）；
  3. 使用 `idempotencyKey='idem_o1'` + `initialChannelCode='WECHAT_NATIVE'` 调用 `createOrder`；首次模拟 `createPrepay` 网关瞬时失败，随后使用**相同** `idempotencyKey` 与一致参数再次调用 `createOrder`，成功后第三次再以相同 `idempotencyKey` 重放；再以相同 `idempotencyKey` 但篡改 `payableAmountMicros` 调用一次；
  4. 携带 `exclusiveGroup='sub'` 并发发起创建两笔不同 `idempotencyKey` 的订单 O1 与 O2；
  5. 创建价格三元组为 `original=1,000,000`、`discount=1,000,000`、`payable=0` 的零元订单 O3。
- **预期结果**：
  1. 未注册业务类型与非法价格三元组/非分整倍金额均返回 `400` 校验错误且无脏数据落库；
  2. 首次预下单失败时仅 `payment_transactions` 释放 `PENDING` 槽位（置 `FAILED`），订单保持 `UNPAID`；同 `idempotencyKey` 第二次重试自动以新交易幂等键补拉预下单成功并返回有效凭证；第三次重放直接返回同一订单及持久化 `payParamsSnapshot`（不重复建单/建交易）；参数冲突返回 `409 BILLING_IDEMPOTENCY_CONFLICT`；
  3. 并发互斥下单结束后，库中该租户 `exclusiveGroup='sub'` 严格仅存 1 笔 `UNPAID` 订单，被替代旧单及其活跃交易均自动置为 `CLOSED`（`closeReason='EXCLUSIVE_SUPERSEDED'`）；
  4. 零元订单 O3 自动生成 `channelCode='ZERO_AMOUNT'`、`amountMicros=0`、`status='SUCCEEDED'` 交易单，O3 状态直接流转为 `paymentStatus=PAID, fulfillmentStatus=SUCCEEDED`，测试履约处理器与 `afterCommit` 严格各执行 1 次，且写有 `audit_logs`。
- **验证方式与证据**：PG16 + Redis 7 集成测试（`apps/api/src/order-center.integration.test.ts`）；保留命令输出、数据库三表状态与履约计数器断言结果。
- **清理**：测试结束通过 `withPlatformAdminTransaction` 清理租户 A 测试订单、交易与审计记录。

---

### TC-02：1:N 换渠道支付尝试、Raw Body 验签、金额篡改拦截与 10 并发回调幂等履约

- **关联需求**：AC-02, FR-01, FR-02, FR-03, FR-04, FR-05, BR-03, BR-04, BR-09, NFR-01, NFR-03
- **前提与数据**：
  - 租户 A 存在 `UNPAID` 订单 O1（`payableAmountMicros=9,900,000`），已通过商家主理人（`tenant_owner`）以 `WECHAT_NATIVE` 创建交易 T1（携带 `idempotencyKey='pay_t1'`）；
  - 微信支付处于 `mock` 模式（同时具备带缩进/换行 JSON 的微信 v3 原始报文验签单测环境）。
- **操作步骤**：
  1. 使用相同 `idempotencyKey='pay_t1'` 重复调用 `POST /api/v1/merchant/orders/:orderId/pay`；
  2. 主理人调用 `POST /api/v1/merchant/orders/:orderId/pay` 切换为 `WECHAT_JSAPI`（携带 `openid` 与新 `idempotencyKey='pay_t2'`）创建交易 T2；
  3. 检查 T1 与 T2 的 `outTradeNo` 格式及长度，核对交易状态；
  4. 向渠道大类小写归一化入口 `POST /api/v1/public/payments/wechat/notify`（以及大小写混合路径如 `/WECHAT/notify`）分别投递：① 错误签名请求（含带缩进/换行原始 JSON 报文验证 Raw Body 未被二次序列化篡改）；② 签名合法但实付金额为 `9,800,000` 微元的金额篡改回调；
  5. 使用 `Promise.all` 以 **10 并发**向 T2 投递合法支付成功回调（实付 `9,900,000` 微元）。
- **预期结果**：
  1. 步骤 1 幂等重放不新建交易，返回 T1 与原持久化 `payParamsSnapshot`；
  2. 步骤 2 成功后，T1 自动置为 `CLOSED`，T2 为 `PENDING`，同订单严格仅存 1 笔 `PENDING` 交易；T1 与 T2 的 `outTradeNo` 均以 `pay_` 开头且长度 ≤ 32 字符；
  3. 错误签名返回 `401/400`（`{ code: 'FAIL' }`）；金额不匹配拒绝履约、返回 `400` 并记录 `error` 告警日志，O1 维持 `UNPAID`；
  4. 10 并发合法回调全部返回 HTTP `200`（`{ code: 'SUCCESS' }`），T2 置为 `SUCCEEDED`，O1 置为 `paymentStatus=PAID, fulfillmentStatus=SUCCEEDED, paidTxId=T2.id`，履约处理器 `onOrderPaid` 与 `afterCommit` 钩子严格各执行 **1 次**，`audit_logs` 记录支付成功与 `traceId`。
- **验证方式与证据**：PG16 + Redis 7 并发集成测试 + 微信 v3 Raw Body 验签单测；保留 10 并发响应码、履约计数与审计记录断言。
- **清理**：清理租户 A 测试订单、交易及审计记录。

---

### TC-03：极端并发双付防资损（`DUPLICATE_PAID`）与指定双付交易独立原路退款

- **关联需求**：AC-03, FR-04, FR-09, FR-10, BR-03, BR-07, NFR-01
- **前提与数据**：
  - 租户 A 订单 O1（`payableAmountMicros=9,900,000`）存在两笔支付尝试 T1 与 T2，模拟旧尝试关单失败导致 T1 与 T2 均在渠道侧扣款成功；
  - 平台管理员账号具备 `admin.orders.manage` 权限。
- **操作步骤**：
  1. 使用 `Promise.all` **同时并发**向 T1 与 T2 投递合法支付成功回调；
  2. 平台管理员调用 `GET /api/v1/admin/orders?hasDuplicatePaid=true` 及 `GET /api/v1/admin/orders/:orderId` 检索并核对双付异常；
  3. 平台管理员调用 `POST /api/v1/admin/orders/:orderId/refunds`，显式指定被标记为 `DUPLICATE_PAID` 的交易 ID 发起全额原路退款 R1（`9,900,000` 微元）；
  4. 投递 R1 退款成功回调（若渠道非同步终态），核对原订单与退款单最终状态。
- **预期结果**：
  1. 在 `orderId` 分布式锁 + `orders FOR UPDATE` 行锁保护下，并发回调均返回 `200 SUCCESS`；严格仅 1 笔交易置 `SUCCEEDED` 并推进 O1 为 `PAID / SUCCEEDED`，履约处理器严格执行 **1 次**；
  2. 另一笔后到交易严格标记为 `DUPLICATE_PAID`（**绝不再次调用 `onOrderPaid`**），写入 `HIGH` 级审计告警；
  3. 管理端按 `hasDuplicatePaid=true` 可精准筛选出 O1，详情返回全部交易与双付标记；
  4. R1 生成 `isDuplicatePaymentRefund=true`、`outRefundNo` 以 `rfd_` 开头且长度 ≤ 32 字符；R1 退款成功后置 `SUCCEEDED`，**原订单 O1 保持 `paymentStatus=PAID`、`fulfillmentStatus=SUCCEEDED`、`refundedAmountMicros=0` 不受影响**，且不触发 `onOrderRefunded`，全过程留存 `audit_logs`。
- **验证方式与证据**：PG16 + Redis 7 真并发集成测试；保留并发双付状态快照、履约次数（=1）与双付退款后原订单未变断言。
- **清理**：清理租户 A 测试订单、交易、退款单与审计记录。

---

### TC-04：合法付款延迟回调 vs 真超时/快照冲突、瞬时失败与管理端重试/人工处置/退款收敛闭环

- **关联需求**：AC-04, FR-04, FR-05, FR-09, FR-10, BR-06（含评审 P0-2）
- **前提与数据**：
  - 租户 A 准备 5 笔 `UNPAID` 订单：
    - O1（合法付款延迟回调）：`expiresAt` 为过去时间，但订单尚未 `CLOSED`，渠道回调 `paidAt <= O1.expiresAt`；
    - O2（真超时/已关闭冲突）：已超过 `expiresAt`（或已置 `CLOSED`），渠道回调 `paidAt > O2.expiresAt`；
    - O3（快照冲突）：履约处理器抛出 `OrderSnapshotConflictError`；
    - O4（瞬时失败可重试）：履约处理器首次抛出瞬时错误（并尝试在 `tx` 内写入脏数据），第二次正常成功；
    - O4b（重试遇冲突）：履约处理器首次抛出瞬时错误，重试时抛出 `OrderSnapshotConflictError`。
- **操作步骤**：
  1. 分别向 O1、O2、O3、O4、O4b 投递合法支付成功回调；
  2. 平台管理员对 O4 调用 `POST /api/v1/admin/orders/:orderId/retry-fulfillment`；
  3. 平台管理员对 O4b 调用 `POST /api/v1/admin/orders/:orderId/retry-fulfillment`；
  4. 平台管理员对 O3 调用 `POST /api/v1/admin/orders/:orderId/resolve-conflict`，填写 `resolutionNote`；
  5. 平台管理员对 O2（`PAID / CONFLICT`）发起全额原路退款并完成退款成功；
  6. 退款完成后，平台管理员尝试对 O2（`REFUNDED`）调用 `POST /api/v1/admin/orders/:orderId/retry-fulfillment`。
- **预期结果**：
  1. **O1（合法延迟回调）**：因订单未关闭且 `paidAt <= expiresAt`，正常流转为 `paymentStatus=PAID, fulfillmentStatus=SUCCEEDED` 并完成履约（不误判为冲突）；
  2. **O2（真超时/已关闭）与 O3（快照冲突）**：均向渠道返回 `200 SUCCESS`，订单置为 `paymentStatus=PAID, fulfillmentStatus=CONFLICT`，写审计告警，且 O3 在 `SAVEPOINT` 内的业务写操作已完全回滚；
  3. **O4 与 O4b（瞬时失败）**：均向渠道返回 `200 SUCCESS`，保全收款事实置为 `paymentStatus=PAID, fulfillmentStatus=FAILED`，`SAVEPOINT` 内脏写已回滚，写审计告警；
  4. O4 重试后流转为 `fulfillmentStatus=SUCCEEDED` 并执行 `afterCommit`；O4b 重试遇快照冲突流转为 `fulfillmentStatus=CONFLICT`；
  5. O3 人工处置后流转为 `fulfillmentStatus=MANUAL_RESOLVED`，记录 `resolutionNote`、`resolvedBy`、`resolvedAt`；
  6. O2 全额退款成功后，`paymentStatus=REFUNDED` 且 `fulfillmentStatus` 自动收敛为 `MANUAL_RESOLVED`；步骤 6 对已退款单调用 `retry-fulfillment` 被明确拒绝返回 `409`；所有管理端写操作均有 `audit_logs`。
- **验证方式与证据**：PG16 + Redis 7 集成测试；保留各订单正交双状态机流转断言与 `SAVEPOINT` 回滚证据。
- **清理**：清理测试订单、交易、退款单与审计记录。

---

### TC-05：主动查单补单（含 5 秒节流）、换渠道/关单遇已支付转补单无锁死与超时自动关单治理

- **关联需求**：AC-05, FR-02, FR-06, FR-08, BR-02, BR-03, NFR-04（含评审 P0-1）
- **前提与数据**：
  - 租户 A 准备 4 笔 `UNPAID` 订单（均有活跃 `PENDING` 微信交易）：
    - O5：在 mock 渠道侧标记已支付，但未投递异步回调；
    - O5b：在 mock 渠道侧标记已支付，本地仍为 `UNPAID`（用于验证主动关单遇已支付）；
    - O5c：在 mock 渠道侧标记已支付，本地仍为 `UNPAID`（用于验证换渠道支付遇已支付）；
    - O6：`expiresAt` 已过期，渠道侧未支付；另准备 O6b：`expiresAt` 已过期但渠道侧已支付（且 `paidAt <= expiresAt` 或 `> expiresAt`）。
- **操作步骤**：
  1. 商家端对 O5 调用 `POST /api/v1/merchant/orders/:orderId/sync-status`，随后在 **5 秒节流窗口内**连续再次调用 `sync-status`（记录外部渠道 `queryTransaction` 调用次数）；
  2. 商家主理人对 O5b 调用 `POST /api/v1/merchant/orders/:orderId/close`；
  3. 商家主理人对 O5c 调用 `POST /api/v1/merchant/orders/:orderId/pay` 切换为 `WECHAT_JSAPI`；
  4. 显式触发后台任务 `OrderTimeoutSweepJob.sweepExpiredOrders()` 扫描过期订单 O6 与 O6b。
- **预期结果**：
  1. O5 首次 `sync-status` 通过事务外 `queryTransaction` 查到已支付，复用统一补单流水线将 O5 置为 `PAID / SUCCEEDED`（`synced: true, throttled: false`）；5 秒内重复请求命中 Redis 节流返回 `throttled: true` 及当前库内最新订单快照，**不重复调用外部渠道**；
  2. O5b 主动关单与 O5c 换渠道支付在持 `orderId` 锁下调渠道关单发现 `ALREADY_PAID` 后，直接经无锁内层方法完成补单履约（**无非可重入锁自死锁**，两笔订单均置为 `PAID / SUCCEEDED`），随后均向调用方返回 HTTP `409`（错误码 `ORDER_ALREADY_PAID`），且 O5c 未新建多余交易尝试；
  3. `OrderTimeoutSweepJob` 成功关闭 O6 渠道单并将 O6 及其交易置为 `CLOSED`（`closeReason='TIMEOUT_SWEEP'`）写入 `audit_logs`；O6b 关渠道单遇已支付自动转补单流（计入 `compensatedPaid`），任务返回准确统计 `{ scanned, closed, compensatedPaid, failed }`。
- **验证方式与证据**：PG16 + Redis 7 集成测试；保留外部渠道调用计数、非死锁耗时/状态与任务统计断言。
- **清理**：清理测试订单、交易、节流 Redis Key 与审计记录。

---

### TC-06：管理端原路退款（含同步终态无锁死）、前置约束、退款主动查单补偿与 `onOrderRefunded` 异常隔离

- **关联需求**：AC-06, FR-03, FR-09, FR-10, BR-01, BR-06, BR-08, BR-09, NFR-01（含评审 P1-4）
- **前提与数据**：
  - 租户 A 存在已支付微信订单 O7（`payableAmountMicros=10,000,000`，`PAID / SUCCEEDED`）、零元订单 O8（`ZERO_AMOUNT`，`PAID / SUCCEEDED`），以及已支付微信订单 O9（用于模拟渠道同步返回退款终态）；
  - O7 所属业务的 `OrderFulfillmentHandler` 注册了可选 `onOrderRefunded` 钩子（在 R2 退款时配置为抛出异常）。
- **操作步骤**：
  1. 平台管理员尝试对零元单 O8 发起退款，以及对 O7 发起非分整倍金额（`1,500` 微元）退款；
  2. 平台管理员对 O7 发起 `4,000,000` 微元部分退款 R1（`idempotencyKey='rfd_1'`），并以相同 `idempotencyKey` 重放一次，再以 5 并发向 `POST /api/v1/public/payments/wechat/refund-notify` 投递 R1 退款成功回调；
  3. 平台管理员尝试对 O7 发起超额 `7,000,000` 微元退款；
  4. 平台管理员对 O7 发起剩余 `6,000,000` 微元退款 R2（保持 `PENDING` 模拟退款异步回调丢失，同时使 `onOrderRefunded` 抛异常），随后调用 `POST /api/v1/admin/orders/:orderId/refunds/:refundId/sync-status` 主动同步退款状态；
  5. 在渠道 `createRefund` **同步返回 `SUCCEEDED` 终态**的模式下，对 O9 发起全额原路退款 R3。
- **预期结果**：
  1. 对零元单 O8 退款与非分整倍金额退款均被拒绝返回 `400`（`REFUND_NOT_ALLOWED` / 参数校验错误）；
  2. R1 幂等重放返回同一退款单（`outRefundNo` 以 `rfd_` 开头且长度 ≤ 32）；5 并发退款回调全部幂等返回 `200 SUCCESS`，R1 置 `SUCCEEDED`，O7 更新为 `refundedAmountMicros=4,000,000`、`paymentStatus=PARTIAL_REFUNDED`；
  3. 超额 `7,000,000` 微元退款被拒返回 `400`（`REFUND_AMOUNT_EXCEEDED`）；
  4. R2 经管理端 `sync-status` 事务外调 `queryRefund` 补单成功：R2 置 `SUCCEEDED`，O7 更新为 `refundedAmountMicros=10,000,000`、`paymentStatus=REFUNDED`；`onOrderRefunded` 异常在 `SAVEPOINT` 内独立隔离，**绝不回滚 R2 与 O7 的已退款终态**，写入 `HIGH` 级审计告警；
  5. O9 同步退款终态直接在无锁内层收敛为 `R3=SUCCEEDED`、`O9=REFUNDED`，**无非可重入锁自死锁**；全部管理端操作留存 `audit_logs`。
- **验证方式与证据**：PG16 + Redis 7 并发集成测试；保留金额汇总、并发回调幂等、异常隔离与无死锁完成证据。
- **清理**：清理测试订单、交易、退款单与审计记录。

---

### TC-07：欠费只读租户（`FROZEN_READONLY`）续费放行 vs 平台风控冻结（`isFrozen`）与三域 RBAC 权限隔离

- **关联需求**：AC-07, FR-06, FR-10, BR-08（含评审 P1-1）
- **前提与数据**：
  - 租户 A 处于 `FROZEN_READONLY`（欠费只读，`isFrozen=false`），拥有 `UNPAID` 订单 O10，具备 `tenant_owner` 与 `store_manager` 两个账号会话；
  - 租户 C 处于平台风控冻结（`isFrozen=true`），拥有 `UNPAID` 订单 O11 与 `tenant_owner` 会话；
  - 平台管理员账号（`platform_admin`，含 `admin.overview.read` + `admin.orders.manage`）与无管理端权限的商家账号。
- **操作步骤**：
  1. 欠费租户 A 的 `tenant_owner` 依次调用 `GET /api/v1/merchant/orders`、`POST /api/v1/merchant/orders/:orderId/pay`（O10）与 `POST /api/v1/merchant/orders/:orderId/close`（另一未付单）；
  2. 风控冻结租户 C 的 `tenant_owner` 尝试调用 `POST /api/v1/merchant/orders/:orderId/pay`（O11）与 `POST /api/v1/merchant/orders/:orderId/close`；
  3. 租户 A 的 `store_manager` 依次调用 `GET /api/v1/merchant/orders`、`GET /api/v1/merchant/orders/:orderId`、`POST /api/v1/merchant/orders/:orderId/sync-status`、`POST /api/v1/merchant/orders/:orderId/pay`、`POST /api/v1/merchant/orders/:orderId/close`；
  4. 非管理角色（`tenant_owner`）尝试访问 `/api/v1/admin/orders` 及管理端写接口；`platform_admin` 分别以具备 `admin.overview.read`（查）与 `admin.orders.manage`（写）访问对应 `/api/v1/admin/orders/*` 接口。
- **预期结果**：
  1. 欠费只读租户 A 的 `tenant_owner` 可正常查询、发起支付与关闭未付订单（不被 `FROZEN_READONLY` 误拦，保障续费解冻闭环）；
  2. 平台风控冻结租户 C 的写操作（`/pay`、`/close`）严格被拦截返回 `403`；
  3. `store_manager` 访问列表、详情与 `/sync-status`（`billing.view`）全部放行，访问 `/pay` 与 `/close`（`billing.manage`）均返回 `403`；
  4. 非管理角色访问 `/api/v1/admin/orders/*` 全部返回 `401/403`；`platform_admin` 凭对应权限正常访问，且商家端与管理端 Cookie 会话互不串通。
- **验证方式与证据**：API 集成测试（`apps/api/src/order-center.test.ts` / `order-center.integration.test.ts`）；保留各角色 HTTP 状态码与错误码断言。
- **清理**：清理租户 A、租户 C 测试状态与订单数据。

---

### TC-08：通用只读 `OrderQueryPort` 有效付费语义与 PG16 `lingshu_app` 非超管 `FORCE RLS` 硬隔离

- **关联需求**：AC-07, FR-07, CHG-02, BR-05, NFR-02
- **前提与数据**：
  - PG16 以 `lingshu_app` 非超级用户（`rolsuper=false, rolbypassrls=false`）连接（`TEST_RLS_DATABASE_URL`）；
  - 租户 A 在 `bizDomain='subscription'` 下有 1 笔 `PAID / SUCCEEDED` 订单（`bizRefId='ref_ok'`）、1 笔 `PAID / CONFLICT` 订单（`bizRefId='ref_conflict'`）与 1 笔 `PAID / FAILED` 订单（`bizRefId='ref_failed'`）；
  - 租户 B 有独立的 `orders`、`payment_transactions` 与 `refund_orders` 记录。
- **操作步骤**：
  1. 调用 `OrderQueryPort.hasPaidOrder(tenantA, { bizDomain: 'subscription', bizRefId: 'ref_conflict' })`、`hasPaidOrder(tenantA, { bizDomain: 'subscription', bizRefId: 'ref_failed' })` 与 `hasPaidOrder(tenantA, { bizDomain: 'subscription', bizRefId: 'ref_ok' })`；
  2. 调用 `OrderQueryPort.hasPaidOrder(tenantA, { bizDomain: 'subscription', bizRefId: 'ref_conflict', fulfillmentStatuses: ['CONFLICT'] })` 与 `listOrdersByBizRef(tenantA, 'subscription', 'ref_ok')`；
  3. 在租户 A 的 `withTenantTransaction` 中，不带 `WHERE` 裸查 `orders`、`payment_transactions`、`refund_orders`，并对租户 B 的三表记录执行 `UPDATE`、`DELETE` 及跨租户 `INSERT`；
  4. 租户 A 通过商家端 `GET /api/v1/merchant/orders/:orderId` 尝试查询租户 B 的订单 ID。
- **预期结果**：
  1. `OrderQueryPort.hasPaidOrder` 默认仅对 `ref_ok`（`PAID + SUCCEEDED`）返回 `true`，对 `ref_conflict` 与 `ref_failed` 均返回 `false`（防止异常单误触发下游 KYB 门槛或首购资格消耗）；显式传参覆写 `fulfillmentStatuses` 后按指定口径返回 `true`；`listOrdersByBizRef` 仅返回本租户匹配订单；
  2. `lingshu_app` 非超管真库事务中，租户 A 裸查三表仅见租户 A 数据，对租户 B 三表的 `UPDATE`/`DELETE` 影响行数均为 `0`，跨租户 `INSERT` 被 RLS `WITH CHECK` 拒绝抛错且无残留行；
  3. 商家端 API 跨租户查询租户 B 订单返回 `404`。
- **验证方式与证据**：真库 RLS 集成测试（`packages/db/src/rls.integration.test.ts`）+ 订单集成测试；保留角色非超管校验与三表拦截断言。
- **清理**：通过 `withPlatformAdminTransaction` 清理租户 A、租户 B 测试数据。

---

### TC-09：生产 Fail-Fast（不限 `NODE_ENV`）、模拟路由生产物理 404、日志脱敏与全仓自动化门禁

- **关联需求**：AC-07, FR-03, FR-04, BR-04, NFR-03, NFR-05（含评审 P2-1）
- **前提与数据**：
  - 994 全部代码与迁移完成；具备完整 8 项微信支付 `prod` 模拟配置项用于缺省对比测试。
- **操作步骤**：
  1. 分别在 `NODE_ENV='test'`、`NODE_ENV='development'` 与 `NODE_ENV='production'` 下设置 `WECHAT_PAY_MODE='prod'`，逐一缺失 8 项必填配置（`WECHAT_PAY_MCH_ID`、`WECHAT_PAY_APP_ID`、`WECHAT_PAY_SERIAL_NO`、`WECHAT_PAY_PRIVATE_KEY`、`WECHAT_PAY_API_V3_KEY`（及非 32 字节非法长度）、`WECHAT_PAY_PLATFORM_PUBLIC_KEY`、`WECHAT_PAY_NOTIFY_URL`、`WECHAT_PAY_REFUND_NOTIFY_URL`）调用 `loadEnv()`；
  2. 以 `NODE_ENV='production'`（配合合法 prod 环境变量）构建 Fastify 应用实例，分别请求 `POST /api/v1/public/payments/wechat/mock-notify` 与 `POST /api/v1/public/payments/wechat/mock-refund-notify`；
  3. 通过结构化 Logger 输出包含 `privateKey`、`apiV3Key`、`ciphertext` 等敏感字段的对象，核验脱敏结果；
  4. 在仓库根目录执行全仓 L3 自动化门禁：`pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints`。
- **预期结果**：
  1. 无论 `NODE_ENV` 为何值，只要 `WECHAT_PAY_MODE='prod'` 且缺任一必填项（或 `apiV3Key` 非 32 字节、URL 非法 HTTPS），`loadEnv()` 立即 fail-fast 抛错中止，绝不静默回退 `mock`；
  2. `NODE_ENV='production'` 下 `/mock-notify` 与 `/mock-refund-notify` 路由物理未挂载，请求返回 HTTP `404`；
  3. Logger 输出中商户私钥、APIv3Key 与密文字段全部被脱敏替换（无明文泄露）；
  4. `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全部退出码为 `0`（无物理外键、全中文字段/表注释、零 `any`/零 `console.log`/零业务裸 `throw new Error()`）。
- **验证方式与证据**：单元测试（`order-center.test.ts`、`shared.test.ts`）+ 根目录 CLI 全仓门禁输出。

---

## 待确认与补齐事项

### 1. 业务规则待确认项
- 无。PRD 待确认事项为空，技术方案经三轮终审已全部闭环（[design_review.md](../review/design_review.md)）。

### 2. 实施阶段须补齐的开发测试（对应 TECH_DESIGN T1 ~ T8）
- **T1（`packages/shared/src/shared.test.ts`）**：补齐正交双状态枚举、渠道枚举、`admin.orders.manage` 权限、Order/Tx/Refund Branded ID（≤ 32 字符约束）及 Logger 支付敏感路径脱敏单测。
- **T2（`packages/db/src/rls.integration.test.ts`）**：扩展 `orders`、`payment_transactions`、`refund_orders` 三表在 `lingshu_app` 非超管下的真库 `FORCE RLS` 读写与 `WITH CHECK` 拦截测试。
- **T3 ~ T7（`apps/api/src/order-center.test.ts`）**：补齐 `WECHAT_PAY_MODE=prod`（不限 `NODE_ENV`）8 项配置 fail-fast、生产 `mock` 路由物理 404、微信 v3 RSA-SHA256 Raw Body 验签（含缩进/换行 JSON）与 AEAD_AES_256_GCM 解密、`allowFrozenReadonly` / `anyPermissions` 守卫、状态机纯函数及 I/O 期间无活动 PG 事务单测。
- **T8（`apps/api/src/order-center.integration.test.ts`）**：补齐覆盖 AC-01 ~ AC-07 及 TC-01 ~ TC-09 的 PG16 + Redis 7 真库端到端与真并发集成测试（含 10 并发支付回调、T1/T2 并发双付、5 并发退款回调、关单/换渠道遇已支付无自死锁、同步退款终态无自死锁）。

### 3. 真库验收环境前置条件（执行验收前需就绪）
- **PostgreSQL 16 实例**：已执行 `pnpm db:migrate`（含 `0006_payment_order_center.sql`），并配置好 `NOBYPASSRLS` 非超级用户 `lingshu_app` 及环境变量 `TEST_RLS_DATABASE_URL` / `TEST_DATABASE_URL`；
- **Redis 7 实例**：提供可连接的 `TEST_REDIS_URL`，用于验证 `orderId` 真分布式锁串行化与 `/sync-status` 5 秒节流窗口；
- **测试夹具与业务桩**：集成测试套件内置可编程 `OrderFulfillmentHandler` 桩（支持正常成功、`afterCommit` 计数、抛 `OrderSnapshotConflictError`、抛瞬时错误、退款 `onOrderRefunded` 抛异常），以及可配置同步/异步终态与预下单失败的微信 `mock` 适配器控制句柄。

---

## 业务验收执行记录（2026-12-02）

### 1. 执行元数据与环境
- **执行时间**：`2026-12-02 22:21 ~ 22:27 +08:00`
- **被测代码版本**：`main@e15cccd` + 当前工作区 Feature 994 完整未提交实现（含 `packages/db/migrations/0006_payment_order_center.sql`、`packages/shared`、`packages/db`、`apps/api`）
- **运行环境**：
  - PostgreSQL 16（Docker `lingshu-postgres`，库 `lingshu_ai` 已完成全部 6 个迁移），业务连接角色经 SQL 核验为 `lingshu_app`（`rolsuper=false, rolbypassrls=false`）；
  - Redis 7（Docker `lingshu-redis`，用于 `createRedisLock` 分布式锁与 `/sync-status` 5 秒节流窗口）；
  - 独立真库业务验收脚本：[verify-994-acceptance.ts](file:///C:/Users/Administrator/.gemini/antigravity/brain/ad131b3b-d9f9-4045-8301-42b906aab96f/scratch/verify-994-acceptance.ts)。
- **整体结论**：**通过**（TC-01 ~ TC-09 全部在真实 PG16 `lingshu_app` + Redis 7 与自动化门禁下验证通过，无失败/受阻项，测试数据 0 残留）。

### 2. 命令执行与退出码证据（cwd：`d:\dev\lingshu-ai`）

| 序号 | 执行命令 | 退出码 | 核心输出摘要 |
|---|---|---|---|
| 1 | `pnpm --filter @lingshu/shared test` | `0` | `src/shared.test.ts` 8 passed (8) |
| 2 | `pnpm --filter @lingshu/db test` | `0` | `src/db.test.ts` (2) + `src/rls.integration.test.ts` (5)，7 passed (7) |
| 3 | `pnpm --filter @lingshu/api test` | `0` | 5 test files, 28 passed (28)，含 `order-center.test.ts` (10) 与 `order-center.integration.test.ts` (1) |
| 4 | `pnpm --filter @lingshu/api exec tsx "C:\Users\Administrator\.gemini\antigravity\brain\ad131b3b-d9f9-4045-8301-42b906aab96f\scratch\verify-994-acceptance.ts"` | `0` | PG 角色 `lingshu_app` 校验通过；TC-01 ~ TC-08 全分支在真 PG16 + Redis 7 全部 `[PASS]`；`[CLEANUP]` 删除 3 个测试租户及临时管理员 |
| 5 | `pnpm build; if ($LASTEXITCODE -eq 0) { pnpm typecheck }; if ($LASTEXITCODE -eq 0) { pnpm test }; if ($LASTEXITCODE -eq 0) { pnpm check:constraints }` | `0` | `build` 8/8、`typecheck` 8/8、`test` 13/13、`check:constraints` 通过（SQL: 6, TS: 150, UI: 64） |
| 6 | `docker exec lingshu-postgres psql -U postgres -d lingshu_ai -c "SELECT count(*) AS acc994_tenants FROM tenants WHERE name LIKE 'ACC994%'; SELECT count(*) AS acc994_admins FROM users WHERE display_name = 'ACC994临时管理员'; SELECT count(*) AS orders_cnt FROM orders; SELECT count(*) AS tx_cnt FROM payment_transactions; SELECT count(*) AS refund_cnt FROM refund_orders;"` | `0` | `acc994_tenants=0`、`acc994_admins=0`、`orders_cnt=0`、`tx_cnt=0`、`refund_cnt=0` |

### 3. 逐项用例验收结果（TC-01 ~ TC-09）

| 用例编号 | 验收状态 | 验证载体 | 实际观察与关键证据 |
|---|---|---|---|
| **TC-01** | **通过** | `verify-994-acceptance.ts`（PG16 + Redis 7）+ `order-center.test.ts` | 未注册 `bizType`（400 `ORDER_FULFILLMENT_NOT_REGISTERED`）、非法三元组与非分整倍（400）均拒绝；P1-2 首次 `createPrepay` 失败释放 `PENDING` 槽位（1 笔 `FAILED`），同 `idempotencyKey` 第二次自动补拉成功（1 笔 `PENDING`），第三次重放返回同订单/同交易，篡改参数返 409 `BILLING_IDEMPOTENCY_CONFLICT`；`exclusiveGroup='sub'` 并发下单仅留 1 笔 `UNPAID`，旧单及交易置 `CLOSED (EXCLUSIVE_SUPERSEDED)`；P1-3 零元单直通 `ZERO_AMOUNT (amountMicros=0, SUCCEEDED)`，订单 `PAID/SUCCEEDED`，`onOrderPaid` 与 `afterCommit` 各执行 1 次并落 `audit_logs`。 |
| **TC-02** | **通过** | `verify-994-acceptance.ts` + `order-center.integration.test.ts` + `order-center.test.ts` | `WECHAT_NATIVE` T1 幂等重放返回同交易；换渠道 `WECHAT_JSAPI` T2 后 T1 自动 `CLOSED`、T2 `PENDING`，`outTradeNo` 均以 `pay_` 开头且 ≤32；`/WECHAT/notify` 错签返 401、金额篡改（9,800,000）返 400 且 `paidCount=0`；10 并发合法回调全部返 200，`onOrderPaid` 与 `afterCommit` 严格各 1 次，订单 `PAID/SUCCEEDED` 且 `paidTxId=T2.id`；微信 v3 RSA-SHA256 Raw Body（含缩进/换行 JSON）与 AEAD_AES_256_GCM 解密单测通过。 |
| **TC-03** | **通过** | `verify-994-acceptance.ts` + `order-center.integration.test.ts` | T1/T2 真并发双付回调均返 200，`onOrderPaid` 仅执行 1 次，严格 1 笔 `SUCCEEDED`、1 笔 `DUPLICATE_PAID`；管理端 `GET /api/v1/admin/orders?hasDuplicatePaid=true` 精准检出；指定 `DUPLICATE_PAID` 交易发起独立退款 R1（`isDuplicatePaymentRefund=true`、`outRefundNo` 以 `rfd_` 开头且 ≤32），回调成功后 R1=`SUCCEEDED`，原订单保持 `PAID/SUCCEEDED`、`refundedAmountMicros=0`，`onOrderRefunded` 未触发（计数=0）。 |
| **TC-04** | **通过** | `verify-994-acceptance.ts` + `order-center.integration.test.ts` | O1（`paidAt <= expiresAt`）正常 `PAID/SUCCEEDED`；O2（`paidAt > expiresAt`）入 `PAID/CONFLICT`，全额原路退成功后收敛 `REFUNDED/MANUAL_RESOLVED`，再调 `retry-fulfillment` 返 409；O3 快照冲突入 `PAID/CONFLICT` 且真 PG `SAVEPOINT` 回滚 `stores.name` 脏写，管理端 `resolve-conflict` 后置 `MANUAL_RESOLVED` 并落 `resolutionNote/resolvedBy/resolvedAt`；O4/O4b 首次瞬时失败入 `PAID/FAILED` 且 `SAVEPOINT` 回滚脏写，管理端 `retry-fulfillment` 后 O4 转 `SUCCEEDED`（触发 `afterCommit`）、O4b 转 `CONFLICT`。 |
| **TC-05** | **通过** | `verify-994-acceptance.ts` + `order-center.integration.test.ts` | O5 首次 `/sync-status` 补单成功（`synced=true, throttled=false, paymentStatus=PAID`，`queryTransaction` +1），5 秒内二次请求命中 Redis 7 节流（`throttled=true`，外部调用次数不变）；P0-1 验证 O5b 关单与 O5c 换渠道遇渠道已支付均无自死锁完成补单为 `PAID/SUCCEEDED` 并返 `409 ORDER_ALREADY_PAID`（O5c 未新建多余交易）；`OrderTimeoutSweepJob.sweepExpiredOrders()` 实测返回 `{"scanned":2,"closed":1,"compensatedPaid":1,"failed":0}`，O6=`CLOSED (TIMEOUT_SWEEP)`，O6b=`PAID/SUCCEEDED`。 |
| **TC-06** | **通过** | `verify-994-acceptance.ts` + `order-center.integration.test.ts` | 零元单 O8 退款返 `400 REFUND_NOT_ALLOWED`，非分整倍（`1,500`）返 400；部分退款 R1（4M）幂等重放返回同退款单，5 并发退款回调全返 200，O7 更新为 `PARTIAL_REFUNDED (4,000,000)`；超额 7M 退款返 `400 REFUND_AMOUNT_EXCEEDED`；剩余 6M 退款 R2 在 `onOrderRefunded` 写脏数据并抛异常场景下，经管理端 `sync-status` 补偿成功，O7=`REFUNDED (10,000,000)`，真 PG `SAVEPOINT` 回滚 `stores.name` 脏写且未回滚退款终态；P1-4 验证 O9 同步退款终态无自死锁直接收敛 `R3=SUCCEEDED, O9=REFUNDED`。 |
| **TC-07** | **通过** | `verify-994-acceptance.ts`（PG16 + Redis 7）+ `order-center.test.ts` | 租户 A 置 `FROZEN_READONLY (is_frozen=false)` 后 `tenant_owner` 查单、`/pay`、`/close` 全部 200 放行；租户 C 置 `is_frozen=true` 后 `/pay`、`/close` 均 403 拦截；`store_manager` 列表/详情/`/sync-status` 全部 200，`/pay`、`/close` 均 403；商家会话访 `/api/v1/admin/orders` 返 401，`platform_admin` 访 `/api/v1/admin/orders` 返 200。 |
| **TC-08** | **通过** | `verify-994-acceptance.ts` + `packages/db/src/rls.integration.test.ts` | `OrderQueryPort.hasPaidOrder` 默认仅对 `ref_ok (PAID+SUCCEEDED)` 返回 `true`，对 `ref_conflict`/`ref_failed` 返回 `false`，显式 `fulfillmentStatuses: ['CONFLICT']` 覆写返回 `true`，`listOrdersByBizRef` 返回 1 条，跨租户 B 返回 `false`；商家端跨租户查单返 404；`rls.integration.test.ts`（5/5）在 `lingshu_app` 非超管下验证 `orders`、`payment_transactions`、`refund_orders` 三表 `FORCE RLS` 读写与 `WITH CHECK` 硬隔离。 |
| **TC-09** | **通过** | `order-center.test.ts` + `shared.test.ts` + 全仓 L3 门禁 | `WECHAT_PAY_MODE=prod` 在 `test/development/production` 下缺 8 项任一配置、非 32 字节 `apiV3Key` 或非 HTTPS URL 均 `loadEnv()` fail-fast；`NODE_ENV=production` 下 `/mock-notify` 与 `/mock-refund-notify` 物理 404；Logger 敏感字段脱敏通过；全仓 `pnpm build`、`pnpm typecheck`、`pnpm test`、`pnpm check:constraints` 全部退出码 0。 |

### 4. 数据清理核验
- 独立验收脚本 `finally` 块在同一 PG 连接事务内执行 `SELECT set_config('app.is_platform_admin', 'true', true)`，按外键逻辑顺序清理 `refund_orders`、`payment_transactions`、`orders`、`audit_logs`、`users`、`stores`、`tenants` 及临时管理员账号；
- 脚本退出后通过 `docker exec lingshu-postgres psql` 核验：`ACC994%` 租户 = `0`、临时管理员 = `0`、`orders` = `0`、`payment_transactions` = `0`、`refund_orders` = `0`，确认 **0 条残留数据**。
