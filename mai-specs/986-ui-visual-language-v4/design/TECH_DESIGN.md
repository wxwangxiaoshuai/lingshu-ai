# AI-Native 视觉语言 v4 与组件体系全面升级 技术方案

> Feature：986 | 有效需求来源：[`spec/PRD.md`](../spec/PRD.md)（FR-01~FR-14、CR-01~CR-04、BR-01~BR-15、AC-01~AC-14）+ 设计源文件 [`spec/design/lingshu-design-v4.html`](../spec/design/lingshu-design-v4.html)（2026-12-03 负责人定稿）| Profile：标准（含 UI） | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：工作区当前状态（998 / 997 已落地） | 状态：已完成（2026-12-03 实施收口；商家端以侧栏 + 现有工作台为定稿，见「需求依据与验收」中的定稿调整）

## 需求依据与验收

- **范围**：令牌 v4 → 品牌标志 → L1 组件 18 项 → 双端壳层（均为侧栏）→ 登录页 → 商家首页（沿用现有工作台）→ 管理端系统概览 → 画廊 → 门禁 → 规范文档（FR-01~FR-13）。AI 编排、L2/L3、桌面端、暗色主题不在范围。
- **定稿调整（2026-12-03，负责人决定）**：商家端沿用侧栏壳层与现有工作台首页，**不交付**图标轨（rail）、生成式画布、工作区标签与 ⌘K 接入商家端；原 D-06 的 rail 部分、D-07、D-08、D-10 与任务 T-07、T-11、T-12 随之取消，相关代码已删除，不留未使用代码（见 §6）。PRD 已同步。
- **设计依据**：三屏与规格以 `lingshu-design-v4.html`（`?v=login|merchant|admin|spec`）为准（BR-14 已满足，另有 2 处设计补充见 §1.3 D-09）。
- **验收**：AC-01~AC-14 的落点见 §2.5「验收映射」；AC-14 要求既有 998/997 测试通过，但壳层 DOM 结构变更，**需同步改测试选择器而不改业务断言**（见 §4）。

## 1. 方案概述

### 1.1 目标与设计原则

1. **Token 单一真源**：颜色/圆角/阴影/字号/动效只在 `packages/ui/src/tokens.css` 定义，其余位置只消费。
2. **改值不改名**：沿用现有 `--color-*` / `--radius-*` / `--shadow-*` 名称（`packages/ui` 346 处、两应用 259 处颜色类在用），只替换取值并增量新增，避免 600+ 处类名重写。
3. **应用只写布局**：视觉形态（圆角/阴影/渐变/图标块/AI 标识）全部由 `@lingshu/ui` 组件承载；`apps/*` 不再出现 `rounded-*`、`shadow-*`、渐变类、任意值。
4. **复用优先**：现有 Button / Input 家族 / SelectInput / UnderlineTabs / Modal / Drawer / Popover / Tooltip / LightTable / StepRail / EmptyState / PageSkeleton 原位升级，不另起炉灶；只新增缺失的组件。
5. **不留未使用代码**：定稿后无业务使用的组件、契约、参数与脚本一律删除，由 `tsc --noUnusedLocals` 与全仓检索把关。
6. **业务行为零变更**：路由、权限、权益、登录与会话逻辑不改（BR-15）。

### 1.2 总体架构

```mermaid
flowchart TB
  subgraph ui[packages/ui]
    TK[tokens.css 三层 Token + 字体 + 动效]
    PR[原语: Button / Input / Checkbox / Radio / Switch / Tag / Avatar / Progress ...]
    CP[复合: DataTable / Pagination / Command / Combobox / Tabs / AlertDialog ...]
    BR[brand: BrandMark / BrandLogo]
    SH[shell: SidebarShell / Topbar / MobileDrawer]
    AU[auth: AuthLayout / AuthHero]
  end
  subgraph merchant[apps/web-merchant]
    MS[MerchantAppShell + merchant-nav 分组映射]
    WB[WorkbenchPage 现有工作台]
  end
  subgraph admin[apps/web-admin]
    AS[AdminAppShell]
    OV[OverviewPage]
    GL[gallery /ui-preview]
  end
  GATE[scripts/check-constraints + ui-rules]
  TK --> PR --> CP --> SH
  TK --> BR --> SH
  BR --> AU
  SH --> MS
  SH --> AS
  AU --> MS
  AU --> AS
  CP --> OV
  ui --> GL
  GATE -. 扫描 .-> ui
  GATE -. 扫描 .-> merchant
  GATE -. 扫描 .-> admin
```

**依赖方向**：`ui → (不依赖 shared)`；`apps → ui + shared`。`@lingshu/ui` 只提供展示型组件（props 自含），业务映射（如商家端导航分组）在应用侧完成。

### 1.3 关键决策

