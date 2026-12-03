# PRD：共享 UI 组件样式体系对齐、UI Skill 生命周期集成与登录/工作台门面重构

> 状态：draft | 负责人：wangxing | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：[BRIEF.md](../BRIEF.md)

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. **组件库视觉精致度未达飞书基准**：989 与 999 已完成 `@lingshu/ui` 的 Radix UI + shadcn/ui 底层封装与语义 Token 雏形，但现状样式仍存在明显视觉粗糙点——圆角阶梯偏玩具化（过度使用 `rounded-2xl` 而非飞书克制的 `4/6/8/10px` 比例体系）、中性灰与文字三阶缺失（缺弱提示文本色阶 `--color-content-subtle` 与完整悬停/按压态）、阴影生硬、`Toast` 偏离飞书轻盈白底胶囊范式、`StepRail` 未区分四态颜色。
  2. **登录页与工作台框架两大门面视觉体验差**：
     - **登录页**（`AuthLayout` + `AuthVisualShowcase`）：左侧堆砌了 2×2 文本宣传卡、渐变字标题、一排胶囊标签与多段标语，信息过载像低配 SaaS 广告页，缺乏飞书式留白、秩序与企业级信任感；右侧表单区缺少精致的视觉锚点与节奏呼吸感。
     - **工作台框架**（`AppShell` + `MerchantAppShell` + `AdminAppShell` + `WorkbenchPage`）：仍停留在传统“通栏白顶栏 + 白边栏 + 1px 十字硬分割 + 灰底内容区”的 ERP 刻板骨架，缺乏飞书工作台“浅灰沉浸底板托起纯白圆角主画布”的一体化空间层次；默认工作台（`WorkbenchPage`）混入内部研发术语（如 `007 接入流式对话与 A2UI`）与双重套框，未达到 AI-Native 门面标准。
  3. **UI 规范与体验审计未闭环嵌入 SDD 生命周期**：`lingshu-ui-ux`（灵枢品牌视觉与业务交互规范）与 `web-design-guidelines`（Web 界面工程体验、可访问性与交互细节逐行审计规范）目前仅作为独立 Skill 静置在 `.agents/skills/`，未与 `mai` SDD 全生命周期（PRD、技术设计、方案评审、编码实现、代码评审及自动编排）建立分工明确的强制触发与检查门禁，导致新需求在 UI 设计与编码时容易偏离审美基准或遗漏 Web 交互细节。
- **目标**：
  1. 以飞书（参考 `https://www.feishu.cn/?from_site=lark` 及飞书 Universe Design）为视觉审美基准，全面重构 `@lingshu/ui` 的 Design Tokens 与全量共用组件样式，建立克制、通透、高质感的企业级组件体验。
  2. 基于升级后的组件体系同步升级 `lingshu-ui-ux` 技能，并将 **`lingshu-ui-ux`（前瞻视觉审美与业务规范）+ `web-design-guidelines`（后置代码级 Web 体验与 a11y 逐行审计）** 双 Skill 各司其职地嵌入 `mai` SDD 全生命周期流程与模板，确保此后所有涉及 UI 的需求从规格到评审全程受控、内外兼修。
  3. 以 UI 设计总监标准重构双端（商家端 + 管理端）的**登录门面**（含共享 `AuthLayout` 的衍生认证页回归）与**工作台框架（AppShell + 默认工作台）**，在不破坏既有认证、权限、路由与业务功能契约的前提下，显著提升产品第一印象与日常操作质感。
- **成功指标**：
  - `@lingshu/ui` 全部已导出共用组件（含 `DismissibleNoticeBar`、`A2UISurface`、`ErrorPage`、`AuthRedirectingView` 等边缘组件）100% 完成飞书视觉阶梯（色阶、圆角、投影、间距、多态反馈）对齐，且通过全量单测与静态门禁（零紫色、零原生 HTML 表单控件、零外部品牌代码命名）。
  - `mai` SDD 核心生命周期（PRD / Design / Design Review / Implement / Code Review）及模板 100% 接入 `lingshu-ui-ux` 与 `web-design-guidelines` 分工门禁，且支持 `mai sync --conflict merge` 不被静默覆盖。
  - 商家端与管理端的登录页（及共享认证页）与工作台框架完成高审美重构，核心业务交互测试（`App.test.tsx`、`shell.test.tsx`、`radix-components.test.tsx`）100% 回归通过，界面无内部研发占位文案或裸枚举展示（如 `platform_admin`、`007`）。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 商家端用户（老板/店长/运营） | 访问商家端登录页进行登录、注册或找回密码 | 作为商家用户，我希望登录页干净、通透、有大厂级可信感，而不是堆满广告文案的表单页，以便放心输入账号并快速进入工作台 | FR-01, FR-02, FR-05 |
| US-02 | 商家端用户（老板/店长/运营） | 登录后在日常经营工作台与各业务页面间切换 | 作为商家用户，我希望工作台导航轻盈一体化、默认 AI 经营总管家首页清爽直观、反馈不打断心流，以便高效完成日常经营与门店切换 | FR-01, FR-02, FR-06 |
| US-03 | 平台管理员（运营/风控） | 登录管理控制台并巡检租户、订单与积分 | 作为平台管理员，我希望管理端登录与控制台沿用同一套克制、高清晰度的企业级视觉体系，以便长时间浏览数据与处理异常时不产生视觉疲劳 | FR-01, FR-02, FR-05, FR-06 |
| US-04 | 研发工程师与 AI Coding Agent | 通过 `mai` 流程推进任何涉及前端/桌面端 UI 的新需求 | 作为研发/AI 协作者，我希望在撰写 PRD、技术方案、编码与评审时自动触发最新版 `lingshu-ui-ux` 规范并复用对齐后的 `@lingshu/ui` 组件，以便零偏差交付高审美界面 | FR-02, FR-03, FR-04 |

## 3. 总体业务流程

### BF-01：组件样式对齐、Skill 升级与门面重构闭环

**参与者与起止**：设计/研发团队从飞书视觉基准提炼 Token 与组件样式开始，经 `lingshu-ui-ux` 规范沉淀与 `mai` 生命周期集成，最终落地到登录门面与工作台框架并完成验收。

```mermaid
flowchart LR
    A[提取飞书视觉基准<br/>feishu.cn / Universe Design] --> B[升级 packages/ui<br/>Tokens 与全量共用组件]
    B --> C[升级 lingshu-ui-ux Skill<br/>同步文档与红线清单]
    C --> D[嵌入 mai SDD 生命周期<br/>规则/模板/阶段触发点]
    B --> E[重构双端登录门面<br/>AuthLayout 与登录页]
    B --> F[重构双端工作台框架<br/>AppShell 与默认工作台]
    D --> G[静态门禁与交互验收]
    E --> G
    F --> G
```

