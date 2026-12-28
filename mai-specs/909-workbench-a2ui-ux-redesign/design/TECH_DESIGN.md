# 经营总管家工作台与全量 48 场景 A2UI 体验与视觉全面重构 技术方案

> Feature：909 | 有效需求来源：[PRD.md](../spec/PRD.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 状态：待评审

[返回需求简报](../BRIEF.md)

## 需求依据与验收

本方案完整承接 [PRD.md](../spec/PRD.md) 的 `FR-01` ~ `FR-13`、`BR-01` ~ `BR-06`、`NFR-01` 与 `AC-01` ~ `AC-06`。目标是在**零新建物理表、零破坏既有后端写接口契约、严守 A2UI 五类动作与门禁 U1–U8**的前提下，交付面向中小企业的极简直觉交互与 V4 高质感视觉升级。

## 1. 方案概述

### 1.1 设计目标与复用原则
- **零造轮子复用**：
  - `wecom_group_code_confirm` 活码海报直接复用现有 `ScrmQrPosterModal`（`apps/web-merchant/src/pages/scrm/ScrmQrPosterModal.tsx`），在工作台居中 Modal 闭环；
  - `viral_draft_card` 分镜微调与预览直接复用现有 `ViralStoryboardModal`（`apps/web-merchant/src/pages/viral/ViralStoryboardModal.tsx`），不再 `navigate('/viral')` 跳离工作台；
  - `credit_insufficient` 充值后续跑复用现有 `creditApi`（余额查询）+ `DIRECT_API('billing.check_credits')` → 足够后衔接 `AGENT_CONTINUE`；
  - `+` 菜单「从素材库挑选」复用现有 `/api/v1/merchant/assets` 列表接口 + `@lingshu/ui` `Modal` 轻选图弹窗；
  - 顶栏「管家播报」升级居中 `size="lg"` 双栏大弹窗，右侧直接复用现有 `ProactiveBriefCard` 完整展示。
- **V4 视觉美化铁律（杜绝 Demo 感）**：
  - 严格对齐 `docs/design/lingshu-design-v4.html`（灵动版 + 明亮科技蓝 `--brand: #0073EB`、`--action: #0065CE`、纯白画布、1px `outline`/`hairline` 描边、16px 卡片圆角、零紫色、零原生 HTML 表单控件、零工作台抽屉）；
  - 底部操作栏在 `business-surfaces.css` 与各卡片组件层面统一消除灰黑无框 `ghost` 按钮：次级动作采用 `secondary`（轻描边）或 `link`（品牌蓝文字 + 14px 图标），主按钮全卡唯一 `primary` 且居最右，高危放弃/删除统一 `danger-outline`；
  - 通过 `business-surfaces.css` 统一精修首屏 3 步起步条、4 目标轻胶囊标签、输入框回填蓝色微光呼吸环、微信式素材勾选卡片、空态单层留白与过程卡平滑折叠动画。

### 1.2 整体架构与分层边界

```text
packages/shared/src/
  ├── a2ui-actions.ts          # 新增 DIRECT_API 白名单键 'billing.check_credits'
  └── a2ui-catalog.ts / labels # 统一中文标签口径（去 L2/L3、能量点、桌面端等黑话）

packages/ui/src/ai/
  ├── business-surfaces.css    # V4 视觉精修：底部按钮层级、起步条、目标标签、微信式选图、单层空态、过程卡收起动效
  ├── a2ui-basic-primitives.tsx # Table 白底表头 + Card 去除双层套框阴影
  ├── a2ui-business-cards.tsx  # 补齐 map_lead_radar 的 AGENT_CONTINUE；credit_insufficient 充值续跑；step_rail/temp_hire/content_preview 精修
  ├── liquid-action-button.tsx # 扩展 LiquidActionHostAdapter.collapseProcessCards 供单轮结果优先自动收起过程卡
  ├── workbench-home.tsx       # 首屏 3 步极简起步条 + 4 目标轻胶囊标签 + 行业自适应场景卡 + 前置轻标
  ├── workbench-liquid-menus.tsx # + 菜单新增「从素材库挑选」第 2 项；输入工具文案口语化
  └── 全部 48 张业务卡片源码     # 按 6 个业务组系统收口文案、按钮秩序、交互折叠、安心提示与 Bug 修复

apps/web-merchant/src/pages/
  ├── WorkbenchPage.tsx        # 顶栏可见范围改可点击切换；管家播报改居中大弹窗；接通 ScrmQrPosterModal / ViralStoryboardModal / 素材挑选弹窗；billing.check_credits 处理器
  └── workbench/
      ├── workbench-rules.ts   # 彻底移除理发店硬编码，建立 4 目标 × 行业自适应场景卡目录与通用兜底
      ├── WorkbenchEmptyCanvas.tsx  # 接入 3 步起步条（本地持久化可关闭）+ 4 目标场景卡
      ├── WorkbenchComposer.tsx     # 接入回填高亮微光、+ 菜单素材库回调、上方状态条单条高优仲裁防叠罗汉
      ├── WorkbenchMessageFeed.tsx  # 单轮存在最终结果/审批卡时，自动向过程卡传递 collapseProcessCards=true
      ├── ProactiveBroadcastView.tsx # 居中大弹窗左列表 + 右完整 ProactiveBriefCard（窄屏原地展开）
      └── AiPreferenceModal.tsx     # Tokens 改「管家记忆容量 XX%」；按 Tab 如实对齐底部提示与大白话说明
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐方案及理由 | 代价与备选 | 状态 |
|---|---|---|---|
| D1：`credit_insufficient` 充值续跑 | 新增白名单 `DIRECT_API('billing.check_credits')` 调用现有 `creditApi` 查最新余额，余额满足则触发 `AGENT_CONTINUE` 续跑；不足则原地更新余额并提示还差多少积分 | 备选：直接点按钮发消息续聊（会造成未充够时二次撞 402）。推荐方案零新增后端表/路由且体验闭环 | 已确认 |
| D2：工作台内嵌弹窗复用 | 直接挂载 `ScrmQrPosterModal` 与 `ViralStoryboardModal`（按需懒加载数据），避免跳出 `/workbench` 打断心流 | 备选：新写精简弹窗（会造成双份维护）。复用已有高质量组件维护成本最低 | 已确认 |
| D3：单轮结果优先自动折叠过程卡 | 在 `WorkbenchMessageFeed` 按单轮 `timeline` 计算是否存在终态结果卡/审批卡，透传 `adapter.collapseProcessCards` 给 `step_rail`/`plan_board`/`delegation_task_graph` 作为默认折叠初值（用户手动点开后尊重局部 state） | 备选：隐藏过程卡（会让想看过程的用户找不到）。默认折叠单行最平衡 | 已确认 |
| D4：重型卡片次级操作收纳 | `public_content_intel_card` 与 `comment_lead_radar` 使用 `@lingshu/ui` 现成 `DropdownMenu` 收纳每行次级操作为 `···` 图标按钮，零造轮子、完整支持键盘导航与焦点管理 | 备选：自定义 popover（无障碍风险高）。复用 Radix `DropdownMenu` 最稳 | 已确认 |

## 2. 分模块详细设计

### 2.1 共享契约（`packages/shared`）
1. `packages/shared/src/a2ui-actions.ts`：在 `A2UI_DIRECT_API_KEYS` 新增 `'billing.check_credits'`。
2. `packages/shared/src/a2ui-catalog.ts` & `packages/shared/src/agent-labels.ts`：核查供前端直显的中文枚举（如 `HITL_LEVEL_LABELS`），确保不再直出 `L2`/`L3` 研发编号。

### 2.2 工作台首屏、输入坞与主心流（`apps/web-merchant` + `packages/ui`）
1. **3 步极简起步条（`WorkbenchOnboardingStrip` in `packages/ui/src/ai/workbench-home.tsx`）**：
   - 展示条件：未手动关闭（`localStorage` 按 `tenantId:userId` 记录）且（未完善经营画像 或 会话列表为空）；
   - 3 步结构：①「1 分钟认识你的店」（已填画像亮绿勾）②「0 配置试一次真本事」（已有历史会话亮绿勾）③「按需连上企微/电脑助手」（已连任一亮绿勾或点跳过）；右侧提供轻巧「收起」按钮；
   - 点击第 1 步回填“帮我梳理门店经营画像…”；点击第 2 步高亮下方「做体检 / 写内容」零配置卡；点击第 3 步跳转 `/settings/desktop` 或打开引导。
2. **4 大经营目标 × 行业自适应场景卡（`workbench-rules.ts`）**：
   - 定义 4 个目标 Tab：`leads`（找新客）/ `content`（写内容）/ `retention`（管老客）/ `audit`（做体检）；
   - 按 `role` 设定默认选中 Tab（老板默认 `audit`/找新客、店长默认 `retention`、运营默认 `content`）；
   - 按 `tenant.industry`（餐饮/美业/零售/教培/医美/本地服务/B2B 批发等）动态填充自然行业词，未填行业时使用零行业假设的通用经营话术；
   - 每张卡带轻预期标识（如 `可直接体验` / `需连电脑助手` / `需连企微`）；点击后统一回填输入框、聚焦末尾，并触发 `WorkbenchComposer` 输入胶囊 500ms 品牌蓝微光脉冲（`data-prefill-flash="true"`）。
3. **底部输入坞与状态槽仲裁（`WorkbenchComposer.tsx` + `workbench-liquid-menus.tsx`）**：
   - `WorkbenchPlusCascadeMenu` 增加可选回调 `onOpenAssetLibrary?: () => void`，渲染第 2 项「从素材库挑选」（副标题「选用已存实拍图与海报」）；点击打开工作台居中素材挑选 Modal（查询 `/api/v1/merchant/assets?limit=24`，点选素材后将可读素材名称与编号以清晰上下文插入草稿，零破环既有 `sendMessage` 契约）；
   - 输入框上方状态槽严格按优先级仲裁，同一时刻最多展示 1 条高优条（断线重连 > 离屏待审批 > 冻结/只读/积分不足 > 排队/运行控制）。
4. **顶栏与核心弹窗（`WorkbenchPage.tsx`、`ProactiveBroadcastView.tsx`、`AiPreferenceModal.tsx`）**：
   - 顶栏可见范围改为 `DropdownMenu` 可点击轻按钮（仅当当前会话有写权限时可切换，否则展示只读徽章）；
   - 「管家播报」Modal 改为 `size="lg"`：`ProactiveBroadcastView` 在 `embedded` 模式下采用 `grid-cols-1 md:grid-cols-[260px_minmax(0,1fr)]` 居中双栏布局，左侧精简列表（含待办/动态分组与选中高亮），右侧直接渲染完整 `ProactiveBriefCard`（带指标、要点、暂停/恢复、去处理、围绕简报深聊）；
   - 「管家设置」`AiPreferenceModal` 顶部 `SegmentedMeter` 替换为大白话「管家记忆容量：已用 XX%」，去掉 `Tokens` 字样；4 个 Tab 顶部补 1 行价值说明，底部文字按 Tab 如实区分「点击保存生效」与「开关与修改自动生效」。

### 2.3 全量 48 个 A2UI 业务卡片与 `lingshu.basic` 精修（`packages/ui/src/ai/`）
按 6 组批量逐文件落地：
- **底座与原语**：
  - `a2ui-basic-primitives.tsx`：`Table` `thead` 去掉 `bg-surface-subtle` 改白底；`Card` 去掉 `shadow-xs` 与双层边框；
  - `liquid-action-button.tsx`：`LiquidActionHostAdapter` 增加 `readonly collapseProcessCards?: boolean`；
  - `business-surfaces.css`：新增精细样式支持（微信式素材勾选态、空态单层紧凑布局、卡片底部按钮清晰层级、起步条与目标标签胶囊、输入框回填微光动效）。
- **第 1 组（#1–#12）**：`a2ui-business-cards.tsx`（`step_rail`、`credit_insufficient`、`temp_hire_confirm`、`content_preview`）、`hitl-approval-card.tsx`、`compliance-rewrite-card.tsx`、`lead-handoff-card.tsx`、`connector-auth-card.tsx`、`manual-reconcile-card.tsx`、`delegation-task-graph-card.tsx`、`handoff-receipt-card.tsx`、`plan-board-card.tsx`。
- **第 2 组（#13–#21）**：`kb-ingest-summary-card.tsx`、`kb-chunk-edit-confirm-card.tsx`、`system-op-confirm-card.tsx`、`business-profile-update-card.tsx`、`routine-config-confirm-card.tsx`、`proactive-brief-card.tsx`（`#15/#16/#19` 核对保持）。
- **第 3 组（#22–#26、#48）**：`media-generation-card.tsx`、`asset-picker-card.tsx`、`desktop-execution-card.tsx`、`desktop-asset-sync-card.tsx`（`#22` 保持）。
- **第 4 组（#27–#36）**：`public-content-intel-card.tsx`、`content-inspect-card.tsx`、`geo-realtime-probe-card.tsx`、`geo-diagnosis-card.tsx`、`geo-anchor-sync-card.tsx`、`geo-publish-approval-card.tsx`、`geo-multi-syndicate-card.tsx`、`a2ui-viral-cards.tsx`。
- **第 5 组（#37–#44）**：`wecom-cards.tsx`、`wecom-nurture-cards.tsx`、`wecom-group-cards.tsx`。
- **第 6 组（#45–#47）**：`comment-lead-radar-card.tsx`、`map-lead-radar-card.tsx`、`map-poi-competitor-radar-card.tsx`。

## 3. 风险评估与兼容性

| 风险 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| 批量改文案导致既有单测断言旧文案失败 | `packages/ui` 与 `apps/web-merchant` 单测挂红 | 同步更新受影响单测为新大白话口径，并新增关键交互回归测试 | `pnpm --filter @lingshu/ui test` & `web-merchant test` |
| 复用 `ViralStoryboardModal` / `ScrmQrPosterModal` 引入循环依赖或缺少外部 prop | 工作台打开弹窗报错或数据加载失败 | 先读两弹窗完整 props，在 `WorkbenchPage` 通过轻量包装按 ID 拉取详情后再渲染弹窗 | `tsc --noEmit` + 单元测试 |
| 样式修改触碰门禁 U1–U8（如硬编码 hex、原生按钮、裸 fetch） | `pnpm check:constraints` 失败 | 全部颜色走 `tokens.css` 语义变量，所有按钮用 `@lingshu/ui` `Button`/`DropdownMenu`/`Checkbox` | `pnpm check:constraints` |

## 4. 任务分解

| 任务 | 范围 | 主要文件 | 验收 |
|---|---|---|---|
| T1 | 共享契约与注册表对齐 | `packages/shared/src/a2ui-actions.ts`, `packages/ui/src/ai/a2ui-business-cards.tsx`, `packages/ui/src/ai/a2ui-basic-primitives.tsx`, `packages/ui/src/ai/liquid-action-button.tsx`, `packages/ui/src/ai/business-surfaces.css` | 契约编译通过、`Table`/`Card` 与 `map_lead_radar` 修复 |
| T2 | 工作台首屏、输入坞、顶栏与播报/设置弹窗升级 | `apps/web-merchant/src/pages/WorkbenchPage.tsx`, `workbench-rules.ts`, `WorkbenchEmptyCanvas.tsx`, `WorkbenchComposer.tsx`, `WorkbenchMessageFeed.tsx`, `ProactiveBroadcastView.tsx`, `AiPreferenceModal.tsx`, `packages/ui/src/ai/workbench-home.tsx`, `workbench-liquid-menus.tsx` | AC-02, AC-03 |
| T3 | A2UI 第 1–3 组卡片精修（#1–#26、#48） | `hitl-approval-card.tsx`, `compliance-rewrite-card.tsx`, `connector-auth-card.tsx`, `manual-reconcile-card.tsx`, `delegation-task-graph-card.tsx`, `handoff-receipt-card.tsx`, `plan-board-card.tsx`, `kb-chunk-edit-confirm-card.tsx`, `kb-ingest-summary-card.tsx`, `business-profile-update-card.tsx`, `routine-config-confirm-card.tsx`, `proactive-brief-card.tsx`, `media-generation-card.tsx`, `asset-picker-card.tsx`, `desktop-execution-card.tsx`, `desktop-asset-sync-card.tsx` | AC-01, AC-04, AC-05 |
| T4 | A2UI 第 4–6 组卡片精修（#27–#47） | `public-content-intel-card.tsx`, `content-inspect-card.tsx`, `geo-realtime-probe-card.tsx`, `geo-diagnosis-card.tsx`, `geo-anchor-sync-card.tsx`, `geo-publish-approval-card.tsx`, `geo-multi-syndicate-card.tsx`, `a2ui-viral-cards.tsx`, `wecom-cards.tsx`, `wecom-nurture-cards.tsx`, `wecom-group-cards.tsx`, `comment-lead-radar-card.tsx`, `map-lead-radar-card.tsx`, `map-poi-competitor-radar-card.tsx` | AC-01, AC-04, AC-05 |
| T5 | 测试更新、静态门禁与双 UI 审计 | 受影响 `*.test.tsx`, `pnpm check:constraints`, `tsc --noEmit`, `web-design-guidelines` 离线逐行审计 | AC-06 |
