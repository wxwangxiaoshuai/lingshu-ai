# 技术方案评审报告：983 商品目录、计价引擎与订阅中心双端前端工作台

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)（基线 `main` @ `1e5bbdd`） | 有效需求来源：[PRD.md](../spec/PRD.md)（v2.2） | 评审日期：2026-12-06 | 总体结论：**通过（复评）**

[返回需求简报](../BRIEF.md) | [查看技术方案](../design/TECH_DESIGN.md) | [查看产品需求规格](../spec/PRD.md)

## 1. 总体结论与依据

**总体结论：通过（复评）**

初评提出的 **1 项 P0 阻断、3 项 P1 重要缺口与 2 项 P2 建议** 均已在 [TECH_DESIGN.md](../design/TECH_DESIGN.md) 及图解审阅版 [TECH_DESIGN.html](../design/TECH_DESIGN.html) 中实质落实并复核一致，无残留阻断项或新引入的风险，方案已具备进入编码实施（`my-implement-code`）的条件。

### 评审依据与覆盖范围

- **本次重点核查**：① 后端 4 处轻量只读扩展与 982/984/985 真实落库快照的契约一致性；② 商家端 `TopBanner`、`MerchantSessionProvider` 与 `@lingshu/ui` 真实组件 Props 的兼容性；③ 992 `OrderCashierModal` / `OrderCashierContent` 精装升级（FR-C04）与既有订单流/履约异常态的边界；④ 管理端 `/billing`、`/tenants`、`/orders` 真实文件路径、双付退款分流与单文件体量控制；⑤ `lingshu-ui-ux` v4（U1–U5）与 `AGENTS.md` 硬约束。
- **未覆盖范围**：静态 HTML 原型 `spec/prototype/index.html` 的逐像素视觉比对（留待实现后浏览器验收与 `web-design-guidelines` 离线审计）。

### 需求与验收 → 设计与任务映射核对

| PRD 范围 | 对应方案章节与任务 | 核对结果 |
|---|---|---|
| FR-01, FR-C01, AC-01（AI 小队卡 + 991 结转桶 + 权限裁剪） | §2.2.1, §2.2.2, T-01, T-03 | 基本覆盖；需注意 `MerchantBillingPage.tsx` 已 690 行，避免继续膨胀（见 P1-03） |
| FR-02~06, FR-C04, AC-02, AC-03（选购/升档/续费/加油包/降级 + 收银台精装） | §2.1.2, §2.2.2, T-04 | 存在 `OrderCashierModal` 支付成功关闭时机与履约异常态边界缺口（见 P1-02） |
| FR-07, AC-03（全站 `TopBanner` 分级提醒） | D-01, D-02, 片段 2, T-02 | 存在 `@lingshu/ui` `TopBanner` Props 不匹配缺口（见 P1-01） |
| FR-08~11, FR-15, FR-C03, AC-04, AC-05（管理端 `/billing` 双 Tab + 守护任务） | §2.2.1, §2.2.3, T-01, T-05 | 需修正 `keyword` 过滤落盘位置与 db 仓储真实路径（见 P1-03） |
| FR-12~13, AC-06（管理端 `/tenants` 订阅与大客覆写开通） | §2.1.1, D-04, 片段 1/3, T-01, T-06 | **阻断**：`isCustomOverride` 判定条件与真实 `planSnapshot` 落库结构不符（见 P0-01）；且 `/tenants` 文件路径有误（见 P1-03） |
| FR-14, FR-C02, AC-07（管理端 `/orders` 商业退款与双付分流） | 片段 4, T-06 | 双付分流逻辑正确，需同步注意 `ZERO_AMOUNT` 流水前提与抽屉体量（见 P1-03 / P2-02） |
| NFR-01~03, AC-08（U1–U5 + a11y 离线审计） | §1.1, T-07 | 门禁与审计闭环完整；`TopBanner` 变更须纳入 `packages/ui` 单测与画廊 |

