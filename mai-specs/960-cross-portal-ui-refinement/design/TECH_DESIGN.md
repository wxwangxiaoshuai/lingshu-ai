# 灵枢双端 UI 精装修与交互体验优化（Feature 960）技术方案

> Feature：960 | 有效需求来源：[PRD.md](../spec/PRD.md)（原型已冻结 2026-12-13） | Profile：standard | 模板：[TECH_DESIGN.tmpl.md](../../_templates/TECH_DESIGN.tmpl.md) | 代码基线：`main @ 862b415` | 状态：待评审

[返回需求简报](../BRIEF.md) · [产品需求规格（PRD）](../spec/PRD.md) · [双端页面设计地图](../spec/PAGE_PATTERNS.md) · [设计系统冻结总控台](../spec/prototype/design-system.html)

## 需求依据与验收

本技术方案以已冻结的 [PRD.md](../spec/PRD.md)（覆盖 `FR-01` ~ `FR-12`、`BR-01` ~ `BR-06`、`NFR-01` ~ `NFR-04`、`AC-01` ~ `AC-10`）及配套设计说明（[WORKBENCH_UI.md](../spec/WORKBENCH_UI.md)、[DIGITAL_TEAM_UI.md](../spec/DIGITAL_TEAM_UI.md)、[KNOWLEDGE_UI.md](../spec/KNOWLEDGE_UI.md)）为唯一需求真源，遵循三项冻结边界：

1. **商家端侧栏收敛**：按 [merchant-shell.js](../spec/prototype/merchant-shell.js) 将 4 个未上线入口（经营驾驶舱、内容增长、全域获客、私域客户）收敛至侧栏「即将上线」弹出菜单；
2. **管理端全面深化**：登录 5 态、顶栏 `Ctrl+K` 与账号菜单、系统概览去空洞化、模型网关 5 Tab（含零调用准确率修复）与 8 大运营页对齐 [admin-ops-gallery.html](../spec/prototype/admin-ops-gallery.html)（28 场景）；
3. **桌面执行端冻结边界**：`/settings/desktop` 本轮仅展示统一 `ComingSoonState`，[desktop.html](../spec/prototype/desktop.html) 仅作为概念稿归档，不实现业务表单。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

- **核心目标**：以冻结的 960 静态 HTML 原型集合为唯一视觉与交互基准，按「**共享底座与设计真源先行 → 商家端分批复刻 → 管理端分批复刻 → 门禁与双端浏览器收口**」的顺序，系统性升级 `packages/ui`、`apps/web-merchant` 与 `apps/web-admin`，消除视觉断层与交互瑕疵。**本轮严格只做 UI 视觉与交互呈现层优化，严禁改变任何核心业务逻辑、接口契约、数据流转、状态机或权限校验功能。**
- **硬约束（零妥协）**：
  1. **行为不回退（BR-01）**：不修改后端数据库表结构、不破坏既有路由/权限守卫（`ROLE_PERMISSIONS`）/套餐权益/KYB 门禁/计费与合规提交语义。
  2. **三层 Token 与零紫色（U1–U3）**：色值、渐变、阴影字面量只允许出现在 `packages/ui/src/tokens.css`；全仓严禁紫粉系调色板类与任意值类。
  3. **业务层只写布局与零原生控件（U4）**：`apps/web-merchant` 与 `apps/web-admin` 严禁直接写颜色/字阶/圆角/阴影类，严禁裸用 `<button>`/`<input>`/`<select>`/`<option>`/`<textarea>`；全部经 `@lingshu/ui` 语义原语与封装组件表达。
  4. **画廊同步登记（U5）**：`packages/ui` 新增导出组件 100% 登记至 `apps/web-admin/src/gallery/registry.ts`，并同步更新公用设计稿真源 `docs/design/lingshu-design-v4.html`。
  5. **工作台五类动作与零抽屉（U7/U8、BR-02）**：`/workbench` 严禁引入抽屉，A2UI 块严禁直调网络，所有原位确认/改稿/授权/雇佣走 `LiquidActionProvider` 五类动作契约。
  6. **零外部品牌名与零裸 ID（BR-06）**：源码、Token、注释零外部产品名；所有列表、详情、弹窗以人类可读名称为主展示，内部 ID 仅作次行等宽辅助或检索锚点。
  7. **双 UI Skill 验收与工程体量**：每批编码遵守单函数 ≤ 50 行、单文件 ≤ 300 行、零 `any`；交付前执行 `pnpm check:constraints` 与 `web-design-guidelines` 离线逐行审计（`.agents/skills/web-design-guidelines/references/command.md`），确保 P0/P1 为 0。

### 1.2 整体架构与分批复刻路径

本方案不引入新的后端服务或状态管理框架，所有升级均落在现有 Monorepo 三包内，通过 **8 个有序交付批次（Batch 0 ~ Batch 7）** 控制单次变更半径：

