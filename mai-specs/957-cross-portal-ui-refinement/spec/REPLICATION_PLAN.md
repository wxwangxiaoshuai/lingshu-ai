# Feature 957 双端原型逐页 1:1 复刻执行计划

> 适用范围：Feature 957（`apps/web-merchant`、`apps/web-admin`、`packages/ui`）
> 原型真源目录：`mai-specs/957-cross-portal-ui-refinement/spec/prototype/`
> 执行方式：**每次只执行 1 页（1 Page = 1 独立轮次 + 1 次浏览器实机验收）**，严禁跨页批量敷衍。

---

## 执行铁律（每页必须遵守）

1. **先读原型全量源码，再看现有代码**：完整阅读本页对应的 `.html` / `.css` / `.js` / `*-gallery.html`，列出「原型 vs 现状」的逐项差距清单（DOM 结构、尺寸比例、色板与渐变、动效、交互状态、空态/错误态、窄屏断点）。
2. **1:1 原样复刻，禁止脑补简配**：
   - 原型里的 Canvas/SVG 图形、CSS 动画、微交互、间距与信息层级必须原样移植；
   - 色值全部收口至 `packages/ui/src/tokens.css`（满足 `U1-hex` 零硬编码门禁），业务层 `apps/*` 仅写布局类与 `@lingshu/ui` 语义组件（满足 `U4`）；
   - **严禁破坏既有业务 API、权限守卫（`ROLE_PERMISSIONS`）、路由契约与状态机**。
3. **改完 `@lingshu/ui` 必先重新 build**：只要改动了 `packages/ui/src/*`，必须执行 `pnpm --filter @lingshu/ui build`，否则前端开发服务器会继续加载旧版 `dist/`。
4. **必过门禁与测试**：
   - `pnpm check:constraints`
   - 对应包的 `typecheck` 与 `test`
5. **必做浏览器实机对照验收**：在浏览器中打开目标路由（桌面 `1280×800` + 窄屏断点），对照原型检查视觉、动效、交互与控制台 0 报错；用户确认本页过关后，将本页状态改为 `[x]` 再进入下一页。

---

## 总进度看板

| 序号 | 状态 | 模块 / 页面 | 端别 | 原型真源 |
|---|---|---|---|---|
| **Page 01** | `[x]` | 身份入口 4 页 + 11 角色 Canvas 动态机甲引擎 | 商家端 + UI | `auth.html` · `auth-gallery.html` · `team-art.js` |
| **Page 02** | `[x]` | 商家端壳层 + 通用反馈/空态/即将上线 | 商家端 + UI | `merchant-shell.css/js` · `feedback.css/js` |
| **Page 03** | `[ ]` | AI 经营总管家工作台（首屏 + 对话流 + 11 类 A2UI） | 商家端 + UI | `workbench.html` · `chat.css/js` · `chat-blocks.js` |
| **Page 04** | `[ ]` | 数字员工 · 技能库 · 连接器（含协作舞台与 OAuth） | 商家端 + UI | `digital-team.html` · `connector-detail.css/js` |
| **Page 05** | `[ ]` | 知识库 4 Tab（书架 / 导入 / 分片 / 沙箱 / 洞察） | 商家端 | `knowledge.html` · `knowledge-gallery.html` |
| **Page 06** | `[ ]` | 审批中心 + 直播与外呼 | 商家端 | `approvals.html` · `approvals-gallery.html` · `reach.html` |
| **Page 07** | `[ ]` | 企业设置 · 门店与团队 + 企业认证 | 商家端 | `organization.html` · `organization-gallery.html` · `verification.html` · `verification-gallery.html` |
| **Page 08** | `[ ]` | 企业设置 · 订阅与账本 + 订单/收银台 + 合规与词库 + 桌面端边界 | 商家端 | `billing.html` · `orders.html` · `compliance.html` · `desktop.html`（概念稿边界） |
| **Page 09** | `[ ]` | 管理端登录 5 态 + 壳层 + 系统概览 | 管理端 + UI | `admin-login.html` · `admin.html` · `admin-gallery.html` |
| **Page 10** | `[ ]` | 管理端模型网关 5 Tab | 管理端 | `gateway.html` · `gateway-gallery.html` · `gateway-pricing.js` · `gateway-events.js` |
| **Page 11** | `[ ]` | 管理端商业与租户域（租户 / 企业认证 / 订阅计费 / 订单退款） | 管理端 | `admin.html#tenants,kyb,billing,orders` · `admin-ops.css/js` · `admin-ops-gallery.html` |
| **Page 12** | `[ ]` | 管理端平台能力与治理域（知识库 / 连接器 / 队列 / 合规） | 管理端 | `admin.html#kb,connectors,jobs,compliance` · `admin-ops.css/js` · `admin-ops-gallery.html` |

