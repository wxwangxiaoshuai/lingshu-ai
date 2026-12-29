# 908 液态经营驾驶舱 代码评审报告

> Feature：908 | 有效需求来源：[PRD.md](../spec/PRD.md)（v2026-12-28） & [TECH_DESIGN.md](../design/TECH_DESIGN.md)（方案评审已通过） | 初审：2026-12-29（T1~T3 后端） | 复审：2026-12-29（后端闭环） | 全量终审：2026-12-29（T0~T6 全栈 + 双 UI Skill 离线审计） | **终审复评：2026-12-29（C-07~C-10 闭环复核）** | 比较基线：`main@2b175670` + 当前工作区

[返回需求简报](../BRIEF.md) · [查看 PRD](../spec/PRD.md) · [查看技术方案](../design/TECH_DESIGN.md) · [查看方案评审](design_review.md)

## 1. 总体结论

- **结论（终审复评）**：**有条件合并（无 P0 缺陷，所有 P1 阻断项 `C-07`~`C-09` 及 P2 项 `C-10` 均已修复并复验闭环，仅剩非阻断 P2 `C-06` 与提交前工作区隔离条件）**。
- **进展确认**：
  - `C-07`（漏斗 `<button>` ARIA 语义修复）、`C-08`（PRO 多店「门店」升级企业版引导 + 企业版门店行点击切店）、`C-09`（冷启动态 Pin 卡片可见）与 `C-10`（`CockpitPanel` `<h2>` 层级、雷达 >4 条折叠展开、Pin 卡片「问总管家」）已全部修复并补充单测验证；
  - `pnpm check:constraints` 全绿（SQL: 69, TS: 2157, UI: 926；30/30 规则测试 + UI 规范全绿）；
  - `@lingshu/ui` 构建与类型检查、`@lingshu/web-merchant` 类型检查 0 错误，前端单测全绿（`cockpit-stage.test.tsx` 4/4、`DashboardPage.test.tsx` 5/5、`merchant-nav.test.ts` 4/4）；
  - T1~T3 后端文件本轮未改动（上轮真机 PG + Redis 集成测试 5/5 全绿）。
- **合并前置条件**：
  1. 提交 908 时隔离工作区中与 908 无关的本地改动（`AppLoadingView`、`workbench-home`、`workbench-shop`、`useWorkbenchController` 等）；
  2. 建议在上线前按需补齐一次真实浏览器端到端走查（1440px/1280px/768px 响应式与跨页深链实测）。

## 2. 范围与证据

### 2.1 比较基线与文件清单

- **Git 基线**：`HEAD = main@2b175670`，`git diff --cached` 为空，所有 908 变更位于当前工作区。
- **工作区归属甄别**：当前工作区混有与 908 无关的本地视觉优化改动（`apps/web-admin/src/App.tsx`、`apps/web-admin/src/gallery/sections/FeedbackSection.tsx`、`apps/web-merchant/src/main.tsx`、`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`、`packages/ui/src/ai/workbench-home.*`、`packages/ui/src/ai/workbench-shop.tsx`、`packages/ui/src/state-views.tsx` 及 `packages/ui/src/tokens.css` / `index.tsx` / `registry.ts` 中 `AppLoadingView` 相关片段），本评审已排除，提交前须按 908 清单隔离。
- **T1~T3 后端文件（13 个新增 + 8 个修改）**：全部 SHA-1 指纹与上轮复审一致（未漂移）。
- **T0 / T4 / T5 前端与设计文件（SHA-1 内容指纹，终审复评已更新）**：
  - 修改：`apps/web-merchant/src/router/routes.tsx`、`apps/web-merchant/src/App.tsx`、`apps/web-merchant/src/layout/merchant-nav.test.ts`、`apps/web-merchant/src/pages/crm/useLeadCenterController.ts`、`apps/web-merchant/src/pages/scrm/ScrmPage.tsx`、`packages/ui/src/tokens.css`、`packages/ui/src/index.tsx`、`apps/web-admin/src/gallery/registry.ts`、`docs/design/README.md`、`docs/design/catalog.js`
  - 新增：
    - `docs/design/scenes/dashboard.html`
    - `packages/ui/src/cockpit-stage.css` (`35d3fe1b`)
    - `packages/ui/src/cockpit-stage.tsx` (`d21ac987`)
    - `packages/ui/src/cockpit-art.tsx` (`568aeb75`)
    - `packages/ui/src/cockpit-funnel.tsx` (`99e04317`)
    - `packages/ui/src/cockpit-roi-strip.tsx` (`47e8acec`)
    - `packages/ui/src/ai/cockpit-ask-dock.tsx` (`72466b5e`)
    - `packages/ui/src/cockpit-stage.test.tsx` (`820c3315`)
    - `apps/web-merchant/src/pages/dashboard/DashboardPage.tsx` (`766fa113`)
    - `apps/web-merchant/src/pages/dashboard/useDashboardController.ts` (`f714d394`)
    - `apps/web-merchant/src/pages/dashboard/dashboard-api.ts` (`4cc77b79`)
    - `apps/web-merchant/src/pages/dashboard/dashboard-format.ts` (`ae18be11`)
    - `apps/web-merchant/src/pages/dashboard/DashboardAskAndOnboarding.tsx` (`d117bfbe`)
    - `apps/web-merchant/src/pages/dashboard/DashboardRadarPanel.tsx` (`c8a4382e`)
    - `apps/web-merchant/src/pages/dashboard/DashboardInsightsSplit.tsx` (`79ea8f6f`)
    - `apps/web-merchant/src/pages/dashboard/DashboardPinnedSection.tsx` (`179324d4`)
    - `apps/web-merchant/src/pages/dashboard/DashboardBriefModal.tsx` (`54ac85ee`)
    - `apps/web-merchant/src/pages/dashboard/DashboardPayloadRenderer.tsx` (`2bf8e741`)
    - `apps/web-merchant/src/pages/dashboard/DashboardPage.test.tsx` (`c678e8e9`)

