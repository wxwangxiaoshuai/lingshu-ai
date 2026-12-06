# 商业模式 v2 底座重构与业务扩展点位预留 技术方案

> Feature：982 | 有效需求来源：[PRD.md](../spec/PRD.md)（v2026-12-06 复审定稿） + [BRIEF.md](../BRIEF.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main @ 0b76c2c` | 状态：待评审

[返回需求简报](../BRIEF.md) | [查看产品规格（PRD）](../spec/PRD.md) | [查看代码设计附录（for review check）](CODE_DESIGN.md)

## 需求依据与验收

本方案以 [PRD.md](../spec/PRD.md) 为唯一需求与验收维护源，完整覆盖全部 7 项新增需求（`FR-01` ~ `FR-07`）、4 项变更需求（`FR-CHG-01` ~ `FR-CHG-04`）、12 条业务规则（`BR-01` ~ `BR-12`）、4 条非功能要求（`NFR-01` ~ `NFR-04`）及 8 条验收标准（`AC-01` ~ `AC-08`）：

- **四档重构与零 Add-on 压实**：`FR-CHG-01`、`FR-CHG-02`、`FR-CHG-03` → `AC-01`、`AC-06`
- **大客户 `ENTERPRISE` 内部指导价脱敏与人工定制覆写**：`FR-01`、`FR-CHG-04`、`BR-01`、`BR-02`、`NFR-04` → `AC-02`
- **`LITE` 首月转正特惠 ¥99、并发防刷与升档/退款防套利**：`FR-02`、`BR-03`、`BR-04`、`BR-05`、`NFR-01` → `AC-03`
- **算力加油包档位折扣（默认 85 折 / 定制折扣）**：`FR-03`、`BR-06`、`NFR-01` → `AC-04`
- **月赠能量点 50% 单周期结转、防 995 惰性过期竞态与退款连带回收**：`FR-04`、`BR-07`、`BR-08`、`NFR-01` → `AC-05`
- **权益快照扩展、`checkAgentAccess` 与 3 条扩展计量规则**：`FR-05`、`FR-06`、`BR-10`、`BR-12` → `AC-07`
- **全局文档压实与 KYB 100% 正交**：`FR-07`、`BR-11` → `AC-08`

> **UI 门禁说明**：本需求为纯后端商业底座、共享契约与文档重构，不新增或改版任何前端页面/组件（商业模式 v2 双端工作台归属 Feature 983）。仅同步更新 `apps/web-merchant` 与 `apps/web-admin` 中因 `PlanCode` 枚举改名受影响的既有引用与单测，不引入任何 UI 样式或控件变更。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

- **设计目标**：在 983 双端前端对接前，一次性零技术债重构 985（商品目录与计量计价）、984（订阅生命周期与商业履约）与 996（门店/团队配额）底座，全面对齐“雇佣 AI 增长小队”商业模式 v2，并为 DSH Agent Runtime、跨档按次临时雇佣、超额素材空间日扣与知识库解析预留清晰、即插即用的架构点位。
- **核心设计原则**：
  1. **首期零历史兼容**：全仓一步到位清除 `STARTER` / `GROWTH` / `FLAGSHIP`、`ADDON` / `ADDON_PURCHASE`、`subscription_addons` 表、`maxStorageGb` 及降级冻结门店/子账号代码，严禁保留双字段或过渡兼容层。
  2. **平台底座与业务域单向解耦**：995（独立积分中心）与 994（独立支付订单中心）保持 100% 业务无关，绝不硬编码订阅业务枚举；984 通过 995 通用 `CreditQueryPort` 与 `CreditService` 完成月赠 50% 结转与退款回收。
  3. **纯函数领域层 + 整数/BigInt 零精度漂移**：首月特惠判定、加油包 BigInt 向上取整折扣、实付口径升档残值折算、50% 结转计算、AI 员工准入判定全部沉淀在 `@lingshu/billing` 零 I/O 纯函数层。
  4. **多租户显式传参与内部价格零泄露**：所有租户侧仓储方法强制必填 `tenantId: TenantId`；`CONTACT_SALES` SKU 内部指导价在 DTO 映射层与业务报价层双重拦截脱敏。

### 1.2 整体架构

本次改造严格沿用既有 Monorepo 分层，不新增独立微服务或重型基础设施，仅在现有 `packages/shared`、`packages/db`、`packages/billing`、`apps/api` 与 `docs` 内完成重构与收敛：

```mermaid
flowchart TB
    subgraph Shared["packages/shared（SSOT 契约层）"]
        S1["enums.ts<br/>PlanCode(TRIAL/LITE/PRO/ENTERPRISE)<br/>CatalogPurchaseChannel<br/>移除 ADDON / ADDON_PURCHASE"]
        S2["catalog-pricing.ts & subscription.ts<br/>purchaseChannel / firstMonthPromoPriceMicros<br/>customContractAmountMicros / customEntitlementsOverride<br/>新增 credit_carryover 守护任务"]
    end

    subgraph Billing["packages/billing（零 I/O 纯函数领域层）"]
        B1["plans.ts & quota.ts<br/>PLAN_CATALOG v2 / freeStorageGb<br/>checkAgentAccess / 扩展权益快照"]
        B2["catalog-pricing.ts & subscription-pricing.ts<br/>calculateCreditPackQuote(BigInt ceil)<br/>actualCurrentPeriodPaidMicros 升档残值<br/>移除 Add-on 算价与退款阻断"]
        B3["catalog-seed-data.ts<br/>7 个 SKU + 7 条计量规则"]
    end

    subgraph DB["packages/db（Schema 与迁移 0011）"]
        D1["catalog_skus (+purchase_channel)<br/>subscriptions (+has_ever_subscribed_formal, +current_period_paid_micros)<br/>新增 subscription_credit_carryovers<br/>DROP TABLE subscription_addons"]
    end

    subgraph API["apps/api（模块化单体用例编排层）"]
        A1["catalog-pricing<br/>商家端 CONTACT_SALES 脱敏与禁试算"]
        A2["subscription<br/>首月 ¥99 防刷与冲突校验<br/>加油包档位折扣 / 人工定制覆写<br/>runCreditCarryoverJob / 降级无损"]
        A3["credit (995 窄扩展)<br/>CreditQueryPort 通用过期桶+EXPIRE 流水视图<br/>expireTenantBuckets 支持测试注入 now"]
        A4["store / team (996)<br/>软上限防滥用文案更新<br/>移除 freezeExcessStoresDesc / disableExcessSubAccountsDesc"]
    end

    Shared --> Billing --> API
    DB --> API
    A2 --> A1
    A2 --> A3
    A2 --> A4
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
|---|---|---|---|---|
| **D-01：50% 结转状态追踪与防 995 竞态** | 在 984 新增轻量表 `subscription_credit_carryovers`（`UNIQUE(tenant_id, source_bucket_id)`），配合 995 `CreditQueryPort` 通用只读方法（LEFT JOIN `credit_ledger` 按 `sys:expire:{bucketId}` 读取不可变过期余量） | 备选 1：不建表仅靠 `credit_ledger` 幂等键 → 无法记录 `GRACE_PERIOD` 或 `carryover=0` 的 `SKIPPED` 桶，若租户后续从宽限期续费会被重复扫描误发结转。<br>备选 2：在 `credit_buckets` 加 `carryover_processed` 字段 → 破坏 995 业务无关铁律。 | 待评审确认 | [2.1.1](#211-数据结构设计)、[2.3.4](#234-月赠-50-单周期结转与防竞态设计984--995) |
| **D-02：首月特惠资格与实付残值持久化** | 在 `subscriptions` 表新增 `has_ever_subscribed_formal BOOLEAN`（永不回退）与 `current_period_paid_micros BIGINT`（记录当期实付微元），并与 994 订单历史交叉校验 | 备选：每次报价全量扫描 994 历史订单与审计表反推 → 无法低成本覆盖 `MANUAL_ACTIVATE` 线下开通场景，且升档时无法高效获取大客户定制合同实付额。 | 待评审确认 | [2.1.1](#211-数据结构设计)、[2.3.2](#232-首月特惠-99-与防套利升档设计984) |
| **D-03：首月特惠并发待支付单防刷** | 在 984 `createPurchaseOrder` 调用 994 `createOrder` **之前**显式查询是否存在不同幂等键的 `UNPAID` 首月特惠单，命中直接抛 `409 SUBSCRIPTION_PROMO_ORDER_EXISTS`；同时在 `applyFulfillmentInTx` 二次校验 `hasEverSubscribedFormal`，冲突抛 `OrderSnapshotConflictError` 转 994 `CONFLICT` | 备选：直接依赖 994 `exclusiveGroup` → 994 `exclusiveGroup` 语义为“自动关闭旧未支付单并建新单”，不满足 AC-03“拒绝并发创建第二笔特惠单”的显式拦截要求。 | 待评审确认 | [2.3.2](#232-首月特惠-99-与防套利升档设计984) |
| **D-04：`ENTERPRISE` 内部指导价隔离位置** | `catalog_skus` 新增独立列 `purchase_channel`（`SELF_SERVE \| CONTACT_SALES`）；`PublicCatalogSkuDto.basePriceMicros` 改为 `number \| null`，在 `toPublicCatalogSkuDto` 中对 `CONTACT_SALES` 强制返回 `basePriceMicros: null` 且清空 `cycleDiscounts`，并在 `catalog.service` 与 `subscription-order.service` 双重阻断自助报价/下单/续费/降级 | 备选：将 `purchaseChannel` 塞进 `payload` JSONB → 难以在 SQL 层高效筛选和建注释，语义不如一等列清晰。 | 待评审确认 | [2.3.1](#231-商品目录-contact_sales-脱敏与扩展计量规则985) |
| **D-05：`firstMonthPromoPriceMicros` 存放位置** | 放入 `CatalogCycleDiscountsSchema`（`catalog_skus.cycle_discounts` JSONB），与 `quarterlyDiscountBps / yearlyDiscountBps / yearlyBonusMonths` 归聚为统一价格优惠配置 | 备选：在 `catalog_skus` 新增独立列 → 仅对部分 `PLAN` 生效，放入 `cycle_discounts` 零额外 DDL 且天然随 `CONTACT_SALES` 清空 `cycleDiscounts` 一并脱敏。 | 待评审确认 | [2.1.3](#213-接口与契约变更) |
| **D-06：彻底删除 Add-on 与降级冻结代码** | 同步移除 `subscription_addons` 表、Add-on 路由/Schema/策略分支、`RefundBlockReason`，以及 `store.repository` / `user.repository` 中仅被 984 调用的 `freezeExcessStoresDesc` / `disableExcessSubAccountsDesc` | 零历史兼容原则；经全仓 `git grep` 核实上述两个冻结方法除 984 外无任何其他调用方。 | 待评审确认 | [2.3.5](#235-零-add-on软上限文案与降级无损清理984--996) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增单一幂等迁移脚本 `packages/db/migrations/0011_commercial_model_v2.sql`，严禁任何物理外键 DDL，所有新增表与字段均附带中文 `COMMENT` 与 `ENABLE + FORCE ROW LEVEL SECURITY`。

1. **`catalog_skus` 表变更（平台级配置表，无 `tenant_id`）**：
   - 新增列：`purchase_channel TEXT NOT NULL DEFAULT 'SELF_SERVE'`（中文注释：`销售渠道：SELF_SERVE-商家自助购买, CONTACT_SALES-大客户联系销售线下签约`）。
   - 存量数据幂等迁移（`DR-01`）：
     - 清理旧 `sku_type = 'ADDON'` 及旧档位 `PLAN_STARTER` / `PLAN_GROWTH` / `PLAN_FLAGSHIP` 预置行与快照（随后由 985 幂等 Seed 补齐 `PLAN_LITE` / `PLAN_PRO` / `PLAN_ENTERPRISE`）；
     - **显式 `UPDATE catalog_skus` 同步既有 `TRIAL_PACK_990`**（因 985 幂等 Seed 遇已存在 `skuCode` 会跳过）：更新 `display_name = '面试体验礼包'`、`payload`（软上限 `3/10/2/10`、`freeStorageGb: 2`、`cloudConcurrencyLimit: 1`、`creditPackDiscountBps: 10000`、`carryoverRateBps: 0`、`allowTempHire: false`），并同步更新 `CREDIT_PACK_100/500/2000` 显示名与描述；
     - 同步更新 `pricing_meters.plan_discount_bps` JSONB 键名：`STARTER -> LITE`，`GROWTH/FLAGSHIP -> PRO`，补齐 `ENTERPRISE: 10000`；
     - 迁移完成后清理 Redis 平台目录热缓存 `ls:sys:catalog:*`。

2. **`subscriptions` 表变更（多租户业务表）**：
   - 新增列：`has_ever_subscribed_formal BOOLEAN NOT NULL DEFAULT FALSE`（中文注释：`是否曾开通或支付过正式主套餐（LITE/PRO/ENTERPRISE），一经置 true 永不回退，用于首月特惠防套利`）。
   - 新增列：`current_period_paid_micros BIGINT`（中文注释：`当前计费周期生效订单实际实付金额（微元），用于途中升档残值按实付折算，兼容首月特惠与大客户合同价`）。
   - 存量数据幂等迁移：
     - `UPDATE subscriptions SET plan_code = 'LITE' WHERE plan_code = 'STARTER';`
     - `UPDATE subscriptions SET plan_code = 'PRO' WHERE plan_code IN ('GROWTH', 'FLAGSHIP');`
     - `UPDATE subscriptions SET pending_plan_code = 'LITE' WHERE pending_plan_code = 'STARTER';`
     - `UPDATE subscriptions SET pending_plan_code = 'PRO' WHERE pending_plan_code IN ('GROWTH', 'FLAGSHIP');`
     - `UPDATE subscriptions SET has_ever_subscribed_formal = TRUE WHERE plan_code IN ('LITE', 'PRO', 'ENTERPRISE') OR status IN ('ACTIVE', 'PENDING_DOWNGRADE', 'GRACE_PERIOD');`
     - 同步清洗 `tenants.entitlements_snapshot` JSONB 中的 `planCode`（`STARTER -> LITE`、`GROWTH/FLAGSHIP -> PRO`）并将 `maxStorageGb` 键迁移为 `freeStorageGb`。

3. **删除 `subscription_addons` 表**：
   - `DROP TABLE IF EXISTS subscription_addons;`
   - 同步从 `packages/db/src/schema/billing.ts`、`packages/db/src/repositories/subscription.repository.ts` 及 `packages/db/src/index.ts` 移除所有 `subscriptionAddons` 导出。

4. **新增 `subscription_credit_carryovers` 表（984 专属，多租户隔离）**：

| 列名 | 类型 | 约束 | 中文注释 |
|---|---|---|---|
| `id` | `TEXT` | `PRIMARY KEY` | 结转处理记录主键 Branded ID（`scr_` 前缀） |
| `tenant_id` | `TEXT` | `NOT NULL` | 所属租户 ID（逻辑外键，RLS 隔离键） |
| `source_bucket_id` | `TEXT` | `NOT NULL` | 来源原始月赠积分桶 ID（逻辑外键，与 `tenant_id` 复合唯一） |
| `source_order_id` | `TEXT` | `NOT NULL` | 来源订单 ID 或人工开通单号（用于退款联动追溯） |
| `expired_points` | `BIGINT` | `NOT NULL` | 原桶到期核销时的真实未用过期点数（取自 995 不可变 `EXPIRE` 流水） |
| `carryover_rate_bps` | `INTEGER` | `NOT NULL` | 结转时刻应用的结转比例基点（如 `5000` 表示 50%） |
| `carryover_points` | `BIGINT` | `NOT NULL` | 本次实际结转发放点数（`SKIPPED` 时为 `0`） |
| `status` | `TEXT` | `NOT NULL` | 处理状态：`GRANTED`-已发放结转桶, `SKIPPED`-不满足条件已跳过 |
| `skip_reason` | `TEXT` | `NULL` | 跳过原因（如 `EXPIRED_ZERO` / `CARRYOVER_ZERO` / `SUBSCRIPTION_INELIGIBLE`） |
| `carryover_bucket_id` | `TEXT` | `NULL` | 995 新建结转积分桶 ID（逻辑外键，`GRANTED` 时填充） |
| `credit_ledger_id` | `TEXT` | `NULL` | 995 结转入账流水 ID（逻辑外键，`GRANTED` 时填充） |
| `processed_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 结转处理完成时刻（UTC） |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 创建时间（UTC） |

- **索引**：
  - `UNIQUE INDEX uq_sub_carryover_tenant_source_bucket ON subscription_credit_carryovers (tenant_id, source_bucket_id)`（每原桶严格最多评估一次）
  - `INDEX idx_sub_carryover_tenant_time ON subscription_credit_carryovers (tenant_id, processed_at)`
- **RLS 策略**：启用 `ENABLE + FORCE ROW LEVEL SECURITY`，复用 `0003` / `0010` 标准的 `app.is_platform_admin` / `app.tenant_id` 策略。

5. **`credit_buckets` 表通用索引补充（`DR-03`）**：
   - 新增业务无关局部复合索引：`CREATE INDEX IF NOT EXISTS idx_credit_buckets_source_expires ON credit_buckets (source_domain, source_type, expires_at) WHERE expires_at IS NOT NULL;`（支撑 995 `listExpiredBucketsBySourcePlatform` 在桶被惰性过期改为 `EXPIRED` 后仍可高效索引扫描，避免全表扫历史桶）。

6. **`telecom_ledger` 表**：原样保留，不修改结构，与 `credit_ledger` 保持 100% 物理隔离（BR-12）。

#### 2.1.2 数据流设计

##### A. 50% 单周期结转防竞态主链路（AC-05）

```mermaid
sequenceDiagram
    participant Job as 984 runCreditCarryoverJob(now)
    participant CQuery as 995 CreditQueryPort
    participant CService as 995 CreditService
    participant SubDB as 984 SubscriptionStore (PG)

    Job->>CQuery: 1. listExpiredBucketsForSourceDomainPlatform<br/>(sourceDomain='subscription', sourceType='PLAN_MONTHLY_GRANT', expiredBefore=now)
    CQuery-->>Job: 返回到期原始月赠桶列表（含 ACTIVE 未核销 与 EXPIRED 已核销）
    loop 按租户分组处理（单租户故障隔离）
        Job->>SubDB: 2. 查该租户已处理 source_bucket_id 集合，过滤未处理候选桶
        opt 存在 status='ACTIVE' 的到期候选桶
            Job->>CService: 3. expireTenantBuckets(tenantId, traceId, now)<br/>原子核销到期桶并写不可变 EXPIRE 流水
        end
        Job->>CQuery: 4. 复读候选桶对应的不可变 EXPIRE 流水<br/>idempotency_key='sys:expire:{bucketId}' -> expiredPoints
        Job->>SubDB: 5. 开启租户事务：FOR UPDATE 锁 subscriptions
        alt sub.status 非 ACTIVE/PENDING_DOWNGRADE 或 expiredPoints <= 0
            Job->>SubDB: 写 subscription_credit_carryovers(status='SKIPPED')
        else 满足结转条件
            Job->>Job: carryover = floor(expiredPoints * carryoverRateBps / 10000)
            alt carryover <= 0
                Job->>SubDB: 写 subscription_credit_carryovers(status='SKIPPED', reason='CARRYOVER_ZERO')
            else carryover > 0
                Job->>CService: 6. grantCredits(tx, idempotencyKey='carryover:{bucketId}',<br/>sourceType='PLAN_MONTHLY_CARRYOVER', sourceRefId=bucket.sourceRefId,<br/>priority=2, expiresAt=bucket.expiresAt + 30d - 1s,<br/>meta={ isCarryover: true, sourceBucketId: bucket.id })
                Job->>SubDB: 7. 写 subscription_credit_carryovers(status='GRANTED')
            end
        end
        Job->>CService: 8. 事务提交后执行 afterCommit 刷新 Redis 可用余额
    end
```

**竞态与不变量证明**：
- **无论 995 惰性过期是否抢先执行**：若 995 在结转任务之前已通过 `lazyExpireBuckets` 或 `bucketExpirySweepJob` 将原桶核销，桶状态已变为 `EXPIRED` 且 `credit_ledger` 中已存在唯一不可变记录 `idempotency_key = 'sys:expire:{bucketId}'`，`abs(deltaPoints)` 即为精确的到期未用余量；若 995 尚未核销，步骤 3 先行触发核销后再读流水。两种时序结果 100% 等价。
- **二次滚存免疫**：步骤 1 只扫描 `sourceType = 'PLAN_MONTHLY_GRANT'` 且 `COALESCE(meta->>'isCarryover', 'false') <> 'true'` 的原始月赠桶；结转桶固定写 `sourceType = 'PLAN_MONTHLY_CARRYOVER'` 与 `meta.isCarryover = true`，天然绝不进入扫描集合。
- **优先消耗**：原桶到期时刻为 `T`，下月新发月赠桶到期时刻为 `T + 1 个自然月`（通常 28~31 天，若按 `addCalendarMonths(T, 1)` 计算可能为 28 天；为严格保证 2 月等短月场景下结转桶也优先于新月赠桶消耗，结转桶有效期取 `min(bucket.expiresAt + 30 天, addCalendarMonths(bucket.expiresAt, 1)) - 1 秒`，确保同 `priority = 2` 下 `expires_at ASC` 恒严格早于当月新发月赠桶！）。
- **退款连带回收**：结转桶继承 `sourceRefId = bucket.sourceRefId`（原订单 ID）且 `refundable = true`，当原单执行 `STANDARD_REVOKE` 退款调用 995 `revokeBySource(sourceDomain='subscription', sourceRefId=orderId)` 时，995 自动将原月赠桶与衍生未用结转桶一并回收。

##### B. `LITE` 首月特惠 ¥99 与升档防套利数据流（AC-03）

1. **报价阶段（`buildPurchaseQuote`）**：
   - 若 `sku.skuType === 'PLAN'` 且 `cycle === 'MONTHLY'` 且 `sku.cycleDiscounts.firstMonthPromoPriceMicros !== undefined`：
     - 并行检查 `sub?.hasEverSubscribedFormal !== true` 且 `!await orderQueryPort.hasPaidOrder(tenantId, { bizDomain: 'subscription', bizTypes: ['PLAN_PURCHASE', 'PLAN_UPGRADE', 'PLAN_RENEWAL'], paymentStatuses: ['PAID', 'PARTIAL_REFUNDED', 'REFUNDED'], fulfillmentStatuses: [] })`（显式传 `fulfillmentStatuses: []` 避免 994 默认过滤 `SUCCEEDED` 漏判人工解决或冲突单，`DR-04`）。
     - 满足则 `isFirstMonthPromo = true`，`listAmountMicros = sku.basePriceMicros`（¥199），`payAmountMicros = firstMonthPromoPriceMicros`（¥99），`discountAmountMicros = 100_000_000`，并写入 `bizSnapshot.isFirstMonthPromo = true`。
2. **建单防刷阶段（`createPurchaseOrder`）**：
   - 若 `q.isFirstMonthPromo === true`，查询 `orderQueryPort.listOrdersByBizRef(tenantId, 'subscription', sku.skuCode, { bizTypes: ['PLAN_PURCHASE'], paymentStatuses: ['UNPAID'] })`；
   - 若存在任意 `UNPAID` 首月特惠订单且 `order.idempotencyKey !== input.idempotencyKey`，直接抛出 `409 SUBSCRIPTION_PROMO_ORDER_EXISTS`（避免 994 `exclusiveGroup` 静默关旧单绕过拦截）。
3. **履约二次校验阶段（`applyFulfillmentInTx`）**：
   - `FOR UPDATE` 锁 `subscriptions` 行后，若 `snapshot.isFirstMonthPromo === true && sub.hasEverSubscribedFormal === true`，抛出 `OrderSnapshotConflictError` 转 994 `CONFLICT` 人工处置。
   - 履约成功时写入 `hasEverSubscribedFormal = true`、`currentPeriodPaidMicros = planLine.payAmountMicros`（¥99）。
4. **升档补差阶段（`buildUpgradeQuote`）**：
   - 将 `actualCurrentPeriodPaidMicros: sub.currentPeriodPaidMicros` 传入 `calculateSubscriptionUpgradeQuote`，旧套餐未用残值按 `floor(actualPaid * remainingPeriodDays / totalPeriodDays)` 折算（同周期升档 `PRO` 与同档短升长转 `LITE` 季/年付均统一生效）。
5. **退款回滚阶段（`onOrderRefunded`）**：
   - 全额撤销首月特惠订单时，订阅状态回退但**绝不重置 `hasEverSubscribedFormal`**，确保退款后不可再享 ¥99 特惠（BR-04）。

#### 2.1.3 接口与契约变更

##### 1. 共享枚举与错误码（`packages/shared`）

- `PLAN_CODES`：`['TRIAL', 'LITE', 'PRO', 'ENTERPRISE'] as const`；`PLAN_CODE_RANKS`：`{ TRIAL: 0, LITE: 1, PRO: 2, ENTERPRISE: 3 }`。
- 新增 `CATALOG_PURCHASE_CHANNELS`：`['SELF_SERVE', 'CONTACT_SALES'] as const`、`CatalogPurchaseChannelSchema`、`CatalogPurchaseChannel`。
- `CATALOG_SKU_TYPES`：`['PLAN', 'TRIAL_PACK', 'CREDIT_PACK'] as const`（移除 `'ADDON'`）。
- `SUBSCRIPTION_ORDER_BIZ_TYPES`：`['TRIAL_PACK_PURCHASE', 'PLAN_PURCHASE', 'PLAN_UPGRADE', 'PLAN_RENEWAL', 'CREDIT_PACK_PURCHASE'] as const`（移除 `'ADDON_PURCHASE'`）。
- `SUBSCRIPTION_LIFECYCLE_JOBS`：`['monthly_grant', 'credit_carryover', 'downgrade_switch', 'lifecycle_expiry'] as const`（新增 `'credit_carryover'`）。
- 删除 `SUBSCRIPTION_ADDON_STATUSES`、`SubscriptionAddonId`、`SubscriptionAddonIdSchema`、`IdFactory.subscriptionAddon`。
- 新增 `SubscriptionCreditCarryoverId`（前缀 `scr_`）及 `IdFactory.subscriptionCreditCarryover()`。
- 新增业务错误码（沿用 `AppError.of`）：
  - `CATALOG_CONTACT_SALES_ONLY`（HTTP 403）：大客户联系销售专属套餐禁止商家端自助报价/新购/升档/续费/降级。
  - `SUBSCRIPTION_PROMO_ORDER_EXISTS`（HTTP 409）：已存在待支付首月特惠订单，禁止并发重复建单。

##### 2. 路由与 DTO 变更（`apps/api`）

| 路由 / 契约 | 域 | 变更类型 | 变更摘要 |
|---|---|---|---|
| `GET /api/v1/merchant/catalog/skus` & `/:skuCode` | 商家端 | 修改 | `PublicCatalogSkuDto` 新增 `purchaseChannel`，`basePriceMicros` 改为 `number \| null`；`CONTACT_SALES` SKU 强制返回 `basePriceMicros: null` 与 `cycleDiscounts: {}` |
| `POST /api/v1/merchant/catalog/quote` | 商家端 | 修改 | 移除 `ADDON_COTERMINATION` 分支；目标 SKU 为 `CONTACT_SALES` 时返回 `403 CATALOG_CONTACT_SALES_ONLY` |
| `POST /api/v1/merchant/subscriptions/quotes/addon` | 商家端 | **删除** | 彻底移除 Add-on 报价路由 |
| `POST /api/v1/merchant/subscriptions/orders/addon` | 商家端 | **删除** | 彻底移除 Add-on 建单路由 |
| `POST /api/v1/merchant/subscriptions/quotes/purchase` & `/orders/purchase` | 商家端 | 修改 | 支持 `LITE` 首月特惠 ¥99（输出 `isFirstMonthPromo`）、并发特惠单拦截、`CREDIT_PACK` 按租户 `creditPackDiscountBps` 折算、`CONTACT_SALES` 拒绝 |
| `POST /api/v1/merchant/subscriptions/quotes/upgrade` & `/orders/upgrade` | 商家端 | 修改 | 移除 `addonAlignLines`；支持按 `currentPeriodPaidMicros` 实付残值折算；禁止 `ENTERPRISE` 自助升档 |
| `POST /api/v1/merchant/subscriptions/quotes/renewal` & `/orders/renewal` | 商家端 | 修改 | 移除 `retainedAddonIds` 与 `warning` 超额冻结预警；禁止 `ENTERPRISE` 自助续费 |
| `POST /api/v1/merchant/subscriptions/downgrade` | 商家端 | 修改 | 移除 `warning` 超额冻结预警；禁止 `ENTERPRISE` 自助预约降级 |
| `GET /api/v1/merchant/subscriptions/current` & `GET /api/v1/admin/subscriptions/:tenantId` | 双端 | 修改 | 移除 `activeAddons`；`quota` 替换为含 `freeStorageGb / allowTempHire / cloudConcurrencyLimit / creditPackDiscountBps / carryoverRateBps` 的完整权益快照 |
| `POST /api/v1/admin/catalog/skus` & `PATCH /api/v1/admin/catalog/skus/:skuCode` | 管理端 | 修改 | 支持读写 `purchaseChannel` 与 `cycleDiscounts.firstMonthPromoPriceMicros`；管理端完整返回 `PLAN_ENTERPRISE` 的 `basePriceMicros`（内部默认指导价） |
| `POST /api/v1/admin/subscriptions/:tenantId/manual-activate` | 管理端 | 修改 | 移除 `addons`；新增可选 `customContractAmountMicros` 与 `customEntitlementsOverride`（严格 Zod 边界校验） |
| `POST /api/v1/admin/subscriptions/jobs/run` | 管理端 | 修改 | 新增支持 `job: 'credit_carryover'` 手动触发（测试环境支持注入 `now`） |
| `POST /api/v1/admin/subscriptions/refunds/preview` & `/refunds` | 管理端 | 修改 | 移除 `ADDON` 策略分支与 `blockReasons` 门店/子账号超限阻断门禁 |

---

### 2.2 分模块详细设计

#### 2.3.1 商品目录 `CONTACT_SALES` 脱敏与扩展计量规则（985）

- **文件定位**：
  - `packages/shared/src/catalog-pricing.ts`
  - `packages/billing/src/domain/catalog-pricing.ts`、`packages/billing/src/domain/catalog-seed-data.ts`
  - `apps/api/src/modules/catalog-pricing/domain/catalog-pricing.types.ts`、`catalog.service.ts`、`catalog-pricing.store.ts`、`catalog-pricing.seed.ts`
- **脱敏收口**：
  - `toPublicCatalogSkuDto(sku)` 为商家端唯一 DTO 出口：当 `sku.purchaseChannel === 'CONTACT_SALES'` 时，强制覆写 `basePriceMicros: null`、`cycleDiscounts: {}`，并确保 `payload` 内无任何价格数值，满足 NFR-04 递归断言零泄露。
  - `catalog.service.ts` 的 `quotePrice` 在进入算价纯函数前校验所有涉及 SKU 的 `purchaseChannel !== 'CONTACT_SALES'`。
- **7 个预置 SKU 与 7 条计量规则**：
  - `DEFAULT_CATALOG_SKUS` 精确收敛为 `TRIAL_PACK_990`、`PLAN_LITE`、`PLAN_PRO`、`PLAN_ENTERPRISE`、`CREDIT_PACK_100`、`CREDIT_PACK_500`、`CREDIT_PACK_2000`（`payload` 全部使用 `freeStorageGb` 并附带 `allowTempHire`、`cloudConcurrencyLimit`、`creditPackDiscountBps`、`carryoverRateBps`）。
  - `DEFAULT_PRICING_METERS` 保留 4 条（更新 `planDiscountBps` 键为 `TRIAL/LITE/PRO/ENTERPRISE`），新增 `kb.ingest`（2 点/页）、`storage.overage`（10 点/GB·天）、`agent.temp_hire`（20 点/次）。

#### 2.3.2 首月特惠 ¥99 与防套利升档设计（984）

- **文件定位**：
  - `packages/billing/src/domain/subscription-pricing.ts`
  - `apps/api/src/modules/subscription/subscription-order.service.ts`、`subscription-fulfillment.service.ts`、`subscription-refund.service.ts`
- **关键细节**：
  - `calculateSubscriptionUpgradeQuote` 新增 `actualCurrentPeriodPaidMicros?: number | null` 参数；优先使用该值作为 `oldCyclePrice` 折算残值，缺省才回退 `calculateSkuCycleQuote(fromSku, currentCycle).payAmountMicros`（BR-05）。
  - **`current_period_paid_micros` 全路径状态维护契约（`DR-02`）**：
    - `PLAN_PURCHASE` / `MANUAL_ACTIVATE`：`= planLine.payAmountMicros`（首月特惠为 `99_000_000`，大客户为 `customContractAmountMicros`）；
    - `PLAN_UPGRADE (SAME_CYCLE)`：`= (sub.currentPeriodPaidMicros ?? oldCyclePrice) + planLine.payAmountMicros`；
    - `PLAN_UPGRADE (SHORT_TO_LONG)`：`= oldResidualMicros + planLine.payAmountMicros`（等价新长周期实付）；
    - `PLAN_RENEWAL (isAdvanceRenewal = false)`：`= planLine.payAmountMicros`；
    - `PLAN_RENEWAL (isAdvanceRenewal = true)`：同档提前续费叠加 `= (sub.currentPeriodPaidMicros ?? oldCyclePrice) + planLine.payAmountMicros`（与顺延后的 `currentPeriodEnd` 总周期一致）；提前续费低配（`PENDING_DOWNGRADE`）时当期 `current_period_paid_micros` 保持不变，将新实付写入 `pending_plan_snapshot.pendingPeriodPaidMicros`，待 `runDowngradeSwitchJob` 切换生效日写入 `current_period_paid_micros`；
    - **退款回滚还原**：`upgradeContext.previousSnapshot` 与 `renewalContext` 同步记录 `previousPeriodPaidMicros: number | null`，发生 `STANDARD_REVOKE` 退款时精准还原 `subscriptions.current_period_paid_micros`。
  - `buildPurchaseQuote` 中 `isFirstMonthPromo` 判定严格排除 `TRIAL_PACK_PURCHASE`（买过 ¥9.9 体验包的新商家仍可享首月 ¥99），但包含所有历史 `PAID / PARTIAL_REFUNDED / REFUNDED` 正式主套餐订单（`fulfillmentStatuses: []`）及 `hasEverSubscribedFormal === true` 的人工开通记录（BR-03、BR-04）。
  - `buildUpgradeQuote` 中当 `sub.planCode === 'LITE'` 且 `targetCycle` 为 `QUARTERLY` 或 `YEARLY`（同档短升长）时，同样传入 `actualCurrentPeriodPaidMicros`，确保首月 ¥99 租户同档转季/年付时旧残值严格按 ¥99 折算。

#### 2.3.3 加油包档位折扣与人工定制覆写（984）

- **文件定位**：
  - `packages/billing/src/domain/catalog-pricing.ts`（新增 `calculateCreditPackQuote`）
  - `apps/api/src/modules/subscription/subscription-order.service.ts`、`subscription-manual.service.ts`、`entitlement-sync.service.ts`
- **关键细节**：
  - `calculateCreditPackQuote(sku, quantity, creditPackDiscountBps)` 使用 BigInt 单次向上取整：`(basePriceMicros * quantity * discountBps + 9_999n) / 10_000n`，并按折后实付计算 `effectiveUnitValueMicros = floor(payAmount / totalPoints)`，确保 995 递延收入与退款折算口径 100% 精确。
  - `manualActivate`（FR-CHG-04）合并 `customEntitlementsOverride` 到 `line.quotaSnapshot`，写入 `subscriptions.plan_snapshot` 并通过 `entitlementSync.syncInTx` 原子刷新 `tenants.entitlements_snapshot`；若传入 `customContractAmountMicros`，将其固化为 `payAmountMicros` 与 `subscriptions.current_period_paid_micros`，供后续升档/续约与真实价格核算使用。

#### 2.3.4 月赠 50% 单周期结转与防竞态设计（984 + 995）

- **文件定位**：
  - 995 窄扩展：`packages/db/src/repositories/credit.repository.ts`、`apps/api/src/modules/credit/credit.store.ts`、`credit-query.port.ts`、`credit-reconcile.service.ts`（`expireTenantBuckets` 增加可选 `now?: Date`）
  - 984 实现：`packages/db/src/schema/billing.ts`、`packages/db/src/repositories/subscription.repository.ts`、`apps/api/src/modules/subscription/subscription.store.ts`、`subscription-lifecycle.jobs.ts`、`admin-subscription.routes.ts`
- **关键细节**：
  - 995 `CreditQueryPort` 新增两个通用、业务无关只读方法：
    1. `listExpiredBucketsBySourcePlatform(filter: { sourceDomain: string; sourceType: string; expiredBefore: Date; expiredAfter: Date; excludeMetaFlag?: string; limit: number })`：命中 `idx_credit_buckets_source_expires` 局部索引，跨租户扫描窗口 `[expiredAfter, expiredBefore]`（默认 `expiredAfter = addDays(now, -35)` 防全表扫陈年旧桶，`DR-03`）内的到期桶（`status IN ('ACTIVE', 'EXPIRED')`），排除 `meta->>'isCarryover' = 'true'`。
    2. `findExpiredBucketLedgerPoints(tenantId: TenantId, bucketIds: readonly BucketId[])`：按 `idempotency_key IN ('sys:expire:...')` 读取不可变 `EXPIRE` 流水中的 `abs(deltaPoints)`（严格按 `tenantId` 过滤）。
  - 995 `GrantCreditsInput` 与 `expireTenantBuckets` 均支持可选 `now?: Date` 参数（缺省取 `new Date()`，`DR-03`），确保 AC-05 注入模拟时间推进至 `T+31d` / `T+62d` 时，入账、惰性过期与 Redis `signedNetAvailable` 刷新 100% 确定性一致。
  - 984 `runCreditCarryoverJob(now)` 使用系统级 Redis 分布式锁 `subscription:job:credit_carryover`（`waitTimeoutMs = 0`），按租户循环隔离异常；单租户内先核销仍 `ACTIVE` 的到期桶，再读不可变 `EXPIRE` 流水，最后在 `runInTenantTx` 中按统一锁序 `subscriptions (FOR UPDATE) -> subscription_credit_carryovers -> credit_accounts` 原子写入结转桶与结转记录，事务提交后执行 `afterCommit` 刷新 Redis。
  - 结转桶有效期计算：`const thirtyDaysLater = addDays(bucket.expiresAt, 30); const nextCalMonth = addCalendarMonths(bucket.expiresAt, 1); const carryoverExpiresAt = new Date(Math.min(thirtyDaysLater.getTime(), nextCalMonth.getTime()) - 1_000);` —— 兼顾 30 天与 2 月短月场景，恒严格早于新月赠桶 1 秒优先消耗。

#### 2.3.5 零 Add-on、软上限文案与降级无损清理（984 + 996 + 权益快照）

- **文件定位**：
  - `packages/billing/src/domain/plans.ts`、`quota.ts`、`refund-policy.ts`
  - `apps/api/src/modules/store/store.store.ts`、`store-query.port.ts`、`packages/db/src/repositories/store.repository.ts`
  - `apps/api/src/modules/team/team-invite.store.ts`、`team-member.store.ts`、`team-query.port.ts`、`packages/db/src/repositories/user.repository.ts`
  - `apps/api/src/modules/subscription/*`
- **关键细节**：
  - `PLAN_CATALOG` 防滥用软上限严格对齐 PRD 第 8 节：`TRIAL(3/10/2/10)`、`LITE(50/200/20/100)`、`PRO(50/200/20/100)`、`ENTERPRISE(200/1000/100/500)`。
  - 996 门店创建/解冻、子账号直建/审批/启用超限错误文案统一改为：`已达系统防滥用上限，如需扩容请联系客服`。
  - `runDowngradeSwitchJob`、`runLifecycleExpiryJob`、`subscription-fulfillment.service.ts`、`subscription-refund.service.ts` 彻底移除门店冻结、子账号禁用与踢会话逻辑；删除 `StoreSubscriptionPort.freezeExcessStoresDesc` 与 `TeamSubscriptionPort.disableExcessSubAccountsDesc` 及其底层 repository 方法。
  - `TenantEntitlementsSnapshot` 将 `maxStorageGb` 统一重命名为 `freeStorageGb`，新增 `allowTempHire`、`cloudConcurrencyLimit`、`creditPackDiscountBps`、`carryoverRateBps`；新增零 I/O 纯函数 `checkAgentAccess(entitlements, agentCode)`。

#### 2.3.6 全局文档压实与前端枚举同步

- **全局文档（FR-07 / AC-08）**：
  - 压实 `docs/subscription-billing-design.md`：补齐 `ENTERPRISE` 内部指导价与人工定制说明；彻底清洗 `UNVERIFIED -> KYB_TRIAL`、`认证礼包` 等 KYB 耦合旧表述为 `INACTIVE -> TRIAL`（100% 正交）；将 `pricing_rate_cards` 替换为 `pricing_meters` / `catalog_skus`。
  - 同步清理 `docs/phase1-engineering-architecture.md`、`docs/system-technical-architecture.md` 中的旧四档枚举名与 Add-on 描述。
- **前端最小枚举同步**：
  - 仅更新 `apps/web-merchant` 与 `apps/web-admin` 中既有测试/会话文件里引用的 `STARTER` / `GROWTH` / `FLAGSHIP` / `maxStorageGb`，保持 `pnpm typecheck` 与单测 100% 通过。

---

### 2.4 供评审的代码设计（for review check）

由于本次变更横跨 4 个包/应用且包含关键领域算价、状态不变量、结转防竞态及迁移 SQL，完整的代码骨架、接口签名与审查清单已拆至同目录代码附录：[CODE_DESIGN.md](CODE_DESIGN.md)。主文评审重点索引如下：

| 审查模块 | 评审重点 | 代码附录定位 |
|---|---|---|
| **共享契约（`packages/shared`）** | `PlanCode` v2、`CatalogPurchaseChannel`、移除 Add-on、`CustomEntitlementsOverrideSchema` 边界 | [CODE_DESIGN.md §1](CODE_DESIGN.md#1-共享契约packagesshared) |
| **计费纯函数（`packages/billing`）** | `PLAN_CATALOG` v2、`checkAgentAccess`、`calculateCreditPackQuote`（BigInt ceil）、`actualCurrentPeriodPaidMicros` 升档残值、无阻断退款策略 | [CODE_DESIGN.md §2](CODE_DESIGN.md#2-计费领域纯函数packagesbilling) |
| **数据库迁移（`packages/db`）** | `0011_commercial_model_v2.sql` 幂等迁移、`subscription_credit_carryovers` DDL + RLS + 中文注释 | [CODE_DESIGN.md §3](CODE_DESIGN.md#3-数据库-schema-与幂等迁移packagesdb) |
| **目录脱敏与订阅核心（`apps/api`）** | `toPublicCatalogSkuDto` 脱敏、首月 ¥99 并发防刷与履约二次校验、`runCreditCarryoverJob` 防 995 竞态主流程、`manualActivate` 定制覆写 | [CODE_DESIGN.md §4](CODE_DESIGN.md#4-api-用例编排与防竞态核心逻辑appsapi) |

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **995 惰性过期抢先执行导致 50% 结转读到 `remainingPoints = 0`** | 商家当月未用积分丢失 50% 结转，引发客诉 | 结转基数唯一信任 `credit_ledger` 中 `idempotency_key = 'sys:expire:{bucketId}'` 的不可变 `EXPIRE` 流水 `abs(deltaPoints)`；若桶仍 `ACTIVE` 先触发 `expireTenantBuckets` 再读流水 | AC-05 真库集成测试：显式先跑 995 过期清扫再跑 984 结转任务，断言精确发放 `floor(5001 * 50%) = 2500` |
| **高并发下同时发起两笔 `LITE` 首月特惠 ¥99 下单** | 可能创建两笔特惠单或绕过首购限制 | 1）建单前查 `UNPAID` 特惠单直接 `409` 拦截；2）履约时 `FOR UPDATE` 锁 `subscriptions` 二次校验 `hasEverSubscribedFormal`，冲突抛 `OrderSnapshotConflictError` 转 994 `CONFLICT` | AC-03 集成测试覆盖并发建单拦截 + 履约二次冲突转 `CONFLICT` |
| **`PLAN_ENTERPRISE` 内部指导价在商家端任意接口泄露** | 商业定价敏感信息暴露给客户 | `toPublicCatalogSkuDto` 统一置 `basePriceMicros: null` 与 `cycleDiscounts: {}`；商家端 `/catalog/quote` 与 `/subscriptions/*` 全部校验 `purchaseChannel !== 'CONTACT_SALES'` | AC-02 集成测试对商家端 HTTP 响应 JSON 做递归字符串断言不含 `1999000000` |
| **2 月短月场景下结转桶 30 天晚于新月赠桶到期** | 结转桶晚于新月赠桶导致未优先消耗 | 结转桶有效期取 `min(expiresAt + 30d, addCalendarMonths(expiresAt, 1)) - 1s`，恒严格早于下月新桶 1 秒 | 单元测试覆盖 1 月 31 日/2 月 1 日边界 + AC-05 集成测试断言优先扣结转桶 |
| **存量库存在旧枚举 `STARTER/GROWTH/FLAGSHIP` 或旧 `ADDON` SKU 导致迁移/Seed 失败** | 部署中断或目录出现脏 SKU | `0011` 迁移脚本采用幂等 `UPDATE` / `DELETE` / `ADD COLUMN IF NOT EXISTS` / `DROP TABLE IF EXISTS`，与 985 幂等 Seed 配合可重复执行 | AC-01 本地真实 PG 构造旧数据执行迁移 + 重复 Seed 2 次回归验证 |

---

## 4. 兼容性考量

| 受影响端/模块 | 是否兼容及依据 | Breaking Change 说明 | 配套发版顺序 |
|---|---|---|---|
| `packages/shared` / `packages/billing` / `packages/db` | 同仓 Monorepo 同步构建升级 | 彻底移除 `STARTER/GROWTH/FLAGSHIP`、`ADDON`、`ADDON_PURCHASE`、`maxStorageGb`、`subscription_addons` | 同 PR 全仓原子更新 |
| `apps/web-merchant` & `apps/web-admin` | 需同步替换既有枚举引用与单测 | 商业模式 v2 完整 UI 归属 983；本次仅做编译与既有单测最小同步 | 本次 PR 同步完成 |
| 本地/测试 PostgreSQL 数据库 | 需先执行迁移 `0011` 再跑 Seed | 存量 `STARTER -> LITE`、`GROWTH/FLAGSHIP -> PRO`、同步更新 `TRIAL_PACK_990` 与 `CREDIT_PACK_*`、`DROP TABLE subscription_addons` | 迁移 `0011` → 清理 Redis `ls:sys:catalog:*` → 985 Seed → 启动 API |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T-01：共享契约重构** | `packages/shared`（D-04, D-05, D-06） | 修改：`enums.ts`、`ids.ts`、`catalog-pricing.ts`、`subscription.ts`、`shared.test.ts` | 无 | `PlanCode` v2、`CatalogPurchaseChannel`、移除 Add-on、新增 `CustomEntitlementsOverrideSchema` 与 `credit_carryover`；`packages/shared` 单测通过 |
| **T-02：计费领域纯函数重构** | `packages/billing`（D-02, D-05, D-06） | 修改：`plans.ts`、`quota.ts`、`catalog-pricing.ts`、`subscription-pricing.ts`、`refund-policy.ts`、`catalog-seed-data.ts`、`index.ts` 及全部 `*.test.ts` | T-01 | 完成 `PLAN_CATALOG` v2、`freeStorageGb`、`checkAgentAccess`、`calculateCreditPackQuote`、实付残值折算、7 SKU + 7 计量规则；`packages/billing` 单测 100% 通过 |
| **T-03：DB Schema 与幂等迁移 0011** | `packages/db`（D-01, D-02, D-04, D-06） | 新增：`migrations/0011_commercial_model_v2.sql`；修改：`schema/billing.ts`、`schema/catalog-pricing.ts`、`repositories/subscription.repository.ts`、`repositories/catalog-pricing.repository.ts`、`repositories/credit.repository.ts`、`repositories/store.repository.ts`、`repositories/user.repository.ts`、`repositories/auth.repository.ts`、`index.ts` | T-01, T-02 | 真实 PG 空库与旧数据存量库重复执行迁移 + Seed 均幂等通过（AC-01, NFR-02） |
| **T-04：985 目录脱敏与 995 窄查询扩展** | `apps/api`（D-01, D-04） | 修改：`modules/catalog-pricing/*`、`modules/credit/credit.store.ts`、`credit-query.port.ts`、`credit-reconcile.service.ts`、`credit-helpers.ts` | T-03 | `CONTACT_SALES` 商家端脱敏与禁试算（AC-02, NFR-04）；995 过期桶查询与 `expireTenantBuckets(now)` 就绪 |
| **T-05：984 订阅核心重构与 50% 结转守护任务** | `apps/api`（D-01 ~ D-06） | 修改：`modules/subscription/*`（含 `subscription-order.service.ts`、`subscription-fulfillment.service.ts`、`subscription-manual.service.ts`、`subscription-refund.service.ts`、`subscription-lifecycle.jobs.ts`、`entitlement-sync.service.ts`、`subscription.store.ts`、双端路由与类型） | T-04 | 覆盖首月 ¥99 防刷防套利（AC-03）、加油包 85 折（AC-04）、50% 单周期结转防竞态与退款连带回收（AC-05）、`ENTERPRISE` 人工定制覆写（AC-02）、降级无损（AC-06） |
| **T-06：996 软上限文案更新与冻结清理 + 前端最小同步** | `apps/api`, `apps/web-*`（D-06） | 修改：`modules/store/*`、`modules/team/*`、`apps/web-merchant/src/*`、`apps/web-admin/src/*` | T-05 | 996 超限文案更新为防滥用提示、无冻结死代码；全仓 `pnpm typecheck` 与单测通过 |
| **T-07：全链路真库集成测试与全局文档压实** | `apps/api`, `docs`（FR-07） | 修改：`catalog-pricing.pg-redis.integration.test.ts`、`subscription.pg-redis.integration.test.ts`、`test/*.http.test.ts`、`docs/subscription-billing-design.md`、`docs/phase1-engineering-architecture.md`、`docs/system-technical-architecture.md` | T-06 | AC-01 ~ AC-08 全部通过，静态检索旧符号归零 |

---

## 业务测试缺口说明

本方案新增了以下高风险核心链路，需在进入实现验证阶段或调用 `my-create-test-plan` 时确保业务验收覆盖：
1. **995 惰性过期抢先执行 vs 984 结转守护任务竞态场景**（含 `ACTIVE`、`GRACE_PERIOD`、二次结转免疫及原单 `STANDARD_REVOKE` 连带回收结转桶）；
2. **`PLAN_ENTERPRISE` 内部指导价在商家端所有公开/登录接口的递归防泄露断言**及在期大客户自助购买加油包享定制折扣；
3. **`LITE` 首月特惠 ¥99 并发建单阻断、同周期升 `PRO` / 同档短升长转 `LITE` 年付及提前续费后再升档的实付残值折算、全额退款后不恢复特惠资格**；
4. **存量旧 985/984 数据库执行迁移 `0011` + Seed 后，验证 `TRIAL_PACK_990` 软上限已同步为 `3/10/2/10` 且 `freeStorageGb = 2`**。
