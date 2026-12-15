# 代码评审报告：954 总管家唯一对话工作台与数字员工团队收口

> Feature：954 | 需求真源：[PRD.md](../spec/PRD.md)（2026-12-15 终版） | 技术方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md) | 方案评审：[design_review.md](design_review.md)（Approved） | 首评日期：2026-12-15 | 复评日期：2026-12-15

## 1. 总体结论

- **评审结论**：**建议合并（Approved）**（前提：提交时仅纳入 Feature 954 对应文件，严禁混入工作区其他未提交 Feature 变更）
- **核心依据**：
  - 首轮评审提出的所有阻断缺陷（**P0-1** `@lingshu/api` 集成测试 5 处 TS 错误、**P1-1** `getSessionDetail` 403 误触发全局 `/forbidden` 跳转、**P1-2** `HandoffDetailModal` 暴露后端裸 `errorCode`）均已按最小有效修复落地，并补齐对应回归测试，复评全部**已关闭（Closed）**。
  - 全量验证通过：`pnpm check:constraints`（SQL: 35 / TS: 1137 / UI: 524；16/16 规则单测 + UI 规范校验）、6 个受影响工作区包 Typecheck（`shared` / `db` / `ui` / `web-merchant` / `web-admin` / `api`）、共享协议与双端前端单测（48 项）以及真机 PG + Redis 集成测试（11 项，含 `agent-hitl-presets-skills-replay` 与 `agent-workbench-team-separation`）全部退出码 0 通过。
  - 双 UI 门禁（`lingshu-ui-ux` + `web-design-guidelines` 离线逐行审计）P0/P1 缺陷清零。

---

## 2. 范围、基线与证据

### 2.1 比较基线与工作区归属

- **Git HEAD**：`4efaf4ae4dbd33792ed247f430cc10f1e1b8962e`（`main`）
- **Staged 变更**：无（`git diff --cached` 为空）
- **工作区混杂提示**：当前工作区仍同时包含 Feature 952（`recovery`、`0030`–`0032` 迁移、`turn-recovery.test.ts`）、订阅退款、团队密码通知等无关未提交变更。本次复评已严格隔离并聚焦于 **Feature 954 相关变更文件（34 个源码/迁移文件 + 9 个测试文件）**。
- **关键源码内容指纹（SHA-256 前 12 位，复评已更新变动文件）**：
  - `67d1a7965b10` `packages/shared/src/agent-team.ts`（新增）
  - `6d2b85205b8c` `packages/shared/src/agent-preset.ts`
  - `2ede05a93ce3` `packages/shared/src/hitl-handoff.ts`
  - `cc7d50cd8cc2` `packages/db/migrations/0033_agent_preset_interaction_mode.sql`（新增）
  - `96f720ec6764` `packages/db/src/schema/agent.ts`
  - `37e59694992b` `packages/db/src/seeds/agent-presets.seed.ts`
  - `90b60f63c4f4` `packages/db/src/repositories/agent-preset.repo.ts`
  - `be9ce63af029` `packages/db/src/repositories/agent-session-visibility.ts`
  - `50ad5b5abbb1` `packages/db/src/repositories/agent-session.repo.ts`
  - `761bf2e08f26` `packages/agent-runtime/src/adapters/agent-handoff.service.ts`
  - `ac7d927218b8` `apps/api/src/modules/agent/admin-agent.routes.ts`
  - `0199b44566b2` `apps/api/src/modules/agent/agent-preset-helpers.ts`
  - `45cb0da8c27f` `apps/api/src/modules/agent/agent-preset.service.ts`
  - `b9b99b9c2c11` `apps/api/src/modules/agent/agent-session.service.ts`
  - `739734c97e92` `apps/api/src/modules/agent/merchant-agent.routes.ts`
  - `fcc8ce0024d1` `apps/api/src/modules/agent/agent-projection.helpers.ts`
  - `b5f813d874ff` `apps/api/src/modules/agent/agent-hitl.service.ts`
  - `bdea3b2d5e98` `packages/ui/src/ai/agent-team-card.tsx`
  - `b5bf511987e2` `packages/ui/src/ai/digital-team.css`
  - `5ebde16b8ac9` `packages/ui/src/ai/handoff-receipt-card.tsx`
  - `86bc4b5725c4` `packages/ui/src/ai/ai-chat-composer.tsx`
  - `4701ef05828f` `apps/web-admin/src/gallery/sections/AiTeamSection.tsx`
  - `645bde962775` `apps/web-admin/src/api/capability-api.ts`
  - `9f1bfdc950e2` `apps/web-admin/src/pages/agents/detail/AgentProfileModal.tsx`
  - `ce0e897de671` `apps/web-admin/src/pages/agents/detail/AgentInteractionConfigFields.tsx`（新增）
  - `6d14b569b082` `apps/web-merchant/src/api/agent-api.ts`（复评更新：P1-1 修复）
  - `4798f5d38025` `apps/web-merchant/src/pages/agents/team-card-rules.ts`（新增）
  - `a1db6881b60e` `apps/web-merchant/src/pages/agents/AgentsWorkspacePage.tsx`
  - `11cb92901bf4` `apps/web-merchant/src/pages/agents/AgentsPresetsTab.tsx`
  - `60dc7ed8309e` `apps/web-merchant/src/pages/WorkbenchPage.tsx`
  - `f0d617bbfaab` `apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`
  - `873a39ad3b9a` `apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx`
  - `ff16a077e479` `apps/web-merchant/src/pages/workbench/CollabInspectModals.tsx`（复评更新：P1-2 修复）
  - `a0854de0bd4d` `apps/web-merchant/src/pages/approvals/ApprovalDetailModal.tsx`

