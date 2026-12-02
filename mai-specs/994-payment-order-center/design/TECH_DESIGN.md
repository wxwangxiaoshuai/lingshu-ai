# 独立支付与订单中心模块 技术方案

> Feature：994 | 有效需求来源：[PRD.md](../spec/PRD.md) | Profile：standard | 模板：[TECH_DESIGN.tmpl.md](../../_templates/TECH_DESIGN.tmpl.md) | 代码基线：`main@e15cccd` | 状态：待评审

[返回需求简报](../BRIEF.md) | [查看产品需求规格（PRD）](../spec/PRD.md) | [查看代码设计附录（CODE_DESIGN）](./CODE_DESIGN.md)

---

## 需求依据与验收

本方案唯一需求与验收真源为 [PRD.md](../spec/PRD.md)（FR-01 ~ FR-10、CHG-01 ~ CHG-02、BR-01 ~ BR-09、NFR-01 ~ NFR-05、AC-01 ~ AC-07）。

- **核心业务闭环**：
  1. **业务无关下单与 1:N 支付尝试**（FR-01, FR-02, AC-01, AC-02）：价格三元组校验、同租户幂等、同分组 `exclusiveGroup` 单 `UNPAID` 互斥、零元单直通 `ZERO_AMOUNT`、换渠道支付与持久化凭证快照重放。
  2. **多渠道网关与公开回调防资损**（FR-03, FR-04, FR-05, AC-02, AC-03, AC-04）：`PaymentChannelPort` + `PaymentChannelRegistry`（微信 Native/JSAPI `mock`/`prod` 双模 + `ZERO_AMOUNT`）；`OrderFulfillmentRegistry` 动态履约注册与 `afterCommit` 钩子；`orderId` 粒度锁 + `FOR UPDATE` 行锁防双付（`DUPLICATE_PAID`）、防快照冲突（`CONFLICT`）、瞬时失败隔离（`FAILED`）。
  3. **主动查单补单与超时关单治理**（FR-06, FR-08, AC-05）：商家端 `/sync-status`（5 秒节流）、换渠道/关单遇已支付转补单、`OrderTimeoutSweepJob` 过期自动关单。
  4. **管理端异常处置与原路退款闭环**（FR-09, FR-10, AC-03, AC-04, AC-06）：重试履约（禁退后重试）、冲突人工处置、常规/双付原路退款、退款异步回调与主动 `sync-status` 补偿、`onOrderRefunded` 异常隔离。
  5. **跨域只读 Port 与多租户硬隔离**（FR-07, AC-07）：通用 `OrderQueryPort`（`hasPaidOrder` 默认仅认 `PAID + SUCCEEDED`）、三表 `FORCE RLS`、三域路由与 RBAC 物理隔离、`prod` 启动期 fail-fast。
- **不做范围**：具体积分/订阅/算价（归属 `995`）、KYB 审核（归属 `993`）、支付宝/对公转账具体适配器、商家端自助退款、前端 UI、对账单下载与发票引擎。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **彻底业务无关与双注册表开闭原则**：
   - 向下通过 `apps/api/src/infra/payment/` 中的 `PaymentChannelPort` + `PaymentChannelRegistry` 屏蔽支付网关细节；
   - 向上通过 `apps/api/src/modules/order/order-fulfillment.registry.ts` 按 `(bizDomain, bizType)` 动态挂载业务处理器；订单中心不引用、不枚举任何上层业务表或类型。
2. **资金安全优先与事务外 I/O 铁律**：
   - 所有外部支付网关 HTTP I/O（预下单、查单、关单、退款、查退）**严禁**在 PostgreSQL 事务内执行；
   - 所有针对同一订单的写流转（发起支付、支付回调、主动查单、关单、退款发起、退款回调、重试履约、冲突处置）统一经 `DistributedLockPort` 按 `orderId` 加租户级锁，再在 `withTenantTransaction` 中对 `orders` 行 `SELECT ... FOR UPDATE`，根除并发双付重复履约与退款超额竞态。
3. **复用现有基础设施，零不必要新依赖**：
   - 复用 `@lingshu/shared`（`ApiResult`、`PagedResult`、`AppError`、`IdFactory`、`RedisKeys`、`hasAnyPermission`、`createLogger`）、`@lingshu/db`（`withTenantTransaction`、`withPlatformAdminTransaction`、`auditRepository`、`migrate.ts`）、`@lingshu/redis`（`DistributedLockPort`）、`apps/api/src/plugins/auth-guard.ts`。
   - 微信支付 v3 适配器直接使用 Node.js 内置 `node:crypto`（RSA-SHA256 签名/验签、AEAD_AES_256_GCM 解密）与原生 `fetch`（带 `AbortSignal.timeout`），**不引入第三方支付 SDK**。
4. **全仓硬约束合规**：无物理外键、三表及全部字段强制中文 `COMMENT`、`ENABLE + FORCE ROW LEVEL SECURITY`、`BIGINT` 整数微元、零 `any`/零 `console.log`/零业务层裸 `throw new Error()`、三域 API 路径物理隔离。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Callers["调用方与三域入口"]
        Biz["上层业务域 (995 / 未来商业化)"]
        MerchantAPI["/api/v1/merchant/orders/*\n(billing.view / billing.manage)"]
        AdminAPI["/api/v1/admin/orders/*\n(admin.overview.read / admin.orders.manage)"]
        PublicAPI["/api/v1/public/payments/:channel/*\n(签名校验 / Raw Body)"]
        KybRead["其他域只读消费 (993 KYB / 995)"]
        SweepJob["OrderTimeoutSweepJob\n(定时/显式触发)"]
    end

    subgraph OrderModule["apps/api/src/modules/order/ (独立订单业务域)"]
        OrderDomain["domain/\n状态机纯函数 · 价格三元组 · 异常类型"]
        OrderSvc["order.service.ts\n下单 · 发起支付 · 回调/查单 · 关单 · 异常处置"]
        RefundSvc["refund.service.ts\n退款发起 · 退款回调 · 退款主动查单"]
        QueryPort["order-query.port.ts\nOrderQueryPort (通用只读)"]
        FulfillReg["order-fulfillment.registry.ts\nOrderFulfillmentRegistry (bizDomain, bizType)"]
        OrderStore["order.store.ts\nPgOrderStore / InMemoryOrderStore"]
    end

    subgraph Infra["横切基础设施 (apps/api/src/infra/ & packages/*)"]
        PayReg["infra/payment/payment-channel.registry.ts\nPaymentChannelRegistry"]
        WechatAdp["infra/payment/wechat-pay.adapter.ts\nWECHAT_NATIVE / WECHAT_JSAPI (mock|prod)"]
        ZeroAdp["infra/payment/zero-amount.adapter.ts\nZERO_AMOUNT 内置渠道"]
        Lock["@lingshu/redis\nDistributedLockPort + 查单节流"]
        DB["@lingshu/db\norders / payment_transactions / refund_orders\n+ auditRepository + FORCE RLS"]
    end

    Biz --> OrderSvc
    MerchantAPI --> OrderSvc
    AdminAPI --> OrderSvc
    AdminAPI --> RefundSvc
    PublicAPI --> OrderSvc
    PublicAPI --> RefundSvc
    KybRead --> QueryPort
    SweepJob --> OrderSvc

    OrderSvc --> OrderDomain
    OrderSvc --> FulfillReg
    OrderSvc --> OrderStore
    OrderSvc --> PayReg
    OrderSvc --> Lock
    RefundSvc --> OrderDomain
    RefundSvc --> FulfillReg
    RefundSvc --> OrderStore
    RefundSvc --> PayReg
    RefundSvc --> Lock
    QueryPort --> OrderStore

    PayReg --> WechatAdp
    PayReg --> ZeroAdp
    OrderStore --> DB
