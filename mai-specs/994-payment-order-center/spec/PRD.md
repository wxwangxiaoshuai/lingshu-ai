# PRD：独立支付与订单中心模块

> 状态：draft | 负责人：汪小帅 | Profile：standard | 模板：[PRD.tmpl.md](../../_templates/PRD.tmpl.md) | 有效需求来源：[BRIEF.md](../BRIEF.md) + 2026-12-02 需求深度对齐结论（拆分自原规划 002，推进顺序 1/3）

[返回需求简报](../BRIEF.md)

---

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. 当前灵枢 AI 全仓尚无独立的**支付与订单中心模块**，导致 9.9 元首次体验、正式套餐首购/续费/升级、算力加油包、通讯余额充值及未来更多商业化场景（如代运营、模板市场、硬件采购、活动立减）缺乏统一收银、订单生命周期管理、多渠道接入与回调防重基础设施；
  2. 若订单中心直接绑定单一支付渠道（如微信支付）或硬编码上层业务枚举（如 `TRIAL_99`、`CREDIT_TOPUP`），后续每接入新支付方式（支付宝、对公转账、0 元抵扣单）或新业务线都需要改造订单中心内核，违背高内聚、低耦合与开闭原则；
  3. 交易链路若缺乏「订单与支付尝试 1:N 分离」「支付状态与履约状态正交解耦」「极端双付/快照冲突/履约瞬时失败处置」「回调丢失主动查单与超时自动关单」「逆向退款闭环」等生产级防资损设计，上线后极易引发重复入账、掉单、渠道与库状态漂移及资损纠纷。

- **目标**：
  按 `01-architecture.md` 战略 DDD 与业务域纵切原则，构建**业务无关、渠道可插拔、防资损闭环、高度可扩展**的全仓独立 **Payment & Order Center（支付与订单中心）**：
  1. **1:N 独立交易模型**：沉淀 `orders`（业务订单主表）、`payment_transactions`（1:N 支付尝试与交易流水表）、`refund_orders`（1:N 逆向退款单表）三张独立核心表（全部 `BIGINT` 微元、无物理外键、`FORCE RLS`、全中文注释），天然支持同单换渠道重付、渠道级独立对账、原路退款与极端双付追踪；
  2. **彻底业务无关与双注册表扩展**：
     - 向上通过 `OrderFulfillmentRegistry` + `(bizDomain, bizType)` 动态注册解耦上层业务（新增业务零修改订单中心）；
     - 向下通过 `PaymentChannelRegistry` + `PaymentChannelPort`（归位 `apps/api/src/infra/payment/`）解耦外部支付渠道，本期交付微信支付（`WECHAT_NATIVE` / `WECHAT_JSAPI`，`mock`/`prod` 双模 + 生产 fail-fast）与内置 `ZERO_AMOUNT` 零元抵扣渠道，支付宝/对公转账零侵入扩展；
  3. **正交双状态机与异常处置闭环**：拆分 `paymentStatus` 与 `fulfillmentStatus`，覆盖履约瞬时失败幂等重试、超时/快照冲突保护（`CONFLICT` 拒覆业务）、极端双付隔离（`DUPLICATE_PAID` 不重复履约）以及管理端重试履约、人工处置冲突与原路退款闭环；
  4. **生产级防资损与商业化长期预留**：内置主动查单补单、超时自动关单扫描任务、价格三元组（原价/优惠/实付）与订单明细快照 `itemsSnapshot`，以及通用跨模块只读查询 Port（`OrderQueryPort`）。

---

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 上层业务域（`995` 订阅/计费、未来 Add-on/营销业务） | 注册业务履约并发起商业化收款 | 作为上层业务模块，我希望在启动期按 `(bizDomain, bizType)` 注册履约处理器，调用统一的创建订单与发起支付接口获取渠道凭证，并在支付成功后收到幂等、事务一致、带 `afterCommit` 钩子的履约回调，以便彻底隔离支付通道与并发防重细节，且未来新增业务无需改动订单中心。 | FR-01, FR-02, FR-04, FR-05 |
| US-02 | 商家企业主理人（`tenant_owner`）/ 店长（`store_manager`） | 换渠道支付、刷新支付结果、查账单或取消未付订单 | 作为商家主理人或店长，我希望查看本企业订单列表与详情、在支付页未收到回调时触发刷新状态（主动查单补单），或由主理人在未支付时更换支付方式/主动关单，以便顺利完成付款与对账。 | FR-02, FR-06, FR-08 |
| US-03 | 外部支付网关（微信支付等）/ 测试联调方 | 异步推送支付结果或退款结果 | 作为支付渠道网关，我希望向按渠道分发的公开回调端点推送支付或退款通知；系统验签、校验金额、在安全 RLS 上下文中幂等更新状态并履约，即使高并发重放也不会重复入账。 | FR-03, FR-04, FR-09 |
| US-04 | 平台定时任务调度器 | 定时治理超时未支付订单 | 作为系统后台任务，我希望定期扫描超过 `expiresAt` 仍未支付的订单，同步调用渠道关单并将订单置为 `CLOSED`，以便避免渠道单长期挂起与库状态漂移。 | FR-08 |
| US-05 | 合规/风控域（`993` KYB 等）及其他业务模块 | 按业务域或关联单号只读查询订单事实 | 作为 KYB 或其他业务域，我希望通过通用只读 `OrderQueryPort` 按 `bizDomain` / `bizType` / `bizRefId` 查询租户是否具备已支付订单或历史订单列表，严禁直接查询订单表。 | FR-07 |
| US-06 | 平台管理员（`platform_admin`） | 跨租户对账、排查异常单与发起退款/人工处置 | 作为平台管理员，我希望按多维度检索全平台订单、查看 `CONFLICT` / `FAILED` / `DUPLICATE_PAID` 异常记录，并能在管理端执行重试履约、人工标记冲突处置或发起原路退款（含双付交易单退款），全程审计留痕。 | FR-09, FR-10 |

---

## 3. 总体业务流程

### BF-01：业务无关下单、1:N 支付尝试与异步回调履约流程

**参与者与起止**：上层业务域创建订单 → 订单中心校验幂等与互斥组 → 创建 `orders` 与首笔 `payment_transactions`（外部渠道 HTTP I/O 均在 DB 事务外执行，支持后续换渠道新增尝试）→ 渠道异步回调或主动查单 → 验签 + 反查 `(tenantId, orderId, txId)` + **`orderId` 粒度分布式锁** + 切回租户 RLS 事务并对 `orders` 行 `FOR UPDATE` + 金额/防双付/超时/快照校验 → 事务内更新支付状态并回调 `OrderFulfillmentHandler` → 执行 `afterCommit` 钩子与审计日志。