---

## 2. 关键发现与改进建议

| 编号 | 优先级 | 问题概述 | 证据位置 | 状态（复核依据） |
|---|---|---|---|---|
| **P0-01** | **P0（阻断）** | `isCustomOverride` 读取不存在的 `planSnapshot.customEntitlementsOverride`，导致大客户定制覆写标识恒为 `false` | `TECH_DESIGN.md` §2.1.1、§2.2.1、片段 1、T-01 | **已解决**（明确在 `subscription-manual.service.ts` 写入 `_isCustomOverride: true`，管理端只读视图读取该标记） |
| **P1-01** | **P1（重要）** | `TopBanner` 组件不支持 `'info'` 色阶与 `dismissible` 关闭能力，片段 2 与 `@lingshu/ui` 真实 Props 冲突 | `TECH_DESIGN.md` D-05、§2.2.2、片段 2、T-02 | **已解决**（已将 `packages/ui/src/banner.tsx` 扩展 `info`/`onDismiss` 纳入 D-05 与 T-02，片段 2 `tone` 统一对齐为 `'info' \| 'warn' \| 'error'`） |
| **P1-02** | **P1（重要）** | 收银台精装升级（FR-C04）与既有 `OrderCashierModal` 回调关闭时机、非订阅单及履约中/失败态边界未定义 | `TECH_DESIGN.md` §2.1.2、§2.2.2、T-04 | **已解决**（明确 `onPaidSuccess` 仅静默刷新不关弹窗、`CashierSuccessView` 仅在 `PAID + SUCCEEDED/MANUAL_RESOLVED` 展示且非订阅/异常态降级，并抽离 `cashier-benefit.ts`） |
| **P1-03** | **P1（重要）** | 任务清单中 2 处真实文件路径错误、SQL 过滤落层偏差，且 3 个待改前端文件已超 300 行红线 | `TECH_DESIGN.md` §2.2.1、§2.2.2、§2.2.3、T-01、T-04、T-06 | **已解决**（已修正为 `catalog-pricing.repository.ts` 承担 `ilike` 过滤、`TenantsPage.tsx` 真实路径，并新增 `SubscriptionActionDrawers.tsx` 隔离抽屉编排状态） |
| **P2-01** | **P2（建议）** | 方案正文漏列 `FR-C04` 且引用 PRD 版本号不一致（v2.1 vs v2.2） | `TECH_DESIGN.md` 需求依据与验收 | **已解决**（正文已同步为 `PRD.md（v2.2）` 与 `FR-C01~FR-C04`） |
| **P2-02** | **P2（建议）** | 零元直通响应判定口径与 `AdminOrderDetailDrawer` 零元流水前提需在契约中写明 | `TECH_DESIGN.md` §2.1.2、片段 4 | **已解决**（序列图已改为按 `res.order.paymentStatus === 'PAID'` 判定，片段 4 已显式排除 `ZERO_AMOUNT`） |

---

### P0-01（阻断）：`isCustomOverride` 判定条件与后端真实落库结构不匹配