```

**新增 / 变更边界总览**：
- `packages/shared`（修改）：新增正交双状态枚举、渠道枚举、`admin.orders.manage` 权限、`OrderId` / `PaymentTransactionId` / `RefundOrderId` Branded ID 及工厂、订单/支付/退款错误码、Logger 支付敏感字段脱敏路径。
- `packages/db`（新增+修改）：新增 `migrations/0006_payment_order_center.sql`、`src/schema/order.ts`、`src/repositories/order.repository.ts`，注册至 `client.ts` 与 `index.ts`。
- `apps/api/src/infra/payment/`（新增）：`payment-channel.port.ts`、`payment-channel.registry.ts`、`wechat-pay.adapter.ts`、`zero-amount.adapter.ts`。
- `apps/api/src/modules/order/`（新增）：`domain/`、`order-fulfillment.registry.ts`、`order-query.port.ts`、`order.store.ts`、`order.service.ts`、`refund.service.ts`、`order-timeout-sweep.job.ts`、`merchant-order.routes.ts`、`admin-order.routes.ts`、`public-payment.routes.ts`。
- `apps/api/src/`（修改）：`config/env.ts`（微信支付配置与 `prod` fail-fast）、`plugins/auth-guard.ts`（支持 `anyPermissions`）、`infra/in-memory-db.ts`（扩展订单内存状态）、`app.ts`（Composition Root 装配）。

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| ---- | ---------- | ---------- | ------------------- | ---- |
| **D1：履约异常与退款钩子异常隔离机制** | 使用 Drizzle 嵌套事务（PG `SAVEPOINT`）：外层事务持有 `orders FOR UPDATE` 行锁并更新收款/退款事实，内层 `SAVEPOINT` 执行 `onOrderPaid` / `onOrderRefunded`；内层抛错仅回滚业务写操作，外层继续写入 `CONFLICT`/`FAILED` 状态与 `audit_logs` 并提交。无锁释放窗口期，100% 原子保全收款/退款事实。 | 备选：外层事务整体回滚后再开独立短事务写 `PAID + CONFLICT/FAILED`。缺点是两次事务间存在短暂状态空窗且代码重复。代价：要求业务履约处理器仅依赖传入 `tx`（与 PRD FR-05 一致）。 | 推荐实施 | [§2.3.2](#232-订单编排与双状态机-orderservice) / [CODE_DESIGN §3](./CODE_DESIGN.md#3-核心状态流转与-savepoint-隔离骨架) |
| **D2：公开回调 Raw Body 验签接入方式** | 在 `public-payment.routes.ts` 注册的独立 Fastify 插件作用域内，使用 `addContentTypeParser('application/json', { parseAs: 'string' }, ...)` 保留精确原始报文字符串供微信 v3 RSA-SHA256 验签，再 `JSON.parse` 业务体。零全局副作用、零额外插件依赖。 | 备选：引入 `fastify-raw-body` 第三方包。违反克制引入依赖原则，且全局挂载增加非回调路由内存开销。 | 推荐实施 | [§2.3.5](#235-三域路由接入与安全隔离) / [CODE_DESIGN §5](./CODE_DESIGN.md#5-公开回调-raw-body-验签与渠道大类路由骨架) |
| **D3：微信支付 v3 适配器实现方式** | 基于 Node.js 原生 `node:crypto` + `fetch`（带 10s `AbortSignal.timeout`）实现 `wechat-pay.adapter.ts`，支持 `WECHAT_NATIVE` 与 `WECHAT_JSAPI` 共享底层签验/加解密与 `mock`/`prod` 双模。 | 备选：引入社区 `wechatpay-node-v3` 包。缺点是引入额外第三方依赖与潜在版本维护债；原生实现仅约 220 行且透明可控。 | 推荐实施 | [§2.3.1](#231-多渠道支付网关基础设施-infrapayment) / [CODE_DESIGN §2](./CODE_DESIGN.md#2-多渠道网关-paymentchannelport-与微信-v3-适配器骨架) |
| **D4：公开回调反查租户与 RLS 切回** | 沿用 `auth.repository.ts` 的受控窄事务范式：在 `order.repository.ts` 内部封装**不导出**的 `withPaymentLookupTransaction`，提供仅返回 `{ tenantId, orderId, txId }` 或 `{ tenantId, orderId, refundId }` 最小列集的 `lookupTransactionRouteByOutTradeNo` / `lookupRefundRouteByOutRefundNo`；反查后立即加 `orderId` 锁并切回 `withTenantTransaction(db, tenantId, ...)`。 | 备选：在 Redis 维护 `outTradeNo -> tenantId` 映射。缺点是 Redis 驱逐/重启后回调失效，PG 唯一索引反查才是唯一真源。 | 推荐实施 | [§2.1.2](#212-数据流设计) / [CODE_DESIGN §1](./CODE_DESIGN.md#1-数据库-schema-与受控反查仓储骨架) |
| **D5：无登录态系统审计操作人标识** | 异步支付/退款回调与 `OrderTimeoutSweepJob` 写 `audit_logs` 时，因 `actor_user_id` 为 `NOT NULL`（逻辑外键），统一使用共享常量 `SYSTEM_PAYMENT_ACTOR_ID = 'usr_system_payment' as UserId`。 | 备选：改表允许 `actor_user_id NULL`。会破坏已有 `audit_logs` 契约与管理端展示假设。 | 推荐实施 | [§2.3.2](#232-订单编排与双状态机-orderservice) |
| **D6：鉴权守卫增量扩展（多选权限 + 欠费续费放行）** | ① `AdminAuthGuardOptions` 新增可选 `anyPermissions?: readonly PermissionCode[]`（复用 `hasAnyPermission`），支撑 FR-10 管理端多选权限；② `MerchantAuthGuardOptions` 新增可选 `allowFrozenReadonly?: boolean`（仍拦截 `isFrozen === true` 的平台风控冻结，仅放行欠费导致的 `FROZEN_READONLY`），保障下游 `995` 欠费租户可正常支付续费解冻。 | 备选：在每个路由 handler 内手写权限与冻结分支。易遗漏且违背接入层统一守卫规范。 | 推荐实施 | [§2.1.3](#213-接口设计) / [§2.3.5](#235-三域路由接入与安全隔离) |
| **D7：主动查单节流存储机制** | 利用已有 `RedisHandle`（无 Redis 单测降级内存 Map），按 `RedisKeys.tenant(tenantId, 'order_sync_cd', orderId)` 执行 `SET key 1 PX 5000 NX`，命中节流时返回 `throttled: true` 及当前库内最新订单快照（不报错打断用户，且不打外部渠道）。 | 备选：返回 `429`。刷新状态属于温和轮询场景，返回当前状态 + `throttled: true` 体验更平滑，且满足 NFR-04 不重复打渠道配额。 | 推荐实施 | [§2.3.2](#232-订单编排与双状态机-orderservice) |
| **D8：超时关单任务触发方式** | 实现无状态 `OrderTimeoutSweepJob`（导出 `sweepExpiredOrders()` 供调度器/测试显式调用），并按 `ORDER_TIMEOUT_SWEEP_INTERVAL_MS`（默认 `0` 不自动启动，生产配置如 `60000`）在 `server.ts` 挂载定时触发，内层通过系统级锁 `ls:sys:lock:order:timeout_sweep` 防多实例并发重扫。 | 备选：引入 BullMQ Worker 应用。当前全仓尚无独立 worker 进程，MVP 阶段以无状态 Job 类 + 可选定时器满足验收，待 `job-worker` 建项后零改造迁入。 | 推荐实施 | [§2.3.4](#234-超时自动关单任务与跨模块查询-port) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增迁移脚本 `packages/db/migrations/0006_payment_order_center.sql` 与 Drizzle Schema `packages/db/src/schema/order.ts`。三张表均**无物理外键**、全表全字段带中文 `COMMENT`、开启 `ENABLE + FORCE ROW LEVEL SECURITY` 并授权 `lingshu_app` 角色。

##### 1. `orders`（业务订单主表）

| 列名 | 类型 | 约束 / 默认值 | 说明 |
| ---- | ---- | ------------- | ---- |
| `id` | `TEXT` | `PRIMARY KEY` | 订单主键 Branded ID（`ord_` 前缀，28 字符） |
| `tenant_id` | `TEXT` | `NOT NULL` | 所属租户 ID（逻辑外键，RLS 隔离键） |
| `idempotency_key` | `TEXT` | `NOT NULL` | 建单全局幂等键（同租户唯一） |
| `biz_domain` | `TEXT` | `NOT NULL` | 所属业务域标识（如 `subscription`/`credit`/`telecom`，订单中心不硬编码枚举） |
| `biz_type` | `TEXT` | `NOT NULL` | 业务子类型标识（与 `biz_domain` 共同作为 `OrderFulfillmentRegistry` 注册键） |
| `biz_ref_id` | `TEXT` | 可空 | 上层业务关联单号/实体 ID（供 `OrderQueryPort.listOrdersByBizRef` 检索） |
| `exclusive_group` | `TEXT` | 可空 | 互斥分组键（同租户同分组至多 1 笔 `UNPAID` 订单） |
| `subject` | `TEXT` | `NOT NULL` | 订单标题/商品摘要（用于收银台展示与渠道下单 `description`） |
| `currency` | `TEXT` | `NOT NULL DEFAULT 'CNY'` | 币种代码（ISO 4217，默认 `CNY`） |
| `original_amount_micros` | `BIGINT` | `NOT NULL` | 订单原价（微元，≥ 0） |
| `discount_amount_micros` | `BIGINT` | `NOT NULL DEFAULT 0` | 优惠抵扣金额（微元，≥ 0） |
| `payable_amount_micros` | `BIGINT` | `NOT NULL` | 应付实付金额（微元，强制 `= original - discount >= 0`） |
| `refunded_amount_micros` | `BIGINT` | `NOT NULL DEFAULT 0` | 常规已成功退款累计金额（微元，不含 `DUPLICATE_PAID` 独立交易退款） |
| `payment_status` | `TEXT` | `NOT NULL DEFAULT 'UNPAID'` | 支付状态：`UNPAID`/`PAID`/`CLOSED`/`PARTIAL_REFUNDED`/`REFUNDED` |
| `fulfillment_status` | `TEXT` | `NOT NULL DEFAULT 'PENDING'` | 履约状态：`PENDING`/`SUCCEEDED`/`FAILED`/`CONFLICT`/`MANUAL_RESOLVED` |
| `paid_tx_id` | `TEXT` | 可空 | 确认主收款的 `payment_transactions.id`（逻辑外键） |
| `items_snapshot` | `JSONB` | `NOT NULL DEFAULT '[]'` | 订单明细行快照数组（`OrderItemSnapshot[]`，含名称/数量/单价微元/小计微元） |
| `biz_payload` | `JSONB` | `NOT NULL DEFAULT '{}'` | 上层业务透传履约载荷 |
| `biz_snapshot` | `JSONB` | 可空 | 下单时业务版本/防篡改快照（供履约处理器核验冲突） |
| `fulfillment_error` | `TEXT` | 可空 | 最近一次履约失败或冲突原因摘要 |
| `resolution_note` | `TEXT` | 可空 | 管理端人工处置冲突或退款收敛说明 |
| `resolved_by` | `TEXT` | 可空 | 人工处置操作人 `userId` |
| `resolved_at` | `TIMESTAMPTZ` | 可空 | 人工处置/收敛时间（UTC） |
| `expires_at` | `TIMESTAMPTZ` | `NOT NULL` | 支付超时截止时间（UTC，默认建单 + 30 分钟） |
| `paid_at` | `TIMESTAMPTZ` | 可空 | 支付成功时间（UTC） |
| `closed_at` | `TIMESTAMPTZ` | 可空 | 订单关闭时间（UTC） |
| `close_reason` | `TEXT` | 可空 | 关单原因（`MERCHANT_CANCEL` / `TIMEOUT_SWEEP` / `EXCLUSIVE_SUPERSEDED`） |
| `created_by` | `TEXT` | `NOT NULL` | 建单发起人 `userId` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 创建时间（UTC） |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 更新时间（UTC） |

**`orders` 索引设计**：
- `uq_orders_tenant_idem`: `UNIQUE (tenant_id, idempotency_key)` — 建单幂等唯一约束；
- `uq_orders_tenant_exclusive_unpaid`: `UNIQUE (tenant_id, exclusive_group) WHERE payment_status = 'UNPAID' AND exclusive_group IS NOT NULL` — 同租户同分组单 `UNPAID` 数据库级硬兜底；
- `idx_orders_tenant_created`: `(tenant_id, created_at DESC)` — 商家端订单分页；
- `idx_orders_tenant_biz`: `(tenant_id, biz_domain, biz_type, biz_ref_id)` — `OrderQueryPort` 精准检索；
- `idx_orders_unpaid_expires`: `(expires_at) WHERE payment_status = 'UNPAID'` — `OrderTimeoutSweepJob` 高效部分索引扫描；
- `idx_orders_admin_status`: `(payment_status, fulfillment_status, created_at DESC)` — 管理端异常单筛选。

##### 2. `payment_transactions`（1:N 支付尝试与交易流水表）

| 列名 | 类型 | 约束 / 默认值 | 说明 |
| ---- | ---- | ------------- | ---- |
| `id` | `TEXT` | `PRIMARY KEY` | 交易主键 Branded ID（`pay_` 前缀，28 字符） |
| `tenant_id` | `TEXT` | `NOT NULL` | 所属租户 ID（逻辑外键，RLS 隔离键） |
| `order_id` | `TEXT` | `NOT NULL` | 所属订单 ID（逻辑外键） |
| `idempotency_key` | `TEXT` | `NOT NULL` | 发起支付尝试幂等键（同租户唯一） |
| `channel_code` | `TEXT` | `NOT NULL` | 支付渠道码：`WECHAT_NATIVE`/`WECHAT_JSAPI`/`ZERO_AMOUNT` |
| `out_trade_no` | `TEXT` | `NOT NULL` | 发往外部网关的商户交易单号（与 `id` 同值或 `pay_` 28 字符，严格 ≤ 32 字符，全局唯一） |
| `provider_transaction_id` | `TEXT` | 可空 | 外部渠道返回的交易流水号（全局唯一，部分非空索引） |
| `amount_micros` | `BIGINT` | `NOT NULL` | 本次支付尝试金额（微元，等于建单实付额） |
| `status` | `TEXT` | `NOT NULL DEFAULT 'PENDING'` | 交易状态：`PENDING`/`SUCCEEDED`/`CLOSED`/`FAILED`/`DUPLICATE_PAID` |
| `pay_params_snapshot` | `JSONB` | 可空 | 渠道预下单返回的持久化支付凭证快照（如 `{ codeUrl }` / `{ prepayId, timeStamp, nonceStr, package, signType, paySign }`），支撑幂等重放 |
| `channel_meta` | `JSONB` | `NOT NULL DEFAULT '{}'` | 渠道附加元数据（如 `openid`、脱敏后的回调关键摘要） |
| `fail_reason` | `TEXT` | 可空 | 预下单失败或关闭原因 |
| `paid_at` | `TIMESTAMPTZ` | 可空 | 渠道确认支付成功时间（UTC） |
| `closed_at` | `TIMESTAMPTZ` | 可空 | 交易关闭时间（UTC） |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 创建时间（UTC） |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 更新时间（UTC） |

**`payment_transactions` 索引设计**：
- `uq_pay_tx_tenant_idem`: `UNIQUE (tenant_id, idempotency_key)` — 支付尝试幂等；
- `uq_pay_tx_order_pending`: `UNIQUE (order_id) WHERE status = 'PENDING'` — 同订单至多 1 笔活跃支付尝试数据库级硬兜底；
- `uq_pay_tx_out_trade_no`: `UNIQUE (out_trade_no)` — 外部商户单号全局唯一（支撑公开回调反查）；
- `uq_pay_tx_provider_tx_id`: `UNIQUE (provider_transaction_id) WHERE provider_transaction_id IS NOT NULL` — 防止外部流水号重复入账；
- `idx_pay_tx_tenant_order`: `(tenant_id, order_id, created_at DESC)` — 按订单查全部尝试；
- `idx_pay_tx_status_duplicate`: `(status, created_at DESC) WHERE status = 'DUPLICATE_PAID'` — 管理端快速定位双付异常。

##### 3. `refund_orders`（1:N 逆向退款单表）

| 列名 | 类型 | 约束 / 默认值 | 说明 |
| ---- | ---- | ------------- | ---- |
| `id` | `TEXT` | `PRIMARY KEY` | 退款单主键 Branded ID（`rfd_` 前缀，28 字符） |
| `tenant_id` | `TEXT` | `NOT NULL` | 所属租户 ID（逻辑外键，RLS 隔离键） |
| `order_id` | `TEXT` | `NOT NULL` | 所属订单 ID（逻辑外键） |
| `payment_transaction_id` | `TEXT` | `NOT NULL` | 目标原路退回的 `payment_transactions.id`（常规主支付交易或 `DUPLICATE_PAID` 交易） |
| `is_duplicate_payment_refund` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` | 是否为针对 `DUPLICATE_PAID` 重复支付交易的独立退款（`true` 时不扣减/不改变原订单正常 `PAID` 状态） |
| `idempotency_key` | `TEXT` | `NOT NULL` | 发起退款幂等键（同租户唯一） |
| `channel_code` | `TEXT` | `NOT NULL` | 原支付渠道码（用于路由退款网关） |
| `out_refund_no` | `TEXT` | `NOT NULL` | 发往外部网关的商户退款单号（`rfd_` 28 字符，严格 ≤ 32 字符，全局唯一） |
| `provider_refund_id` | `TEXT` | 可空 | 外部渠道返回的退款流水号（全局唯一，部分非空索引） |
| `amount_micros` | `BIGINT` | `NOT NULL` | 本次退款金额（微元，> 0） |
| `status` | `TEXT` | `NOT NULL DEFAULT 'PENDING'` | 退款状态：`PENDING`/`SUCCEEDED`/`FAILED`/`CLOSED` |
| `reason` | `TEXT` | `NOT NULL` | 退款原因说明 |
| `fail_reason` | `TEXT` | 可空 | 渠道拒绝或退款失败原因 |
| `operator_user_id` | `TEXT` | `NOT NULL` | 发起退款的管理员 `userId` |
| `refunded_at` | `TIMESTAMPTZ` | 可空 | 渠道确认退款成功时间（UTC） |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 创建时间（UTC） |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 更新时间（UTC） |