---

## 逐页复刻与验收明细

### Page 01 · `[x]` 商家端身份入口 + 11 角色 Canvas 动态机甲引擎（已完成）
- **原型真源**：`spec/prototype/auth.html`、`spec/prototype/auth-gallery.html`、`spec/prototype/team-art.js`
- **目标源码**：
  - `packages/ui/src/tokens.css`
  - `packages/ui/src/ai/mecha-canvas.ts`、`packages/ui/src/ai/agent-mecha-avatar.tsx`
  - `packages/ui/src/auth/auth-team-stage.tsx`、`packages/ui/src/auth/auth-scene.css`、`packages/ui/src/auth/auth-layout.tsx`
  - `apps/web-merchant/src/pages/MerchantLoginPage.tsx`、`MerchantRegisterPage.tsx`、`MerchantForgotPasswordPage.tsx`、`InviteJoinPage.tsx`
- **核查要点**：480×480 Canvas 3D 珠光机甲 + 每 5.4s 自然眨眼；52% 主机甲浮摆；3 条连线脉冲；3 张搭档卡 40×40 半身 SVG + 9s 轮亮；右侧纯白极简表单（无多余锁图标、`▸ 其他登录方式`、注册/找回/邀请 4 页对齐）。

---

### Page 02 · `[x]` 商家端壳层 + 通用反馈/空态/即将上线
- **原型真源**：`spec/prototype/merchant-shell.css`、`spec/prototype/merchant-shell.js`、`spec/prototype/feedback.css`、`spec/prototype/feedback.js`
- **目标源码**：
  - `packages/ui/src/shell/shell-frame.tsx`、`topbar.tsx`、`sidebar-shell.tsx`、`nav-list.tsx`、`app-shell.tsx`
  - `packages/ui/src/state-views.tsx`、`packages/ui/src/overlays.tsx`
  - `apps/web-merchant/src/layout/MerchantAppShell.tsx`、`merchant-nav.ts`、`StoreSwitcher.tsx`、`UserMenu.tsx`、`PlanLedgerSummaryCard.tsx`
- **1:1 对齐核查点**：
  1. 外层蓝青渐变底板 + 纯白圆角画布（`border-radius: 15px`）+ `58px` 顶栏 + `194px` / 折叠 `78px` 侧栏；
  2. 侧栏分组（工作台 / 经营工具 / 沉底设置）与「即将上线」弹出菜单（收敛经营驾驶舱、内容增长、全域获客、私域客户 4 项），折叠态 hover 提示与 Popover 定位准确；
  3. 顶栏全局搜索（`Ctrl K` / 窄屏收拢图标）、门店切换（单店只读、多店可切+跳转门店管理）、消息通知空态弹层、帮助弹层、账号弹层（头像 + 蓝青积分套餐卡 + 关于 + 退出）；
  4. 20 场景通用状态（骨架屏、空态、错误页、ComingSoon、Toast、Banner、确认框）文案去研发化且恢复路径完整。
