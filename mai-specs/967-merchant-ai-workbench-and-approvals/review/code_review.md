# 967 代码评审报告：商家端多会话 AI 工作台与审批中心

> Feature：`967-merchant-ai-workbench-and-approvals` | 初审日期：2026-12-10 | **复评日期：2026-12-10** | 比较基线：`HEAD = 643debdd0eee4a1b38614ecdaed92630aaf15254`（`main`）+ 当前工作区未提交修改与未跟踪文件 | 有效需求来源：[PRD.md](../spec/PRD.md)（`standard`）· [TECH_DESIGN.md](../design/TECH_DESIGN.md)

## 1. 总体结论

**结论：建议合并（全部 3 项 P0、4 项 P1 与 8 项 P2 可访问性缺陷均已修复并通过复验，无未关闭合并阻断项）**

- **复评通过依据**：
  1. 初审检出的 **P0-1 / P0-2 / P0-3** 全部闭环并补充了专项回归单测（`workbench.test.tsx`、`approvals.test.tsx`、`a2ui-renderer.test.tsx`）。
  2. 初审检出的 **P1-1 / P1-2 / P1-3** 全部闭环（含 IME 组字保护、402 `BILLING_INSUFFICIENT_CREDITS` 原位注入 `credit_insufficient` 卡片且不锁死输入框、429 升级指引与 `retryLast` 透传 `fileIds`/`skillCodes`、算力余额 `<= 0` 触发脉搏、`temp_hire_confirm` 原地收敛、`HitlApprovalCard` 无权角色隐藏按钮并默认展示 CPY-05、消除抽屉重复提示条）。
  3. **P1-4** 已补齐真实 PG + Redis 端到端集成测试 [`merchant-workbench-approvals.pg-redis.integration.test.ts`](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/merchant-workbench-approvals.pg-redis.integration.test.ts)（5/5 全绿，含 `afterAll` 零残留清理），完整覆盖 967 后端 7 项增量契约与 AC-08 渐进授权。
  4. **P2 可访问性与动效审计**（`web-design-guidelines` 逐行清单 8 项）全部清零，`pnpm check:constraints`（L3 + U1–U5 + U7/U8 + T1/T2 + UI 规范校验）与 `pnpm typecheck`（27/27）全绿。

---

## 2. 评审范围、环境与验证证据

### 2.1 变更范围与基线

- **Git 基线**：`HEAD = 643debdd0eee4a1b38614ecdaed92630aaf15254`（`main`）。
- **已跟踪修改**：41 个文件，覆盖 `packages/shared`、`packages/db`、`packages/core-domains`、`packages/agent-runtime`、`packages/ui`、`apps/agent-worker`、`apps/api`、`apps/web-merchant`、`apps/web-admin/src/gallery/registry.ts`、`scripts/constraints/ui-rules.mjs` 等。
- **967 相关未跟踪文件**：`agent-projection.helpers(.test).ts`、`apps/api/test/merchant-workbench-approvals.pg-redis.integration.test.ts`、`a2ui-actions(.test).ts`、`agent-labels.ts`、`packages/ui/src/ai/{a2ui-basic-primitives,a2ui-business-cards,a2ui-renderer(.test),compliance-highlighted-text,compliance-rewrite-card,hitl-approval-card,liquid-action-button,workbench-primitives}.tsx`、`apps/web-merchant/src/api/{agent-api,sse-stream(.test)}.ts`、`apps/web-merchant/src/session/use-approval-badge.ts`、`apps/web-merchant/src/pages/{workbench/*,approvals/*}`。
- **工作区无关未跟踪资产（提交 967 时勿误纳入）**：`apps/api/scripts/provision-acceptance-accounts.ts`（973/974 验收脚本）、`mai-specs/968-capability-connectors-and-skills-ui/`。

### 2.2 复评真机与自动化验证记录