### 2.2 复评已执行检查与结果

| 检查项 | 命令（工作目录：仓库根目录） | 退出码 | 结果 |
| --- | --- | --- | --- |
| 工程与 UI 硬约束门禁 | `pnpm check:constraints` | 0 | 通过（SQL: 35, TS: 1137, UI: 524；16/16 规则测试通过；UI 规范校验通过） |
| 6 包全量 Typecheck（含 API） | `pnpm --filter @lingshu/shared --filter @lingshu/db --filter @lingshu/ui --filter @lingshu/web-merchant --filter @lingshu/web-admin --filter @lingshu/api typecheck` | 0 | 6 包全部通过（P0-1 已清零） |
| `@lingshu/shared` 协议单测 | `pnpm --filter @lingshu/shared exec vitest run src/a2ui-hitl-handoff.test.ts` | 0 | 1 文件 7 用例全部通过 |
| `@lingshu/ui` 单测 | `pnpm --filter @lingshu/ui exec vitest run src/ai/agent-mecha.test.tsx src/ai/delegation-handoff-cards.test.tsx` | 0 | 2 文件 7 用例全部通过 |
| `web-admin` 单测 | `pnpm --filter @lingshu/web-admin exec vitest run src/pages/agents/detail/agent-profile-modal.test.tsx` | 0 | 1 文件 3 用例全部通过 |
| `web-merchant` 单测 | `pnpm --filter @lingshu/web-merchant exec vitest run src/pages/agents/agents-workspace.test.tsx src/pages/workbench/workbench.test.tsx src/pages/approvals/approvals.test.tsx` | 0 | 3 文件 31 用例全部通过（含 P1-1 / P1-2 新增回归用例） |
| `api` 单测 + 真机 PG/Redis 集成测试 | `TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai TEST_RLS_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai TEST_REDIS_URL=redis://localhost:6379/0 pnpm --filter @lingshu/api exec vitest run src/modules/agent/agent-hardening.test.ts test/agent-workbench-team-separation.pg-redis.integration.test.ts test/agent-hitl-presets-skills-replay.pg-redis.integration.test.ts` | 0 | 3 文件 11 用例全部通过（真机实跑，非 skip） |

### 2.3 验收标准（AC-01 ~ AC-08）覆盖矩阵