- **实机验收**：登录后检查 `/workbench`、`/dashboard`（即将上线）、侧栏展开/折叠、`Ctrl K` 搜索、门店切换、通知/帮助/账号弹层、窄屏 `≤ 1000px` 与 `≤ 600px` 抽屉。

---

### Page 03 · `[ ]` AI 经营总管家工作台（首屏 + 对话流 + 11 类 A2UI）
- **原型真源**：`spec/prototype/workbench.html`、`spec/prototype/chat.css`、`spec/prototype/chat.js`、`spec/prototype/chat-blocks.js`、`spec/WORKBENCH_UI.md`
- **目标源码**：
  - `packages/ui/src/ai/agent-conversation-canvas.tsx`、`workbench-primitives.tsx`、`a2ui-business-cards.tsx`、`hitl-approval-card.tsx`、`compliance-rewrite-card.tsx`、`connector-auth-card.tsx`、`step-rail.tsx`
  - `apps/web-merchant/src/pages/WorkbenchPage.tsx`、`pages/workbench/*`
- **1:1 对齐核查点**：
  1. 首屏空态：三机甲对视队形（总管家居中带眨眼）+ 问候语 + 居中输入区 + 3 张横向紧凑任务启动卡（点击仅填入草稿，不自动发送）；
  2. 左侧 202px 历史会话轨道（新建、搜索、选中态、运行中/待审批/未读点、窄屏隐藏与顶栏历史按钮呼出）；
  3. 760px 居中阅读列：用户浅蓝渐变气泡（右对齐 + 悬停复制/重发）、AI 回复 33px Canvas 机甲头像 + Markdown 排版（引用/表格/代码块/流式光标）；
  4. 11 类 A2UI 业务块原生一体化：无卡片套卡片、无重复标题、操作行收口在块末行（28px 紧凑按钮、触屏 ≥ 44px 命中区）、点击后原位切回执态（禁成功 Modal）、工作台零抽屉（U7/U8）。
- **实机验收**：`/workbench` 空态、发送消息流式态、步骤轨折叠/展开、A2UI 审批/改稿/授权/雇佣原位交互、归档只读态、`/ui-preview` 独立 Agent 无会话栏复用态。

---

### Page 04 · `[ ]` 数字员工 · 技能库 · 连接器（含协作舞台与 OAuth）
- **原型真源**：`spec/prototype/digital-team.html`、`spec/prototype/connector-detail.css`、`spec/prototype/connector-detail.js`、`spec/DIGITAL_TEAM_UI.md`
- **目标源码**：
  - `packages/ui/src/ai/agent-collab-stage.tsx`、`agent-mecha-avatar.tsx`
  - `apps/web-merchant/src/pages/agents/AgentsWorkspacePage.tsx`、`AgentsPresetsTab.tsx`、`SkillsLibraryTab.tsx`、`ConnectorsTab.tsx`、`ConnectorDetailDrawer.tsx`、`ConnectorToolsSection.tsx`、`ConnectorOAuthCallbackPage.tsx`
- **1:1 对齐核查点**：
  1. 首屏总管家主视觉（桌面约 234px，左文右图，右图三机甲 480×480 Canvas，日常静止）；
  2. 「看协作示例」本地 4 步状态机（分工 → 撰写 → 审校 → 汇总：文件移交位移 280ms、当前角色轻抬 6px、支持暂停/手选/Esc/减少动效，绝不发请求）；
  3. 团队卡阵：3 列（宽屏）/ 2 列（中窄屏），64px+ Canvas 机甲头像、两行职责、底部按钮对齐、套餐/按次雇佣状态清晰；
  4. 技能库与连接器：紧凑 1–4 列自适应卡片，技能标明产物/来源/缺失连接器依赖，连接器区分系统状态与个人/团队可见范围；连接器详情抽屉与 OAuth 回调成功/失败页对齐原型。
