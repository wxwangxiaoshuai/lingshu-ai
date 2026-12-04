# 支付订单中心与通用收银台前端 技术方案

> Feature：992 | 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-04 审查定稿） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main @ 3b54e47` | 状态：待复评（已按 design_review 修订 DR-01~DR-05）

[返回需求简报](../BRIEF.md) | [产品需求规格（PRD）](../spec/PRD.md)

## 需求依据与验收

本方案严格承接 [PRD.md](../spec/PRD.md) 定义的全部范围与验收标准：
- **新增需求**：`FR-01`（`Accordion` & `DatePicker/DateRange` L2 组件沉淀）、`FR-02`（双端订单列表日期区间筛选 + 管理端 `hasDuplicatePaid` 列表标记）、`FR-03` ~ `FR-05`（商家端订单中心、详情抽屉、双形态通用收银台）、`FR-06` ~ `FR-09`（管理端跨租户订单检索、排障抽屉、异常履约/冲突处置、常规/双付原路退款与同步）、`FR-10`（双端权限裁剪与冻结态优雅降级）。
- **变更需求**：`FR-C01`（商家端 `/settings/orders` 子导航与 `/cashier/:orderId` 路由）、`FR-C02`（管理端 `/orders` 侧栏入口）、`FR-C03`（`component-catalog.md` L2 归属更新：`Upload` → 987）。
- **验收标准**：`AC-01` ~ `AC-11`（含 `pnpm check:constraints` U1–U5 全绿与 `web-design-guidelines` 离线逐行审计 P0/P1 清零）。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

- **MVP 与高复用原则**：聚焦 994 真实后端交易底座的前端闭环，零假数据、零新增第三方 npm 依赖（复用 `apps/web-merchant` 已安装的 `qrcode` 与 `packages/ui` 已安装的 `@radix-ui/react-popover`）。
- **契约单一事实来源（SSOT）**：订单/支付/退款 DTO 类型、微元金额整数格式化/解析纯函数与状态中文语义映射统一沉淀在 `packages/shared/src/orders.ts`，禁止在商家端/管理端重复手写。
- **零侵入 UI 视觉门禁**：严格遵守 `lingshu-ui-ux` v4 规范与 `docs/design/lingshu-design-v4.html`——三层 Token、零紫色、`apps/*` 零颜色/字阶/圆角/阴影类（U4）、零原生表单 HTML 控件、新增 `@lingshu/ui` 组件强制登记画廊 `apps/web-admin/src/gallery/registry.ts`（U5）。
- **防资损前端守门**：退款金额严禁浮点运算（整数字符串解析转微元）；收银台与退款写操作均绑定明确生命周期的客户端幂等键并防连点；轮询定时器严格随状态/卸载清理。
- **文件粒度约束**：所有新增前后端文件严格控制单文件 ≤ 300 行、单函数 ≤ 50 行、严禁 `any`。

### 1.2 整体架构

```mermaid
flowchart LR
    subgraph Shared["packages/shared (SSOT)"]
        OShared["orders.ts\nDTO / 微元整数换算 / 状态语义标签"]
    end

    subgraph UI["packages/ui (@lingshu/ui)"]
        L1["L1 已有组件\nDataTable / Drawer / Modal / AlertDialog\nSegmentedControl / StatusBadge / Popover"]
        L2["L2 新增组件\nAccordion / DatePicker / DateRange"]
    end

    subgraph Backend["packages/db + apps/api (994 增量)"]
        Repo["order.repository.ts\n+createdFrom/createdTo\n+hasDuplicatePaid EXISTS"]
        Routes["merchant-order.routes.ts\nadmin-order.routes.ts"]
    end

    subgraph Merchant["apps/web-merchant"]
        MOrder["/settings/orders\nMerchantOrdersPage + DetailDrawer"]
        MCashier["OrderCashierModal\n+ /cashier/:orderId\n(共享 OrderCashierContent + qrcode)"]
    end

    subgraph Admin["apps/web-admin"]
        AOrder["/orders\nAdminOrdersPage + DetailDrawer\n+ ActionModals (重试/处置/退款)"]
        Gallery["/ui-preview\nregistry.ts + L2 样张"]
    end

    Shared --> Backend
    Shared --> Merchant
    Shared --> Admin
    UI --> Merchant
    UI --> Admin
    Merchant -->|merchantFetch| Routes
    Admin -->|adminFetch| Routes
    Routes --> Repo
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
| --- | --- | --- | --- | --- |
| D-01：双形态收银台架构 | 抽离纯内容组件 `OrderCashierContent`，外层分别由 `OrderCashierModal`（`Modal` 宽 480px）和 `CashierPage`（`/cashier/:orderId` 居中单列卡）复用 | 备选：两套独立实现（状态机与轮询逻辑易漂移） | 已确认（PRD A3） | §2.3.4 |
| D-02：二维码本地离线渲染 | 复用 `apps/web-merchant` 已安装的 `qrcode`（`^1.5.4`），调用 `QRCode.toDataURL(codeUrl, { width: 200, margin: 2 })` 本地生成 DataURL | 备选：新装 `qrcode.react`（违反克制依赖原则） | 待评审 | §2.3.4 |
| D-03：`Accordion` 与 `DateRange` 实现策略 | `Accordion` 零新增依赖按 WAI-ARIA 规范（`aria-expanded`/`aria-controls` + 上下方向键/Home/End）封装在 `packages/ui`；`DatePicker/DateRange` 复用已安装的 `@radix-ui/react-popover` + 纯 `Intl.DateTimeFormat` 月历网格 | 备选：新装 `@radix-ui/react-accordion` 与 `react-day-picker`（引入额外依赖且增包体积） | 待评审 | §2.3.3 |
| D-04：管理端列表 `hasDuplicatePaid` 标记 | 在 `order.repository.ts` 的 `listOrders` 新增 `includeDuplicatePaidFlag?: boolean`（仅管理端传 `true`），使用单条 SQL `EXISTS(...)` 派生布尔列返回，零 N+1 查询，商家端不受影响 | 备选：前端逐行查详情（N+1 性能灾难）或全列表不标双付 | 待评审 | §2.3.2 |
| D-05：金额元↔微元整数解析 | 在 `packages/shared/src/orders.ts` 提供 `formatMicrosToYuan` 与 `parseYuanToMicros` 纯函数，按小数点拆字符串计算整数分再乘 `10_000`，彻底杜绝 `19.99 * 1e6` 浮点精度误差 | 备选：`Math.round(Number(s) * 1e6)`（存在边界字符串与科学计数法隐患） | 待评审 | §2.4 |
| D-06：前端订单 API 独立模块化 | 新建 `apps/web-merchant/src/api/order-api.ts` 与 `apps/web-admin/src/api/order-api.ts` 复用现有 `merchantFetch` / `adminFetch`，避免撑大已近 500 行的 `api-client.ts` | 备选：继续追加到 `api-client.ts`（违反单文件 ≤ 300 行原则） | 已确认 | §2.3.4 / §2.3.5 |
| D-07：前端两层通用异常处理范式 | 与后端 `error-handler.ts` 镜像对称：1) `api-client.ts` 新增轻量 `handleApiError`（统一兜底未知/系统异常，业务仅声明关心的 `byCode`）；2) `order-api.ts` 将 `ORDER_ALREADY_PAID` / `ORDER_CLOSED` / `ORDER_EXPIRED` 等并发状态跃迁收敛为强类型判别联合返回，彻底消除调用方重复 `catch` | 备选：每个前端页面手写 `try/catch` + `instanceof` + `err.code`（样板代码膨胀且易漏处理） | 已确认（2026-12-04） | §2.3.4 / §2.4.3 |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计（`packages/shared/src/orders.ts`）

本次**不新增数据库表、不改表 DDL**，复用 994 既有 `orders` / `payment_transactions` / `refund_orders` 三表（`orders.created_at` 已存在时间排序路径）。前端与后端共享以下 JSON 序列化 DTO（日期在 HTTP 边界为 ISO 8601 字符串）：

- `OrderSummaryDto`：对应 `OrderEntity` 序列化视图，管理端列表额外携带可选 `hasDuplicatePaid?: boolean`。
- `PaymentTransactionDto`：对应 `PaymentTransactionEntity` 序列化视图。
- `RefundOrderDto`：对应 `RefundOrderEntity` 序列化视图。
- `OrderDetailDto`：`{ order: OrderSummaryDto; transactions: readonly PaymentTransactionDto[]; refunds: readonly RefundOrderDto[] }`。
- `InitiatePaymentResponseDto`：`{ order: OrderSummaryDto; transaction: PaymentTransactionDto; payParams: Record<string, unknown> }`。
- `SyncOrderStatusResponseDto`：`{ order: OrderSummaryDto; synced: boolean; throttled: boolean }`（与 `order.service.ts:532` 严格一致）。

#### 2.1.2 数据流设计（收银台核心状态与轮询流）

```mermaid
sequenceDiagram
    participant U as 商家主理人
    participant C as OrderCashierContent
    participant API as POST/GET /api/v1/merchant/orders/*
    participant QR as qrcode (本地)

    U->>C: 打开收银台(orderId)
    C->>API: GET /orders/:orderId
    API-->>C: OrderDetailDto

    alt payableAmountMicros === 0 且 UNPAID
        U->>C: 点击「确认 0 元开通」
        C->>API: POST /orders/:orderId/pay (ZERO_AMOUNT, newIdemKey)
        API-->>C: order(PAID) -> 展示成功态并回调 onPaidSuccess
    else payableAmountMicros > 0 且 UNPAID 且未过期
        Note over C: 若已有未过期 WECHAT_NATIVE PENDING 交易且带 codeUrl，直接复用展示；否则自动发起 POST /pay
        C->>API: POST /orders/:orderId/pay (WECHAT_NATIVE, newIdemKey)
        API-->>C: { order, transaction, payParams: { codeUrl } }
        C->>QR: toDataURL(codeUrl)
        QR-->>C: 本地 PNG/SVG DataURL
        loop 每 3 秒轮询 (离开 UNPAID / 过期 / 卸载即停)
            C->>API: GET /orders/:orderId
            API-->>C: paymentStatus === PAID -> 停轮询并收敛成功态
        end
        opt 用户点击「我已支付，刷新状态」
            C->>API: POST /orders/:orderId/sync-status
            alt HTTP 200 且 throttled === true
                API-->>C: 返回 { order, synced: false, throttled: true } -> 启动 5 秒按钮冷却倒计时
            else 返回最新状态
                API-->>C: 更新订单态（若 PAID 则收敛成功态）
            end
        end
    end
```

#### 2.1.3 接口设计（后端增量变更）

仅对既有 994 接口做向后兼容增量与缺陷补齐：

1. **`GET /api/v1/merchant/orders`**（权限：`billing.view`）
   - 新增可选 Query：`createdFrom?: string`（ISO 8601 DateTime，如 `2026-12-01T00:00:00.000Z`）、`createdTo?: string`（ISO 8601 DateTime）。
   - 校验：两者同传且 `new Date(createdFrom) > new Date(createdTo)` 时抛出 `400 VALIDATION_FAILED`（「开始时间不能晚于结束时间」）。
   - SQL 条件：`createdFrom` → `gte(orders.createdAt, filter.createdFrom)`；`createdTo` → `lte(orders.createdAt, filter.createdTo)`（闭区间）。
2. **`POST /api/v1/merchant/orders/:orderId/pay`**（权限：`billing.manage`，允许 `FROZEN_READONLY`）
   - 补齐 `ZERO_AMOUNT` 渠道直通结算（修复 DR-01）：当 `channelCode === 'ZERO_AMOUNT'` 且订单为 `UNPAID`、`payableAmountMicros === 0` 时，在事务外校验并通过 `settlement.settlePaidTransactionLocked` 立即完成结算与履约，直接返回 `{ order(PAID), transaction(SUCCEEDED), payParams: { mode: 'ZERO_AMOUNT' } }`。
3. **`GET /api/v1/admin/orders` & `GET /api/v1/admin/orders/:orderId`**（权限：`admin.overview.read` | `admin.tenants.manage` | `admin.orders.manage`）
   - `readGuard` 补入 `'admin.orders.manage'`，与管理端路由权限完全对称（修复 DR-04）。
   - `GET /admin/orders` 新增可选 Query：`createdFrom?: string`、`createdTo?: string`（校验规则同上）。
   - 响应项增量：每条订单对象新增 `hasDuplicatePaid: boolean`（通过单条 SQL `EXISTS (SELECT 1 FROM payment_transactions pt WHERE pt.order_id = orders.id AND pt.status = 'DUPLICATE_PAID')` 派生，零 N+1）。
4. **其余 994 既有接口零改动直接复用**：
   - 商家端：`GET /orders/:orderId`、`POST /orders/:orderId/sync-status`（返回 `{ order, synced, throttled }`）、`POST /orders/:orderId/close`
   - 管理端：`POST /orders/:orderId/retry-fulfillment`、`POST /orders/:orderId/resolve-conflict`、`POST /orders/:orderId/refunds`、`POST /orders/:orderId/refunds/:refundId/sync-status`

---

### 2.2 配置变更

无新增环境变量或外部配置项。

---

### 2.3 分模块详细设计

#### 2.3.1 `packages/shared`：订单共享契约与微元金额工具

- **新增文件**：`packages/shared/src/orders.ts`，并在 `packages/shared/src/index.ts` 重新导出。
- **职责**：
  1. 导出前后端共享 DTO 类型（`OrderItemSnapshotDto`、`OrderSummaryDto`、`PaymentTransactionDto`、`RefundOrderDto`、`OrderDetailDto`、`InitiatePaymentResponseDto`）。
  2. 导出无浮点误差的微元换算纯函数：`formatMicrosToYuan(micros: number): string`（如 `99000000` → `'99.00'`，`0` → `'0.00'`）与 `parseYuanToMicros(input: string): number | null`（严格正则 `/^\d+(\.\d{1,2})?$/` 拆分整元与小数分，返回整数微元或 `null`）。
  3. 导出全部枚举的中文显示名与语义色相映射常量（`ORDER_PAYMENT_STATUS_META`、`ORDER_FULFILLMENT_STATUS_META`、`PAYMENT_TX_STATUS_META`、`REFUND_ORDER_STATUS_META`、`PAYMENT_CHANNEL_LABELS`），严格对齐 PRD §8。

#### 2.3.2 `packages/db` + `apps/api`：日期区间筛选、双付标记、零元单直通与权限对齐

- **修改 `packages/db/src/repositories/order.repository.ts`**：
  - `ListOrdersFilter` 增加 `createdFrom?: Date`、`createdTo?: Date`、`includeDuplicatePaidFlag?: boolean`。
  - `listOrders` 在 `conditions` 中追加 `gte(orders.createdAt, filter.createdFrom)` 与 `lte(orders.createdAt, filter.createdTo)`。
  - 当 `filter.includeDuplicatePaidFlag === true` 时，查询同时 select `hasDuplicatePaid: sql<boolean>\`EXISTS (...)\`` 并平铺返回 `items`（类型兼容 `OrderRow & { hasDuplicatePaid?: boolean }`）。
- **修改 `apps/api/src/modules/order/order.store.ts` & `order.service.ts`**：
  - `OrderEntity` 增加可选只读字段 `readonly hasDuplicatePaid?: boolean`；**`order.store.ts` 的 `toOrderEntity` 显式透传 `hasDuplicatePaid`**（修复 DR-04）。
  - `listAdminOrders` 透传 `includeDuplicatePaidFlag: true` 及 `createdFrom`/`createdTo`；`listMerchantOrders` 透传 `createdFrom`/`createdTo`（不开启 `includeDuplicatePaidFlag`）。
  - **`initiatePayment` 补齐 `ZERO_AMOUNT` 直通结算**（修复 DR-01）：当 `input.channelCode === 'ZERO_AMOUNT'` 时，落库 `PENDING` 交易后立即调用 `settlement.settlePaidTransactionLocked` 完成 0 元直通入账与履约，直接返回 `{ order: settled.order, transaction: latestTx, payParams: { mode: 'ZERO_AMOUNT' } }`。
- **修改 `apps/api/src/modules/order/merchant-order.routes.ts` & `admin-order.routes.ts`**：
  - Query Zod Schema 增加 `createdFrom` / `createdTo`（支持空串预处理为 `undefined`，使用 `z.coerce.date()`），并通过 `.superRefine` 校验 `createdFrom <= createdTo`。
  - **`admin-order.routes.ts` 的 `readGuard` 补入 `'admin.orders.manage'`**（修复 DR-04），使前后端读权限对称。

#### 2.3.3 `packages/ui`：L2 组件 `Accordion` 与 `DatePicker / DateRange`

- **新增 `packages/ui/src/accordion.tsx`**：
  - 导出 `Accordion`（支持 `type: 'single' | 'multiple'`、`collapsible?: boolean`、`defaultValue` / `value` / `onValueChange`、`items: readonly AccordionItemData[]`）。
  - 样式全部使用 semantic token（水平 `border-hairline` 分隔、`duration-200 motion-reduce:transition-none`、聚焦环与 `Button` 一致），零颜色字面量。
  - 完整键盘交互：`ArrowDown` / `ArrowUp` 循环移动焦点至相邻项，`Home` / `End` 跳首尾项，`Enter` / `Space` 切换展开态。
- **新增 `packages/ui/src/date-picker.tsx`**：
  - 导出 `DatePicker`（单日选择：`value: string | null`、`onChange`、`placeholder`、`minDate`、`maxDate`、`disabled`、`size`）与 `DateRange`（区间选择：`value: { from: string | null; to: string | null }`、`onChange`、`presets` 默认内置「近 7 天 / 近 30 天 / 本月」、悬停预览高亮、一键清空）。
  - 内部复用 `@radix-ui/react-popover`（已安装）、`control-styles.ts`（外壳高度/圆角/描边/聚焦环与 `TextInput` 完全一致）及 `Intl.DateTimeFormat('zh-CN')`；日期值使用 `YYYY-MM-DD` 本地日历字符串，避免时区漂移。
- **更新 `packages/ui/src/index.tsx`**：导出 `Accordion`、`DatePicker`、`DateRange` 及其 Props 类型。
- **更新画廊**：在 `apps/web-admin/src/gallery/registry.ts` 的 `covers` 中登记 `'Accordion'`, `'DatePicker'`, `'DateRange'`，并在画廊分区补充交互状态样张（通过门禁 U5）。
- **更新组件目录**：按 FR-C03 更新 `.agents/skills/lingshu-ui-ux/references/component-catalog.md`（`Accordion`、`DatePicker` / `DateRange` 移入 L1 已实现；`Upload` 归属调整为 `987`）。

#### 2.3.4 `apps/web-merchant`：订单中心、双形态收银台与分层异常处理

- **底层通用异常分发（修改 `apps/web-merchant/src/api-client.ts`）**：
  - 新增轻量 `handleMerchantApiError(err, options?)`（约 25 行）：按 `ErrorCode` 分发调用方声明的 `byCode` 回调；未声明的系统/业务异常统一走 `onFallback`（默认 `toast.error`），消除业务层重复 `try/catch` 样板（D-07）。
- **模块拆分（严格控每文件 ≤ 300 行）**：
  1. `apps/web-merchant/src/api/order-api.ts`：封装 5 个商家端接口（`listOrders`、`getOrderDetail`、`initiatePayment`、`syncOrderStatus`、`closeOrder`），复用 `merchantFetch`；在 `initiatePayment` 与 `closeOrder` 中将并发状态跃迁码（`ORDER_ALREADY_PAID` / `ORDER_CLOSED` / `ORDER_EXPIRED`）收敛为强类型判别联合返回（`PayActionResult` / `CloseOrderActionResult`），业务组件零重复 `catch`（DR-03, D-07）。
  2. `apps/web-merchant/src/pages/orders/MerchantOrdersPage.tsx`：`/settings/orders` 主页面——筛选栏（支付状态 `SelectInput`、履约状态 `SelectInput`、日期区间 `DateRange`、重置按钮）、`DataTable`、`Pagination`，点击打开详情抽屉或唤起 `OrderCashierModal`。
  3. `apps/web-merchant/src/pages/orders/MerchantOrderDetailDrawer.tsx`：520px 右侧 `Drawer`——状态头部、价格三元组 `Surface`、`Accordion` 折叠商品明细快照与 1:N 支付/退款流水、底部按权限裁剪操作区。
  4. `apps/web-merchant/src/components/cashier/OrderCashierContent.tsx`：收银台核心状态机与视图——管理订单加载、**优先复用已有未过期 `WECHAT_NATIVE PENDING` 交易的 `payParamsSnapshot.codeUrl`**（DR-05）、倒计时、本地 `qrcode` 渲染、3 秒轮询、基于 `res.throttled === true` 的 5 秒节流冷却（DR-02）、零元单直通、重新获取二维码、关单 `AlertDialog` 二次确认及权限/冻结态拦截。
  5. `apps/web-merchant/src/components/cashier/OrderCashierModal.tsx`：复用 `Modal`（宽 480px）包裹 `OrderCashierContent`，提供 `open` / `orderId` / `onOpenChange` / `onPaidSuccess` / `onOrderClosed` 标准化接口供全端复用。
  6. `apps/web-merchant/src/pages/orders/CashierPage.tsx`：独立直达路由 `/cashier/:orderId`（居中 `max-w-[520px]` 单列白卡 + 返回「订单与账单」链接），包裹 `OrderCashierContent`。
- **路由接入**：
  - `apps/web-merchant/src/router/routes.tsx`：`MERCHANT_SETTINGS_ROUTES` 新增 `id: 'orders'`, `path: '/settings/orders'`, `label: '订单与账单'`, `permission: 'billing.view'`。
  - `apps/web-merchant/src/App.tsx`：在 `/settings` 子路由挂载 `MerchantOrdersPage`，新增独立路由 `/cashier/:orderId`（`MerchantRouteGuard requiredPermissions={['billing.view']}`）。

#### 2.3.5 `apps/web-admin`：跨租户订单与退款运维工作台

- **底层通用异常分发（修改 `apps/web-admin/src/api-client.ts`）**：
  - 对称新增 `handleAdminApiError(err, options?)`，统一兜底未声明异常（D-07）。
- **模块拆分（严格控每文件 ≤ 300 行）**：
  1. `apps/web-admin/src/api/order-api.ts`：封装 6 个管理端接口（`listOrders`、`getOrderDetail`、`retryFulfillment`、`resolveConflict`、`createRefund`、`syncRefundStatus`），复用 `adminFetch`。
  2. `apps/web-admin/src/pages/orders/AdminOrdersPage.tsx`：`/orders` 主页面——顶部 4 项 `SegmentedControl`（「全部」「履约失败」「状态冲突」「极端双付」）、多维筛选栏（租户 ID / 订单号 / 外部交易号 / 支付状态 / 履约状态 / 日期区间 `DateRange` / 业务域与类型）、`DataTable`（含 `hasDuplicatePaid` 红色预警 `StatusBadge`）与 `Pagination`。
  3. `apps/web-admin/src/pages/orders/AdminOrderDetailDrawer.tsx`：640px 右侧 `Drawer`——顶部异常 `InlineCallout`、价格三元组、`Accordion`（商品快照 / `bizPayload` / `bizSnapshot` 只读 JSON）、1:N 支付流水 `LightTable`（高亮主成交与 `DUPLICATE_PAID`，行内挂载「退还多付款」）、1:N 退款记录 `LightTable`（`PENDING` 行内挂载「同步状态」）、底部按状态与写权限挂载操作按钮。
  4. `apps/web-admin/src/pages/orders/AdminOrderActionModals.tsx`：收敛三个运维弹窗（`RetryFulfillmentModal`、`ResolveConflictModal`、`CreateRefundModal`），分别校验说明长度（2~500 / 2~200）、退款整数微元上限与参数级稳定 `idempotencyKey`。
- **路由接入**：
  - `apps/web-admin/src/router/routes.tsx`：`ADMIN_NAV_GROUPS` 的 `tenants-customers` 分组新增 `id: 'orders'`, `label: '订单与退款'`, `path: '/orders'`, `requiredPermissions: ['admin.overview.read', 'admin.tenants.manage', 'admin.orders.manage']`, `implemented: true`。
  - `apps/web-admin/src/App.tsx`：注册 `/orders` 路由并指向 `AdminOrdersPage`。

---

### 2.4 供评审的代码设计（for review check）

> 以下为**拟议代码设计示意**（尚未写入生产源码，未执行运行验证），重点展开金额整数换算、后端日期与双付标记 SQL、收银台轮询/节流/幂等核心逻辑、双端权限与退款守门等高风险正确性分支。

#### 2.4.1 金额微元整数解析纯函数（拟新增：`packages/shared/src/orders.ts`）

```ts
export const MICROS_PER_FEN = 10_000;
export const MICROS_PER_YUAN = 1_000_000;

/** 整数微元转展示用元字符串（固定两位小数，如 99000000 -> "99.00"） */
export function formatMicrosToYuan(micros: number): string {
  const safe = Number.isSafeInteger(micros) ? micros : 0;
  const sign = safe < 0 ? '-' : '';
  const absFen = Math.trunc(Math.abs(safe) / MICROS_PER_FEN);
  const yuan = Math.trunc(absFen / 100);
  const fen = absFen % 100;
  return `${sign}${yuan}.${String(fen).padStart(2, '0')}`;
}