| 编号 | 决策 | 选择与理由 | 备选 / 代价 |
|---|---|---|---|
| D-01 | Token 命名 | **沿用现名改值 + 增量新增**。`brand`→`#1A66FF`、`brand-hover`→`#2A6DEB`（白字 4.7:1，评审 P1-1）、`brand-action`→`#0A4FD6`（按下 / 文字强调）、`brand-strong`→`#0A2A6E`、`accent`→`#00D6B9`、`surface-selected`→`#E8F0FF`、`canvas`→`#F5F6F7`（灰底板）；新增 `workspace #F8FAFD`（主画布底）、`brand-subtle`、`brand-deep`、7 色 `hue-{blue,wathet,turquoise,green,yellow,orange,red}` ×（实色 / `-bg` / `-fg`）、`border-strong #C9CDD4`、`divider #EFF0F1`、`dataviz-1..6`、`danger-solid #D03F3B` / `danger-solid-hover #B8332F`（白字实心红）；7 色 `-fg` 已按 NFR-01 加深（见 §2.2） | 改名为 `text-primary` 等需重写 600+ 处类名，风险与收益不成比例。PRD R-01 的「语义名」以 §2.2 映射表登记，文档对照 |
| D-02 | 三层 Token | ① 原始层 `:root { --ref-* }`（色阶、字号、时长，不生成工具类）；② 语义层 `@theme inline { --color-brand: var(--ref-blue-600) … }`（生成 Tailwind 工具类）；③ 组件层 `@utility`：`bg-ai-solid`（AI 按钮底，承载白字）、`text-ai-gradient`（取 `--gradient-ai-text`，仅大字）、`ai-border`（1.5px 渐变描边）、`shadow-brand`、`shadow-dock`、`num`（等宽数字）。**所有十六进制与渐变只存在于 `tokens.css`** | Logo 渐变色也走 CSS 变量（`--brand-*`），SVG 内以 `style={{stopColor:'var(--…)'}}` 引用；静态 `*.svg/*.png` 资产不在扫描范围 |
| D-03 | 圆角 | 五档 `xs4 / sm6 / md8 / lg12 / xl16`，删除 `2xl`。**同批做类名代码迁移**：`rounded-xl→rounded-lg`、`rounded-2xl→rounded-xl`（保持原视觉尺寸），原 `rounded-lg`(10px) 随令牌变为 12px（22 处，有意增大） | 不动旧值会与设计稿不一致 |
| D-04 | 字体 | **中文：HarmonyOS Sans SC（PRD FR-03）**，**子集化 + WOFF2**（负责人 2026-12-03 要求控制页面体积并承担许可风险，官方许可 2.2 条禁止修改，见 RK-11）。由一次性脚本 `scripts/fonts/subset-harmonyos-sans.sh`（`pyftsubset`，产物入库、CI 不执行）生成：切片 `l1`＝GB2312 符号 + 一级汉字 3,755 + ASCII / 常用标点（4,819 码位），切片 `l2`＝二级汉字 3,008，各 Regular / Medium / Bold 三个字重，共 6 个 `.woff2`（约 450–540 KB 一个）与生成的 `harmonyos-sans-sc.css`（`unicode-range` 合并区间，Brotli 后约 9 KB），入库 `packages/ui/src/fonts/harmonyos-sans-sc/`；官方原版 TTF 不入库（可由脚本头部链接重新下载）。字重映射：400→Regular、`500 600`→Medium、700→Bold，`font-display: swap`，浏览器只下载页面实际用到字符所在的切片：**常规界面只下 `l1` 的 Regular + Medium，实测约 1.0 MB（原版 TTF 约 16.5 MB）**。`tokens.css` 通过 `@import "./fonts/harmonyos-sans-sc/harmonyos-sans-sc.css"` 引入。西文与数字：Inter（新增依赖 `@fontsource-variable/inter`，OFL，按 unicode-range 按需加载）。`--font-sans: "Inter", "HarmonyOS Sans SC", system-ui, "PingFang SC", "Microsoft YaHei", sans-serif`；数字 `tabular-nums`（`num` 工具类）。「关于灵枢」弹层（T-03b）显著声明 HarmonyOS Sans | 不子集化则每字重约 8.2 MB，首访不可接受；二级字及生僻字落到系统字体 |
| D-05 | 品牌标志 | `BrandMark` 改为**内联 SVG**（三叶路径 × 0/120/240° 旋转，`useId` 生成唯一渐变 id，避免多实例冲突），变体 `color / dark / mono`；`BrandLogo` 为横版组合标（标志 +「灵枢 AI」+「LINGSHU AI」）。静态资产：`favicon.svg` + 180/512 PNG 由设计源文件在浏览器中导出一次后入库 `apps/*/public/`，**不引入图片处理依赖** | 若需 CI 自动生成需新增 `sharp`（未获批，暂不做） |
| D-06 | 壳层 | `app-shell.tsx`（419 行，已超 300 行上限）拆为 `shell/` 子目录：`shell-frame`（灰底板 + 白主画布圆角）、`sidebar-shell`（商家端 220px / 管理端 232px）、`topbar`、`mobile-drawer`、`skip-link`、`nav-list`、`page-container`。`AppShell` 为门面，只有侧栏一种布局，保留 Skip Link、⌘K（管理端）、窄屏抽屉。**定稿调整**：原方案的 64px 图标轨（rail）与 `WorkspaceTabs` 取消并已删除 | 另起 `RailAppShell` 会重复一份壳层逻辑；rail 因商家端定稿为侧栏而不再需要 |
| D-07 | 分组弹层 a11y | **作废**（随图标轨取消）。侧栏为常驻文字导航，无弹层，沿用 998 的 `nav-list` 键盘与 `aria-current` 语义 | — |
| D-08 | 画布块契约 | **作废**（随生成式画布取消）。`packages/shared/src/canvas.ts` 及子路径导出已删除；007 如需画布，按其自身需求重新设计契约 | 避免保留无消费方的契约 |
| D-09 | 壳层信息补位 **（已确认并落地）** | 门店切换 → 顶栏（单店租户不渲染，符合「单店折叠」原则）；套餐 / 积分摘要 → 头像菜单顶部卡片（保留 `billing.view` 权限判断与跳转「订阅与账本」）；「关于灵枢」位于头像菜单。商家端 `UserMenu`、管理端 `AdminUserMenu` | — |
| D-10 | 画布状态 | **作废**（随生成式画布取消）。商家首页沿用现有工作台，无 reducer / 编排定时器 | — |
| D-11 | 画廊 | 管理端新增路由 `/ui-preview`（`src/gallery/*`，按目录分文件，单文件 ≤ 300 行），**位于登录壳层之外，仅 `import.meta.env.DEV` 或 `VITE_UI_GALLERY=on` 时注册**，生产默认不暴露。现有 `apps/web-admin/ui-preview/`（独立 Vite 入口，供 `verify-admin-ui.mjs` 使用）保持不动 | 放入登录壳层会导致截图/自动化需带会话 |
| D-12 | 门禁 | `scripts/check-constraints.mjs` 保留既有 7 组检查；新增规则模块 `scripts/constraints/ui-rules.mjs`（纯函数 `scanUiSource(relPath, text)`）+ `scripts/constraints/ui-rules.test.mjs`（`node --test` 正反例，满足 AC-02）。规则见 §2.3-⑩ | 在主脚本内继续堆叠会超过 300 行 |
| D-13 | `apps/*` 的「只写布局类」边界 **（已确认：2026-12-03 负责人选严格口径）** | 按 PRD 字面：`apps/*` 禁任意值、调色板色、语义颜色类（`text-content*`、`bg-surface*`、`border-hairline` 等）、渐变与 AI 专用类、`shadow-*`、`rounded-*`；只允许布局类（flex/grid/gap/间距/宽高/定位/溢出/显隐/响应式）。收口手段：新增 `Text`（`tone`: default/muted/subtle/brand/success/warning/danger、`size`）、`Heading`、`Surface`（`tone`/`bordered`/`padding`）、`Divider`、`Icon` 着色 `tone` 等**语义原语**，业务页以 props 表达视觉，不写类 | 工作量：存量约 **380 处**（259 颜色类 + 76 自定义字阶类 + 33 圆角 + 9 阴影 + 4 任意值；评审 P1-2 更正）需迁移，并波及 986 范围外页面（`TeamSettingsPage` 1188 行、`StoresSettingsPage` 等），按「分批迁移 + 棘轮基线」落地，见 RK-10、T-15 |
| D-14 | 新增依赖（已获 PRD §7 同意） | `@radix-ui/react-{checkbox,radio-group,switch,avatar,progress,alert-dialog,toggle-group}`、`cmdk`、`@fontsource-variable/inter` | `Tabs / Tooltip / Popover / Select / Dialog / Dropdown` 已有，不重复引入 |
| D-15 | 规范真源 | 重写 `lingshu-ui-ux`：`SKILL.md`、`tokens.md`、`layout-shell.md`；新增 `motion-depth.md`、`data-viz.md`、`component-catalog.md`、`brand.md`；`components-feishu.md` → `components.md`，并同步修改 `AGENTS.md` 路由表及全部引用；「禁止项清单」改为「设计评审清单」 | 命名含外部品牌，违反 BR-12 |