### 2.2 验收条件（AC）覆盖矩阵

| AC | 后端证据 | 前端与 UI 证据 | 当前判定 |
|---|---|---|---|
| **AC-01** 侧栏上线与全局筛选 | `GET /dashboard/snapshot` 周期/门店解析通过真机测试 | `routes.tsx` 移除 `comingSoon`、`App.tsx` 挂载 `DashboardPage`、`merchant-nav.test.ts` 4/4 通过；URL Query 同步 `range`/`storeId` | **通过** |
| **AC-02** 冷启动与救火态自适应 | 5/5 真机测试覆盖 `FIREFIGHT > COLD_START > NORMAL` | `DashboardPage.tsx` 实现冷启动 3 步点亮与红灯异常上浮；`DashboardPage.test.tsx` 覆盖常规/冷启动/救火态 | **通过** |
| **AC-03** 早报摘要与 946 居中弹窗 | `getLatestBriefForUser` + 946 既有权限策略已核验 | `DashboardBriefModal.tsx` 使用居中 `Modal size="lg"`（零抽屉），复用 `ProactiveBroadcastView` & `ProactiveRoutinesTab`，运营隐藏配置 Tab | **通过** |
| **AC-04** KPI、省人 ROI 与运营脱敏 | 真机测试校验运营专员服务端物理裁剪与多店 `isPartialStoreCost` | `CockpitKpiGrid` + `CockpitRoiStrip` + `DashboardRoiFormulaModal` 透明公式展示，运营态自动收敛积分 | **通过** |
| **AC-05** 漏斗与渠道/数字员工/门店排行 | 真机测试校验 4 阶单调漏斗与 5 域数字员工归口 | `DashboardInsightsSplit.tsx` 覆盖 PRO 多店老板「门店」升级企业版引导与企业版门店行点击切店，`DashboardPage.test.tsx` 实测通过（`C-08` 已闭环） | **通过** |
| **AC-06** 6 类异常雷达与一键修复 | 6 类探针门店隔离、`WECOM_ERROR` 与 `PENDING_HUMAN` 独立展示通过 | `DashboardRadarPanel.tsx` 实现红灯优先、>4 条默认折叠与「展开其余 N 条」、`INSPECT_NAV`/`AGENT_CONTINUE` 及 `/crm?overdueOnly=true`、`/scrm?tab=config\|live` 深链 | **通过** |
| **AC-07** 问数最前置预检与受控白名单 | 0 LLM 拦截、6 工具白名单、运营防越权通过真机测试 | `CockpitAskDock` + `DashboardAskResultSlot` + `useDashboardController` 覆盖 402/403 原位引导与 `DashboardPage.test.tsx` | **通过** |
| **AC-08** Pin 上限 3 张、隔离、0 积分与降级 | 事务锁上限 3、个人与跨租户 RLS 隔离、0 扣费断言、降级态均通过 | `DashboardPinnedSection.tsx` 已移出冷启动互斥分支（冷启动态 Pin 可见）、补充「问总管家」快捷入口，覆盖 0 积分刷新、放大弹窗明细与 `DEGRADED` 降级（`C-09` 已闭环） | **通过** |
| **AC-09** 工程约束、视觉红线与 a11y 审计 | `pnpm check:constraints` 全绿 | 零紫色、纯明亮科技蓝 AI 按钮、零抽屉、零原生控件、U1–U8 全绿；`web-design-guidelines` 离线审计 P0/P1 清零（`C-07` 与 `C-10` 标题层级已闭环） | **通过** |

