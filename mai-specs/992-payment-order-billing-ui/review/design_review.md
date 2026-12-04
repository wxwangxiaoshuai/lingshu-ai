# 技术方案评审报告：992 支付订单中心与通用收银台前端

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)（基线 `main @ 3b54e47`） | 需求真源：[PRD.md](../spec/PRD.md) | 评审日期：2026-12-04

[返回需求简报](../BRIEF.md) | [技术设计方案](../design/TECH_DESIGN.md)

## 1. 总体结论

- **二轮复评结论（2026-12-04）**：**通过（Approved for Implementation）**
- **一轮评审结论（历史记录）**：需要修改（Revise Required，含 1 项 P0、3 项 P1、1 项 P2）
- **复评依据**：
  - 核对修订后的 [TECH_DESIGN.md](../design/TECH_DESIGN.md) 与同步刷新的 [TECH_DESIGN.html](../design/TECH_DESIGN.html)，一轮全部 5 项问题（`DR-01` ~ `DR-05`）均已在架构决策、接口契约、供评审代码与任务分解（`T-02` / `T-04` / `T-05` / `T-06`）中完整闭环。
  - 同时按用户确认沉淀了**前端两层通用异常处理范式**（`D-07`：底层 `handleMerchantApiError` / `handleAdminApiError` + 领域层 `order-api.ts` 并发状态跃迁判别联合），消除了前端业务组件重复 `catch` 样板，无新增第三方依赖、无过度设计，具备直接进入代码实施（`my-implement-code`）的条件。

---

## 1.1 二轮复核闭环表

| 编号 | 级别 | 复核状态 | 修订落盘位置与核验依据 |
|---|---|---|---|
| DR-01 | P0 | **已闭环** | `TECH_DESIGN.md` §2.1.3、§2.3.2、§2.4.2 与 `T-02` 已补齐 `order.service.ts` `initiatePayment(ZERO_AMOUNT)` 直通结算（调用 `settlement.settlePaidTransactionLocked`）及 PG 真库集成测试要求。 |
| DR-02 | P1 | **已闭环** | `TECH_DESIGN.md` §2.1.1 补齐 `SyncOrderStatusResponseDto`，§2.1.2 时序图与 §2.4.3 `handleSyncStatus` 已修正为基于 HTTP 200 `res.throttled === true` 启动 5 秒按钮冷却。 |
| DR-03 | P1 | **已闭环（架构升级）** | 新增 `D-07` 前端两层通用异常处理范式：§2.3.4 / §2.4.3 在 `api-client.ts` 沉淀 `handleMerchantApiError` / `handleAdminApiError`，并在 `order-api.ts` 将 `ORDER_ALREADY_PAID` / `ORDER_CLOSED` / `ORDER_EXPIRED` 收敛为 `PayActionResult` 判别联合，业务组件零重复 `catch`。 |
| DR-04 | P1 | **已闭环** | `TECH_DESIGN.md` §2.1.3、§2.3.2、§2.4.2 与 `T-02` 已明确 `admin-order.routes.ts` `readGuard` 补入 `'admin.orders.manage'`，且 `order.store.ts` `toOrderEntity` 显式透传 `hasDuplicatePaid`。 |
| DR-05 | P2 | **已闭环** | `TECH_DESIGN.md` §2.3.4、§2.4.3（`findReusableNativeCodeUrl`）与 `T-05` 已明确初始化优先复用已有未过期 `WECHAT_NATIVE PENDING` 交易的 `codeUrl`。 |

---

## 2. 一轮关键发现与分级评审意见（历史归档）

