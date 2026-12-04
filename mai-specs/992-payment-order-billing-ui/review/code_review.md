# 代码评审报告：992 支付订单中心与通用收银台前端

> 评审日期：2026-12-04 | 评审对象：Feature 992 当前工作区变更（基线 `main @ 3b54e47` + 未提交 staged/unstaged/untracked 全量改动） | 有效需求来源：[PRD.md](../spec/PRD.md) | 技术方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md) | 方案评审：[design_review.md](design_review.md)

[返回需求简报](../BRIEF.md) | [技术方案](../design/TECH_DESIGN.md)

---

## 1. 总体结论

- **二轮复评结论（2026-12-04）**：**有条件合并（Approved with Conditions）**
- **一轮评审结论（历史归档）**：修改后重新审查（Changes Requested，含 3 项 P1、3 项 P2）
- **复评依据**：
  - 一轮全部 3 项 P1 阻断问题（`CR-01`、`CR-02`、`CR-03`）及 2 项 P2 建议（`CR-04`、`CR-05`）均已按最小有效方案修复并补充回归单测（`apps/web-admin/src/pages/orders/AdminOrders.test.tsx` 新增 2 组用例）。
  - 复验全仓 `pnpm check:constraints`（U1–U5 全绿）、`pnpm typecheck`（8/8）、`pnpm test`（全仓单测全绿，其中 `web-admin` 13/13、`web-merchant` 19/19、`ui` 67/67、`shared` 13/13）与 `pnpm build`（8/8 Vite 生产包全绿）全部退出码 0；`web-design-guidelines` 离线逐行审计 P0/P1 缺陷为 0。
- **合并成立条件**：
  - 本地未配置 `TEST_DATABASE_URL` / `TEST_REDIS_URL`，PG16 + Redis 7 真库集成测试 `order-center.integration.test.ts` 被条件跳过；需在连库环境或 CI 中补跑该用例确认 `AC-02` / `DR-01` 真库链路通过。

### 1.1 二轮复核闭环表

| 编号 | 级别 | 状态 | 修复落盘与复核证据 |
|---|---|---|---|
| **CR-01** | P1 | **已闭环** | `AdminOrdersPage.tsx` 已拆分为 `draftSearch` / `appliedSearch` 并经 `<form onSubmit>` +「查询」按钮触发；`AdminOrders.test.tsx` 单测验证输入中间态不触发请求、点击查询后精准传参。 |
| **CR-02** | P1 | **已闭环** | `AdminOrdersPage.tsx` 筛选栏次级行已补齐 `bizDomain` / `bizType` 输入框（带 `name`、`autoComplete="off"`、`spellCheck={false}`）并纳入重置；单测已验证透传。 |
| **CR-03** | P1 | **已闭环** | `AdminOrderDetailDrawer.tsx` 新增 `getRemainingDuplicateMicros` 扣减 `SUCCEEDED`/`PENDING` 双付退款额，已全额退还时隐藏「退还多付款」与顶部未退告警并展示「多付款已退/处理中」；`AdminOrderActionModals.tsx` 同步收窄上限为 `remainingMicros`；单测已覆盖。 |
| **CR-04** | P2 | **已闭环** | `merchant-order.routes.ts` & `admin-order.routes.ts` 拆分 `OptionalDateToQuerySchema`，对纯日期 `YYYY-MM-DD` 自动补齐 `T23:59:59.999Z` 闭区间上界。 |
| **CR-05** | P2 | **已闭环** | `OrderCashierContent.tsx` 将每秒时钟刷新条件独立为 `isActiveUnpaid`，与 3 秒接口轮询 `shouldPoll` 解耦，零元单超期可实时翻转。 |
| **CR-06** | P2 | **保留（非阻断）** | U6 超 300 行体量提示与日历网格方向键增强，不阻断本次合并，留作后续迭代优化。 |

---

## 2. 审查范围、基线与验收对齐

- **比较基线**：`HEAD = 3b54e47`（工作区 26 个已修改文件 + 15 个新增源码/测试文件，含 `packages/shared`、`packages/db`、`packages/ui`、`apps/api`、`apps/web-merchant`、`apps/web-admin` 与 `component-catalog.md`）。
- **已执行检查**：
  - `pnpm check:constraints`：退出码 0（SQL: 8, TS: 292, UI: 138；U1–U5 全绿；UI 规范校验通过）。
  - `pnpm typecheck`：退出码 0（8/8 包通过）。
  - `pnpm test`：退出码 0（`@lingshu/shared` 13、`@lingshu/ui` 67、`@lingshu/web-merchant` 19、`@lingshu/web-admin` 11 全部通过）。
  - `pnpm build`：退出码 0（8/8 包含 Vite 生产包构建成功）。