## 2. 详细设计

### 2.1 数据结构、数据流与接口

**① 壳层与导航接口（`packages/ui/src/shell/types.ts`）**

```ts
export interface AppShellNavItem {
  id: string; label: string; path: string; icon: ReactNode;
  badge?: number; badgeTone?: 'orange' | 'red';
  locked?: boolean; lockHint?: string;       // 无权益：显示锁标（沿用 998）
}
export interface AppShellNavGroup {
  id: string; title?: string;
  items: readonly AppShellNavItem[];
}
export interface AppShellProps {
  navGroups: readonly AppShellNavGroup[];
  footerGroup?: AppShellNavGroup;               // 设置，固定在侧栏底部
  topbarLeading?: ReactNode;                    // 页面标题
  topbarTrailing?: ReactNode;                   // 门店切换、通知、头像菜单
  // …其余沿用：brand / navAriaLabel / activePath / renderNavLink / topBanner / canvasMode / onSearchTrigger
}
```

商家端 `routes.tsx` 的 `MerchantNavRouteMeta` 增加 `group: 'hub'|'growth'|'reach'|'agents'|'settings'`；分组定义（标题、顺序）为 R-03 的单一注册表 `MERCHANT_NAV_GROUPS`，`merchant-nav.ts` 的纯函数 `buildMerchantNav` 按权限/权益过滤后映射，`MerchantAppShell` 消费，**路径、名称、权限、权益字段一律不改**。

### 2.2 配置与 Token 映射

| PRD 语义名（R-01） | 现有 Tailwind 名（D-01 沿用） | v4 值 |
|---|---|---|
| brand / hover / active | `brand` / `brand-hover` / `brand-action` | `#1A66FF` / `#2A6DEB` / `#0A4FD6` |
| brand-deep | `brand-strong` | `#0A2A6E` |
| accent | `accent` | `#00D6B9` |
| text-primary / secondary / tertiary | `content` / `content-muted` / `content-subtle` | `#1F2329` / `#646A73` / `#6D7178`（白底 4.9:1；另新增 `content-disabled #BBBFC4`，禁用控件对比度豁免，需在 `tokens.css` 的 `@theme` 中声明 `--color-content-disabled`） |
| border / border-strong / divider | `outline` / `control-outline` / `hairline` | `#DEE0E3` / `#C9CDD4` / `#EFF0F1` |
| base / canvas | `canvas` / **新增** `workspace` | `#F5F6F7` / `#F8FAFD` |
| 语义色（success/warning/danger） | `success` `warning` `danger`（+`-subtle`） | 实色（图标块 / 描边 / 圆点，**不承载文字**）：绿 `#34C724`、橙 `#FF8800`、红 `#F54A45`；浅底取 `hue-*-bg`；**文字一律用加深后的 `-fg`**：蓝 `#0A4FD6`、天蓝 `#037199`、青 `#067768`、绿 `#237919`、黄 `#8B6202`、橙 `#9E5501`、红 `#BC322B`（对各自 `-bg` ≥ 4.7:1）；白字实心危险色 `danger-solid #D03F3B` |
| shadow-control / card / overlay | `shadow-xs` / `shadow-card` / `shadow-overlay` | PRD R-01 蓝调三层；另增 `shadow-brand`、`shadow-dock` |