### 2.3 已执行检查与命令证据

| 检查项 | 命令（工作目录：仓库根目录） | 退出码 | 观察结果 |
|---|---|---|---|
| 全仓工程约束与 UI 规范门禁 | `pnpm check:constraints` | `0` | 通过（SQL: 69, TS: 2157, UI: 926；30/30 规则测试全绿；UI 规范校验通过） |
| `@lingshu/ui` 构建与双端类型检查 | `pnpm --filter @lingshu/ui build && pnpm --filter @lingshu/ui typecheck && pnpm --filter @lingshu/web-merchant typecheck` | `0` | 0 错误 |
| `@lingshu/ui` 908 组件单测 | `pnpm --filter @lingshu/ui exec vitest run src/cockpit-stage.test.tsx` | `0` | 4/4 通过（144ms，含漏斗 `button` 语义、可点击排行行、`<h2>` 层级断言） |
| 商家端 908 页面与导航单测 | `pnpm --filter @lingshu/web-merchant exec vitest run src/pages/dashboard/DashboardPage.test.tsx src/layout/merchant-nav.test.ts` | `0` | 9/9 通过（`merchant-nav` 4/4 + `DashboardPage` 5/5，含 PRO 升级引导、企业版切店、冷启动 Pin + 问总管家、雷达 >4 条折叠展开） |
| 908 真机 PG + Redis 集成测试（上轮基线，后端未改） | `TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai TEST_RLS_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai TEST_REDIS_URL=redis://localhost:6379/0 pnpm --filter @lingshu/api exec vitest run src/modules/dashboard/dashboard.pg-redis.integration.test.ts` | `0` | 5/5 通过（455ms），`afterAll` 清理无残留 |
| 产物路径校验 | `node .agents/skills/my-create-feature/scripts/validate-feature.mjs --feature mai-specs/908-merchant-business-cockpit --artifact code-review` | `0` | `valid: true`, `issues: []` |

## 3. 关键发现与闭环状态

### 3.1 当前未关闭发现（仅非阻断 P2）

| 编号 | 级别 | 位置 | 变更归因 / 证据状态 | 是否阻断 | 问题机制与影响 | 最小修复与复验 |
|---|---|---|---|---|---|---|
| **C-06** | **P2** | 后端 5 文件（368~618 行）+ `DashboardPage.tsx`（343 行）+ `cockpit-stage.tsx`（328 行） | 新增 / 已静态核实 | 非阻断 | 部分新增文件超过 `AGENTS.md` 建议的单文件 300 行上限；另 `merchant-dashboard.routes.ts` 尚未补充独立 HTTP 路由级权限/状态码测试。 | 后续迭代可适度拆分并在联调期补齐路由级 HTTP 权限单测。 |

### 3.2 已关闭项汇总

| 编号 | 原级别 | 状态 | 关闭依据 |
|---|---|---|---|
| **C-01** | P0 | **已关闭** | T0、T4、T5、T6 全部落地并通过自动化验证。 |
| **C-02** ~ **C-05** | P1 | **已关闭** | 后端复审闭环，13 个后端文件 SHA-1 指纹未变更且 5/5 真机 PG+Redis 集成测试通过。 |
| **C-07** | P1 | **已关闭** | `packages/ui/src/cockpit-funnel.tsx:66-92` 已改为 `<div role="listitem">` 包裹纯语义 `<button type="button">`，`cockpit-stage.test.tsx` 与 `DashboardPage.test.tsx` 改为 `getByRole('button')` 并通过。 |
| **C-08** | P1 | **已关闭** | `DashboardInsightsSplit.tsx:55,172-215` 与 `CockpitRankRow`（`cockpit-stage.tsx:252-279`）已补齐 PRO 多店老板「门店」Tab 升级企业版引导（跳 `/settings/billing`）及企业版门店行点击切换顶栏门店视角，`DashboardPage.test.tsx` 新增用例实测通过。 |
| **C-09** | P1 | **已关闭** | `DashboardPage.tsx:311-318` 已将 `<DashboardPinnedSection>` 移出 `isColdStart` 互斥分支，`DashboardPage.test.tsx` 新增冷启动态 Pin 可见用例通过。 |
| **C-10** | P2 | **已关闭** | `CockpitPanel`（`cockpit-stage.tsx:314`）已改为 `<Heading level={2}>`；`DashboardRadarPanel.tsx:37-127` 已实现 >4 条默认折叠与「展开其余 N 条」；`DashboardPinnedSection.tsx:96-108` 已补齐「问总管家」快捷入口，均已由单测覆盖。 |

## 4. 双 UI Skill 离线逐行审计清单（`lingshu-ui-ux` + `web-design-guidelines`）