| AC | 核心要求 | 实现位置 | 测试 / 证据状态 |
| --- | --- | --- | --- |
| AC-01 | 工作台固定总管家、清理 `agentCode`、会话列表与脉搏隔离 | `WorkbenchPage.tsx`、`useWorkbenchController.ts`、`agent-session.service.ts`、`agent-session.repo.ts` | **已覆盖**：`workbench.test.tsx` + `agent-workbench-team-separation.pg-redis.integration.test.ts` |
| AC-02 | 团队页 100% 后端驱动、三态准入（含冻结态）、`billing.view` 权限分流、失败态不叠加空态 | `agent-preset.service.ts`、`AgentsWorkspacePage.tsx`、`AgentsPresetsTab.tsx`、`team-card-rules.ts` | **已覆盖**：`agents-workspace.test.tsx` + `agent-workbench-team-separation.pg-redis.integration.test.ts` |
| AC-03 | 「让总管家安排」一次性预填引导语（不自动发送、不扣次、刷新不覆盖、尊重禁用态） | `AgentsPresetsTab.tsx`、`WorkbenchPage.tsx`、`useWorkbenchController.ts`、`WorkbenchComposer.tsx` | **已覆盖**：`agents-workspace.test.tsx` + `workbench.test.tsx` |
| AC-04 | 交接卡与详情弹窗无「前往目标会话」并展示回传结果；审批中心批量溯源 `workbenchSessionId` | `agent-handoff.service.ts`、`handoff-receipt-card.tsx`、`CollabInspectModals.tsx`、`agent-projection.helpers.ts`、`ApprovalDetailModal.tsx` | **已覆盖**：`delegation-handoff-cards.test.tsx` + `workbench.test.tsx`（含失败态中文文案断言）+ `approvals.test.tsx` + 后端真机集成测试 |
| AC-05 | 技能库「在对话中使用」保持从总管家进入 | `WorkbenchPage.tsx`（保留 `urlSkillCode` 传参） | **已覆盖**：既有路径保持不变 |
| AC-06 | 无效或非总管家 `sessionId` 安全兜底，忽略旧 `session` 参数 | `agent-session.service.ts`、`agent-api.ts`、`useWorkbenchController.ts`、`WorkbenchPage.tsx` | **已覆盖**：`workbench.test.tsx`（覆盖 404 与 403 原位兜底且不触发 `/forbidden` 跳转）+ 后端真机集成测试 |
| AC-07 | `AgentInteractionMode` 声明式扩展契约就绪 + 管理端 3 字段配置闭环 | `agent-team.ts`、`0033` 迁移、`agent-preset-helpers.ts`、`admin-agent.routes.ts`、`AgentProfileModal.tsx`、`AgentInteractionConfigFields.tsx` | **已覆盖**：`agents-workspace.test.tsx` + `agent-profile-modal.test.tsx` + 后端真机集成测试 + 6 包 Typecheck 全绿 |
| AC-08 | 双 UI 门禁（`lingshu-ui-ux` + `web-design-guidelines` 逐行审计）与宽度检查 | 见 §4 双 UI 门禁审计 | **静态与单测已清零**：双 UI 门禁 P0/P1 缺陷清零；1000/1280/1440/<640 真机浏览器宽度实测未在本轮 CLI 环境执行（见 §5） |

---

## 3. 关键发现与复评关闭记录

> 当前无未关闭的 P0 / P1 阻断缺陷；首轮发现的 3 项阻断缺陷复评已全部验证关闭，保留 1 项 P2 提交边界提醒。

### [已关闭 · P0-1] `@lingshu/api` Typecheck 失败：954 新增与修改的两个后端集成测试存在 5 处 TypeScript 错误

- **位置**：
  - `apps/api/test/agent-hitl-presets-skills-replay.pg-redis.integration.test.ts:667,685`
  - `apps/api/test/agent-workbench-team-separation.pg-redis.integration.test.ts:35,81,158`
- **复评核验**：
  - `agent-hitl-presets-skills-replay.pg-redis.integration.test.ts:667,685` 已复用品牌类型 `liteSessionId`；
  - `agent-workbench-team-separation.pg-redis.integration.test.ts` 第 35 行已改为 `createLogger('test-agent-workbench-separation', 'silent')`、第 81 行已改为 `purpose: 'general'`、第 158 行已改为 `(liteOwnerCtx.entitlements?.enabledAgents ?? []).includes(c)`；
  - 实跑 `pnpm --filter @lingshu/api typecheck` 退出码 0，且两个真机 PG + Redis 集成测试（共 7 用例）全绿通过。
- **状态**：**已关闭（Closed）**。

### [已关闭 · P1-1] `getSessionDetail` 未传 `skipAuthRedirect: true`，403 时先触发全局 `/forbidden` 跳转破坏工作台原位兜底

- **位置**：
  - `apps/web-merchant/src/api/agent-api.ts:109-114`
  - `apps/web-merchant/src/pages/workbench/workbench.test.tsx:722-789`
- **复评核验**：
  - `merchantAgentApi.getSessionDetail` 已显式传入 `{ skipAuthRedirect: true }` 并补充意图注释；
  - `workbench.test.tsx` 已新增回归用例，真实注册 `registerMerchantForbiddenHandler(forbiddenSpy)` 并模拟 `fetch` 返回 `403 AUTH_FORBIDDEN`，断言 `forbiddenSpy` 未被调用、弹出「找不到这条对话」且工作台停留在输入态；实跑通过。
- **状态**：**已关闭（Closed）**。

### [已关闭 · P1-2] 交接单详情弹窗直接向商家展示后端裸错误码 `detail.outcome.errorCode`