**用色规则（对比度）**：浅蓝底（`surface-selected` / `brand-subtle`）上的文字用 `brand-action`（5.9:1），不用 `brand`（4.18:1）；渐变不承载小字；红色实色 `#F54A45` 与各 hue 实色只做图标块、描边、圆点。

其余：`--default-transition-duration: 200ms`，动效时长在 `@theme` 中以 Tailwind v4 识别的命名空间声明（`fast 120ms / slow 300ms`，T-01 实装时核对生成的 `duration-fast` 类，评审 P2-1），另有 `--ease-standard`；AI 渐变三档 `--gradient-ai`（装饰）/`--gradient-ai-solid`（`#1A66FF → #0A72C8 → #00796F`，白字 ≥ 4.7:1）/`--gradient-ai-text`（`#1A66FF → #0A7FD6 → #00A08F`，大字 ≥ 3.2:1）；字阶新增 `text-display-sm/md/lg = 28/32/40`；控件高度沿用 `control-sm/md/lg = 28/32/40`（现 36 → 40，`control-auth` 并入 `lg`）。

**Feature 开关**：`VITE_UI_GALLERY`（`on` 时生产构建也注册画廊路由），默认关闭。

### 2.3 分模块设计

| # | 模块 | 路径 | 变更要点 |
|---|---|---|---|
| ① | 令牌 | `packages/ui/src/tokens.css` | 三层结构（D-02）；`@keyframes` 与 `--animate-*`（hero 入场、骨架、步骤打勾）；`@media (prefers-reduced-motion)` 把动画时长置 0 且 `animation-fill-mode: both`（保证直接显示完成态）；Toast 样式随新令牌调整 |
| ② | 品牌 | `brand/brand-mark.tsx`、`brand-logo.tsx` | D-05；`size` 支持 16/24/32/48/自定义；`alt` 由 `aria-label` 提供；`public/favicon.svg` 与 `index.html` `<link rel="icon">` 两端更新 |
| ③ | 按钮与输入 | `button.tsx`、`form-field.tsx`、`textarea.tsx`、`select.tsx` | Button 变体：`primary / secondary / text / danger-outline / danger / ai`（+ `icon`），尺寸 `sm28 / md32 / lg40`，`loading`；禁用态用 `disabled:` 变体且**不被 hover/active 覆盖**（设计稿已踩坑）；ButtonGroup。Input：`md32 / lg40`，状态 默认/悬停/聚焦/错误/禁用；现有 `FormField / TextInput / PhoneInput / SmsCodeInput / PasswordInput` 升级而不改 API |
| ④ | 新增原语 | `checkbox / radio-group / switch / segmented-control / tag / avatar / progress / skeleton / app-icon / breadcrumb.tsx` | 基于 Radix；`Tag` 接管并保留 `StatusBadge`（`tone` 扩展到 7 色 + gray，旧值兼容）；`AppIcon` = 多彩图标块（`hue` 取 R-02 映射，BR-05） |
| ⑤ | 复合组件 | `data-table.tsx`、`pagination.tsx`、`command.tsx`、`combobox.tsx`、`tabs.tsx`、`alert-dialog.tsx`、`banner.tsx`、`stat-card.tsx` | `DataTable` 在 `LightTable` 之上增加列定义、排序态、空/加载/错误态与行悬停（保持语义化 `<table>`）；`UnderlineTabs` 迁入 `tabs.tsx` 并保留导出名；`Command` 基于 `cmdk`，分组 + 最近访问；`Modal / Drawer` 升级视觉并补危险确认专用 `AlertDialog`；`TopBanner / InlineCallout / DismissibleNoticeBar` 合并进 `banner.tsx`（旧导出保留） |
| ⑥ | 壳层 | `shell/*` | D-06；`Topbar`（品牌 / 折叠 / 页面标题 + 搜索 + 通知 + 头像菜单）；窄屏 < 1024px 侧栏→抽屉 |
| ⑦ | 登录 | `auth/auth-layout.tsx`、`auth/auth-hero.tsx` | 取代 `auth-visual-showcase.tsx`（删除并从 `index.tsx` 移除导出）；`AuthHero` = 三叶光效 + 4 张标签，装饰层 `aria-hidden`，整体一句 `aria-label`；入场动画只播一次；`AuthLayout` 新增 `tagline`（`lead + highlight`，`highlight` 用 `text-ai-gradient`，BR-03 唯一允许的文本场景）、`perk`（权益条，空则隐藏）、`trustItems`；< 1000px 隐藏 `AuthHero`。注册 / 找回密码 / 邀请加入页继承新骨架，业务表单不改 |
| ⑧ | 画布组件 | — | **已取消并删除**（定稿调整） |
| ⑨ | 应用接入 | `apps/web-merchant/src/{layout,pages}`、`apps/web-admin/src/{layout,pages/OverviewPage.tsx,gallery}` | 商家端：`MerchantAppShell` 消费 `buildMerchantNav` 分组，门店切换入顶栏、账本摘要与「关于灵枢」入 `UserMenu`；首页沿用 `WorkbenchPage`（仅应用 v4 组件）。管理端：CR-04 改名（仅 `label`，路由/权限不动）、`AdminUserMenu`；`OverviewPage` 见下表 |
| ⑩ | 门禁 | `scripts/constraints/ui-rules.mjs` | 见下 |
| ⑪ | 规范 | `.agents/skills/lingshu-ui-ux/**`、`AGENTS.md` | D-15 |