/**
 * 用户输入的元字符串严格解析为整数微元（拒绝浮点运算与超两位小数）
 * 合法例："0.01" -> 10_000, "19.9" -> 19_900_000, "100" -> 100_000_000
 * 非法例："", "-1", "0", "1.234", "1e2" -> 返回 null
 */
export function parsePositiveYuanToMicros(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const [yuanPart, decPart = ''] = trimmed.split('.');
  const yuan = Number(yuanPart);
  const fen = Number(decPart.padEnd(2, '0'));
  if (!Number.isSafeInteger(yuan) || !Number.isSafeInteger(fen)) return null;
  const totalFen = yuan * 100 + fen;
  if (totalFen <= 0) return null;
  const micros = totalFen * MICROS_PER_FEN;
  return Number.isSafeInteger(micros) ? micros : null;
}
```

#### 2.4.2 后端日期/双付查询增量与零元单直通结算（拟修改：`order.repository.ts` / `order.store.ts` / `order.service.ts`）

```ts
// 1. order.repository.ts：单条 SQL EXISTS，零 N+1
if (filter.createdFrom) conditions.push(gte(orders.createdAt, filter.createdFrom));
if (filter.createdTo) conditions.push(lte(orders.createdAt, filter.createdTo));

const duplicatePaidExpr = sql<boolean>`EXISTS (
  SELECT 1 FROM payment_transactions pt
  WHERE pt.order_id = ${orders.id} AND pt.status = 'DUPLICATE_PAID'
)`;