| 检查项 | 执行命令（工作目录：仓库根目录） | 结果 | 备注 |
|---|---|---|---|
| 真机基础设施 | 本地 Docker PG 16 (`localhost:5432`) + Redis (`localhost:6379`) | **通过** | 真实中间件直连，测试后零残留 |
| 工程与 UI 静态门禁 | `pnpm check:constraints` | **通过**（exit 0） | SQL: 19, TS: 839, UI: 355；16/16 约束单测（含 U7/U8、T1/T2）与 UI 规范校验通过 |
| 全仓类型检查 | `pnpm typecheck` | **通过**（exit 0） | 27/27 任务全绿 |
| `@lingshu/api` 967 真机集成测试 + 单测 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api exec vitest run test/merchant-workbench-approvals.pg-redis.integration.test.ts src/modules/agent/agent-projection.helpers.test.ts src/modules/agent/agent-hardening.test.ts` | **通过**（exit 0） | 3 文件 **11/11** 通过（含 967 后端 7 项增量契约 + AC-08 真实 PG+Redis 5/5） |
| `@lingshu/ui` | `pnpm --filter @lingshu/ui test` | **通过**（exit 0） | 15 文件 **101/101** 通过（含 `a2ui-renderer.test.tsx` 7/7 覆盖 P0-3 / P1-3） |
| `@lingshu/web-merchant` | `pnpm --filter @lingshu/web-merchant test` | **通过**（exit 0） | 19 文件 **86/86** 通过（含 `workbench.test.tsx` 9/9 与 `approvals.test.tsx` 3/3 覆盖 P0-1 / P0-2 / P1-1 / P1-2） |
| `@lingshu/shared`（967 契约） | `pnpm --filter @lingshu/shared exec vitest run src/a2ui-actions.test.ts src/a2ui-hitl-handoff.test.ts` | **通过**（exit 0） | 2 文件 **12/12** 通过（存量无关的 `model-runtime.test.ts` 归因 978 历史存量） |

### 2.3 验收条件（AC-01 ~ AC-11）复评核对矩阵

| AC | 复评状态 | 对应证据 |
|---|---|---|
| AC-01（多会话生命周期与单多店防 403） | **通过** | `workbench-rules.ts` 覆盖单多店映射；`workbench.test.tsx` 验证 `?sessionId=` 仅触发 1 次详情加载（P0-1 已闭环） |
| AC-02（意图组装器、SSE 续流与单轴流） | **通过** | `sse-stream.test.ts` 4/4；`WorkbenchComposer.tsx` 已补 IME `isComposing` 保护（P1-1）；`retryLast` 透传 `fileIds`/`skillCodes`（P1-2） |
| AC-03（合规高亮、5 类动作与 A2UI 回放） | **通过** | `a2ui-renderer.tsx` 阻断 `lingshu.basic` 业务卡提权（P0-3）；真机集成测试验证 `getSessionDetail` 合并 `hitl_approval.resolvedState` 与 `a2uiAction` 护栏（P1-4） |
| AC-04（对话流原位 HITL、改稿与偏好反馈） | **通过** | `a2ui-renderer.test.tsx` 验证改稿沉淀偏好直达、无权角色隐藏按钮并默认展示 CPY-05（P1-3）；真机集成测试验证 `decideApproval` 返回 `preferenceCreatedId` 并落盘 PG |
| AC-05（LITE 临时雇佣确认卡） | **通过** | `TempHireConfirmCard` 有状态组件裁决后原地收敛锁定按钮，`a2ui-renderer.test.tsx` 已复验（P1-3） |
| AC-06（AI 偏好居中 Modal 与三角色隔离） | **通过** | `AiPreferenceModal.tsx` 居中 Modal、1000 Token 估算、三角色权限与单店默认 `STORE` 对齐 |
| AC-07（审批中心角色分流、临期置顶与连续清零） | **通过** | `ApprovalDetailDrawer` / `ApprovalInspectModal` 补齐 `key` 消除状态串扰（P0-2），`approvals.test.tsx` 验证连续审批 2 条待审单；真机测试验证 `expires_asc` 临期置顶与可读投影 |
| AC-08（渐进授权规则与撤回） | **通过** | `ProgressiveTrustTab.tsx` 前端完整，真机集成测试验证 `PUT/GET /agent/progressive-trust` 持久化 |
| AC-09（侧栏角标 30s 轮询与可见性暂停） | **通过** | `use-approval-badge.ts` 与 `merchant-nav.test.ts` 通过；真机测试验证 `pending-count` 排除他人 `USER_PERSONAL` 且执行专员返 0 |
| AC-10（402/429/熔断/冻结/离线/切店防呆） | **通过** | 余额 `<= 0` 触发首屏脉搏，402 原位注入 `credit_insufficient` 卡片且不锁死发送态，429 展示升级指引并保留重试（P1-2） |
| AC-11（UI 门禁、多分辨率与可访问性审计） | **通过（自动化）** | `pnpm check:constraints` 全绿；`web-design-guidelines` 逐行审计全部 `✓ pass`（P2-1 已清零）；多视口浏览器走查见 V-02 |

---

## 3. 关键发现与复评闭环记录

| 编号 | 级别 | 复评状态 | 修复位置与复验依据 |
|---|---|---|---|
| **P0-1** | P0 | **已关闭** | [useWorkbenchController.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/useWorkbenchController.ts#L50-L53) 改用 `onRefreshBadgeRef`、`initialLoadedSessionRef` 与 `useMemo` 稳定化 `directApiHandlers`；`workbench.test.tsx` 验证 `?sessionId=sess_1` 仅触发 1 次 `getSessionDetail`。 |
| **P0-2** | P0 | **已关闭** | [ApprovalDetailDrawer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/approvals/ApprovalDetailDrawer.tsx#L162) 补 `key={approval.id}`，[ApprovalInspectModal.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/ApprovalInspectModal.tsx#L110) 补 `key={detail.id}`；`approvals.test.tsx` 验证连续审批 2 条待审单状态零串扰。 |
| **P0-3** | P0 | **已关闭** | [a2ui-renderer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/ai/a2ui-renderer.tsx#L247-L259) 严格要求 `allowBusinessFromServer && surface.catalogId === 'lingshu.business'` 才允许渲染业务卡，否则安全降级为纯文本摘要；`a2ui-renderer.test.tsx` 反例验证通过。 |
| **P1-1** | P1 | **已关闭** | [WorkbenchComposer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx#L125-L128) 在 `handleKeyDown` 入口增加 `e.nativeEvent.isComposing \|\| e.keyCode === 229` 保护；`workbench.test.tsx` 复验通过。 |
| **P1-2** | P1 | **已关闭** | [WorkbenchPage.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/WorkbenchPage.tsx#L99) 改为 `creditBalance <= 0`；[useWorkbenchController.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/useWorkbenchController.ts#L377-L445) 在 402 时向消息流原位追加 `credit_insufficient` 卡片并保持输入框可用，429 展示升级指引并支持 `retryLast` 透传 `fileIds`/`skillCodes`，建会话失败自动恢复草稿；`workbench.test.tsx` 复验通过。 |
| **P1-3** | P1 | **已关闭** | [a2ui-business-cards.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/ai/a2ui-business-cards.tsx#L24-L115) 抽出有状态 `TempHireConfirmCard` 支持原地收敛；[hitl-approval-card.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/ai/hitl-approval-card.tsx#L223-L309) 在 `!canDecide` 时隐藏底部按钮并默认展示 CPY-05；[ApprovalDetailDrawer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/approvals/ApprovalDetailDrawer.tsx#L154-L174) 移除重复警告条；`a2ui-renderer.test.tsx` 复验通过。 |
| **P1-4** | P1 | **已关闭** | 新增 [merchant-workbench-approvals.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/merchant-workbench-approvals.pg-redis.integration.test.ts)，在真实 PG+Redis 下 5/5 通过覆盖 `pending-count`、`GET /approvals`（筛选/临期排序/分页/可读投影）、`skills?includeOfficial=true&enabledOnly=true`、`POST /messages`（`a2uiAction` 护栏 + `selectedSkillCodes` 透传）、`chat_attachment` 预签名、`decideApproval` `preferenceCreatedId`、`getSessionDetail` 合并 `resolvedState` 与渐进授权，并在 `afterAll` 彻底清理测试数据。 |

---

## 4. 双 UI 规范与 `web-design-guidelines` 复评审计

### 4.1 `lingshu-ui-ux v4` 复核

- **通过项**：零紫粉色值（U1–U3 全绿）；`apps/web-merchant` 零视觉原子类与零原生表单控件（U4 全绿）；工作台零抽屉（U7 全绿）；A2UI 零直调网络（U8 全绿）；新增 15 个 `@lingshu/ui` 可视组件全部登记至 `apps/web-admin/src/gallery/registry.ts`（U5 全绿）；列表/详情均以可读名称为主展示，无裸 ID 替代业务名称。
- **非阻断备注**：[WorkbenchPage.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/WorkbenchPage.tsx#L86) 首屏脉搏带「待拍板」直接跳转 `/approvals` 审批中心，体验清晰无阻断，可按后续体验评审决定是否改为工作台内居中 Modal 快审。

### 4.2 `web-design-guidelines` 复评逐行清单

```text
## apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx
✓ pass（IME isComposing 保护已补齐；role="listbox" 选项已补 role="option" 与 aria-selected）