- **实机验收**：`/agents` 3 个 Tab 切换、协作示例全流程交互、连接器详情抽屉、390px / 740px / 1280px 三视口。

---

### Page 05 · `[ ]` 知识库 4 Tab（书架 / 导入 / 分片 / 沙箱 / 洞察）
- **原型真源**：`spec/prototype/knowledge.html`、`spec/prototype/knowledge-gallery.html`、`spec/KNOWLEDGE_UI.md`
- **目标源码**：
  - `apps/web-merchant/src/pages/knowledge/MerchantKnowledgePage.tsx`、`components/MerchantKbLibrary.tsx`、`KbDocsPanel.tsx`、`KbQaPanel.tsx`、`KbChunksDrawer.tsx`、`KbSandboxTab.tsx`、`KbAnalyticsTab.tsx`
- **1:1 对齐核查点**：
  1. 紧凑书架严格分「自有知识库」与「已挂载行业库」，无重复创建按钮，单店隐藏冗余门店标签；
  2. 文档列表标题与来源/页数/版本/更新时间共列，状态与操作靠右；标准问答导入批次与拆分列表分离；
  3. 分片详情抽屉支持页码定位、附图放大预览、原位微调与参与检索开关；
  4. 检索沙箱左右双栏对照（窄屏上下）；洞察页统一顶部时间范围筛选，高频零命中支持「转为标准问答」。
- **实机验收**：`/knowledge` 4 个 Tab 全流程 + 分片抽屉 + 检索沙箱命中/未命中态。

---

### Page 06 · `[ ]` 审批中心 + 直播与外呼
- **原型真源**：`spec/prototype/approvals.html`、`spec/prototype/approvals-gallery.html`、`spec/prototype/reach.html`
- **目标源码**：
  - `apps/web-merchant/src/pages/approvals/ApprovalsPage.tsx`、`ApprovalsTableSection.tsx`、`ApprovalDetailDrawer.tsx`
  - `apps/web-merchant/src/pages/ReachEntryPage.tsx`、`components/KybGateDrawer.tsx`
- **1:1 对齐核查点**：
  1. 审批列表无数据时直接展示 `EmptyState`，不留空表头；临期倒计时高亮、操作列 `sticky: 'right'`；
  2. 审批详情抽屉内原文/改稿/复检/驳回对齐单操作行节奏，保留全部权限与状态流转；
  3. 直播与外呼页：顶部认证状态条 + 双 3D 机甲能力卡（`voice_outbound` / `live_host`）+ 未认证原位弹出 KYB 门禁引导。
- **实机验收**：`/approvals` 空态/有数据/详情抽屉；`/reach` 已认证/未认证门禁弹窗。

---

### Page 07 · `[ ]` 企业设置 · 门店与团队 + 企业认证
- **原型真源**：`spec/prototype/organization.html`、`spec/prototype/organization-gallery.html`、`spec/prototype/verification.html`、`spec/prototype/verification-gallery.html`
- **目标源码**：
  - `apps/web-merchant/src/pages/SettingsLayout.tsx`、`StoresSettingsPage.tsx`、`TeamSettingsPage.tsx`
  - `apps/web-merchant/src/pages/kyb/MerchantKybPage.tsx`、`KybWizard.tsx`、`KybAutoFlow.tsx`、`KybFaceStep.tsx`
- **1:1 对齐核查点**：
  1. 设置顶栏子导航与 `h1 + small` 单行标题说明对齐 `merchant-shell.css`，消除页头与卡片内两层重复说明；
  2. 门店管理与团队成员：单店折叠冗余门店列，列表行间距与操作菜单降权一致；
  3. 企业认证：步骤进度条清晰、驳回原因顶部突出展示、营业执照/法人证照预览与核身引导对齐 `verification.html`。
- **实机验收**：`/settings/stores`、`/settings/team`、`/settings/kyb`（含草稿/审核中/驳回/已通过态）。