**`refund_orders` 索引设计**：
- `uq_refund_orders_tenant_idem`: `UNIQUE (tenant_id, idempotency_key)` — 发起退款幂等；
- `uq_refund_orders_out_refund_no`: `UNIQUE (out_refund_no)` — 外部退款单号全局唯一（支撑退款回调反查）；
- `uq_refund_orders_provider_refund_id`: `UNIQUE (provider_refund_id) WHERE provider_refund_id IS NOT NULL` — 外部退款流水号唯一；
- `idx_refund_orders_tenant_order`: `(tenant_id, order_id, created_at DESC)` — 按订单查退款单；
- `idx_refund_orders_tx_id`: `(payment_transaction_id, status)` — 按交易单汇总已退/处理中金额。

> **为什么需要 `is_duplicate_payment_refund` 布尔列？**
> PRD BR-07 要求针对 `DUPLICATE_PAID` 交易单的退款**不得影响原正常订单的有效 `PAID` 状态与 `refundedAmountMicros`**。显式落库该标记后，退款回调与主动查单无需猜测即可 O(1) 判定是否重算 `orders.refundedAmountMicros` 与 `orders.paymentStatus`。

#### 2.1.2 数据流设计

##### 核心时序一：公开回调 / 主动查单统一补单履约流水线（含并发双付与 `SAVEPOINT` 异常隔离）