- **已证实问题**：
  - 方案 §2.1.1（L90）与代码设计片段 1（L212）均定义：`isCustomOverride: Boolean(sub?.planSnapshot?.customEntitlementsOverride)`。
  - 核查真实源码 [`apps/api/src/modules/subscription/subscription-manual.service.ts`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/subscription/subscription-manual.service.ts#L67-L94) 可见，`manualActivate` 仅将 `override` 的各个字段**平铺合并**到 `mergedQuotaSnapshot`（`line.quotaSnapshot`），并未保留 `customEntitlementsOverride` 嵌套键；[`subscription-fulfillment.service.ts`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/subscription/subscription-fulfillment.service.ts#L302) 落库时也是直接写入 `planSnapshot: line.quotaSnapshot`。
- **触发条件与影响**：管理端按 AC-06 对租户执行 `PLAN_ENTERPRISE`（或任意套餐）自定义合同价/权益覆写开通后，`GET /api/v1/admin/subscriptions/:tenantId` 返回的 `isCustomOverride` 永远是 `false`，租户详情「订阅与权益」Tab 无法展示「已定制覆写」徽标，AC-06 直接失败。
- **可执行修正动作**：
  1. 在 `subscription-manual.service.ts` 构造 `mergedQuotaSnapshot` 时，当 `override && Object.keys(override).length > 0`（或 `input.customContractAmountMicros !== undefined`）显式写入只读审计标记（如 `_isCustomOverride: true`，或在 `planSnapshot` 附加 `customEntitlementsOverride: override`）；
  2. 在 `entitlement-sync.service.ts` 的 `getAdminSubscriptionDetailView` 中读取该标记，并同步更新方案“后端变更范围”（注明该 1 行标记写入仅补充快照元数据，不改变任何状态机或计费逻辑）及对应集成测试用例。

---

### P1-01（重要）：`TopBanner` 组件真实 Props 与方案片段 2 不兼容（且缺 `packages/ui` 变更登记）

- **已证实问题**：
  - 方案片段 2（L220-L226、L286-L293）要求 `TopBanner` 接收 `tone: 'info' | 'warning' | 'danger'` 与 `dismissible: boolean`（用于体验期 ≤ 7 天的浅蓝可关闭提示条）。
  - 核查 [`packages/ui/src/banner.tsx`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/banner.tsx#L28-L36)，现有 `TopBanner` 仅接受 `{ tone: 'warn' | 'error'; message: string; action?: ReactNode }`，**不支持 `info` 色阶，不支持 `warning`/`danger` 命名，也不支持关闭按钮**。
  - 同时，[`apps/web-merchant/src/layout/MerchantAppShell.tsx`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/layout/MerchantAppShell.tsx#L26-L28) 当前把 `tenant?.status === 'FROZEN_READONLY'` 一并归入“平台风控冻结”文案，改写时需确保移除旧合并判断。
- **触发条件与影响**：实现 T-02 时会出现类型错误；若在 `apps/web-merchant` 侧绕过 `TopBanner` 自写横幅样式，将直接触发 `lingshu-ui-ux` U4 门禁失败。
- **可执行修正动作**：
  1. 将 `packages/ui/src/banner.tsx` 纳入 D-05 与 T-02 变更范围：扩展 `TopBanner` 的 `tone` 为 `'info' | 'warn' | 'error'`（保持与 `InlineCallout` 统一命名，`info` 对应 `bg-surface-selected text-brand-strong`），并新增可选 `onDismiss?: () => void`（提供带 `aria-label="关闭提示"` 的关闭按钮）；
  2. 同步将片段 2 的 `tone` 类型对齐为 `'info' | 'warn' | 'error'`，并明确 `TopBanner` 变更补齐单测与 `/ui-preview` 画廊状态展示。

---

### P1-02（重要）：收银台精装升级（FR-C04）的弹窗生命周期、非订阅单降级与履约异常态未界定

- **已证实问题**：
  - 方案 §2.2.2（L172）要求支付成功后原位切换 `CashierSuccessView`（展示成交仪式感回执 + 「立即对话 AI 经营总管家」/「留在订阅中心」），但 §2.1.2 序列图（L121-L125）仍按旧逻辑描述 `onPaid()` 回调，未明确**不得在 `onPaidSuccess` 中关闭 `OrderCashierModal`**。
  - 核查 [`apps/web-merchant/src/components/cashier/OrderCashierContent.tsx`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/components/cashier/OrderCashierContent.tsx#L301-L365) 与 [`OrderCashierModal.tsx`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/components/cashier/OrderCashierModal.tsx#L28-L33)：`OrderCashierContent` 被 `/settings/orders` 订单列表、独立页面 `/cashier/:orderId` 与本次订阅中心三处共用，且当前明确区分了 `fulfillmentStatus` 为 `SUCCEEDED/MANUAL_RESOLVED`（履约成功）、`PENDING`（履约中）和 `FAILED/CONFLICT`（履约异常）三种已支付子状态。
- **触发条件与影响**：
  1. 若调用方在 `onPaidSuccess` 里顺手关闭弹窗，FR-C04 成交回执态会闪退不可见；
  2. 若 `OrderCashierContent` 对所有 `isPaidLike` 一律渲染「小队已就位」，在 `fulfillmentStatus === 'PENDING' | 'FAILED'` 或非订阅订单（或已退款 `REFUNDED` 订单）场景下会误导用户；
  3. `OrderCashierContent.tsx` 当前已有 **486 行**，继续内联快照解析与成功态布局会进一步加剧单文件超长债。
- **可执行修正动作**：
  1. 在 §2.1.2 与 §2.2.2 明确：`onPaidSuccess` 仅静默刷新全局订阅态与 991 双账本，**不关闭弹窗**；弹窗关闭由 `CashierSuccessView` 的主/次按钮触发；
  2. 明确 `CashierSuccessView` 渲染条件：仅当 `order.paymentStatus === 'PAID'` 且 `fulfillmentStatus` 为 `'SUCCEEDED' | 'MANUAL_RESOLVED'` 时渲染成交仪式感回执（订阅单从 `order.bizSnapshot` 安全解析到账能量点/有效期，非订阅单降级通用成功文案）；`PENDING` / `FAILED` / `REFUNDED` 保持原有状态徽标与异常指引；
  3. 在 T-04 抽离纯函数模块 `cashier-benefit.ts` 解析 `order.bizSnapshot`，并明确 `CashierSuccessView` 动效严格使用 `motion-safe:` 且 ≤ 300ms。

---

### P1-03（重要）：任务清单路径偏差、SQL 过滤落层错误与既有大文件防膨胀策略

- **已证实问题**：
  1. **路径偏差**：T-01（L367）写 `packages/db/src/repositories/catalog-pricing.ts`，真实路径为 [`packages/db/src/repositories/catalog-pricing.repository.ts`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/catalog-pricing.repository.ts)；T-06（L372）与 §2.2.3（L183）写 `apps/web-admin/src/pages/tenants/TenantsPage.tsx`，实际目录无 `tenants/` 子目录，真实路径为 [`apps/web-admin/src/pages/TenantsPage.tsx`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/TenantsPage.tsx)。
  2. **分层偏差**：§2.2.1（L150）写“在 `catalog-pricing.store.ts` 使用 Drizzle `or(ilike(...))`”，实际该仓储所有 Drizzle SQL 查询均在 `packages/db/src/repositories/catalog-pricing.repository.ts`（`apps/api` 的 `catalog-pricing.store.ts` 仅做映射与事务编排）。
  3. **体量风险**：本次要修改的 [`MerchantBillingPage.tsx`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/billing/MerchantBillingPage.tsx)（690 行）、[`AdminOrderDetailDrawer.tsx`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/orders/AdminOrderDetailDrawer.tsx)（486 行）与 [`merchant-session.tsx`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/session/merchant-session.tsx)（380 行）均已超过 `AGENTS.md` 300 行红线，若继续在原文件内联抽屉编排状态会进一步恶化可维护性。
- **可执行修正动作**：
  1. 修正 T-01、T-06 真实文件路径，并将 `keyword` 的 `ilike` 过滤（含 `%` / `_` / `\` 转义）明确落在 `packages/db/src/repositories/catalog-pricing.repository.ts`；
  2. 在 T-04 新增轻量容器 `SubscriptionActionDrawers.tsx` 统一承载 6 个抽屉/弹窗与 `OrderCashierModal` 状态，`MerchantBillingPage.tsx` 仅做组合挂载，避免大文件继续膨胀。

---

### P2-01（建议）：方案页眉与正文需求索引同步

- **证据**：`TECH_DESIGN.md` L3 标注承接 `PRD.md（v2.2）`，但 L9 仍写 `PRD.md（v2.1）` 且写“3 项既有页面变更（FR-C01~FR-C03）”，遗漏了 v2.2 新增的 `FR-C04`（而 T-04 已包含 `FR-C04`）。
- **建议动作**：同步更新 L9 为 `PRD.md（v2.2）` 与 `FR-C01~FR-C04`。

### P2-02（建议）：零元直通响应判定与 `ZERO_AMOUNT` 流水退款前提

- **证据**：
  1. [`apps/api/src/modules/order/order.service.ts`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/order/order.service.ts#L405-L410) 在 `payableAmountMicros === 0` 时建单即自动直通 `ZERO_AMOUNT` 渠道并履约，返回 `{ order, transaction, payParams }`。方案 §2.1.2 序列图（L116）简写为返回 `orderId`，建议写明前端以 `res.order.paymentStatus === 'PAID'` 判断零元直通，若仍为 `UNPAID` 则仍唤起 `OrderCashierModal` 兜底。
  2. 片段 4 的 `shouldUseSubscriptionRefundWizard` 在 `AdminOrderDetailDrawer.tsx` L354 已有 `tx.channelCode !== 'ZERO_AMOUNT'` 前置过滤，建议在片段 4 注释中一并写明该前提，防止后续被单独复用时遗漏零元单判断。

---

## 3. UI 门禁（`lingshu-ui-ux` v4）专项核查

| 门禁维度 | 核查结果 | 说明 |
|---|---|---|
| 零紫色 & 三层 Token（U1–U3） | 通过 | 方案全程使用 `@lingshu/ui` 语义 Token，无硬编码色值或紫粉系倾向 |
| 业务层仅写布局 & 零原生表单控件（U4） | **通过（复评）** | `TopBanner` 的 `info` 与 `onDismiss` 已纳入 `packages/ui/src/banner.tsx`（D-05 / T-02），`apps/*` 零自写横幅与原生表单控件 |
| 新增 UI 导出登记画廊（U5） | 通过 | `CashierBenefitStrip` 与 `CashierSuccessView` 已规划同步登记 `apps/web-admin/src/gallery/registry.ts`；`TopBanner` 扩展变体建议一并补画廊样例 |
| 去 ERP 化 & AI-Native 体验 | 通过 | 顶部「AI 增长小队」订阅卡去门店/成员配额进度条、保留 991 双账本结转增强、降级无损心智与收银台去“即将支持”占位均符合规范 |
| 后置 `web-design-guidelines` 离线审计 | 通过 | 已纳入 T-07 与 AC-08，明确 P0/P1 清零 |

---

## 4. 变更范围收敛建议（必改 / 可延后 / 保持现状）

- **初评发现已全部关闭**：P0-01、P1-01~P1-03 与 P2-01~P2-02 均已落实并复核通过；[TECH_DESIGN.html](../design/TECH_DESIGN.html) 已同步刷新。
- **保持现状（无需过度建设）**：不引入额外前端全局状态管理库（沿用 D-01 `MerchantSessionProvider` 轻量挂载）；不新建数据库表或 Migration；不重构 982/984/985 写状态机。

## 5. 业务测试缺口提示（供编排者决策）

方案已规划前端单测与真库浏览器走查，但 983 跨双端、多角色（`tenant_owner` / `store_manager` / `platform_admin`）及 7 种订阅态流转。建议方案复评通过并完成核心编码后，由编排者评估是否调用 `my-create-test-plan` 补齐结构化业务验收用例，重点覆盖 4 条高风险端到端链路：① `FROZEN_READONLY`（体验冻结 vs 正式冻结）顶栏分流自救；② `LITE` 首月 ¥99 途中升档 `PRO` 按实付残值补差；③ 管理端大客覆写开通不污染全局 `PLAN_ENTERPRISE` 目录；④ 商业单主支付退款与 `DUPLICATE_PAID` 双付退还分流。
