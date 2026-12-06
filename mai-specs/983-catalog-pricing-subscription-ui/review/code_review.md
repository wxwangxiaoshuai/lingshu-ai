# 代码评审报告：983 商品目录、计价引擎与订阅中心双端前端工作台

> 评审对象：Feature 983 工作区变更（基线 `HEAD` @ `1e5bbdd`） | 有效需求来源：[PRD.md](../spec/PRD.md)（v2.2） | 技术方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md) | 评审日期：2026-12-06 | 总体结论：**有条件合并（复评）**

[返回需求简报](../BRIEF.md) | [查看产品需求规格](../spec/PRD.md) | [查看技术方案](../design/TECH_DESIGN.md) | [查看方案评审](../review/design_review.md)

## 1. 总体结论与依据

**总体结论：有条件合并（复评）**

初评指出的 **2 项 P0 阻断缺陷（毛利试算与商业退款 DTO 字段错配）及 4 项 P1 重要问题** 均已完成最小有效修复，并通过以真实后端返回结构为 fixture 的组件单测与全仓门禁复验，**当前无未关闭的 P0/P1 代码缺陷**。

**合并前置条件（待验证项）**：
1. 补跑本地真库（PG）下 `apps/api` 订阅与目录/计价集成测试（覆盖 `_isCustomOverride` 标记、`creditSchedules` / `refundRecords` 与 `keyword` `ILIKE` 检索）；
2. 完成本地真库双端浏览器核心链路走查（体验冻结 vs 正式冻结自救、`LITE` 首月 ¥99 升档 `PRO`、大客覆写开通、商业退款与双付分流）。

---

## 2. 复评验证证据

- **命令与结果（全部退出码 0）**：
  - `pnpm --filter @lingshu/ui test`：10 files / **81 passed**（含 `TopBanner`、`CashierBenefitStrip`、`CashierSuccessView`）
  - `pnpm --filter @lingshu/web-merchant test`：11 files / **53 passed**（含 `subscription-banner.test.ts` 与 `MerchantBilling.test.tsx` AC-01 结转桶及店长只读裁剪用例）
  - `pnpm --filter @lingshu/web-admin test`：8 files / **26 passed**（含新增 `AdminMarginSimulatorPanel.test.tsx` 与 `AdminSubscriptionRefundModal.test.tsx` 真实契约回归单测）
  - `pnpm --filter @lingshu/web-merchant --filter @lingshu/web-admin build`：双端 `tsc --noEmit && vite build` 生产构建通过（`@lingshu/shared/money` 与 `./subscription-views` 浏览器安全导出无 Node 内置模块泄漏）
  - `pnpm --filter @lingshu/api typecheck`：0 错误通过
  - `pnpm check:constraints`：L3 SQL(11) / TS(416) / UI(218) 与 U1–U5 全绿通过

---

## 3. 初评发现关闭复核