- **验收标准（AC-01 ~ AC-11）映射**：
  - **已覆盖且通过**：`AC-01`、`AC-03`、`AC-04`、`AC-05`（前端单测）、`AC-06`、`AC-07`（二轮复评已闭环）、`AC-08`、`AC-09`（二轮复评已闭环）、`AC-10`、`AC-11`。
  - **环境受限未执行**：`AC-02` & `DR-01` PG16 + Redis 7 真库集成测试（本地未配置 `TEST_DATABASE_URL` / `TEST_REDIS_URL`，被条件跳过）。

---

## 3. 关键发现（按严重度排序）

| 编号 | 级别 | 位置（`file:line`） | 触发条件与问题机制 | 影响与归因 | 最小有效修复与复验 |
|---|---|---|---|---|---|
| **CR-01** | **P1（阻断）** | `apps/web-admin/src/pages/orders/AdminOrdersPage.tsx:72-74, 104-106, 250-285` | `tenantId`、`orderIdQuery`、`outTradeNo` 三个 `TextInput` 在每次 `onChange` 立即触发 `useEffect -> loadOrders()`；而后端 `admin-order.routes.ts:23-24` 对 `tenantId` / `orderId` 使用 `TenantIdSchema` / `OrderIdSchema` 严格校验。 | 管理员在输入框键入任意未完整 ID（如输入 `ord_`）即刻触发多次 `400 VALIDATION_FAILED`，表格频繁闪红报错，实际不可用（992 新增）。 | 将文本筛选改为**显式「查询」按钮 + 回车（`<form onSubmit>`）触发**，或至少拆出 `draftFilters` / `appliedFilters` 仅在提交/重置时发请求；补单测验证输入中间态不发请求、提交后精确传参。 |
| **CR-02** | **P1（阻断）** | `apps/web-admin/src/pages/orders/AdminOrdersPage.tsx:75, 107, 249-316` | PRD FR-06 / UI-03 明确要求管理端多维筛选支持 `bizDomain`（业务域）与 `bizType`（业务类型）；当前代码声明了未接 UI 的死状态 `bizDomain`，`bizType` 完全未实现。 | 违反 FR-06 与 AC-07 契约，运维无法按业务域/类型排查跨租户订单（992 新增遗漏）。 | 在筛选栏次级行补齐 `bizDomain` 与 `bizType` 两个 `TextInput`（均加 `autoComplete="off"`、`spellCheck={false}`），透传至 `adminOrderApi.listOrders` 并在「重置全部筛选」一并清空；补单测断言。 |
| **CR-03** | **P1（阻断）** | `apps/web-admin/src/pages/orders/AdminOrderDetailDrawer.tsx:108, 184, 335-343`<br>`apps/web-admin/src/pages/orders/AdminOrderActionModals.tsx:188-191` | 判断 `DUPLICATE_PAID` 流水是否展示告警与「退还多付款」时，仅判断 `tx.status === 'DUPLICATE_PAID'`，未扣减 `detail.refunds` 中针对该 `paymentTransactionId` 且状态为 `SUCCEEDED` / `PENDING` 的已有双付退款额。 | 某笔双付流水已全额退还（或退款处理中）后，顶部仍报红且行内仍显示「退还多付款」，弹窗默认再次填入全额，点击后被后端报错拦截（992 新增）。 | 按 `tx.id` 聚合 `detail.refunds` 中 `status === 'SUCCEEDED' || status === 'PENDING'` 的已占退款额，计算 `remainingDupMicros = Math.max(0, tx.amountMicros - usedMicros)`；仅当 `remainingDupMicros > 0` 才展示「退还多付款」与顶部未退双付计数，并将 `remainingDupMicros` 传入弹窗作为上限；补单测覆盖已退双付场景。 |
| **CR-04** | **P2（建议）** | `apps/api/src/modules/order/merchant-order.routes.ts:14-17`<br>`apps/api/src/modules/order/admin-order.routes.ts:17-20` | `OptionalDateQuerySchema` 直接使用 `z.coerce.date()`。若外部/脚本调用方按 PRD FR-02 直接传 `createdTo=2026-12-04`（纯日期），会被解析为当日 `00:00:00.000Z`，漏掉当天所有订单（当前前端已转为 ISO 边界不受影响）。 | 仅影响直接传 `YYYY-MM-DD` 的非前端调用方（992 新增）。 | 为 `createdTo` 区分纯 `YYYY-MM-DD` 字符串，按当天 `23:59:59.999` 补齐上界。 |
| **CR-05** | **P2（建议）** | `apps/web-merchant/src/components/cashier/OrderCashierContent.tsx:177-187` | 倒计时刷新 `setInterval` 依赖 `shouldPoll`（要求 `payableAmountMicros > 0`）；零元单停留在收银台页面超过 `expiresAt` 时，`nowMs` 不更新，界面不会自动切换为超时态。 | 零元单长时间挂起后的低频边界体验（992 新增）。 | 将倒计时触发条件独立为 `isActiveUnpaid = Boolean(order && order.paymentStatus === 'UNPAID' && !isExpired)`，与 3 秒接口轮询 `shouldPoll` 解耦。 |
| **CR-06** | **P2（建议）** | `OrderCashierContent.tsx`（485 行）、`AdminOrderDetailDrawer.tsx`（447 行）、`MerchantOrderDetailDrawer.tsx`（413 行）、`AdminOrdersPage.tsx`（369 行）、`AdminOrderActionModals.tsx`（339 行） | 5 个新增前端视图文件超过 300 行（触发 `check:constraints` U6 体量提示，非阻断）；另 `packages/ui/src/calendar-panel.tsx:76-114` 日期网格目前通过 `Tab` 键可达，未实现 `ArrowLeft/Right/Up/Down` 方向键移动。 | 后续迭代维护复杂度偏高（992 新增）。 | 可在修复 `CR-01`~`CR-03` 时顺带拆分抽屉子表格/状态卡，并将 `AdminOrderActionModals.tsx` 按弹窗拆文件以消除 U6 提示。 |