const items = filter.includeDuplicatePaidFlag
  ? (
      await tx
        .select({ order: orders, hasDuplicatePaid: duplicatePaidExpr })
        .from(orders)
        .where(whereClause)
        .orderBy(desc(orders.createdAt))
        .limit(filter.pageSize)
        .offset(offset)
    ).map((row) => ({ ...row.order, hasDuplicatePaid: Boolean(row.hasDuplicatePaid) }))
  : await tx
      .select()
      .from(orders)
      .where(whereClause)
      .orderBy(desc(orders.createdAt))
      .limit(filter.pageSize)
      .offset(offset);

// 2. order.store.ts：toOrderEntity 显式透传 hasDuplicatePaid（修复 DR-04）
// ...(typeof row.hasDuplicatePaid === 'boolean' ? { hasDuplicatePaid: row.hasDuplicatePaid } : {})

// 3. order.service.ts：initiatePayment 补齐 ZERO_AMOUNT 渠道直通结算（修复 DR-01）
if (input.channelCode === 'ZERO_AMOUNT') {
  const settled = await settlement.settlePaidTransactionLocked({
    tenantId: ctx.tenantId,
    orderId: order.id,
    txId: createdTx.id,
    result: {
      outTradeNo: createdTx.outTradeNo,
      providerTransactionId: `zero_${createdTx.id}`,
      paidAmountMicros: 0,
      paidAt: new Date(),
      tradeState: 'PAID',
    },
    traceId: ctx.traceId,
    actorUserId: ctx.userId,
  });
  const latestTx = (await deps.orderStore.runInTenantTx(ctx.tenantId, (tx) =>
    deps.orderStore.findTransactionById(tx, ctx.tenantId, createdTx.id),
  ))!;
  return { order: settled.order, transaction: latestTx, payParams: { mode: 'ZERO_AMOUNT' } };
}
```

#### 2.4.3 前端两层通用异常处理与收银台状态机（拟修改 `api-client.ts`，拟新增 `order-api.ts` / `OrderCashierContent.tsx`）

```ts
// 1. apps/web-merchant/src/api-client.ts：底层通用异常分发器（D-07）
export function handleMerchantApiError(
  err: unknown,
  options?: {
    readonly byCode?: Partial<Record<ErrorCode, (err: MerchantApiError) => void>>;
    readonly onFallback?: (message: string, err: unknown) => void;
  },
): void {
  if (err instanceof MerchantApiError) {
    const handler = err.code !== 'NETWORK_ERROR' ? options?.byCode?.[err.code] : undefined;
    if (handler) {
      handler(err);
      return;
    }
    if (options?.onFallback) options.onFallback(err.message, err);
    else toast.error(err.message);
    return;
  }
  const msg = err instanceof Error ? err.message : '操作失败，请稍后重试';
  if (options?.onFallback) options.onFallback(msg, err);
  else toast.error(msg);
}