| 编号 | 优先级 | 问题概述 | 复评状态 | 复核证据 |
|---|---|---|---|---|
| **P0-01** | **P0** | 管理端毛利试算前端 DTO 与后端 `MarginSimulationReport` 字段错配 | **已解决** | [`billing-api.ts`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/api/billing-api.ts#L28-L48) 与新拆出的 [`AdminMarginSimulatorPanel.tsx`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/billing/AdminMarginSimulatorPanel.tsx#L140-L185) 已严格对齐 `points` / `estimatedRevenueMicros` / `belowThreshold`，并由 [`AdminMarginSimulatorPanel.test.tsx`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/billing/AdminMarginSimulatorPanel.test.tsx) 覆盖高峰健康与低谷红线告警 `COPY-10` |
| **P0-02** | **P0** | 管理端商业退款向导前端 DTO 与后端 `SubscriptionRefundPreviewResult` 字段错配 | **已解决** | [`billing-api.ts`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/api/billing-api.ts#L50-L57) 与 [`AdminSubscriptionRefundModal.tsx`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/orders/AdminSubscriptionRefundModal.tsx#L168-L186) 改读 `props.order.payableAmountMicros` / `refundedAmountMicros`，并由 [`AdminSubscriptionRefundModal.test.tsx`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/orders/AdminSubscriptionRefundModal.test.tsx) 覆盖 `allowed: false` 禁用提交与切换客诉折让 `COPY-09` |
| **P1-01** | **P1** | `PricingCatalogDrawer`「重新算价」按钮无重试效果 | **已解决** | [`PricingCatalogDrawer.tsx`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/billing/PricingCatalogDrawer.tsx#L53) 新增 `quoteRetryTick` 纳入报价 `useEffect` 依赖，点击「重新算价」触发真实重试 |
| **P1-02** | **P1** | `/orders?orderId=...` 跳转未在订单页生效 | **已解决** | [`AdminOrdersPage.tsx`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/orders/AdminOrdersPage.tsx#L104-L116) 通过 `useSearchParams()` 消费 `orderId`，自动填入筛选、打开详情抽屉并 `replace` 清除参数 |
| **P1-03** | **P1** | 3 处 PRD 表单配置项缺口（大客 4 项软上限、续费目标方案、SKU 资格规则与计价档位折扣） | **已解决** | 已分别补齐于 [`AdminManualSubscriptionModals.tsx`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/tenants/AdminManualSubscriptionModals.tsx#L276-L327)、[`SubscriptionRenewalDrawer.tsx`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/billing/SubscriptionRenewalDrawer.tsx#L140-L150)、[`AdminSkuFormDrawer.tsx`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/billing/AdminSkuFormDrawer.tsx#L365-L375) 与 [`AdminMeterFormDrawer.tsx`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/billing/AdminMeterFormDrawer.tsx#L270-L285) |
| **P1-04** | **P1** | `CashierBenefitStrip` / `CashierSuccessView` 与 `TopBanner` 扩展未在 `/ui-preview` 画廊渲染 | **已解决** | 已在 [`FeedbackSection.tsx`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/gallery/sections/FeedbackSection.tsx#L22-L42) 补齐 `TopBanner`（`info` + `onDismiss`）、`CashierBenefitStrip` 与 `CashierSuccessView` 活对照样张 |
| **P2-01** | **P2** | 新增管理端组件超 300 行（U6 提示） | 部分改善（非阻断） | 已将毛利试算拆为 `AdminMarginSimulatorPanel.tsx`（195 行），`AdminMeterFormDrawer.tsx` 由 434 行降至 346 行；其余 3 个长表单/列表文件留待后续按需拆片 |
| **P2-02** | **P2** | `web-design-guidelines` 表单属性与非整百 bps 折扣格式化 | **已解决** | 已补充 `name` / `autoComplete="off"` / `spellCheck={false}` 及 `PricingCatalogDrawer` / `CreditPackDrawer` 精确折扣格式化 |

---

## 4. 双 UI Skill 专项审查结论（复评）

- **`lingshu-ui-ux` v4**：U1–U5 全绿，零紫色、零原生 HTML 表单控件、零业务层样式泄漏、零外部竞品品牌名、画廊 `/ui-preview` 活对照面与 `@lingshu/ui` 导出双向一致。
- **`web-design-guidelines` 离线逐行审计**：全部新增与修改 TSX 文件无 P0/P1 可访问性或 Web 工程缺陷（ARIA、`role="status"` / `role="alert"`、焦点环、等宽数字 `mono`、`motion-safe:` 动效与表单语义均达标）。

---

## 5. 待验证事项（合并前完成）

1. **后端真库集成测试**：在本地启动 PG + Redis 后运行 `apps/api` 订阅与目录计价测试集，验证 `_isCustomOverride`、`creditSchedules`/`refundRecords` 与 `keyword` `ILIKE` 检索；
2. **业务端到端验收**：建议调用 `my-create-test-plan` 或手动在本地真库浏览器完成 4 条核心链路走查（体验冻结 vs 正式冻结自救、`LITE` 首月 ¥99 途中升档 `PRO`、大客覆写开通不污染全局目录、商业单主退款与 `DUPLICATE_PAID` 双付分流）。