**管理端系统概览的数据落地（FR-08，数据源沿用 998）**

| 区块 | 数据来源 | 处理 |
|---|---|---|
| KPI 卡 ×4 | 现有 `/api/v1/admin/overview`：`activeTenants` / `grossMarginPct` / `onlineDesktopNodes` / `complianceBlocksToday` | 以**真实 4 项指标**替换设计稿中的示意项（租户蓝、毛利青、桌面端天蓝、合规拦截红，按 R-02 近似映射）；数字格式保持（如 `68.5%`）；环比无接口 → 显示「—」+ 悬停「数据接入中」（C-15） |
| 待处理事务条 | 无接口 | 渲染条框，分类计数位显示「—」+「数据接入中」；**不得**显示「暂无待处理事项」（会误导为无事务） |
| 趋势图 / 系统健康 | 无接口 | 卡片内显示「数据接入中」空态（`EmptyState` 紧凑型），图表套件属 L2，不在本次实现 |
| 最新入驻商家 | `adminTenantsApi.list({ page: 1, pageSize: 5 })`（`TenantsPage` 已用） | `DataTable` 展示：名称 / 行业 / 套餐 / 状态 / 入驻时间 |

**⑩ 门禁规则**

| 规则 | 作用域 | 说明 |
|---|---|---|
| U1 十六进制 / `rgb()` `hsl()` 字面量 | `packages/ui`、`apps/*` 的 `.ts/.tsx/.css`（排除 `tokens.css`） | 提示「改用 Token」 |
| U2 任意值（颜色/字号/圆角/阴影/间距） | 同上 | 禁 `(text\|rounded\|shadow\|bg\|border\|ring\|fill\|stroke\|from\|via\|to\|divide\|outline)-[`，及 `(p\|m\|gap\|space)-…-[`；宽高 / 栅格 / 定位类任意值允许 |
| U3 调色板色 | 同上 | `(bg\|text\|border\|ring\|fill\|stroke\|from\|via\|to\|divide\|outline)-(red\|…\|slate)-\d+`；紫粉补全 `pink / rose / fuchsia / violet / indigo / purple`（BR-01） |
| U4 应用只写布局类 | 仅 `apps/*`（排除 `*.test.tsx`） | 禁：渐变（`bg-gradient-*`、`bg-linear-*`、`from-/via-/to-`）、AI 专用类（`text-ai-gradient`、`ai-border`，BR-03 只能经 ui 组件）、`shadow-*`、`rounded-*`（`-none` 除外）、**语义颜色类**（`(bg\|text\|border\|ring\|fill\|stroke\|divide\|outline\|placeholder)-(brand\|content\|surface\|canvas\|workspace\|outline\|hairline\|accent\|control\|danger\|success\|warning\|hue)…`，D-13 严格口径）、自定义字阶类（`text-label/body/section/heading/metric/display-*` 须经 `Text` / `Heading`）。**棘轮基线**：`scripts/constraints/ui-baseline.json` 记录存量页面的命中数，只允许减少不允许新增；986 范围内文件基线为 0 |
| U5 画廊登记 | `packages/ui/src/index.tsx` | 每个新导出的 PascalCase 组件必须出现在 `apps/web-admin/src/gallery/registry.ts` 的 `covers` 中，或在 `exempt` 中写明理由 |
| U6 文件体量 | `packages/ui/src`、`apps` 新增文件 | ≤ 300 行（仅提示警告，不阻断存量文件） |

报错格式：`[UI 走样写法] <文件>:<行> <命中片段> —— <改用提示>`。`node --test scripts/constraints/ui-rules.test.mjs` 提供正反例，接入根脚本 `pnpm check:constraints`。

### 2.4 供评审的代码设计

**Button（`button.tsx`）**

```ts
export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 rounded-sm border border-transparent font-medium transition-colors duration-fast focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:border-outline disabled:bg-surface-hover disabled:text-content-disabled disabled:shadow-none',
  {
    variants: {
      variant: {
        primary: 'bg-brand text-on-action shadow-brand enabled:hover:bg-brand-hover enabled:active:bg-brand-action',
        secondary: 'border-control-outline bg-surface text-content shadow-xs enabled:hover:border-brand enabled:hover:text-brand enabled:active:bg-surface-selected',
        text: 'text-brand enabled:hover:bg-surface-selected enabled:active:bg-surface-selected-hover',
        'danger-outline': 'border-danger-border bg-danger-subtle text-hue-red-fg enabled:hover:bg-danger-subtle-hover',
        danger: 'bg-danger-solid text-on-action enabled:hover:bg-danger-solid-hover',
        ai: 'bg-ai-solid text-on-action shadow-brand enabled:hover:brightness-105 disabled:bg-none', // BR-03：仅 AI 入口；底色用承载白字的 ai-solid
        link: 'px-0 text-brand hover:underline',
      },
      size: { sm: 'h-control-sm px-3 text-label', md: 'h-control-md px-4 text-body', lg: 'h-control-lg px-5 text-body', icon: 'size-control-md p-0' },
    },
    defaultVariants: { variant: 'secondary', size: 'md' },
  },
);
```