```mermaid
flowchart LR
    A[业务域调用 createOrder] --> B[校验 idempotencyKey 与价格三元组]
    B --> C{配置了 exclusiveGroup?}
    C -->|是| D[锁内关旧渠道单并关闭同分组旧 UNPAID 订单]
    C -->|否| E[落库 orders UNPAID + PENDING]
    D --> E
    E --> F{payableAmountMicros == 0?}
    F -->|是 ZERO_AMOUNT| G[生成零元交易 SUCCEEDED 并直接进入履约]
    F -->|否| H[创建 payment_transactions 并在事务外调 createPrepay 回填凭证]
    H --> I[外部渠道异步回调 / 商家刷新主动查单]
    I --> J[渠道验签 + 反查租户与 orderId + orderId 分布式锁 + RLS 事务 FOR UPDATE]
    J --> K{订单与交易状态校验}
    K -->|本交易已 SUCCEEDED| L[幂等返回成功]
    K -->|金额不匹配| X[拒绝处理 + HIGH 告警日志]
    K -->|订单已 PAID 但为另一笔交易| M[本交易标 DUPLICATE_PAID + 高危审计告警 + 返回成功]
    K -->|订单已 CLOSED 或超 expiresAt| N[订单 payment=PAID fulfillment=CONFLICT + 审计告警]
    K -->|正常 UNPAID| O[事务更新交易 SUCCEEDED + 订单 PAID]
    G --> P[事务内调用 OrderFulfillmentHandler.onOrderPaid]
    O --> P
    P -->|成功| Q[fulfillment=SUCCEEDED + 执行 afterCommit + 写审计日志]
    P -->|抛 OrderSnapshotConflictError| R[独立事务置 fulfillment=CONFLICT + 写审计告警]
    P -->|其他瞬时异常| S[独立事务置 fulfillment=FAILED + 写审计告警待重试]
```

**流程说明**：
- **纯基础设施边界与事务外 I/O**：订单中心不感知具体订阅表、积分桶或 KYB 规则，仅通过 `bizDomain`、`bizType`、`bizRefId`、`bizPayload`、`bizSnapshot` 与已注册的 `OrderFulfillmentHandler` 协作；所有外部支付网关 HTTP 调用（`createPrepay` / `closeTransaction` / `queryTransaction` / `createRefund` / `queryRefund`）均严格在 PG 事务外执行，避免长事务拖垮连接池；
- **1:N 支付尝试与 `orderId` 级防双付**：同一笔 `UNPAID` 订单可发起多次支付尝试（如切换支付方式或二维码过期重拉），每次生成独立的 ≤32 位 `outTradeNo`；发起新尝试或商家主动关单时在 `orderId` 锁内先于事务外调旧渠道关单（若渠道返回已支付则立即转补单流并返回 `ORDER_ALREADY_PAID`）。若极端情况下两笔尝试均成功扣款（含同时并发回调），`orderId` 分布式锁 + `orders` 行级 `FOR UPDATE` 保证严格串行：仅首笔推进订单为 `PAID` 并履约，后到交易标记为 `DUPLICATE_PAID` 且**绝不重复履约**，管理端可直接针对该 `DUPLICATE_PAID` 交易发起原路退款；
- **履约异常隔离**：事务内履约发生快照冲突标记 `CONFLICT`（不覆盖业务），发生瞬时错误标记 `FAILED`（可由管理端幂等重试），但均向支付渠道返回成功避免无限重放，且严格保全“已收款”事实。关联 FR-01 ~ FR-05、FR-08 ~ FR-10、BR-01 ~ BR-09。

### BF-02：管理端原路退款与异常单处置流程

**参与者与起止**：平台管理员检索异常单（`CONFLICT` / `FAILED` / `DUPLICATE_PAID`）或客诉已付订单 → 选择重试履约、人工处置或发起原路退款 → 退款在 `orderId` 锁下校验可退余额与渠道规则并落库 `refund_orders` → 事务外调 `PaymentChannelPort.createRefund` → 渠道异步推送退款回调或管理端主动查单（`queryRefund`）→ 验签 + `orderId` 锁 + 行锁幂等更新退款单与订单退款汇总状态。

```mermaid
flowchart LR
    A[平台管理员定位目标订单/交易] --> B{选择处置动作}
    B -->|履约失败 PAID+FAILED| C[orderId 锁内调用 retry-fulfillment 幂等重放履约]
    B -->|快照冲突 CONFLICT| D[人工核查后调用 resolve-conflict 记录结论或转退款]
    B -->|原路退款 PAID / DUPLICATE_PAID| E[校验非 ZERO_AMOUNT/最小单位/可退余额并创建 refund_orders PENDING]
    E --> F[事务外调用 PaymentChannelPort.createRefund]
    F --> G[渠道退款异步回调 / 管理端主动 sync-status]
    G --> H[验签 + orderId 分布式锁 + RLS 行锁更新 refund_orders SUCCEEDED]
    H --> I[重算 orders.refundedAmountMicros 与 PARTIAL_REFUNDED / REFUNDED]
    I --> J{原为 CONFLICT/FAILED 且全额退?}
    J -->|是| K[fulfillmentStatus 自动收敛为 MANUAL_RESOLVED]
    J -->|否| L[可选触发 onOrderRefunded（异常隔离不回滚）+ 写 audit_logs]
    K --> L
```

**流程说明**：
- 支持对正常 `PAID` 订单发起全额或部分退款（累计退款额不可超过实付金额），也支持直接指定某笔 `DUPLICATE_PAID` 重复支付交易全额退回（不扣减原正常订单的已付有效状态）；`ZERO_AMOUNT` 零元单禁止发起原路退款；
- 对 `CONFLICT` / `FAILED` 订单全额退款成功后，自动将 `fulfillmentStatus` 收敛为 `MANUAL_RESOLVED`，且 `retry-fulfillment` 严禁对 `PARTIAL_REFUNDED` / `REFUNDED` 订单执行，彻底杜绝已退款单被误补发权益；
- 退款回调中的可选业务钩子 `onOrderRefunded` 若抛异常须独立隔离（保全“已退款”终态、写 `HIGH` 级审计告警并向渠道返回成功），避免网关死循环重放；所有管理端写操作强制写入 `audit_logs` 记录操作人、原因与前后快照。关联 FR-09、FR-10、BR-06、BR-08。