**流程说明**：底层 Design Tokens 与共用组件（FR-01、FR-02）是上游真源；`lingshu-ui-ux` 升级与 `mai` 集成（FR-03、FR-04）固化后续治理机制；登录门面与工作台框架重构（FR-05、FR-06）作为首轮样板工程直接消费新版 `@lingshu/ui` 并验证视觉与交互质感。

### BF-02：后续 UI 需求在 `mai` 生命周期中的双 Skill 分工与门禁流

**参与者与起止**：任意研发或 AI Agent 启动涉及前端/桌面端 UI 的 Feature，直至代码评审合并。

```mermaid
flowchart LR
    A[my-create-feature<br/>标记涉及 web/ui/desktop] --> B[my-create-prd<br/>lingshu-ui-ux 定视觉/交互/文案]
    B --> C[my-create-design<br/>lingshu-ui-ux 定组件复用与布局]
    C --> D[my-review-design<br/>lingshu-ui-ux 审视觉与容器红线]
    D --> E[my-implement-code<br/>lingshu-ui-ux 编码 + web-design-guidelines 自检]
    E --> F[my-review-code<br/>lingshu-ui-ux 视觉复核 + web-design-guidelines 逐行审计]
```

**双 Skill 各司其职分工矩阵**（对应 FR-04、BR-03）：

| Skill | 核心职责（管什么） | 主战场阶段 | 输出形态 |
|---|---|---|---|
| **`lingshu-ui-ux`**（品牌审美与业务体验规范官） | 飞书视觉体系对齐、零紫色、圆角/色阶/投影/留白秩序、去 ERP 化布局、A2UI/HITL 业务模式、`@lingshu/ui` 复用与业务文案规范 | `my-create-prd`、`my-create-design`、`my-review-design`、`my-implement-code`、`my-review-code` | 交互规格、布局与组件选型决策、品牌视觉红线核验 |
| **`web-design-guidelines`**（Web 工程体验与可访问性审计官） | 基于本地打包的 Web Interface Guidelines（`references/command.md`，离线直读不联网），审计语义 HTML、ARIA/键盘焦点、表单自动补全与校验、防布局抖动、动效克制与 Web 交互细节 | `my-implement-code`（提交前自检）、`my-review-code`（强制逐行审计） | 精确到 `file:line` 的 Web 体验与 a11y 缺陷清单 |

