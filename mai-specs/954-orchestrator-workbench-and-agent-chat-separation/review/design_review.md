# 设计评审报告：954 总管家唯一对话工作台与数字员工团队收口

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)（基线 `main @ 4efaf4a`，2026-12-15 修订版） | 需求真源：[PRD.md](../spec/PRD.md)（2026-12-15 终版） | 初评日期：2026-12-15 | 复评日期：2026-12-15

## 1. 总体结论

- **评审结论**：**通过（Approved）**（初评「需要修改」→ 复评确认 P0-1、P1-1 ~ P1-5 及 P2-1 ~ P2-2 全部闭环，满足放行条件）
- **核心依据**：
  - **P0-1 已完整闭环**：修订后的方案已补齐 `packages/shared`（`AgentPresetDraft` / `AgentPresetListItem`）、`packages/db`（`0032` 迁移 + `CreateAgentPresetInput` / `createPresetPlatform` / `updatePresetPlatform`）、`apps/api`（`POST/PATCH /api/v1/admin/agent/presets` + `normalizeAndValidatePresetInteractionConfig` 唯一总管家与按模式互斥/必填不变量校验，复用既有错误码 `AGENT_PRESET_PROTECTED` / `AGENT_PRESET_INVALID`）及 `apps/web-admin`（`capability-api.ts` + `AgentProfileModal.tsx` 居中弹窗联动表单与只读保护），并配套 T3 真机集成测试与 T7 前端单测。
  - **P1-1 ~ P1-5 全部落实且对照源码无偏差**：冻结态编制准入（固定 `canExecuteActiveAiTasks: true`）、`web-admin` 画廊 `AiTeamSection` 迁移 `onAction` + `unavailable` 矩阵及有效语义 Token `--color-content-disabled`（已核实 `packages/ui/src/tokens.css#L407` 存在）、团队页失败态不与空态叠加且清除 `locked`/`roleSummary`、交接事件三处（`#L110` / `#L591` / `#L655`）统一置 `canOpenTarget: false`、`selectSession` 异常统一 `startNewSession()` 与 `createSession` 双层锁定 `orchestrator` 均已落入对应章节与 T1–T7 任务验收项。
  - **P2-1 ~ P2-2 一并收口**：`0032` `CHECK` 值域约束与 `canvasPulseItems` `useMemo` 依赖均已纳入方案。
- **实施期轻量提醒（非阻断）**：
  - `apps/web-admin/src/pages/agents/detail/AgentProfileModal.tsx` 现有 379 行，建议 T5 实现时将「商家端交互配置」分组抽为同目录受控子组件（如 `AgentInteractionConfigFields.tsx`），避免单文件继续膨胀。

---

## 2. 需求与设计核对摘要（重点与覆盖范围）

- **本次重点核查**：多租户与总管家会话隔离闭环、团队名录全量三态准入计算、交接卡与审批中心零死链链路、`@lingshu/ui` 跨端影响与 `tokens.css` 视觉门禁、前端路由/状态清理边界。
- **减法推演结论**：方案无过度设计。`interaction_mode` / `delegation_prompt` / `workspace_entry` 3 列是满足 FR-02/FR-07 零硬编码与未来扩展的最小必要增量；审批溯源复用已有 `parentSessionId`/`rootSessionId`，无需新增表或索引。
- **未覆盖范围**：静态原型浏览器实渲染与 `web-design-guidelines` 逐行代码审计归属实现验收阶段（T6 / AC-08），本阶段仅核查方案级 UI 红线。

---

## 3. 评审发现清单与复评核验（P0 / P1 / P2）