---

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 上层业务域调用 `OrderService.createOrder` 创建订单 | `TenantContext`、`bizDomain`（如 `'subscription'`/`'credit'`/`'telecom'`）、`bizType`（如 `'TRIAL_99'`）、`bizRefId`（可选业务关联 ID）、`subject`、价格三元组（`originalAmountMicros`、`discountAmountMicros`、`payableAmountMicros`）、`currency`（默认 `'CNY'`）、`itemsSnapshot`（订单明细行数组）、`bizPayload`、`bizSnapshot`（可选）、`exclusiveGroup`（可选）、`idempotencyKey`（必填）、`ttlMinutes`（默认 30）、可选 `initialChannelCode`（一步拉起首笔支付） | ① 校验同租户 `idempotencyKey` 幂等：已存在且关键参数一致时直接返回原单（若携带 `initialChannelCode` 且原单仍 `UNPAID`：已有未过期 `PENDING` 交易则直接返回其持久化凭证快照，若上次预下单失败尚无活跃交易则自动补拉 FR-02），参数冲突报错；② 校验价格三元组一致性（`original >= 0`、`discount >= 0`、`payable === original - discount >= 0`）与 `(bizDomain, bizType)` 已在 `OrderFulfillmentRegistry` 注册；③ 若指定 `exclusiveGroup`，在租户+分组分布式锁下先于事务外关闭旧单活跃渠道尝试（遇渠道已付则自动转补单），再于 DB 事务内关闭旧 `UNPAID` 订单；④ 生成 `ord_...` 落库 `orders(paymentStatus=UNPAID, fulfillmentStatus=PENDING)`；⑤ 若 `payableAmountMicros === 0` 则自动走 `ZERO_AMOUNT` 渠道完成支付与履约；若传入 `initialChannelCode` 则顺带调用 FR-02 发起首笔支付尝试 | 返回订单实体（及可选的首笔支付凭证）；全过程受 RLS、分布式锁与 DB 部分唯一索引保护 | BR-01, BR-02, BR-03, BR-07 |
| FR-02 | 业务域或商家主理人针对 `UNPAID` 订单调用 `OrderService.initiatePayment` 发起/切换支付尝试 | `TenantContext`、`orderId`、`channelCode`（如 `'WECHAT_NATIVE'` / `'WECHAT_JSAPI'`）、`channelParams`（如 JSAPI 所需的 `openid`）、`idempotencyKey` | ① 对 `orderId` 加分布式锁并校验 `payment_transactions` 的同租户 `idempotencyKey` 幂等（已存在直接返回原交易及持久化支付凭证快照 `payParamsSnapshot`）；② 校验订单属于本租户、处于 `UNPAID` 且未超过 `expiresAt`，且 `channelCode` 已在 `PaymentChannelRegistry` 注册并满足该渠道最小金额单位约束（如微信须为 `10,000` 微元整倍）；③ **事务外**对旧活跃 `PENDING` 尝试调用 `PaymentChannelPort.closeTransaction`：若渠道返回已支付（如 `ORDERPAID`），立即转入 FR-04 补单履约流水线并返回业务码 `ORDER_ALREADY_PAID`，严禁创建新尝试；④ 短事务关闭旧 `PENDING` 尝试并生成 ≤32 位 `outTradeNo`（`pay_...`）写入新 `payment_transactions(PENDING)`，**事务外**调用 `PaymentChannelPort.createPrepay` 获取支付凭证并短事务回填持久化快照 `payParamsSnapshot`（`codeUrl` / `prepayId` 等） | 返回新建支付交易单与持久化支付凭证；严禁 PG 事务内执行外部支付 HTTP I/O；支持同订单换渠道或过期前重拉支付 | BR-01, BR-02, BR-03, BR-04, BR-07 |
| FR-03 | 封装统一多渠道支付网关 `PaymentChannelPort` 与 `PaymentChannelRegistry`（归位 `apps/api/src/infra/payment/`） | 渠道配置与运行模式环境变量（如 `WECHAT_PAY_MODE=mock\|prod` 及微信支付 v3 商户配置 `mchId`/`appId`/`serialNo`/`privateKey`/`apiV3Key`/`notifyUrl`/`refundNotifyUrl`） | ① 定义与渠道无关的 `PaymentChannelPort` 接口（7 个标准方法）：`createPrepay`、`queryTransaction`、`closeTransaction`、`verifyAndParsePayCallback`、`createRefund`、`queryRefund`、`verifyAndParseRefundCallback`；② 本期实现并注册 3 个渠道适配器：`WECHAT_NATIVE`、`WECHAT_JSAPI`（共享微信 v3 `mock`/`prod` 实现，`prod` 缺任意必填凭证启动期 fail-fast 抛错中止）与内置 `ZERO_AMOUNT` 零元抵扣渠道；③ 保持开闭原则，未来接入支付宝/对公转账/Stripe 仅需新增适配器并注册 | 屏蔽所有外部支付网关细节，支付与退款全链路双向可查，开发/CI 零外网依赖 | BR-04, NFR-03 |
| FR-04 | 公开支付回调入口（`POST /api/v1/public/payments/:channel/notify`）及 `mock` 模拟回调端点 | 路径参数 `:channel`（统一小写归一化，支持具体渠道码及渠道大类如 `wechat` 统一承接 `WECHAT_NATIVE`/`WECHAT_JSAPI`）、渠道原始请求体与签名头；`mock` 模式提供 `/api/v1/public/payments/:channel/mock-notify` 与 `/mock-refund-notify`（仅在对应渠道 `mode === 'mock'` 且 `NODE_ENV !== 'production'` 双重条件下挂载） | ① 按 `:channel` 从 `PaymentChannelRegistry` 定位适配器并验签解析出标准 `ChannelPaymentResult`（`outTradeNo`、`providerTransactionId`、`paidAmountMicros`、`paidAt`）；② 通过受控系统级只读索引查询按 `outTradeNo` 反查 `(tenantId, orderId, txId)`；③ **对 `orderId` 加分布式锁**，随后严格切回租户 RLS 事务并在事务内对 `orders` 行执行 `SELECT ... FOR UPDATE` 串行化同订单并发；④ 幂等检查（本交易已 `SUCCEEDED`/`DUPLICATE_PAID` 直接返回成功）；⑤ 金额严格校验（不等拒履约并打 `error` 告警）；⑥ 极端双付检测（订单已 `PAID` 则将本交易置 `DUPLICATE_PAID` + 高危审计告警 + 不重复履约）；⑦ 超时/已关单检测（订单置 `paymentStatus=PAID, fulfillmentStatus=CONFLICT` + 审计告警）；⑧ 正常流转：事务内更新交易 `SUCCEEDED`、订单 `PAID` 并调用 `OrderFulfillmentHandler.onOrderPaid(tx, order)`，成功后置 `fulfillmentStatus=SUCCEEDED` 并在事务提交后执行 `afterCommit` 钩子；若抛 `OrderSnapshotConflictError` 则独立事务置 `CONFLICT`，若抛其他异常则独立事务置 `FAILED` | 100% 幂等、防同单多笔并发双付、防金额篡改、防重复履约、防快照脏覆盖 | BR-03, BR-04, BR-05, BR-06, BR-07, NFR-01, NFR-02 |
| FR-05 | 业务域注册履约回调 Port（`OrderFulfillmentRegistry` & `OrderFulfillmentHandler`） | 注册键 `(bizDomain, bizType)` 与处理器（`onOrderPaid(tx, order)`，可选 `onOrderRefunded(tx, order, refund)`） | ① 订单中心完全不定义具体业务枚举，仅维护开放注册表；② `onOrderPaid` 在同一 PG 事务 `tx` 内运行，可返回 `afterCommit?: () => Promise<void>` 钩子用于事务提交后的非事务副作用（如同步 Redis 余额、发消息通知），`afterCommit` 失败仅记录告警不回滚已成功订单；③ 未注册 `(bizDomain, bizType)` 在下单或履约时显式抛错；④ 内置测试用空履约/可编程履约桩用于本模块独立闭环验收 | 订单中心与 `995`、`993` 及未来所有商业化域彻底解耦 | BR-05, BR-06 |
| FR-06 | 商家端订单查询、换渠道发起支付、刷新状态与主动关单 API（`/api/v1/merchant/orders/*`） | 列表分页与 `bizDomain`/`bizType`/`paymentStatus`/`fulfillmentStatus` 筛选；单笔 `orderId` 详情（含支付尝试与退款摘要）；`POST /orders/:orderId/pay` 发起新支付尝试；`POST /orders/:orderId/sync-status` 刷新支付状态；`POST /orders/:orderId/close` 主动关闭未付订单 | ① 列表/详情/刷新状态校验 `billing.view`（`tenant_owner` + `store_manager` 可访问）；② 发起支付与主动关单校验 `billing.manage`（仅 `tenant_owner`）；③ 所有接口严格受租户 RLS 隔离；④ 主动关单在 `orderId` 分布式锁下仅允许 `UNPAID` 订单，先于事务外调用渠道 `closeTransaction`（若渠道返回已支付则自动转入 FR-04 补单履约流水线并返回 `ORDER_ALREADY_PAID`），确认未支付后短事务置交易与订单 `CLOSED` 并写 `audit_logs` | 商家端具备完整的查单、补单刷新、换渠道与安全取消未付单闭环 | BR-03, BR-08, NFR-02 |
| FR-07 | 跨模块通用只读查询 Port（`OrderQueryPort`） | `tenantId` + 通用过滤条件（`bizDomain`、`bizTypes[]`、`bizRefId`、`paymentStatuses[]`、`fulfillmentStatuses[]`） | 提供业务无关的只读查询方法：`hasPaidOrder(tenantId, filter)`、`getOrderById(tenantId, orderId)`、`listOrdersByBizRef(tenantId, bizDomain, bizRefId)`；其中 `hasPaidOrder` **默认仅认定 `paymentStatus = 'PAID' AND fulfillmentStatus = 'SUCCEEDED'`**（避免 `CONFLICT`/`FAILED` 异常单误触发 `993` KYB 付费门槛或误消耗 `995` 首购体验资格），同时允许调用方按需显式传参覆写 | 严格遵守跨域通信铁律，业务有效付费语义精准无误判 | BR-05, BR-06 |
| FR-08 | 主动查单补单、超时自动关单与退款查单治理机制 | ① 商家端 `POST /orders/:orderId/sync-status`（按 `orderId` 节流，如 5 秒 1 次）；② 后台定时任务 `OrderTimeoutSweepJob`（可由调度器或测试显式触发）；③ 管理端退款主动同步（见 FR-10） | ① 主动查单：对 `UNPAID` 订单的最新活跃 `payment_transactions` 在事务外调用 `PaymentChannelPort.queryTransaction`；若渠道确认已支付，则复用 FR-04 同一套 `orderId` 锁 + RLS 幂等履约核心流水线完成补单；② 超时自动关单：批量扫描 `paymentStatus = UNPAID AND expiresAt < now` 的过期订单，逐笔对 `orderId` 加锁并于事务外调用 `PaymentChannelPort.closeTransaction` 关闭渠道单，若关单前查到渠道已付则自动转补单流，确认未支付后短事务将交易与订单置为 `CLOSED` 并写审计日志 | 彻底解决支付/退款回调丢失掉单与渠道/本地状态漂移问题 | BR-02, BR-03, BR-07 |
| FR-09 | 退款单模型、渠道退款执行与公开退款回调（`POST /api/v1/public/payments/:channel/refund-notify`） | 管理端发起退款参数（`orderId`、可选 `paymentTransactionId`（用于指定退某笔 `DUPLICATE_PAID` 交易）、`amountMicros`、`reason`、`idempotencyKey`）及渠道退款异步回调/主动查单结果 | ① 拒绝 `ZERO_AMOUNT` 渠道订单发起原路退款；校验退款金额 `> 0` 且满足原支付渠道最小金额单位（微信须为 `10,000` 微元整倍）；② 对 `orderId` 加分布式锁并校验 `refund_orders` 同租户 `idempotencyKey` 幂等，在 RLS 事务 `FOR UPDATE` 下校验可退余额（常规退款 `amountMicros <= payableAmountMicros - pendingAndSucceededRefunds`；双付退款不超过该 `DUPLICATE_PAID` 交易实付额）并生成 ≤32 位 `outRefundNo`（`rfd_...`）写入 `refund_orders(PENDING)`；③ **事务外**调用 `PaymentChannelPort.createRefund`（若渠道明确 4xx 拒绝则短事务置 `FAILED` 释放可退额度；若网络超时不确定结果则保持 `PENDING` 由管理端 `sync-status` 查单确认）；④ 退款回调或管理端主动 `queryRefund` 验签/查单后，反查 `(tenantId, orderId, refundId)` 并对 **`orderId` 加分布式锁 + RLS 事务 `FOR UPDATE`** 幂等更新 `refund_orders` 为 `SUCCEEDED`/`FAILED`，重算常规订单 `refundedAmountMicros` 并流转 `paymentStatus` 为 `PARTIAL_REFUNDED` 或 `REFUNDED`；⑤ 若常规订单原为 `CONFLICT`/`FAILED` 且本次全额退款成功（`paymentStatus -> REFUNDED`），自动将 `fulfillmentStatus` 收敛为 `MANUAL_RESOLVED`；⑥ 可选调用 `onOrderRefunded(tx, order, refund)`，若抛异常须独立隔离（保全已退款终态 + 写 `HIGH` 级审计告警 + 向渠道返回成功，严禁回滚退款单导致网关死循环重放） | 提供完整、幂等、可对账、无死循环的原路退款逆向闭环 | BR-01, BR-03, BR-06, BR-08, NFR-01 |
| FR-10 | 平台管理端订单检索、异常单处置、退款发起与退款查单 API（`/api/v1/admin/orders/*`） | 多条件筛选（租户 ID、订单号、`outTradeNo`、`bizDomain`/`bizType`、`paymentStatus`、`fulfillmentStatus`、含 `DUPLICATE_PAID` 异常过滤）；`POST /orders/:orderId/retry-fulfillment`；`POST /orders/:orderId/resolve-conflict`；`POST /orders/:orderId/refunds`；`POST /orders/:orderId/refunds/:refundId/sync-status` | ① 列表与详情查询校验 `platform_admin` 权限（`admin.overview.read` 或 `admin.tenants.manage`）；② 重试履约、人工处置冲突、发起原路退款与同步退款状态校验高敏管理权限（`admin.orders.manage` 或 `admin.tenants.manage`，由本模块在 `CHG-01` 新增，零反向依赖下游 `995`）；③ `retry-fulfillment` 在 `orderId` 分布式锁下**严格校验 `paymentStatus === 'PAID' && fulfillmentStatus === 'FAILED'`**（严禁对 `PARTIAL_REFUNDED`/`REFUNDED` 订单重试履约），重试若抛 `OrderSnapshotConflictError` 须流转为 `CONFLICT`；④ `resolve-conflict` 记录 `resolutionNote` 将 `CONFLICT` 置为 `MANUAL_RESOLVED`；⑤ `refunds/:refundId/sync-status` 在事务外调用 `PaymentChannelPort.queryRefund` 并复用 FR-09 退款幂等处理流水线解决退款回调丢失；⑥ 所有写操作强制写 `audit_logs` 记录操作人、理由与快照 | 为财务对账、异常单运维与客诉退款提供完备平台级控制面 | BR-03, BR-06, BR-08, NFR-02, NFR-03 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| CHG-01 | `packages/shared` 新增业务无关订单契约、权限与 Branded ID | 枚举、权限码与 ID 工厂 | 在 `packages/shared` 新增：① `ORDER_PAYMENT_STATUSES`（`UNPAID` / `PAID` / `CLOSED` / `PARTIAL_REFUNDED` / `REFUNDED`）、`ORDER_FULFILLMENT_STATUSES`（`PENDING` / `SUCCEEDED` / `FAILED` / `CONFLICT` / `MANUAL_RESOLVED`）、`PAYMENT_TX_STATUSES`（`PENDING` / `SUCCEEDED` / `CLOSED` / `FAILED` / `DUPLICATE_PAID`）、`REFUND_ORDER_STATUSES`（`PENDING` / `SUCCEEDED` / `FAILED` / `CLOSED`）、`PAYMENT_CHANNEL_CODES`（`WECHAT_NATIVE` / `WECHAT_JSAPI` / `ZERO_AMOUNT`）；② Branded ID `OrderId`（`ord_`）/ `PaymentTransactionId`（`pay_`）/ `RefundOrderId`（`rfd_`）及对应错误码（含 `ORDER_ALREADY_PAID`）；③ 在 `permissions.ts` 新增业务无关管理端权限 `admin.orders.manage` 并赋予 `platform_admin` 角色；**严禁在订单中心契约中硬编码具体上层业务枚举** | 全仓订单与支付状态机及权限单一事实来源，独立可编译无下游依赖 | FR-01 ~ FR-10 |
| CHG-02 | `packages/db` 新增订单中心三表迁移与仓储 | SQL 迁移与 Drizzle Schema | 新增 `packages/db/src/schema/order.ts` 与 SQL 迁移，创建 `orders`、`payment_transactions`、`refund_orders` 三张表（均无物理外键、全表全字段中文注释、`ENABLE + FORCE ROW LEVEL SECURITY`）：① 三张表各自维护独立的 `(tenant_id, idempotency_key)` 唯一索引；② `orders` 建同租户同 `exclusive_group` 仅 1 笔 `UNPAID` 部分唯一索引；③ `payment_transactions` 建同订单仅 1 笔 `PENDING` 交易部分唯一索引，并包含持久化支付凭证快照字段（`pay_params_snapshot` JSONB）支撑幂等重放；④ `out_trade_no` / `out_refund_no` / `provider_transaction_id` / `provider_refund_id` 全局唯一索引；及对应 Repository（含受控最小列集系统级只读反查方法） | 支付与订单底座具备 DB 级强约束与生产级多租户隔离 | FR-01 ~ FR-10, NFR-02 |