**流程说明**：只要 Feature 涉及 `packages/ui`、`apps/web-*` 或 `apps/desktop-agent`，前序设计阶段由 `lingshu-ui-ux` 把控“美观、统一、符合灵枢业务体验”，实现与评审阶段叠加 `web-design-guidelines` 把控“无障碍、语义规范、Web 工程体验零硬伤”，二者互补不重叠。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 定义或消费全端视觉样式 | 飞书官网（`feishu.cn`）与飞书 Universe Design 样式基准 | 升级 `packages/ui/src/tokens.css` 语义 Token 体系：补齐完整中性色阶与文字三阶（主字 `#1F2329` / 次字 `#646A73` / 弱提示 `#8F959E`）、统一工作台底板灰（`#F2F3F5` / `#F5F6F7`）、规范克制圆角阶梯（`4px / 6px / 8px / 10px / 12px / full`）、定义三档轻盈弥散投影（`shadow-xs` / `shadow-card` / `shadow-overlay`）及精细交互态（hover/active/focus-ring/disabled） | 全端共享统一且克制的 CSS 变量 Token，零紫色值、零外部品牌命名 | 999 |
| FR-02 | 业务页面引用 `@lingshu/ui` 共用组件 | 现有 `packages/ui/src/index.tsx` 全量导出组件 | 对齐飞书组件视觉与交互质感，重构全量共用组件样式：Button、TextInput / PhoneInput / PasswordInput / SmsCodeInput、SelectInput、Textarea、UnderlineTabs、Card / StatusBadge / MetricCapsule、Modal / Drawer、DropdownMenu / Popover / Tooltip、AppToaster（移除 `richColors` 彩底冲突）/ Notification / TopBanner / DismissibleNoticeBar / InlineCallout、LightTable、A2UISurface、StepRail（补齐四态视觉区分）、StateViews（PageSkeleton / EmptyState / ComingSoonState）、ErrorPage、AuthRedirectingView | 所有共用组件在尺寸、圆角、边框、阴影、间距与多态反馈上与飞书风格完全对齐，且保持现有公开 Props 向下兼容 | FR-01, 989 |
| FR-03 | 维护灵枢 UI/UX 设计规范真源 | FR-01 与 FR-02 定稿的 Token 与组件样式、门面设计原则 | 升级 `.agents/skills/lingshu-ui-ux/SKILL.md` 及其 `references/`（`tokens.md`、`components-feishu.md` 等），新增「门面布局与工作台空间层级规范」「反粗糙与审美自检清单」，明确与 `web-design-guidelines` 的协作分工，消除规范与代码实现之间的偏差（如圆角、控件高度、Toast 样式、工作台底板层级） | `lingshu-ui-ux` 成为与 `@lingshu/ui` 100% 同步的最新企业级 UI/UX 指导真源 | FR-01, FR-02 |
| FR-04 | 开发者或 AI Agent 执行 `mai` SDD 生命周期流程 | 涉及 UI 的 Feature（`packages/ui` / `apps/web-*` / `apps/desktop-agent`） | 将 `lingshu-ui-ux` 与 `web-design-guidelines` 双 Skill 各司其职地嵌入 `mai` 生命周期：（1）在 `mai-specs/_templates/PRD.tmpl.md`、`TECH_DESIGN.tmpl.md` 增加双 Skill 对齐与审计检查提示；（2）在 `.agents/rules/AGENTS.md` 与项目 `.agents/skills/my-*` 相关阶段契约中固化触发门禁：PRD/设计/方案评审由 `lingshu-ui-ux` 把控视觉审美与业务规范，编码实现自检与代码评审（`my-implement-code` / `my-review-code`）强制叠加 `web-design-guidelines`（读取其本地 `references/command.md` 逐行审计 a11y/语义/交互细节并输出 `file:line` 结论）；（3）建立 `mai sync --conflict merge` 持久化防覆盖说明与校验方式 | 后续任何涉及 UI 的 SDD 流程自动受双 Skill 分工指导与门禁约束：既保飞书级审美一致性，又保 Web 工程体验与可访问性零硬伤 | FR-03 |
| FR-05 | 未登录用户访问商家端或管理端登录/认证入口 | 商家端 `/login`（及共享 `AuthLayout` 的 `/register`、`/forgot-password`、`/invite/:token`）与管理端 `/login` | 以 UI 设计总监审美重构 `AuthLayout` 与登录页视觉布局：摒弃杂乱的 2×2 营销宣传广告卡片堆砌，升级为飞书级高留白、高信任感门面（见 UI-02）；精修表单区呼吸感、Tab 切换质感、输入框与主按钮视觉比例、权益提示与底部信任信息层级；同步回归 `/register`、`/forgot-password`、`/invite/:token` 共享壳层展示效果，完整保留既有双端认证、校验、重定向与管理端禁注册等业务规则 | 商家端与管理端登录门面及衍生认证页视觉清爽高级，第一印象对齐飞书企业级产品水准 | FR-01, FR-02, 997 |
| FR-06 | 已登录用户进入商家端或管理端工作台 | 商家端 `MerchantAppShell` + `WorkbenchPage`、管理端 `AdminAppShell` 与底层 `AppShell` / `PageContainer` | 以飞书桌面/Web 工作台一体空间感重构 `AppShell` 与双端壳层（见 UI-03）：建立「浅灰沉浸底板 + 极简无压侧边导航 + 融合式轻顶栏 + 纯白圆角主画布」的空间秩序；精修门店切换器（`StoreSwitcher`）、套餐账本卡（`PlanLedgerSummaryCard`）、顶栏搜索入口与用户菜单视觉（含管理端角色标签 `platform_admin` 映射为中文「平台管理员」）；彻底重构商家端默认 `WorkbenchPage`，清除内部研发术语占位文案，呈现通透的 AI 经营总管家门面 | 双端工作台告别传统 ERP 割裂感，空间通透、层次清晰、折叠与窄屏抽屉交互丝滑，默认工作台具备专业产品感 | FR-01, FR-02, 998 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| 999-Token/Component | 全端渲染基础组件 | 现有 `tokens.css`、`button.tsx`、`form-field.tsx`、`surfaces.tsx`、`dialog.tsx` | 原行为：主容器泛用 `rounded-2xl`、按钮与输入框 `rounded-lg` 偏圆、Toast 使用 Tailwind 彩色底、StepRail 四态圆点同色、缺少 `--color-content-subtle` 弱文字色 → 本次行为：全面收敛至飞书 Universe Design 阶梯（控件 `6px`、卡片/弹窗 `8px~10px`、大画布 `12px`、Toast 回归纯白轻阴影细框胶囊、StepRail 区分待处理/进行中/已完成/受阻四态视觉） | 整体视觉从“通用原型风”跃升为“飞书级精密工具感” | FR-01, FR-02 |
| 997-AuthUI | 访问双端登录页 | 现有 `auth-layout.tsx`、`auth-visual-showcase.tsx`、`MerchantLoginPage.tsx`、`AdminLoginPage.tsx` | 原行为：左栏堆满 2×2 营销数据卡+渐变大字+4 个胶囊标签，右栏平铺表单+厚重蓝底横条+4 个底部徽章 → 本次行为：左栏重构为极简品牌秩序展示画布（或居中精装纯白浮卡方案，见 UI-02），去除冗余营销噪音，重构表单留白与交互微细节 | 登录门面信息噪音大幅降低，视觉聚焦登录操作，品牌信任感显著提升 | FR-05 |
| 998-AppShell | 已登录用户浏览工作台 | 现有 `app-shell.tsx`、`MerchantAppShell.tsx`、`AdminAppShell.tsx`、`WorkbenchPage.tsx` | 原行为：通栏纯白 56px 顶栏 + 纯白 220px 侧栏 + 1px 十字硬分割 + 浅灰内容区；`WorkbenchPage` 含 `007 接入流式对话与 A2UI` 等研发文案及卡片套卡片 → 本次行为：采用飞书式一体浅灰外框底板（`#F2F3F5`）托起纯白圆角主画布，柔化侧栏与顶栏边界，精修导航激活态与折叠态动效；重构 `WorkbenchPage` 为干净的 AI 总管家对话门面与快捷入口，彻底清除研发内部代号 | 工作台整体空间感、留白节奏与飞书桌面端/网页端一致，无任何开发占位痕迹 | FR-06 |

## 5. UI 视觉与交互

### UI-01：共享组件样式体系（`@lingshu/ui` 飞书对齐规范）

**设计依据**：参考 `https://www.feishu.cn/?from_site=lark` 官网及飞书 Universe Design 视觉规范（圆角阶梯、轻盈投影、高可读中性灰阶、精准交互态），同时严格遵循本仓库 `AGENTS.md` 零紫色、零外部品牌代码命名约束。当前为拟议方案，作为研发实现与 `lingshu-ui-ux` 升级基准。