> 所有 hover/active 均以 `enabled:` 前缀限定，从机制上杜绝「禁用态悬停变色」问题（设计迭代中出现过）。`loading` 保持 `aria-busy` + 占位不抖动实现。``ghost`（无底无框灰字，悬停浮起浅底）**保留**，专用于顶栏图标按钮与头像触发按钮（商家端、管理端一致）；原 `ghost` 的其余用法已迁移为 `text` / `secondary`。

**AI 渐变描边（`tokens.css` 组件层，用于侧栏 AI 总管家入口与「即将上线」状态页图标）**

```css
@utility ai-border {
  border: 1.5px solid transparent;
  background:
    linear-gradient(var(--color-surface), var(--color-surface)) padding-box,
    var(--gradient-ai) border-box;
}
```

**BrandMark 变体（`brand/brand-mark.tsx` 骨架）**

```tsx
const PETAL = 'M24 24C18.5 18 19.5 8.5 27.5 5C31.5 3.3 36.5 4.5 38.6 7.8C41 11.6 39 17 34.5 19.8C31.2 21.9 27.4 23 24 24Z';

export function BrandMark({ size = 32, variant = 'color', title = '灵枢 AI', ...rest }: BrandMarkProps) {
  const uid = useId();
  const fills = PETAL_FILLS[variant];                // color / dark / mono → CSS 变量名，不含十六进制
  return (
    <svg viewBox="0 0 48 48" width={size} height={size} role="img" aria-label={title} {...rest}>
      <defs>{fills.map((f, i) => <linearGradient key={f.id} id={`${uid}-${f.id}`} /* stop 使用 style={{ stopColor: 'var(--…)' }} */ />)}</defs>
      {[0, 120, 240].map((deg, i) => (
        <path key={deg} d={PETAL} transform={`rotate(${deg} 24 24)`} fill={`url(#${uid}-${fills[i].id})`} />
      ))}
      <circle cx="24" cy="24" r="2.4" fill="var(--brand-hub)" />
    </svg>
  );
}
```

### 2.5 验收映射与测试

| AC | 验证落点 |
|---|---|
| AC-01 / AC-02 | `ui-rules.test.mjs` 正反例（`rounded-[10px]`、`text-[13px]`、`bg-blue-500`、`#1A66FF` 于组件内、`bg-pink-500`）；全仓 `pnpm check:constraints` 通过 |
| AC-03 | 门禁 U4（apps 无 AI 专用类）+ 搜索 `text-ai-gradient\|ai-border` 仅出现在 `ai-dock / ai-badge / button(ai) / auth-layout` |
| AC-04 | `brand-mark.test.tsx`（三变体渲染、多实例渐变 id 唯一）+ 画廊 16px 截图 |
| AC-05 / AC-06 | 沿用并更新 `App.test.tsx` 登录用例；新增 10 位手机号错误文案（C-06）、提交中防重复、断网提示用例；管理端无注册 / 权益条 / 扫码断言 |
| AC-07 | `merchant-nav.test.ts`：角色矩阵（老板 / 店长 / 运营）× 有无 `reach` 权益，分组与 R-03 一致、锁标数据、全空分组隐藏、路由路径不变；`App.test.tsx` 侧栏分组与头像菜单断言 |
| AC-08 | 商家首页沿用现有工作台：由 `App.test.tsx` 的工作台用例覆盖（场景示例回填、发送提示、快捷入口权限裁剪） |
| AC-09 | 每个 L1 组件一个 `*.test.tsx`（键盘 + 状态）；画廊覆盖 BR-10 状态矩阵；门禁 U5 |
| AC-10 | **对比度单测（T-01）**：读取 `tokens.css`，对「文字 / 背景」配对清单（标签 `-fg`/`-bg`、白字按钮、三级文字、品牌色在浅蓝底、AI 按钮渐变各色标）逐项计算，≥ 4.5（大字 ≥ 3）；离线读取 `web-design-guidelines/references/command.md` 逐文件审计，输出 `file:line`；键盘走查与「减少动态效果」切换人工检查 |
| AC-11 / AC-12 | 1280 / 1440 / 1920 / 1000 宽并排截图（精修稿 vs 实现）存 `review/screenshots/` |
| AC-13 | 规范与 `tokens.css` 色值一致性脚本检查 + 链接检查 |
| AC-14 | `pnpm test && pnpm typecheck` 全绿 |

**业务测试缺口**：无新增缺口。`shell.test.tsx`（侧栏折叠、抽屉）与两应用 `App.test.tsx`（分组导航、门店切换、头像菜单账本摘要）已按新结构调整选择器，业务断言未改，AC-14 全绿。

## 3. 风险与应对