---

## 4. UI 双 Skill 逐行审计结论（`lingshu-ui-ux` + `web-design-guidelines`）

- **`lingshu-ui-ux` 视觉与复用核查**：
  - 零紫粉色、零颜色字面量、零任意值、`apps/*` 零颜色/字阶/圆角/阴影类与零原生 `<button>/<input>/<select>/<textarea>`、`Accordion`/`DatePicker`/`DateRange` 已登记画廊 `registry.ts`（`pnpm check:constraints` U1–U5 全绿）。✓
  - 文案专业简短、无外部竞品品牌名、无研发占位词。✓
- **`web-design-guidelines` 离线逐行审计（`file:line`）**：
  - `packages/ui/src/accordion.tsx`：✓ pass（`aria-expanded`/`aria-controls`/`role="region"`/方向键 + `Home`/`End`/`motion-reduce:transition-none`）。
  - `packages/ui/src/calendar-panel.tsx:76`：P2 — 日期网格支持 `Tab`/`Enter` 与 `aria-label`/`aria-pressed`，但缺少 `ArrowLeft/Right/Up/Down` 网格方向键导航（已并入 `CR-06`）。
  - `packages/ui/src/date-picker.tsx`：✓ pass（`aria-label`、清空按钮 `aria-label="清空日期"`、`focus-visible:ring-2`、`Esc` 关闭回位）。
  - `apps/web-merchant/src/components/cashier/OrderCashierContent.tsx`：✓ pass（二维码 `<img>` 带显式 `width`/`height`/`alt` 防 CLS、`role="status" aria-live="polite"`、`AlertDialog` 二次确认）。
  - `apps/web-merchant/src/pages/orders/MerchantOrdersPage.tsx` & `MerchantOrderDetailDrawer.tsx`：✓ pass。
  - `apps/web-admin/src/pages/orders/AdminOrdersPage.tsx` & `AdminOrderActionModals.tsx`：✓ pass（`…` 规范、`name`/`autoComplete="off"`/`spellCheck={false}` 已补齐）。
  - **P0/P1 可访问性缺陷**：0 项（清零）。

---

## 5. 待验证事项与业务测试缺口

1. **PG16 + Redis 7 真库集成测试（合并前建议补跑）**：
   - 动作：配置本地 `TEST_DATABASE_URL` 与 `TEST_REDIS_URL` 后执行 `pnpm --filter @lingshu/api exec vitest run src/modules/order/order-center.integration.test.ts`。
   - 完成条件：验证 `AC-02`（日期闭区间过滤）、`DR-04`（`hasDuplicatePaid` 单条 SQL `EXISTS` 正确性）与 `DR-01`（`initiatePayment(ZERO_AMOUNT)` 直通结算）在真实 PG16 + Redis 7 上通过。
2. **端到端业务验收缺口**：
   - 当前仅覆盖单元/组件测试，尚未在真实前后端联调环境执行“零元单直通 + 微信 mock 回调补单 + 双付专属退款”完整用户旅程；建议在修复 `CR-01`~`CR-03` 后按需通过 `my-create-test-plan` 补齐业务验收用例。