```mermaid
sequenceDiagram
    participant GW as 支付网关 / 商家刷新
    participant Route as Public / Merchant Route
    participant Adp as PaymentChannelPort
    participant Repo as OrderRepository
    participant Lock as DistributedLockPort
    participant Svc as OrderService
    participant Handler as OrderFulfillmentHandler

    GW->>Route: POST /public/payments/:channel/notify (Raw Body + Headers)
    Route->>Adp: verifyAndParsePayCallback(rawBody, headers)
    Adp-->>Route: ChannelPaymentResult(outTradeNo, providerTxId, paidAmountMicros, paidAt)
    Route->>Repo: lookupTransactionRouteByOutTradeNo(outTradeNo) [受控系统只读窄查询]
    Repo-->>Route: { tenantId, orderId, txId }
    Route->>Lock: withLock(tenant, "order:" + orderId)
    Lock->>Svc: settlePaidTransaction(tenantId, orderId, txId, result)
    Svc->>Repo: withTenantTransaction(tenantId) + SELECT orders FOR UPDATE
    alt 本交易已 SUCCEEDED 或 DUPLICATE_PAID
        Svc-->>GW: 幂等返回 200 OK
    else paidAmountMicros !== tx.amountMicros
        Svc-->>GW: 打 error 告警，返回 400 拒绝履约
    else order.paymentStatus 已非 UNPAID 且非 CLOSED (订单已由另一笔交易 PAID)
        Svc->>Repo: 更新本交易 status=DUPLICATE_PAID + 写 HIGH 审计告警
        Svc-->>GW: 返回 200 OK (绝不重复履约)
    else order.paymentStatus === CLOSED 或 paidAt > order.expiresAt
        Svc->>Repo: 更新交易 SUCCEEDED + 订单 paymentStatus=PAID, fulfillmentStatus=CONFLICT + 写审计告警
        Svc-->>GW: 返回 200 OK
    else 正常 UNPAID
        Svc->>Repo: 更新交易 SUCCEEDED + 订单 paymentStatus=PAID, paidTxId=txId
        rect rgb(245, 248, 255)
            Note over Svc,Handler: Drizzle 嵌套事务 (SAVEPOINT)
            Svc->>Handler: onOrderPaid(savepointTx, order)
            alt 履约成功
                Handler-->>Svc: { afterCommit? }
                Svc->>Repo: 更新订单 fulfillmentStatus=SUCCEEDED + 写审计日志
            else 抛 OrderSnapshotConflictError
                Note over Svc: 仅回滚 SAVEPOINT，保全外层 PAID 事实
                Svc->>Repo: 更新订单 fulfillmentStatus=CONFLICT + 写审计告警
            else 抛其他瞬时异常
                Note over Svc: 仅回滚 SAVEPOINT，保全外层 PAID 事实
                Svc->>Repo: 更新订单 fulfillmentStatus=FAILED + 写审计告警
            end
        end
        Note over Svc: 外层 PG 事务提交
        opt 存在 afterCommit
            Svc->>Handler: await afterCommit() [失败仅 warn 日志，不回滚]
        end
        Svc-->>GW: 返回 200 OK
    end
```

##### 核心时序二：发起/切换支付尝试（事务外 I/O + 关旧单遇已支付转补单）

> **锁重入边界（重要）**：`DistributedLockPort`（`@lingshu/redis`）为**非可重入锁**。支付结算核心拆分为外层加锁入口 `settlePaidTransaction(...)`（供回调、主动查单使用）与内层无锁方法 `settlePaidTransactionLocked(...)`（约定调用方已持 `order:${orderId}` 锁）。下方步骤 4、关单及零元单结算均在已持 `orderId` 锁内直接调用 `settlePaidTransactionLocked(...)`，杜绝自死锁。

1. 加 `orderId` 分布式锁；
2. 短事务内检查 `payment_transactions` 同租户 `idempotencyKey` 幂等：命中则直接返回原交易及 `payParamsSnapshot`；
3. 短事务内校验订单属于本租户、`paymentStatus === 'UNPAID'`、`now <= expiresAt`、渠道已注册且金额满足渠道最小单位约束，并读取当前是否存在活跃 `PENDING` 旧交易 `oldTx`；
4. 若存在 `oldTx`：**在 PG 事务外**调用 `oldChannel.closeTransaction({ outTradeNo: oldTx.outTradeNo })`：
   - 若返回 `{ status: 'ALREADY_PAID', paymentResult }` → 立即调用无锁内层方法 `settlePaidTransactionLocked(...)` 完成补单履约，随后抛出 `AppError`（错误码 `ORDER_ALREADY_PAID`，HTTP `409`）；
   - 若返回 `{ status: 'CLOSED' }` 或渠道报单号不存在/已关闭 → 继续下一步；
   - 若网络超时等瞬时失败 → 抛出可重试 `503` 错误（避免在未确认旧单关闭前贸然新建尝试）。
5. 短事务内将 `oldTx`（若有）置为 `CLOSED`，生成 `pay_` 28 字符 `outTradeNo` 并写入新 `payment_transactions(status = 'PENDING')`（受 `uq_pay_tx_order_pending` 部分唯一索引兜底）；
6. **在 PG 事务外**调用 `channel.createPrepay(...)` 获取支付凭证：
   - 成功 → 短事务回填 `payParamsSnapshot` 与 `channelMeta` 并返回；
   - 失败 → 仅在 `payParamsSnapshot === null`（尚未向前端下发凭证）时短事务将新交易标记为 `FAILED`（释放 `PENDING` 槽位，使客户端可安全重试）并抛出支付网关异常；且 `settlePaidTransactionLocked` 仅对 `SUCCEEDED | DUPLICATE_PAID` 短路，极端情况下若滞后回调落到该 `FAILED` 交易仍会走金额校验与正常入账/双付隔离，保证零资损。

##### 核心时序三：管理端退款发起与回调/主动同步