| 编号 | 级别 | 状态（复评） | 涉及模块 / 章节 | 证据（文件与行号） | 触发条件与影响 | 可执行修正动作与复评核验依据 |
|---|---|---|---|---|---|---|
| P0-1 | **P0** | **已解决** | 管理端数字员工配置闭环（§1.3、§2.1.1、§2.1.3、§2.3.5、§2.4 #4 / T1–T3、T5、T7） | `packages/shared/src/agent-preset.ts#L145-L189`、`packages/db/src/repositories/agent-preset.repo.ts#L152-L198`、`apps/api/src/modules/agent/admin-agent.routes.ts#L47-L70,#L245-L260`、`apps/api/src/modules/agent/agent-preset.service.ts#L226-L338`、`apps/web-admin/src/api/capability-api.ts#L82-L99`、`apps/web-admin/src/pages/agents/detail/AgentProfileModal.tsx` | 方案在 `agent_presets` 新增 `interaction_mode`、`delegation_prompt`、`workspace_entry` 3 列，但初版未补齐管理端后端 CRUD 与 `web-admin` 配置界面，形成「有库表字段、无管理入口」半成品。 | **复评核验通过**：已全链路补齐——① `AgentPresetDraft`/`AgentPresetListItem` 扩展 3 字段（T1）；② `CreateAgentPresetInput`/`createPresetPlatform`/`updatePresetPlatform` 支持 3 列（T2）；③ `CreatePresetBodySchema`/`UpdatePresetBodySchema` 扩展，`normalizeAndValidatePresetInteractionConfig` 统一校验受保护总管家锁定 `orchestrator_hub`、非总管家禁设 `orchestrator_hub`、`dedicated_workspace` 必填合法 `workspaceEntry` 及模式互斥清空，并复用既有错误码 `AGENT_PRESET_PROTECTED`/`AGENT_PRESET_INVALID` 且审计日志记录规范化终态（§2.3.5、§2.4 #4、T3）；④ `capability-api.ts` 与 `AgentProfileModal.tsx`（居中 `Modal(size="lg")` + `SelectInput`/`Textarea`/`TextInput`，受保护总管家只读）补齐联动表单（T5），并纳入 T3 集成测试与 T7 单测。 |
| P1-1 | **P1** | **已解决** | 团队名录三态准入（§1.3、§2.1.3、§2.3.1 / T3） | `packages/billing/src/domain/quota.ts#L191-L193`、`apps/api/src/modules/agent/agent-preset.service.ts#L165-L176`、`apps/api/src/modules/agent/agent-session.service.ts#L180-L184` | `GET /merchant/agent/presets` 允许 `allowFrozenReadonly: true`，若直接透传 `canExecuteActiveAiTasks: false`，冻结租户会把全员误标为「未包含 + 了解升级」，破坏 AC-03。 | **复评核验通过**：§2.3.1 与 T3 明确在 `listVisiblePresetsForMerchant` 构造 `ent` 时固定传 `canExecuteActiveAiTasks: true` 计算套餐编制三态，冻结态执行阻断继续由 `createSession`/`sendMessage` 与工作台既有禁用门禁兜底，并在 T3 增加冻结态真机集成测试用例。 |
| P1-2 | **P1** | **已解决** | `@lingshu/ui` 组件变更与 Token（§2.3.4、§3 / T4） | `apps/web-admin/src/gallery/sections/AiTeamSection.tsx#L171-L184`、`packages/ui/src/tokens.css#L407` | 1) `AgentTeamCard` 改 `onWork` → `onAction` 需同步更新 `web-admin` 画廊避免构建失败；2) 初版拟用 `--color-border-strong` 在 `tokens.css` 中不存在。 | **复评核验通过**：§2.3.4 与 T4 已将 `AiTeamSection.tsx` 纳入迁移并补充 `availability="unavailable"` 状态矩阵（满足 U5）；`.team-status.is-unavailable::before` 改为 `var(--color-content-disabled)`，已核实 `packages/ui/src/tokens.css#L407` 存在该语义变量。 |
| P1-3 | **P1** | **已解决** | 团队页失败态与废弃字段清理（§2.3.4 / T6、T7） | `apps/web-merchant/src/pages/agents/AgentsWorkspacePage.tsx#L105-L120`、`apps/web-merchant/src/pages/agents/AgentsPresetsTab.tsx#L87,#L99,#L103` | 1) 移除静态兜底后，接口失败时若不互斥控制会同时渲染错误条与空态；2) 残留 `locked`/`roleSummary` 会导致 `allIncluded` 恒为 `true`。 | **复评核验通过**：§2.3.4、T6 明确 `errorMsg` 非空且 `presets.length === 0` 时仅渲染错误 `InlineCallout` 与「重试」不叠加空态；`AgentsPresetsTab` 清除 `locked`/`roleSummary`，`allIncluded` 与总管家 `availability` 改按 `accessDecision` 判定；T7 已覆盖失败态前端单测。 |
| P1-4 | **P1** | **已解决** | 交接事件契约收口（§1.3、§2.3.3、§3 / T3） | `packages/agent-runtime/src/adapters/agent-handoff.service.ts#L110,#L591,#L655` | 初版遗漏 `dispatchApprovedHandoffInTx`（`#L591`）审批通过派发交接时写入的 `card/state_updated` 事件。 | **复评核验通过**：§2.3.3 与 T3 已明确将 `#L110`、`#L591`、`#L655` 三处统一置 `canOpenTarget: false`。 |
| P1-5 | **P1** | **已解决** | 工作台 404 状态重置与 Service 签名收口（§1.3、§2.3.2、§2.3.4 / T3、T6） | `apps/web-merchant/src/pages/workbench/useWorkbenchController.ts#L456-L473`、`apps/api/src/modules/agent/agent-session.service.ts#L140-L150` | 1) `selectSession` 失败需重置 `activeSessionIdRef` 与草稿槽位；2) `createSession` Service 层保留 `agentCode` 存在绕过风险。 | **复评核验通过**：T6 明确 `selectSession` 捕获 404/403 或非 `orchestrator` 时统一调用 `startNewSession()` 再提示 `toast.error('找不到这条对话')`；T3 明确 `agent-session.service.ts` 的 `createSession` 同步移除 `agentCode` 锁定 `orchestrator` 并更新 `agent-hardening.test.ts`。 |
| P2-1 | **P2** | **已解决** | 数据库约束与 Seed 仓储入参（§2.1.1 / T2） | `packages/db/src/repositories/agent-preset.repo.ts#L17-L27`、`packages/db/src/seeds/agent-presets.seed.ts#L125` | `CreateAgentPresetInput` 暂未包含新列；`interaction_mode` 无表级值域约束。 | **复评核验通过**：§2.1.1 与 T2 已在 `0032` 增加 `chk_agent_presets_interaction_mode` CHECK 约束，并扩展 `CreateAgentPresetInput` 与 Seed 写入。 |
| P2-2 | **P2** | **已解决** | 顶上执行脉搏 Memo 依赖（§2.3.4 / T6） | `apps/web-merchant/src/pages/WorkbenchPage.tsx#L149-L160` | 新增 `s.id !== ctrl.activeSession?.id` 过滤后需补齐 `useMemo` 依赖项。 | **复评核验通过**：§2.3.4 与 T6 已在 `canvasPulseItems` 的 `useMemo` 依赖数组补入 `ctrl.activeSession?.id`。 |
| P2-3 | **P2** | **实施建议** | 管理端弹窗单文件体积（T5） | `apps/web-admin/src/pages/agents/detail/AgentProfileModal.tsx`（现有 379 行） | 直接在 `AgentProfileModal.tsx` 内联新增「商家端交互配置」分组会使文件进一步超出 300 行风格规范。 | 建议 T5 实现时将「商家端交互配置」分组抽为同目录受控子组件（如 `AgentInteractionConfigFields.tsx`），不阻断当前方案放行。 |