```mermaid
flowchart TB
    subgraph L0["Batch 0：视觉真源与 @lingshu/ui 底座先行"]
        T["tokens.css + docs/design/lingshu-design-v4.html"]
        U["@lingshu/ui 修复与增量组件<br/>Button(ai) / AgentConversationCanvas / AgentMechaAvatar<br/>AgentCollabStage / AppShell(comingSoon) / VersionDiffTable / CreditBucketRatioBar"]
        G["/ui-preview 画廊与 registry.ts (U5)"]
        T --> U --> G
    end

    subgraph LM["apps/web-merchant 分批复刻"]
        B1["Batch 1：商家端壳层 + 认证 4 页 + 通用状态"]
        B2["Batch 2：/workbench 原生对话 + 独立 Agent 复用验证"]
        B3["Batch 3：数字员工/技能/连接器/OAuth + 知识库 + 审批 + 直播外呼"]
        B4["Batch 4：企业设置 6 子页 + 独立收银台 + 桌面端边界"]
        B1 --> B2 --> B3 --> B4
    end

    subgraph LA["apps/web-admin 分批复刻"]
        B5["Batch 5：管理端登录 5 态 + 壳层 + 概览 + 模型网关 5 Tab"]
        B6A["Batch 6a：管理端商业与租户域（租户/认证/计费/订单）"]
        B6B["Batch 6b：管理端平台能力与治理域（知识库/连接器/队列/合规）"]
        B5 --> B6A --> B6B
    end

    B7["Batch 7：全仓门禁 + 离线 a11y 逐行审计 + 双端多视口真机收口"]

    G --> B1
    G --> B5
    B4 --> B7
    B6B --> B7
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
|---|---|---|---|---|
| **D1：修复 `Button` `variant="ai"` 禁用/加载态对比度** | 移除 `packages/ui/src/button.tsx` 中 `ai` 变体的 `disabled:bg-none`，保留 `bg-ai-solid` + `disabled:opacity-50`（与 `primary`/`danger` 一致），彻底解决浅底白字不可读缺陷。 | 无额外维护成本；备选“改灰底深字”会丢失 AI 主按钮语义识别。 | 已确认（FR-01） | [2.3.1](#231-button-variantai-对比度修复) |
| **D2：下沉跨 Agent 公共对话视图 `AgentConversationCanvas`** | 在 `packages/ui/src/ai/` 提供轻量布局壳，组合现有 `WorkbenchLayout`、`WorkbenchHeader`，内部滚动与 760px 阅读列仍由 `WorkbenchMessageStream` 独占，A2UI 仍由 `A2UISurfaceRenderer` 按每张 Surface 独立挂载 `LiquidActionProvider`（不改变任何既有安全隔离与控制器逻辑）。 | 新增 1 个共享组合壳需同步登记画廊；备选“在商家端原地改”无法满足 FR-04 独立 Agent 零改动复用验收。 | 已按评审修订 | [2.3.2](#232-跨-agent-原生对话视图-agentconversationcanvas) |
| **D3：沉淀 11 角色机甲头像与本地协作示例舞台** | 在 `packages/ui/src/ai/` 新增 `AgentMechaAvatar`（全 Token 驱动 SVG，无硬编码 Hex，未知编码回退 `AiRobotAvatar`）与 `AgentCollabStage`（纯本地 4 步状态机，绝不发请求/扣费）。 | SVG 需按角色拆分为纯函数模块，防止单文件超 300 行；备选“静态 PNG 贴图”在高 DPI 与主题适配上较差。 | 待评审确认 | [2.3.3](#233-浅色机甲角色头像与本地协作舞台) |
| **D4：`AppShell` 扩展「即将上线」收敛菜单** | 在 `packages/ui/src/shell/types.ts` 为 `AppShellProps` 增加可选 `comingSoonMenu?: { label: string; items: readonly AppShellNavItem[] }`，下沉至桌面与窄屏抽屉共用的 `NavList` 渲染（桌面折叠态 Popover `side="right"`，移动端点击后回调 `onSelectItem` 自动收起抽屉）；管理端不传该属性即保持原样。 | 最小化壳层扩展，保持 `AppShellNavItem` 扁平无 `children`；备选“仅写在 `SidebarShell`”会导致 `< 1024px` 窄屏抽屉丢失入口。 | 已按评审修订 | [2.3.4](#234-侧栏即将上线弹出菜单扩展) |
| **D5：复用 `DataTable` `sticky: 'right'` 并沉淀运营专用组件** | 既有管理端已有 14+ 宽表声明 `sticky: 'right'`，本轮先核对真实缺口表（如 `TenantsPage`、部分 `Billing`/`Compliance` 子表）与外层容器 `overflow` 并定向补齐；同步沉淀 `VersionDiffTable`（结构化版本对照）与 `CreditBucketRatioBar`（活跃桶占比条）至 `@lingshu/ui`。 | 仅改缺口表与外层布局，避免重复修改既有正确列定义。 | 已按评审修订 | [2.3.6](#236-运营结构化组件契约) |
| **D6：零数据指标前端安全格式化** | 模型网关 `OverviewTab` 抽取纯展示格式化函数（不改后端聚合逻辑与接口契约）：`totalCalls === 0` 时成功率、故障切换率、P95 延迟统一返回 `—`，`asyncFinished24h === 0` 时异步成功率返回 `—`；管理端 `/overview` 未接入指标一律展示 `—` 且收拢空洞占位大卡为紧凑提示条。 | 仅影响展示层文本，需同步调整依赖 `100.00%` 文本的前端单测断言。 | 已按评审修订 | [2.3.5](#235-模型网关零调用安全格式化) |
| **D7：8 批次切片与单文件 ≤ 300 行拆分策略** | 先底座（Batch 0），再商家端（Batch 1–4）、管理端（Batch 5、6a、6b）与全端收口（Batch 7）；对体量接近 300 行的存量页面（如 `AdminVersionHistoryDrawer` 375 行、`AdminTenantCreditPanel` 380 行、`WorkbenchPage` 361 行）借本次复刻顺手拆分纯视图子组件，保持逻辑不变并回落至 ≤ 300 行。 | 批次更细，每次变更可独立回滚与精准验收，确保收口阶段 a11y 逐行审计与真机走查不被挤压。 | 已按评审修订 | [5. 分批实施任务分解](#5-任务分解8-批次复刻实施计划) |

---

## 2. 详细设计方案

### 2.1 核心结构与接口设计

本需求**不涉及后端数据库表变更与新增后端接口**；若复刻过程中发现个别管理端/商家端列表接口缺少可读名称（如仅返回 `tenantId` / `kbId`），按 PRD §7 依赖条款做最小 BFF 投影字段补充并单列记录。前端核心新增/变更契约均集中在 `@lingshu/ui`：

#### 2.1.1 `@lingshu/ui` 新增/变更导出清单（需全部登记 `registry.ts`）

| 组件 / 导出名 | 归属路径 | 类型 | 用途与关联需求 | 画廊登记方式 |
|---|---|---|---|---|
| `Button`（修复） | `packages/ui/src/button.tsx` | 变更 | 移除 `variant="ai"` 的 `disabled:bg-none`，修复禁用/加载态对比度（FR-01） | 已在 `covers` |
| `AppShell`（扩展） | `packages/ui/src/shell/types.ts`、`shell/nav-list.tsx`、`shell/app-shell.tsx` | 变更 | 新增可选 `comingSoonMenu` 属性，在桌面侧栏与 `MobileDrawer` 共用的 `NavList` 内渲染「即将上线」收敛菜单（FR-02） | 已在 `exempt` |
| `AgentConversationCanvas` | `packages/ui/src/ai/agent-conversation-canvas.tsx` | 新增 | 跨 Agent 原生一体化对话视图布局壳（可选会话栏、空态/消息态切换与只读提示位），内部复用既有 `WorkbenchMessageStream` 与 `A2UISurfaceRenderer`（FR-04） | 登记 `covers`（画廊内嵌真实 `A2UISurfaceRenderer` 无会话栏独立 Agent 演示态） |
| `AgentMechaAvatar` | `packages/ui/src/ai/agent-mecha-avatar.tsx` + `mecha-parts.tsx` | 新增 | 11 种官方数字员工浅色机甲 SVG 头像（全 Token 驱动），未知编码回退 `AiRobotAvatar`（FR-05） | 登记 `covers` |
| `AgentCollabStage` | `packages/ui/src/ai/agent-collab-stage.tsx` | 新增 | 数字员工首屏总管家主视觉与本地 4 步协作示例舞台（支持暂停/跳步/Esc/减少动效）（FR-05） | 登记 `covers` |
| `VersionDiffTable` | `packages/ui/src/version-diff-table.tsx` | 新增 | 运营结构化版本前后字段对照表，高亮变更行，杜绝裸 `JSON.stringify`（FR-11） | 登记 `covers` |
| `CreditBucketRatioBar` | `packages/ui/src/credit-bucket-ratio-bar.tsx` | 新增 | 订阅/租户算力积分多桶活跃占比条（月配额/加油包/赠送桶分段着色 + 等宽数字图例）（FR-08, FR-11） | 登记 `covers` |
| `ComingSoonState`（增强） | `packages/ui/src/state-views.tsx` | 变更 | 补充 `variant?: 'merchant' \| 'admin'` 适配：管理端去除 `bg-tech-grid` 网格与 `Sparkles` 装饰，返回按钮改用 `variant="primary"`（避免控制台滥用 AI 渐变）（FR-09, FR-12） | 已在 `covers` |

#### 2.1.2 核心数据流（总管家与独立 Agent 双端复用，不改变既有 A2UI 安全边界）

```mermaid
sequenceDiagram
    participant Host as 业务宿主（WorkbenchPage / 独立 Agent）
    participant Canvas as @lingshu/ui AgentConversationCanvas
    participant Stream as WorkbenchMessageStream + A2UISurfaceRenderer
    participant Provider as Surface 级 LiquidActionProvider
    participant Adapter as LiquidActionHostAdapter

    Host->>Canvas: 传入 identity / hasMessages / sidebar? / emptyCanvas / messageStream / composer / readonlyNotice
    Canvas->>Stream: 有消息时由 WorkbenchMessageStream 独占滚动与 760px 阅读列
    Stream->>Provider: 每张 Surface 独立挂载 LiquidActionProvider(surfaceId, catalogId, adapter)
    Note over Provider: 维持既有 lingshu.basic vs lingshu.business 权限隔离零改动
    Provider->>Adapter: dispatch(LiquidAction: HITL_DECISION / DIRECT_API / AGENT_CONTINUE / INSPECT_NAV / LOCAL_UI)
    Adapter->>Host: 执行既有业务 API / 打开居中检视 Modal（禁抽屉）
    Host-->>Canvas: 更新服务端回执状态，原位替换操作行为结果态