---

### Page 08 · `[ ]` 企业设置 · 订阅与账本 + 订单/收银台 + 合规与词库 + 桌面端边界
- **原型真源**：`spec/prototype/billing.html`、`billing-gallery.html`、`orders.html`、`orders-gallery.html`、`compliance.html`、`compliance-gallery.html`、`feedback.js`（`cashierPage`）
- **目标源码**：
  - `apps/web-merchant/src/pages/billing/*`、`apps/web-merchant/src/pages/orders/*`、`apps/web-merchant/src/pages/compliance/*`
  - `apps/web-merchant/src/pages/SettingsDesktopPage.tsx`（确认冻结边界：保留概念原型或切回 `ComingSoonState` 需按最新决策核实）
- **1:1 对齐核查点**：
  1. 订阅与账本：首屏突出「净可用积分」核心指标 + `CreditBucketRatioBar` 多桶占比条，升级/续费/加油包弹窗层次清晰；
  2. 订单与账单 + 独立收银台：金额等宽右对齐、退款明细清晰、单渠道隐藏切换器、零元单免选渠道；
  3. 合规与词库：词库管理、触达策略与实时检测高亮对照对齐 `compliance.html`。
- **实机验收**：`/settings/billing`、`/settings/orders`、独立收银台、`/settings/compliance`、`/settings/desktop`。

---

### Page 09 · `[ ]` 管理端登录 5 态 + 壳层 + 系统概览
- **原型真源**：`spec/prototype/admin-login.html`、`spec/prototype/admin.html`、`spec/prototype/admin-gallery.html`
- **目标源码**：
  - `apps/web-admin/src/pages/AdminLoginPage.tsx`
  - `apps/web-admin/src/layout/AdminAppShell.tsx`、`AdminUserMenu.tsx`
  - `apps/web-admin/src/pages/OverviewPage.tsx`
- **1:1 对齐核查点**：
  1. 登录页：居中 420px 半透明白卡 + 轻光斑背景，无多余锁图标，5 态完整（正常 / 提交中 / 校验失败 / 401 回跳 / 锁定禁用）；
  2. 壳层：清爽低装饰控制台底板、`Ctrl K` 全局搜索、管理员账号菜单、10 个未上线路由统一管理端风格 `ComingSoonState`（无网格与紫色/AI 渐变）；
  3. 系统概览：合并待办+4 联 KPI 单面板，未接入指标显示 `—`（严禁假数据或大块空洞占位卡），下方展示「最新入驻商家」可读名称表。
- **实机验收**：管理端 `/login`（含 `?reason=expired`）、`/overview`、侧栏折叠与 `Ctrl K`。

---

### Page 10 · `[ ]` 管理端模型网关 5 Tab
- **原型真源**：`spec/prototype/gateway.html`、`spec/prototype/gateway-gallery.html`、`spec/prototype/gateway-pricing.js`、`spec/prototype/gateway-events.js`
- **目标源码**：
  - `apps/web-admin/src/pages/llm-gateway/*`（`OverviewTab.tsx`、`ProvidersAndModelsTab.tsx`、`RoutingProfilesTab.tsx`、`ModelPlaygroundDrawer.tsx`、`InvocationsTab.tsx`、`AsyncJobsTab.tsx`、`gateway-formatters.ts`）
- **1:1 对齐核查点**：
  1. 运行大盘：零调用时成功率/故障切换率/P95 延迟统一展示 `—`，杜绝虚假 `100.00%`；
  2. 厂商与模型：厂商卡「管理模型」弹窗、模型发现/挂载与批量配价弹窗对齐 `gateway-pricing.js`；
  3. 路由策略、全模态试跑摘要条、调用明细与异步任务宽表 `sticky: 'right'` 操作列固定不遮挡。
- **实机验收**：`/llm-gateway` 5 个 Tab 逐一切换、弹窗与宽表横向滚动检查。