---

## 4. UI 规范门禁核查（`lingshu-ui-ux`）

- [x] **零紫色与 Token 纪律**：无紫粉系色值、无硬编码 Hex、`apps/*` 零视觉字面量（门禁 U1–U4）；P1-2 修正 `--color-border-strong` → `--color-content-disabled` 后完全对齐 `tokens.css`。
- [x] **零原生表单控件 & 零抽屉**：交接单与审批详情均为居中 `Modal`，按钮与状态均走 `@lingshu/ui`。
- [x] **工作台五类动作防漂移**：交接卡移除跨会话跳转后仅保留 `INSPECT_NAV(modalKind: 'handoff_detail')`，未新增动作类。
- [x] **主次 CTA 层级**：总管家舞台 `variant="primary"`（「进入工作台」），专项员工卡 `variant="secondary"`（「让总管家安排」/「了解升级」）。
- [x] **画廊状态矩阵（U5）**：已在 T4 纳入 `apps/web-admin/src/gallery/sections/AiTeamSection.tsx` 补齐 `unavailable` 状态并迁移 `onAction`。
- [x] **管理端配置表单 UI 门禁**：`AgentProfileModal` 继续沿用居中 `Modal(size="lg")`（零抽屉），全部控件复用 `@lingshu/ui`（`SelectInput`、`Textarea`、`TextInput`、`FormField`），受保护总管家只读展示，零紫色、零原生控件。

---

## 5. 必须补齐 / 可延后 / 保持现状

- **复评核验已全部收口**：P0-1、P1-1 ~ P1-5、P2-1 ~ P2-2 均已合入 `TECH_DESIGN.md` 与 T1–T7 任务拆解，**无剩余阻断项**。
- **实施期顺手优化（P2-3）**：T5 建议将「商家端交互配置」分组抽为同目录受控子组件，控制 `AgentProfileModal.tsx` 单文件行数。
- **保持现状**：`GET /api/v1/merchant/agent/capabilities` 保留 `agentCode` 查询参数（无越权风险且兼容 956 测试及未来 `dedicated_workspace`）；`HandoffReceiptCardPropsSchema` 保留可选 `targetSessionId`/`canOpenTarget` 兼容历史会话回放。

## 6. 业务测试缺口回传

- 现有 T3/T4/T7 已覆盖 AC-01 ~ AC-08 与全部 3 项新增边界用例（冻结态团队名录、团队页失败态不叠加空态、管理端 3 字段 CRUD 与不变量校验 + `AgentProfileModal` 联动单测），**无新增业务测试缺口，无需单开测试计划**。
