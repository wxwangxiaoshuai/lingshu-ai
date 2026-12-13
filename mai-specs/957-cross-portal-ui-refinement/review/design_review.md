# 技术方案评审报告：Feature 957（灵枢双端 UI 精装修与交互体验优化）

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) | 有效需求来源：[PRD.md](../spec/PRD.md)（原型冻结 2026-12-13） | 代码基线：`main @ 862b415` | 复评日期：2026-12-13

## 复评总体结论（第 2 轮 · 2026-12-13）

**结论：通过（0 P0 / 0 P1，可进入 Batch 0 实施）**

- **复核范围**：逐项复核初评全部 1 项 P0、3 项 P1 与 2 项 P2 修订情况，并对照 `@lingshu/ui`、`apps/web-merchant` 与 `apps/web-admin` 真实源码（`workbench-primitives.tsx`、`banner.tsx`、`shell/nav-list.tsx`、`shell/app-shell.tsx`、`overlays.tsx`、`state-views.tsx`、`button.tsx`、`WorkbenchPage.tsx`、`OverviewTab.tsx`）核验修订后代码骨架、契约边界与 UI 门禁（U1–U8、`lingshu-ui-ux` v4）。
- **通过依据**：
  1. **初评 P0 与 P1 全部闭环**：`AgentConversationCanvas` 已移除外层 `LiquidActionProvider` 与双层滚动条、理清空态/有消息态 `composer` 归属并修正 `InlineCallout` 为 `tone="warn"`；`AppShell` `comingSoonMenu` 已下沉至桌面与窄屏共用的 `NavList`；存量裸 `JSON.stringify`（3 处）与模型网关零调用全指标（4 项格式化函数）口径已完整对齐；原 Batch 6 已拆分为 `Batch 6a / 6b / 7` 共 8 个可控批次。
  2. **初评 P2 均已吸收**：`ComingSoonState` 已补充管理端去装饰变体（`variant?: 'merchant' | 'admin'`，去 `bg-tech-grid` / `Sparkles` 并改用 `variant="primary"`）；独立 Agent 复用验收已改为基于真实 `A2UISurfaceRenderer` 帧与 mock `LiquidActionHostAdapter` 验证。
  3. **决策 D3 确认通过**：11 角色机甲 SVG 全 Token 驱动、按角色拆分纯函数防超 300 行、未知编码回退 `AiRobotAvatar`，且本地 4 步协作舞台具备 `clearTimeout`、`Esc` 焦点归还与 `prefers-reduced-motion` 兜底，无过度设计。

---

## 复评新增 P2 实施微调建议（不阻断进入开发）

以下 2 项可在 **Batch 0** 编码时顺手落实，无需退回方案重写：