---

## 5. UI 视觉与交互（按需）

纯后端基础设施与领域服务模块，本期不涉及前端 UI 页面变更。

---

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **整数微元、价格三元组与渠道最小单位**：所有金额字段采用 `BIGINT` 整数微元（1 元 = 1,000,000 微元），严禁浮点数。订单强制满足 `originalAmountMicros >= 0`、`discountAmountMicros >= 0`、`payableAmountMicros === originalAmountMicros - discountAmountMicros >= 0`、`currency` 默认 `'CNY'`。微信支付与微信退款均要求金额 `> 0` 且为 `10,000` 微元（1 分）整数倍；`payableAmountMicros === 0` 仅允许走 `ZERO_AMOUNT` 渠道，且 `ZERO_AMOUNT` 渠道订单严禁发起原路退款。 | FR-01, FR-02, FR-09 |
| BR-02 | **超时治理、业务互斥分组与单活跃交易约束**：① 订单默认 30 分钟超时（`expiresAt`），超时后禁止新发起支付尝试，并由 `OrderTimeoutSweepJob` 定时关渠道单与置 `CLOSED`；② 同租户同 `exclusiveGroup` 同一时刻最多 1 笔 `UNPAID` 订单（应用层关旧单 + DB 部分唯一索引双保险）；③ 同一笔 `orders` 同一时刻最多 1 笔 `PENDING` 状态的 `payment_transactions`（发起新支付尝试时先于事务外关旧渠道单 + DB 部分唯一索引双保险）。 | FR-01, FR-02, FR-08 |
| BR-03 | **回调/补单四重防线与事务外 I/O 铁律**：① `prod` 模式强制校验渠道签名与证书；② 回调实付金额必须严格等于 `payment_transactions.amountMicros`，不等立即拒绝并打 `error` 日志；③ 公开回调路由不带 `TenantContext`，先经受控最小列集系统级只读查询按 `outTradeNo`/`outRefundNo` 反查 `(tenantId, orderId, txId/refundId)`，随后**统一按 `orderId` 加分布式锁**，切回租户 RLS 事务并对 `orders` 行执行 `SELECT ... FOR UPDATE`，彻底串行化同订单下的多笔并发回调、关单与退款竞态；④ **严禁在 PG 数据库事务内执行任何外部支付网关 HTTP I/O**（`createPrepay`/`closeTransaction`/`queryTransaction`/`createRefund`/`queryRefund` 均必须在事务外执行）。 | FR-01, FR-02, FR-04, FR-06, FR-08, FR-09 |
| BR-04 | **双模多渠道适配与生产 Fail-Fast**：所有支付渠道实现统一归位 `apps/api/src/infra/payment/` 并通过 `PaymentChannelRegistry` 显式注入；当某外部渠道配置为 `prod` 模式（如 `WECHAT_PAY_MODE=prod`）且缺失任一必填密钥/证书时，服务启动期必须立即 fail-fast 抛错中止，严禁静默回退 `mock`；`mock` 模拟回调路由（`/mock-notify` 与 `/mock-refund-notify`）仅在对应渠道 `mode === 'mock'` **且** `NODE_ENV !== 'production'` 双重条件下挂载，生产环境物理 404。 | FR-03, FR-04 |
| BR-05 | **业务无关与跨域解耦铁律**：订单中心内核与表结构不得引用或硬编码 `995`（计费/订阅）、`993`（KYB）等具体业务表或枚举；上层业务通过 `OrderFulfillmentRegistry` 注册 `(bizDomain, bizType)` 处理器，其他域通过 `OrderQueryPort` 按 `bizDomain` / `bizType` / `bizRefId` / `paymentStatuses` / `fulfillmentStatuses` 只读查询（`hasPaidOrder` 默认仅认定 `PAID + SUCCEEDED`），严禁跨模块直查 `orders` / `payment_transactions` / `refund_orders`。 | FR-01, FR-05, FR-07 |
| BR-06 | **正交双状态机与异常/冲突/逆向规则**：① `paymentStatus`（`UNPAID`/`PAID`/`CLOSED`/`PARTIAL_REFUNDED`/`REFUNDED`）与 `fulfillmentStatus`（`PENDING`/`SUCCEEDED`/`FAILED`/`CONFLICT`/`MANUAL_RESOLVED`）严格正交分离；② 订单已关闭/超时或履约处理器抛出 `OrderSnapshotConflictError` 时，严禁强行覆盖业务，置 `paymentStatus=PAID`、`fulfillmentStatus=CONFLICT` 并写审计告警；③ 履约处理器抛出其他瞬时异常时，置 `paymentStatus=PAID`、`fulfillmentStatus=FAILED`，仅当 `paymentStatus === 'PAID' && fulfillmentStatus === 'FAILED'` 时允许管理端在 `orderId` 锁内幂等重试（严禁对 `PARTIAL_REFUNDED`/`REFUNDED` 订单重试履约；重试遇 `OrderSnapshotConflictError` 须流转为 `CONFLICT`）；④ 管理端人工核查后可将 `CONFLICT` 标记为 `MANUAL_RESOLVED` 或发起原路退款；对 `CONFLICT`/`FAILED` 订单全额退款成功后自动将 `fulfillmentStatus` 收敛为 `MANUAL_RESOLVED`；⑤ 退款回调中可选的 `onOrderRefunded` 若抛异常须独立隔离（保全已退款终态 + 写 `HIGH` 级审计告警 + 向渠道返回成功）。 | FR-04, FR-05, FR-09, FR-10 |
| BR-07 | **极端双付隔离（`DUPLICATE_PAID`）**：在 1:N 支付尝试模型下，若同一订单因旧尝试关单失败导致多笔交易均收到渠道支付成功通知（含多笔同时并发到达），依赖 `orderId` 分布式锁 + `orders` 行锁严格串行：仅首笔推进 `orders.paymentStatus = PAID` 并触发履约；后到交易严格标记为 `DUPLICATE_PAID`（**绝不再次调用 `OrderFulfillmentHandler`**），写入 `HIGH` 级审计告警，管理端可直接针对该 `DUPLICATE_PAID` 交易单发起全额原路退款，且不影响原订单的有效 `PAID` 状态。 | FR-04, FR-09, FR-10 |
| BR-08 | **三域路由与 RBAC 物理隔离**：外部回调挂入 `/api/v1/public/payments/:channel/*`（`:channel` 统一小写归一化，支持具体渠道码与渠道大类如 `wechat`，验签鉴权）；商家端挂入 `/api/v1/merchant/orders/*`（查询/刷新状态校验 `billing.view`，发起支付/关单校验 `billing.manage`）；管理端挂入 `/api/v1/admin/orders/*`（查询校验 `admin.overview.read` 或 `admin.tenants.manage`，重试履约/冲突处置/发起退款/同步退款状态校验 `admin.orders.manage` 或 `admin.tenants.manage`）。 | FR-04, FR-06, FR-09, FR-10 |
| BR-09 | **外部交易号长度与唯一性约束**：所有发往外部支付网关的商户单号（`payment_transactions.outTradeNo` 以 `pay_` 开头、`refund_orders.outRefundNo` 以 `rfd_` 开头）长度严格 ≤ 32 字符（基于 `IdFactory` 生成 28 字符，仅含字母数字下划线），全局唯一，满足微信支付、支付宝等主流网关硬约束。 | FR-02, FR-09 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | 同一支付/退款回调 10 并发重放，以及同一订单两笔不同交易 `T1`/`T2` 同时并发支付成功回调时，状态跃迁与履约处理器严格仅执行 1 次；同租户同 `exclusiveGroup` 并发下单仅存 1 笔 `UNPAID` | PG16 + Redis 7 并发集成测试 |
| NFR-02 | `orders`、`payment_transactions`、`refund_orders` 全部开启 `ENABLE + FORCE ROW LEVEL SECURITY`、无物理外键、全表全字段中文注释 | `lingshu_app` 非超管真库 RLS 隔离测试 + `pnpm check:constraints` |
| NFR-03 | 严禁在日志中打印商户私钥、APIv3Key、回调敏感密文；订单创建、支付成功、双付告警、关闭、履约冲突/重试、冲突人工处置与退款全链路写 `audit_logs` 且透传 `traceId` | 单元测试 + 代码审查 |
| NFR-04 | 主动查单接口（`/sync-status`）按 `orderId` 施加 Redis 节流（默认 5 秒窗口），防止恶意高频刷渠道查单配额 | 集成测试 |
| NFR-05 | `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿 | 全仓自动化门禁 |

---

## 7. 范围与边界（Scope）

- **包含**：
  - `orders`、`payment_transactions`、`refund_orders` 三表 Schema / 迁移 / FORCE RLS / Repository（CHG-02）；
  - `packages/shared` 业务无关订单状态机、渠道枚举、`admin.orders.manage` 权限、Branded ID 与错误码（CHG-01）；
  - `PaymentChannelPort` + `PaymentChannelRegistry`（微信 `WECHAT_NATIVE` / `WECHAT_JSAPI` `mock`/`prod` 双适配器 + `ZERO_AMOUNT` 零元单渠道，FR-03）；
  - `OrderFulfillmentRegistry` 动态履约注册与 `afterCommit` 钩子机制（FR-05）；
  - 统一下单、1:N 支付尝试、防双付、公开多渠道支付/退款回调、主动查单补单、超时自动关单任务（FR-01, FR-02, FR-04, FR-08, FR-09）；
  - 跨模块通用只读 `OrderQueryPort`（FR-07）；
  - 商家端订单查询/换渠道支付/刷新状态/主动关单 API 与平台管理端跨租户检索/重试履约/冲突人工处置/原路退款 API（FR-06, FR-10）；
  - PG16 + Redis 7 真库并发、RLS 与全链路集成测试。
- **不包含**：
  - 具体的积分入账、订阅状态跃迁、套餐算价与计价倍率（归属 [995](../../995-kyb-billing-pg-persistence/BRIEF.md)）；
  - 企业实名认证 KYB 与 COS 直传（归属 [993](../../993-kyb-enterprise-verification/BRIEF.md)）；
  - 支付宝、对公银行转账、Stripe 具体适配器实现（已通过 `PaymentChannelRegistry` 预留零改造扩展位，按后续排期接入）；
  - 商家端自助申请退款流程与前端收银台/订单管理 UI 页面（归属后续前端需求）；
  - 自动下载第三方日结对账单与电子发票开具引擎（已通过价格三元组、明细快照与渠道流水号预留数据底座）。
- **依赖**：前置 `997`（认证与 RLS 底座）、`996`（审计日志与 RBAC 底座）已交付。

---

## 8. 研发资源（按需）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 共享枚举、权限与 ID 工厂 | [enums.ts](file:///d:/dev/lingshu-ai/packages/shared/src/enums.ts) / [permissions.ts](file:///d:/dev/lingshu-ai/packages/shared/src/permissions.ts) / [ids.ts](file:///d:/dev/lingshu-ai/packages/shared/src/ids.ts) | 新增正交双状态枚举、渠道枚举、`admin.orders.manage` 权限与 `IdFactory.order()` / `paymentTx()` / `refundOrder()`（28 字符 ≤ 32） | 已核验 |
| RES-02 | 审计日志仓储 | [audit.repository.ts](file:///d:/dev/lingshu-ai/packages/db/src/repositories/audit.repository.ts) | 复用统一审计日志落库（记录 `traceId` 与前后快照） | 已核验 |
| RES-03 | 分布式锁与节流底座 | `packages/redis` (`DistributedLockPort`) | 统一按 `orderId` 加锁（回调/补单/关单/退款/重试）、互斥组下单加锁、查单节流 | 已核验 |

### 业务枚举与预置数据

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `ORDER_PAYMENT_STATUSES` | `UNPAID` / `PAID` / `CLOSED` / `PARTIAL_REFUNDED` / `REFUNDED` | 待支付 / 已支付 / 已关闭 / 部分退款 / 全额退款 | 建单默认 `UNPAID`；`CLOSED` 禁止发起新支付（仅延迟支付回调可转为 `PAID + CONFLICT` 以保全收款事实） |
| `ORDER_FULFILLMENT_STATUSES` | `PENDING` / `SUCCEEDED` / `FAILED` / `CONFLICT` / `MANUAL_RESOLVED` | 待履约 / 履约成功 / 履约失败(可重试) / 履约冲突 / 已人工处置 | 建单默认 `PENDING`；与 `paymentStatus` 正交 |
| `PAYMENT_TX_STATUSES` | `PENDING` / `SUCCEEDED` / `CLOSED` / `FAILED` / `DUPLICATE_PAID` | 待支付 / 支付成功 / 已关闭 / 支付失败 / 重复支付(待退款) | 建交易默认 `PENDING`；同订单至多 1 笔 `PENDING` |
| `REFUND_ORDER_STATUSES` | `PENDING` / `SUCCEEDED` / `FAILED` / `CLOSED` | 退款处理中 / 退款成功 / 退款失败 / 已关闭 | 建退款单默认 `PENDING` |
| `PAYMENT_CHANNEL_CODES` | `WECHAT_NATIVE` / `WECHAT_JSAPI` / `ZERO_AMOUNT` | 微信扫码支付 / 微信 JSAPI 支付 / 零元抵扣单 | 开放注册表，后续可扩展 `ALIPAY_*` / `OFFLINE_BANK` 等 |

---

## 9. 验收标准（Acceptance Criteria）

### AC-01：业务无关下单、价格三元组、幂等防重、互斥分组与零元单闭环
**关联**：FR-01, FR-05, BR-01, BR-02, BR-05, NFR-01
- **Given**：租户 A 具备有效商家会话，已向 `OrderFulfillmentRegistry` 动态注册测试业务 `(bizDomain='test_domain', bizType='TEST_PLAN')`。
- **When**：① 使用未注册 `bizType` 下单；② 传入不一致价格三元组（`original=1000000, discount=100000, payable=800000`）或非法非微信分整倍金额；③ 使用相同 `idempotencyKey` 连续调用 `createOrder` 2 次；④ 以 `exclusiveGroup='sub'` 并发创建订单 O1 与 O2；⑤ 创建 `original=1000000, discount=1000000, payable=0` 零元订单 O3。
- **Then**：①② 均返回 `400` 校验错误；③ 返回同一订单，库中仅 1 条记录；④ 库中仅存 1 笔 `UNPAID` 订单，旧单及其活跃交易自动置为 `CLOSED`；⑤ O3 自动生成 `ZERO_AMOUNT` 交易并直接完成 `paymentStatus=PAID, fulfillmentStatus=SUCCEEDED`，测试履约处理器执行 1 次。
- **验证方式**：PG16 + Redis 7 真库集成测试。

### AC-02：1:N 换渠道支付尝试、幂等凭证重放、公开回调验签/金额校验/并发幂等与 `afterCommit` 履约
**关联**：FR-01, FR-02, FR-03, FR-04, FR-05, BR-03, BR-04, BR-09, NFR-01
- **Given**：租户 A 存在 `UNPAID` 订单 O1（`payableAmountMicros=9,900,000`），先以 `WECHAT_NATIVE` 创建交易 T1（携带 `idempotencyKey`），再切换 `WECHAT_JSAPI` 创建交易 T2。
- **When**：① 使用相同 `idempotencyKey` 重放下单/支付接口，验证返回原持久化支付凭证快照；② 验证 T1 与 T2 的 `outTradeNo` 长度均 ≤ 32 且 T1 已自动置 `CLOSED`；③ 向 `/api/v1/public/payments/wechat/notify`（渠道大类小写归一化路由）投递错误签名回调与实付金额不匹配回调；④ 以 10 并发向 T2 投递合法支付成功回调。
- **Then**：① 幂等重放不重复建单/建交易且返回有效凭证；② T1=`CLOSED`、T2=`PENDING`，同订单仅 1 笔活跃交易；③ 错误签名返回 `401/400`、金额不匹配拒绝履约并打告警日志，O1 仍 `UNPAID`；④ 10 并发回调全部幂等返回成功，T2=`SUCCEEDED`、O1 `paymentStatus=PAID, fulfillmentStatus=SUCCEEDED`，履约处理器与 `afterCommit` 钩子严格各执行 **1 次**，`audit_logs` 有记录。
- **验证方式**：PG16 + Redis 7 并发集成测试。

### AC-03：极端并发双付防资损（`DUPLICATE_PAID`）与指定交易原路退款
**关联**：FR-04, FR-09, FR-10, BR-03, BR-07, NFR-01
- **Given**：订单 O1 存在两笔支付尝试 T1 与 T2（均已在渠道侧扣款成功）。
- **When**：① **同时并发**向 T1 与 T2 投递合法支付成功回调；② 平台管理员针对被标记为 `DUPLICATE_PAID` 的交易发起全额原路退款并收到退款成功回调。
- **Then**：① 在 `orderId` 分布式锁 + `orders` 行锁保护下，严格仅 1 笔交易置 `SUCCEEDED` 并触发履约（履约处理器严格执行 **1 次**），另一笔置 `DUPLICATE_PAID` 并写入高危审计告警，O1 维持 `PAID/SUCCEEDED`；② 退款单 R1 关联该 `DUPLICATE_PAID` 交易置 `SUCCEEDED`，原订单 O1 正常有效状态不受影响，全程有 `audit_logs` 记录。
- **验证方式**：PG16 + Redis 7 真并发集成测试。

### AC-04：超时/快照冲突（`CONFLICT`）、瞬时履约失败（`FAILED`）与管理端重试/人工处置/退款收敛闭环
**关联**：FR-04, FR-05, FR-09, FR-10, BR-06
- **Given**：① 订单 O2 已超时或已 `CLOSED`；② 订单 O3 履约处理器抛 `OrderSnapshotConflictError`；③ 订单 O4 履约处理器首次抛瞬时 DB 错误、第二次正常成功；④ 订单 O4b 履约处理器首次抛瞬时 DB 错误、重试时抛 `OrderSnapshotConflictError`。
- **When**：①②③④ 分别收到合法支付成功回调；⑤ 平台管理员对 O4 调用 `retry-fulfillment`，对 O4b 调用 `retry-fulfillment`；⑥ 平台管理员对 O3 调用 `resolve-conflict` 填写处置说明；⑦ 平台管理员对 O2（`PAID/CONFLICT`）发起全额原路退款并成功，随后尝试对 O2 调用 `retry-fulfillment`。
- **Then**：①② O2/O3 均更新为 `paymentStatus=PAID, fulfillmentStatus=CONFLICT` 并向渠道返回成功；③④ O4/O4b 更新为 `paymentStatus=PAID, fulfillmentStatus=FAILED`；⑤ O4 重试后流转为 `SUCCEEDED`，O4b 重试遇冲突流转为 `CONFLICT`；⑥ O3 人工处置后流转为 `MANUAL_RESOLVED`；⑦ O2 全额退款成功后 `paymentStatus=REFUNDED` 且 `fulfillmentStatus` 自动收敛为 `MANUAL_RESOLVED`，后续调用 `retry-fulfillment` 被拒返回 `400/409`，全部操作留存 `audit_logs`。
- **验证方式**：PG16 + Redis 7 真库集成测试。

### AC-05：主动查单补单（含节流）、换渠道/关单遇已支付转补单与超时自动关单治理
**关联**：FR-02, FR-06, FR-08, BR-02, BR-03, NFR-04
- **Given**：① 订单 O5 在 mock 渠道已支付但未投递异步回调；② 订单 O5b 在 mock 渠道已支付但本地仍为 `UNPAID`；③ 订单 O6 已超过 `expiresAt` 且渠道未支付。
- **When**：① 商家端调用 `POST /api/v1/merchant/orders/:orderId/sync-status` 刷新 O5 状态，并在 5 秒内再次连续调用；② 商家端对 O5b 调用主动关单（或换渠道发起支付）；③ 触发 `OrderTimeoutSweepJob` 扫描过期订单 O6。
- **Then**：① 首次刷新通过 `queryTransaction` 完成补单与履约（O5 置 `PAID/SUCCEEDED`），5 秒内重复请求受节流控制不重复打外部渠道；② O5b 调渠道关单发现已支付后自动转入补单履约（置 `PAID/SUCCEEDED`）并返回 `ORDER_ALREADY_PAID`；③ O6 对应渠道单被关闭，交易与订单均置为 `CLOSED` 并写 `audit_logs`。
- **验证方式**：PG16 + Redis 7 真库集成测试。

### AC-06：管理端原路退款、退款主动查单补偿、前置约束与 `onOrderRefunded` 异常隔离闭环
**关联**：FR-03, FR-09, FR-10, BR-01, BR-06, BR-08
- **Given**：租户 A 存在已支付微信订单 O7（`payableAmountMicros=10,000,000`）与零元单 O8（`ZERO_AMOUNT`）。
- **When**：① 尝试对 O8 发起原路退款，或对 O7 发起非分整倍金额（`1,500` 微元）退款；② 对 O7 发起 `4,000,000` 微元部分退款 R1 并投递退款成功回调（含并发重放）；③ 尝试发起超额 `7,000,000` 微元退款；④ 对 O7 发起剩余 `6,000,000` 微元退款 R2（模拟异步回调丢失且 `onOrderRefunded` 抛异常），由管理端调用 `POST /api/v1/admin/orders/:orderId/refunds/:refundId/sync-status` 主动同步。
- **Then**：① 零元单与非分整倍退款均返回 `400` 拒绝；② R1 成功后 O7 `refundedAmountMicros=4,000,000`、`paymentStatus=PARTIAL_REFUNDED`，并发重放幂等；③ 超额退款被拒返回 `400`；④ R2 经主动查单成功流转 `SUCCEEDED`，O7 `refundedAmountMicros=10,000,000`、`paymentStatus=REFUNDED`，`onOrderRefunded` 异常被独立隔离不回滚退款终态并写入 `HIGH` 级审计告警。
- **验证方式**：PG16 + Redis 7 并发集成测试。

### AC-07：生产 Fail-Fast、三域 RBAC 隔离、通用 `OrderQueryPort` 有效付费语义与 `FORCE RLS` 硬隔离
**关联**：FR-03, FR-06, FR-07, FR-10, BR-04, BR-05, BR-08, NFR-02, NFR-03, NFR-05
- **Given**：PG 以 `lingshu_app` 非超管角色运行，租户 A 有 1 笔 `PAID/SUCCEEDED` 订单与 1 笔 `PAID/CONFLICT` 异常单，租户 B 有独立订单。
- **When**：① `WECHAT_PAY_MODE=prod` 且缺失必填商户密钥时启动校验；② 租户 A 尝试查询/操作租户 B 订单、交易与退款单；③ `store_manager` 访问查询/刷新状态 vs 发起支付/关单；④ 核验 `admin.orders.manage` 权限对管理端写接口的控制；⑤ 调用 `OrderQueryPort.hasPaidOrder` 校验默认有效付费口径与 `listOrdersByBizRef`；⑥ 运行全仓门禁。
- **Then**：① 启动期 fail-fast 抛错退出，且生产环境下 `/mock-notify` 与 `/mock-refund-notify` 路由物理不挂载（404）；② 三表 `FORCE RLS` 严格拦截跨租户读写；③ `store_manager` 查询与刷新成功、发起支付与关单返回 `403`；④ `platform_admin` 凭 `admin.orders.manage` 放行，非管理角色返回 `403`；⑤ `OrderQueryPort.hasPaidOrder` 默认仅认定 `PAID + SUCCEEDED`（不把 `CONFLICT`/`FAILED` 误判为有效付费）；⑥ `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿。
- **验证方式**：真库 RLS 集成测试 + 单元测试 + CLI 门禁。

