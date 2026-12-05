# 订阅生命周期、商业履约与权益中心（984）技术方案

> Feature：984 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（v2，2026-12-05 商业模式复审版） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@d402a6c` | 状态：待复评（已吸收 [design_review.md](../review/design_review.md) 全部 P0/P1/P2 意见）

[返回需求简报](../BRIEF.md) | [产品规格 PRD](../spec/PRD.md) | [评审记录](../review/design_review.md) | [供评审的代码设计附录](CODE_DESIGN.md)

## 需求依据与验收

本技术方案严格以 [spec/PRD.md](../spec/PRD.md) 为唯一有效需求与验收标准来源：

- **功能需求范围**：新增需求 `FR-01` ~ `FR-17`，变更需求 `FR-CHG-01` ~ `FR-CHG-03`。
- **业务与非功能约束**：`BR-01` ~ `BR-17`、`NFR-01` ~ `NFR-04`。
- **验收标准**：`AC-01` ~ `AC-10`（注：已确认 P0-3 子账号配额口径统一对齐 996 既定实现——`maxSubAccounts` 仅统计非老板活跃子账号 `store_manager`/`store_operator`，不含 `tenant_owner`；实施验收时 `AC-05` 按该口径核对）。
- **不做范围**：商家端/管理端前端收银台与订阅运维新页面（由后续前端 Feature 承接；本次仅按 `FR-CHG-01` 同步既有前端 3 个文件中的旧枚举类型与状态展示标签）、独立通讯余额账本（`telecom_ledger`）充值扣费、自动代扣免密签约、发票/电子合同/COS 冷归档物理转储脚本。
- **UI 门禁说明**：本次不新增或修改任何 `packages/ui` 组件与前端业务页面结构，仅在 `apps/web-merchant/src/session/merchant-session.tsx`、`apps/web-admin/src/pages/tenant-labels.ts`、`apps/web-admin/src/pages/TenantsPage.tsx` 同步枚举常量与文案（`KYB_TRIAL -> TRIAL`、`UNVERIFIED -> INACTIVE`、`认证体验版 -> 新手体验版`），零原生控件引入、零 Token 变更。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **单向依赖、零跨表直查与业务无关钩子（`BR-13`）**：
   - 新增顶层商业编排域 `apps/api/src/modules/subscription/`，仅在编译期单向依赖四大底座公开契约：985 `CatalogService`、994 `OrderService`/`RefundService`/`OrderQueryPort`/`OrderFulfillmentRegistry`、995 `CreditService`/`CreditQueryPort`、996 `Tenant`/`Store`/`Team` 窄 Port。
   - 绝不反向修改 994 `orders`/`refund_orders` 表结构或让 985/994/995/996 感知订阅概念；仅对 994 `OrderFulfillmentHandler` 做两处**完全业务无关、向后兼容**的钩子补齐：`onOrderRefunded` 支持可选返回 `{ afterCommit }`（与 `onOrderPaid` 对齐）以及可选前置校验钩子 `beforeRefundCreate?`（防绕过策略门禁）。
2. **复用现有底座与基础设施（MVP 减法）**：
   - 算价与资格求值：复用并小幅扩展 `@lingshu/billing` 纯函数；`PlanSpec` 补齐 `maxStorageGb`。
   - 支付与零元单：复用 994 `OrderService.createOrder`（零元单已自动直通 `ZERO_AMOUNT`，无需额外传渠道编码；`exclusiveGroup` 防并发重复建单）；复用 `orderService.getAdminOrderDetail(orderId)` 查单；复用 `orderQueryPort.listOrdersByBizRef`（下单设 `bizRefId = skuCode`）统计体验包限购次数。
   - 积分发放与来源回收：复用 995 `CreditService.grantCredits`（支持外部 `tx` + `afterCommit`）、`CreditService.revokeBySource(REVOKE_REMAINING)`、`CreditQueryPort.getSourceBatchUsage`。
   - 定时守护与并发互斥：复用 `apps/api/src/server.ts` 既有的环境变量驱动 `setInterval` + `@lingshu/redis` 系统级分布式锁模式（与 `order-timeout-sweep.job.ts` 一致）。
3. **高内聚、整数精确、统一锁序与强幂等（`NFR-01` ~ `NFR-04`）**：
   - 全部金额与折算使用 `BigInt` 整数微元（`1 元 = 1,000,000 微元`）；所有履约周期与积分到期时间严格锚定 `order.paidAt ?? order.createdAt`，禁止重放路径用 `new Date()` 导致 995 `reqFp` 冲突。
   - 统一所有跨表写事务锁序为 **`subscriptions (FOR UPDATE) → subscription_credit_schedules → credit_accounts`**，杜绝升级与月度发分任务并发死锁。
   - 严格区分租户侧显式 `tenantId` 过滤与管理端/守护任务跨租户 `*Platform` 方法；三域路由前缀 `/api/v1/merchant/*`、`/api/v1/admin/*` 物理隔离。
4. **首期零历史兼容彻底清洗（`FR-CHG-01`）**：
   - 一次性完成全仓 `KYB_TRIAL -> TRIAL`、`UNVERIFIED -> INACTIVE`、`TRIAL_KYB_990 -> TRIAL_PACK_990`（`认证体验版 -> 新手体验版`）替换与 PG 数据迁移；**保留** `TENANT_UNVERIFIED` 错误码（专供 993 `kybStatus !== 'APPROVED'` 合规门禁，见 `apps/api/src/plugins/auth-guard.ts:137`）。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Routes["接入层（三域物理隔离）"]
        MR["/api/v1/merchant/subscriptions/*\n商家端（tenant_owner 下单/变更，成员只读）"]
        AR["/api/v1/admin/subscriptions/*\n管理端（platform_admin 退款/对公开通/延期/手动触发任务）"]
    end

    subgraph SubMod["apps/api/src/modules/subscription/（984 顶层商业编排域）"]
        QS["SubscriptionOrderService\n报价预览 / 建单 / 预约降级"]
        FS["SubscriptionFulfillmentService\n统一幂等履约引擎 + OrderFulfillmentHandler(6 bizType)"]
        ES["EntitlementSyncService\n原子聚合刷新 tenants.status & entitlements_snapshot"]
        RS["SubscriptionRefundService\nRefundPolicyRegistry 试算 / 门禁 / 客诉折让 / 逆向回滚"]
        MS["SubscriptionManualService\nB2B 线下对公开通 / 人工延期"]
        JOBS["SubscriptionLifecycleJobs\n按月发分 / 预约降级切换 / 到期宽限冻结归档"]
    end

    subgraph Domain["packages/billing/src/domain/（零 I/O 纯领域层）"]
        SM["state-machine.ts\n状态跃迁与 AI 执行权"]
        PR["catalog-pricing.ts + subscription-pricing.ts\n同周期/短升长升级、年付赠分差额、Add-on 对齐"]
        RP["refund-policy.ts\n三类标准退款策略纯函数"]
        QT["quota.ts\n权益快照聚合与解析"]
    end

    subgraph Bases["四大独立底座（严格单向依赖）"]
        M985["985 CatalogService\n在售 SKU 与版本快照"]
        M994["994 Order/RefundService\nOrderFulfillmentRegistry（含 beforeRefundCreate & afterCommit）"]
        M995["995 CreditService & QueryPort\ngrantCredits / revokeBySource / getSourceBatchUsage"]
        M996["996 Tenant / Store / Team Ports\n更新快照 / 统计占用 / 倒序冻结超额资源"]
    end

    MR --> QS & ES
    AR --> RS & MS & JOBS & ES
    QS --> M985 & M994 & M996 & PR
    M994 -. "onOrderPaid / beforeRefundCreate / onOrderRefunded" .-> FS & RS
    FS --> M995 & ES & SM
    MS --> M985 & FS
    RS --> M994 & M995 & M996 & ES & RP
    JOBS --> M995 & M996 & ES & SM
    ES --> M996 & QT
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
|---|---|---|---|---|
| D1：商业退款上下文存储与 994 回调闭环（吸收 P0-1/P0-2/P1-1） | 984 新增 `subscription_refund_records`，调用 994 `createRefund` **之前**以 `(tenantId, idempotencyKey)` 预落库；994 `OrderFulfillmentHandler` 扩展可选 `beforeRefundCreate?`（防绕过裸退款入口）与 `onOrderRefunded` 返回 `{ afterCommit? }`（承接 995 Redis 刷新与强踢会话）；渠道 5xx/超时保持 `PENDING` 不误标 `FAILED`。 | 备选：给 994 `refund_orders` 加业务字段。会反向污染 994 底座违背 `BR-13`；不扩 `afterCommit` 会导致退款后 Redis 积分缓存穿仓。 | 已确认 | [2.1.1](#211-数据结构设计)、[CODE_DESIGN.md](CODE_DESIGN.md#4-退款策略注册表与安全时序) |
| D2：按月发分计划表（吸收 P0-5/P2-1） | 新增 `subscription_credit_schedules`，用 `grant_type`（`MONTHLY_GRANT` / `YEARLY_BONUS`）替代恒为 2 的 `priority` 列，并增加 `cancelled_by_order_id` 支持升级退款精准恢复原未发计划。 | 备选：运行时动态推算应发期数。无法在升级、提前续费年付、退款回滚交叉发生时保证准确与幂等。 | 已确认 | [2.1.1](#211-数据结构设计)、[2.3.5](#235-三大守护任务与并发防重) |
| D3：995 积分批次 `sourceRefId` 与重放时间锚点（吸收 P1-3/P1-4） | 同一订单所有发分统一设 `sourceDomain = 'subscription'`、`sourceRefId = order.id`；履约周期与积分到期时间严格锚定 `order.paidAt ?? order.createdAt`，防止重放时 `new Date()` 触发 995 `reqFp` 冲突；管理端调 995 前强制覆写 `tenantId = order.tenantId`。 | 备选：每期独立 `sourceRefId` 或用 `new Date()`。前者增加退款统计复杂度，后者导致重放幂等冲突。 | 已确认 | [2.3.2](#232-统一幂等履约引擎与-994-回调注册) |
| D4：预约降级 + 提前续费切换锚点（吸收 P0-4） | `subscriptions` 增加 `pending_effective_at`、`pending_billing_cycle`、`pending_plan_snapshot`、`pending_order_id`。仅预约未续费时 `pending_effective_at = NULL`（到期进 `GRACE_PERIOD`）；提前续费低配保持当期高配不变并写 `pending_effective_at = oldPeriodEnd`，到期由 `runDowngradeSwitchJob` 精准切换并倒序冻结。 | 备选：仅靠 `pendingPlanCode` + `currentPeriodEnd`。提前续费顺延 `currentPeriodEnd` 后会丢失原到期切换点。 | 已确认 | [2.1.1](#211-数据结构设计)、[2.3.5](#235-三大守护任务与并发防重) |
| D5：合并单部分退款边界与服务期固化（吸收 P0-5） | `bizSnapshot` 固化本单 `servicePeriodStart / servicePeriodEnd`；`STANDARD_REVOKE` 支持单退 Add-on 行（不调 995 `revokeBySource`），退主套餐行连带撤销同单 Add-on 顺延；短升长 `previousSnapshot` 保存 `previousAddonExpires` 以支撑精准回退。 | 备选：直接读 `subscriptions` 当前周期。提前续费或多次续费后会导致剩余天数计算失真。 | 已确认 | [2.3.4](#234-退款试算注册表客诉折让旁路与逆向回滚)、[CODE_DESIGN.md](CODE_DESIGN.md#4-退款策略注册表与安全时序) |
| D6：996 子账号口径对齐与窄端口（吸收 P0-3/P1-5） | 统一对齐 996 权威口径：`maxSubAccounts` 仅统计 `role IN ('store_manager', 'store_operator') AND status = 'ACTIVE'`（不含 `tenant_owner`）。996 暴露最小窄端口（含批量 `listNonOwnerIdsByStores`）；`auth-guard.ts` 补齐 `TenantContext.entitlements = { planCode }`。 | 备选：含 `tenant_owner` 统计。与 996 现有创建子账号逻辑直接冲突，会导致合法满额租户被误冻或误阻断退款。 | 用户已确认 | [2.3.3](#233-权益快照原子刷新与-996-窄端口)、[CODE_DESIGN.md](CODE_DESIGN.md#5-降级超额倒序冻结与三大守护任务) |
| D7：保留 `TENANT_UNVERIFIED` 与 `allowFrozenReadonly` 复用 | 保留 `TENANT_UNVERIFIED` 专供 993 `requireKyb`；商家端新购/续费路由复用 `auth-guard.ts:149` 既有的 `allowFrozenReadonly: true` 放行欠费冻结恢复。 | 备选：重命名 `TENANT_UNVERIFIED` 或另写鉴权中间件。增加无关改动面。 | 已确认 | [2.1.3](#213-接口设计)、[2.3.6](#236-全仓去-kyb-化枚举清洗与数据迁移) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增迁移脚本 `packages/db/migrations/0010_subscription_lifecycle_and_entitlements.sql`，并同步更新 `packages/db/src/schema/billing.ts`。**严格无物理外键 DDL**、全 `BIGINT` 微元/点数、`TIMESTAMPTZ` UTC 存储、全表与字段中文 `COMMENT`、新表强制 `ENABLE + FORCE ROW LEVEL SECURITY`。

1. **`subscriptions`（已有表，扩展字段与索引）**：
   - 数据清洗与默认值更新：`status` 默认值 `'UNVERIFIED' -> 'INACTIVE'`；存量 `plan_code = 'KYB_TRIAL' -> 'TRIAL'`，`status = 'UNVERIFIED' -> 'INACTIVE'`，`status = 'KYB_TRIAL' -> 'TRIAL'`。
   - 新增字段：
     - `sku_code TEXT`：当前绑定商品 SKU 编码（如 `TRIAL_PACK_990` / `PLAN_GROWTH`）
     - `sku_version INTEGER`：当前绑定 SKU 版本号
     - `plan_snapshot JSONB NOT NULL DEFAULT '{}'`：当前生效主套餐权益与配额不可变快照
     - `pending_effective_at TIMESTAMPTZ`：已提前续费预约降级的精确生效切换时刻（`NULL` 表示仅预约未续费，到期进 `GRACE_PERIOD`）
     - `pending_billing_cycle TEXT`：已提前续费预约降级的目标计费周期
     - `pending_plan_snapshot JSONB`：已提前续费预约降级的目标套餐权益快照
     - `pending_order_id TEXT`：触发预约降级承接的续费订单 ID（逻辑外键）
     - `frozen_at TIMESTAMPTZ`：进入 `FROZEN_READONLY` 时刻（UTC，供 90 天冷归档守护任务判定）
     - `last_order_id TEXT`：最近一次驱动生效的 994 订单 ID 或线下人工单号（逻辑外键）
     - `version INTEGER NOT NULL DEFAULT 1`：行级乐观锁版本号
   - 新增索引：
     - `idx_subscriptions_status_period_end (status, current_period_end)`
     - `idx_subscriptions_pending_effective (pending_effective_at) WHERE status = 'PENDING_DOWNGRADE' AND pending_effective_at IS NOT NULL`
     - `idx_subscriptions_grace_end (grace_period_end) WHERE status = 'GRACE_PERIOD'`
     - `idx_subscriptions_frozen_at (frozen_at) WHERE status = 'FROZEN_READONLY'`

2. **`subscription_addons`（已有表，扩展字段与索引）**：
   - 新增字段：`sku_code TEXT NOT NULL DEFAULT ''`、`sku_version INTEGER NOT NULL DEFAULT 1`、`status TEXT NOT NULL DEFAULT 'ACTIVE'`（`ACTIVE`/`EXPIRED`/`REVOKED`）、`source_order_id TEXT`、`quota_snapshot JSONB NOT NULL DEFAULT '{}'`、`revoked_at TIMESTAMPTZ`、`updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`。
   - 新增索引：
     - `idx_addons_tenant_status_exp (tenant_id, status, expires_at)`
     - `idx_addons_tenant_source_order (tenant_id, source_order_id) WHERE source_order_id IS NOT NULL`

3. **`subscription_credit_schedules`（新增表：按月发分与提前续费发分计划表）**：
   - 字段：
     - `id TEXT PRIMARY KEY`（`sgs_` 前缀）、`tenant_id TEXT NOT NULL`、`subscription_id TEXT NOT NULL`、`source_order_id TEXT NOT NULL`
     - `period_index INTEGER NOT NULL`（计划发分期号，季付 `2..3`、年付 `2..12`、提前续费 `1..N`）
     - `grant_type TEXT NOT NULL DEFAULT 'MONTHLY_GRANT'`（`MONTHLY_GRANT`-周期月赠、`YEARLY_BONUS`-提前续费年付额外赠分）
     - `grant_points BIGINT NOT NULL`、`scheduled_at TIMESTAMPTZ NOT NULL`、`bucket_expires_at TIMESTAMPTZ NOT NULL`
     - `status TEXT NOT NULL DEFAULT 'PENDING'`（`PENDING`/`GRANTED`/`CANCELLED`）
     - `idempotency_key TEXT NOT NULL`（确定性幂等键 `sub:sched:{subscriptionId}:{sourceOrderId}:{grantType}:{periodIndex}`）
     - `cancelled_by_order_id TEXT`（记录取消该计划的升级/退款订单 ID，支撑升级退款精准恢复原未发计划）
     - `credit_ledger_id TEXT`、`granted_at TIMESTAMPTZ`、`created_at TIMESTAMPTZ NOT NULL DEFAULT now()`、`updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - 索引：
     - `uq_sub_credit_sched_idem UNIQUE (tenant_id, idempotency_key)`
     - `idx_sub_credit_sched_due (scheduled_at) WHERE status = 'PENDING'`
     - `idx_sub_credit_sched_sub (tenant_id, subscription_id, status)`
     - `idx_sub_credit_sched_cancelled_by (tenant_id, cancelled_by_order_id) WHERE cancelled_by_order_id IS NOT NULL`

4. **`subscription_refund_records`（新增表：商业退款试算、门禁与客诉折让审计表）**：
   - 字段：`id TEXT PRIMARY KEY`（`srf_` 前缀）、`tenant_id TEXT NOT NULL`、`order_id TEXT NOT NULL`、`refund_order_id TEXT`、`idempotency_key TEXT NOT NULL`、`refund_mode TEXT NOT NULL`（`STANDARD_REVOKE`/`GOODWILL_ALLOWANCE`）、`target_line_item_ids JSONB NOT NULL DEFAULT '[]'`、`amount_micros BIGINT NOT NULL`、`reason TEXT NOT NULL`、`calc_snapshot JSONB NOT NULL DEFAULT '{}'`、`rollback_status TEXT NOT NULL DEFAULT 'PENDING'`（`PENDING`/`ROLLED_BACK`/`SKIPPED_GOODWILL`/`FAILED`）、`operator_user_id TEXT NOT NULL`、`settled_at TIMESTAMPTZ`、`created_at`、`updated_at`。
   - 索引：
     - `uq_sub_refund_rec_tenant_idem UNIQUE (tenant_id, idempotency_key)`
     - `idx_sub_refund_rec_order (tenant_id, order_id, created_at)`
     - `idx_sub_refund_rec_refund_order (tenant_id, refund_order_id) WHERE refund_order_id IS NOT NULL`

5. **全仓存量数据清洗（同在 `0010` 脚本内幂等完成，`FR-CHG-01`）**：
   - `tenants.status`：`UNVERIFIED -> INACTIVE`、`KYB_TRIAL -> TRIAL`，默认值改为 `'INACTIVE'`。
   - `tenants.entitlements_snapshot`：`planCode = 'KYB_TRIAL' -> 'TRIAL'`。
   - `catalog_skus` & `catalog_sku_versions`：`TRIAL_KYB_990 -> TRIAL_PACK_990`、`KYB_TRIAL -> TRIAL`、`认证体验版 -> 新手体验版`。
   - `pricing_meters` & `pricing_meter_versions`：`plan_discount_bps` JSONB 键 `'KYB_TRIAL' -> 'TRIAL'`。

#### 2.1.2 数据流设计

##### 主链路 1：报价下单 → 994 支付/零元单 → 原子履约

```mermaid
sequenceDiagram
    participant Owner as 企业主理人
    participant SubSvc as 984 SubscriptionOrderService
    participant Cat as 985 CatalogService
    participant Ord as 994 OrderService
    participant Fulfill as 984 SubscriptionFulfillmentService
    participant Cred as 995 CreditService
    participant Ten as 996 TenantEntitlementPort

    Owner->>SubSvc: POST /merchant/subscriptions/orders/*
    SubSvc->>SubSvc: 校验订阅态与门槛(BR-01/02/17) + 查 996 租户事实
    SubSvc->>Cat: getActiveSkuByCode / getActiveSkuByPlanCode
    SubSvc->>SubSvc: BigInt 纯函数算价 + 固化不可变 bizSnapshot（含 servicePeriodStart/End）
    SubSvc->>Ord: createOrder(bizDomain='subscription', bizType, bizRefId, exclusiveGroup, bizSnapshot)
    Note over Ord: payableAmountMicros=0 自动直通 ZERO_AMOUNT 立即结算
    Ord-->>Owner: 返回 OrderEntity
    Note over Ord: 支付终态进入 PG 事务 + SAVEPOINT
    Ord->>Fulfill: onOrderPaid({ tx, order, traceId })
    Fulfill->>Fulfill: FOR UPDATE 锁 subscriptions + 校验快照前提（冲突抛 OrderSnapshotConflictError）
    Fulfill->>Fulfill: 锚定 anchorTime = order.paidAt ?? order.createdAt；更新订阅/Add-on/计划表
    Fulfill->>Cred: grantCredits(ctx, { tx: tx as TenantTx, sourceDomain:'subscription', sourceRefId: order.id })
    Fulfill->>Ten: updateTenantStatusAndEntitlements(tx, tenantId, nextStatus, snapshot)
    Fulfill-->>Ord: 返回 { afterCommit }
    Note over Ord: PG 事务提交后执行 afterCommit 刷新 Redis 积分缓存与强踢会话
```

##### 主链路 2：退款试算 → 门禁放行 → 先落库 → 994 退款 → 终态回调 + `afterCommit`

```mermaid
sequenceDiagram
    participant Admin as 平台管理员
    participant RefSvc as 984 SubscriptionRefundService
    participant Pol as RefundPolicyRegistry
    participant CredQ as 995 CreditQueryPort
    participant TenQ as 996 QuotaUsagePort
    participant OrdRef as 994 RefundService
    participant Cred as 995 CreditService

    Admin->>RefSvc: POST /admin/subscriptions/refunds/preview (orderId, refundMode, targetLineItemIds?)
    RefSvc->>CredQ: getSourceBatchUsage({ ...adminCtx, tenantId: order.tenantId }, 'subscription', orderId)
    RefSvc->>TenQ: 查询活跃门店与活跃非老板子账号数
    RefSvc->>Pol: 过滤已退 lineItemIds + 按订单自身 servicePeriod 试算
    Pol-->>Admin: 返回 allowed / blocked / maxRefundableMicros / 超额明细

    Admin->>RefSvc: POST /admin/subscriptions/refunds (orderId, refundMode, amountMicros, reason, idemKey)
    RefSvc->>Pol: 实时重跑策略门禁（超限/阻断直接 409/422 拒绝）
    RefSvc->>RefSvc: 短事务预落库 subscription_refund_records (PENDING, idemKey)
    RefSvc->>OrdRef: createRefund(adminCtx, { orderId, amountMicros, reason, idempotencyKey })
    Note over OrdRef: 非双付常规退款先调 handler.beforeRefundCreate 校验 record 存在（防绕过裸入口）
    Note over OrdRef: 渠道 5xx/超时保留 PENDING；仅明确非重试 4xx 置 FAILED
    Note over OrdRef: 退款成功进入 PG 事务 + SAVEPOINT
    OrdRef->>RefSvc: onOrderRefunded({ tx, order, refund, traceId })
    RefSvc->>RefSvc: 按 (tenantId, refund.idempotencyKey) 反查 record；非终态均执行并回填 refund_order_id
    alt refundMode === 'GOODWILL_ALLOWANCE'
        RefSvc->>RefSvc: 标 SKIPPED_GOODWILL + 写审计日志（零权益/积分回滚）
    else refundMode === 'STANDARD_REVOKE'
        RefSvc->>Cred: 按目标行路由：主套餐/加油包/体验包调 revokeBySource({ tx })；单退 Add-on 不调 995
        RefSvc->>RefSvc: 撤销 Add-on / 回退订阅与原计划 / 必要时倒序冻结超额资源 / 原子刷新快照
        RefSvc-->>OrdRef: 返回 { afterCommit: () => 刷新 Redis 积分缓存 + 强踢受影响会话 }
    end
```

#### 2.1.3 接口设计

严格遵守三域物理隔离（`01-architecture.md`），全部请求/响应经 Zod Schema 校验（SSOT 定义在 `packages/shared/src/subscription.ts`）。

##### 商家端路由（前缀 `/api/v1/merchant/subscriptions`）

| 方法与路径 | 鉴权与门禁 | 输入核心字段 | 输出 / 行为 | 关联需求 |
|---|---|---|---|---|
| `GET /current` | `requireMerchantAuth({ permission: 'billing.view' })` | 无（取 `TenantContext`） | 当前订阅状态、套餐与版本、周期起止、宽限期、预约降级目标与生效日、生效中 Add-on、合并配额 vs 当前活跃门店/非老板子账号占用、下次发分时间 | FR-09 |
| `POST /quotes/purchase` | `requireMerchantAuth({ permission: 'billing.manage', allowFrozenReadonly: true })` | `skuCode`, `billingCycle?`, `quantity?` | 新购主套餐 / 9.9 元体验包 / 加油包报价预览（含资格与门槛校验） | FR-01, FR-02 |
| `POST /orders/purchase` | `requireMerchantAuth({ permission: 'billing.manage', isWriteAction: true, allowFrozenReadonly: true })` | `skuCode`, `billingCycle?`, `quantity?`, `idempotencyKey` | 校验门槛并调用 994 创建 `PLAN_PURCHASE` / `TRIAL_PACK_PURCHASE`（`bizRefId = skuCode`） / `CREDIT_PACK_PURCHASE` 订单 | FR-01, FR-02 |
| `POST /quotes/upgrade` | `requireMerchantAuth({ permission: 'billing.manage' })` | `targetSkuCode`, `targetBillingCycle?` | 途中升级预览（自动识别同周期补差 / 短升长周期、输出原残值、补差微元、当月与年付赠分差额、Add-on 对齐差额） | FR-03 |
| `POST /orders/upgrade` | `requireMerchantAuth({ permission: 'billing.manage', isWriteAction: true })` | `targetSkuCode`, `targetBillingCycle?`, `idempotencyKey` | 创建 `PLAN_UPGRADE` 订单（补差为 0 时 994 自动走 `ZERO_AMOUNT` 直通） | FR-03 |
| `POST /quotes/addon` | `requireMerchantAuth({ permission: 'billing.manage' })` | `addonSkuCode`, `quantity` | 增购 Add-on 同日到期对齐折算预览 | FR-04 |
| `POST /orders/addon` | `requireMerchantAuth({ permission: 'billing.manage', isWriteAction: true })` | `addonSkuCode`, `quantity`, `idempotencyKey` | 创建 `ADDON_PURCHASE` 订单 | FR-04 |
| `POST /quotes/renewal` | `requireMerchantAuth({ permission: 'billing.manage', allowFrozenReadonly: true })` | `billingCycle?`, `targetPlanCode?`, `retainedAddonIds?` | 合单续费预览（主套餐 + 保留 Add-on `lineItems`、顺延后周期、移除 Add-on 超额预警） | FR-05 |
| `POST /orders/renewal` | `requireMerchantAuth({ permission: 'billing.manage', isWriteAction: true, allowFrozenReadonly: true })` | `billingCycle?`, `targetPlanCode?`, `retainedAddonIds?`, `idempotencyKey` | 创建 `PLAN_RENEWAL` 合并订单 | FR-05 |
| `POST /downgrade` | `requireMerchantAuth({ permission: 'billing.manage', isWriteAction: true })` | `targetPlanCode` | 提交预约下周期降级，返回预约详情与超额门店/非老板子账号预警清单 | FR-07 |
| `DELETE /downgrade` | `requireMerchantAuth({ permission: 'billing.manage', isWriteAction: true })` | 无 | 取消预约降级（仅限尚未提前续费承接 `pendingEffectiveAt === null` 的预约），恢复 `ACTIVE` | FR-08 |

##### 管理端路由（前缀 `/api/v1/admin/subscriptions`）

| 方法与路径 | 鉴权与门禁 | 输入核心字段 | 输出 / 行为 | 关联需求 |
|---|---|---|---|---|
| `GET /:tenantId` | `requireAdminAuth({ permission: 'admin.tenants.manage' })` | 路径 `tenantId` | 查询指定租户完整订阅态、生效中 Add-on、合并配额与待发月度计划 | FR-09 |
| `POST /refunds/preview` | `requireAdminAuth({ permission: 'admin.orders.manage' })` | `orderId`, `refundMode`, `targetLineItemIds?` | `RefundPolicyRegistry` 试算与 Add-on 配额占用阻断检查 | FR-11 |
| `POST /refunds` | `requireAdminAuth({ permission: 'admin.orders.manage' })` | `orderId`, `refundMode`, `amountMicros`, `reason`, `idempotencyKey`, `targetLineItemIds?` | 门禁校验 + 预落 `subscription_refund_records` + 调 994 `createRefund` | FR-12 |
| `POST /:tenantId/manual-activate` | `requireAdminAuth({ permission: 'admin.billing.adjust' })` | `skuCode`, `billingCycle`, `addons?`, `offlinePaymentRef?`, `reason`, `idempotencyKey` | B2B 线下对公/人工开通（复用统一履约引擎 + 写审计日志） | FR-17 |
| `POST /:tenantId/manual-extend` | `requireAdminAuth({ permission: 'admin.billing.adjust' })` | `extendDays`（1~365）, `offlinePaymentRef?`, `reason`, `idempotencyKey` | 人工延期/赠期（同步顺延生效中 Add-on + 恢复 `GRACE_PERIOD`/`FROZEN_READONLY`） | FR-17 |
| `POST /jobs/run` | `requireAdminAuth({ permission: 'admin.billing.adjust' })` | `job`（`monthly_grant` / `downgrade_switch` / `lifecycle_expiry`）, `now?`（仅 `NODE_ENV === 'test'` 允许覆盖） | 手动触发指定守护任务并返回扫描/处理统计 | FR-14 ~ FR-16 |

##### 新增标准错误码（追加至 `packages/shared/src/errors.ts`）

- `SUBSCRIPTION_NOT_ACTIVE`（403，带 `action: 'UPGRADE_PLAN'`）：非正式订阅态尝试购买加油包或 Add-on 时返回。
- `SUBSCRIPTION_ELIGIBILITY_DENIED`（403）：不满足 SKU 资格规则时返回。
- `SUBSCRIPTION_UPGRADE_NOT_ALLOWED`（409）：非递增档位或长周期变短周期时返回。
- `SUBSCRIPTION_DOWNGRADE_NOT_ALLOWED`（409）：目标档位非低档位或尝试降级至 `TRIAL` 时返回。
- `SUBSCRIPTION_REFUND_BLOCKED`（409，带 `meta` 超额资源明细）：Add-on 撤销退款导致门店/子账号超限时硬阻断。

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `SUBSCRIPTION_LIFECYCLE_SWEEP_INTERVAL_MS` | `apps/api/src/config/env.ts`：控制订阅三大守护任务的 `setInterval` 轮询间隔（毫秒） | `0`（默认禁用，由管理端手动触发或按环境显式开启） | `server.ts` 启动时 |

### 2.3 分模块详细设计

#### 2.3.1 商业报价下单与升级算价

- **文件定位**：`packages/billing/src/domain/subscription-pricing.ts`（新增）、`apps/api/src/modules/subscription/subscription-order.service.ts`
- **关键规则落实**：
  1. **状态与资格门禁**：
     - `TRIAL_PACK`：仅 `INACTIVE` 允许；经 996 查 `registeredAt`、经 994 `hasPaidOrder` 与 `listOrdersByBizRef(tenantId, 'subscription', skuCode)` 查已购次数，调 `evaluateSkuEligibility`（**绝不校验 KYB**，`BR-02`）；建单传 `bizRefId = skuCode`。
     - `PLAN` 新购：仅 `INACTIVE`、`TRIAL`、`FROZEN_READONLY` 允许。
     - `CREDIT_PACK`：仅 `ACTIVE`、`PENDING_DOWNGRADE`、`GRACE_PERIOD` 允许（`BR-17`）。
     - `ADDON`：仅 `ACTIVE`、`PENDING_DOWNGRADE` 允许（`BR-17`）。
  2. **途中升级（`FR-03` / `BR-06`）**：
     - 周期等级序：`MONTHLY (1) < QUARTERLY (2) < YEARLY (3)`；严禁降档或长周期变短周期。
     - **同周期升更高档位**：按剩余周期天数补差实付，按当前账单月剩余天数补发月赠差额；若为 `YEARLY`，同步按剩余周期天数比例补发年付额外赠分差额 `floor((newYearlyBonus - oldYearlyBonus) × remainingDays / totalDays)`。
     - **短周期直升长周期**：旧主套餐残值直接抵扣新长周期实付价；生效中 Add-on 同步按新长周期结束日计算对齐补差纳入 `lineItems`，履约时同步更新 Add-on `expiresAt` 守住 Co-termination；补差为 0 时 994 自动直通 `ZERO_AMOUNT`。
  3. **不可变服务期固化（P0-5）**：所有订阅/续费/Add-on/升级订单在 `bizSnapshot` 中显式固化本单覆盖的服务期 `servicePeriodStart / servicePeriodEnd`（新购/短升长以预计周期长度与生效日锚定，履约时按真实 `anchorTime` 写回或由退款试算以 `paidAt + months` 计算），杜绝后续续费顺延导致退款剩余天数失真。
  4. **并发防重**：订阅变更类订单传 `exclusiveGroup = 'subscription_change'`（加油包与 Add-on 不互斥）。

#### 2.3.2 统一幂等履约引擎与 994 回调注册

- **文件定位**：`apps/api/src/modules/subscription/subscription-fulfillment.service.ts`
- **994 契约对齐（P0-1 / P1-1 / P1-2 / P1-4）**：
  - 在 `apps/api/src/app.ts` 向 994 `orderFulfillmentRegistry` 注册 `bizDomain = 'subscription'` 下全部 6 个 `bizType`。
  - 994 `OrderFulfillmentHandler` 扩展可选 `beforeRefundCreate?(ctx)` 与 `onOrderRefunded` 返回 `Promise<OrderPaidFulfillmentResult | void>`（`{ afterCommit? }`），`refund.service.ts` 事务提交后容错执行 `afterCommit`。
  - 回调入口收窄 `const pgTx = ctx.tx as TenantTx`；全部周期计算与积分 `expiresAt` 严格锚定 `const anchorTime = order.paidAt ?? order.createdAt`，杜绝重放时 `new Date()` 导致 995 `reqFp` 冲突。
  - **快照前提冲突校验（P1-2）**：`PLAN_UPGRADE` 校验当前 `planCode`/`billingCycle`/`currentPeriodEnd` 与 `upgradeContext.previousSnapshot` 一致；`TRIAL_PACK_PURCHASE` 校验当前为 `INACTIVE`；`PLAN_PURCHASE` 校验当前为 `INACTIVE`/`TRIAL`/`FROZEN_READONLY`；不一致时抛出 994 `OrderSnapshotConflictError` 转入 `CONFLICT` 人工处置闭环。
- **6 类履约核心动作（统一锁序 `subscriptions -> schedules -> credit_accounts`）**：
  1. `TRIAL_PACK_PURCHASE`：`INACTIVE -> TRIAL`（`anchorTime + 30d`），发 995 `GIFT` 桶（`priority = 1`，30 天有效）。
  2. `PLAN_PURCHASE`：`-> ACTIVE`，清 `frozenAt`/`gracePeriodEnd`/`pending*`，设 `currentPeriodStart = anchorTime`、`currentPeriodEnd = addCalendarMonths(anchorTime, months)`；即时发第 1 期月赠（`SUBSCRIPTION`，1 个账单月有效）+ 年付额外赠分独立桶（`currentPeriodEnd` 到期）；季/年付写入第 2~N 期 `subscription_credit_schedules`（`grantType = 'MONTHLY_GRANT'`）。
  3. `PLAN_UPGRADE`：清 `pending*` 归 `ACTIVE`。同周期保持 `currentPeriodEnd` 不变，补发当月差额与年付赠分差额，更新所有 `PENDING` 计划基数；短升长重置周期为 `anchorTime -> addCalendarMonths(anchorTime, newMonths)`，将原 `PENDING` 计划置 `CANCELLED` 并写 `cancelled_by_order_id = order.id`，发放新第 1 期月赠 + 年付赠分并重建第 2~N 期计划，同步更新生效中 Add-on `expiresAt = newPeriodEnd`。
  4. `ADDON_PURCHASE`：按 `(tenantId, sourceOrderId)` 幂等写入 `subscription_addons`（`expiresAt = sub.currentPeriodEnd`）。
  5. `PLAN_RENEWAL`（吸收 P0-4）：按 `BR-07` 算 `newPeriodStart / newPeriodEnd`，清 `gracePeriodEnd`/`frozenAt`。
     - 若 `newPeriodStart > anchorTime`（**提前续费**）：
       - 1~N 期月赠全部写入 `subscription_credit_schedules`（第 1 期 `scheduledAt = newPeriodStart`）；若为年付，同步写入 1 条 `grantType = 'YEARLY_BONUS'`、`scheduledAt = newPeriodStart`、`bucketExpiresAt = newPeriodEnd` 的计划。
       - 若续费目标为**低配套餐**（`PLAN_CODE_RANKS[target] < PLAN_CODE_RANKS[sub.planCode]`）：**保持当期 `planCode`/`planSnapshot` 不变**，顺延 `currentPeriodEnd = newPeriodEnd`，保持 `status = 'PENDING_DOWNGRADE'` 并写入 `pendingPlanCode = target`、`pendingEffectiveAt = oldPeriodEnd`、`pendingBillingCycle = targetCycle`、`pendingPlanSnapshot`、`pendingOrderId = order.id`（到期由 `runDowngradeSwitchJob` 切换）。
       - 若同档或升档续费：顺延 `currentPeriodEnd = newPeriodEnd`，清空 `pending*`，状态置 `ACTIVE`。
     - 若 `newPeriodStart <= anchorTime`（宽限/冻结恢复）：直接切换目标套餐（若降档则同步执行 996 超额倒序冻结并把强踢会话纳入 `afterCommit`）、即时发第 1 期月赠与年付赠分、写 2~N 期计划。
     - 保留的 `retainedAddonIds` 顺延 `expiresAt = newPeriodEnd`；未保留 Add-on 保持原 `expiresAt` 待自然到期由 `runLifecycleExpiryJob` 置 `EXPIRED` 并检查超额冻结。
  6. `CREDIT_PACK_PURCHASE`：调 995 发 `TOPUP` 桶（`priority = 3`，`validDays` 天有效，`unitValueMicros = effectiveUnitValueMicros`）。
- 除纯 `CREDIT_PACK_PURCHASE` 外，同事务调用 `EntitlementSyncService.syncInTx` 原子刷新 `tenants.status` 与 `tenants.entitlements_snapshot`，并返回聚合后的 `afterCommit`。

#### 2.3.3 权益快照原子刷新与 996 窄端口

- **文件定位**：`packages/billing/src/domain/plans.ts`（`PlanSpec` 补 `maxStorageGb`）、`packages/billing/src/domain/quota.ts`、`apps/api/src/modules/subscription/entitlement-sync.service.ts`、`apps/api/src/plugins/auth-guard.ts`（注入 `TenantContext.entitlements.planCode`）
- **996 窄端口扩展（吸收 P0-3 / P2-4）**：
  - `TenantEntitlementPort`：`getTenantRegisteredAt(tenantId, tx?)`、`updateTenantStatusAndEntitlements(tx, tenantId, status, entitlementsSnapshot)`。
  - `StoreSubscriptionPort`：`countActiveStores(tenantId, tx?)`、`freezeExcessStoresDesc(tx, tenantId, maxStores)`（强制保留最早 1 家总店，调用批量 `listNonOwnerIdsByStores` 返回受影响 `userIds`）。
  - `TeamSubscriptionPort`：`countActiveSubAccounts(tenantId, tx?)`（**复用 `userRepository.countActiveSubAccounts`，仅统计 `store_manager`/`store_operator` 且 `ACTIVE`，不含 `tenant_owner`**）、`disableExcessSubAccountsDesc(tx, tenantId, maxSubAccounts)`（按 `created_at DESC` 仅停用超出 `maxSubAccounts` 的非老板活跃子账号，返回受影响 `userIds`）。

#### 2.3.4 退款试算注册表、客诉折让旁路与逆向回滚

- **文件定位**：`packages/billing/src/domain/refund-policy.ts`、`apps/api/src/modules/subscription/subscription-refund.service.ts`
- **关键防线（吸收 P0-1 / P0-2 / P0-5 / P1-1 / P1-3）**：
  1. **租户上下文覆写**：调用 995 `getSourceBatchUsage` / `revokeBySource` 前，强制构造 `{ ...adminCtx, tenantId: order.tenantId }`。
  2. **合并单部分退款收口**：
     - 试算前置剔除该订单在 `subscription_refund_records` 中已 `ROLLED_BACK` 的 `lineItemIds`；
     - `STANDARD_REVOKE` 允许单退 Add-on 行（仅撤销该 Add-on 顺延/状态，**不调 995 `revokeBySource`**）；若目标包含主套餐行，则强制连带撤销同单 Add-on 顺延，保持 Co-termination。
     - 策略 2/3 的时间折算严格基于 `bizSnapshot.servicePeriodStart / servicePeriodEnd`（而非读取已被后续续费修改的 `subscriptions.currentPeriodEnd`）。
  3. **先落库 + 5xx 保留 `PENDING` + `beforeRefundCreate` 防绕过**：
     - 调 994 `createRefund` 前先以 `(tenantId, idempotencyKey)` 预落库 `subscription_refund_records (PENDING)`；
     - 994 `createRefund` 常规退款先调用 `handler.beforeRefundCreate`，校验该记录存在，彻底阻断从 994 裸退款路由绕过 984 门禁；
     - 调 994 异常时，**仅明确非重试 4xx** 标 `FAILED`，网络超时/5xx 保持 `PENDING`；
     - `onOrderRefunded` 对所有非终态（`!== 'ROLLED_BACK' && !== 'SKIPPED_GOODWILL'`）执行回滚/跳过并回填 `refund_order_id = refund.id`，最后返回 `{ afterCommit }` 在事务提交后刷新 995 Redis 缓存并强踢受影响用户会话。
  4. **升级退款完整回滚**：除调 995 回收本次升级补发积分外，按 `upgradeContext.previousSnapshot` 还原原 `planCode`/`billingCycle`/`currentPeriodStart`/`currentPeriodEnd`/`planSnapshot`、还原 `previousAddonExpires`、恢复 `cancelled_by_order_id = order.id` 的未发月度计划为 `PENDING`（仅恢复 `scheduled_at > now` 或待补发期）、对超额门店/子账号倒序冻结并刷新快照。

#### 2.3.5 三大守护任务与并发防重

- **文件定位**：`apps/api/src/modules/subscription/subscription-lifecycle.jobs.ts`
- **多实例防重与锁序（吸收 P0-4 / P1-6 / P2-3）**：系统级 Redis 分布式锁（`waitTimeoutMs = 0`）+ 租户事务内严格先锁 `subscriptions (FOR UPDATE)` 再读/改 `subscription_credit_schedules` 再调 995；`POST /admin/subscriptions/jobs/run` 仅 `NODE_ENV === 'test'` 允许注入 `now`。
- **三大任务**：
  1. `runMonthlyGrantJob(now)`（`FR-14`）：扫描 `subscription_credit_schedules` 中 `status = 'PENDING' AND scheduled_at <= now`，锁主订阅校验为 `ACTIVE`/`PENDING_DOWNGRADE`，调 995 `grantCredits`（`sourceRefId = schedule.sourceOrderId`、`expiresAt = schedule.bucketExpiresAt`），标记 `GRANTED`，提交后 `afterCommit` 刷 Redis。
  2. `runDowngradeSwitchJob(now)`（`FR-15`）：扫描 `subscriptions` 中 `status = 'PENDING_DOWNGRADE' AND pending_effective_at IS NOT NULL AND pending_effective_at <= now`，在租户事务内将 `planCode = pendingPlanCode`、`billingCycle = pendingBillingCycle ?? billingCycle`、`planSnapshot = pendingPlanSnapshot`、清空 `pending*`、置 `status = 'ACTIVE'`，调用 996 倒序冻结超额门店与非老板子账号，原子刷新 `tenants.status` 与 `entitlements_snapshot`，写审计日志，提交后强踢受影响会话。
  3. `runLifecycleExpiryJob(now)`（`FR-16` + `BR-09`）：
     - `TRIAL` 且 `current_period_end <= now` → `FROZEN_READONLY`（`frozenAt = now`，无宽限期）；
     - `ACTIVE` / `PENDING_DOWNGRADE`（`pending_effective_at IS NULL`）且 `current_period_end <= now` → `GRACE_PERIOD`（`gracePeriodEnd = currentPeriodEnd + 7d`）；
     - `GRACE_PERIOD` 且 `grace_period_end <= now` → `FROZEN_READONLY`（`frozenAt = now`）；
     - `FROZEN_READONLY` 且 `frozen_at <= now - 90d` → `ARCHIVED`；
     - 同步将 `subscription_addons` 中 `status = 'ACTIVE' AND expires_at <= now` 置 `EXPIRED`，刷新 `tenants.status` 与 `entitlements_snapshot`，**若因 Add-on 过期导致活跃门店或非老板子账号超限，同步执行 996 倒序冻结并在事务提交后强踢受影响会话**。

#### 2.3.6 全仓去 KYB 化枚举清洗与数据迁移

- **实测受影响范围（28 个文件）**：`packages/shared`（2 个，保留 `errors.ts` 中 `TENANT_UNVERIFIED`）、`packages/billing`（8 个）、`packages/db`（4 个 + 新增 `0010` 迁移 + 同步补全 `auth.repository.ts` `DEFAULT_TRIAL_SNAPSHOT`）、`apps/api`（6 个测试/Fixture）、`apps/web-merchant`（2 个）、`apps/web-admin`（3 个）。

#### 2.3.7 B2B 线下对公/人工开通与人工延期

- **文件定位**：`apps/api/src/modules/subscription/subscription-manual.service.ts`
- `MANUAL_ACTIVATE` 复用 `applyFulfillmentInTx`（`sourceRefId = 'manual:' + idempotencyKey`、`anchorTime = now` 持久化于首条审计/订阅记录防重放漂移）；`MANUAL_EXTEND` 校验 `extendDays ∈ [1, 365]`，同步顺延生效中 Add-on 到期日并原子刷新快照与审计日志。

### 2.4 供评审的代码设计（for review check）

核心类型、状态机、算价、退款策略、防竞态时序与超额倒序冻结骨架已完整同步至同目录 [CODE_DESIGN.md](CODE_DESIGN.md)（设计示意，尚未写入生产源码）：

1. **枚举、状态机与权益快照契约** → [CODE_DESIGN.md §1](CODE_DESIGN.md#1-枚举状态机与权益快照契约)
2. **同周期/短升长升级与年付赠分差额纯函数** → [CODE_DESIGN.md §2](CODE_DESIGN.md#2-同周期短升长升级与年付赠分差额纯函数)
3. **不可变 `bizSnapshot` 与统一幂等履约引擎（含冲突校验与时间锚点）** → [CODE_DESIGN.md §3](CODE_DESIGN.md#3-不可变-bizsnapshot-与统一幂等履约引擎)
4. **退款策略注册表、994 `beforeRefundCreate`/`afterCommit` 契约与防竞态时序** → [CODE_DESIGN.md §4](CODE_DESIGN.md#4-退款策略注册表与安全时序)
5. **996 对齐口径超额倒序冻结与三大守护任务** → [CODE_DESIGN.md §5](CODE_DESIGN.md#5-降级超额倒序冻结与三大守护任务)

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **退款回收积分后 Redis 缓存滞后（P0-1）** | 高（租户继续消费已退积分导致穿仓） | 994 `onOrderRefunded` 支持返回 `{ afterCommit }`，PG 提交后立即同步 995 Redis 可用余额 | AC-06 集成测试校验退款后 Redis 余额立即归零/扣减 |
| **渠道退款 5xx/超时后异步成功回调（P0-2）** | 高（误标 `FAILED` 导致漏回滚） | 仅明确非重试 4xx 标 `FAILED`，超时/5xx 保持 `PENDING`；回调对所有非终态均执行回滚并回填 `refund_order_id` | 退款超时模拟 + 异步回调集成测试 |
| **绕过 984 直调 994 裸退款入口（P1-1）** | 高（绕过 Add-on 配额阻断与折算上限） | 994 `createRefund` 常规退款先调 `handler.beforeRefundCreate` 校验 984 预落库记录 | HTTP 测试直调 `/admin/orders/:id/refunds` 退订阅单返回 400 |
| **提前续费低配与原到期日切换竞态（P0-4）** | 中（提前剥夺高配或永不切换） | `pending_effective_at = oldPeriodEnd` 显式锚定切换点；过期 Add-on 同步触发超额冻结 | AC-04 + AC-05 + AC-08 集成测试 |
| **合并单部分退款/升级退款回滚失真（P0-5）** | 中（误回收主套餐积分或漏还原 Add-on/计划） | 固化订单 `servicePeriodStart/End`、单退 Add-on 不调 995、保存 `previousAddonExpires` 与 `cancelled_by_order_id` | AC-06 扩展集成测试 |
| **履约重放 `expiresAt` 漂移（P1-4）** | 中（995 `reqFp` 冲突导致重试失败） | 周期与积分过期严格锚定 `order.paidAt ?? order.createdAt` | 同一订单重复触发 `onOrderPaid` 集成测试 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| 全仓枚举去 KYB 化（`packages/*`、`apps/*`） | 首期研发阶段全仓一步到位推进（`01-architecture.md` 第 5 节） | `KYB_TRIAL -> TRIAL`、`UNVERIFIED -> INACTIVE`、`TRIAL_KYB_990 -> TRIAL_PACK_990` | 先执行 PG 迁移 `0010`，再同步发布 `apps/api` 与 `apps/web-*` |
| 994 `OrderFulfillmentHandler` 钩子扩展 | 100% 向后兼容 | `beforeRefundCreate?` 为可选方法，`onOrderRefunded` 可继续返回 `void` | 随本次 `apps/api` 同批上线 |
| 996 窄端口增量扩展 | 100% 向后兼容 | 仅新增窄方法与 `auth-guard.ts` 补填 `entitlements.planCode` | 随本次 `apps/api` 同批上线 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| T1：全仓去 KYB 化枚举清洗与共享契约扩展 | `FR-CHG-01`, `D7` | 修改：`packages/shared/src/enums.ts`、`ids.ts`、`errors.ts`、`index.ts`、`shared.test.ts`；新增：`packages/shared/src/subscription.ts` | 无 | 新枚举、`Subscription*` Zod Schema、Branded ID 与错误码就绪；`packages/shared` 单测与类型检查通过 |
| T2：数据库 Schema、迁移 `0010` 与 Repository | `2.1.1`, `D1`, `D2`, `D4`, `P1-6` | 修改：`packages/db/src/schema/billing.ts`、`schema/tenant.ts`、`repositories/auth.repository.ts`（补全 `DEFAULT_TRIAL_SNAPSHOT`）、`repositories/tenant.repository.ts`、`index.ts`；新增：`packages/db/migrations/0010_subscription_lifecycle_and_entitlements.sql`、`packages/db/src/repositories/subscription.repository.ts` | T1 | 迁移脚本在真实 PG 上幂等通过（含存量清洗、`pending_effective_at`、`grant_type`、`cancelled_by_order_id`、无物理外键、全中文 COMMENT、FORCE RLS） |
| T3：纯领域层升级（状态机、算价、配额快照、退款策略） | `FR-CHG-02/03`, `D5`, `BR-06`, `BR-11`, `P2-4` | 修改：`packages/billing/src/domain/plans.ts`（补 `maxStorageGb`）、`state-machine.ts`、`quota.ts`、`catalog-pricing.ts`、`catalog-seed-data.ts`、`index.ts` 及 3 个单测；新增：`packages/billing/src/domain/subscription-pricing.ts`、`refund-policy.ts` 及对应单元测试 | T1 | 全部纯函数零 I/O 单测通过（覆盖同周期/短升长、年付赠分差额、合并单部分退款、订单自身服务期折算与边界大数） |
| T4：994 退款钩子对齐 + 996 窄端口扩展 | `D1`, `D6`, `P0-1`, `P0-3`, `P1-1`, `P2-4` | 修改：`apps/api/src/modules/order/order-fulfillment.registry.ts`、`refund.service.ts`、`apps/api/src/modules/tenant/tenant.store.ts`、`tenant-query.port.ts`、`apps/api/src/modules/store/store.store.ts`、`store-query.port.ts`（含 `listNonOwnerIdsByStores`）、`apps/api/src/modules/team/team-member.store.ts`、`team-query.port.ts` | T2, T3 | 994 支持 `beforeRefundCreate?` 与 `onOrderRefunded` 返回 `{ afterCommit? }`（既有 994 测试零回归）；996 窄端口对齐非老板子账号口径并显式 `tenantId` 过滤 |
| T5：984 核心服务实现（报价下单、履约引擎、权益同步） | `FR-01`~`FR-10`, `D3`, `P1-2`, `P1-4` | 新增：`apps/api/src/modules/subscription/domain/subscription.types.ts`、`subscription.store.ts`、`entitlement-sync.service.ts`、`subscription-order.service.ts`、`subscription-fulfillment.service.ts` | T2, T3, T4 | 6 类商业订单报价/建单、`OrderSnapshotConflictError` 校验、`order.paidAt` 锚点、提前续费计划表与统一幂等履约完成 |
| T6：984 退款策略、人工开通/延期与三大守护任务 | `FR-11`~`FR-17`, `D1`, `D4`, `D5`, `P0-2`, `P1-3`, `P1-6` | 新增：`apps/api/src/modules/subscription/subscription-refund.service.ts`、`subscription-manual.service.ts`、`subscription-lifecycle.jobs.ts` | T5 | 退款门禁、5xx 保持 `PENDING`、`afterCommit` 刷 Redis/踢会话、升级退款全量回退、线下开通/延期、三大守护任务（含过期 Add-on 超额冻结与统一锁序）完成 |
| T7：双端路由、组合根装配、`auth-guard` 注入与全仓旧枚举回归修复 | `2.1.3`, `D7`, `FR-CHG-01`, `P1-5` | 新增：`apps/api/src/modules/subscription/merchant-subscription.routes.ts`、`admin-subscription.routes.ts`；修改：`apps/api/src/app.ts`、`server.ts`、`config/env.ts`、`plugins/auth-guard.ts`（注入 `entitlements.planCode`）、`apps/web-merchant/src/session/merchant-session.tsx`、`apps/web-admin/src/pages/tenant-labels.ts`、`TenantsPage.tsx` 及全部受影响既有测试 | T6 | 三域物理隔离路由挂载完成；全仓 `git grep` 历史命名归零；`pnpm typecheck` 与既有单测零回归 |
| T8：PG + Redis 真库集成测试与全量 AC 验收 | `AC-01` ~ `AC-10`, `NFR-01`~`NFR-04` | 新增：`apps/api/src/modules/subscription/subscription.pg-redis.integration.test.ts`、`apps/api/test/subscription.http.test.ts` | T7 | 覆盖 `AC-01` ~ `AC-10` 及评审新增边界（退款后 Redis 立即生效、5xx 异步补回滚、裸退款接口拦截、提前续费低配切换、合并单单退 Add-on、并发/重放幂等与跨租户越权） |

---

## 业务测试缺口检查

- 除 `AC-01` ~ `AC-10` 外，结合本次评审新增 5 项高风险边界场景（退款回收积分后 Redis 立即生效防穿仓、渠道退款超时后异步回调补回滚、提前续费低配到期切换与过期 Add-on 倒序冻结、合并单单退 Add-on 不误回收主套餐积分、直调 994 裸退款入口被 `beforeRefundCreate` 拦截），建议复评通过后由编排者安排 `my-create-test-plan` 补齐业务验收用例。