1. **发起退款**（`RefundService.createRefund`）：
   - 校验目标订单非 `ZERO_AMOUNT` 渠道；校验 `amountMicros > 0` 且满足原渠道最小金额单位（微信为 `10,000` 整倍）；
   - 加 `orderId` 分布式锁，短事务 `SELECT orders FOR UPDATE`：
     - 校验 `refund_orders` 同租户 `idempotencyKey` 幂等（命中直接返回原退款单）；
     - 若指定 `paymentTransactionId` 且该交易为 `DUPLICATE_PAID`：校验可退余额 `amountMicros <= tx.amountMicros - sum(PENDING|SUCCEEDED refunds of tx)`，设 `isDuplicatePaymentRefund = true`；
     - 否则（常规退款）：校验 `order.paymentStatus` 为 `PAID` 或 `PARTIAL_REFUNDED`，锁定 `paidTxId` 对应交易，校验 `amountMicros <= order.payableAmountMicros - sum(PENDING|SUCCEEDED non-duplicate refunds)`，设 `isDuplicatePaymentRefund = false`；
     - 生成 `rfd_` 28 字符 `outRefundNo`，写入 `refund_orders(status = 'PENDING')` 与 `audit_logs`；
   - **在 PG 事务外**调用 `channel.createRefund(...)`：
     - 若渠道明确 4xx 业务拒绝 → 短事务置 `refund_orders.status = 'FAILED'`（释放可退额度）并抛出错误；
     - 若渠道返回已受理或网络超时不确定 → 保持 `PENDING` 等待异步回调或管理端 `sync-status` 查单；
     - 若渠道同步返回终态（如 `mock` 立即成功或同步退款渠道）→ 直接复用无锁内部方法 `settleRefundResultLocked(...)`（与 P0-1 相同，避免在 `createRefund` 已持 `orderId` 锁内重入非可重入锁导致自死锁）。
2. **退款回调 / 管理端 `sync-status`**（`RefundService.settleRefundResult` / `settleRefundResultLocked`）：
   - 验签或事务外调用 `channel.queryRefund({ outRefundNo })`；
   - 通过受控窄查询按 `outRefundNo` 反查 `(tenantId, orderId, refundId)`；
   - 外层 `settleRefundResult` 加 `orderId` 分布式锁后调用内层无锁核心 `settleRefundResultLocked`（`withTenantTransaction` + `SELECT orders FOR UPDATE`）：
     - 本退款单已终态（`SUCCEEDED`/`FAILED`/`CLOSED`）→ 幂等返回；
     - 更新 `refund_orders` 为 `SUCCEEDED`/`FAILED`；
     - 若 `SUCCEEDED` 且 `!refund.isDuplicatePaymentRefund`：重新汇总本订单全部非双付 `SUCCEEDED` 退款单更新 `orders.refundedAmountMicros`，流转 `paymentStatus` 为 `PARTIAL_REFUNDED` 或 `REFUNDED`；若原 `fulfillmentStatus` 为 `CONFLICT`/`FAILED` 且本次变为 `REFUNDED`，自动将 `fulfillmentStatus` 收敛为 `MANUAL_RESOLVED`；
     - 若已注册 `handler.onOrderRefunded`：在 Drizzle 嵌套事务（`SAVEPOINT`）中调用 `handler.onOrderRefunded(spTx, order, refund)`；若抛异常仅回滚 `SAVEPOINT` 并写入 `HIGH` 级审计告警，**绝不回滚外层退款终态**，向渠道返回成功。

#### 2.1.3 接口设计

##### 1. 商家端 API（挂入 `/api/v1/merchant`，`MerchantAuthGuard`）

| 方法与路径 | 权限要求 | 请求参数 | 响应数据（`ApiResult.ok`） | 错误与幂等约束 |
| ---------- | -------- | -------- | -------------------------- | -------------- |
| `GET /orders` | `billing.view`（主理人/店长） | `PageQuerySchema` + `bizDomain?`, `bizType?`, `paymentStatus?`, `fulfillmentStatus?` | `PagedResult<OrderSummaryDto>` | 严格租户 RLS 隔离 |
| `GET /orders/:orderId` | `billing.view` | 路径 `OrderIdSchema` | `OrderDetailDto`（含 `transactions[]`、`refunds[]`） | 非本租户/不存在返回 `404` |
| `POST /orders/:orderId/pay` | `billing.manage`（仅主理人）+ `isWriteAction: true, allowFrozenReadonly: true` | `{ channelCode, idempotencyKey, channelParams? }` | `{ order, transaction, payParams }` | 仅拦平台风控冻结 `isFrozen`，放行欠费 `FROZEN_READONLY` 续费；同 `idempotencyKey` 幂等重放凭证；已付返 `409 ORDER_ALREADY_PAID` |
| `POST /orders/:orderId/sync-status` | `billing.view` | 路径 `OrderIdSchema` | `{ order, synced: boolean, throttled: boolean }` | 按 `orderId` 5 秒节流；渠道已付触发补单履约 |
| `POST /orders/:orderId/close` | `billing.manage`（仅主理人）+ `isWriteAction: true, allowFrozenReadonly: true` | `{ reason? }` | `{ order }` | 仅 `UNPAID` 允许（放行欠费 `FROZEN_READONLY`）；关渠道单遇已付自动补单返 `409 ORDER_ALREADY_PAID` |

##### 2. 平台管理端 API（挂入 `/api/v1/admin`，`AdminAuthGuard`）

| 方法与路径 | 权限要求 | 请求参数 | 响应数据（`ApiResult.ok`） | 错误与审计约束 |
| ---------- | -------- | -------- | -------------------------- | -------------- |
| `GET /orders` | `admin.overview.read` 或 `admin.tenants.manage` | `PageQuerySchema` + `tenantId?`, `orderId?`, `outTradeNo?`, `bizDomain?`, `bizType?`, `paymentStatus?`, `fulfillmentStatus?`, `hasDuplicatePaid?` | `PagedResult<AdminOrderSummaryDto>` | `withPlatformAdminTransaction` 跨租户只读 |
| `GET /orders/:orderId` | `admin.overview.read` 或 `admin.tenants.manage` | 路径 `OrderIdSchema` | `AdminOrderDetailDto` | 含全部交易（含 `DUPLICATE_PAID`）与退款单 |
| `POST /orders/:orderId/retry-fulfillment` | `admin.orders.manage` 或 `admin.tenants.manage` | `{ reason? }` | `{ order }` | 严禁非 `PAID + FAILED`（含已退款单）执行，返 `409`；必写 `audit_logs` |
| `POST /orders/:orderId/resolve-conflict` | `admin.orders.manage` 或 `admin.tenants.manage` | `{ resolutionNote: string(2..500) }` | `{ order }` | 仅 `CONFLICT` 允许，置 `MANUAL_RESOLVED`；必写 `audit_logs` |
| `POST /orders/:orderId/refunds` | `admin.orders.manage` 或 `admin.tenants.manage` | `{ paymentTransactionId?, amountMicros, reason, idempotencyKey }` | `{ refund, order }` | 禁 `ZERO_AMOUNT`、校验最小单位与可退余额；必写 `audit_logs` |
| `POST /orders/:orderId/refunds/:refundId/sync-status` | `admin.orders.manage` 或 `admin.tenants.manage` | 路径 `OrderIdSchema`、`RefundOrderIdSchema` | `{ refund, order, synced: boolean }` | 事务外调 `queryRefund` 并幂等收敛；必写 `audit_logs` |

##### 3. 公开支付回调 API（挂入 `/api/v1/public`，免登录、签名鉴权）

| 方法与路径 | 挂载条件 | 路径归一化规则 | 响应约定 |
| ---------- | -------- | -------------- | -------- |
| `POST /payments/:channel/notify` | 始终挂载 | `:channel` 转小写归一化，支持具体码（`wechat_native`/`wechat_jsapi`）及渠道大类（`wechat`） | 微信 v3 规范：成功返回 HTTP `200` `{ code: 'SUCCESS', message: '成功' }`；验签/金额失败返回 `401`/`400` `{ code: 'FAIL', message }` |
| `POST /payments/:channel/refund-notify` | 始终挂载 | 同上 | 同上 |
| `POST /payments/:channel/mock-notify` | 仅当渠道 `mode === 'mock'` **且** `NODE_ENV !== 'production'` | 同上 | 模拟推送支付结果（支持测试触发正常成功/金额篡改/双付/并发重放）；生产物理 404 |
| `POST /payments/:channel/mock-refund-notify` | 仅当渠道 `mode === 'mock'` **且** `NODE_ENV !== 'production'` | 同上 | 模拟推送退款成功/失败回调；生产物理 404 |