### 4.1 `lingshu-ui-ux` 视觉红线核验

- 零紫色 / 零十六进制（除 `tokens.css` 与静态设计稿外）：**通过**（`pnpm check:constraints` U1–U3 全绿，`cockpit-stage.css` 100% 使用 `var(--...)` 与 `color-mix()`）。
- 全站 AI 按钮统一纯明亮科技蓝（禁蓝青渐变）：**通过**（`CockpitAskDock`、`DashboardPage`、`DashboardRadarPanel` 均采用 `variant="primary"` + `Sparkles` 图标）。
- 业务层零原生 `<button>/<input>/<select>/<textarea>` 与零色值/字阶/圆角/阴影类（U4）：**通过**（门禁 U4 全绿，所有视觉原语收敛至 `@lingshu/ui`）。
- 零抽屉（`Drawer`）：**通过**（历史早报与 946 设置、Pin 放大查看、AI 省人公式均使用居中 `Modal`）。
- 可读名称主行展示（无裸 ID）：**通过**（门店、渠道、数字员工、设备均展示中文可读名称）。
- 画廊登记（U5）与零外部品牌名：**通过**（`apps/web-admin/src/gallery/registry.ts` 已登记 12 个新增 `Cockpit*` 导出）。

### 4.2 `web-design-guidelines` 离线逐行审计（`file:line`，复评全绿）

```text
## packages/ui/src/cockpit-funnel.tsx
✓ pass (C-07 closed: <div role="listitem"> wraps semantic <button type="button">, aria-label preserved)

## packages/ui/src/cockpit-stage.tsx
✓ pass (C-10 closed: CockpitPanel uses <Heading level={2}>; clickable CockpitRankRow wraps <button> inside <div role="listitem">)

## packages/ui/src/ai/cockpit-ask-dock.tsx
✓ pass (aria-label on form/input/group, autoComplete="off", single-layer :focus-within, decorative Sparkles aria-hidden="true", polite live region for disabledReason)

## packages/ui/src/cockpit-roi-strip.tsx
✓ pass (aria-label on section, aria-hidden on HelpCircle, tabular-nums)

## packages/ui/src/cockpit-art.tsx
✓ pass (decorative SVG marked aria-hidden="true", explicit width/height)

## packages/ui/src/cockpit-stage.css
✓ pass (no transition: all, no outline-none without focus-visible replacement, honors prefers-reduced-motion incl. .cockpit-rank-row.is-clickable, touch-action: manipulation, tabular-nums)

## apps/web-merchant/src/pages/dashboard/DashboardPage.tsx
✓ pass (URL sync for range/storeId, loading skeleton, error retry state, polite live region on askNotice, C-09 closed)

## apps/web-merchant/src/pages/dashboard/DashboardRadarPanel.tsx
✓ pass (semantic list/listitem, decorative lamp/icon aria-hidden="true", >4 collapse/expand button)

## apps/web-merchant/src/pages/dashboard/DashboardInsightsSplit.tsx
✓ pass (SegmentedControl aria-label, list/listitem semantics, C-08 closed: PRO upgrade CTA + Enterprise clickable store row)

## apps/web-merchant/src/pages/dashboard/DashboardPinnedSection.tsx
✓ pass (centered Modal, SegmentedControl aria-label, decorative icons aria-hidden="true", "问总管家" button)

## apps/web-merchant/src/pages/dashboard/DashboardBriefModal.tsx
✓ pass (centered Modal size="lg", Tabs ariaLabel, list/listitem for formula rows)

## apps/web-merchant/src/pages/dashboard/DashboardAskAndOnboarding.tsx
✓ pass (LiquidSurfaceFrame + semantic buttons, decorative icons aria-hidden="true")

## apps/web-merchant/src/pages/dashboard/DashboardPayloadRenderer.tsx
✓ pass (ariaLabel forwarded to ChartTrend/ChartDistributionBar/ChartDonut/DataTable)
```

## 5. 待验证事项与业务测试缺口

1. **已执行验证**：`pnpm check:constraints`、`@lingshu/ui` 构建与 `@lingshu/ui` / `@lingshu/web-merchant` `typecheck`、13 条前端单测（4 + 4 + 5）、5 条真机 PG + Redis 集成测试（数据零残留）、双 UI Skill 离线逐行审计（0 阻断）。
2. **业务测试缺口（回传编排者，不自行派发）**：
   - 尚未执行真实浏览器端到端验证（1440px / 1280px / 768px 响应式视觉核对、5 种经营/角色态切换、`/crm?overdueOnly=true` 与 `/scrm?tab=config|live` 跨页跳转、历史早报与 946 设置居中弹窗实测）。可按需通过 `my-create-test-plan` 或浏览器实测完成上线前验收。