| 编号 | 风险 | 影响 | 应对 |
|---|---|---|---|
| RK-01 | 色值对比度（评审 P1-1 实测）：原定稿的标签 `-fg`、白字危险按钮、AI 按钮白字、三级文字、品牌悬停均低于 4.5:1 | AC-10 / NFR-01 | **已处理**：PRD R-01 与设计源文件已加深（见 §2.2），AI 渐变拆为三档；T-01 加入对比度单测，色值再改动时由 CI 拦截；渐变文字仅限大字（≥ 24px） |
| RK-02 | 圆角令牌整体上移（`lg` 10→12）与 `xl/2xl` 代码迁移同批进行，漏迁会出现视觉错位 | 全站观感 | 迁移用一次性脚本 + 门禁 + 截图对照；`rounded-2xl` 先于 `rounded-xl` 处理的顺序错误会连环替换，脚本中用占位符两阶段替换 |
| RK-03 | 壳层 DOM 重构导致既有 `App.test.tsx` / `shell.test.tsx` 大面积失败 | AC-14 | §4 逐条列出受影响用例；业务断言（路由、权限、权益、门店、登录）一字不改，仅调整查询方式（如先 `hover` 分组再点子入口） |
| RK-04 | ~~分组弹层鼠标路径闪断 / 触屏无悬停~~ | — | **作废**（图标轨取消，无弹层） |
| RK-05 | 管理端概览多数模块无数据源，页面显稀疏 | 观感低于设计稿 | 占位卡保持设计稿栅格与尺寸，文案「数据接入中」；PRD 已允许（FR-08）；在 `ui-preview` 的三屏样张中以示意数据展示完整形态 |
| RK-06 | 门禁规则误伤存量代码 | CI 阻断 | 规则先落地并写测试，迁移完成后再接入 `pnpm check:constraints`；U6 仅警告 |
| RK-07 | `AuthHero` 动画在低端设备掉帧 / 影响 FCP | NFR-03 | 仅 `opacity / transform / stroke-dashoffset` 动画；`will-change` 动画结束即移除；本地生产构建实测 FCP |
| RK-08 | 新增依赖较多（9 个） | 包体与维护 | 均为 Radix 同族或单一用途；画廊与 `cmdk` 按路由 / 按需懒加载；`pnpm build` 记录体积对比 |
| RK-09 | `AuthVisualShowcase` 移除属破坏性变更 | 外部引用 | 全仓检索确认仅 `AuthLayout` 引用后删除，不保留兼容导出 |
| RK-10 | 严格口径（D-13）要求约 380 处写法迁移（259 颜色类 + 76 字阶类 + 33 圆角 + 9 阴影 + 4 任意值），波及 986 范围外的大页面 | 工期、回归面 | ① 先补齐 `Text / Heading / Surface / Divider` 原语；② 986 范围内文件（壳层、登录 / 注册 / 找回密码 / 邀请加入四类认证页、管理端登录与 API 错误页、工作台、概览、画廊、`apps/web-admin/ui-preview/` 入口）一次迁完，基线 0；③ 范围外页面（`TeamSettingsPage`、`StoresSettingsPage`、`TenantsPage` 等）用棘轮基线分批迁移，**迁移只换写法、不改业务逻辑**，现有测试保护；④ 若评审认为工期过长，可在评审时把范围外页面的完成时点另行排期（基线机制保证不新增） |
| RK-11 | **许可风险（负责人已决定承担）**：HarmonyOS Sans 官方许可 2.2)「不得对字体做任何修改」，子集化与格式转换存在被认定为修改的风险；另网页下发字体是否属「单独分发」也有解释空间 | 合规 | ① 上线前由负责人向华为取得书面确认（Q-02 跟进）；② 不改名、不改字形、不合并其他字体，仍保留版权与许可文本并在「关于灵枢」声明；③ **降级开关**：删除 `tokens.css` 中的字体 CSS 引入即退回系统字体栈，Token 与页面不受影响；④ 子集生成脚本保留，若华为提供官方 Web 字体或允许范围明确，可按其口径重新生成 |
| RK-12 | 子集外的生僻字回退系统字体，字重 / 字形与 HarmonyOS 不一致；`unicode-range` CSS 较大（原始 124 KB，Brotli 后约 9 KB、gzip 约 48 KB） | 观感、首屏 | 常规界面文案基本落在一级字内；生僻字回退属可接受；CSS 要求由网关开启 Brotli / gzip（与 RK-11 前的 CDN 要求一致）；登录页首访用 3G / 4G 限速实测并写入 T-16 |

## 4. 兼容性与迁移

- **路由 / 权限 / 权益 / 会话**：不变。分组仅影响导航呈现（CR-01）。
- **导出兼容**：`StatusBadge`、`Card`、`MetricCapsule`、`LightTable`、`InlineCallout`、`UnderlineTabs`、`TopBanner`、`DismissibleNoticeBar` 保留原导出名与 props；`Button` 的 `ghost` 保留（顶栏图标与头像触发按钮专用）；删除 `AuthVisualShowcase`。
- **需调整的既有测试（仅选择器 / 结构）**：
  - `apps/web-merchant/src/App.test.tsx`：侧栏按分组展示 10 条一级路由、门店切换（入口移至顶栏）、账本摘要（移至头像菜单）；业务断言不变。
  - `apps/web-admin/src/App.test.tsx`：CR-04 改名后的导航文案；概览 KPI 数值断言（`42 / 68.5% / 19 / 7`）不变。
  - `packages/ui/src/shell.test.tsx`：AppShell 侧栏用例（折叠、抽屉、⌘K）；AuthLayout 用例改测新 props。
- **数据 / 迁移**：无数据库变更；`localStorage` 键 `ls.merchant.sidebar.collapsed`、`ls.admin.sidebar.collapsed` 沿用，行为不变。

## 5. 任务分解