##### 4. 内部进程级领域 Port（供 `995` / `993` 及未来业务域直接调用）

- `OrderService.createOrder(ctx, input)`：创建业务订单（可选 `initialChannelCode` 一步拉起首笔支付）。
- `OrderFulfillmentRegistry.register(bizDomain, bizType, handler)`：启动期注册履约处理器（`onOrderPaid` + 可选 `onOrderRefunded`）。
- `OrderQueryPort`：`hasPaidOrder(tenantId, filter)`（默认仅认 `paymentStatus = 'PAID' AND fulfillmentStatus = 'SUCCEEDED'`）、`getOrderById(tenantId, orderId)`、`listOrdersByBizRef(tenantId, bizDomain, bizRefId)`。

---

### 2.2 配置变更

在 `apps/api/src/config/env.ts` 的 `EnvSchema` 中新增以下环境变量（并在 `superRefine` 中执行 `prod` fail-fast 校验）：

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
| ------ | -------------- | --------------- | -------- |
| `WECHAT_PAY_MODE` | 微信支付运行模式：`mock` \| `prod` | 默认 `mock`；只要 `WECHAT_PAY_MODE=prod`（不限 `NODE_ENV`，确保 test/dev/prod 一致）即强校验下列 **8 项**必填，缺任一项启动期直接抛错中止，严禁回退 `mock` | 服务启动期 `loadEnv()` |
| `WECHAT_PAY_MCH_ID` | 微信支付商户号 | `WECHAT_PAY_MODE=prod` 时必填，否则启动失败 | 服务启动期 |
| `WECHAT_PAY_APP_ID` | 微信支付关联 AppID | `WECHAT_PAY_MODE=prod` 时必填，否则启动失败 | 服务启动期 |
| `WECHAT_PAY_SERIAL_NO` | 商户 API 证书序列号 | `WECHAT_PAY_MODE=prod` 时必填，否则启动失败 | 服务启动期 |
| `WECHAT_PAY_PRIVATE_KEY` | 商户 API 私钥 PEM（支持 `\n` 转义） | `WECHAT_PAY_MODE=prod` 时必填，否则启动失败；已加入 Logger `REDACT_PATHS` | 服务启动期 |
| `WECHAT_PAY_API_V3_KEY` | APIv3 密钥（32 字节，用于 AEAD_AES_256_GCM 回调解密） | `WECHAT_PAY_MODE=prod` 时必填且长度必须为 32，否则启动失败；已加入 Logger `REDACT_PATHS` | 服务启动期 |
| `WECHAT_PAY_PLATFORM_PUBLIC_KEY` | 微信支付平台公钥/证书 PEM（用于回调 RSA-SHA256 验签） | `WECHAT_PAY_MODE=prod` 时必填，否则启动失败 | 服务启动期 |
| `WECHAT_PAY_NOTIFY_URL` | 支付结果异步回调公网 URL | `WECHAT_PAY_MODE=prod` 时必填（合法 HTTPS URL），否则启动失败 | 服务启动期 |
| `WECHAT_PAY_REFUND_NOTIFY_URL` | 退款结果异步回调公网 URL | `WECHAT_PAY_MODE=prod` 时必填（合法 HTTPS URL），否则启动失败 | 服务启动期 |
| `ORDER_SYNC_THROTTLE_MS` | 商家端 `/sync-status` 按 `orderId` 节流窗口（毫秒） | 默认 `5000` | 运行时 |
| `ORDER_TIMEOUT_SWEEP_INTERVAL_MS` | 进程内超时自动关单扫描间隔（毫秒，`0` 表示仅手动/外部触发） | 默认 `0`（生产建议 `60000`） | `server.ts` 启动期 |

> **安全脱敏同步**：在 `packages/shared/src/logger.ts` 的 `REDACT_PATHS` 中追加 `*.privateKey`、`*.apiV3Key`、`*.ciphertext`、`*.wechatPrivateKey`、`*.wechatPayApiV3Key`（含双层嵌套 `*.*.*`），确保 NFR-03 绝对零泄露。

---

### 2.3 分模块详细设计

#### 2.3.1 多渠道支付网关基础设施（`apps/api/src/infra/payment/`）

- `payment-channel.port.ts`：定义 7 个标准方法（`createPrepay`、`queryTransaction`、`closeTransaction`、`verifyAndParsePayCallback`、`createRefund`、`queryRefund`、`verifyAndParseRefundCallback`）以及渠道元数据（`channelCode`、`channelFamily`、`minUnitMicros`、`supportsRefund`、`mode`）。
- `payment-channel.registry.ts`：显式工厂 `createPaymentChannelRegistry()`，维护按 `channelCode`（如 `WECHAT_NATIVE`）与按小写 `channelFamily`（如 `wechat`）的双索引解析。公开回调路径 `:channel` 统一 `.trim().toLowerCase()` 后查表，支持具体码与大类路由无缝承接。
- `wechat-pay.adapter.ts`：
  - 注册为 `WECHAT_NATIVE` 与 `WECHAT_JSAPI` 两个适配器实例，共享 `channelFamily: 'wechat'` 与 `minUnitMicros: 10_000`（1 分）。
  - `prod` 模式：
    - 请求签名：`SHA256withRSA` 构造 `WECHATPAY2-SHA256-RSA2048` Authorization 头，超时 10s（`AbortSignal.timeout(10_000)`）；
    - 回调验签与解密：校验 `Wechatpay-Timestamp`（防重放 5 分钟窗）、`Wechatpay-Nonce`、`Wechatpay-Signature` RSA-SHA256 签名，再用 `apiV3Key` 执行 `aes-256-gcm` 解密 `resource.ciphertext` 提取 `out_trade_no` / `transaction_id` / `amount.total`（分 × 10,000 转微元）；
    - 关单探测：`POST /v3/pay/transactions/out-trade-no/{out_trade_no}/close` 若返回 `ORDERPAID`，自动查单一次并返回 `{ status: 'ALREADY_PAID', paymentResult }` 触发补单。
  - `mock` 模式：内置可观测的内存状态机（记录每笔 `outTradeNo` / `outRefundNo` 的模拟状态，提供 `markMockPaid()` / `markMockRefunded()` 测试辅助方法与签名密钥校验，方便 AC-02 ~ AC-06 全覆盖验证）。
- `zero-amount.adapter.ts`：内置 `ZERO_AMOUNT` 渠道（`minUnitMicros: 0`、`supportsRefund: false`），专用于 `payableAmountMicros === 0` 的零元抵扣单，立即返回 `SUCCEEDED` 凭证且明确拒绝任何退款调用。

#### 2.3.2 订单编排与双状态机（`apps/api/src/modules/order/`）

- **`domain/order.rules.ts`**（纯函数，零 I/O）：
  - `validatePriceTriple(original, discount, payable)`：校验非负整数与 `payable === original - discount`；
  - `validateChannelAmount(amountMicros, minUnitMicros)`：校验渠道最小金额单位（如微信 `amountMicros > 0 && amountMicros % 10_000 === 0`）；
  - `canRetryFulfillment(order)`：严格判定 `order.paymentStatus === 'PAID' && order.fulfillmentStatus === 'FAILED'`；
  - `resolveOrderPaymentStatusAfterRefund(payableAmountMicros, totalRefundedMicros)`：返回 `PAID` / `PARTIAL_REFUNDED` / `REFUNDED`；
  - `shouldAutoResolveFulfillmentOnFullRefund(fulfillmentStatus, nextPaymentStatus)`：`nextPaymentStatus === 'REFUNDED' && (fulfillmentStatus === 'CONFLICT' || fulfillmentStatus === 'FAILED')`；
  - `assertOrderCreateIdempotencyMatch(existing, input)`：比对 `bizDomain`、`bizType`、`bizRefId`、`payableAmountMicros`、`exclusiveGroup`，不一致抛 `409 BILLING_IDEMPOTENCY_CONFLICT`。
- **`domain/order.errors.ts`**：
  - `OrderSnapshotConflictError extends AppError`（HTTP `409`，错误码 `ORDER_SNAPSHOT_CONFLICT`），供上层业务履约处理器在检测到版本/快照漂移时抛出，由订单中心识别并流转为 `CONFLICT`（符合 `check-constraints.mjs` 严禁裸 `throw new Error()` 规则）。
- **`order-fulfillment.registry.ts`**：
  - 显式工厂 `createOrderFulfillmentRegistry()`，按 `${bizDomain}:${bizType}` 存储 `OrderFulfillmentHandler`。禁止重复注册同一键（启动期快速暴露配置冲突）。