| 编号 | 级别 | 涉及模块/章节 | 核验证据（源码与方案定位） | 触发条件与影响 | 可执行修正动作 |
|---|---|---|---|---|---|
| DR-01 | **P0（阻断）** | 后端 `order.service.ts` + 商家收银台（TECH_DESIGN §2.1.3, §2.4.3 / PRD FR-05, AC-05） | 1. `apps/api/src/modules/order/order.service.ts:390-444`：零元单直通结算（`settlement.settlePaidTransactionLocked`）仅存在于 `createOrder`；<br>2. `order.service.ts:133-248`：`initiatePayment` 对 `ZERO_AMOUNT` 仅调 `channel.createPrepay`（返回 `{ mode: 'ZERO_AMOUNT' }`），**未触发结算履约**，订单仍停留在 `UNPAID`；<br>3. `zero-amount.adapter.ts:70`：`ZERO_AMOUNT` 不接收外部异步回调。 | 任意 `UNPAID` 0 元订单进入收银台点击「确认 0 元开通」调用 `POST /pay (ZERO_AMOUNT)` 后，后端返回 `paymentStatus === 'UNPAID'` 且无 `codeUrl`，前端抛出“支付二维码参数缺失”，0 元单永久卡死，AC-05 必败。 | 1. 在 `TECH_DESIGN.md` §2.3.2 与任务 `T-02` 中补齐后端修复：在 `order.service.ts` 的 `initiatePayment` 中为 `channelCode === 'ZERO_AMOUNT'` 补齐直通结算逻辑（复用 `settlement.settlePaidTransactionLocked`），并在 `order-center.integration.test.ts` 补齐真库测试；<br>2. 前端兼容已由 `createOrder` 结算的 0 元单直接展示成功态。 |
| DR-02 | **P1（重要）** | 商家端收银台主动查单（TECH_DESIGN §2.1.2, §2.4.3 / PRD BR-05, AC-04） | `apps/api/src/modules/order/order.service.ts:529-548`：`syncOrderStatus` 命中节流时返回 **HTTP 200 `{ order, synced: false, throttled: true }`**，并非抛出 HTTP 429 异常。 | 按 §2.4.3 拟议代码在 `catch` 中判断 `err.httpStatus === 429`，节流冷却倒计时永远不会触发，用户高频点击「我已支付，刷新状态」将被误提示为“暂未检测到支付完成”。 | 1. 在 `packages/shared/src/orders.ts` 明确定义 `SyncOrderStatusResponseDto = { order: OrderSummaryDto; synced: boolean; throttled: boolean }`；<br>2. 修改 §2.4.3 `handleSyncStatus` 逻辑：检查 `res.throttled === true` 时启动 5 秒冷却倒计时并 `toast.info('刷新过于频繁，请稍候再试')`。 |
| DR-03 | **P1（重要）** | 商家端收银台重拉支付与关单异常处理（TECH_DESIGN §2.4.3 / PRD BF-01, FR-05） | `apps/api/src/modules/order/order.service.ts:198-200`（`initiatePayment`）与 `604-606`（`closeOrder`）：当旧活跃 `PENDING` 交易已在渠道侧支付并自动补单时，后端抛出 **`409 Conflict`（`code: 'ORDER_ALREADY_PAID'`）**，而非返回 HTTP 200 `{ order: PAID }`。 | 用户扫码支付刚完成瞬间点击「重新获取二维码」或「取消订单」时，拟议代码会进入 `catch` 把 `ORDER_ALREADY_PAID` 当普通红字报错，不刷新订单态，收银台仍停留在待支付界面。 | 在 `handleInitiatePay` 与 `handleCloseOrder` 的 `catch` 分支显式拦截 `err instanceof MerchantApiError && err.code === 'ORDER_ALREADY_PAID'`，立即调用 `refreshDetail()` 刷新订单并收敛至已支付成功态、触发 `onPaidSuccess`。 |
| DR-04 | **P1（重要）** | 管理端权限对称性与 `order.store.ts` 字段映射（TECH_DESIGN §2.3.2, §2.3.5 / PRD FR-02, FR-10） | 1. `apps/api/src/modules/order/admin-order.routes.ts:63-65`：`readGuard` 仅允许 `['admin.overview.read', 'admin.tenants.manage']`，未含 `'admin.orders.manage'`，而方案 §2.3.5 路由配置包含 `'admin.orders.manage'`；<br>2. `apps/api/src/modules/order/order.store.ts`：`listOrders` 需经 `toOrderEntity` 转换行对象，方案未说明在此处透传 `hasDuplicatePaid`。 | 1. 仅具备 `admin.orders.manage` 的角色可进页面但调 `GET /admin/orders` 会 403；<br>2. 若漏改 `toOrderEntity`，管理端列表的 `hasDuplicatePaid` 会在 Store 层被静默丢弃，导致双付预警徽章永远不显示。 | 1. 在 `T-02` 后端增量中将 `admin-order.routes.ts` 的 `readGuard` 补入 `'admin.orders.manage'`，保证前后端读权限集合一致；<br>2. 在 §2.3.2 明确 `order.store.ts` 的 `toOrderEntity` 透传 `hasDuplicatePaid`。 |
| DR-05 | **P2（建议）** | 商家端收银台已有 `PENDING` 交易复用（TECH_DESIGN §2.4.3） | §2.1.2 时序图注释提到“若已有未过期 `WECHAT_NATIVE` `PENDING` 交易且带 `codeUrl` 直接复用”，但 §2.4.3 供评审代码未体现该初始化分支。 | 若实现时未复用已有 `PENDING` 交易的 `payParamsSnapshot.codeUrl`，用户每次刷新 `/cashier/:orderId` 或重开弹窗都会无谓关闭旧交易、刷出大量 `CLOSED` 支付流水。 | 在 §2.4.3 补齐初始化复用逻辑：加载 `OrderDetailDto` 后，先查找 `transactions` 中 `status === 'PENDING' && channelCode === 'WECHAT_NATIVE' && typeof payParamsSnapshot?.codeUrl === 'string'` 的记录直接生成本地二维码，仅在不存在时自动调用 `POST /pay`。 |

