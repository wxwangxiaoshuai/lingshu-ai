# PRD：灵枢双端 UI 精装修与交互体验优化（Feature 960）

> 状态：原型已冻结，待进入技术设计与分批复刻 | 负责人：灵枢产品与设计 | 冻结日期：2026-12-13

[返回需求简报](../BRIEF.md) · [双端设计系统总控台](prototype/design-system.html) · [双端页面设计地图](PAGE_PATTERNS.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  - 商家端与管理端已完成核心业务闭环（963–999），但在本地走查中暴露出多处体验与视觉断层：商家登录页存在 4 个外观可点的未开放占位登录方式且“记住我”固定勾选；数字员工重复同一图标且缺少角色区分；知识库入口重复、导入记录视觉厚重；审批空态保留整行表头；管理概览两块未接入面板占据大半首屏；模型网关零调用仍展示 `100%` 成功率；管理端宽表右侧操作列在常规视口下被裁切；共享画廊 AI 按钮禁用/加载态浅底白字难以辨认。
- **目标**：
  - 以已冻结的 960 高保真静态 HTML 原型集合（覆盖设计系统、20 项通用状态反馈、商家端全量已上线页面、管理端登录/概览/模型网关 74 场景/8 大运营页 28 场景）为**唯一视觉与交互复刻基准**，在**不破坏既有路由、后端 API 契约、权限校验与计费/合规业务规则**的前提下，系统性完成 `@lingshu/ui`、`apps/web-merchant` 与 `apps/web-admin` 的精装修升级。
- **成功指标**：
  - 全双端所有已上线页面 100% 对齐冻结原型布局、视觉层级与状态反馈；
  - `pnpm check:constraints`（含 U1–U5、U7/U8、T1/T2）全绿，`web-design-guidelines` 离线逐行审计 0 P0 / 0 P1；
  - 独立 Agent 可零改动直接复用抽离后的共享原生对话视图组件。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 商家主理人 / 店长 | 登录并进入 AI 经营总管家与数字员工 | 作为商家，我希望一进门就看清数字员工职责、直接对总管家下达目标并在对话流内原位确认，以便减少跳转和学习成本。 | FR-02, FR-03, FR-04, FR-05 |
| US-02 | 商家主理人 / 运营 | 管理知识库、审批、门店团队、认证、订阅账本、订单与合规 | 作为商家，我希望日常管理页层级清晰、无重复说明、可用积分与异常状态一眼可见，以便高效完成经营配置与财务核对。 | FR-06, FR-07, FR-08, FR-12 |
| US-03 | 平台超级管理员 / 运维 | 日常巡检概览、模型网关与 8 大运营工作台 | 作为平台运维，我希望管理端去掉多余装饰、突出异常指标、宽表操作列永不裁切、复杂审核与版本 Diff 一眼对照，以便零失误处理高敏工单。 | FR-09, FR-10, FR-11, FR-12 |

## 3. 总体复刻交付流程

### BF-01：原型冻结 → 公共底座先行 → 双端分批复刻

**参与者与起止**：设计原型已在 960 冻结；研发先同步设计真源与 `@lingshu/ui` 共享底座，再并行或分批复刻商家端与管理端页面，最后执行门禁与双端浏览器验收。

```mermaid
flowchart LR
    A[原型冻结与 PRD 确认] --> B[升级 tokens.css / @lingshu/ui / 设计稿 v4 真源]
    B --> C[复刻商家端壳层与核心工作台]
    B --> D[复刻管理端壳层、概览与模型网关]
    C --> E[复刻商家端企业设置 6 子页与独立收银台]
    D --> F[复刻管理端 8 大运营工作台]
    E --> G[U1-U8 门禁 + web-design-guidelines + 真机浏览器验收]
    F --> G
```

**流程说明**：先底座后页面，严禁业务端私写视觉样式覆盖共享组件（BR-01、BR-02）。所有后端接口契约与权限守卫保持兼容，仅修复明确展示缺陷（如模型网关零调用成功率计算）。

## 4. 功能需求（What）

### 4.1 精装修与组件升级需求（变更/增量）

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 升级共享视觉真源与 `@lingshu/ui` | 冻结原型 [design-system.html](prototype/design-system.html) | 同步 `packages/ui/src/tokens.css`、`docs/design/lingshu-design-v4.html` 与 `/ui-preview` 画廊；修复 `Button` `variant="ai"` 禁用/加载态浅底白字对比度问题；沉淀浅色机甲头像/舞台组件、跨 Agent 公共对话视图组合组件、统一 `ComingSoonState`（含能力预告胶囊）、结构化版本对比表与活跃桶占比条，并全部登记 `registry.ts`。 | 共享组件库与设计真源完全一致，画廊可逐项验收。 | 986, 989 |
| FR-02 | 访问商家端任意登录态页面 | 租户/门店会话与权限 | 按 [merchant-shell.js](prototype/merchant-shell.js) 重构 `MerchantAppShell`：将「经营驾驶舱、内容增长、全域获客、私域客户」4 个未上线入口收敛至侧栏「即将上线」弹出菜单；保留顶栏 `Ctrl+K` 全局搜索、单多店切店（单店不额外增加选择）、通知/帮助/账号菜单、折叠侧栏悬停名称提示及企业设置二级子导航。 | 商家端侧栏聚焦已上线核心能力，窄屏与键盘导航顺畅。 | 998 |
| FR-03 | 访问商家端登录/注册/找回/邀请页 | 手机号/密码/验证码/邀请 Token | 对照 [auth.html](prototype/auth.html) 重构认证页视觉与交互：清理 4 个外观可点的未开放占位登录方式，取消“记住我”固定勾选，保留真实手机号密码与短信验证码登录及原有校验逻辑。 | 登录页零无效可点按钮，桌面/移动视口排版平衡。 | 975, 997 |
| FR-04 | 访问 `/workbench` 或接入独立 Agent | 会话列表、SSE 流、A2UI 块 | 对照 [workbench.html](prototype/workbench.html) 与 [WORKBENCH_UI.md](WORKBENCH_UI.md) 重构工作台与 A2UI 呈现：所有正文、步骤轨、引用、11 类业务卡、授权、审批与回执共用 760px 阅读列与字阶，取消卡片套卡片与额外确认弹窗；严格遵守五类动作契约与工作台零抽屉（U7/U8）；验收时以总管家与无会话栏独立 Agent 双端复用验证。 | 原生一体化 AI 对话流，独立 Agent 可直接复用公共对话视图。 | 966, 964 |
| FR-05 | 访问 `/agents` 与 `/connectors/oauth/callback` | 预设/技能/连接器接口数据 | 对照 [digital-team.html](prototype/digital-team.html)、[DIGITAL_TEAM_UI.md](DIGITAL_TEAM_UI.md) 与 [connector-detail.js](prototype/connector-detail.js) 升级数字员工（11 位浅色机甲角色、总管家首屏主视觉与可选本地协作示例）、技能库与连接器紧凑卡片、连接器授权详情抽屉及 OAuth 回调成功/失败中转页（[feedback.js](prototype/feedback.js)）。 | 员工角色一眼可辨，工具卡片紧凑有序，权限与按次雇佣状态明确。 | 968 |
| FR-06 | 访问 `/knowledge` | 知识库、文档、导入批次、Q&A、沙箱与洞察数据 | 对照 [knowledge.html](prototype/knowledge.html) 与 [KNOWLEDGE_UI.md](KNOWLEDGE_UI.md) 升级 4 Tab 工作台：紧凑书架（区分自有与已挂载行业库）、去掉重复入口、导入记录采用可收起无外框对齐列表、文档与分片详情支持页码/附图放大与原位微调、检索沙箱左右对照、洞察页指标共用时间范围。 | 资料归属清晰，导入状态与检索排查路径缩短。 | 973 |
| FR-07 | 访问 `/approvals` 与 `/reach` | 待审批记录、自动授权规则、KYB 校验状态 | `/approvals` 对照 [approvals.html](prototype/approvals.html) 升级轻量列表（空态不保留整行表头）、独立审批抽屉内改稿/复检/驳回复用原生对话单操作行；`/reach` 对照 [reach.html](prototype/reach.html) 升级直播与外呼双卡及按需企业认证门禁弹窗。 | 审批与高敏能力门禁视觉统一，无冗余表头。 | 966, 987 |
| FR-08 | 访问 `/settings/*` 与 `/cashier/:orderId` | 门店/团队/KYB/订阅积分/订单/合规数据 | 对照 `organization.html`、`verification.html`、`billing.html`、`orders.html`、`compliance.html` 与 `feedback.js#cashierPage` 逐页升级：去除门店与账本两层重复说明；订阅与账本把净可用积分置于核心视觉位并同时间轴核对构成/消耗/入账，方案/续费/升级/加油包统一居中大弹窗；收银台单渠道隐藏切换、多渠道保留倒计时、零元免选；`/settings/desktop` 本轮保持统一 `ComingSoonState`（`desktop.html` 归档为概念稿）。 | 设置各页信息密度均衡，商业支付路径清晰无干扰。 | 983, 987, 991, 992, 974, 996 |
| FR-09 | 访问管理端 `/login`、壳层与 `/overview` | 管理员会话、平台概览与最新入驻商家 | `/login` 对照 [admin-login.html](prototype/admin-login.html) 补齐正常/加载/校验失败/401 失效/受限 5 态；`AdminAppShell` 顶栏升级 `Ctrl+K` 全局命令搜索弹窗与管理员账号下拉菜单；`/overview` 对照 [admin.html](prototype/admin.html) 与 [admin-gallery.html](prototype/admin-gallery.html) 收敛未接入面板为紧凑提示条、未接入指标展示横线 `—`；10 个未上线管理端路由统一管理端 `ComingSoonState`。 | 管理端零空洞占位大面板，导航检索与退出路径完整。 | 998, 970 |
| FR-10 | 访问管理端 `/llm-gateway` | 模型渠道、资产、路由策略、试跑、调用与异步作业 | 对照 [gateway.html](prototype/gateway.html) 与 [gateway-gallery.html](prototype/gateway-gallery.html)（74 场景）升级 5 Tab 运营台：修复零调用时展示 `100%` 成功率的问题（零调用展示 `—` 或无调用空态）；统一厂商卡片「管理模型」居中弹窗、发现/挂载/批量配价弹窗、完整配价表单与全模态试跑摘要条。 | 模型网关配置流与指标展示准确无误导。 | 963, 967, 977, 978, 979 |
| FR-11 | 访问管理端 8 大运营页（`/tenants`、`/kyb`、`/billing`、`/orders`、`/kb`、`/connectors`、`/jobs`、`/compliance`） | 各模块真实管理端 API | 对照 [admin.html](prototype/admin.html) 与 [admin-ops-gallery.html](prototype/admin-ops-gallery.html)（28 场景）逐页升级：所有宽表右侧操作列强制 `sticky: 'right'` 永久可见且破坏性操作降权确认；`/compliance` 落地三层词库 Master-Detail 双栏与改写进化原文对照卡；`/billing` 落地结构化版本对比 Diff、倍率/峰谷时段提示与周期守护任务 Tab；`/tenants` 落地双账本占比条与全局手动账务校准；`/connectors` 落地 720px 结构化表单沙箱试跑（禁裸 JSON）。 | 管理端高密度表格与复杂审核/运维流体验与商家端对齐。 | 973, 974, 983, 987, 991, 992, 968, 996 |
| FR-12 | 任意页面触发空态、加载、失败、无权限、断网等边界 | 前端请求状态与路由守卫 | 对照 [feedback.js](prototype/feedback.js)（20 场景）统一双端骨架屏、首次空态、筛选无结果、局部重试、断网横幅、成功/警告/失败 Toast、高危二次确认弹窗及 403/404/服务异常/登录失效/套餐受限/认证引导页。 | 异常恢复路径原位闭环，文案去研发化且给出明确下一步。 | 999, 970 |

## 5. UI 视觉与交互（冻结原型真源）

- **总控与规范基准**：
  - 冻结交互总控台：[spec/prototype/design-system.html](prototype/design-system.html)
  - 项目视觉规范：[`.agents/skills/lingshu-ui-ux/SKILL.md`](../../../.agents/skills/lingshu-ui-ux/SKILL.md)
  - 现行公共设计稿（复刻时同步升级）：[`docs/design/lingshu-design-v4.html`](../../../docs/design/lingshu-design-v4.html)
  - 逐行可访问性与工程审计规则：[`.agents/skills/web-design-guidelines/references/command.md`](../../../.agents/skills/web-design-guidelines/references/command.md)
- **三层视觉约束**：
  - 彻底零紫色（`#1564e4`/`#1a66ff` 品牌蓝 + `#00af9a`/`#00d6b9` 青绿点缀；AI 渐变仅用于 AI 入口）；
  - 业务端（`apps/web-merchant`、`apps/web-admin`）**只写布局类**，颜色/字阶/圆角/阴影一律通过 `@lingshu/ui` 原语表达（U4），严禁出现原生 `<button>` / `<input>` / `<select>` / `<option>` / `<textarea>`；
  - 严禁在任何列表、详情、弹窗、筛选结果中仅展示内部 ID（必须以人类可读名称为主行，ID 仅作次行等宽辅助）。
- **已冻结分模块详细设计说明**：
  - 总管家任务画布：[WORKBENCH_UI.md](WORKBENCH_UI.md)
  - 数字员工与浅色机甲：[DIGITAL_TEAM_UI.md](DIGITAL_TEAM_UI.md)
  - 知识库：[KNOWLEDGE_UI.md](KNOWLEDGE_UI.md)
  - 全双端页面地图：[PAGE_PATTERNS.md](PAGE_PATTERNS.md)

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **行为不回退**：本轮仅优化 UI 与交互体验，严禁擅自删除已有路由、页签、权限校验（`ROLE_PERMISSIONS`）、套餐权益校验、KYB 门禁或后端提交行为。 | FR-01 ~ FR-12 |
| BR-02 | **工作台契约不可突破**：商家端 `/workbench` 严格沿用 5 类预置液态动作（`LOCAL_UI` / `INSPECT_NAV` / `AGENT_CONTINUE` / `DIRECT_API` / `HITL_DECISION`）与零抽屉约束（U7/U8），所有审批/授权/改写/雇佣均在对话流原位闭环。 | FR-04 |
| BR-03 | **零数据不伪造指标**：管理端系统概览未接入指标显示 `—`；模型网关调用次数为 0 时成功率展示 `—` 或空态，禁止回退为 `100%`。 | FR-09, FR-10 |
| BR-04 | **单多店自适应**：单店租户默认折叠门店切换与多余门店列，多店租户完整展示归属与切换能力。 | FR-02, FR-06, FR-08 |
| BR-05 | **桌面执行端范围冻结**：`/settings/desktop` 本轮仅展示统一 `ComingSoonState`，`desktop.html` 作为概念稿归档供后续需求承接，不纳入本轮业务逻辑开发。 | FR-08 |
| BR-06 | **去外部品牌化与零裸 ID**：代码标识符、CSS Token、注释与文案严禁出现外部产品/竞品品牌名；业务对象一律以可读名称为主展示。 | FR-01 ~ FR-12 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | 静态工程门禁全绿（无紫粉系、无业务层视觉类、无原生表单控件、新增组件全登记画廊、工作台零抽屉与 A2UI 禁直调网络）。 | `pnpm check:constraints`（U1–U5, U7, U8, T1, T2）全部通过。 |
| NFR-02 | 可访问性与键盘操作达标：全页 `focus-visible` 清晰、表单 `aria-invalid`/`role="alert"` 完整、装饰机甲 `aria-hidden` 不重复朗读、动效 ≤ 300ms 且遵循 `prefers-reduced-motion`。 | `web-design-guidelines` 离线逐行审计 0 P0 / 0 P1。 |
| NFR-03 | 响应式与高密度表格可读：桌面（1280px+）、平板（768px）、窄屏（390px）均无横向挤爆按钮；管理端宽表操作列 `sticky: 'right'` 永久可见。 | 双端多视口真机浏览器走查验收。 |
| NFR-04 | 跨端构建与类型安全：全仓零 `any`，单函数 ≤ 50 行、单文件 ≤ 300 行。 | 全仓 `typecheck`、受影响前端单测与双端 `vite build` 全部通过。 |

## 7. 范围与边界（Scope）

- **包含**：
  - `@lingshu/ui` 设计 Token、组件样式修复与增量组件沉淀（含画廊登记与 `docs/design/lingshu-design-v4.html` 同步）；
  - `apps/web-merchant` 壳层（含未上线 4 项收敛至「即将上线」菜单）、认证 4 页、总管家与公共对话视图、数字员工/技能/连接器/OAuth 回调、知识库、审批中心、直播外呼入口、企业设置 6 个已上线子页、独立收银台与通用状态页；
  - `apps/web-admin` 登录 5 态、壳层（Ctrl+K 与账号菜单）、系统概览、模型网关（含零调用成功率修复）及 8 大已上线运营页与 10 个未上线路由统一空态。
- **不包含**：
  - 后端数据库表结构迁移、新增复杂后端业务接口或计费/权限逻辑改造；
  - 商家端「经营驾驶舱、内容增长、全域获客、私域客户、桌面执行端」与管理端 10 个未上线路由的实际业务功能开发；
  - `apps/desktop-agent` 桌面客户端代码实现。
- **依赖**：
  - 现有双端 API 接口契约保持稳定；若复刻过程中发现个别字段缺失导致无法展示可读名称（如某列表只返 ID），以最小 BFF 投影补充并单列记录。

## 8. 冻结原型与研发资源索引

| 资源 ID | 类型 | 实际链接/路径 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 静态原型总控台 | [prototype/design-system.html](prototype/design-system.html) | 双端设计系统、基础控件与全量页面索引（FR-01） | 已冻结（2026-12-13） |
| RES-02 | 静态原型（商家端壳层与状态） | [prototype/merchant-shell.js](prototype/merchant-shell.js)、[prototype/feedback.js](prototype/feedback.js) | 壳层交互 + 20 项反馈/空态/独立收银台/OAuth 回调（FR-02, FR-08, FR-12） | 已冻结（2026-12-13） |
| RES-03 | 静态原型（商家端核心业务） | `auth.html`、`workbench.html`、`digital-team.html`、`knowledge.html`、`approvals.html`、`reach.html` 及对应 `*-gallery.html` | 商家端核心业务页（FR-03 ~ FR-07） | 已冻结（2026-12-13） |
| RES-04 | 静态原型（商家端设置） | `organization.html`、`verification.html`、`billing.html`、`orders.html`、`compliance.html` 及对应 `*-gallery.html` | 企业设置 6 子页与收银台（FR-08） | 已冻结（2026-12-13） |
| RES-05 | 概念稿归档 | [prototype/desktop.html](prototype/desktop.html)、[prototype/desktop-gallery.html](prototype/desktop-gallery.html) | 桌面执行端概念稿（仅归档，本轮不开发业务页，BR-05） | 概念已归档 |
| RES-06 | 静态原型（管理端） | [prototype/admin-login.html](prototype/admin-login.html)、[prototype/admin.html](prototype/admin.html)、[prototype/admin-gallery.html](prototype/admin-gallery.html)、[prototype/admin-ops-gallery.html](prototype/admin-ops-gallery.html)、[prototype/gateway.html](prototype/gateway.html)、[prototype/gateway-gallery.html](prototype/gateway-gallery.html) | 管理端登录 5 态、概览 7 场景、模型网关 74 场景、8 大运营页 28 场景（FR-09 ~ FR-11） | 已冻结（2026-12-13） |

## 9. 验收标准（Acceptance Criteria）

### AC-01：设计系统与共享组件一致且无对比度缺陷
- **关联**：FR-01, NFR-01
- **Given**：在开发环境访问管理端 `/ui-preview` 画廊并检查 `packages/ui`。
- **When**：切换 `Button`（含 `variant="ai"` 的默认/禁用/加载态）、表单、对话原语、A2UI 业务卡、占比条与版本 Diff 组件。
- **Then**：所有新增/升级组件均已在 `registry.ts` 登记，AI 按钮禁用/加载态文字清晰可读，色值/圆角/阴影/字阶与 `design-system.html` 一致且零紫粉系。
- **验证方式**：`pnpm check:constraints` 全绿 + 画廊真机浏览器人工核验。

### AC-02：商家端壳层收敛未上线入口且导航无回归
- **关联**：FR-02, BR-01, BR-04
- **Given**：分别以老板（多店）、店长（单店）角色登录商家端。
- **When**：展开/收起侧栏、悬停图标、点击「即将上线」弹出菜单、按 `Ctrl+K` 搜索并跳转、切换门店。
- **Then**：4 个未上线模块收拢在「即将上线」菜单内，点击进入统一 `ComingSoonState`；单店不展示多余切店下拉；权限受控入口按 `ROLE_PERMISSIONS` 显隐。
- **验证方式**：真机浏览器走查 + 路由与壳层单测。

### AC-03：商家端登录页清理伪可点入口
- **关联**：FR-03
- **Given**：未登录访问 `/login`。
- **When**：核对页面表单与交互控件。
- **Then**：无 4 个外观可点的未开放占位登录方式，无固定勾选“记住我”；密码与短信验证码登录均能正常完成并跳转工作台。
- **验证方式**：真机浏览器实操 + `MerchantLoginPage` 单测。

### AC-04：总管家原生对话与独立 Agent 复用
- **关联**：FR-04, BR-02
- **Given**：打开 `/workbench` 以及一个无会话栏的独立 Agent 试跑/复现视图。
- **When**：验证首屏建议、流式回复、竖向步骤轨、11 类 A2UI 业务卡原位确认/驳回、失败重试与只读归档态。
- **Then**：正文、步骤、成果与决策共用 760px 阅读列，无卡片套卡片、无额外抽屉或成功弹窗；独立 Agent 直接复用同一共享对话视图无需重写 UI。
- **验证方式**：`pnpm check:constraints`（U7/U8）+ 组件单测 + 真机浏览器验收。

### AC-05：数字员工、知识库、审批与直播外呼精装修达标
- **关联**：FR-05, FR-06, FR-07
- **Given**：依次访问 `/agents`、`/knowledge`、`/approvals`、`/reach`。
- **When**：核对机甲角色造型与协作示例、紧凑技能/连接器卡与 OAuth 回调态、知识库无外框导入记录与分片微调、审批空态无整行表头、直播外呼 KYB 门禁弹窗。
- **Then**：全部视觉层级与交互细节与冻结原型一致，既有提交/授权/权限逻辑零回归。
- **验证方式**：双视口（1280px / 390px）真机浏览器走查。

### AC-06：商家端企业设置 6 子页、独立收银台与桌面端范围边界
- **关联**：FR-08, BR-05
- **Given**：依次访问 `/settings/{stores,team,kyb,billing,orders,compliance,desktop}` 与 `/cashier/:orderId`。
- **When**：核对各页去重复说明、可用积分前置、居中大弹窗选套餐、单/多渠道收银台与 `/settings/desktop`。
- **Then**：6 个已上线设置页与独立收银台对齐冻结原型；`/settings/desktop` 展示统一 `ComingSoonState`（不开发业务表单）。
- **验证方式**：真机浏览器走查 + 现有计费/订单/认证前端单测全绿。

### AC-07：管理端登录 5 态、壳层与系统概览去空洞化
- **关联**：FR-09, BR-03
- **Given**：访问管理端 `/login`（含 401 回跳）、登录后查看顶栏与 `/overview`，并点击任意未上线侧栏项。
- **When**：测试密码错误提示、`Ctrl+K` 快速跳转、账号下拉退出、概览未接入指标显示。
- **Then**：登录 5 态清晰；概览未接入指标显示 `—` 且无占满首屏的空洞占位面板；10 个未上线路由展示统一管理端 `ComingSoonState`。
- **验证方式**：真机浏览器走查。

### AC-08：模型网关零调用准确率修复与全流程对齐
- **关联**：FR-10, BR-03
- **Given**：访问管理端 `/llm-gateway`（覆盖无调用与有调用两种数据态）。
- **When**：检查运行大盘成功率、厂商卡片「管理模型」弹窗、发现/挂载/批量配价与全模态试跑。
- **Then**：零调用时不展示 `100%` 成功率（展示 `—` 或空态）；其余 5 Tab 布局与交互对齐 `gateway.html` 冻结原型。
- **验证方式**：真机浏览器走查 + 模型网关前端单测。

### AC-09：管理端 8 大运营页深化与宽表右侧操作列防裁切
- **关联**：FR-11, NFR-03
- **Given**：在 1280px 常规屏与 768px 窄屏访问 `/tenants`、`/kyb`、`/billing`、`/orders`、`/kb`、`/connectors`、`/jobs`、`/compliance`。
- **When**：横向滚动宽表、打开合规三层词库双栏与改写对照卡、打开计费版本 Diff、打开租户算力积分双账本、打开连接器 720px 结构化表单沙箱试跑。
- **Then**：宽表右侧操作列 `sticky: 'right'` 始终可见不裁切；所有深化交互对齐 `admin-ops-gallery.html` 且零裸 JSON、零裸 ID。
- **验证方式**：真机浏览器多视口走查 + 现有管理端单测全绿。

### AC-10：工程门禁、类型构建与可访问性逐行审计零阻断
- **关联**：NFR-01, NFR-02, NFR-04
- **Given**：全量复刻代码合入前。
- **When**：执行 `pnpm check:constraints`、受影响包 `typecheck`、前端单测、双端 `vite build` 及 `web-design-guidelines` 离线逐行审计。
- **Then**：静态门禁、类型、单测与生产构建 100% 通过，`web-design-guidelines` 离线逐行审计 P0/P1 为 0。
- **验证方式**：自动化命令输出 + 审计报告。

## 待确认事项

无（三项范围边界已于 2026-12-13 全部确认并冻结）。

## 变更记录

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-13 | 补齐缺省页/状态、管理端登录 5 态与顶栏、管理端 8 大运营页深化及 28 场景画廊，冻结全套原型并生成正式 PRD | 全文（FR-01 ~ FR-12、AC-01 ~ AC-10） |