---

## 待确认事项

无。

---

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-02 | 从原 002 拆分独立建项并编写初版 PRD，优先补齐整体架构缺失的支付与订单中心模块 | 全文 |
| 2026-12-02 | 按需求深度对齐结论升级为高抽象、业务无关、可扩展架构：拆分 `orders` + `payment_transactions` + `refund_orders` 1:N 三表模型；抽离 `PaymentChannelPort`/`PaymentChannelRegistry`（含 `WECHAT_*` 与 `ZERO_AMOUNT`）；去除具体业务枚举硬编码改为 `(bizDomain, bizType)` 动态注册；拆分正交双状态机（`paymentStatus` + `fulfillmentStatus`）；补齐极端双付 `DUPLICATE_PAID`、主动查单补单、超时自动关单、价格三元组/明细快照及管理端重试履约/冲突处置/原路退款闭环 | 全文（FR-01~FR-10, CHG-01~CHG-02, BR-01~BR-09, AC-01~AC-07） |
| 2026-12-02 | 按深度评审结论补齐资金安全与边界闭环：将并发锁与行锁统一收敛至 `orderId` 粒度（防同单双付并发履约）；新增独立权限 `admin.orders.manage` 解除对下游 `995` 反向依赖；明确严禁 PG 事务内执行外部支付网关 HTTP I/O；补齐换渠道/主动关单遇已支付转补单、`PaymentChannelPort.queryRefund` 与管理端退款同步、`ZERO_AMOUNT` 禁退与退款最小单位校验、`CONFLICT`/`FAILED` 全额退款自动收敛 `MANUAL_RESOLVED` 及 `onOrderRefunded` 异常隔离；补充 `OrderQueryPort.hasPaidOrder` 默认有效付费语义（`PAID+SUCCEEDED`）及幂等凭证快照持久化与回调路径小写/大类归一化规则 | BF-01~02, FR-01~04, FR-06~10, CHG-01~02, BR-01~08, NFR-01, AC-02~07 |