- **位置**：
  - `apps/web-merchant/src/pages/workbench/CollabInspectModals.tsx:56-73,191-195`
  - `apps/web-merchant/src/pages/workbench/workbench.test.tsx:791-828`
- **复评核验**：
  - `CollabInspectModals.tsx` 已新增 `formatHandoffFailureMessage(errorCode)`，将超时、取消/拒绝、积分不足、合规拦截及兜底错误映射为人类可读中文提示，界面不再暴露任何裸英文错误码；
  - `workbench.test.tsx` 已新增失败态回归用例，断言展示中文兜底提示且 `queryByText(/HANDOFF_EXECUTION_FAILED/)` 为 `null`；实跑通过。
- **状态**：**已关闭（Closed）**。

### [P2-1] 迁移编号文档漂移与工作区多 Feature 混杂（非阻断建议）

- **位置**：`packages/db/migrations/0033_agent_preset_interaction_mode.sql` vs `mai-specs/954-orchestrator-workbench-and-agent-chat-separation/design/TECH_DESIGN.md:87`
- **说明**：因工作区混杂了 Feature 952（占用 `0030`–`0032`）及其他未提交改动，954 迁移实际落盘为 `0033`。提交前务必仅暂存 Feature 954 相关文件，勿带入无关 Feature 未完成改动，并确认合并目标分支的迁移编号线性递增无冲突。

---

## 4. 双 UI 门禁逐行审计（`lingshu-ui-ux` + `web-design-guidelines`）

### 4.1 `lingshu-ui-ux` 视觉与交互红线核查

- **零紫色与三层 Token（U1–U3）**：✓ 通过。`digital-team.css` 新增 `.team-status.is-unavailable` 使用 `var(--color-content-muted)` / `var(--color-content-disabled)`，零紫粉、零 Hex。
- **`apps/*` 仅布局类与零原生控件（U4）**：✓ 通过。新增 `AgentInteractionConfigFields.tsx` 与改动的商家端/管理端页面全部复用 `@lingshu/ui`，`pnpm check:constraints` 全绿。
- **零抽屉 & 五类动作防漂移（U7/U8）**：✓ 通过。交接详情、审批详情、管理端员工配置均使用居中 `Modal`；交接卡仅保留 `INSPECT_NAV(modalKind: 'handoff_detail')`。
- **画廊状态矩阵（U5）**：✓ 通过。`AiTeamSection.tsx` 已迁移 `onAction` 并补齐 `ready` / `metered` / `unavailable` 三态展示。
- **文案去研发化（§1.6）**：✓ 通过。`CollabInspectModals.tsx:191-195` 已改为调用 `formatHandoffFailureMessage(detail.outcome.errorCode)`，无裸错误码或内部枚举暴露。

### 4.2 `web-design-guidelines` 离线逐行审计（`file:line`）

```text
## packages/ui/src/ai/agent-team-card.tsx
✓ pass

## packages/ui/src/ai/handoff-receipt-card.tsx
✓ pass

## packages/ui/src/ai/ai-chat-composer.tsx
✓ pass

## packages/ui/src/ai/digital-team.css
✓ pass

## apps/web-admin/src/gallery/sections/AiTeamSection.tsx
✓ pass

## apps/web-admin/src/pages/agents/detail/AgentInteractionConfigFields.tsx
✓ pass

## apps/web-admin/src/pages/agents/detail/AgentProfileModal.tsx
✓ pass

## apps/web-merchant/src/pages/agents/AgentsWorkspacePage.tsx
✓ pass

## apps/web-merchant/src/pages/agents/AgentsPresetsTab.tsx
✓ pass

## apps/web-merchant/src/pages/WorkbenchPage.tsx
✓ pass

## apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx
✓ pass

## apps/web-merchant/src/pages/workbench/CollabInspectModals.tsx
✓ pass

## apps/web-merchant/src/pages/approvals/ApprovalDetailModal.tsx
✓ pass
```

---

## 5. 未执行项与合并前注意事项

1. **[提交边界 · 必须]** 当前工作区包含 Feature 952 等其他未提交改动，执行 `git commit` 结项时需仅暂存 Feature 954 对应的 34 个源码/迁移文件、9 个测试文件与规格文档。
2. **[未执行 · 建议上线前抽检]** AC-08 提及的 1000 / 1280 / 1440 与 < 640 宽度下真实浏览器无横向滚动与窄屏会话栏收起/展开实测未在本次 CLI 评审中运行（已完成静态布局、单测与 `pnpm check:constraints` 核查）。