---

## 3. UI 门禁与减法检查核验

- **UI 门禁（`lingshu-ui-ux` + `scripts/constraints/`）**：
  - 核查 `scripts/constraints/ui-rules.test.mjs`：U4 明确放行布局类与 `max-w-[...]`（如 `max-w-[520px]`），禁止颜色/字阶/圆角/阴影类；U5 强制要求 `packages/ui` 新增 PascalCase 导出（`Accordion`、`DatePicker`、`DateRange`）登记到 `apps/web-admin/src/gallery/registry.ts`。方案任务 `T-03` 与 `T-07` 均已正确覆盖。
  - 二维码 `payParams.codeUrl` 键名已对照 `apps/api/src/infra/payment/wechat-pay.adapter.ts:289,668` 核实无误（mock 与 prod 均为 `codeUrl`）。
- **MVP 减法检查**：
  - 保留事项均直接服务于已确认的 PRD AC（`packages/shared/src/orders.ts`、`Accordion` + `DatePicker/DateRange`、日期筛选、`hasDuplicatePaid`、双形态收银台、管理端异常与退款运维台），未发现冗余抽象或假想扩展。
- **业务测试缺口提示**：
  - 除 `T-02`（PG 真库集成测试）与 `T-05`/`T-06`（前端组件与权限单测）外，建议在实现后通过 `my-create-test-plan` 补齐“零元单直通 + 微信 mock 回调补单 + 双付专属退款”端到端业务验收用例。

---

## 4. 处置清单

- **本次必须补齐（修订 TECH_DESIGN.md 后方可进入开发）**：`DR-01`（P0）、`DR-02`（P1）、`DR-03`（P1）、`DR-04`（P1）。
- **建议同步完善**：`DR-05`（P2）。
- **保持现状**：整体模块划分、零新增 npm 依赖决策、无 DDL 变更策略与 UI 门禁配置。