| 组件/令牌域 | 新增/变更 | 对照飞书风格的视觉与交互规范 | 关联需求 |
|---|---|---|---|
| **色彩与文字三阶** | 变更 | 保持品牌主蓝 `#3370FF`（Hover `#245BDB` / Active `#1456F0`）与轻盈青 `#00C4CC`；补齐中性文字三阶：主文 `#1F2329`、次文 `#646A73`、弱提示/占位 `#8F959E`（`--color-content-subtle`）；补齐工作台底板灰 `#F2F3F5`（`--color-canvas`）、轻分区灰 `#F5F6F7`、悬停灰 `#EFF0F1`、选中冰蓝 `#EBF2FF`；边框分极轻分割 `#EBEDF0`、常规描边 `#DEE0E3`、控件描边 `#D0D3D6` | FR-01 |
| **圆角阶梯** | 变更 | 遵循飞书“面积越大、圆角越大”原则，告别过度圆润：`Radius-XS` `4px`（Tag/Checkbox/小徽章）、`Radius-S` `6px`（Button/Input/Select/菜单项）、`Radius-M` `8px`（Card/Dropdown/Popover/Tooltip/InlineCallout）、`Radius-L` `10px~12px`（Modal/Drawer/工作台主画布容器）、`Full`（头像/开关/状态点/胶囊角标） | FR-01, FR-02 |
| **轻投影体系** | 变更 | 取消生硬单层灰影，采用飞书式双层轻弥散投影：`shadow-xs`（极轻悬浮态）、`shadow-card`（`0 2px 8px rgba(31,35,41,0.04), 0 0 1px rgba(31,35,41,0.06)`）、`shadow-overlay`（`0 8px 24px rgba(31,35,41,0.08), 0 2px 6px rgba(31,35,41,0.04)`）；有投影的浮层弱化边框对比度 | FR-01, FR-02 |
| **Button** | 变更 | 圆角统一 `6px`（`rounded-[6px]`），高度三档 `28px / 32px / 36px`（登录主提交 `40px`）；`primary` 纯净飞书蓝无脏阴影，`secondary` 白底 `#D0D3D6` 细框 + Hover 轻灰底/微亮边，`ghost` 透明底 + Hover `#EFF0F1`，`danger` 珊瑚红 `#F54A45`；加载态保持宽度不抖动 | FR-02 |
| **表单控件（Input / Select / Textarea / Tabs）** | 变更 | 圆角 `6px`；默认边框 `#D0D3D6`，Hover 边框 `#3370FF`，Focus 边框 `#3370FF` + 柔和 `2px` 蓝光环（`ring-brand/15`）；`SelectInput` 下拉面板采用 `8px` 圆角 + `shadow-overlay` + `32px` 行高菜单项；`UnderlineTabs` 底部加 `1px` 极轻通栏基线 `#EBEDF0`，激活态 `2px` 蓝底条精准对齐文字宽度 | FR-02 |
| **Toast / Notification / Banner / NoticeBar / Callout** | 变更 | `AppToaster` 移除 `richColors` 彩底冲突，`Toast` 回归飞书规范：纯白背景 `#FFFFFF` + `1px` 极轻描边 `#EBEDF0` + `shadow-overlay` + 左侧精准语义实心小图标（绿/蓝/橙/红）+ `#1F2329` 清晰文字；`DismissibleNoticeBar` 去除重阴影渐变，改为 `8px` 圆角轻冰蓝/纯白细框条；`InlineCallout` 增加左侧语义图标与 `8px` 圆角；`TopBanner` 维持 `40px` 高度与克制浅底 | FR-02 |
| **Modal / Drawer / Popover / Dropdown** | 变更 | `Modal` 采用 `10px~12px` 圆角、干净留白（头部 `20px 24px`，正文 `20px 24px`，底部 `16px 24px` 右对齐左次右主），关闭按钮升级为 `28px×28px` 轻圆角 Lucide `X` 图标（替代纯文本 `×`）；`Drawer` 去除生硬圆角，右缘贴边，左侧极轻投影与细线 | FR-02 |
| **Card / A2UISurface / MetricCapsule / StatusBadge** | 变更 | `Card` 与 `A2UISurface` 圆角从过圆的 `rounded-2xl` 收敛至 `8px~10px`（`rounded-[10px]`）+ `1px` 极细边框 `#E5E6EB`；`MetricCapsule` 收敛至 `8px` 圆角并保持数字 `font-mono`；`StatusBadge` 统一 `4px` 轻圆角标签或 `full` 胶囊，配色克制清晰 | FR-02 |
| **StepRail / LightTable / StateViews / ErrorPage / AuthRedirectingView** | 变更 | `StepRail` 明确四态指示点与文字色：`pending` 浅灰空心圆、`current` 飞书蓝实心圆带轻呼吸外环、`complete` 纯净绿打勾/实心点、`blocked` 珊瑚红点；`LightTable` 强化飞书多维表质感（表头 `#F5F6F7` 12px 灰字、`#EBEDF0` 仅水平线、`48px` 行高、Hover `#F5F6F7/60`）；`PageSkeleton`、`EmptyState`、`ComingSoonState`、`ErrorPage`、`AuthRedirectingView` 同步对齐新圆角、文字三阶与留白规范 | FR-02 |

**状态与反馈**：所有交互组件必须完整支持 `default` / `hover` / `active` / `focus-visible` / `disabled` / `invalid`（表单）与 `loading`（按钮/容器）；尊重 `prefers-reduced-motion` 自动降级动效。

---

### UI-02：登录门面视觉与交互重构（商家端 + 管理端）

**设计依据**：参考飞书登录与官网品牌质感——**少即是多、通透留白、高定比例、零广告感**。采用**精致非对称双栏（桌面端）+ 纯净居中卡（窄屏）**作为默认推荐方案（若用户偏好纯居中浮卡，可在待确认项切换）：

```text
+---------------------------------------------------------------------------------+
|  [左栏 · 42% 宽 · 极浅冰蓝白氛围画布]    |  [右栏 · 58% 宽 · 纯净白画布]         |
|                                         |                                       |
|  [BrandLogo]                            |                          [帮助中心]   |
|                                         |                                       |
|                                         |        +-----------------------+      |
|   极简品牌主张（1 行主标 + 1 行副标）     |        | 欢迎使用灵枢 AI        |      |
|                                         |        |                       |      |
|   +-------------------------------+     |        | [密码登录] [验证码登录] |      |
|   |  高质感抽象产品秩序微缩视窗     |     |        | ───────────────────── |      |
|   |  （1 张精致交互态 UI 缩略示意， |     |        | 手机号  [+86 | 138...] |      |
|   |   体现 AI 总管家/平台观测台    |     |        | 密  码  [••••••••  👁] |      |
|   |   的克制秩序，取代 2×2 广告卡）|     |        |                       |      |
|   +-------------------------------+     |        | [      登  录       ] |      |
|                                         |        |                       |      |
|                                         |        | 忘记密码      立即注册 |      |
|                                         |        +-----------------------+      |
|                                         |        [轻量化一行权益提示，克制]      |
|                                         |                                       |
|  数据隔离 · 合规审计 · 分级确认          |        © 灵枢 AI · 企业级安全保障     |
+---------------------------------------------------------------------------------+
```

| 页面区域/控件 | 新增/变更 | 对照设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| **左栏品牌展示区（`AuthVisualShowcase`）** | 变更 | 彻底移除臃肿的 2×2 文本宣传卡片、渐变大字标题和底部 4 个胶囊标签。改为极浅通透蓝白弥散背景（低饱和度无脏感）+ 左上角干净 `BrandLogo` + 一句克制的双行品牌标语 + **1 块精致的产品秩序视觉卡片**（商家端呈现精简版“AI 经营总管家对话 + 合规通过状态”抽象微缩界面；管理端呈现精简版“多租户安全态势 + 实时账本指标”抽象微缩界面），传达专业产品感而非营销传单感 | FR-05 |
| **右栏表单主区域（`AuthLayout`）** | 变更 | 表单容器最大宽 `380px`，垂直居中偏上（视觉黄金位，避免偏下沉重感）；标题字号 `24px` 字重 `600` 炭黑主字 `#1F2329`，副标题 `14px` 中性灰 `#646A73`；取消一切多余嵌套框，以精准间距（标签间距 `6px`、字段间距 `16px`、提交按钮上距 `24px`）建立节奏感 | FR-05 |
| **登录方式 Tab 与表单项** | 变更 | `UnderlineTabs` 增加通栏 `1px` 底部分割线 `#EBEDF0`，选中态平滑蓝条；输入框高 `40px`、圆角 `6px`，聚焦态单层柔和蓝环；提交主按钮高 `40px` 飞书蓝实心全宽；商家端「忘记密码」「立即注册」与权益提示（`promoBanner`）改为更克制的轻量单行提示，不喧宾夺主 | FR-05 |
| **底部信任信息** | 变更 | 收敛当前 4 个带图标的拥挤徽章为极简低对比度一行文字（`12px` `#8F959E`），置于视口底端，不抢占表单注意力 | FR-05 |
| **管理端独立约束** | 保持并优化 | `AdminLoginPage` 保持仅手机号+密码登录，严禁出现注册、找回密码、权益横条或帮助中心噪音；使用管理端专属视觉微缩卡与简洁身份提示 | FR-05, BR-04 |

**状态与反馈**：沿用并优化失焦校验（字段下方 `12px` 珊瑚红内联提示）、提交按钮加载态（文案保持防抖动）、短信验证码 `60s` 倒计时态（等宽数字 `font-mono`）、表单级接口错误态（`InlineCallout tone="error"`，紧贴表单顶部）。

---

### UI-03：工作台框架（`AppShell`）与默认工作台（`WorkbenchPage`）重构

**设计依据**：借鉴飞书桌面端/Web 端的一体化空间哲学——**用极轻的底板灰（`#F2F3F5`）承载导航与顶栏，托起一块纯净、有呼吸感的纯白圆角主画布（`#FFFFFF`），彻底消除传统后台“十字硬切割”的冰冷割裂感**。

```text
+---------------------------------------------------------------------------------+
| [底板灰 #F2F3F5 · 轻顶栏 48px，无生硬底边框]                                      |
|  [BrandLogo] [收起/展开]          [🔍 搜索功能或业务...  ⌘K]    [通知][帮助][头像]|
+------------------+--------------------------------------------------------------+
| [侧边导航 220px]  | +----------------------------------------------------------+ |
| 底板灰融合融入    | | [可选：单行 TopBanner 贴画布顶缘]                         | |
|                  | |----------------------------------------------------------| |
| [门店切换器(轻卡)] | |                                                          | |
|                  | |              纯白圆角主画布 (#FFFFFF)                      | |
|  ● AI 经营总管家  | |              rounded-tl-[12px] + 极轻描边 #EBEDF0         | |
|    经营简报       | |                                                          | |
|    内容与获客     | |  （商家端默认首页：居中 AI 总管家问候与纯净输入框，         | |
|    待我确认  [2]  | |   下方 2×2 轻盈快捷任务提示卡，无开发占位文案）            | |
|    企业设置       | |                                                          | |
|                  | |                                                          | |
| [底部套餐摘要(轻)] | |                                                          | |
+------------------+--------------------------------------------------------------+
```

| 页面区域/控件 | 新增/变更 | 对照设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| **整体空间骨架（`AppShell`）** | 变更 | 顶栏高度从 `56px` 精简为更干练的 `48px`，与左侧导航区共享统一轻盈底板色 `#F2F3F5`（取消顶栏与侧栏之间厚重的十字黑/灰边框）；主内容区在桌面端以**纯白（`#FFFFFF`）大圆角（`rounded-tl-[12px]`）+ 极细 `#EBEDF0` 顶左描边**嵌入右下主区域，营造飞书工作台标志性的“画布浮起感” | FR-06 |
| **侧边导航项与折叠态** | 变更 | 导航项高度 `36px`、圆角 `6px`、水平内边距 `10px`；默认文字 `#1F2329` + 图标 `#646A73`；Hover 态 `#E6E8EB/70`；选中态**纯白微影卡片感或柔和冰蓝 `#E1EAFF` + 飞书蓝文字与图标**（视觉轻盈清晰）；折叠态宽度 `60px`（`w-[60px]`），居中图标 `36px×36px` 方形高亮 + 精致 Tooltip；分组标题采用 `12px` `#8F959E` 弱对比，不抢主项 | FR-06 |
| **顶栏全局搜索与用户菜单** | 变更 | 搜索触发器移至顶栏居中偏右或右侧合理位置，采用白底/半透明轻胶囊框（高 `32px`、圆角 `6px`、极轻边框 `#DEE0E3`），内嵌 `⌘K` / `Ctrl K` 精致键帽；右侧图标按钮采用 `32px×32px` 轻 Hover 圆角，用户头像区增加精致下拉指示与清晰的角色/企业信息浮层 | FR-06 |
| **侧栏插槽精修（`StoreSwitcher` / `PlanLedgerSummaryCard`）** | 变更 | 去除粗重边框与臃肿内边距：`StoreSwitcher` 升级为飞书团队/空间切换器质感（纯净白底极轻描边或透明 Hover 态，单店自动弱化或优雅展示）；`PlanLedgerSummaryCard` 收敛为紧凑高质感的套餐与算力胶囊卡（等宽数字 `font-mono` 展示余量，不压迫主导航空间） | FR-06 |
| **商家端默认工作台（`WorkbenchPage`）** | 变更 | 彻底删除 `（007 接入流式对话与 A2UI）`、`AI 对话工作台将在后续版本上线` 等内部研发占位文案；重构为飞书 + ChatGPT 原生极简对话门面：顶部克制门店身份标识 + 清晰问候主标题（`有什么经营任务需要协助？`）+ 一体化高质感输入容器（白底 `1px` 细框 `12px` 圆角 + 微阴影，支持聚焦态蓝框高亮与示例指令一键填入）+ 下方 4 个极简快捷场景入口（`1px` 极细边框、悬停微亮蓝边，无嵌套套框） | FR-06 |
| **管理端工作台（`AdminAppShell` + `PageContainer`）** | 变更 | 自动继承新版 `AppShell` 飞书一体化空间骨架；管理端顶栏品牌区增加克制的 `管理控制台` 胶囊标签（冰蓝底或中性灰底）；用户菜单内角色标签将裸枚举 `platform_admin` 映射为中文 `平台管理员`；`PageContainer` 常规模式优化页面头部排版（`20px` 主标题 + `14px` 副说明 + 右侧操作区）与留白节奏（`px-8 py-6`） | FR-06, BR-05 |

**状态与反馈**：
- 桌面端侧栏折叠态继续通过 `localStorage` 持久化；窄屏（`< 1024px`）保留左侧滑出抽屉并对齐新版导航样式与关闭按钮；
- 顶部全局告警 `TopBanner`（租户冻结/未认证福利提示）贴合纯白主画布顶部渲染，不破坏外框底板一体化；
- 保留 `⌘K` / `Ctrl+K` 快捷键触发与输入框/弹窗内防冲突逻辑，保留「跳到主内容」无障碍跳转链接。

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **彻底零紫色与零外部品牌代码命名**：所有 CSS Token、组件类名、文件命名、TS 标识符与源码注释严禁包含紫色系色值（`purple-*` / `violet-*` / `indigo-*` / `fuchsia-*` / `pink-*`），严禁出现 `Feishu*`、`Lark*`、`ChatGPT*`、`Notion*` 等外部品牌名称（仅可在 PRD/Skill 规范文档的参考来源中提及设计理念） | FR-01, FR-02, FR-03 |
| BR-02 | **零原生 HTML 表单与交互控件**：`apps/web-merchant` 与 `apps/web-admin` 业务代码严禁新增或引入原生 `<button>`、`<input>`、`<select>`、`<option>`、`<textarea>`；所有交互控件必须统一从 `@lingshu/ui` 导入 | FR-02, FR-05, FR-06 |
| BR-03 | **双 UI Skill 生命周期强制触发与持久化**：凡涉及前端/桌面端 UI 变更的 SDD 阶段，PRD/设计/方案评审必须读取并遵循 `lingshu-ui-ux`，编码实现自检与代码评审必须同时执行 `lingshu-ui-ux` 视觉复核与 `web-design-guidelines` 本地离线逐行审计（读取其 `references/command.md`）；嵌入式配置需兼容 `mai sync --conflict merge`，不得因同步工具升级而静默丢失项目级门禁 | FR-03, FR-04 |
| BR-04 | **既有业务契约零回归**：重构登录页与工作台框架不得改变任何 API 请求路径、表单校验规则、会话状态管理、角色权限过滤（`ROLE_PERMISSIONS`）、套餐权益锁定态（`locked` / `lockHint`）、管理端禁注册/禁自助找回规则与租户冻结只读横幅逻辑 | FR-05, FR-06 |
| BR-05 | **界面文案去研发化**：所有面向用户的页面（尤其是 `WorkbenchPage`、`AuthLayout`、`AdminAppShell`）严禁出现内部需求编号（如 `007`）、后端裸枚举（如 `platform_admin`）、内部术语（如面向普通商家的 `A2UI`、`RLS`）或“开发占位/即将上线”类破坏专业感的措辞（管理端技术运营视图中合规的业务专词如“多租户隔离”除外） | FR-05, FR-06 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **可访问性（WCAG AA）**：正文与按钮文字对比度 ≥ 4.5:1，大标题与图标控件 ≥ 3:1；所有交互控件具备清晰 `:focus-visible` 焦点环与语义 `aria-*` 属性 | 全端浅色主题；人工对比度核验 + 键盘 Tab 遍历验证 |
| NFR-02 | **响应式与多端视口适配**：桌面端支持 `1280px`、`1440px`、`1920px` 宽屏不出现水平溢出或布局塌陷；窄屏（`< 1024px`）登录页自动单栏居中、工作台自动切换抽屉导航 | 商家端与管理端登录页及工作台；浏览器多视口验收 + `shell.test.tsx` |
| NFR-03 | **动效克制与无障碍降级**：交互过渡统一 `150ms~200ms ease`，严禁夸张弹跳动画；系统开启 `prefers-reduced-motion: reduce` 时过渡与动画自动归零 | `packages/ui/src/tokens.css` 全局规则 + 静态检查 |
| NFR-04 | **公开 API 向下兼容**：`@lingshu/ui` 既有导出组件名称与核心 Props 保持兼容，确保商家端与管理端既有其他业务页面（门店管理、团队管理、租户管理等）无缝继承新样式且编译零报错 | `pnpm typecheck`、`pnpm build`、`pnpm test` 全仓通过 |

## 7. 范围与边界（Scope）

- **包含**：
  - `packages/ui` 全量 Design Tokens 与全量共用组件样式对齐飞书风格（FR-01、FR-02）。
  - `.agents/skills/lingshu-ui-ux/` 规范升级，以及 `lingshu-ui-ux` + `web-design-guidelines` 双 Skill 分工嵌入 `mai` SDD 生命周期（规则、模板、阶段契约）（FR-03、FR-04）。
  - 商家端与管理端的登录门面（`AuthLayout`、`AuthVisualShowcase`、`MerchantLoginPage`、`AdminLoginPage`）及共享 `AuthLayout` 的衍生认证页（`MerchantRegisterPage`、`MerchantForgotPasswordPage`、`InviteJoinPage`）联动回归（FR-05）。
  - 商家端与管理端的工作台框架（`AppShell`、`PageContainer`、`MerchantAppShell`、`AdminAppShell`、`StoreSwitcher`、`PlanLedgerSummaryCard`、`WorkbenchPage`）（FR-06）。
- **不包含**：
  - 后端接口、数据库 Schema、权限模型与认证逻辑改造。
  - AI 经营总管家真实流式对话与 A2UI 后端执行引擎接入（属于后续独立业务 Feature，本次仅升级 `WorkbenchPage` 门面视觉与交互体验）。
  - 暗色主题（Dark Mode）全量实现（本次聚焦浅色企业级默认主题，Token 结构保持扩展性）。
  - `apps/desktop-agent` Electron 客户端页面改造（本次仅通过 `@lingshu/ui` 与 `lingshu-ui-ux` 做好共享底座准备）。
- **依赖**：
  - 前置 Feature 989（Radix + shadcn 底层封装与静态门禁）、998（双端基础页面框架）、999（基础 Token）。
  - 参考视觉站点：`https://www.feishu.cn/?from_site=lark` 及飞书 Universe Design 规范。

