# 代码评审报告：管理端与商家端页面框架

> Feature：998 | 评审范围：工作区变更（基线 `HEAD=3087cae`） | 有效需求来源：[PRD.md](../spec/PRD.md) | 技术方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md) | 最近复评日期：2026-12-01（第 2 轮）

[返回需求简报](../BRIEF.md)

## 1. 总体结论（第 2 轮复评）

- **合并建议**：**通过（建议合并）**
- **成立依据**：
  - 第 1 轮提出的 **3 项 P1（P1-01 ~ P1-03）** 与 **5 项 P2（P2-01 ~ P2-05）** 全部已按最小有效方案闭环修复，经独立复评确认未引入新问题。
  - 3 份前端测试套件补齐了所有关键负向路径与交互回归测试，全仓门禁、构建、类型检查与 39 项单元测试全部通过。

---

## 2. 范围与验证证据

- **比较基线**：`HEAD = 3087cae`，覆盖 `packages/shared`、`packages/ui`、`apps/web-merchant`、`apps/web-admin` 全部工作区变更与新增文件（已确认 `apps/web-admin/src/lib/api-client.ts` 删除）。
- **自动化验证证据（第 2 轮修复后全量实测通过）**：
  - `pnpm check:constraints`：通过（`SQL: 2, TS: 83, UI: 55`），零硬编码 Hex、零紫色、零 `console.log`、零 `any`、零跨 `apps/*` 互引。
  - `pnpm build` & `pnpm typecheck`：8/8 包通过；`pnpm --filter @lingshu/web-admin build:ui-preview` 通过。
  - `pnpm test`：全仓 8 个套件共 **39 项测试全绿**（`@lingshu/shared` 6、`@lingshu/ui` 5、`@lingshu/web-merchant` 7、`@lingshu/web-admin` 5、`@lingshu/api` 6、`@lingshu/billing` 4、`@lingshu/redis` 4、`@lingshu/db` 2）。

---

## 3. 历史发现闭环复核记录

| 编号 | 级别 | 问题摘要 | 复核状态 | 闭环依据 |
|---|---|---|---|---|
| **P1-01** | P1 | 折叠态 `StoreSwitcher` 嵌套 `Popover` + 自定义 `Tooltip` 吞掉点击事件与锚点 `ref` | **已关闭（第 2 轮）** | `packages/ui/src/overlays.tsx:39-93` 为 `Popover` 增加 Radix 原生 `TooltipPrimitive.Trigger asChild` 组合；`StoreSwitcher.tsx:46-79` 透传 `tooltip`；`shell.test.tsx` 与 `web-merchant/src/App.test.tsx` 已验证展开/折叠态均可切换门店并持久化。 |
| **P1-02** | P1 | 商家端 `/settings/*` 未知子路径渲染空白页而非 404 | **已关闭（第 2 轮）** | `apps/web-merchant/src/App.tsx:111` 在 `/settings` 嵌套路由内补充 `<Route path="*" element={<MerchantNotFoundPage />} />`；`App.test.tsx` 已验证 `/settings/nonexistent` 渲染 404。 |
| **P1-03** | P1 | 管理端 M1 页面 API 失败映射 `ErrorPage` 时，403/404 按钮行为错配且缺重试 `loading` 态 | **已关闭（第 2 轮）** | 新增 `apps/web-admin/src/pages/AdminApiErrorPage.tsx` 并接入 `OverviewPage`/`TenantsPage`/`BillingPage`；401 跳登录、403 弹 Toast 不误触发 refetch、404 回首页、429/500/network 透传 `primaryLoading={isFetching}`；`web-admin/src/App.test.tsx` 已验证 500/401/403 真实渲染与按钮动作。 |
| **P2-01** | P2 | `AppShell` 内 401 传 `fullPage` 残留空侧边栏与双层滚动 | **已关闭（第 2 轮）** | `MerchantAppShell` 与 `AdminAppShell` 顶层拦截 `unauthenticated` 全屏渲染 401，双端测试已断言不渲染主导航。 |
| **P2-02** | P2 | `ErrorPage` 固定 DOM ID 与倒计时入参边界 | **已关闭（第 2 轮）** | `packages/ui/src/error-page.tsx` 改用 `useId()` 并将 `retryAfterSeconds` 规整为 `Math.max(0, Math.ceil(...))`。 |
| **P2-03** | P2 | `PageContainer` + `ComingSoonState` 嵌套产生双 `<h1>` | **已关闭（第 2 轮）** | `packages/ui/src/state-views.tsx:115` 改为 `<h2>`，测试已断言 `level: 2`。 |
| **P2-04** | P2 | 套餐升级引导对无 `billing.view` 角色展示撞 403 按钮 | **已关闭（第 2 轮）** | `apps/web-merchant/src/router/route-guard.tsx:48-60` 按 `hasPermission(role, 'billing.view')` 差异化文案与按钮，单测已覆盖 `tenant_owner` 与 `store_operator`。 |
| **P2-05** | P2 | `⌘K` 快捷键 `contenteditable` 子节点检测兼容 | **已关闭（第 2 轮）** | `packages/ui/src/app-shell.tsx:88-94` 补充 `closest('[contenteditable="true"], [contenteditable=""]')`。 |

---

## 4. 剩余非阻断人工/联调核验项

- **浏览器三档视口与键盘体验实测（AC-01 ~ AC-05）**：在 `1440px` / `1024px` / `768px` 下目视核对无横向滚动条、折叠态 Tooltip 与键盘 `Tab`/`ESC` 体验。
- **管理端本地后端联调**：启动 `apps/api` 与 `apps/web-admin`，验证 `/overview`、`/tenants`、`/billing` 真实返回 200、`+1 点热调` 生效，以及 `VITE_DISABLE_DEV_ADMIN_HEADERS=true` 时触发 401。
- **业务测试计划（可选）**：`mai-specs/998-dual-web-app-shell/` 尚无独立 `test/TEST_PLAN.md`，可按需安排 `my-create-test-plan` 补齐业务验收用例。