## apps/web-merchant/src/pages/WorkbenchPage.tsx
✓ pass（预览 <img> 已补显式 width/height 防 CLS）

## packages/ui/src/ai/liquid-action-button.tsx
✓ pass（Loader2 已改为 motion-safe:animate-spin）

## packages/ui/src/ai/compliance-rewrite-card.tsx
✓ pass（折叠 PASS 字段切换按钮已补 aria-expanded）

## packages/ui/src/ai/workbench-primitives.tsx
✓ pass（状态圆点已补 role="img" 配合 aria-label）

## packages/ui/src/ai/hitl-approval-card.tsx
✓ pass（输入框 placeholder 均已补尾随 "…"）

## apps/web-merchant/src/pages/workbench/AiPreferenceModal.tsx
✓ pass（输入框 placeholder 均已补尾随 "…"）

## packages/ui/src/ai/a2ui-basic-primitives.tsx
✓ pass（Select 标签已改为 <label htmlFor={selectId}> 并绑定 SelectInput id）

## apps/web-merchant/src/pages/approvals/ApprovalsTableSection.tsx
✓ pass

## apps/web-merchant/src/pages/approvals/ProgressiveTrustTab.tsx
✓ pass
```

---

## 5. 待验证事项与非阻断建议

| 编号 | 说明 | 建议动作 | 是否影响合并 |
|---|---|---|---|
| V-01 | 967 后端 7 项增量契约真机 PG+Redis 集成测试（P1-4） | **已完成**（5/5 全绿） | 否（已关闭） |
| V-02 | 多视口（1000 / 1280 / 1440 / 1920）浏览器实测与真实流式 SSE 断线重连人工走查（AC-02 / AC-11） | 提测或发布前启动前后端 dev server 做一次多角色与多视口浏览器走查 | 否（自动化门禁与单测/集成测试均已通过） |
| V-03 | `packages/shared/src/model-runtime.test.ts`（978）有 2 项存量失败 | 独立跟进修复，不归因于 967 | 否（历史存量） |

- **提交范围隔离提醒**：结项提交 967 时请勿纳入无关未跟踪文件 `apps/api/scripts/provision-acceptance-accounts.ts` 与 `mai-specs/968-capability-connectors-and-skills-ui/`。