```

### 2.2 分模块详细设计

#### 2.2.1 共享底座与设计真源（FR-01）

- **Token 校对（`packages/ui/src/tokens.css`）**：对照 [design-system.html](../spec/prototype/design-system.html) 核验色板、圆角、阴影、控件高度与机甲语义色变量（如 `--color-mecha-shell`、`--color-mecha-visor` 等全部派生自 `--ref-*`，并纳入 `tokens.contrast.test.ts` 校验）。
- **设计稿真源同步（`docs/design/lingshu-design-v4.html`）**：同步 AI 按钮禁用/加载态、11 角色机甲色板与头像矩阵、760px 原生对话流样例、管理端宽表 `sticky: 'right'` 规范与 `VersionDiffTable` / `CreditBucketRatioBar` 样张。
- **画廊登记（`apps/web-admin/src/gallery/`）**：在 `registry.ts` 登记所有新增组件，并在 `sections/ControlSection.tsx`、`DataSection.tsx`、`FeedbackSection.tsx` 或 `ScreensSection.tsx` 展示状态矩阵与独立 Agent 无会话栏预览。

#### 2.2.2 商家端壳层、认证与通用状态（FR-02, FR-03, FR-12）

- **侧栏收敛（`apps/web-merchant/src/router/routes.tsx`、`layout/merchant-nav.ts`、`layout/MerchantAppShell.tsx`）**：
  - 在 `MerchantNavRouteMeta` 增加 `readonly comingSoon?: boolean` 标记，标注 `dashboard`（经营驾驶舱）、`content`（内容增长）、`growth`（全域获客）、`crm`（私域客户）4 项；
  - `buildMerchantNav` 按权限过滤后，将 `comingSoon: true` 的路由分流至返回结构 `comingSoonItems: readonly AppShellNavItem[]`，不渲染为主侧栏常驻菜单项，仍保留原有路由注册、权限校验与 `Ctrl+K` 搜索标注（`hint: '即将上线'`）；
  - 单店租户下 `StoreSwitcher` 折叠为只读门店名称或隐藏下拉，多店保留切店能力（BR-04）。
- **商家端认证 4 页（`MerchantLoginPage.tsx`、`MerchantRegisterPage.tsx`、`MerchantForgotPasswordPage.tsx`、`InviteJoinPage.tsx`）**：
  - 删除 `MerchantLoginPage.tsx` 中的 `LOGIN_PLACEHOLDERS`（4 个外观可点的未开放占位登录方式）与固定勾选的“记住我”复选框；
  - 对照 [auth.html](../spec/prototype/auth.html) 与 [auth-gallery.html](../spec/prototype/auth-gallery.html) 统一认证卡片节奏、错误摘要聚焦、倒计时按钮与窄屏排版。
- **双端 20 场景通用状态对齐（FR-12）**：对照 [feedback.js](../spec/prototype/feedback.js) 复核 `PageSkeleton`、`EmptyState`、`ComingSoonState`、`ErrorPage`、`InlineCallout`、`TopBanner`、`AlertDialog` 与 `toast` 文案去研发化及恢复路径。

#### 2.2.3 商家端 AI 经营总管家与跨 Agent 原生对话视图（FR-04）

- **共享视图抽离**：将 `WorkbenchPage` 中的消息流、760px 阅读列、步骤轨、引用、11 类 A2UI 业务卡、输入区与断线/只读/归档提示组合为 `@lingshu/ui` 的 `AgentConversationCanvas`。
- **原位一体化收口**：
  - 修订 `packages/ui/src/ai/a2ui-business-cards.tsx`、`hitl-approval-card.tsx`、`compliance-rewrite-card.tsx`、`connector-auth-card.tsx`：移除卡片套卡片的双重描边与重复标题，将审校结果、发布范围与操作按钮收口在同一成果块末行；默认操作按钮 `size="sm"`（28px 高），触屏经透明扩展命中区满足 ≥ 44px；点击后原位切换提交中/已生效回执，禁止弹出成功 Modal。
  - 首屏空态支持紧凑输入优先布局与 3 张商家可直问任务卡（点击仅填入草稿，不自动发送），切入对话后收起首屏插画。
- **独立 Agent 复用验收**：在 `/ui-preview` 画廊及 `AgentConversationCanvas.test.tsx` 中构建无会话栏独立 Agent 宿主，传入真实的 `A2UISurfaceRenderer` 帧与 mock `LiquidActionHostAdapter`（验证 `HITL_DECISION` / `LOCAL_UI` 分发闭环），完整覆盖首屏、流式回复、步骤轨、待确认、失败重试与只读归档 6 态。

#### 2.2.4 商家端核心业务工作区（FR-05, FR-06, FR-07）

- **数字员工 / 技能库 / 连接器 / OAuth 回调（`apps/web-merchant/src/pages/agents/*`）**：
  - `AgentsPresetsTab.tsx`：总管家（`orchestrator`）置顶首屏 `AgentCollabStage` 主视觉（仅接口返回包含 `orchestrator` 时渲染，缺失不凭空伪造），其余员工按 3 列（桌面）/ 2 列（平板与窄屏）展示 `AgentMechaAvatar`、姓名、套餐/按次雇佣状态、两行职责与底部对齐动作；
  - `SkillsLibraryTab.tsx` & `ConnectorsTab.tsx`：改为紧凑卡片栅格（1–4 列自适应），技能明确展示产物/来源/缺失连接器依赖，连接器分离系统状态与个人/团队可见范围；
  - `ConnectorDetailDrawer.tsx` & `ConnectorOAuthCallbackPage.tsx`：对齐 [connector-detail.js](../spec/prototype/connector-detail.js) 与 `feedback.js` 授权成功/失败中转页。
- **知识库 4 Tab（`apps/web-merchant/src/pages/knowledge/*`）**：
  - 紧凑书架按「自有知识库」与「已挂载行业库」分组，删除重复创建入口；
  - 导入批次采用可收起无外框对齐列表；文档与分片详情保留 `KbChunksDrawer` 权限/分页规则，增强页码定位、附图放大预览与原位微调；
  - 检索沙箱左右双栏对照（窄屏上下）；洞察页统一顶部时间范围筛选器，高频零命中问题支持「转为标准问答」。
- **审批中心与直播外呼（`apps/web-merchant/src/pages/approvals/*`、`pages/reach/*`）**：
  - `ApprovalsTableSection.tsx`：当 `items.length === 0 && !loading && !error` 时直接渲染 `EmptyState`，不再保留空表头；`ApprovalDetailDrawer.tsx` 内改稿/复检/驳回复用与原生对话一致的单操作行节奏；
  - 直播与外呼页对齐 [reach.html](../spec/prototype/reach.html) 双卡结构与按需企业认证门禁弹窗（复用 `KybGateDrawer` / `Modal`）。

#### 2.2.5 商家端企业设置 6 子页、独立收银台与桌面端边界（FR-08）

- **去重复说明与信息层级重构**：
  - `StoresSettingsPage.tsx` & `TeamSettingsPage.tsx`：消除页头与卡片内两层重复说明，单店折叠冗余门店列；
  - `MerchantKybPage.tsx` 及子步骤：对齐 [verification.html](../spec/prototype/verification.html) 步骤进度、驳回原因突出与证照预览；
  - `MerchantBillingPage.tsx` & `SubscriptionOverviewCard.tsx`：将**净可用积分**置于首屏核心视觉位，集成 `CreditBucketRatioBar` 同时间轴核对构成/消耗/入账；将方案目录、续费、升级、加油包交互统一为居中大弹窗（`Modal`），保留原业务逻辑与扣费校验；
  - `MerchantOrdersPage.tsx` & `CashierPage.tsx`：订单状态与退款明细清晰分列；独立收银台遵循单渠道隐藏切换器、多渠道保留倒计时、零元单免选渠道；
  - `MerchantCompliancePage.tsx`：对齐 [compliance.html](../spec/prototype/compliance.html) 词库、触达策略与实时检测对照；
  - `/settings/desktop`：保持统一 `ComingSoonState`（BR-05），不引入 `desktop.html` 业务表单。

#### 2.2.6 管理端登录、壳层、系统概览与模型网关（FR-09, FR-10）

- **管理端登录 5 态（`apps/web-admin/src/pages/AdminLoginPage.tsx`）**：对照 [admin-login.html](../spec/prototype/admin-login.html) 补齐正常输入、提交加载、字段/凭据校验失败、401 会话失效回跳提示、账号受限/禁用 5 态，保持清爽低装饰控制台质感。
- **管理端壳层（`apps/web-admin/src/layout/AdminAppShell.tsx`、`AdminUserMenu.tsx`）**：完善顶栏 `Ctrl+K` 全局命令搜索（展示已上线/接入中提示）与管理员账号下拉菜单（角色标识、关于灵枢、安全退出）；10 个未上线管理端路由统一展示管理端风格 `ComingSoonState`。
- **系统概览（`apps/web-admin/src/pages/OverviewPage.tsx`）**：删除两块占满首屏的 `PendingDataCard` 空洞占位大面板，收敛为紧凑未接入提示条；未接入指标统一显示 `—`（BR-03）；保留 4 联真实 KPI 与「最新入驻商家」表格（可读名称为主行）。
- **模型网关 5 Tab（`apps/web-admin/src/pages/llm-gateway/*`）**：
  - `OverviewTab.tsx`：修复零调用返回 `100.00%` 成功率缺陷（调用为 0 时展示 `—` 与「暂无调用记录」说明）；
  - `ProvidersAndModelsTab.tsx`：统一厂商卡片「管理模型」居中弹窗、模型发现/挂载与批量配价弹窗；
  - `RoutingProfilesTab.tsx`、`ModelPlaygroundDrawer.tsx`、`InvocationsTab.tsx`、`AsyncJobsTab.tsx`：对照 [gateway.html](../spec/prototype/gateway.html) 与 [gateway-gallery.html](../spec/prototype/gateway-gallery.html) 对齐完整配价表单、全模态试跑摘要条与宽表操作列 `sticky: 'right'`。

#### 2.2.7 管理端 8 大运营页深化（FR-11）

对以下 8 个模块统一落实（仅优化 UI 呈现与交互层级，不改变既有 API 提交、权限校验与状态流转逻辑）：**定向补齐缺失 `sticky: 'right'` 的宽表并排查外层容器 `overflow`（既有 14+ 已配置表保持不动）、破坏性操作降权至 `danger-outline` / `DropdownMenu` + `AlertDialog` 二次确认、主行展示可读名称（禁裸 ID）、清理运营视图裸 `JSON.stringify`**：

| 路由 | 核心深化点（对照 `admin-ops-gallery.html` 28 场景） | 涉及主要文件 |
|---|---|---|
| `/tenants` | 租户详情内嵌 `CreditBucketRatioBar` 双账本占比条与全局手动账务校准入口；补齐租户宽表操作列 `sticky: 'right'`；顺手拆分 `AdminTenantCreditPanel.tsx` 纯视图子区块（当前 380 行 → ≤ 300 行，逻辑不变）。 | `TenantsPage.tsx`、`pages/tenants/*`、`pages/credits/*` |
| `/kyb` | 列表异常状态高亮；`AdminKybDetailPage.tsx` 落实证照原件与申报资料左右对照工作区（窄屏上下）。 | `pages/kyb/*` |
| `/billing` | `AdminVersionHistoryDrawer.tsx` 接入 `VersionDiffTable` 结构化前后 Diff 替换裸 `JSON.stringify`（顺手拆分 375 行 → ≤ 300 行）；计价规则突出倍率/峰谷时段提示与周期守护任务 Tab；补齐缺口子表 `sticky: 'right'`。 | `pages/billing/*` |
| `/orders` | 增加异常订单快捷筛选视图、按支付流水精准退款与未支付改价清晰影响说明；`AdminOrderDetailDrawer.tsx` 折叠区「业务参数与快照」由裸 `JSON.stringify` 改为结构化键值展示（保持默认折叠与原数据不变）。 | `pages/orders/*` |
| `/kb` | 区分平台官方行业库与跨租户脱敏运维视图，支持重建索引与状态反馈。 | `pages/kb/*` |
| `/connectors` | `ConnectorSandboxDrawer.tsx` 采用 720px 结构化表单沙箱试跑（基于现有 `SchemaArgsForm`，不改变表单校验与请求逻辑）。 | `pages/connectors/*` |
| `/jobs` | 队列观测卡片与暂停/恢复控制、定时守护任务、死信队列（DLQ）批量重放确认；`JobDetailDrawer.tsx` 保留现有「原始任务信封 / 任务返回值（诊断折叠）」运维排障折叠态，仅优化顶部摘要信息层级。 | `pages/jobs/*` |
| `/compliance` | `PlatformDictionariesTab.tsx` 落地三层词库 Master-Detail 双栏并补齐子表 `sticky: 'right'`；`EvolutionCandidatesTab.tsx` 落地改写进化原文与建议左右对照审批卡。 | `pages/compliance/*` |

---

### 2.3 供评审的代码设计（for review check）

> 以下均为**设计示意 / 局部 diff（未写入生产源码）**，用于评审接口边界、状态不变量与关键修复逻辑。

#### 2.3.1 `Button` `variant="ai"` 对比度修复

**目标文件**：`packages/ui/src/button.tsx`（局部 diff）

```diff
       variant: {
         ...
         /** BR-03：仅 AI 入口使用；底色用可承载白字的 ai-solid 渐变 */