- **`order.service.ts`**：
  - `createOrder(ctx, input)`：
    1. 校验注册表与价格三元组；
    2. 幂等检查：若命中同租户 `idempotencyKey` 原单且关键参数一致直接返回；若原单仍 `UNPAID` 且本次携带 `initialChannelCode`：先查是否存在 `status = 'PENDING'` 的交易（有则直接返回其 `payParamsSnapshot`），若无 `PENDING` 交易（上次预下单失败），则统计该订单已有交易数 `attemptSeq`，以 `init:${order.id}:${attemptSeq + 1}` 作为新幂等键自动补拉 `initiatePayment`；
    3. 若有 `exclusiveGroup`，加租户级分组锁 `order:exclusive:${exclusiveGroup}` 并逐笔对旧 `UNPAID` 单加 `order:${oldOrderId}` 锁在事务外关旧渠道单（遇已付则直接调用 `settlePaidTransactionLocked` 补单），再关闭旧单并落库新 `orders`；
    4. **零元单直通路径**：若 `payableAmountMicros === 0`，立即在 `orderId` 锁内写入 `payment_transactions(channelCode='ZERO_AMOUNT', outTradeNo=txId, idempotencyKey='zero:' + order.id, amountMicros=0)`，并以 `providerTransactionId = 'zero_' + txId` 直接调用无锁核心方法 `settlePaidTransactionLocked(...)` 完成支付与履约（含 `SAVEPOINT` 异常隔离与 `afterCommit` 钩子）；否则若传 `initialChannelCode` 则委托 `initiatePayment`。
  - `initiatePayment(ctx, input)`：按 §2.1.2 核心时序二执行（持锁遇 `ALREADY_PAID` 调用 `settlePaidTransactionLocked`）。
  - `handlePayCallback(channelParam, rawBody, headers)` / `settlePaidTransaction(...)` / `settlePaidTransactionLocked(...)`：按 §2.1.2 核心时序一执行（超时判定统一采用 `order.paymentStatus === 'CLOSED' || paidAt > order.expiresAt`，避免误杀合法付款但回调延迟的订单；含 `SAVEPOINT` 异常隔离与 `afterCommit` 执行）。
  - `syncOrderStatus(ctx, orderId)`：按 `orderId` 检查 5 秒节流 → 若非 `UNPAID` 直接返回当前快照 → 事务外调用 `channel.queryTransaction` → 渠道已付则复用 `settlePaidTransaction`。
  - `closeOrder(ctx, orderId, reason)`：加 `orderId` 锁 → 校验 `UNPAID` → 若有活跃 `PENDING` 交易则事务外调 `closeTransaction`（遇 `ALREADY_PAID` 调用 `settlePaidTransactionLocked` 补单并抛 `ORDER_ALREADY_PAID`）→ 短事务置交易与订单 `CLOSED` 并写 `audit_logs`。
  - `retryFulfillment(adminCtx, orderId, reason?)`：加 `orderId` 锁 → `withTenantTransaction` + `FOR UPDATE` → 校验 `canRetryFulfillment(order)`（已退款单直接 409 拒绝）→ `SAVEPOINT` 内重放 `handler.onOrderPaid` → 成功置 `SUCCEEDED` 并跑 `afterCommit`，抛 `OrderSnapshotConflictError` 置 `CONFLICT`，其他异常保持 `FAILED` 并更新 `fulfillmentError` → 写 `audit_logs`。
  - `resolveConflict(adminCtx, orderId, resolutionNote)`：加 `orderId` 锁 → 校验 `fulfillmentStatus === 'CONFLICT'` → 置 `MANUAL_RESOLVED`、记录 `resolutionNote`/`resolvedBy`/`resolvedAt` → 写 `audit_logs`。

#### 2.3.3 退款编排模块（`apps/api/src/modules/order/refund.service.ts`）

- `createRefund(adminCtx, input)`、`handleRefundCallback(channelParam, rawBody, headers)`、`syncRefundStatus(adminCtx, orderId, refundId)`、`settleRefundResult(...)` / `settleRefundResultLocked(...)` 按 §2.1.2 核心时序三执行（外层带锁入口与内层无锁核心分离，杜绝同步退款终态自死锁）。
- 严格区分常规退款与 `DUPLICATE_PAID` 双付独立退款：双付退款仅核验目标交易单可退额，不改变原订单 `refundedAmountMicros` 与 `paymentStatus`，亦不触发 `onOrderRefunded`。

#### 2.3.4 超时自动关单任务与跨模块查询 Port

- **`order-timeout-sweep.job.ts`**：
  - `sweepExpiredOrders(opts?: { batchSize?: number; now?: Date })`：
    1. 尝试获取系统级非阻塞锁 `ls:sys:lock:order:timeout_sweep`（`waitTimeoutMs: 0`，多实例互斥）；
    2. 通过受控平台级只读查询拉取最多 `batchSize`（默认 50）条 `payment_status = 'UNPAID' AND expires_at < now` 的 `{ tenantId, orderId }`；
    3. 逐笔调用 `orderService.closeExpiredOrder(tenantId, orderId)`（内部复用 `orderId` 锁 + 事务外关渠道单遇已付转补单 + 短事务关单 + 写 `audit_logs`），单笔失败仅打 `warn` 日志不中断整批扫描；
    4. 返回统计 `{ scanned, closed, compensatedPaid, failed }` 便于监控与测试断言。
- **`order-query.port.ts`**：
  - 提供给 `993`、`995` 及未来业务域的唯一跨模块只读接口：
    - `hasPaidOrder(tenantId, filter?)`：默认 `paymentStatuses: ['PAID']`、`fulfillmentStatuses: ['SUCCEEDED']`（允许调用方显式覆写）；
    - `getOrderById(tenantId, orderId)`；
    - `listOrdersByBizRef(tenantId, bizDomain, bizRefId, filter?)`。
  - 内部严格通过 `withTenantTransaction(db, tenantId, ...)` 执行，严禁跨租户读取。

#### 2.3.5 三域路由接入与安全隔离

- `merchant-order.routes.ts`：挂载于 `/api/v1/merchant`；
- `admin-order.routes.ts`：挂载于 `/api/v1/admin`，使用扩展后的 `guards.requireAdminAuth({ anyPermissions: [...] })`；
- `public-payment.routes.ts`：挂载于 `/api/v1/public`；在独立子插件作用域内注册 `application/json` 的 `parseAs: 'string'` parser 保留 Raw Body 供验签；`/mock-notify` 与 `/mock-refund-notify` 仅在 `env.NODE_ENV !== 'production'` 且存在 `mode === 'mock'` 渠道时挂载，生产环境物理 404。
- **`packages/shared` 新增契约（CHG-01）**：
  - `enums.ts`：`ORDER_PAYMENT_STATUSES`、`ORDER_FULFILLMENT_STATUSES`、`PAYMENT_TX_STATUSES`、`REFUND_ORDER_STATUSES`、`PAYMENT_CHANNEL_CODES` 及对应 Zod Schema 与类型；
  - `permissions.ts`：新增 `admin.orders.manage` 并加入 `ROLE_PERMISSIONS.platform_admin`；
  - `ids.ts`：新增 `OrderId`（`ord_`）、`PaymentTransactionId`（`pay_`）、`RefundOrderId`（`rfd_`）及 Schema 与 `IdFactory.order()` / `paymentTx()` / `refundOrder()`；
  - `errors.ts`：新增 `ORDER_NOT_FOUND`、`ORDER_ALREADY_PAID`、`ORDER_CLOSED`、`ORDER_EXPIRED`、`ORDER_INVALID_STATE`、`ORDER_SNAPSHOT_CONFLICT`、`ORDER_FULFILLMENT_NOT_REGISTERED`、`PAYMENT_CHANNEL_UNAVAILABLE`、`PAYMENT_SIGNATURE_INVALID`、`PAYMENT_AMOUNT_MISMATCH`、`PAYMENT_GATEWAY_FAILED`、`REFUND_NOT_ALLOWED`、`REFUND_AMOUNT_EXCEEDED`。

---

### 2.4 供评审的代码设计（for review check）

由于本模块涉及三表 Schema/RLS、双注册表、微信 v3 加密验签、`SAVEPOINT` 履约/退款异常隔离与 `orderId` 分布式锁核心编排，完整的代码骨架、关键签名、不变量与待审问题已拆分至同目录代码设计附录：[CODE_DESIGN.md](./CODE_DESIGN.md)。