// 2. apps/web-merchant/src/api/order-api.ts：领域层收敛并发状态跃迁（DR-03, D-07）
export type PayActionResult =
  | { readonly kind: 'ok'; readonly data: InitiatePaymentResponseDto }
  | { readonly kind: 'already_paid'; readonly message: string }
  | { readonly kind: 'state_changed'; readonly code: 'ORDER_CLOSED' | 'ORDER_EXPIRED'; readonly message: string };

export async function initiateOrderPayment(
  orderId: OrderId,
  body: { channelCode: PaymentChannelCode; idempotencyKey: string },
): Promise<PayActionResult> {
  try {
    const data = await merchantFetch<InitiatePaymentResponseDto>(`/api/v1/merchant/orders/${orderId}/pay`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    return { kind: 'ok', data };
  } catch (err) {
    if (err instanceof MerchantApiError && err.code === 'ORDER_ALREADY_PAID') {
      return { kind: 'already_paid', message: err.message };
    }
    if (err instanceof MerchantApiError && (err.code === 'ORDER_CLOSED' || err.code === 'ORDER_EXPIRED')) {
      return { kind: 'state_changed', code: err.code, message: err.message };
    }
    throw err; // 未定义异常继续冒泡交由 handleMerchantApiError 统一兜底
  }
}

// 3. OrderCashierContent.tsx：复用已有 PENDING 二维码（DR-05）、零重复 catch 与节流响应判断（DR-02）
function findReusableNativeCodeUrl(detail: OrderDetailDto): string | null {
  const pending = detail.transactions.find(
    (tx) => tx.status === 'PENDING' && tx.channelCode === 'WECHAT_NATIVE',
  );
  const codeUrl = pending?.payParamsSnapshot?.codeUrl;
  return typeof codeUrl === 'string' && codeUrl.length > 0 ? codeUrl : null;
}

async function handleInitiatePay(channelCode: 'WECHAT_NATIVE' | 'ZERO_AMOUNT') {
  if (isWriteBlocked || submitting) return;
  setSubmitting(true);
  setInlineError(null);
  try {
    const idempotencyKey = `pay_ui_${orderId}_${crypto.randomUUID().slice(0, 12)}`;
    const result = await merchantOrderApi.initiatePayment(orderId, { channelCode, idempotencyKey });
    if (result.kind === 'already_paid') {
      const latest = await refreshDetail();
      toast.success(result.message);
      if (latest) onPaidSuccess?.(latest.order);
      return;
    }
    if (result.kind === 'state_changed') {
      await refreshDetail();
      toast.info(result.message);
      return;
    }
    if (result.data.order.paymentStatus === 'PAID') {
      await refreshDetail();
      onPaidSuccess?.(result.data.order);
      return;
    }
    const codeUrl = typeof result.data.payParams.codeUrl === 'string' ? result.data.payParams.codeUrl : '';
    if (!codeUrl) throw new Error('支付二维码参数缺失，请点击重新获取');
    setQrDataUrl(await QRCode.toDataURL(codeUrl, { width: 200, margin: 2 }));
    await refreshDetail();
  } catch (err) {
    handleMerchantApiError(err, { onFallback: (msg) => setInlineError(msg) });
  } finally {
    setSubmitting(false);
  }
}

// 主动查单：严格按 order.service.ts:532 返回的 HTTP 200 { throttled: true } 启动冷却（DR-02）
async function handleSyncStatus() {
  if (syncCooldown > 0 || syncing) return;
  setSyncing(true);
  try {
    const res = await merchantOrderApi.syncOrderStatus(orderId);
    await refreshDetail();
    if (res.throttled) {
      setSyncCooldown(5);
      toast.info('刷新过于频繁，请稍候再试');
      return;
    }
    if (res.order.paymentStatus === 'PAID') {
      onPaidSuccess?.(res.order);
    } else {
      toast.info('暂未检测到支付完成，如刚完成付款请稍候再试');
    }
  } catch (err) {
    handleMerchantApiError(err, { onFallback: (msg) => setInlineError(msg) });
  } finally {
    setSyncing(false);
  }
}
```

#### 2.4.4 管理端退款弹窗幂等键与双付隔离逻辑（拟新增：`apps/web-admin/src/pages/orders/AdminOrderActionModals.tsx`）

```ts
// 退款目标判别：常规退款 vs 极端双付专属退款
export type RefundModalTarget =
  | { readonly mode: 'regular'; readonly maxRefundableMicros: number }
  | { readonly mode: 'duplicate'; readonly tx: PaymentTransactionDto };

// 关键不变量：同一组 (orderId, targetTxId, amountMicros) 重试复用同一 idempotencyKey，防网络超时双击重复退费
const idempotencyKeyRef = useRef<{ signature: string; key: string } | null>(null);

function resolveRefundIdempotencyKey(signature: string): string {
  if (idempotencyKeyRef.current?.signature === signature) {
    return idempotencyKeyRef.current.key;
  }
  const key = `rfd_ui_${order.id}_${crypto.randomUUID().slice(0, 12)}`;
  idempotencyKeyRef.current = { signature, key };
  return key;
}

// 常规退款前置判定（对齐 994 order.rules.ts）
const canRetryFulfillment =
  canManageOrders && order.paymentStatus === 'PAID' && order.fulfillmentStatus === 'FAILED';
const canResolveConflict =
  canManageOrders && order.fulfillmentStatus === 'CONFLICT';
const remainingRefundableMicros = Math.max(0, order.payableAmountMicros - order.refundedAmountMicros);
const canRegularRefund =
  canManageOrders &&
  (order.paymentStatus === 'PAID' || order.paymentStatus === 'PARTIAL_REFUNDED') &&
  remainingRefundableMicros > 0 &&
  order.paidTxId !== null;
```

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| --- | --- | --- | --- |
| 商家扫码后立即关闭弹窗或跳转页面，定时器未清理 | 后台持续轮询产生无效请求与内存泄漏 | `useEffect` 清理函数强制 `clearInterval` + `cancelled` 标记忽略过期响应 | 收银台卸载/关闭单测验证定时器清除 |
| 退款输入金额使用浮点乘法转换微元（如 `19.99 * 1e6`） | 精度漂移导致后端 `validateChannelAmount` 拒绝或金额差 1 微元 | 统一走 `parsePositiveYuanToMicros` 纯整数字符串解析，拒绝非法小数位 | `packages/shared` 金额边界单测覆盖 |
| 管理端「全部」列表勾选 `hasDuplicatePaid` 派生查询性能 | 大数据量下子查询变慢 | `payment_transactions` 已在 `(order_id, status)` / `order_id` 具备索引，且分页 `LIMIT 20` 仅对当前页最多 20 行计算 `EXISTS` | PG 集成测试验证查询正确性与耗时 |
| 新增 `Accordion` / `DatePicker` / `DateRange` 未遵守 U4/U5 门禁 | 构建或视觉审查失败 | `packages/ui` 严格使用 `tokens.css` 语义类、登记 `gallery/registry.ts`、`apps/*` 零颜色/字阶/圆角/阴影类与零原生控件 | `pnpm check:constraints` 全绿 + `web-design-guidelines` 逐行审计 |
| `DateRange` 本地日期转 ISO 时区跨日偏移 | 选「今天」漏掉当天早晚订单 | 前端明确按用户本地时区构造 `new Date(y, m - 1, d, 0, 0, 0, 0).toISOString()` 与 `23:59:59.999` 边界提交 | 日期工具与前后端联调单测验证 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| --- | --- | --- | --- |
| 后端 `GET /merchant/orders`、`GET /admin/orders` 新增可选参数 `createdFrom`/`createdTo` 与管理端可选响应字段 `hasDuplicatePaid` | 100% 向后兼容：新增参数均为可选，未传时与原行为一致；管理端新增只读字段不影响既有调用方 | 无 breaking change | 建议后端先发版（或同批发布），前端随后启用日期筛选与双付预警徽章 |
| `@lingshu/ui` 新增导出 `Accordion`、`DatePicker`、`DateRange` | 100% 向后兼容：纯增量导出，不修改既有 L1 组件签名 | 无 breaking change | Monorepo 同步构建即可 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改） | 前置依赖 | 交付物与验收条件 |
| --- | --- | --- | --- | --- |
| T-01 | `packages/shared`（D-05） | 新增：`packages/shared/src/orders.ts`、`packages/shared/src/orders.test.ts`<br>修改：`packages/shared/src/index.ts` | 无 | 订单共享 DTO、状态语义映射与微元整数换算纯函数及单测通过（覆盖 AC-03/09 金额精度） |
| T-02 | `packages/db` + `apps/api`（FR-02, D-04, DR-01, DR-04） | 修改：`packages/db/src/repositories/order.repository.ts`、`apps/api/src/modules/order/domain/order.types.ts`、`apps/api/src/modules/order/order.store.ts`、`apps/api/src/modules/order/order.service.ts`、`apps/api/src/modules/order/merchant-order.routes.ts`、`apps/api/src/modules/order/admin-order.routes.ts`、`apps/api/src/modules/order/order-center.integration.test.ts` | T-01 | 双端 `GET /orders` 支持 `createdFrom`/`createdTo` 闭区间筛选与非法区间 400；管理端返回 `hasDuplicatePaid`（`toOrderEntity` 透传）且 `readGuard` 补入 `admin.orders.manage`；`initiatePayment(ZERO_AMOUNT)` 补齐直通结算；PG 真库集成测试通过（AC-02, AC-05） |
| T-03 | `packages/ui` + 画廊（FR-01, FR-C03, D-03） | 新增：`packages/ui/src/accordion.tsx`、`packages/ui/src/date-picker.tsx`、`packages/ui/src/l2-order-components.test.tsx`<br>修改：`packages/ui/src/index.tsx`、`apps/web-admin/src/gallery/registry.ts`、画廊样张文件、`.agents/skills/lingshu-ui-ux/references/component-catalog.md` | 无 | 交付 `Accordion`、`DatePicker`、`DateRange`，含完整键盘单测与画廊状态矩阵；U1–U5 门禁全绿（AC-01） |
| T-04 | `apps/web-merchant` 订单中心与通用异常分发（FR-03, FR-04, FR-C01, D-06, D-07） | 新增：`apps/web-merchant/src/api/order-api.ts`、`apps/web-merchant/src/pages/orders/MerchantOrdersPage.tsx`、`apps/web-merchant/src/pages/orders/MerchantOrderDetailDrawer.tsx`<br>修改：`apps/web-merchant/src/api-client.ts`、`apps/web-merchant/src/router/routes.tsx`、`apps/web-merchant/src/App.tsx` | T-01, T-02, T-03 | 新增 `handleMerchantApiError` 通用分发器与 `order-api.ts` 并发状态跃迁收敛；`/settings/orders` 筛选/分页/空错态/详情抽屉与 `Accordion` 1:N 流水完整可用（AC-03） |
| T-05 | `apps/web-merchant` 双形态收银台（FR-05, FR-10, D-01, D-02, DR-02, DR-03, DR-05） | 新增：`apps/web-merchant/src/components/cashier/OrderCashierContent.tsx`、`apps/web-merchant/src/components/cashier/OrderCashierModal.tsx`、`apps/web-merchant/src/pages/orders/CashierPage.tsx`、`apps/web-merchant/src/pages/orders/MerchantOrders.test.tsx`<br>修改：`apps/web-merchant/src/App.tsx` | T-04 | 弹窗与 `/cashier/:orderId` 双形态可用；优先复用已有 `PENDING` 二维码、本地 `qrcode`、轮询、基于 `res.throttled` 节流冷却、重拉支付、零元直通、关单与角色/冻结态测试全绿（AC-04, AC-05, AC-06） |
| T-06 | `apps/web-admin` 订单与退款运维工作台（FR-06~FR-10, FR-C02, D-06, D-07） | 新增：`apps/web-admin/src/api/order-api.ts`、`apps/web-admin/src/pages/orders/AdminOrdersPage.tsx`、`apps/web-admin/src/pages/orders/AdminOrderDetailDrawer.tsx`、`apps/web-admin/src/pages/orders/AdminOrderActionModals.tsx`、`apps/web-admin/src/pages/orders/AdminOrders.test.tsx`<br>修改：`apps/web-admin/src/api-client.ts`、`apps/web-admin/src/router/routes.tsx`、`apps/web-admin/src/App.tsx` | T-01, T-02, T-03 | 新增 `handleAdminApiError` 通用分发器；`/orders` 4 项异常快捷视图、多维检索、排障抽屉、重试履约、冲突处置、常规/双付原路退款、退款状态同步与读写权限隔离测试全绿（AC-07, AC-08, AC-09, AC-10） |
| T-07 | 全仓静态门禁与可访问性逐行审计（NFR-02, NFR-03, NFR-05） | 无源码变更（缺陷修复归入对应模块） | T-01~T-06 | `pnpm check:constraints`、`pnpm typecheck`、`pnpm test`、`pnpm build` 全绿；按 `.agents/skills/web-design-guidelines/references/command.md` 完成离线逐行审计且 P0/P1 清零（AC-11） |