-        ai: 'bg-ai-solid text-on-action shadow-brand enabled:hover:brightness-105 disabled:opacity-50 disabled:bg-none',
+        ai: 'bg-ai-solid text-on-action shadow-brand enabled:hover:brightness-105 disabled:opacity-50',
         link: 'rounded-none px-0 py-0 text-brand hover:underline disabled:text-content-disabled disabled:no-underline',
       },
```

**审查要点**：确认移除 `disabled:bg-none` 后，AI 按钮在禁用态和 `loading` 态均保留深色渐变底 + 白字（降 50% 不透明度），视觉与 `primary` / `danger` 完全一致，彻底消除浅底白字不可辨认缺陷。

#### 2.3.2 跨 Agent 原生对话视图 `AgentConversationCanvas`

**目标文件**：`packages/ui/src/ai/agent-conversation-canvas.tsx`（拟议接口与纯布局组合骨架，不改动既有 A2UI 与控制器逻辑）

```tsx
export interface AgentIdentityMeta {
  readonly agentCode: string;
  readonly name: string;
  readonly subtitle?: string;
}

export interface AgentConversationCanvasProps {
  /** 当前对话角色信息（不写死总管家或门店概念） */
  readonly identity: AgentIdentityMeta;
  /** 可选左侧会话栏；不传则按无会话栏独立 Agent 单轴画布渲染 */
  readonly sidebar?: ReactNode;
  readonly sidebarOpen?: boolean;
  readonly headerLeading?: ReactNode;
  readonly headerMeta?: ReactNode;
  readonly headerActions?: ReactNode;
  /** 页头下方紧凑告警条（如算力不足/账户冻结 PulseStrip） */
  readonly topCallout?: ReactNode;
  /** 空会话时的居中首屏舞台（自行承载居中输入区与任务建议，避免与底部输入区重复） */
  readonly emptyCanvas: ReactNode;
  readonly hasMessages: boolean;
  /**
   * 消息流节点（由内部 WorkbenchMessageStream 独占滚动、粘底与 760px 阅读列，
   * 且由 A2UISurfaceRenderer 按每张 Surface 独立挂载 LiquidActionProvider）
   */
  readonly messageStream: ReactNode;
  /** 仅在有消息态渲染于底部的输入区节点（如 WorkbenchComposer / AiChatComposer） */
  readonly composer: ReactNode;
  /** 归档/冻结/只读/OAuth 回退等输入区上方提示节点或文案（仅在有消息态展示） */
  readonly composerNotice?: ReactNode;
  readonly readonlyNotice?: string | null;
}