**主文评审重点索引**：
1. [三表 Drizzle Schema 与受控系统级反查窄事务](./CODE_DESIGN.md#1-数据库-schema-与受控反查仓储骨架) — 核对无物理外键、部分唯一索引与最小列集反查边界。
2. [PaymentChannelPort 与微信 v3 签名/解密/Fail-Fast](./CODE_DESIGN.md#2-多渠道网关-paymentchannelport-与微信-v3-适配器骨架) — 核对 `prod` 启动强校验、`mock` 双重开关与关单遇 `ORDERPAID` 转补单。
3. [核心支付结算与 SAVEPOINT 履约异常隔离](./CODE_DESIGN.md#3-核心状态流转与-savepoint-隔离骨架) — 核对 `orderId` 锁 + `FOR UPDATE` 串行化、`DUPLICATE_PAID` 隔离与 `afterCommit` 非阻塞执行。
4. [退款发起、双付退款分流与 onOrderRefunded 异常隔离](./CODE_DESIGN.md#4-退款编排与双付退款隔离骨架) — 核对可退余额计算、`CONFLICT/FAILED` 全额退收敛 `MANUAL_RESOLVED` 与回调不死循环。
5. [公开回调 Raw Body 验签与渠道大类归一化路由](./CODE_DESIGN.md#5-公开回调-raw-body-验签与渠道大类路由骨架) — 核对作用域级 parser 不污染其他路由、生产物理 404。

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| -------------- | ---- | -------- | -------- |
| **同订单两笔交易并发支付成功回调（极端双付）** | 若未按订单粒度串行，两笔回调可能同时看到 `UNPAID` 并触发 2 次履约导致资损 | 统一按 `orderId` 加 `DistributedLockPort` 分布式锁 + 租户 RLS 事务内 `SELECT orders FOR UPDATE` 双重串行；第二笔严格标 `DUPLICATE_PAID` 绝不履约 | AC-03 PG16 + Redis 7 真并发集成测试 |
| **长事务内执行外部支付网关 HTTP I/O** | 微信接口慢响应拖垮 PG 连接池，甚至触发死锁 | 架构铁律：预下单、关单、查单、退款、查退全部在 PG 事务外执行，仅短事务读写库 | 代码审查 + 单测断言 I/O 期间无活动事务 |
| **履约异常导致支付回调回滚或无限重放** | 客户已扣款但订单仍显示 `UNPAID`，或微信持续重推回调 | 外层事务保全 `PAID` 事实，内层 `SAVEPOINT` 隔离 `onOrderPaid` 异常并落库 `CONFLICT`/`FAILED` + 审计告警，向渠道返回 `200 SUCCESS` | AC-04 集成测试 |
| **生产环境误配 `WECHAT_PAY_MODE=mock` 或暴露模拟回调路由** | 攻击者可伪造支付成功白嫖权益 | `mock-notify` / `mock-refund-notify` 强制受 `mode === 'mock' && NODE_ENV !== 'production'` 双重门禁保护（生产物理 404）；`WECHAT_PAY_MODE=prod` 缺密钥启动即 fail-fast | AC-07 单元测试 + 路由挂载测试 |
| **Fastify 全局 JSON parser 破坏微信 v3 原始报文验签** | `JSON.stringify(req.body)` 字段顺序或空格与原始报文不一致导致验签恒失败 | 公开回调路由放在独立 Fastify 插件作用域内注册 `parseAs: 'string'` parser，直接使用原始字符串验签 | AC-02 验签单测（含带缩进/换行 JSON 报文） |
| **已退款订单被管理端误点 `retry-fulfillment`** | 退款后又补发权益造成双重资损 | `canRetryFulfillment` 强校验 `paymentStatus === 'PAID' && fulfillmentStatus === 'FAILED'`；`CONFLICT`/`FAILED` 全额退款成功自动收敛 `MANUAL_RESOLVED` | AC-04 集成测试 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| ----------------- | -------------- | -------------------------- | ------------------------ |
| **数据库迁移（`0006_payment_order_center.sql`）** | 完全向后兼容：仅新增 `orders`、`payment_transactions`、`refund_orders` 三张独立表及对应 RLS 策略，不修改已有表 | 无 | 先执行 `pnpm --filter @lingshu/db migrate` 再启动新版 `apps/api` |
| **已有鉴权守卫（`AdminAuthGuardOptions`）** | 完全兼容：保留原有 `permission?: PermissionCode`，增量支持 `anyPermissions?: readonly PermissionCode[]` | 无 | 随 `apps/api` 同批发布 |
| **下游消费方（`995` 计费订阅、`993` KYB）** | 新增 `OrderService`、`OrderFulfillmentRegistry`、`OrderQueryPort`，为后续 995/993 零侵入接入奠定基线 | 无（994 为推进顺序 1/3） | 994 独立合入，不阻塞或依赖 995/993 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| ---- | ------------- | -------------------------- | -------- | ---------------- |
| **T1：共享契约、权限、Branded ID 与脱敏路径** | CHG-01 / `packages/shared` | 修改：`packages/shared/src/enums.ts`、`permissions.ts`、`ids.ts`、`errors.ts`、`logger.ts`、`shared.test.ts` | 无 | 枚举/权限/ID/错误码导出齐备，单测通过，类型检查全绿 |
| **T2：三表 SQL 迁移、Drizzle Schema 与 Repository** | CHG-02 / D4 / `packages/db` | 新增：`packages/db/migrations/0006_payment_order_center.sql`、`src/schema/order.ts`、`src/repositories/order.repository.ts`<br>修改：`packages/db/src/client.ts`、`src/index.ts`、`src/rls.integration.test.ts` | T1 | 三表无物理外键、全中文注释、`FORCE RLS` + `lingshu_app` 隔离集成测试通过，`check:constraints` 绿灯 |
| **T3：环境变量校验与 AuthGuard 守卫扩展** | FR-03, FR-06, FR-10 / D6 | 修改：`apps/api/src/config/env.ts`、`apps/api/src/plugins/auth-guard.ts` | T1 | `WECHAT_PAY_MODE=prod`（不限 `NODE_ENV`）缺 8 项中任一项启动 fail-fast 单测通过；`anyPermissions` 与 `allowFrozenReadonly` 守卫单测通过 |
| **T4：多渠道支付网关基础设施** | FR-03 / D3 / `infra/payment` | 新增：`apps/api/src/infra/payment/payment-channel.port.ts`、`payment-channel.registry.ts`、`wechat-pay.adapter.ts`、`zero-amount.adapter.ts` | T1, T3 | 微信 v3 签名/AEAD 解密、`mock` 状态机、`ZERO_AMOUNT` 渠道与大类归一化单测通过 |
| **T5：订单领域纯函数、注册表、存储适配器与只读 Port** | FR-05, FR-07 / `modules/order` | 新增：`apps/api/src/modules/order/domain/order.rules.ts`、`domain/order.errors.ts`、`order-fulfillment.registry.ts`、`order-query.port.ts`、`order.store.ts`<br>修改：`apps/api/src/infra/in-memory-db.ts` | T2, T4 | 纯函数单测覆盖全部状态转换与金额规则；PG 与 InMemory Store 契约一致 |
| **T6：订单编排、退款编排与超时自动关单任务** | FR-01, FR-02, FR-04, FR-08, FR-09, FR-10 / D1, D5, D7, D8 | 新增：`apps/api/src/modules/order/order.service.ts`、`refund.service.ts`、`order-timeout-sweep.job.ts` | T4, T5 | 完整实现下单、1:N 支付、回调/补单、`SAVEPOINT` 异常隔离、双付隔离、退款与超时关单 |
| **T7：三域路由挂载与 Composition Root 装配** | FR-04, FR-06, FR-10 / D2 | 新增：`apps/api/src/modules/order/merchant-order.routes.ts`、`admin-order.routes.ts`、`public-payment.routes.ts`<br>修改：`apps/api/src/app.ts`、`apps/api/src/server.ts` | T3, T6 | 三域物理隔离挂载、Raw Body 验签、生产 `mock` 路由物理 404 |
| **T8：全链路并发集成测试与全仓门禁验证** | AC-01 ~ AC-07, NFR-01 ~ NFR-05 | 新增：`apps/api/src/order-center.test.ts`、`apps/api/src/order-center.integration.test.ts` | T7 | 覆盖 AC-01 ~ AC-07（含 PG16 + Redis 7 10 并发回调与双付并发测试），`pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿 |
