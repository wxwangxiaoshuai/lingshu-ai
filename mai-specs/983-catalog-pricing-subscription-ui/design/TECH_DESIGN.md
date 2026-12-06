# 商品目录、计价引擎与订阅中心双端前端工作台 技术方案

> Feature：983 | 有效需求来源：[PRD.md](../spec/PRD.md)（v2.2，承接 982 商业模式 v2 底座 + 订阅中心/收银台深度精装修） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main` @ `1e5bbdd` | 状态：待评审

[返回需求简报](../BRIEF.md) | [产品需求规格（PRD）](../spec/PRD.md) | [双端交互原型](../spec/prototype/index.html)

## 需求依据与验收

本方案严格承接 [PRD.md](../spec/PRD.md)（v2.2）定义的全部 15 项新增需求（FR-01~FR-15）、4 项既有页面变更（FR-C01~FR-C04）、9 项业务规则（BR-01~BR-09）、3 项非功能门禁（NFR-01~NFR-03）及 8 项验收标准（AC-01~AC-08）。

- **必做闭环**：
  1. `packages/shared`：下沉 11 个 AI 员工编码 → 中文显示名/职责 SSOT 映射，及 983 双端订阅/商品目录/计价前端共享只读响应类型（避免 `apps/*` 重复手写）。
  2. `packages/ui`：最小增量扩展——① `packages/ui/src/banner.tsx` 的 `TopBanner` 新增 `'info'` 色阶与可选 `onDismiss` 关闭能力；② `packages/ui/src/cashier.tsx` 新增 `CashierBenefitStrip` 与 `CashierSuccessView`，并同步登记画廊 `registry.ts` 与补齐单测。
  3. `apps/api` + `packages/db`（仅轻量只读查询扩展 + 1 行快照审计标记，零状态机与计费算法改动）：① `subscription-manual.service.ts` 在存在 `customEntitlementsOverride`（非空）或 `customContractAmountMicros` 时向 `mergedQuotaSnapshot` 写入只读标记 `_isCustomOverride: true`；② `CurrentSubscriptionView` 直接透出 `enabledAgents`、`monthlyGrantPoints`、`hasEverSubscribedFormal`，管理端 `AdminSubscriptionDetailView` 额外透出 `isCustomOverride`（读取 `Boolean(sub?.planSnapshot?._isCustomOverride)`）、`currentPeriodPaidMicros`、`creditSchedules` 与 `refundRecords`；③ `packages/db/src/repositories/catalog-pricing.repository.ts` 及对应管理端路由为 SKU 与计量规则列表追加可选 `keyword` 模糊搜索。
  4. `apps/web-merchant`：`/settings/billing` 顶部融合去 ERP 化的「AI 增长小队与权益卡」，下方保留 991 双账本并增强积分桶 50% 结转标识；实现默认月付 + 年付 8 折引导的定价选购、途中升档补差、主套餐续费、加油包折扣、无损预约降级、大客户专属顾问联系弹窗，直连并精装升级 992 `OrderCashierModal`（FR-C04）；全局 `MerchantAppShell` 集成订阅态 `TopBanner`（优先级次于平台风控冻结，且区分体验冻结 vs 正式冻结）。
  5. `apps/web-admin`：激活 `/billing` 双 Tab 工作台（3 类 SKU + 版本历史、7 条计量规则 + 改价前毛利试算 + 4 类受控守护任务）；`/tenants`（`TenantsPage.tsx`）租户详情新增「订阅与权益」Tab 与折叠式大客定制覆写人工开通/延期 Modal；`/orders` 订单详情抽屉原位升级商业退款向导（兼容 `DUPLICATE_PAID` 双付走 994 分流）。
- **明确不做**：不重构 982/984/985 后端写逻辑与状态机；不实现 `telecom_ledger` 充值/话单明细；不建大客户留资线索表；不实现商家端自助退款与发票导出。

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **MVP 最小增量复用优先**：`@lingshu/ui` 已具备全量 L1/L2 组件；本次仅做两处最小增量——① `packages/ui/src/banner.tsx` 扩展 `TopBanner` 支持 `'info'` 色阶与可选 `onDismiss` 关闭能力；② `packages/ui/src/cashier.tsx` 新增 `CashierBenefitStrip`（权益到账摘要条）与 `CashierSuccessView`（成交仪式感回执态），均同步登记画廊 `registry.ts` 并补齐单测，其余全量复用，严格满足 `lingshu-ui-ux` v4 门禁（U1–U5：零紫色、零原生 HTML 表单/按钮、`apps/*` 仅写布局类）。
2. **契约单一事实来源（SSOT）**：AI 员工中文映射、金额微元/元零浮点换算（`yuanStringToMicros` / `microsToYuanString`）与跨端只读 DTO 统一从 `@lingshu/shared` 导出。
3. **单文件 ≤ 300 行、按业务动作内聚拆片**：商家端 `/settings/billing` 与管理端 `/billing` 将不同业务抽屉/弹窗拆分为独立小型组件文件，避免巨型单文件。
4. **严格脱敏与权限防线**：商家端不接触任何内部指导价、进价成本与变更备注；双端所有交易提交前生成唯一 `idempotencyKey` 并加防重 `loading` 锁。
5. **后置可访问性审计必过**：所有新增/改造 TSX 文件纳入 `web-design-guidelines` 离线逐行审计（P0/P1 清零）。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Shared["packages/shared (SSOT)"]
      S1["AI_AGENT_CATALOG<br/>11 位 AI 员工中文映射"]
      S2["subscription.ts / catalog-pricing.ts<br/>Zod Schema + 零浮点 money 工具"]
    end

    subgraph API["apps/api (仅只读查询扩展)"]
      A1["entitlement-sync.service.ts<br/>透出 enabledAgents / monthlyGrantPoints /<br/>hasEverSubscribedFormal / 定制覆写"]
      A2["admin-subscription.routes.ts<br/>追加 creditSchedules & refundRecords"]
      A3["admin-catalog / admin-pricing<br/>追加可选 keyword 模糊检索"]
    end

    subgraph Merchant["apps/web-merchant"]
      M0["MerchantAppShell<br/>TopBanner 分级提醒 + 全局刷新"]
      M1["/settings/billing<br/>SubscriptionOverviewCard + 991 双账本结转增强"]
      M2["业务抽屉与弹窗组<br/>Pricing / Upgrade / Renewal / CreditPack /<br/>Downgrade / EnterpriseAdvisor"]
      M3["复用 992 OrderCashierModal"]
    end

    subgraph Admin["apps/web-admin"]
      AD1["/billing 双 Tab 工作台<br/>CatalogSkuTab + PricingMeterTab + JobsModal"]
      AD2["/tenants 租户详情<br/>AdminTenantSubscriptionPanel + ManualActivateModal"]
      AD3["/orders 详情抽屉<br/>AdminSubscriptionRefundModal (双付分流)"]
    end

    Shared --> API & Merchant & Admin
    M0 & M1 & M2 --> API
    M2 --> M3
    AD1 & AD2 & AD3 --> API
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D-01：商家端全局订阅态管理** | 在现有 `MerchantSessionProvider`（`apps/web-merchant/src/session/merchant-session.tsx`）内轻量挂载 `subscriptionView` 与 `refreshSubscription()`，登录后仅当拥有 `billing.view` 时静默拉取 `GET /subscriptions/current`（403 静默忽略），供 `MerchantAppShell` `TopBanner`、`UserMenu` 摘要卡与 `/settings/billing` 共享，支付成功调用 `refreshSubscription()` 一次性同步全站。 | 代价：Session Provider 增加约 30 行状态；备选：引入全局状态库（过度设计）或在各页重复请求（支付后 TopBanner 不同步）。 | 已确认（MVP 最简共享） | §2.3.2 |
| **D-02：`TopBanner` 风控冻结与商业冻结优先级** | 严格区分 `tenant.isFrozen === true`（平台风控冻结，优先级 1，维持原客服提示不可自助恢复）与 `!tenant.isFrozen && subscription.status === 'FROZEN_READONLY'`（欠费/体验到期冻结，优先级 2，按 `TRIAL`/`LITE,PRO`/`ENTERPRISE` 分流恢复）。 | 代价：需两处字段联合判断；备选：合并判断（会导致风控冻结误弹续费按钮，违反风控约束）。 | 已确认 | §2.3.2 |
| **D-03：商家端抽屉路由参数直达** | 支持 `/settings/billing?action=pricing|renewal|upgrade|credit-pack` 查询参数：点击全站 `TopBanner` 动作按钮时跳转携带对应 `action`，进入页面后自动打开抽屉并 `replaceState` 清除参数，避免刷新重复弹出。 | 代价：极轻量 URL 消费逻辑；备选：通过路由 `location.state` 传递（刷新丢失且不直观）。 | 已确认 | §2.3.2 |
| **D-04：管理端 `ManualActivateModal` 覆写差量提交** | 打开弹窗选择套餐时从当前 SKU 载荷预填表单基线；仅当勾选「自定义合同价与权益覆写」（选 `PLAN_ENTERPRISE` 时自动勾选展开）时，比对表单值与基线值，仅把有改动的字段组装进 `customEntitlementsOverride`，未改不传，避免覆盖默认基线演进。 | 代价：提交前多一次 10 字段浅比对；备选：全量提交覆写（会锁死租户后续随目录基线升级的能力）。 | 已确认 | §2.3.4 |
| **D-05：`packages/ui` 最小增量（`TopBanner` 扩展 + 精装收银台）** | ① 在 `packages/ui/src/banner.tsx` 扩展 `TopBanner` 支持 `tone: 'info' \| 'warn' \| 'error'`（沿用现有 `warn`/`error` 命名）与可选 `onDismiss?: () => void`（渲染 `aria-label="关闭提示"` 按钮），承接体验期 ≤ 7 天浅蓝可关闭条；② 在 `packages/ui/src/cashier.tsx` 新增 `CashierBenefitStrip` 与 `CashierSuccessView`，同步登记画廊 `registry.ts` 并补单测；订阅中心其余界面全量复用既有 `@lingshu/ui` 原语。 | 代价：需同步补 `banner.tsx` / `cashier.tsx` 画廊登记与单测；备选：在 `apps/web-merchant` 手写横幅或收银台样式（直接违反 U4 门禁且无法被独立 `/cashier/:orderId` 复用）。 | 已确认 | §2.2.2 |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计（零数据库表与 Migration 变更）

本次**不新增或修改任何 PostgreSQL 表、索引与 Redis Key**，仅对既有只读聚合响应结构做向后兼容的字段补充：

1. **`packages/shared/src/subscription.ts` 新增 AI 员工标准中文映射（SSOT）**：
   - 导出 `AI_AGENT_CATALOG: Readonly<Record<string, { name: string; summary: string }>>` 及辅助函数 `getAiAgentDisplay(code: string)`（未知编码兜底原样返回，防后端未来新增员工前端崩溃）。
2. **`CurrentSubscriptionView`（商家端与管理端共用基线）**：
   - 在 `subscription` 对象追加只读字段：
     - `hasEverSubscribedFormal: boolean`（来自 `sub?.hasEverSubscribedFormal ?? false`，商家端决定 `LITE` 月付是否高亮「首月特惠 ¥99」及 `INACTIVE` 是否展示体验礼包横条）
   - 在 `quota` 旁（或 `entitlements` 字段）直接透出：
     - `enabledAgents: readonly string[]`（来自 `snapshot.enabledAgents`）
     - `monthlyGrantPoints: number`（优先取 `sub?.planSnapshot?.monthlyGrantPoints`，兜底取 `PLAN_CATALOG[planCode].monthlyGrantPoints`）
3. **`AdminSubscriptionDetailView`（仅管理端 `GET /api/v1/admin/subscriptions/:tenantId` 返回）**：
   - 继承 `CurrentSubscriptionView`，额外追加：
     - `isCustomOverride: boolean`（读取 `Boolean(sub?.planSnapshot?._isCustomOverride)`；由 `subscription-manual.service.ts` 在 `manualActivate` 构造 `mergedQuotaSnapshot` 时，当 `customEntitlementsOverride` 非空或传入 `customContractAmountMicros` 时写入 `_isCustomOverride: true`）
     - `currentPeriodPaidMicros: number | null`（来自 `sub?.currentPeriodPaidMicros ?? null`，用于管理端展示合同实收金额）
     - `creditSchedules: readonly SubscriptionCreditScheduleDto[]`（按 `periodIndex ASC` 排序，最多返回最近 24 条）
     - `refundRecords: readonly SubscriptionRefundRecordDto[]`（按 `createdAt DESC` 排序，最多返回最近 20 条）

> **安全边界**：`isCustomOverride` 与 `currentPeriodPaidMicros` 仅在管理端 `AdminSubscriptionDetailView` 返回，商家端 `GET /subscriptions/current` 不暴露管理端定制审计标识。

#### 2.1.2 数据流设计

**1. 商家端报价 → 建单 → 992 收银台 → 全站权益刷新主链路**：

```mermaid
sequenceDiagram
    participant U as 企业主理人
    participant D as 定价/升级/续费/加油包抽屉
    participant API as apps/api (984 + 994)
    participant C as 992 OrderCashierModal
    participant S as MerchantSessionProvider

    U->>D: 切换周期/套餐/数量
    D->>API: POST /merchant/subscriptions/quotes/*
    API-->>D: 精准报价（原价/优惠/实付残值/应付总额/预计赠点）
    U->>D: 点击「确认并去支付」
    Note over D: 本次意图会话生成唯一 idempotencyKey<br/>按钮置 loading 防连点
    D->>API: POST /merchant/subscriptions/orders/*
    alt 零元直通（res.order.paymentStatus === 'PAID'）
        API-->>D: { order (PAID), transaction, payParams }
        D->>S: refreshSubscription() + 刷新 991 积分账本
        D-->>U: 关闭抽屉 + toast 成功
    else 需支付或待确认（res.order.paymentStatus === 'UNPAID'）
        API-->>D: { order (UNPAID) }
        D->>C: 关闭当前抽屉，原位打开 OrderCashierModal(order.id)
        C->>API: 992 既有支付与轮询闭环
        C-->>D: onPaidSuccess() 静默回调（不关闭弹窗）
        D->>S: refreshSubscription()（同步清除 TopBanner）+ 刷新 991 积分账本
        C-->>U: 履约成功原位切换 CashierSuccessView；用户点击主/次按钮关闭弹窗或跳 /workbench
    end
```

**2. 失败恢复路径**：
- **报价失败**（如 `TRIAL_PACK_990` 超注册 30 天或已购过体验包）：抽屉报价区原位渲染 `InlineCallout`（错误原因），对体验包资格不符附带「一键切换轻量获客组（首月 ¥99）」快捷按钮；其他失败附「重新算价」按钮。
- **首月特惠并发未支付单拦截**：建单返回后端冲突提示时，在 `InlineCallout` 提供「前往订单中心继续支付」快捷跳转 `/settings/orders`。
- **取消收银台/待支付关闭**：`OrderCashierModal` 关闭后不丢失订单，toast 温和提示“订单已为您保留，可随时在「订单与账单」继续支付”。

#### 2.1.3 接口设计（仅列本次轻量只读扩展，既有 984/985/991/992 接口直接复用）

| 方法与路径 | 权限 | 本次扩展内容 | 兼容性与错误处理 |
|---|---|---|---|
| `GET /api/v1/merchant/subscriptions/current` | `billing.view`（允许 `FROZEN_READONLY`） | 响应新增 `subscription.hasEverSubscribedFormal`、`enabledAgents`、`monthlyGrantPoints` | 纯向后兼容字段追加，零破坏 |
| `GET /api/v1/admin/subscriptions/:tenantId` | `admin.tenants.manage` | 响应在 `CurrentSubscriptionView` 基础上追加 `isCustomOverride`、`currentPeriodPaidMicros`、`creditSchedules`、`refundRecords` | 租户无订阅时数组返回 `[]`，`isCustomOverride: false` |
| `GET /api/v1/admin/catalog/skus` | `admin.pricing.manage` | Query 新增可选 `keyword?: string`（`trim().max(64)`），SQL `ILIKE` 匹配 `skuCode` 或 `displayName` | 空串/省略时行为与原接口 100% 一致 |
| `GET /api/v1/admin/pricing/meters` | `admin.pricing.manage` | Query 新增可选 `keyword?: string`（`trim().max(64)`），SQL `ILIKE` 匹配 `meterKey` 或 `displayName` | 空串/省略时行为与原接口 100% 一致 |
| `PATCH /api/v1/admin/orders/:orderId/price` | `admin.billing.adjust` | 待支付订单改价：入参 `{ payableAmountMicros, reason }`（`0 <= payableAmountMicros <= originalAmountMicros`，须为 `10_000` 微元整数倍即精确到分）。在订单分布式锁内先调 `closeActiveTxIfExistsLocked` 关闭旧 `PENDING` 流水（若渠道已付自动补单并返 409），更新 `payableAmountMicros`/`discountAmountMicros` 并联动更新单行订阅 `bizSnapshot.lineItems[0].payAmountMicros` 与 `itemsSnapshot`，距过期 `< 10min` 自动顺延至 `now + 30min`，写 `order.admin.adjust_price` 审计日志 | 仅允许 `UNPAID` 且未过期订单；非 `UNPAID` 返回 409，超原价或非整分返回 422 |

### 2.2 分模块详细设计

#### 2.2.1 轻量后端扩展（`apps/api` + `packages/db` + `packages/shared`）
- `packages/shared/src/subscription.ts`：新增 `AI_AGENT_CATALOG` 与 `getAiAgentDisplay`，导出给双端复用。
- `apps/api/src/modules/subscription/subscription-manual.service.ts`：在 `manualActivate` 构造 `mergedQuotaSnapshot` 时，当 `override && Object.keys(override).length > 0` 或 `input.customContractAmountMicros !== undefined` 时写入 `_isCustomOverride: true`（仅补充只读审计元数据，零状态机与计费逻辑改动）。
- `apps/api/src/modules/subscription/entitlement-sync.service.ts`：
  - `getCurrentSubscriptionView(tenantId)` 直接透出 `enabledAgents: snapshot.enabledAgents`、`monthlyGrantPoints`、`subscription.hasEverSubscribedFormal`。
  - 新增 `getAdminSubscriptionDetailView(tenantId)`（在同一次 `runInTenantTx` 中复用基线逻辑，额外查询 `listCreditSchedules` 与 `listRefundRecords`，透出 `isCustomOverride: Boolean(sub?.planSnapshot?._isCustomOverride)` 与 `currentPeriodPaidMicros`）。
- `apps/api/src/modules/subscription/subscription.store.ts`：补 2 个显式必填 `tenantId` 的只读查询方法：`listCreditSchedules(tx, tenantId, subscriptionId, limit)` 与 `listRefundRecords(tx, tenantId, limit)`（均带 `eq(table.tenantId, tenantId)` 显式租户隔离）。
- `packages/db/src/repositories/catalog-pricing.repository.ts` + `apps/api/src/modules/catalog-pricing/`：`ListCatalogSkusFilter` 与 `ListPricingMetersFilter` 追加可选 `keyword?: string`，SQL `or(ilike(col1, pattern), ilike(col2, pattern))` 安全参数化过滤（转义 `%` / `_` / `\` 通配符）统一落在 `packages/db/src/repositories/catalog-pricing.repository.ts`，`apps/api` 路由与 `catalog-pricing.store.ts` 仅做参数校验与透传。

#### 2.2.2 商家端订阅与计费工作台（`apps/web-merchant`）
- **API 客户端**：新增 `apps/web-merchant/src/api/subscription-api.ts`（封装 `/merchant/subscriptions/*` 与 `/merchant/catalog/skus`）。
- **全局壳层与 `TopBanner`**：
  - `packages/ui/src/banner.tsx`：扩展 `TopBanner` 支持 `tone: 'info' | 'warn' | 'error'` 与可选 `onDismiss?: () => void`，补齐单测与画廊状态展示。
  - `apps/web-merchant/src/session/merchant-session.tsx`：维护 `subscriptionView` 与 `refreshSubscription()`（仅登录且 `hasPermission(user.role, 'billing.view')` 时静默拉取）。
  - `apps/web-merchant/src/layout/MerchantAppShell.tsx`：移除原 `tenant?.status === 'FROZEN_READONLY'` 并入风控冻结的旧判断，改按决策 D-02 与 `resolveMerchantTopBanner` 渲染 `TopBanner`，并集成 `EnterpriseAdvisorModal`（支持大客户冻结/宽限期在任意页点击「联系专属顾问」直接弹出）。
  - `apps/web-merchant/src/layout/PlanLedgerSummaryCard.tsx`：同步复用 `subscriptionView` 显示最新小队名称。
- **`/settings/billing` 融合改造（`apps/web-merchant/src/pages/billing/`）**：
  - `MerchantBillingPage.tsx`（已有 690 行，严禁继续堆状态）：顶部插入 `SubscriptionOverviewCard` 并挂载轻量容器 `SubscriptionActionDrawers`（集中管理 6 个抽屉/弹窗、URL `?action=` 消费与 `OrderCashierModal` 开关状态）；下方 991 双账本区将「购买加油包」按钮接入 `CreditPackDrawer`（共用 `canBuyCreditPack` 门禁），并在积分桶表格「来源」列基于 `row.sourceType` 渲染结转标识：
    - `PLAN_MONTHLY_CARRYOVER` → `Tag`「上期结转 · 优先消耗」+ 副文「到期不二次结转」；
    - `PLAN_MONTHLY_GRANT` → 副文「未用部分到期自动结转 50%」。
  - 独立业务抽屉/弹窗（每个文件 ≤ 280 行）：
    - `SubscriptionOverviewCard.tsx`：去 ERP 化顶部卡片（小队名 + 状态 + 在编 AI 员工标签组 + `LITE` 临时雇佣轻注 + 4 项等宽指标 + 全免费安心底栏 + 预约切换条）。
    - `SubscriptionActionDrawers.tsx`：轻量状态编排容器，承接 URL `?action=` 消费、6 个抽屉/弹窗与 `OrderCashierModal` 联动。
    - `PricingCatalogDrawer.tsx`：默认月付 + 年付 `8 折 · 赠 1 月` 醒目引导 + `INACTIVE` ¥9.9 体验横条 + 三档对比（`LITE` 首月特惠 ¥99、`PRO`、`ENTERPRISE` 脱敏定制）+ 实时报价栏。
    - `SubscriptionUpgradeDrawer.tsx`：途中升档补差（仅允许同周期升档或短升长，透明展示按实付残值抵扣与补发能量点）。
    - `SubscriptionRenewalDrawer.tsx`：纯主套餐续费（零 Add-on，含年付优惠引导）。
    - `CreditPackDrawer.tsx`：3 档加油包选择，自动展示 `PRO` 85 折或 `ENTERPRISE` 定制折扣划线价与折后实付。
    - `DowngradeDialog.tsx`：预约下周期切换弹窗（置顶柔和蓝色安心承诺，零门店/成员冻结、零数据删除）与取消预约确认。
    - `EnterpriseAdvisorModal.tsx`：精简专属顾问联系卡（二维码区、热线、一键复制企业名称与企业编号）。
- **收银台精装升级（`packages/ui/src/cashier.tsx` + `apps/web-merchant/src/components/cashier/`）**：
  - `packages/ui/src/cashier.tsx` 新增 `CashierBenefitStrip`（金额下方权益到账摘要胶囊）与 `CashierSuccessView`（`motion-safe:` ≤ 300ms 轻动效青绿完成态 + 到账能量点/有效期回执 + 主/次行动按钮，严格尊重 `prefers-reduced-motion`），并登记 `apps/web-admin/src/gallery/registry.ts`。
  - 抽离纯函数模块 `apps/web-merchant/src/components/cashier/cashier-benefit.ts`：从 `order.bizSnapshot` 安全提取优惠立省、到账能量点与成交回执文案（避免 486 行的 `OrderCashierContent.tsx` 继续膨胀）。
  - `OrderCashierContent.tsx` + `OrderCashierModal.tsx`：① 待支付态在金额下方渲染 `CashierBenefitStrip`，移除渠道区“即将支持”灰块占位，聚焦微信支付并在底部渲染“如需企业对公转账或定制签约，请联系专属顾问办理”轻引导 + 二维码下方安全信任背书；② **支付成功生命周期与降级边界**：`onPaidSuccess` 仅静默刷新全站订阅态与 991 双账本、**不关闭弹窗**；仅当 `order.paymentStatus === 'PAID' && (order.fulfillmentStatus === 'SUCCEEDED' || order.fulfillmentStatus === 'MANUAL_RESOLVED')` 时原位切换 `CashierSuccessView`（订阅单展示小队/能量点回执与「立即对话 AI 经营总管家」跳转 `/workbench` + 「留在订阅中心」关闭弹窗；非订阅单降级通用支付成功态与「返回订单与账单」）；`fulfillmentStatus === 'PENDING' | 'FAILED' | 'CONFLICT'` 或 `PARTIAL_REFUNDED / REFUNDED` 保留原有状态徽标、异常说明与订单号复制，防止掩盖履约异常。

#### 2.2.3 管理端商品目录、计价引擎与租户/订单运维（`apps/web-admin`）
- **API 客户端**：新增 `apps/web-admin/src/api/billing-api.ts`（封装 `/admin/catalog/*`、`/admin/pricing/*`、`/admin/subscriptions/*`）。
- **激活 `/billing` 双 Tab 工作台（`apps/web-admin/src/pages/billing/`）**：
  - `apps/web-admin/src/router/routes.tsx` & `App.tsx`：将 `/billing` 标记 `implemented: true` 并接入 `AdminBillingPage`，移除占位文案。
  - `AdminBillingPage.tsx`：双 Tab（「商品目录 SKU」与「计量与计价规则」）+ 右上角「新建」与 `admin.billing.adjust` 可见的「执行周期任务」按钮。
  - `AdminCatalogSkuTab.tsx` + `AdminSkuFormDrawer.tsx` + `AdminVersionHistoryDrawer.tsx`：3 类 SKU 检索/编辑/状态切换（`AlertDialog` 二次确认）/版本追溯；`PLAN_ENTERPRISE` 明确标注「内部参考指导价 · 商家不可见」；金额以元输入经 `yuanStringToMicros` 零浮点转换。
  - `AdminPricingMeterTab.tsx` + `AdminMeterFormDrawer.tsx`（宽屏左表单 + 右实时毛利试算 `simulate-margin` 面板，低于红线高亮 `COPY-10`）。
  - `AdminLifecycleJobsModal.tsx`：4 类幂等守护任务（`monthly_grant` / `credit_carryover` / `downgrade_switch` / `lifecycle_expiry`）二次确认与结果摘要。
- **`/tenants` 租户详情新增「订阅与权益」Tab（`apps/web-admin/src/pages/TenantsPage.tsx` + `apps/web-admin/src/pages/tenants/`）**：
  - `apps/web-admin/src/pages/TenantsPage.tsx` 详情抽屉新增第 3 个 Tab 挂载 `tenants/AdminTenantSubscriptionPanel.tsx`（展示当前小队、定制覆写徽标、合同实收、AI 员工、核心权益、发分排期 `LightTable` 与退款记录 `LightTable` 含跳转 `/orders?orderId=...`）。
  - `tenants/AdminManualSubscriptionModals.tsx`：封装「线下开通 Modal」（常规极简 + 折叠式合同价与权益覆写，选 `PLAN_ENTERPRISE` 自动展开预填基线并按决策 D-04 差量提交）与「人工延期 Modal」。
- **`/orders` 订单详情商业退款升级（`apps/web-admin/src/pages/orders/`）**：
  - `AdminOrderDetailDrawer.tsx`（已有 486 行，仅新增 1 处分流判断与挂载 Modal）：在主支付流水退款入口（`tx.status === 'SUCCEEDED' && tx.id === order.paidTxId && tx.channelCode !== 'ZERO_AMOUNT'`）内，当 `detail.order.bizDomain === 'subscription'` 时打开 `AdminSubscriptionRefundModal`；其余（含 `DUPLICATE_PAID` 双付流水与非商业单）保持 992 原 `CreateRefundModal` 零改动。
  - `AdminSubscriptionRefundModal.tsx`：切换 `STANDARD_REVOKE` / `GOODWILL_ALLOWANCE` 实时调用 `refunds/preview`，基于 `allowed` 与 `maxRefundableMicros` 展示上限与回滚影响（`allowed === false` 禁用提交并引导按需切换客诉折让），带 `idempotencyKey` 提交。

### 2.3 供评审的代码设计（for review check）

> 以下片段均为**设计示意代码（未写入生产源码）**，聚焦决定正确性的 4 处核心边界：后端只读透出、商家端 `TopBanner` 优先级分流、管理端大客定制覆写差量组装、订单退款双付分流。

#### 片段 1：后端 `CurrentSubscriptionView` 与 `AdminSubscriptionDetailView` 只读透出（拟修改 `apps/api/src/modules/subscription/entitlement-sync.service.ts`）

```ts
// 现有 getCurrentSubscriptionView 仅返回 subscription + quota + usage，丢失了 enabledAgents 与 monthlyGrantPoints
// 拟修订：直接从已计算的 snapshot 与 sub.planSnapshot 透出，零额外 DB 查询
function resolveMonthlyGrantPoints(planCode: PlanCode, planSnapshot?: Record<string, unknown> | null): number {
  const overrideVal = planSnapshot?.monthlyGrantPoints;
  if (typeof overrideVal === 'number' && Number.isInteger(overrideVal) && overrideVal >= 0) {
    return overrideVal;
  }
  return PLAN_CATALOG[planCode].monthlyGrantPoints;
}

// 商家端视图新增字段（纯向后兼容）
// subscription.hasEverSubscribedFormal: sub?.hasEverSubscribedFormal ?? false
// enabledAgents: snapshot.enabledAgents
// monthlyGrantPoints: resolveMonthlyGrantPoints(planCode, sub?.planSnapshot)

// 管理端独立只读视图：同事务额外查 creditSchedules (limit 24) & refundRecords (limit 20)
// 注：subscription-manual.service.ts 在 override 非空或传 customContractAmountMicros 时向 mergedQuotaSnapshot 写入 _isCustomOverride: true
// isCustomOverride: Boolean(sub?.planSnapshot?._isCustomOverride)
// currentPeriodPaidMicros: sub?.currentPeriodPaidMicros ?? null
```

#### 片段 2：商家端 `TopBanner` 优先级与冻结分流纯函数（拟新增 `apps/web-merchant/src/layout/subscription-banner.ts`）

```ts
export interface ResolvedMerchantBanner {
  readonly kind: 'risk_frozen' | 'trial_expiring' | 'grace_period' | 'frozen_readonly';
  /** 与 @lingshu/ui TopBanner / InlineCallout 语义色阶保持一致 */
  readonly tone: 'info' | 'warn' | 'error';
  readonly message: string;
  readonly dismissible: boolean;
  readonly actionLabel?: string;
  readonly actionTarget?: 'pricing' | 'renewal' | 'advisor';
}

/** 严格优先级：1.平台风控冻结 > 2.商业只读冻结(按TRIAL/正式/大客分流) > 3.宽限期 > 4.体验≤7天 */
export function resolveMerchantTopBanner(input: {
  readonly tenantIsFrozen: boolean;
  readonly tenantFrozenReason?: string | null;
  readonly view: MerchantSubscriptionViewDto | null;
  readonly nowMs?: number;
}): ResolvedMerchantBanner | null {
  if (input.tenantIsFrozen) {
    return {
      kind: 'risk_frozen',
      tone: 'error',
      dismissible: false,
      message: input.tenantFrozenReason
        ? `当前企业账号已被平台风控冻结（原因：${input.tenantFrozenReason}），仅支持只读查看，请联系平台客服处理。`
        : '当前企业账号已被平台风控冻结，仅支持只读查看，请联系平台客服处理。',
    };
  }
  const sub = input.view?.subscription;
  if (!sub) return null;
  const nowMs = input.nowMs ?? Date.now();
  const isEnterprise = sub.planCode === 'ENTERPRISE';

  if (sub.status === 'FROZEN_READONLY') {
    if (sub.planCode === 'TRIAL') {
      return {
        kind: 'frozen_readonly',
        tone: 'error',
        dismissible: false,
        message: '面试体验期已结束，当前为只读模式，您的历史数据已安全保留，升级正式方案后立即恢复。',
        actionLabel: '升级正式方案',
        actionTarget: 'pricing',
      };
    }
    return {
      kind: 'frozen_readonly',
      tone: 'error',
      dismissible: false,
      message: '订阅已暂停，当前为只读模式，您的历史数据与门店信息已安全保留，续费后立即恢复。',
      actionLabel: isEnterprise ? '联系专属顾问' : '立即续费恢复',
      actionTarget: isEnterprise ? 'advisor' : 'renewal',
    };
  }
  if (sub.status === 'GRACE_PERIOD') {
    const days = sub.gracePeriodEnd
      ? Math.max(1, Math.ceil((Date.parse(sub.gracePeriodEnd) - nowMs) / 86_400_000))
      : 1;
    return {
      kind: 'grace_period',
      tone: 'warn',
      dismissible: false,
      message: `当前方案已到期，处于 ${days} 天宽限保护期，服务正常运行中，请及时续费。`,
      actionLabel: isEnterprise ? '联系专属顾问' : '立即续费',
      actionTarget: isEnterprise ? 'advisor' : 'renewal',
    };
  }
  if (sub.status === 'TRIAL' && sub.currentPeriodEnd) {
    const days = Math.max(0, Math.ceil((Date.parse(sub.currentPeriodEnd) - nowMs) / 86_400_000));
    if (days <= 7) {
      return {
        kind: 'trial_expiring',
        tone: 'info',
        dismissible: true,
        message: `面试体验期还剩 ${days} 天，到期后将切换为只读查看，升级正式小队即可无缝延续业务。`,
        actionLabel: '升级正式方案',
        actionTarget: 'pricing',
      };
    }
  }
  return null;
}
```

#### 片段 3：管理端人工开通差量覆写构建（拟新增 `apps/web-admin/src/pages/tenants/manual-activate-diff.ts`）

```ts
/** 仅提取相对 SKU 基线有改动的覆写项，避免未修改字段被锁死（D-04） */
export function buildCustomEntitlementsOverrideDiff(
  baseline: CustomEntitlementsOverride,
  form: CustomEntitlementsOverride,
): CustomEntitlementsOverride | undefined {
  const diff: Record<string, unknown> = {};
  const scalarKeys = [
    'monthlyGrantPoints', 'freeStorageGb', 'cloudConcurrencyLimit',
    'creditPackDiscountBps', 'carryoverRateBps',
    'maxStores', 'maxSubAccounts', 'maxDesktopNodes', 'maxSocialAccounts',
  ] as const;

  for (const key of scalarKeys) {
    if (form[key] !== undefined && form[key] !== baseline[key]) {
      diff[key] = form[key];
    }
  }
  if (form.enabledAgents && baseline.enabledAgents) {
    const a = [...form.enabledAgents].sort().join(',');
    const b = [...baseline.enabledAgents].sort().join(',');
    if (a !== b) diff.enabledAgents = [...form.enabledAgents];
  }
  return Object.keys(diff).length > 0 ? (diff as CustomEntitlementsOverride) : undefined;
}
```

#### 片段 4：管理端 `/orders` 商业单主支付退款与 `DUPLICATE_PAID` 双付分流（拟修改 `apps/web-admin/src/pages/orders/AdminOrderDetailDrawer.tsx`）

```ts
// 判断单条支付流水点击退款按钮后的目标 Modal（FR-14 / FR-C02）
// 显式排除 ZERO_AMOUNT 零元流水，与 AdminOrderDetailDrawer.tsx 既有退款按钮展示前提对齐
function shouldUseSubscriptionRefundWizard(
  order: OrderDetailDto['order'],
  tx: OrderDetailDto['transactions'][number],
): boolean {
  return (
    order.bizDomain === SUBSCRIPTION_BIZ_DOMAIN &&
    tx.status === 'SUCCEEDED' &&
    tx.id === order.paidTxId &&
    tx.channelCode !== 'ZERO_AMOUNT'
  );
}
// true  -> 打开 AdminSubscriptionRefundModal（走 984 refunds/preview + refunds）
// false -> 打开原有 CreateRefundModal（含 DUPLICATE_PAID 多付款退还与非订阅单，走 994）
```

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R-01：报价与建单金额浮点误差**（管理端输入元或折扣百分比时误用 JS 浮点乘法） | 改价或退款金额出现 1 分偏差 | 全量金额转换统一调用 `@lingshu/shared` 的 `yuanStringToMicros` / `microsToYuanString`，前端不做任何价格重算，实付金额 100% 以后端 `quotes/*` 返回值为准。 | 前端单测覆盖边界金额（`¥9.9`、`¥99`、`¥199`、85 折） |
| **R-02：支付成功后顶栏 `TopBanner` 或积分余额滞后** | 冻结态续费后顶栏仍显红条，误导商家 | `OrderCashierModal` `onPaid` 回调统一触发 `refreshSubscription()` + 991 `loadSummaryAndTrend()` + `loadBuckets()` 并发刷新。 | 真库浏览器端到端走查冻结解冻链路 |
| **R-03：UI 门禁 U1–U5 或可访问性违规**（复杂抽屉误写原生 `<input>` / Tailwind 颜色类） | CI 门禁失败或视觉偏离 v4 | 全量使用 `@lingshu/ui` 表单与语义原语；实现收尾必跑 `pnpm check:constraints` 与 `web-design-guidelines` 离线逐行审计。 | CI 自动门禁 + `file:line` 审计报告 |
| **R-04：商业订单 `DUPLICATE_PAID` 误入 984 退款向导** | 多付款退还误回滚正常在期订阅权益 | 用纯函数 `shouldUseSubscriptionRefundWizard` 严格限定仅 `bizDomain === 'subscription' && tx.status === 'SUCCEEDED' && tx.id === order.paidTxId` 走商业退款向导。 | `AdminOrders.test.tsx` 单测断言双付流水走 994 通道 |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| `apps/api` 只读扩展 → 既有 `apps/web-merchant` / `apps/web-admin` | 100% 向后兼容；仅在既有响应追加可选只读字段与可选 `keyword` 查询参数 | 无 breaking change | 建议先部署 `apps/api`，再部署 `apps/web-merchant` 与 `apps/web-admin`（前端对新增字段均有安全兜底） |
| 991 `/settings/billing` 与 992 `/orders` 既有测试与功能 | 保留既有双账本与 994 退款通道 | 无回归 | 同步回归既有 `MerchantBilling.test.tsx` 与 `AdminOrders.test.tsx` |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T-01：共享 SSOT 映射与后端轻量扩展** | `packages/shared`, `packages/db`, `apps/api`（FR-01, FR-08, FR-10, FR-12） | 修改：`packages/shared/src/subscription.ts`、`packages/db/src/repositories/catalog-pricing.repository.ts`、`apps/api/src/modules/subscription/subscription-manual.service.ts`（写入 `_isCustomOverride` 标记）、`entitlement-sync.service.ts`、`subscription.store.ts`、`admin-subscription.routes.ts`、`apps/api/src/modules/catalog-pricing/admin-catalog.routes.ts`、`admin-pricing.routes.ts`、`catalog-pricing.store.ts` | 无 | `AI_AGENT_CATALOG` 导出；`_isCustomOverride` 标记与 4 处只读扩展通过真库单测/集成测试，`pnpm typecheck` 全绿（AC-01, AC-04, AC-06） |
| **T-02：`TopBanner` 扩展、商家端全局订阅状态与全站横幅集成** | `packages/ui`, `apps/web-merchant`（D-01, D-02, D-05, FR-07） | 新增：`apps/web-merchant/src/api/subscription-api.ts`、`apps/web-merchant/src/layout/subscription-banner.ts`、`apps/web-merchant/src/pages/billing/EnterpriseAdvisorModal.tsx`；修改：`packages/ui/src/banner.tsx`（扩展 `info` + `onDismiss`）、`apps/web-admin/src/gallery/registry.ts`、`apps/web-merchant/src/session/merchant-session.tsx`、`MerchantAppShell.tsx`、`PlanLedgerSummaryCard.tsx` | T-01 | `TopBanner` 支持 `info` 与可关闭且通过单测；全站 `TopBanner` 按优先级与冻结类型准确展示并直达 `/settings/billing?action=...`，无 `billing.view` 静默不报错（AC-03） |
| **T-03：商家端 `/settings/billing` AI 小队总览卡与 991 结转桶增强** | `apps/web-merchant`（FR-01, FR-C01） | 新增：`apps/web-merchant/src/pages/billing/SubscriptionOverviewCard.tsx`；修改：`apps/web-merchant/src/pages/billing/MerchantBillingPage.tsx`、`credit-labels.ts` | T-02 | 去 ERP 化订阅卡、在编 AI 员工标签组、`LITE` 临时雇佣提示、4 项指标、全免费底栏及 991 结转桶标识上线；双角色权限裁剪通过（AC-01） |
| **T-04：商家端选购/升级/续费/加油包抽屉、无损降级与收银台精装升级** | `packages/ui`, `apps/web-merchant`（D-03, D-05, FR-02~06, FR-C04） | 新增：`apps/web-merchant/src/pages/billing/`（`SubscriptionActionDrawers.tsx`、`PricingCatalogDrawer.tsx`、`SubscriptionUpgradeDrawer.tsx`、`SubscriptionRenewalDrawer.tsx`、`CreditPackDrawer.tsx`、`DowngradeDialog.tsx`）、`apps/web-merchant/src/components/cashier/cashier-benefit.ts`；修改：`packages/ui/src/cashier.tsx`、`packages/ui/src/index.tsx`、`apps/web-admin/src/gallery/registry.ts`、`apps/web-merchant/src/components/cashier/OrderCashierContent.tsx`、`OrderCashierModal.tsx` | T-03 | 默认月付 + 年付省 20% 赠 1 月引导、价值换算与青绿立省高亮、首月 ¥99 特惠、实付残值升档、加油包礼遇条与百点单价、无损降级；收银台含权益摘要条、去占位渠道区、安全信任背书与 `PAID + SUCCEEDED/MANUAL_RESOLVED` 成交仪式感回执态（不闪退、履约异常/非订阅单安全降级）（AC-02, AC-03, AC-08） |
| **T-05：管理端 `/billing` 双 Tab 工作台与周期任务** | `apps/web-admin`（FR-08~11, FR-15, FR-C03） | 新增：`apps/web-admin/src/api/billing-api.ts`、`apps/web-admin/src/pages/billing/`（`AdminBillingPage.tsx`、`AdminCatalogSkuTab.tsx`、`AdminSkuFormDrawer.tsx`、`AdminPricingMeterTab.tsx`、`AdminMeterFormDrawer.tsx`、`AdminVersionHistoryDrawer.tsx`、`AdminLifecycleJobsModal.tsx`）；修改：`apps/web-admin/src/router/routes.tsx`、`App.tsx` | T-01 | 3 类 SKU CRUD/指导价标注/版本历史、7 条计量规则/毛利试算红线预警、4 类周期任务手工触发全通过（AC-04, AC-05） |
| **T-06：管理端 `/tenants` 订阅与大客开通 + `/orders` 商业退款向导** | `apps/web-admin`（D-04, FR-12~14, FR-C02） | 新增：`apps/web-admin/src/pages/tenants/AdminTenantSubscriptionPanel.tsx`、`AdminManualSubscriptionModals.tsx`、`manual-activate-diff.ts`、`apps/web-admin/src/pages/orders/AdminSubscriptionRefundModal.tsx`；修改：`apps/web-admin/src/pages/TenantsPage.tsx`、`apps/web-admin/src/pages/orders/AdminOrderDetailDrawer.tsx` | T-05 | 租户详情「订阅与权益」Tab、折叠式大客定制覆写差量提交、人工延期、商业单主支付退款向导与双付退还分流全通过（AC-06, AC-07） |
| **T-07：全仓门禁、自动化测试、真库浏览器走查与 `web-design-guidelines` 离线审计** | 全仓（NFR-01~03, AC-08） | 新增/更新：`MerchantBilling.test.tsx`、`AdminBilling.test.tsx`、`AdminOrders.test.tsx`、`subscription-banner.test.ts`、`manual-activate-diff.test.ts` | T-04, T-06 | `pnpm check:constraints`（U1–U5）全绿、双端 typecheck/test/build 全绿、离线逐行审计 P0/P1 = 0、本地真库双端端到端闭环验收通过（AC-08） |
| **T-08：管理端待支付订单改价（0 元单 / 小额测试 / 议价降价）** | `packages/shared`, `apps/api`, `apps/web-admin`, `apps/web-merchant`（FR-16, AC-09） | 修改：`packages/shared/src/orders.ts`、`packages/db/src/repositories/order.repository.ts`、`apps/api/src/modules/order/order.service.ts`、`admin-order.routes.ts`、`apps/web-admin/src/api/order-api.ts`、`AdminOrderDetailDrawer.tsx`、`apps/web-merchant/src/components/cashier/OrderCashierContent.tsx`；新增：`apps/web-admin/src/pages/orders/AdminAdjustOrderPriceModal.tsx` 及单测 | T-06 | `PATCH /api/v1/admin/orders/:orderId/price` 含关旧 `PENDING` 流水、防套利同步 `bizSnapshot`、临期顺延与审计日志；管理端「调整应付金额」支持 `¥0.00`/`¥0.01` 快捷点选；商家端收银台动态感知改价（AC-09） |