/**
 * 跨 Agent 原生一体化对话视图布局壳：
 * - 有 sidebar 时复用 WorkbenchLayout 双栏画布；无 sidebar 时退化为单轴沉浸画布
 * - 不在最外层叠套 overflow-y-auto，避免破坏 WorkbenchMessageStream 粘底与「回到最新」
 * - 不在最外层重复包裹 LiquidActionProvider，保持 A2UISurfaceRenderer 的 Surface 级安全隔离
 */
export function AgentConversationCanvas(props: AgentConversationCanvasProps) {
  const mainBody = (
    <>
      <WorkbenchHeader
        leading={props.headerLeading}
        title={props.identity.name}
        meta={props.headerMeta}
        actions={props.headerActions}
      />
      {props.topCallout ? (
        <div className="shrink-0 px-4 py-2">{props.topCallout}</div>
      ) : null}

      {props.hasMessages ? (
        <>
          {props.messageStream}
          <div className="mx-auto w-full max-w-[760px] shrink-0 space-y-2 px-4 pb-4 pt-2">
            {props.readonlyNotice ? (
              <InlineCallout tone="warn">{props.readonlyNotice}</InlineCallout>
            ) : null}
            {props.composerNotice}
            {props.composer}
          </div>
        </>
      ) : (
        props.emptyCanvas
      )}
    </>
  );

  return props.sidebar ? (
    <WorkbenchLayout sidebar={props.sidebar} sidebarOpen={Boolean(props.sidebarOpen)}>
      {mainBody}
    </WorkbenchLayout>
  ) : (
    <div className="relative isolate flex h-full min-h-0 w-full flex-col overflow-hidden bg-ai-stage">
      {mainBody}
    </div>
  );
}
```

**审查要点**：
- 确认共享布局壳不依赖 `apps/web-merchant` 路由、租户/门店上下文或 API 客户端；`WorkbenchPage` 原有 `useWorkbenchController`、SSE 续流与 `a2uiAdapter` 零逻辑改动；
- 确认无双层滚动条、无空态双输入框、`InlineCallout` 使用真实 `tone="warn"`，且 A2UI 维持 Surface 级 `LiquidActionProvider(surfaceId, catalogId, adapter)` 安全隔离。

#### 2.3.3 浅色机甲角色头像与本地协作舞台

**目标文件**：`packages/ui/src/ai/agent-mecha-avatar.tsx`、`packages/ui/src/ai/agent-collab-stage.tsx`（拟议骨架）

```tsx
export type AgentMechaRole =
  | 'orchestrator'
  | 'acquisition'
  | 'wecom_basic'
  | 'legal'
  | 'geo'
  | 'radar'
  | 'growth_trial'
  | 'voice_outbound'
  | 'live_host'
  | 'multi_store_brain'
  | 'private_skill';

