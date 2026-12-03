# 共享 UI 组件样式体系对齐、UI Skill 生命周期集成与登录/工作台门面重构 技术方案

> Feature：988 | 有效需求来源：[PRD.md](../spec/PRD.md)（v2 审校版） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main @ d36032b` | 状态：待评审

[返回需求简报](../BRIEF.md)

## 需求依据与验收

本方案基于有效 PRD [spec/PRD.md](../spec/PRD.md) 编写，覆盖全部功能需求（FR-01 ~ FR-06）、变更需求（999-Token/Component、997-AuthUI、998-AppShell）、业务规则（BR-01 ~ BR-05）、非功能要求（NFR-01 ~ NFR-04）及验收标准（AC-01 ~ AC-08）。

- **核心业务目标**：
  1. 以飞书视觉语言（`feishu.cn` / Universe Design）为审美基准，升级 `packages/ui` 全量 Design Tokens 与共用组件样式，消除过度圆润与原型感，保持公开 Props 向下兼容。
  2. 同步升级 `.agents/skills/lingshu-ui-ux/`，并将 `lingshu-ui-ux`（前瞻视觉审美与业务体验规范）与 `web-design-guidelines`（后置本地离线 Web 体验与 a11y 逐行审计）双 Skill 分工嵌入 `mai` SDD 生命周期，确保后续 UI 需求全程受控且兼容 `mai sync --conflict merge`。
  3. 重构商家端（`apps/web-merchant`）与管理端（`apps/web-admin`）的登录门面（含共享 `AuthLayout` 衍生认证页回归）与工作台框架（`AppShell` + `PageContainer` + `WorkbenchPage`），零回归保留所有认证、权限、套餐锁定与租户冻结契约。
- **验收锚点**：AC-01（Token 与全量共用组件）、AC-02（`lingshu-ui-ux` 同步）、AC-03（双 Skill 嵌入 `mai` 生命周期 + `mai doctor`）、AC-04（双端登录门面与衍生认证页多视口）、AC-05（双端 `AppShell` 一体化空间层级）、AC-06（商家端 `WorkbenchPage` 去研发化门面）、AC-07（全仓 `typecheck` / `build` / `test` / `check:constraints` 零回归）、AC-08（`web-design-guidelines` 离线逐行审计 P0/P1 清零）。
- **明确不做**：后端 API/DB/权限模型变更；AI 经营总管家真实流式对话与 A2UI 执行引擎接入；暗色主题（Dark Mode）全量实现；`apps/desktop-agent` 页面改造。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **Token 单一事实来源（Zero Hardcoded Hex）**：`scripts/check-constraints.mjs` 强制禁止除 `packages/ui/src/tokens.css` 外的任何硬编码 Hex 色值（含 Tailwind arbitrary 色值如 `bg-[#F2F3F5]`）。所有新增中性灰阶、底板灰、悬停/选中态与弥散投影统一定义于 `tokens.css` 的 `@theme` 块，组件与业务层 100% 消费语义类。
2. **源码去外部品牌化与零紫色铁律**：`scripts/check-constraints.mjs` 扫描全部 `.ts/.tsx` 与 `packages/ui/src/*.css` 拦截 `Feishu`/`Lark`/`ChatGPT`/`飞书` 及紫色系类名（`purple-*`/`violet-*`/`indigo-*`/`fuchsia-*`）。源码标识符、CSS Token 名与代码注释一律使用中立或灵枢语义（如 `canvas`、`content-subtle`、`shadow-overlay`）；仅在 Markdown 规范/PRD 文档中引用设计参考来源。
3. **零破坏性重构与向下兼容**：`@lingshu/ui` 全部已导出组件名与公开 Props 保持向后兼容（仅允许新增可选 Props），确保未列入本次门面改造的既有页面（门店设置、团队管理、KYB、租户管理等）自动平滑继承新视觉阶梯，零编译报错。
4. **业务层零原生表单控件**：`apps/web-*` 严禁引入 `<button>`/`<input>`/`<select>`/`<option>`/`<textarea>`。本次 `WorkbenchPage` 对话输入区直接复用 `@lingshu/ui` 的 `Textarea` 与 `Button`，不新增多余包装层。
5. **治理配置三层分层与防同步覆盖**：不在 `.my-ai-infra.json` 中强改只读内置 Skill 源码，而是采用「项目级常驻宪章（`.agents/rules/AGENTS.md`）+ 项目级规格模板（`mai-specs/_templates/`）+ 项目本地 `.agents/skills/my-*` 关键阶段门禁提示（配合 `mai sync --conflict merge`）」三层闭环，确保团队协作与 `mai` 工具升级两不误。

### 1.2 整体架构

本次改造为纯前端视觉体系与研发治理工程升级，不涉及后端服务与数据库变更。依赖关系遵循单向自底向上收敛：

```mermaid
flowchart TB
    subgraph L1["底座层：packages/ui（样式真源）"]
        T["tokens.css<br/>文字三阶 / 底板灰 / 圆角阶梯 / 弥散投影 / Toast 白底胶囊"]
        C["基础组件群<br/>Button / FormField / Select / Textarea / Tabs / Card<br/>Modal / Drawer / Popover / Dropdown / Tooltip<br/>StepRail / LightTable / NoticeBar / StateViews / ErrorPage"]
        S["壳层组件<br/>AuthLayout + AuthVisualShowcase<br/>AppShell + PageContainer"]
        T --> C
        T --> S
        C --> S
    end

    subgraph L2["应用门面层：双端消费（零原生控件）"]
        M["apps/web-merchant<br/>MerchantLoginPage + 衍生认证页回归<br/>MerchantAppShell + StoreSwitcher<br/>PlanLedgerSummaryCard + WorkbenchPage"]
        A["apps/web-admin<br/>AdminLoginPage<br/>AdminAppShell（角色汉化映射）"]
        S --> M
        S --> A
        C --> M
        C --> A
    end

    subgraph L3["治理闭环层：UI Skill 与 mai SDD 生命周期"]
        U1[".agents/skills/lingshu-ui-ux/<br/>同步新版 Token/组件/门面规范"]
        U2[".agents/skills/web-design-guidelines/<br/>离线 references/command.md 逐行审计"]
        G["mai 生命周期挂载点<br/>AGENTS.md + _templates/ + .agents/skills/my-*"]
        T -.同步规范真源.-> U1
        U1 --> G
        U2 --> G
    end
```

### 1.3 关键决策与 Review 索引

下表汇总本次设计的实质技术取舍，并显式回应 PRD 待确认事项（Q1~Q4）及 Stage 0 体验拷问：

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| --- | --- | --- | --- | --- |
| **D1：圆角与控件高度 Token 收敛策略** | 在 `tokens.css` 显式定义语义圆角阶梯 `--radius-xs: 4px`、`--radius-sm: 6px`、`--radius-md: 8px`、`--radius-lg: 10px`、`--radius-xl: 12px`，控件高度对齐 `28 / 32 / 36 / 40px`（`control-sm/md/lg/auth`），组件统一改用语义圆角类而非 `rounded-2xl` | 既有页面中依赖 `Card`、`Modal`、`A2UISurface` 的圆角会同步从 16px 收敛至 8~10px，视觉更精密；备选为仅改新建组件会导致全站圆角分裂 | 建议确认（已按 PRD FR-01/02 对齐） | [2.3.1](#231-packagesui-token-与共用组件样式体系对齐) |
| **D2：Toast 视觉回归纯白细框胶囊** | 移除 `AppToaster` 中两个 `<Toaster>` 的 `richColors` 属性，在 `tokens.css` 将 `[data-sonner-toast]` 改为纯白背景 `#FFFFFF` + `1px` `#EBEDF0` 细描边 + `--shadow-overlay` + 左侧语义实心图标（绿/蓝/橙/红）+ `#1F2329` 炭黑主字 | 需覆盖 Sonner 默认样式变量；备选保留彩色浅底与 PRD UI-01 及 `components-feishu.md` 冲突 | 已与 PRD AC-01 对齐 | [2.3.1](#231-packagesui-token-与共用组件样式体系对齐) |
| **D3：登录页版式与双端覆盖（回应 PRD Q1/Q2）** | 默认采用 **极简非对称双栏（42% 左栏品牌秩序视窗 + 58% 右栏纯净表单）**，并同步重构商家端与管理端；`AuthVisualShowcase` 移除 2×2 广告卡与渐变大字，改为 1 块高质感抽象产品秩序微缩视窗。同时 `AuthLayoutProps` 保持 100% 向下兼容，确保 `/register`、`/forgot-password`、`/invite/:token` 零改动自动升级 | **备选（PRD Q2）**：全屏极浅蓝白底 + 正中纯白精装浮卡单栏版式（切换成本极低，仅需调整 `AuthLayout` 外层网格与隐藏左栏，不改动表单与业务代码） | **待用户拍板（PRD Q2）**：确认采用「非对称双栏」还是切换「居中浮卡单栏」；并确认 Q1 双端同步、Q4 仅浅色主题 | [2.3.2](#232-双端登录门面重构authlayout--登录页) |
| **D4：工作台一体化底板与圆角画布实现** | `AppShell` 外壳采用 `bg-canvas`（`#F2F3F5`）统一包裹 `48px` 轻顶栏（`h-12`）与左侧导航区（展开 `220px`/`228px`，折叠 `60px` `w-[60px]`），取消顶栏与侧栏之间的十字硬边框；桌面端主内容容器包裹于 `lg:rounded-tl-[12px] lg:border-l lg:border-t lg:border-hairline bg-surface` 的纯白圆角画布内，`TopBanner` 与 `DismissibleNoticeBar` 贴合画布顶缘渲染 | 桌面端 `lg:` 以上才应用左上圆角与描边，窄屏保持满宽纯白避免浪费视口；备选保留传统白顶栏+十字分割线无法消除 ERP 割裂感 | 已与 PRD UI-03 / AC-05 对齐 | [2.3.3](#233-双端工作台框架与默认工作台重构) |
| **D5：`WorkbenchPage` 对话输入交互实现** | 复用 `@lingshu/ui` 的 `Textarea` + `Button` 组合出一体化无套框输入容器（外层 `rounded-xl border border-outline bg-surface shadow-card focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/15`），内嵌透明无框 `Textarea` + 右下发送按钮；支持点击示例指令胶囊一键填充，按 Enter / 点击提交弹出 `toast.info(COPY-04)` | 严格遵守零原生 `<textarea>` 门禁；`Textarea` 仅新增可选 `unstyled?: boolean` 或直接通过 `className` 覆盖边框/阴影实现一体化融合，零破坏性变更 | 已与 PRD COPY-01~04 / AC-06 对齐 | [2.3.3](#233-双端工作台框架与默认工作台重构) |
| **D6：双 UI Skill 嵌入 `mai` SDD 生命周期（回应 PRD Q3）** | 采用**项目级三层兜底**：① 更新 `.agents/rules/AGENTS.md` 路由表与阶段门禁；② 在 `mai-specs/_templates/PRD.tmpl.md`、`TECH_DESIGN.tmpl.md` 的 UI 章节加入双 Skill 检查注释；③ 在项目本地 `.agents/skills/my-{create-prd,create-design,review-design,implement-code,review-code}/SKILL.md` 追加精简的「灵枢项目 UI 门禁」段落，并在 `lingshu-ui-ux/SKILL.md` 记录 `mai sync --conflict merge` 维护约定 | 直接修改受 `mai` 管理的项目 `.agents/skills/my-*` 文件会在未来 `mai sync --conflict replace` 时被覆盖，必须统一约定使用 `--conflict merge`；备选仅改 `AGENTS.md` + 模板（不改 `my-*`），维护零冲突但单阶段 Skill 独立触发时提醒力度略弱 | **待评审确认（PRD Q3）**：确认采用「三层兜底 + merge 策略」还是「仅 AGENTS.md + 模板（零 sync 冲突）」 | [2.3.4](#234-lingshu-ui-ux-升级与双-skill-sdd-生命周期集成) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 语义 Token 与状态结构设计

本次不涉及数据库表变更，核心数据契约为 `packages/ui/src/tokens.css` 中的 `@theme` 语义变量表（全端唯一样式真源）：

| Token 分类 | 新增 / 变更变量 | 目标值 | 用途与约束 |
| --- | --- | --- | --- |
| **品牌交互态** | `--color-brand` / `--color-brand-hover` / `--color-brand-action` / `--color-brand-strong` | `#3370ff` / `#245bdb` / `#1456f0` / `#1648bf` | 主按钮默认/悬停/按压态，严格零紫色 |
| **画布与底板** | `--color-canvas`（新增） / `--color-surface` / `--color-surface-subtle` / `--color-surface-hover` / `--color-surface-selected` / `--color-surface-selected-hover`（新增） | `#f2f3f5` / `#ffffff` / `#f5f6f7` / `#eff0f1` / `#ebf2ff` / `#dce8ff` | 工作台外框底板灰、纯白主画布、轻分区与选中冰蓝 |
| **文字三阶** | `--color-content` / `--color-content-muted` / `--color-content-subtle`（新增） | `#1f2329` / `#646a73` / `#8f959e` | 主文 / 次文 / 弱提示与占位符，WCAG AA 可读 |
| **边框三阶** | `--color-hairline` / `--color-outline` / `--color-control-outline` | `#ebedf0` / `#dee0e3` / `#d0d3d6` | 极轻分割线 / 常规容器描边 / 控件描边 |
| **圆角阶梯** | `--radius-xs` / `--radius-sm` / `--radius-md` / `--radius-lg` / `--radius-xl` | `4px` / `6px` / `8px` / `10px` / `12px` | Tag 4px → 控件 6px → 卡片/浮层 8px → 弹窗/A2UI 10px → 大画布 12px |
| **控件高度** | `--spacing-control-sm` / `--spacing-control-md` / `--spacing-control-lg` / `--spacing-control-auth`（新增） | `28px` / `32px` / `36px` / `40px` | 列表操作 28px、常规控件 32px、大控件 36px、登录表单 40px |
| **弥散投影** | `--shadow-xs`（新增） / `--shadow-card` / `--shadow-overlay` | `0 1px 2px rgb(31 35 41 / 4%)` / `0 2px 8px rgb(31 35 41 / 4%), 0 0 1px rgb(31 35 41 / 6%)` / `0 8px 24px rgb(31 35 41 / 8%), 0 2px 6px rgb(31 35 41 / 4%)` | 取消生硬单层黑影，采用双层轻弥散投影 |

#### 2.1.2 接口与 Props 变更设计

所有 `@lingshu/ui` 既有公开 Props **100% 向下兼容**，仅以下 2 处做可选增强：

1. **`AuthLayoutProps`**（`packages/ui/src/auth-layout.tsx`）：
   - 保留现有全部 Props（`title`, `subtitle`, `variant`, `headerRight`, `highlights`, `promoBanner`, `trustBadges`, `footerNote`, `children`）。
   - `trustBadges` 视觉呈现从 4 个带图标徽章收敛为单行低对比度文字（`text-content-subtle`），不删除该 Prop 以兼容已有单测与调用方。
2. **`AdminAppShell` 角色字典**（`apps/web-admin/src/layout/AdminAppShell.tsx`）：
   - 新增内部映射常量 `ADMIN_ROLE_LABELS: Record<string, string> = { platform_admin: '平台管理员', platform_ops: '平台运营', platform_risk: '平台风控' }`，渲染用户菜单角色标签时使用 `ADMIN_ROLE_LABELS[user.role] ?? '平台管理员'`，杜绝裸枚举 `platform_admin` 暴露到界面（COPY-07 / BR-05）。

### 2.2 配置变更

无后端环境变量或数据库配置变更。研发流程配置变更集中于：

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
| --- | --- | --- | --- |
| `.agents/rules/AGENTS.md` | 仓库常驻 AI 工程宪章，补充双 UI Skill 路由与阶段分工 | 默认所有会话自动加载 | 提交后即生效 |
| `mai-specs/_templates/PRD.tmpl.md` & `TECH_DESIGN.tmpl.md` | SDD 规格模板，在 UI 章节增加 `lingshu-ui-ux` 与 `web-design-guidelines` 检查提示 | 新建 PRD/技术方案时读取 | 下一个 Feature 生效 |
| `.agents/skills/my-*/SKILL.md`（按 D6 决策） | 5 个核心阶段 Skill 增加灵枢项目 UI 门禁引用 | `mai sync --conflict merge` 保留本地增补 | 调用对应阶段 Skill 时生效 |

### 2.3 分模块详细设计

#### 2.3.1 `packages/ui` Token 与共用组件样式体系对齐

- **目标文件**：`packages/ui/src/tokens.css`、`button.tsx`、`form-field.tsx`、`select.tsx`、`textarea.tsx`、`dropdown-menu.tsx`、`overlays.tsx`、`dialog.tsx`、`notification.tsx`、`surfaces.tsx`、`state-views.tsx`、`error-page.tsx`、`index.tsx`。
- **核心改动清单**：
  1. **`tokens.css`**：补齐 2.1.1 定义的语义 Token；将 `[data-sonner-toast]` 全面重构为白底 `#ffffff` + `1px solid var(--color-hairline)` + `var(--shadow-overlay)` + `border-radius: 8px` + `color: var(--color-content)`，4 种 `data-type` 仅通过 `[data-icon]` 呈现绿/蓝/橙/红语义色，彻底消除彩底违和感。
  2. **`index.tsx`**：
     - `AppToaster`：移除两个 `<Toaster>` 上的 `richColors` 属性，避免 Sonner 注入彩色底覆盖白底胶囊样式。
     - `Card`：`rounded-2xl` → `rounded-lg`（`10px`），边框 `border-outline`，内边距保持 `p-5`。
     - `MetricCapsule`：`rounded-2xl` → `rounded-md`（`8px`），保持 `font-mono` 等宽数值。
     - `StatusBadge`：保持语义配色，支持清晰轻圆角（`rounded-xs` `4px` 或 `rounded-full` 胶囊，保持默认紧凑高质感）。
     - `DismissibleNoticeBar`：去除渐变与厚重阴影，改为 `rounded-md`（`8px`）+ `border-brand/15 bg-surface-selected/60` 轻盈条，关闭按钮与 CTA 统一 `rounded-sm`（`6px`）。
     - `TopBanner`：明确 `min-h-10`（`40px`）+ 极轻底边 `border-b border-hairline`，贴合画布顶缘。
     - `AuthRedirectingView`：文案与加载指示器对齐 `text-content-muted` 与柔和过渡。
  3. **`button.tsx`**：圆角 `rounded-lg` → `rounded-sm`（`6px`）；`primary` 改为 `bg-brand hover:bg-brand-hover active:bg-brand-action`（去掉脏阴影）；`secondary` 改为 `border-control-outline bg-surface hover:bg-surface-subtle hover:border-outline`；`danger` 改为 `bg-danger hover:opacity-90`；`size` 对齐 `sm: h-control-sm(28px)`、`md: h-control-md(32px)`、`lg: h-control-lg(36px)`，登录页主提交按钮通过 `className="h-control-auth w-full"`（`40px`）精准呈现，确保既有页面按钮高度平滑过渡。
  4. **`form-field.tsx` / `select.tsx` / `textarea.tsx`**：
     - 输入框外壳圆角统一 `rounded-sm`（`6px`），聚焦环收敛为 `focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/15`，占位符改用 `placeholder:text-content-subtle`。
     - `SmsCodeInput` 倒计时文字加 `font-mono tabular-nums` 防止数字跳动。
     - `UnderlineTabs` 列表容器加 `border-b border-hairline`，激活态 `2px` 品牌蓝底条贴合基线。
     - `SelectInput` 下拉面板改为 `rounded-md`（`8px`）+ `shadow-overlay` + 选项 `rounded-sm`（`6px`）`h-8`（`32px`）。
  5. **`dialog.tsx` / `overlays.tsx` / `dropdown-menu.tsx` / `notification.tsx`**：
     - `Modal`：`rounded-xl`（`12px`），头部 `px-6 py-5`、正文 `px-6 py-5`、底部 `px-6 py-4 flex items-center justify-end gap-2`；关闭按钮从纯文本 `×` 升级为 `28px×28px` `rounded-sm` Lucide `<X className="h-4 w-4" />`。
     - `Drawer`：右侧贴边 `rounded-none`（去左圆角硬割裂感），仅左侧 `border-l border-hairline shadow-overlay`。
     - `Popover` / `DropdownMenuContent` / `Tooltip`：圆角收敛至 `rounded-md`（`8px`），统一 `shadow-overlay`，菜单项 `rounded-sm`（`6px`）。
     - `NotificationCard`：`rounded-lg`（`10px`），关闭按钮同步升级为 Lucide `X` 图标。
  6. **`surfaces.tsx` / `state-views.tsx` / `error-page.tsx`**：
     - `StepRail`：按 `pending` / `current` / `complete` / `blocked` 四态区分圆点与状态标签色（见 2.4 代码设计），`current` 态带柔和蓝环。
     - `InlineCallout`：圆角 `rounded-md`（`8px`），前置 4 态 Lucide 语义图标（`Info`/`CheckCircle2`/`AlertTriangle`/`AlertCircle`）。
     - `A2UISurface`：`rounded-lg`（`10px`）+ `border-outline`。
     - `LightTable`：通过 Tailwind 后代选择器规范 `[&_thead_tr]:bg-surface-subtle [&_th]:px-4 [&_th]:py-2.5 [&_th]:text-label [&_th]:font-medium [&_th]:text-content-muted [&_tbody_tr]:border-b [&_tbody_tr]:border-hairline [&_tbody_tr]:transition-colors [&_tbody_tr:hover]:bg-surface-subtle/60 [&_td]:px-4 [&_td]:py-3`。
     - `PageSkeleton` / `EmptyState` / `ComingSoonState` / `ErrorPage`：容器圆角从 `rounded-2xl` 统一收敛至 `rounded-lg`（`10px`），文字阶梯与留白对齐新 Token。

#### 2.3.2 双端登录门面重构（`AuthLayout` + 登录页）

- **目标文件**：`packages/ui/src/auth-layout.tsx`、`packages/ui/src/auth-visual-showcase.tsx`、`apps/web-merchant/src/pages/MerchantLoginPage.tsx`、`apps/web-admin/src/pages/AdminLoginPage.tsx`，并回归验证 `MerchantRegisterPage.tsx`、`MerchantForgotPasswordPage.tsx`、`InviteJoinPage.tsx`。
- **布局与视觉改造**：
  1. **`AuthVisualShowcase`**：彻底移除 2×2 文本宣传卡片、渐变大字与 4 个胶囊标签。改为极浅通透蓝白弥散画布（`color-mix` 基于 `--color-brand` 6% + `--color-accent` 6%，低饱和度无脏感）+ 左上角 `BrandLogo` + 1 行主标与 1 行克制副标 + **1 块抽象产品秩序微缩视窗**（纯语义 DOM 排版：商家端展示“AI 经营任务流 + 合规校验通过”极简骨架卡；管理端展示“多租户健康态势 + 实时算力指标”极简骨架卡）+ 底部极简一行安全注记。
  2. **`AuthLayout`**：桌面端网格比例调整为 `lg:grid-cols-[minmax(400px,42%)_1fr]`；右栏表单最大宽 `max-w-[380px]`，垂直居中微偏上（`pb-12` 视觉重心补偿）；标题 `text-[24px] font-semibold tracking-tight text-content` + 副标题 `text-body text-content-muted`；`promoBanner` 收敛为 `rounded-md border border-brand/15 bg-surface-selected/50 px-3.5 py-2.5` 轻量化单行提示；底部 `trustBadges` 收敛为单行 `text-label text-content-subtle` 居中文字（`·` 分隔），去除拥挤图标徽章。
  3. **`MerchantLoginPage` / `AdminLoginPage`**：
     - 按 COPY-05 / COPY-06 更新标题与副标题（商家端：`登录灵枢 AI` / `商家经营工作台`；管理端：`登录管理控制台` / `灵枢 AI 平台运营与风控中心`）。
     - 表单输入框高度使用 `h-control-auth`（`40px`），主提交按钮 `className="h-control-auth w-full"`。
     - 完整保留所有校验逻辑、短信倒计时、跳转 `redirect` 校验、管理端禁注册/禁找回契约。
  4. **衍生认证页回归**：`MerchantRegisterPage`、`MerchantForgotPasswordPage`、`InviteJoinPage` 均直接复用 `AuthLayout`，需在开发阶段通过浏览器多视口（1440px / 1280px / 390px）与单测确认无错位或截断。

#### 2.3.3 双端工作台框架与默认工作台重构

- **目标文件**：`packages/ui/src/app-shell.tsx`、`apps/web-merchant/src/layout/MerchantAppShell.tsx`、`apps/web-merchant/src/layout/StoreSwitcher.tsx`、`apps/web-merchant/src/layout/PlanLedgerSummaryCard.tsx`、`apps/web-merchant/src/pages/WorkbenchPage.tsx`、`apps/web-admin/src/layout/AdminAppShell.tsx`。
- **关键改动**：
  1. **`AppShell` 飞书式一体化空间骨架**：
     - 根容器背景切换为 `bg-canvas`（`#F2F3F5`）。
     - 顶栏高度从 `h-14`（`56px`）精简为 `h-12`（`48px`），背景融入 `bg-canvas`，**移除 `border-b border-hairline`** 消除十字硬分割。
     - 左侧边栏背景融入 `bg-canvas`，**移除 `border-r border-hairline`**；展开宽保持 `220px`（merchant）/ `228px`（admin），折叠宽收敛为 `w-[60px]`（PRD UI-03）。
     - 导航项：高 `h-9`（`36px`）、圆角 `rounded-sm`（`6px`），激活态采用 `bg-surface text-brand font-medium shadow-xs`（纯白微影轻卡，在 `#F2F3F5` 底板上通透清晰），未激活 Hover 态 `hover:bg-surface-hover`；分组小标题改为 `text-label font-medium text-content-subtle`。
     - 主内容容器：在桌面端以 `flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface lg:rounded-tl-xl lg:border-l lg:border-t lg:border-hairline` 浮起纯白圆角主画布；`topBanner` 置入画布顶部内侧，贴合画布顶缘不破坏外框底板一体化。
     - 顶栏搜索触发器：白底 `bg-surface` + `border-outline` + `h-8` + `rounded-sm`（`6px`），键帽 `kbd` 精致微调；保留 `⌘K`/`Ctrl+K` 快捷键与输入态/弹窗态防冲突。
  2. **`PageContainer`**：常规模式调整留白为 `px-6 py-6 lg:px-8`，页面标题字号对齐 `text-[20px] font-semibold text-content` + 副说明 `text-body text-content-muted`。
  3. **`StoreSwitcher` & `PlanLedgerSummaryCard`**：
     - 在 `#F2F3F5` 侧栏底板上，移除厚重深灰嵌套，改为透明默认 + `hover:bg-surface/80`（或纯白极轻描边 `bg-surface/85 border border-hairline shadow-xs`），单店非交互态保持轻量不喧宾夺主；`PlanLedgerSummaryCard` 收敛为紧凑纯白微卡 `rounded-md border border-hairline bg-surface p-2.5`，数字严格 `font-mono`。
  4. **`MerchantAppShell` & `AdminAppShell`**：
     - `MerchantAppShell` 将 `TopBanner` / `DismissibleNoticeBar` 通过 `AppShell` 的 `topBanner` prop 传入（而非混在 `children` 里），确保告警条贴合纯白圆角画布顶缘且不随页面滚动消失！
     - `AdminAppShell` 用户菜单内用 `ADMIN_ROLE_LABELS[user.role] ?? '平台管理员'` 替换裸字符串 `platform_admin`（COPY-07）。
  5. **`WorkbenchPage`**：
     - 彻底移除 `（007 接入流式对话与 A2UI）`、`AI 对话工作台将在后续版本上线` 与双层卡片套框。
     - 顶部展示克制的门店身份胶囊（COPY-01，超长 `max-w-[200px] truncate`）；主标题 `有什么经营任务需要协助？`（COPY-02）；副说明 `输入经营目标或选择下方场景，由数字员工协同推进`（COPY-03）。
     - 核心输入区：一体化纯白圆角输入容器（`rounded-xl border border-outline bg-surface shadow-card focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/15`），内部嵌入 `@lingshu/ui` `Textarea`（无独立边框）+ 底部工具栏（左侧 2~3 个可点击一键填入的示例指令轻按钮 + 右侧 `Button variant="primary"` 发送按钮），提交时若非空或直接点击均提示轻 Toast（COPY-04）。
     - 下方快捷场景入口：保持按 `hasAnyPermission` 过滤的 2×2 网格，每项 `rounded-lg border border-outline bg-surface p-4 hover:border-brand/40 hover:shadow-card transition-all`，无冗余套框。

#### 2.3.4 `lingshu-ui-ux` 升级与双 Skill SDD 生命周期集成

- **目标文件**：
  - `.agents/skills/lingshu-ui-ux/SKILL.md`
  - `.agents/skills/lingshu-ui-ux/references/tokens.md`
  - `.agents/skills/lingshu-ui-ux/references/components-feishu.md`
  - `.agents/skills/lingshu-ui-ux/references/layout-shell.md`（新增：门面布局与工作台空间层级规范 + 反粗糙自检清单）
  - `.agents/rules/AGENTS.md`
  - `mai-specs/_templates/PRD.tmpl.md`、`mai-specs/_templates/TECH_DESIGN.tmpl.md`
  - `.agents/skills/my-{create-prd,create-design,review-design,implement-code,review-code}/SKILL.md`（按 D6 决策，追加精简的项目级 UI 门禁段）
- **同步与防覆盖机制**：
  - 在 `lingshu-ui-ux/references/tokens.md` 与 `components-feishu.md` 中消除所有与新版 `packages/ui` 矛盾的描述（例如将旧 `rounded-2xl` / `rounded-lg` 修正为新的 `4/6/8/10/12px` 阶梯，控件高度对齐 `28/32/36/40px`，Toast 统一白底胶囊，新增底板灰 `#F2F3F5` 与弱文字 `#8F959E`）。
  - 在 `AGENTS.md` 第 5 节路由表与 `my-*` 阶段入口明确双 Skill 分工：
    - **前序设计阶段**（`my-create-prd` / `my-create-design` / `my-review-design`）：涉及 `packages/ui`、`apps/web-*`、`apps/desktop-agent` 时强制加载 `lingshu-ui-ux` 校验视觉规范与组件复用。
    - **实现与评审阶段**（`my-implement-code` / `my-review-code`）：强制叠加 `web-design-guidelines`（离线直读 `.agents/skills/web-design-guidelines/references/command.md`，严禁联网拉取），逐行审计 ARIA、焦点环、键盘导航、表单 `autocomplete`、防布局抖动并输出 `file:line` 结论。
  - **防 `mai sync` 覆盖约定**：在 `AGENTS.md` 与 `lingshu-ui-ux/SKILL.md` 记录项目级维护命令——升级 `mai` 内置 Skill 时一律执行 `mai sync --project /Users/wangxing/Documents/yzw/dev/lingshu-ai --conflict merge`，避免 `replace` 模式覆盖项目级门禁；交付前执行 `mai doctor --project /Users/wangxing/Documents/yzw/dev/lingshu-ai` 验证资产完整性。

### 2.4 供评审的代码设计（for review check）

> 以下片段为**设计示意代码（未写入生产源码，未执行编译）**，聚焦决定正确性与视觉一致性的核心骨架与变更点，供评审核对契约、约束与边界。

#### 2.4.1 `packages/ui/src/tokens.css`（拟议 Token 与白底胶囊 Toast 样式）

```css
/* 审阅要点：1) 零硬编码紫色；2) 注释与变量名零外部品牌名；3) Toast 白底细框仅图标着色 */
@theme {
  --color-brand: #3370ff;
  --color-brand-hover: #245bdb;
  --color-brand-action: #1456f0;
  --color-brand-strong: #1648bf;
  --color-accent: #00c4cc;
  --color-canvas: #f2f3f5;
  --color-surface: #ffffff;
  --color-surface-subtle: #f5f6f7;
  --color-surface-hover: #eff0f1;
  --color-surface-selected: #ebf2ff;
  --color-surface-selected-hover: #dce8ff;
  --color-content: #1f2329;
  --color-content-muted: #646a73;
  --color-content-subtle: #8f959e;
  --color-hairline: #ebedf0;
  --color-outline: #dee0e3;
  --color-control-outline: #d0d3d6;
  /* 控件高度与圆角阶梯 */
  --spacing-control-sm: 28px;
  --spacing-control-md: 32px;
  --spacing-control-lg: 36px;
  --spacing-control-auth: 40px;
  --radius-xs: 4px;
  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-lg: 10px;
  --radius-xl: 12px;
  /* 双层轻弥散投影 */
  --shadow-xs: 0 1px 2px rgb(31 35 41 / 4%);
  --shadow-card: 0 2px 8px rgb(31 35 41 / 4%), 0 0 1px rgb(31 35 41 / 6%);
  --shadow-overlay: 0 8px 24px rgb(31 35 41 / 8%), 0 2px 6px rgb(31 35 41 / 4%);
}

@layer base {
  /* 轻盈白底胶囊 Toast：纯白底 + 1px 极轻描边 + 弥散投影 + 左侧语义实心图标 */
  [data-sonner-toaster] [data-sonner-toast] {
    background: var(--color-surface) !important;
    border: 1px solid var(--color-hairline) !important;
    color: var(--color-content) !important;
    border-radius: var(--radius-md) !important;
    padding: 10px 14px !important;
    font-size: 14px !important;
    font-weight: 500 !important;
    box-shadow: var(--shadow-overlay) !important;
  }
  [data-sonner-toaster] [data-sonner-toast][data-type="success"] [data-icon] { color: var(--color-success) !important; }
  [data-sonner-toaster] [data-sonner-toast][data-type="info"] [data-icon]    { color: var(--color-brand) !important; }
  [data-sonner-toaster] [data-sonner-toast][data-type="warning"] [data-icon] { color: var(--color-warning) !important; }
  [data-sonner-toaster] [data-sonner-toast][data-type="error"] [data-icon]   { color: var(--color-danger) !important; }
}
```

#### 2.4.2 `packages/ui/src/surfaces.tsx`（`StepRail` 四态视觉映射）

```tsx
// 审阅要点：四态颜色严格绑定语义 Token，current 态具备轻呼吸外环，不改变 StepRailItem 契约
const STEP_DOT_CLS: Record<StepRailItem['status'], string> = {
  pending: 'border-2 border-control-outline bg-surface',
  current: 'bg-brand ring-4 ring-brand/15',
  complete: 'bg-success',
  blocked: 'bg-danger ring-4 ring-danger/15',
};

const STEP_BADGE_CLS: Record<StepRailItem['status'], string> = {
  pending: 'text-content-subtle',
  current: 'text-brand font-medium',
  complete: 'text-success',
  blocked: 'text-danger font-medium',
};
```

#### 2.4.3 `packages/ui/src/app-shell.tsx`（一体化底板与纯白圆角主画布骨架）

```tsx
// 审阅要点：1) 外框统一 bg-canvas；2) 顶栏 48px(h-12) 无硬底边；3) 侧栏折叠 60px(w-[60px]) 无硬右边；
// 4) 桌面端主内容区以纯白圆角画布浮起，topBanner 贴合画布顶缘不随滚动消失
<div className="flex h-screen min-h-0 flex-col overflow-hidden bg-canvas text-content">
  <header className="z-20 flex h-12 shrink-0 items-center justify-between gap-3 bg-canvas px-4">
    {/* 窄屏抽屉触发 + Brand + 桌面折叠按钮 | 右侧全局搜索胶囊 + headerActions */}
  </header>

  <div className="flex min-h-0 flex-1 overflow-hidden">
    <aside
      className={`hidden shrink-0 bg-canvas transition-[width] duration-150 lg:flex lg:flex-col ${
        desktopCollapsed ? 'w-[60px]' : sidebarExpandedWidth
      }`}
    >
      {renderSidebarContent(desktopCollapsed, () => undefined)}
    </aside>

    {/* 纯白圆角主画布（桌面端左上圆角 12px + 极细顶左描边） */}
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface lg:rounded-tl-xl lg:border-l lg:border-t lg:border-hairline">
      {props.topBanner ? <div className="shrink-0">{props.topBanner}</div> : null}
      <main id="main-content" tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto focus:outline-none">
        {props.children}
      </main>
    </div>
  </div>
</div>
```

#### 2.4.4 `apps/web-merchant/src/pages/WorkbenchPage.tsx`（去研发化极简对话门面骨架）

```tsx
// 审阅要点：1) 严禁裸 <textarea>/<button>，全部从 @lingshu/ui 导入；2) 清除 007/A2UI 等内部占位文案；
// 3) 支持示例指令一键填入与 Enter 提交触发轻提示（COPY-01 ~ COPY-04）
const SAMPLE_PROMPTS = [
  '为本周末策划 3 条小红书引流笔记并跟进高意向线索',
  '汇总本周门店获客渠道转化率与待跟进客户清单',
  '生成下月会员复购活动方案与企微群发话术',
] as const;

export function WorkbenchPage() {
  const [prompt, setPrompt] = useState('');
  const handleSubmit = () => {
    toast.info('AI 对话引擎接入中，请先通过左侧菜单管理门店与团队');
  };

  return (
    <PageContainer mode="immersive">
      <div className="mx-auto flex w-full max-w-[760px] flex-1 flex-col justify-center gap-8 px-6 py-12">
        <div className="space-y-2.5 text-center">
          <div className="mx-auto inline-flex max-w-[240px] items-center gap-1.5 rounded-full bg-surface-subtle px-3 py-1 text-label font-medium text-content-muted">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" />
            <span className="max-w-[200px] truncate">{currentStore?.name ?? 'AI 经营工作台'}</span>
          </div>
          <h1 className="text-[24px] font-semibold tracking-tight text-content">有什么经营任务需要协助？</h1>
          <p className="text-body text-content-muted">输入经营目标或选择下方场景，由数字员工协同推进</p>
        </div>

        {/* 一体化输入容器（无卡片套卡片） */}
        <div className="rounded-xl border border-outline bg-surface p-3 shadow-card transition-all focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/15">
          <Textarea
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            aria-label="输入经营目标"
            placeholder="描述你的经营目标，例如：为本周末策划 3 条小红书引流笔记并跟进高意向线索"
            className="resize-none border-0 bg-transparent px-1.5 py-1 shadow-none focus:ring-0"
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {SAMPLE_PROMPTS.map((item) => (
                <Button key={item} type="button" variant="ghost" size="sm" onClick={() => setPrompt(item)}>
                  {item.slice(0, 12)}…
                </Button>
              ))}
            </div>
            <Button type="button" variant="primary" size="sm" onClick={handleSubmit}>
              发送指令
            </Button>
          </div>
        </div>
        {/* 下方 2x2 权限过滤后的快捷场景入口 */}
      </div>
    </PageContainer>
  );
}
```

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| --- | --- | --- | --- |
| **文案变更导致现有单测失败**：COPY-02/05/06 修改了登录页与工作台主标题，直接影响 `apps/web-merchant/src/App.test.tsx`（L38/161/166/210/316）与 `apps/web-admin/src/App.test.tsx`（L138/167/185/361）的 `getByRole('heading')` 断言 | 测试套件报错阻塞合并 | 任务分解中显式纳入双端 `App.test.tsx` 与 `shell.test.tsx` 断言同步更新，仅更新文案匹配，不弱化业务行为断言 | `pnpm test` 全量通过 |
| **静态约束脚本拦截**：新增样式若误用硬编码 Hex（如 `bg-[#F2F3F5]`）或在源码注释中写入 `飞书`/`Feishu` 字样，会被 `scripts/check-constraints.mjs` 阻断 | CI/本地约束门禁失败 | 所有新颜色一律声明于 `tokens.css` `@theme`；源码与 CSS 注释严禁出现外部品牌词 | `pnpm check:constraints` 退出码 0 |
| **Tailwind v4 `@theme` 圆角变量覆盖副作用**：若修改 `--radius-lg` 从 `8px` 变为 `10px`，既有业务页面中使用 `rounded-lg` 的元素圆角会微变 `8px → 10px` | 既有页面视觉细微漂移 | 严格核对 `packages/ui` 与双端业务页面中 `rounded-lg`/`rounded-xl`/`rounded-2xl` 的既有使用，优先保留 Tailwind 标准语义比例或统一在组件内部调整，回归检查核心业务页 | `pnpm build` + 浏览器走查门店/团队/租户页 |
| **`mai sync` 覆盖项目级门禁**：后续执行 `mai sync --conflict replace` 可能覆写 `.agents/skills/my-*` 中的项目级 UI 门禁 | 双 Skill 触发提醒失效 | 采用三层兜底（`AGENTS.md` 与 `mai-specs/_templates/` 不受 `mai sync` 覆盖），并约定同步一律使用 `--conflict merge` | `mai doctor --project /Users/wangxing/Documents/yzw/dev/lingshu-ai` |
| **浏览器多视口与可访问性遗漏**：登录页非对称双栏与工作台纯白圆角画布在 1280px/390px 下可能出现水平滚动或焦点环被 `overflow-hidden` 裁切 | NFR-01/02 不达标 | 严格执行 `web-design-guidelines` 本地离线逐行审计（AC-08），并逐一走查 1440px / 1280px / 390px 视口 | AC-04 / AC-05 / AC-08 验收 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| --- | --- | --- | --- |
| `@lingshu/ui` → `apps/web-merchant` & `apps/web-admin` | **100% API 向下兼容**；所有既有导出符号与 Props 签名保持不变 | 无 breaking change；既有未改造页面自动平滑继承新圆角、投影与文字三阶 | Monorepo 内同步构建发布，无发版顺序依赖 |
| `AuthLayout` → 衍生认证页（注册/找回密码/邀请加入） | **兼容**；`MerchantRegisterPage` / `MerchantForgotPasswordPage` / `InviteJoinPage` 均消费标准 `AuthLayoutProps` | 自动继承左栏新秩序视窗与右栏精简表单节奏，需回归检查窄屏与长表单滚动 | 随 `apps/web-merchant` 同步发布 |
| `localStorage` 侧栏折叠键（`ls.merchant.sidebar.collapsed` / `ls.admin.sidebar.collapsed`） | **完全兼容**；键名与 `'1'/'0'` 取值不变 | 老用户已保存的折叠状态无缝恢复 | 无迁移成本 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| --- | --- | --- | --- | --- |
| **T1：升级 `@lingshu/ui` 语义 Token 与全量共用组件样式** | 2.3.1 / D1, D2 | 修改：`packages/ui/src/tokens.css`、`index.tsx`、`button.tsx`、`form-field.tsx`、`select.tsx`、`textarea.tsx`、`dropdown-menu.tsx`、`overlays.tsx`、`dialog.tsx`、`notification.tsx`、`surfaces.tsx`、`state-views.tsx`、`error-page.tsx`、`radix-components.test.tsx` | 无 | 完成文字三阶、底板灰、圆角阶梯、弥散投影、白底胶囊 Toast、StepRail 四态与全量组件对齐；`packages/ui` 单测与 `check:constraints` 通过（AC-01） |
| **T2：重构双端登录门面与回归衍生认证页** | 2.3.2 / D3 | 修改：`packages/ui/src/auth-layout.tsx`、`packages/ui/src/auth-visual-showcase.tsx`、`apps/web-merchant/src/pages/MerchantLoginPage.tsx`、`apps/web-admin/src/pages/AdminLoginPage.tsx` | T1 + 确认 D3（PRD Q2 版式） | 完成左栏极简秩序视窗、右栏高留白表单与 COPY-05/06；衍生认证页（注册/找回/邀请）多视口回归正常（AC-04） |
| **T3：重构双端工作台框架与商家端默认工作台** | 2.3.3 / D4, D5 | 修改：`packages/ui/src/app-shell.tsx`、`apps/web-merchant/src/layout/MerchantAppShell.tsx`、`StoreSwitcher.tsx`、`PlanLedgerSummaryCard.tsx`、`apps/web-merchant/src/pages/WorkbenchPage.tsx`、`apps/web-admin/src/layout/AdminAppShell.tsx` | T1 | 完成 48px 轻顶栏 + 60px 折叠态 + 底板灰托起纯白圆角画布；`MerchantAppShell` 告警条改走 `topBanner`；`AdminAppShell` 角色标签汉化（COPY-07）；`WorkbenchPage` 去研发化并复用 `Textarea`（AC-05, AC-06） |
| **T4：升级 `lingshu-ui-ux` 规范并嵌入双 Skill SDD 生命周期** | 2.3.4 / D6 | 新增：`.agents/skills/lingshu-ui-ux/references/layout-shell.md`；修改：`.agents/skills/lingshu-ui-ux/SKILL.md`、`references/tokens.md`、`references/components-feishu.md`、`.agents/rules/AGENTS.md`、`mai-specs/_templates/PRD.tmpl.md`、`mai-specs/_templates/TECH_DESIGN.tmpl.md`（及按 D6 确认后的 `.agents/skills/my-*/SKILL.md`） | T1, T2, T3 定稿 | 规范与代码 100% 同步；双 Skill 分工门禁清晰；`mai doctor` 无异常（AC-02, AC-03） |
| **T5：测试回归、静态门禁与 `web-design-guidelines` 离线审计** | 全模块 / 风险缓解 | 修改：`packages/ui/src/shell.test.tsx`、`apps/web-merchant/src/App.test.tsx`、`apps/web-admin/src/App.test.tsx` | T1, T2, T3, T4 | `pnpm check:constraints`、`pnpm typecheck`、`pnpm build`、`pnpm test` 全部通过；完成 `web-design-guidelines` 离线逐行审计并清零 P0/P1（AC-07, AC-08） |