1. **[P2] `AgentConversationCanvasProps` 建议补充可选 `headerTitle?: string` 并复用 `WorkbenchLayout`**：
   - **证据**：`TECH_DESIGN.md §2.3.2` L265 将 `title={props.identity.name}` 传给 `WorkbenchHeader`，但 [WorkbenchPage.tsx](../../../apps/web-merchant/src/pages/WorkbenchPage.tsx#L251) 当前在有活跃会话时页头标题优先展示 `ctrl.activeSession?.title ?? agentLabel`；同时 L295 无 `sidebar` 分支手写了容器 div，略过了 [workbench-primitives.tsx](../../../packages/ui/src/ai/workbench-primitives.tsx#L36-L39) 的极光光斑层。
   - **建议动作**：为 `AgentConversationCanvasProps` 增加可选 `headerTitle?: string`（默认回退 `props.identity.name`），保持 `identity` 语义纯净且不回退会话标题；同时可将 `WorkbenchLayoutProps.sidebar` 放宽为可选，避免重复维护无侧栏外壳。
2. **[P2] `NavList` 折叠态「即将上线」直接复用 `Popover` 内置 `tooltip` 属性**：
   - **证据**：[overlays.tsx](../../../packages/ui/src/overlays.tsx#L39-L93) 的 `Popover` 已内置 `tooltip` 与 `tooltipSide`（内部自动组合 `TooltipPrimitive.Trigger asChild` + `PopoverPrimitive.Trigger asChild` 防止吞事件）。
   - **建议动作**：Batch 0 实现 `NavList` 折叠态触发器时直接传 `<Popover side="right" align="end" tooltip={collapsed ? comingSoonMenu.label : undefined} tooltipSide="right" ... />`，不要在外层重复嵌套 `<Tooltip>`。

---

## 初评发现复核台账（保留历史发现与复核依据）

| 初评编号与级别 | 发现摘要 | 复核状态 | 复核依据（修订方案与源码核对） |
|---|---|---|---|
| **P0 · 阻断** | `AgentConversationCanvas` 与现有 A2UI 契约及工作台布局存在 4 处硬冲突（外层误套缺参 `LiquidActionProvider`、双层 `overflow-y-auto`、空态双输入框、`InlineCallout` 错传 `tone="warning"` 与 `className`） | **已解决** | `TECH_DESIGN.md §1.3 D2`、`§2.1.2`、`§2.3.2`（L221–L304）：已移除外层 `LiquidActionProvider`（维持 `A2UISurfaceRenderer` Surface 级隔离）、移除多余 `overflow-y-auto`/`max-w-[760px]`（由 `WorkbenchMessageStream` 独占）、按 `hasMessages` 互斥渲染 `emptyCanvas` 与底部 `composer`，且改为 `<InlineCallout tone="warn">`（与 [banner.tsx](../../../packages/ui/src/banner.tsx#L11-L14) 和 [WorkbenchPage.tsx](../../../apps/web-merchant/src/pages/WorkbenchPage.tsx#L279-L316) 完全匹配）。 |
| **P1 · 重要 #1** | `AppShell`「即将上线」菜单渲染落点误写为桌面专属 `SidebarShell`，窄屏抽屉/折叠态存在交互缺口 | **已解决** | `TECH_DESIGN.md §1.3 D4`、`§2.1.1`、`§2.3.4`（L355–L393）、`§5 Batch 0`：已明确下沉至桌面侧栏与 `MobileDrawer` 共用的 `NavList`（位于滚动导航区下方、`footerGroup` 上方），明确折叠态 `side="right"` 与窄屏点击后回调 `onSelectItem()` 自动收起抽屉（与 [nav-list.tsx](../../../packages/ui/src/shell/nav-list.tsx#L26-L66) 及 [app-shell.tsx](../../../packages/ui/src/shell/app-shell.tsx#L40-L70) 结构一致）。 |
| **P1 · 重要 #2** | 存量代码核查 3 处遗漏（`JobDetailDrawer`/`AdminOrderDetailDrawer` 裸 JSON、网关零调用 `fallbackRateBps`/`p95LatencyMs`、既有 14+ 宽表已设 `sticky: 'right'`） | **已解决** | `TECH_DESIGN.md §1.3 D5/D6`、`§2.2.7`（L182–L193）、`§2.3.5`（L394–L442）：已明确 3 处裸 JSON 各自处置口径；补全 4 个零调用安全格式化函数（完整覆盖 [OverviewTab.tsx](../../../apps/web-admin/src/pages/llm-gateway/OverviewTab.tsx#L131-L140)）；明确既有 14+ 表不动、仅定向补齐缺口表与外层 `overflow`。 |
| **P1 · 重要 #3** | Batch 6 单批范围过宽（8 大运营页 + 全端门禁 + 真机验收） | **已解决** | `TECH_DESIGN.md §1.2`、`§1.3 D7`、`§5`（L506–L520）：已拆分为 `Batch 6a`（商业与租户域 4 页）、`Batch 6b`（平台能力与治理域 4 页）与 `Batch 7`（全端门禁、离线 a11y 逐行审计与多视口真机收口），共 8 批次。 |
| **P2 · 建议 #1** | `ComingSoonState` 管理端变体应去 AI 渐变与网格装饰 | **已采纳** | `TECH_DESIGN.md §2.1.1`（L98）、`§5 Batch 0 / Batch 5`：新增 `variant?: 'merchant' \| 'admin'`，管理端去除 `bg-tech-grid` 与 `Sparkles` 并改用 `variant="primary"`。 |
| **P2 · 建议 #2** | 独立 Agent 复用验收应走真实 `A2UISurfaceRenderer` 链路 | **已采纳** | `TECH_DESIGN.md §2.1.1`（L93）、`§2.2.3`（L144）、`§5 Batch 2`：明确在 `/ui-preview` 画廊与单测中传入真实 `A2UISurfaceRenderer` 帧与 mock `LiquidActionHostAdapter`。 |

---

## 范围取舍清单（已冻结对齐）

| 分类 | 事项 | 依据 |
|---|---|---|
| **本次实施必做** | 按 `Batch 0 → Batch 1–4（商家端）→ Batch 5 / 6a / 6b（管理端）→ Batch 7（收口）` 推进；顺手落实复评 2 条 P2 微调（`headerTitle` 可选属性、`Popover` 内置 `tooltip`） | 全部 P0/P1 已闭环，批次粒度可控 |
| **无需建设（已裁剪）** | 1. 不在 `AgentConversationCanvas` 外层新增全局 `LiquidActionProvider`<br/>2. 不新建独立 Agent 业务路由，复用 `/ui-preview` 画廊与单测验证 | 维持 Surface 级安全隔离，满足 FR-04 MVP 验收 |
| **保持现状** | 1. 后端表结构、API 契约、`ROLE_PERMISSIONS` 守卫与 `/settings/desktop` 统一空态边界<br/>2. 管理端已正确配置 `sticky: 'right'` 的 14+ 个既有表格列定义 | 满足 BR-01、BR-05，避免无效返工 |

---

## 业务测试缺口回传（供编排者决策）

`TECH_DESIGN.md §5` 末尾已收录全部 4 项本轮新增高价值验证缺口（独立 Agent 真实 `A2UISurfaceRenderer` 6 态、空态 ↔ 有消息态与「回到最新」胶囊、窄屏 `MobileDrawer`「即将上线」收起抽屉、管理端 8 大运营页 1280px/768px 宽表与审核流）。建议由编排者在进入 Batch 7 验收前视需要安排 `/my-create-test-plan` 补齐端到端验收清单，不阻断当前进入 Batch 0 实施。