export interface AgentMechaAvatarProps {
  /** 角色编码；未知编码自动回退至 AiRobotAvatar */
  readonly roleCode: string;
  readonly size?: 'sm' | 'md' | 'lg' | 'hero';
  /** 装饰性头像默认 aria-hidden="true"，避免读屏重复朗读邻近角色名 */
  readonly decorative?: boolean;
  readonly className?: string;
}

export interface AgentCollabStep {
  readonly id: string;
  readonly label: string;
  readonly activeRole: AgentMechaRole;
  readonly headline: string;
  readonly deliverable: string;
}

export interface AgentCollabStageProps {
  readonly title: string;
  readonly description: string;
  readonly primaryActionLabel: string;
  readonly onPrimaryAction: () => void;
  /** 固定 4 步本地协作示例（分工 -> 撰写 -> 审校 -> 汇总），绝不发起真实请求 */
  readonly steps: readonly AgentCollabStep[];
}
```

**不变量**：
- 所有 SVG 填充/描边颜色全部使用 `var(--color-*)`，零十六进制字面量（满足 U1）；
- `AgentCollabStage` 仅在用户点击「看协作示例」后启动 3.8s 步进定时器；手选步骤立即停留在当前步；关闭、按 `Esc`、页面失活或组件卸载时强制 `clearTimeout` 并将焦点归还至触发按钮；检测到 `prefers-reduced-motion: reduce` 时禁用自动轮播并关闭位移动效。

#### 2.3.4 侧栏「即将上线」弹出菜单扩展

**目标文件**：`packages/ui/src/shell/types.ts`、`packages/ui/src/shell/nav-list.tsx`、`apps/web-merchant/src/layout/merchant-nav.ts`（拟议 diff / 骨架）

```ts
// packages/ui/src/shell/types.ts（增量字段）
export interface AppShellComingSoonMenu {
  readonly label: string;
  readonly items: readonly AppShellNavItem[];
}

export interface AppShellProps {
  // ...既有字段保持不变
  /** 可选：收敛未上线模块至侧栏弹出菜单（由桌面与窄屏 MobileDrawer 共用的 NavList 渲染） */
  readonly comingSoonMenu?: AppShellComingSoonMenu;
}
```

```ts
// apps/web-merchant/src/layout/merchant-nav.ts（核心分流逻辑，不改变权限与权益判定）
export function buildMerchantNav(input: MerchantNavInput): MerchantNavResult {
  const visibleRoutes = MERCHANT_PRIMARY_ROUTES.filter((route) =>
    hasAnyPermission(input.role, route.requiredPermissions),
  );
  const comingSoonItems = visibleRoutes
    .filter((route) => route.comingSoon)
    .map((route) => toNavItem(route, input));

  const activeRoutes = visibleRoutes.filter((route) => !route.comingSoon);
  // 按 MERCHANT_NAV_GROUPS 分组构建 groups 与 footerGroup（逻辑与现有一致）
  return { groups, footerGroup, comingSoonItems };
}
```

**审查要点**：
- `comingSoonMenu` 在 `NavList` 滚动导航区下方、`footerGroup` 上方统一渲染，确保桌面侧栏与 `< 1024px` 窄屏 `MobileDrawer` 均包含「即将上线」入口；
- 桌面折叠态（60px）触发器使用 `Tooltip` + `Popover(side="right", align="end")`，避免弹出层遮挡侧栏；窄屏抽屉内点击任一子项后立即关闭 Popover 并调用 `onSelectItem()` 自动收起抽屉；
- 未上线 4 项仍受 `ROLE_PERMISSIONS` 过滤，当 `activePath` 命中其中任一路由时触发器高亮，确保 URL 直达与返回路径一致。

#### 2.3.5 模型网关零调用安全格式化

**目标文件**：`apps/web-admin/src/pages/llm-gateway/gateway-formatters.ts`（纯前端展示格式化函数，不改后端接口与聚合逻辑）

```ts
/**
 * 模型网关零调用安全格式化（BR-03）：
 * 调用次数为 0 时严禁回退为 100% 或伪造延迟/故障率，统一返回 '—'。
 */
export function formatGatewaySuccessRate(
  totalCalls: number | undefined,
  successRateBps: number | undefined,
): string {
  if (!totalCalls || totalCalls <= 0 || successRateBps === undefined) {
    return '—';
  }
  return `${(successRateBps / 100).toFixed(2)}%`;
}

export function formatGatewayFallbackRate(
  totalCalls: number | undefined,
  fallbackRateBps: number | undefined,
): string {
  if (!totalCalls || totalCalls <= 0 || fallbackRateBps === undefined) {
    return '—';
  }
  return `${(fallbackRateBps / 100).toFixed(1)}%`;
}

export function formatGatewayLatencyMs(
  totalCalls: number | undefined,
  p95LatencyMs: number | undefined,
): string {
  if (!totalCalls || totalCalls <= 0 || p95LatencyMs === undefined) {
    return '—';
  }
  return `${p95LatencyMs.toLocaleString()} ms`;
}

export function formatAsyncSuccessRate(
  finishedCount: number | undefined,
  rateRatio: number | undefined,
): string {
  if (!finishedCount || finishedCount <= 0 || rateRatio === undefined) {
    return '—';
  }
  return `${(rateRatio * 100).toFixed(1)}%`;
}
```

#### 2.3.6 运营结构化组件契约

**目标文件**：`packages/ui/src/version-diff-table.tsx`、`packages/ui/src/credit-bucket-ratio-bar.tsx`（拟议接口）

```ts
export interface VersionDiffRow {
  readonly key: string;
  readonly label: string;
  readonly before: string;
  readonly after: string;
  readonly changed: boolean;
  readonly mono?: boolean;
}

export interface VersionDiffTableProps {
  readonly fromVersionLabel: string;
  readonly toVersionLabel: string;
  readonly rows: readonly VersionDiffRow[];
  /** 仅展示有变更字段的快捷过滤开关 */
  readonly onlyChangedDefault?: boolean;
}