## 8. 研发资源

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 现有组件库源码 | `packages/ui/src/`（`tokens.css`, `button.tsx`, `form-field.tsx`, `select.tsx`, `textarea.tsx`, `dialog.tsx`, `overlays.tsx`, `surfaces.tsx`, `notification.tsx`, `state-views.tsx`, `auth-layout.tsx`, `auth-visual-showcase.tsx`, `app-shell.tsx`） | FR-01, FR-02, FR-05, FR-06 改造基线 | 已读取核验 |
| RES-02 | 现有双端门面源码 | `apps/web-merchant/src/pages/MerchantLoginPage.tsx`、`apps/web-merchant/src/layout/MerchantAppShell.tsx`、`apps/web-merchant/src/pages/WorkbenchPage.tsx`、`apps/web-admin/src/pages/AdminLoginPage.tsx`、`apps/web-admin/src/layout/AdminAppShell.tsx` | FR-05, FR-06 改造基线 | 已读取核验 |
| RES-03 | 双 UI Skill 与工程规范 | `.agents/skills/lingshu-ui-ux/SKILL.md`、`.agents/skills/lingshu-ui-ux/references/*`、`.agents/skills/web-design-guidelines/SKILL.md`（及本地 `references/command.md`）、`.agents/rules/AGENTS.md` | FR-03, FR-04 升级与双 Skill 分工集成目标 | 已读取核验 |
| RES-04 | `mai` 配置与模板 | `.my-ai-infra.json`、`mai-specs/_templates/PRD.tmpl.md`、`mai-specs/_templates/TECH_DESIGN.tmpl.md`、`.agents/skills/my-*` | FR-04 生命周期嵌入目标 | 已读取核验 |
| RES-05 | 外部视觉参考 | `https://www.feishu.cn/?from_site=lark`（飞书官网与 Universe Design 设计规范） | FR-01, FR-02, FR-05, FR-06 审美对齐基准 | 已检索核心规范，待视觉细化阶段按需核对 |

### 最终文案（本次门面变更项）

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | 商家端 `WorkbenchPage` 门店标签 | `{storeName}`（无门店时隐藏或显示 `AI 经营工作台`） | `storeName` 超长截断（`max-w-[200px] truncate`） |
| COPY-02 | 商家端 `WorkbenchPage` 主问候标题 | `有什么经营任务需要协助？` | 固定主标题，替代原“AI 经营总管家”重复标题 |
| COPY-03 | 商家端 `WorkbenchPage` 副说明 | `输入经营目标或选择下方场景，由数字员工协同推进` | 单行精简说明，彻底移除原研发排期占位语 |
| COPY-04 | 商家端 `WorkbenchPage` 输入框占位 | `描述你的经营目标，例如：为本周末策划 3 条小红书引流笔记并跟进高意向线索` | 支持点击示例指令一键填入；提交触发轻提示「AI 对话引擎接入中，请先通过左侧菜单管理门店与团队」 |
| COPY-05 | 商家端 `AuthLayout` 主标题 | `登录灵枢 AI` | 副标题：`商家经营工作台`（简洁有力，去冗余） |
| COPY-06 | 管理端 `AuthLayout` 主标题 | `登录管理控制台` | 副标题：`灵枢 AI 平台运营与风控中心` |
| COPY-07 | 管理端 `AdminAppShell` 用户菜单角色标签 | `平台管理员` | 替换原后端裸枚举 `platform_admin`（如有其他管理员角色按字典映射中文） |

## 9. 验收标准（Acceptance Criteria）

### AC-01：飞书视觉 Token 与共用组件全量对齐

**关联**：FR-01, FR-02, BR-01, NFR-01, NFR-03

- **Given**：`@lingshu/ui` 已完成 Token 与全量共用组件样式升级。
- **When**：渲染所有基础组件（Button、Input/Phone/Password/SmsCode、Select、Textarea、Tabs、Card、StatusBadge、Modal、Drawer、Dropdown、Popover、Tooltip、Toast、TopBanner、InlineCallout、LightTable、StepRail、StateViews）并执行单测与静态检查。
- **Then**：
  1. `tokens.css` 完整定义文字三阶、底板灰、飞书圆角阶梯（`4/6/8/10/12px`）及三档轻弥散投影；
  2. `Toast` 呈现白底细框轻阴影胶囊 + 左侧语义图标；`StepRail` 明确区分 `pending/current/complete/blocked` 四态视觉；`Modal/Drawer` 使用图标关闭按钮与标准留白；
  3. 静态检查确认零紫色系类名、零外部品牌代码命名、零业务层原生 HTML 表单控件；
  4. `packages/ui` 全量单测（含 `radix-components.test.tsx`、`shell.test.tsx`）100% 通过。
- **验证方式**：自动化单测 + 静态检查脚本 + 人工视觉走查。

### AC-02：`lingshu-ui-ux` 技能升级与规范一致性

**关联**：FR-03, BR-01, BR-03

- **Given**：`packages/ui` 新样式与门面规范已定稿。
- **When**：查阅 `.agents/skills/lingshu-ui-ux/SKILL.md` 及其 `references/` 文档。
- **Then**：
  1. 文档中的色值、圆角阶梯、控件高度、投影、Toast 形态、工作台底板层级与 `packages/ui` 实际实现 100% 一致，无矛盾描述；
  2. 新增门面布局（登录页与工作台框架）审美准则与反粗糙自检清单。
- **验证方式**：文档对照代码逐项核验。

### AC-03：`lingshu-ui-ux` 与 `web-design-guidelines` 双 Skill 嵌入 `mai` SDD 全生命周期

**关联**：FR-04, BR-03

- **Given**：项目已配置 `mai` SDD 技能集、模板与双 UI Skill。
- **When**：检查 `.agents/rules/AGENTS.md`、`mai-specs/_templates/PRD.tmpl.md`、`mai-specs/_templates/TECH_DESIGN.tmpl.md` 以及项目 `.agents/skills/my-*` 关键阶段入口。
- **Then**：
  1. PRD、技术设计、方案评审阶段明确挂载 `lingshu-ui-ux` 触发条件与红线检查指引；
  2. 编码实现与代码评审阶段明确挂载双 Skill 协同门禁：`lingshu-ui-ux` 核验飞书视觉与组件复用，`web-design-guidelines` 离线读取 `references/command.md` 逐行审计 a11y/语义/Web 体验并按 `file:line` 报告；
  3. 存在明确的 `mai sync --conflict merge` 防覆盖维护方案，执行 `mai doctor` 检查无异常漂移或损坏配置。
- **验证方式**：文件核验 + `mai doctor --project /Users/wangxing/Documents/yzw/dev/lingshu-ai` 检查。

### AC-04：商家端与管理端登录门面（及衍生认证页）重构验收

**关联**：FR-05, BR-04, BR-05, NFR-02