| 阶段 | 编号 | 任务 | 关联 | 依赖 | 状态 |
|---|---|---|---|---|---|
| A 基础 | T-01 | `tokens.css` v4 三层 Token、字体（引入已生成的 HarmonyOS Sans SC 子集 CSS + Inter 依赖）与 `@utility`；**对比度单测**（评审 P1-1）；圆角类名迁移脚本并执行 | FR-01/03、D-01~04 | — | ✅ |
| | T-02 | 门禁 `ui-rules.mjs` + 正反例测试（先写、先不接入主脚本） | FR-13、AC-02 | — |
| | T-03 | `BrandMark` / `BrandLogo` 内联 SVG、favicon 与 PNG 资产、两端 `index.html` | FR-02、AC-04 | T-01 |
| | T-03b | 「关于灵枢」弹层（头像菜单入口，双端）：版本、第三方字体声明（HarmonyOS Sans，含许可文本链接），满足许可「产品内显著声明」 | FR-03、BR-13 | T-08 |
| B 组件 | T-04 | Button / Input 家族 / Textarea / Select 升级；`ghost` 迁移；StatusBadge→Tag；Card / StatCard | FR-09 | T-01 | ✅ |
| | T-05 | 新增依赖；Checkbox / Radio / Switch / SegmentedControl / Avatar / Progress / Skeleton / AppIcon / Breadcrumb | FR-09 | T-04 |
| | T-06 | Tabs / DataTable / Pagination / Combobox / Command / AlertDialog / Banner；Modal / Drawer / Popover / Tooltip 视觉升级 | FR-09 | T-04 |
| C 壳层与页面 | T-07 | `packages/shared/src/canvas.ts` + 子路径导出 + 单测 | FR-07、D-08 | — | 已取消（画布契约） |
| | T-08 | `shell/*` 拆分与 rail / sidebar 实现、`WorkspaceTabs`、`Topbar`；`shell.test.tsx` 重写 | FR-05/06、D-06/07 | T-03、T-06 |
| | T-09 | `AuthLayout` + `AuthHero`；删除 `AuthVisualShowcase`；双端认证页接入：商家端登录 / 注册 / 找回密码 / 邀请加入四页（`MerchantLoginPage`、`MerchantRegisterPage`、`MerchantForgotPasswordPage`、`InviteJoinPage`）与管理端登录页；迁移后写法基线为 0（评审 P1-3） | FR-04 | T-03、T-04 |
| | T-10 | 商家端：`MERCHANT_NAV_GROUPS`、`MerchantAppShell`、门店切换与账本摘要迁移（D-09） | FR-05、CR-01 | T-08 |
| | T-11 | `packages/ui/src/canvas/*` 展示组件 | FR-07 | T-04~06 |
| | T-12 | 商家首页：`canvas-state`、`demo-canvas`、`render-block`、`WorkbenchPage` 装配；离线 / 错误 / 空态 | FR-07、AC-08 | T-07、T-10、T-11 |
| | T-13 | 管理端：`AdminAppShell`、CR-04 改名、`OverviewPage` | FR-06/08、CR-04 | T-08 |
| D 画廊与门禁 | T-14 | `/ui-preview` 画廊（Token 色板、品牌、L1 状态矩阵、三屏样张）与 `registry.ts` | FR-10、AC-09 | T-05、T-06、T-11 | ✅（画布样张已移除） |
| | T-15a | 新增语义原语 `Text / Heading / Surface / Divider` 与 Icon 着色 `tone`（含画廊登记与测试） | D-13 | T-04 |
| | T-15b | 986 范围内文件迁移为零颜色 / 圆角 / 阴影 / 任意值写法；生成 `ui-baseline.json`（范围外存量页面基线）；接入 `pnpm check:constraints` | FR-13、AC-01 | T-02、T-04~13、T-15a |
| | T-15c | 范围外存量页面（`TeamSettingsPage`、`StoresSettingsPage`、`TenantsPage` 等）分批迁移并下调基线，直至 0；可与 T-16 并行，完成时点评审时排期 | FR-13、AC-01 | T-15b |
| E 收口 | T-16 | 更新既有测试选择器（§4）；对比度脚本；`web-design-guidelines` 离线审计；1280/1440/1920/1000 并排截图；本地生产构建测 FCP | AC-05~12、14 | 全部 | ✅（遗留：商家端定稿截图重拍、本地生产构建 FCP 实测） |
| | T-17 | 重写 `lingshu-ui-ux` 规范、重命名 `components.md`、改 `AGENTS.md` 路由与全部引用、登记 L2/L3 目录（FR-11）；Inter 许可文本入库（HarmonyOS Sans 许可已入库）；构建产物须包含 `fonts/harmonyos-sans-sc/LICENSE.txt`；向华为确认子集化口径（Q-02） | FR-11/12、AC-13 | T-01、T-14 |


## 6. 已确认决策记录

| 编号 | 决策 | 确认 |
|---|---|---|
| D-09 | 门店切换 → 顶栏（单店租户不渲染）；套餐 / 积分摘要 → 头像弹层顶部卡片 | 2026-12-03 负责人确认 |
| D-13 | `apps/*` 严格口径：连语义颜色类也禁止，业务页经语义原语表达视觉 | 2026-12-03 负责人确认 |
| D-16 | 商家端定稿为侧栏 + 现有工作台；取消图标轨、生成式画布、工作区标签、⌘K 接入商家端（D-07、D-08、D-10 作废，D-06 仅保留侧栏）；相关代码、测试、画廊样张与一次性迁移脚本全部删除 | 2026-12-03 负责人确认 |
| D-17 | 顶栏图标按钮与头像触发按钮统一使用 `Button` 的 `ghost` 变体（商家端、管理端一致），`ghost` 保留 | 2026-12-03 负责人确认（方案一） |

### 收口遗留（不阻塞交付，需后续跟进）

1. 商家端定稿形态的 1280 / 1440 / 1920 / 1000 截图待重拍（旧图已在 `review/screenshots/README.md` 标注为历史方向稿）。
2. 登录页本地生产构建 FCP（NFR-03）未实测。
3. 向华为确认 HarmonyOS Sans「网页子集化嵌入」口径（Q-02 / RK-11）；未确认前保留一键降级为系统字体栈。
4. 负责人按设计评审清单签字（AC-12）。