export interface CreditBucketSegment {
  readonly key: string;
  readonly label: string;
  readonly points: number;
  readonly hue: 'blue' | 'turquoise' | 'wathet' | 'orange';
}

export interface CreditBucketRatioBarProps {
  readonly totalPoints: number;
  readonly segments: readonly CreditBucketSegment[];
  readonly unitLabel?: string;
}
```

**不变量**：`CreditBucketRatioBar` 总点数为 0 时展示等宽 `0` 与中性空槽，避免 `NaN%` 宽度；`VersionDiffTable` 当所有行均无变化时展示「两个版本关键配置完全一致」提示。

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **U1–U5 / U7–U8 静态门禁触发**：新增 SVG 机甲或页面样式误写 Hex、视觉类、原生控件或未登记画廊 | CI 门禁阻断合入 | 机甲 SVG 全部用 `var(--color-*)`；业务端只写 layout 类；每完成一个批次立即运行 `pnpm check:constraints` | 每批次结束执行 `pnpm check:constraints` |
| **存量页面超 300 行红线**：`WorkbenchPage`、`AdminVersionHistoryDrawer`、`AdminTenantCreditPanel` 等原文件已 > 300 行 | 违反工程宪章第 10 条 | 在对应批次中按职责拆分为纯格式化 helper + 子区块组件，将单文件压回 ≤ 300 行、单函数 ≤ 50 行 | 编码自检 + `my-review-code` 核查 |
| **管理端宽表 `sticky: 'right'` 失效**：外层容器误加 `overflow-hidden` 导致粘性定位失效 | 1280px/768px 视口操作列被裁切（违反 NFR-03） | 复用 `DataTable` 内置 `LightTable` 横向滚动容器，外层卡片仅使用默认流式布局不加 `overflow-hidden` | 1280px 与 768px 真机浏览器横向滚动实测 |
| **个别列表接口缺少可读名称（裸 ID 风险）**：部分管理端/商家端表格若当前 API 仅返回 ID | 违反 BR-06 与 `lingshu-ui-ux` 红线 | 逐页复刻前核对 DTO 字段；若确实缺失可读名称，补充最小后端投影字段并跑对应真机 PG 集成测试 | 逐页字段检查 + 浏览器目视走查 |
| **旧前端单测选择器与文案断言变更**：清理登录占位按钮、修复 0 调用成功率、审批空态隐藏表头 | 既有 Vitest 单测失败 | 同批次同步更新对应页面单测断言，并新增独立 Agent 复用、0 调用成功率、未上线收敛菜单等定向单测 | 每批次执行受影响包 `pnpm test` |

---

## 4. 兼容性考量

| 端与接口组合 | 是否兼容及依据 | 破坏性变更 | 上线顺序要求 |
|---|---|---|---|
| `apps/web-merchant` ↔ `apps/api` | **完全兼容**：保留所有现有路由路径（含 `/dashboard`、`/content`、`/growth`、`/crm`、`/settings/desktop`）、API 契约、SSE 事件与五类 A2UI 动作协议。 | 无 | 无先后依赖，可独立发版 |
| `apps/web-admin` ↔ `apps/api` | **完全兼容**：不改管理端路由与后端接口签名；若某表需补充可读名称字段，采用向后兼容的可选/新增字段投影。 | 无 | 若补充投影字段，先发 `api` 再发前端 |
| `@lingshu/ui` → `web-merchant` / `web-admin` / `desktop-agent` | **完全兼容**：`AppShell` 新增 `comingSoonMenu` 为可选属性；`ComingSoonState` 新增 `variant` 为可选属性；`Button` 仅修复 `ai` 禁用态样式。 | 无 | Monorepo 同仓构建 |

---

## 5. 任务分解（8 批次复刻实施计划）

> 严格按照「**先 `@lingshu/ui` 与设计真源（Batch 0），再分批复刻商家端（Batch 1–4）与管理端（Batch 5、6a、6b），最后全端门禁与真机收口（Batch 7）**」推进；全程严守「核心业务逻辑与功能零改动，仅做 UI 设计与交互呈现优化」。每个批次结束后必须通过受影响包 `typecheck`、`pnpm check:constraints` 与对应单测。

| 批次 / 任务 | 关联需求与决策 | 变更文件（新增 / 修改） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **Batch 0：共享底座、`@lingshu/ui` 与设计真源升级** | FR-01, D1–D5 | 修改：`packages/ui/src/tokens.css`、`button.tsx`、`state-views.tsx`（含管理端去装饰变体）、`shell/types.ts`、`shell/nav-list.tsx`、`shell/app-shell.tsx`、`ai/a2ui-business-cards.tsx`、`ai/hitl-approval-card.tsx`、`ai/compliance-rewrite-card.tsx`、`ai/connector-auth-card.tsx`、`index.tsx`、`docs/design/lingshu-design-v4.html`、`apps/web-admin/src/gallery/registry.ts` 及画廊分区<br/>新增：`packages/ui/src/ai/agent-conversation-canvas.tsx`、`ai/agent-mecha-avatar.tsx`、`ai/mecha-parts.tsx`、`ai/agent-collab-stage.tsx`、`version-diff-table.tsx`、`credit-bucket-ratio-bar.tsx` 及对应单测 | 无 | AC-01 达标：`Button` `ai` 禁用/加载态清晰可读；新增组件 100% 登记 `registry.ts` 且带状态与键盘单测；`tokens.contrast.test.ts` 与 `pnpm check:constraints` 全绿；`/ui-preview` 画廊与 `lingshu-design-v4.html` 同步更新。 |
| **Batch 1：商家端壳层收敛、认证 4 页与通用状态** | FR-02, FR-03, FR-12, D4 | 修改：`apps/web-merchant/src/router/routes.tsx`、`layout/merchant-nav.ts`、`layout/merchant-nav.test.ts`、`layout/MerchantAppShell.tsx`、`layout/StoreSwitcher.tsx`、`pages/MerchantLoginPage.tsx`、`MerchantRegisterPage.tsx`、`MerchantForgotPasswordPage.tsx`、`InviteJoinPage.tsx`、`App.test.tsx` | Batch 0 | AC-02、AC-03 达标：4 个未上线入口收敛进桌面侧栏与窄屏抽屉共用的「即将上线」菜单；单店折叠多余切店下拉；登录页零伪可点占位与零默认勾选“记住我”；原有登录与权限校验逻辑零改动，壳层单测全绿。 |
| **Batch 2：商家端 `/workbench` 原生对话与独立 Agent 复用** | FR-04, BR-02, D2 | 修改：`apps/web-merchant/src/pages/WorkbenchPage.tsx`、`pages/workbench/WorkbenchEmptyCanvas.tsx`、`WorkbenchMessageFeed.tsx`、`WorkbenchComposer.tsx`、`WorkbenchSidebarPanel.tsx`、`workbench.test.tsx`<br/>新增：`packages/ui/src/ai/agent-conversation-canvas.test.tsx` | Batch 1 | AC-04 达标：正文/步骤轨/11 类 A2UI 块共用 760px 阅读列、零卡片套卡片、零抽屉（U7/U8 全绿）、无双滚动条、空态无双输入框；总管家与真实 `A2UISurfaceRenderer` 无会话栏独立 Agent 双端复用 `AgentConversationCanvas`。 |
| **Batch 3：商家端数字员工、知识库、审批与直播外呼** | FR-05, FR-06, FR-07, D3 | 修改：`apps/web-merchant/src/pages/agents/*`（Presets/Skills/Connectors/ConnectorDetailDrawer/OAuthCallback）、`pages/knowledge/*`（4 Tab、书架、无外框导入列表、分片详情、沙箱、洞察）、`pages/approvals/*`（空态隐藏表头、详情抽屉单操作行）、`pages/reach/*`（双卡与 KYB 门禁）及关联单测 | Batch 2 | AC-05 达标：11 机甲头像与本地 4 步协作舞台无真实请求/扣费；技能与连接器紧凑卡对齐原型；知识库去重且支持分片微调；审批空态无整行表头；1280px/390px 走查通过。 |
| **Batch 4：商家端企业设置 6 子页、独立收银台与桌面端边界** | FR-08, BR-04, BR-05 | 修改：`apps/web-merchant/src/pages/SettingsLayout.tsx`、`StoresSettingsPage.tsx`、`TeamSettingsPage.tsx`、`pages/kyb/*`、`pages/billing/*`（净可用积分前置、`CreditBucketRatioBar`、居中大弹窗选套餐/续费/升级/加油包）、`pages/orders/*`、`components/cashier/*`、`pages/compliance/*` 及关联单测 | Batch 1 | AC-06 达标：6 个已上线设置页去除重复说明、单多店自适应；独立收银台单/多渠道与零元单规则准确；`/settings/desktop` 保持统一 `ComingSoonState`（不开发业务表单）。 |
| **Batch 5：管理端登录 5 态、壳层、系统概览与模型网关 5 Tab** | FR-09, FR-10, BR-03, D6 | 修改：`apps/web-admin/src/pages/AdminLoginPage.tsx`、`layout/AdminAppShell.tsx`、`layout/AdminUserMenu.tsx`、`pages/OverviewPage.tsx`、`router/routes.tsx`、`pages/llm-gateway/OverviewTab.tsx`、`ProvidersAndModelsTab.tsx`、`RoutingProfilesTab.tsx`、`ModelPlaygroundDrawer.tsx`、`InvocationsTab.tsx`、`AsyncJobsTab.tsx`<br/>新增：`apps/web-admin/src/pages/llm-gateway/gateway-formatters.ts` 及单测 | Batch 0 | AC-07、AC-08 达标：登录 5 态完整；概览无空洞大占位卡且未接入指标显示 `—`；10 个未上线路由统一管理端去装饰 `ComingSoonState`；模型网关零调用成功率/故障切换率/P95 延迟显示 `—`（禁 `100%`）且 5 Tab 对齐原型。 |
| **Batch 6a：管理端商业与租户域（租户、认证、计费、订单）** | FR-11, D5, D7 | 修改：`apps/web-admin/src/pages/TenantsPage.tsx`、`pages/tenants/*`、`pages/credits/*`（拆分 + `CreditBucketRatioBar`）、`pages/kyb/*`（左右对照）、`pages/billing/*`（拆分 + `VersionDiffTable`）、`pages/orders/*`（含 `AdminOrderDetailDrawer` 快照键值化）及对应单测 | Batch 5 | AC-09（前半）达标：4 模块补齐宽表 `sticky: 'right'` 缺口与外层防裁切、零裸 ID、计费版本 Diff 与订单快照结构化展示；原有审核/调账/改价/退款业务逻辑零改动，单测与 `check:constraints` 全绿。 |
| **Batch 6b：管理端平台能力与治理域（知识库、连接器、队列、合规）** | FR-11, D5, D7 | 修改：`apps/web-admin/src/pages/kb/*`、`pages/connectors/*`（720px 结构化表单沙箱）、`pages/jobs/*`（`JobDetailDrawer` 保留诊断折叠、优化摘要排版）、`pages/compliance/*`（三层词库双栏 + 改写进化对照卡）及对应单测 | Batch 6a | AC-09（后半）达标：4 模块宽表操作列无裁切、合规三层词库双栏与改写对照卡对齐原型、720px 沙箱试跑体验完整；原有建库/沙箱/队列/词库逻辑零改动，单测与 `check:constraints` 全绿。 |
| **Batch 7：全端门禁、离线可访问性审计与多视口真机收口** | FR-12, NFR-01–NFR-04 | 核验与微调：全仓 `pnpm check:constraints`（顺手 `--update-ui-baseline` 下调基线）、全仓 `typecheck`、受影响前端单测、双端 `vite build`、`web-design-guidelines` 离线逐行审计、双端真机浏览器多视口走查 | Batch 4, Batch 6b | AC-10 达标：静态门禁、类型、单测与双端生产构建 100% 通过；`web-design-guidelines` 离线逐行审计 0 P0 / 0 P1；1280px / 768px / 390px 双端真机走查零阻断。 |

### 业务验证与测试缺口提示

- **现有测试覆盖**：`packages/ui`（对比度、壳层、A2UI、组件单测）、`apps/web-merchant`（导航、登录、工作台、数字员工、知识库、审批、认证、计费、订单）与 `apps/web-admin`（概览、模型网关、连接器、订单、任务队列、合规定向单测）已覆盖核心交互逻辑。
- **本轮新增验证缺口（建议纳入测试计划）**：
  1. `AgentConversationCanvas` 无会话栏独立 Agent 复用验收用例（基于真实 `A2UISurfaceRenderer` 验证首屏/流式/步骤/待确认/失败重试/只读 6 态）；
  2. 工作台空态 ↔ 有消息态切换与长消息流「回到最新」悬浮胶囊回归用例（验证无双输入框、无双层滚动条）；
  3. 商家端 4 个收敛至「即将上线」菜单的路由权限显隐、URL 直达，以及窄屏（390px / 768px）`MobileDrawer` 内跳转后自动收起抽屉用例；
  4. 管理端 8 大运营页在 1280px 与 768px 视口下宽表操作列 `sticky: 'right'` 与复杂审核对照流（合规双栏、计费版本 Diff、连接器 720px 表单沙箱）的端到端验收清单。