- **Given**：未登录用户分别访问商家端 `/login`、`/register`、`/forgot-password`、`/invite/:token` 与管理端 `/login`。
- **When**：在桌面端（`1440px` / `1280px`）与窄屏（`390px`）下查看界面并执行密码登录、验证码登录、表单校验与错误反馈操作。
- **Then**：
  1. 左栏不再存在旧版 2×2 文本宣传卡片与胶囊堆砌，呈现高留白品牌标语与 1 块精致产品秩序视觉卡；右栏表单居中平衡、层次清晰、无杂乱噪音；
  2. 共享 `AuthLayout` 的注册、找回密码、邀请加入页布局对齐无错位；窄屏自动隐藏左栏并保持纯净单栏表单体验，无水平滚动条；
  3. 商家端密码/验证码切换、倒计时、注册/找回密码入口及管理端“严禁注册/找回密码入口”契约均 100% 正常工作。
- **验证方式**：双端登录与衍生认证页浏览器多视口走查 + `App.test.tsx` 回归测试。

### AC-05：双端工作台框架（`AppShell`）飞书一体化层级验收

**关联**：FR-06, BR-04, NFR-02

- **Given**：已登录商家端用户与管理端管理员分别进入工作台。
- **When**：在桌面端切换导航项、折叠/展开侧边栏、触发 `⌘K` / `Ctrl+K`、切换门店、展开用户菜单，以及在窄屏（`< 1024px`）打开/关闭侧边抽屉。
- **Then**：
  1. 顶栏（`48px`）与侧边导航区与底板灰自然融合，主内容区以纯白圆角画布呈现，无生硬十字硬分割线；
  2. 导航激活态、Hover 态、折叠态（`60px` + Tooltip）、锁态图标与角标视觉精致清晰；
  3. 刷新页面后桌面折叠状态仍正确恢复；权限过滤、套餐锁定提示、租户冻结只读横幅与未认证横幅正常展示且不破坏画布结构。
- **验证方式**：双端浏览器交互走查 + `shell.test.tsx` 与双端 `App.test.tsx` 自动化回归。

### AC-06：商家端默认工作台（`WorkbenchPage`）门面升级验收

**关联**：FR-06, BR-05

- **Given**：商家端用户登录进入默认 `/workbench` 路由。
- **When**：查看首屏内容、点击示例提示或输入框并点击快捷场景入口。
- **Then**：
  1. 页面彻底清除 `007`、`A2UI`、`将在后续版本上线` 等内部研发占位语，符合 `COPY-01 ~ COPY-04` 最终文案；
  2. 整体为飞书 + 原生对话流极简视觉，无卡片套卡片的冗余边框，快捷场景入口按当前用户角色权限准确展示并可正常跳转。
- **验证方式**：浏览器视觉走查 + `apps/web-merchant/src/App.test.tsx` 回归测试。

### AC-07：全仓编译、类型检查与测试零回归

**关联**：NFR-04

- **Given**：所有组件、Skill 与双端门面代码修改完成。
- **When**：在仓库根目录执行类型检查、构建与全量单元测试。
- **Then**：`pnpm typecheck`、`pnpm build`、`pnpm test` 全部退出码 0，无新增警告或类型错误。
- **验证方式**：CI / 本地命令执行结果。

### AC-08：本次改动通过 `web-design-guidelines` 离线代码级体验审计

**关联**：FR-04, NFR-01, NFR-03

- **Given**：本次重构涉及的 `packages/ui/src/*`、双端登录页与工作台壳层代码开发完毕。
- **When**：按 `.agents/skills/web-design-guidelines/references/command.md` 规则对本次变更的 UI 文件执行逐行审计。
- **Then**：所有 P0/P1 级可访问性（ARIA 标签、焦点环与焦点回退、表单 `autocomplete`）、语义化与防布局抖动问题清零，审计结论记录于代码评审报告。
- **验证方式**：`web-design-guidelines` 逐行代码审计。

## 待确认事项

| 问题/假设 | 来源 | 影响的编号/范围 | 是否阻塞 | 决策人/状态 |
|---|---|---|---|---|
| **Q1（门面范围）**：本次默认同时重构商家端（`web-merchant`）与管理端（`web-admin`）的登录页与工作台框架（因双端共享 `AuthLayout` 与 `AppShell`）。是否确认双端同步重构？ | BRIEF 开放问题 | FR-05, FR-06 | 否（已按双端同步起草，若仅做商家端可裁剪） | 待用户确认 |
| **Q2（登录页版式偏好）**：UI-02 推荐“极简非对称双栏（左栏高质感抽象产品秩序视窗 + 右栏纯净表单）”。是否更偏好“飞书网页登录常见的全屏极浅蓝白背景 + 正中纯白精装浮卡”单栏版式？ | UI-02 设计取舍 | FR-05, UI-02 | 建议设计前拍板 | 待用户确认 |
| **Q3（`mai` 生命周期集成方式）**：当前 `.my-ai-infra.json` 管理了 16 个内置 `my-*` Skill。推荐采用「项目级 `mai-specs/_templates/` + `.agents/rules/AGENTS.md` + 项目 `.agents/skills/my-*` 关键入口挂载（配合 `mai sync --conflict merge`）」三层兜底，还是同时将 `lingshu-ui-ux` / `web-design-guidelines` 导入个人库以跨项目复用？ | BRIEF 开放问题 | FR-04 | 否（技术设计阶段可敲定实现细节） | 待用户确认 |
| **Q4（暗色主题边界）**：本次默认仅交付浅色企业级默认主题，不实现暗色模式切换。是否确认？ | BRIEF 开放问题 | FR-01, Scope | 否 | 待用户确认 |

## 变更记录

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-03 | 初稿创建：基于 Feature 988 BRIEF、现状代码走查与飞书 Universe Design 规范完成首版 standard PRD | 全文 |
| 2026-12-03 | 审校修订：纳入 `web-design-guidelines` 与 `lingshu-ui-ux` 双 Skill 生命周期各司其职分工（BF-02/FR-04/BR-03/AC-03/AC-08）；补齐 `@lingshu/ui` 全量导出遗漏组件（`DismissibleNoticeBar`/`A2UISurface`/`ErrorPage`/`AuthRedirectingView` 及移除 `AppToaster` `richColors` 冲突）；补充管理端 `platform_admin` 裸枚举汉化（COPY-07）与共享 `AuthLayout` 衍生认证页联动回归（FR-05/AC-04） | 第 1、3、4、5、6、7、8、9 节 |