---

### Page 11 · `[ ]` 管理端商业与租户域（租户 / 企业认证 / 订阅计费 / 订单退款）
- **原型真源**：`spec/prototype/admin.html`（`#tenants`、`#kyb`、`#billing`、`#orders`）、`spec/prototype/admin-ops.css`、`spec/prototype/admin-ops.js`、`spec/prototype/admin-ops-gallery.html`
- **目标源码**：
  - `apps/web-admin/src/pages/TenantsPage.tsx`、`pages/tenants/*`、`pages/credits/*`
  - `apps/web-admin/src/pages/kyb/*`
  - `apps/web-admin/src/pages/billing/*`
  - `apps/web-admin/src/pages/orders/*`
- **1:1 对齐核查点**：
  1. 租户管理：详情内嵌 `CreditBucketRatioBar` 双账本占比条 + 手动账务校准入口，主行可读名称（禁裸 ID），操作列 `sticky: 'right'`；
  2. 企业认证：列表异常高亮；详情页 `SplitCompareLayout` 证照原件与申报资料左右对照（窄屏上下）；
  3. 订阅计费：`AdminVersionHistoryDrawer` 使用 `VersionDiffTable` 结构化前后 Diff 替换裸 `JSON.stringify`；计价规则清晰标明倍率/峰谷时段；
  4. 订单退款：异常订单快捷筛选、按支付流水精准退款、未支付改价影响说明、快照折叠区结构化键值展示。
- **实机验收**：`/tenants`、`/kyb`（含详情）、`/billing`（含版本历史）、`/orders`（含详情/退款）。

---

### Page 12 · `[ ]` 管理端平台能力与治理域（知识库 / 连接器 / 队列 / 合规）
- **原型真源**：`spec/prototype/admin.html`（`#kb`、`#connectors`、`#jobs`、`#compliance`）、`spec/prototype/admin-ops.css`、`spec/prototype/admin-ops.js`、`spec/prototype/admin-ops-gallery.html`
- **目标源码**：
  - `apps/web-admin/src/pages/kb/*`
  - `apps/web-admin/src/pages/connectors/*`
  - `apps/web-admin/src/pages/jobs/*`
  - `apps/web-admin/src/pages/compliance/*`
- **1:1 对齐核查点**：
  1. 知识库：官方行业库与跨租户脱敏运维分 Tab，支持重建索引与清晰状态反馈；
  2. 插件与连接器：`ConnectorSandboxDrawer` 720px 结构化表单沙箱试跑，紧急暂停二次确认；
  3. 任务与队列：队列观测卡 + 暂停/恢复、定时守护任务、死信队列（DLQ）批量重放确认、详情抽屉顶部摘要清晰；
  4. 合规与风控：三层词库 `MasterDetailLayout` 双栏 + 改写进化 `SplitCompareLayout` 原文与建议对照审批卡。
- **实机验收**：`/kb`、`/connectors`、`/jobs`、`/compliance` 全部 Tab 与抽屉实机走查 + 全仓 `pnpm check:constraints` 最终收口。

---

## 单页派发指令模板

以后每次只推进 1 页，直接复制发送即可：

> 执行 957 复刻计划 **Page XX**（见 `mai-specs/957-cross-portal-ui-refinement/spec/REPLICATION_PLAN.md`）：
> 1. 先完整阅读该页对应的 `spec/prototype/` 原型源码，列出「原型 vs 现状」的逐项差距清单；
> 2. 1:1 复刻视觉、布局、动效与交互（不改业务 API/权限），改动 `@lingshu/ui` 后必跑 `pnpm --filter @lingshu/ui build`；
> 3. 跑完 `pnpm check:constraints` 与对应单测，并用浏览器打开实际页面对照原型实机验收；
> 4. 本页验收通过后再更新 `REPLICATION_PLAN.md` 勾选状态，**不要擅自跳到下一页**。
