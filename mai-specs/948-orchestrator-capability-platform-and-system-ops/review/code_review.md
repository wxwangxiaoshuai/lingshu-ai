# 948: AI 总管家插件化能力底座、全局自省与首批系统操作闭环 代码评审报告

> Feature：948 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（[BRIEF.md](../BRIEF.md)） | 技术方案：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) | 方案评审：[review/design_review.md](./design_review.md) | 初审日期：2026-12-17 | **复评日期：2026-12-17**

## 1. 总体结论

**复评结论：建议合并（初审全部 1 项 P0、2 项 P1、1 项 P2 缺陷已修复闭环，V-01 ~ V-03 真机 PG 集成验收全部实跑通过，无剩余交付阻塞）**

**核心依据**：
1. 初审识别的 **CR-01（P0）**、**CR-02（P1）**、**CR-03（P1）** 与 **CR-04（P2）** 已按最小有效方案全部修复并通过源码调用链与真机测试复核。
2. 合并前置验证缺口 **V-01 ~ V-03** 均已补齐真实 PG16 自动化集成测试并实跑通过（测试数据 `afterAll` 彻底清理，零残留）。
3. `pnpm check:constraints`（SQL:42 / TS:1218 / UI:553 / T1-T2 / U1-U8 / UI 规范校验 16/16）、9 个受影响包 `typecheck`、全部单测（22/22）与真机 PG+Redis 集成测试（`agent-worker` 5/5、`kb` 12/12、`api` 5/5）全部零失败通过；`web-design-guidelines` 离线逐行审计 P0/P1/P2 清零。

---

## 2. 范围与证据（复评基线）

### 2.1 比较基线与工作区指纹

- **Git HEAD**：`664e585`（`main` 分支）
- **复评变更范围**：工作区 45 个已修改文件（`+1039 / -169`）+ 新增源码/迁移/画廊/测试文件（含本次复评新增的 `OrchestratorSystemCardsSpecimen.tsx`、`sys-kb-governance.pg.integration.test.ts`、`agent-cross-session-approval-replay.pg.integration.test.ts`）
- **复评工作区 Diff SHA-256 指纹**：`2c3ab1b79601c51489e35595bcb836634551f6a86feb87a937a896b897a0ff44`
- **个人偏好记忆**：未检测到额外场景覆盖，严格按项目 `AGENTS.md` 与 `my-review-code` 契约执行。

### 2.2 复评已执行检查与命令证据

| 检查项 | 命令与目标 | 退出码 | 结果观察 |
|---|---|---|---|
| L3 工程约束与 UI/多租户门禁 | `pnpm check:constraints` | `0` | SQL:42 / TS:1218 / UI:553 全绿；T1/T2/U1–U8 与 UI 规范校验 16/16 通过 |
| 受影响包构建 | `pnpm --filter @lingshu/{kb,agent-runtime,ui} build` | `0` | 3/3 包编译通过 |
| 9 包 TypeScript 类型检查 | `pnpm --filter @lingshu/{shared,db,kb,agent-runtime,ui,api,agent-worker,web-merchant,web-admin} typecheck` | `0` | 9/9 包零类型错误 |
| Feature 948 单元测试 | `vitest run`（`shared` 4 + `agent-runtime` 14 + `ui` 4） | `0` | 22/22 用例通过（含 `allowedRoles` 剪枝、`beforeHitlGuard`、`aria-expanded`） |
| 系统能力包 & `sys_kb` 真机 PG 集成测试 | `TEST_DATABASE_URL=... pnpm --filter @lingshu/agent-worker test src/system-packs/orchestrator-system-packs.pg.integration.test.ts src/system-packs/sys-kb-governance.pg.integration.test.ts` | `0` | 2 文件 5/5 通过（白板 CAS、`sys_approval_list` 专员 `pendingCount=0`、`sys_nav_open`、`sys_overview_snapshot`、**V-01**、**V-02**、**CR-02**、**CR-03**） |
| `@lingshu/kb` 真机 PG+Redis 测试 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/kb test` | `0` | 4 文件 12/12 通过（零回归） |
| `@lingshu/api` 跨会话回放 & HITL/Skill 真机测试 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api test test/agent-cross-session-approval-replay.pg.integration.test.ts test/agent-hitl-presets-skills-replay.pg-redis.integration.test.ts` | `0` | 2 文件 5/5 通过（**V-03** 跨会话审批卡终态水合 + 既有 4 用例零回归） |

### 2.3 验收条件（AC-01 ~ AC-09）覆盖矩阵（复评终态）

| AC | 覆盖状态 | 实现与复评证据 | 剩余说明 |
|---|---|---|---|
| **AC-01** 插件注册、按需加载与权限前置剪枝 | **通过** | `system-capability-pack.ts`（含 `allowedRoles`）、`engine-prepare.ts`、`step-loop-tools.ts`、`system-capability-pack.test.ts` | `store_manager` 剪枝自动隐藏 `sys_kb_mount_platform` / `sys_kb_unmount_platform` |
| **AC-02** 动静分离全局自省与经营脉搏 | **通过** | `orchestrator-introspection.plugin.ts`、`introspection-adapter.ts`、`sys-overview.pack.ts`、`orchestrator-introspection.test.ts` | 静态预算 ≤ 1200 字、动态尾注 Layer 5、无 `billing.view` 零积分泄露 |
| **AC-03** 多知识库花名册与 `kb_search` 受控收窄 | **通过** | `kb-roster.port.ts`、`builtin-tools.ts`、`kb-search.service.ts` | `SCOPED` 空 `bizScopes` 越权封堵已到位 |
| **AC-04** 多步规划白板持久化与原位重试 | **通过** | `plan-board-tools.ts`、`plan-board-card.tsx`、`WorkbenchMessageFeed.tsx`、`orchestrator-system-packs.pg.integration.test.ts` | PG CAS 持久化与前端组件单测均已覆盖 |
| **AC-05** `sys_kb` 随口转 Q&A、附件入库与 409/防误写 | **通过** | `apps/agent-worker/src/server.ts`、`sys-kb.pack.ts`、`kb-management.service.ts`、`sys-kb-governance.pg.integration.test.ts` | CR-01/CR-03 已关闭；PDF+PNG 图片入库、409 重复、非法 MIME 422、`audit_logs` 真机全通 |
| **AC-06** `sys_kb` 检索诊断与切片原位微调 L2 闭环 | **通过** | `tool-plane.ts`（`beforeHitlGuard`）、`sys-kb.pack.ts`、`sys-kb.helpers.ts`、`kb-chunk-edit-confirm-card.tsx`、`sys-kb-governance.pg.integration.test.ts` | CR-02 与 V-01/V-02 已关闭；越权/余额不足零脏审批、L2 行内微调跨 Worker 恢复、仅下游扣 1 笔防双扣真机全通 |
| **AC-07** `sys_approval` 原位办审批与安全红线 | **通过** | `sys-approval.pack.ts`、`approval-policy.ts`、`agent-session-snapshot.service.ts`、`orchestrator-system-packs.pg.integration.test.ts`、`agent-cross-session-approval-replay.pg.integration.test.ts` | 专员 `pendingCount=0`、`myPendingRequestCount=1` 与跨会话审批卡刷新回放水合真机全通 |
| **AC-08** `sys_nav` 白名单深链导航与目标页落位 | **通过** | `system-capability-pack.ts`、`sys-nav.pack.ts`、`deep-link-nav-card.tsx`、`MerchantKnowledgePage.tsx`、`ApprovalsPage.tsx` | 角色剪枝与目标页 query 白名单落位完整 |
| **AC-09** 双 UI 门禁、画廊登记与离线 a11y 审计 | **通过** | `apps/web-admin/src/gallery/registry.ts`、`OrchestratorSystemCardsSpecimen.tsx`、`AiTeamSection.tsx`、`pnpm check:constraints`、`web-design-guidelines` | 4 张新业务卡多态矩阵已落地画廊，a11y 零缺陷 |

---

## 3. 历史发现关闭记录

| 编号 | 级别 | 状态 | 复评关闭依据 |
|---|---|---|---|
| **CR-01** | P0 | **已关闭** | [apps/agent-worker/src/server.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/server.ts#L129-L157) 已实例化 `kbManagementService = createKbManagementService(...)` 并传入 `buildAgentWorkerApp`，9 包 typecheck 与 `sys-kb-governance.pg.integration.test.ts` 实跑通过。 |
| **CR-02** | P1 | **已关闭** | [types.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/types.ts#L67-L71)、[system-capability-pack.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/system-capability-pack.ts#L99-L102)、[tool-plane.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/tool-plane.ts#L644-L654) 新增 `allowedRoles` 剪枝与 Step 4 `beforeHitlGuard`；[sys-kb.pack.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-kb.pack.ts#L317-L490) 与 [sys-kb.helpers.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-kb.helpers.ts#L36-L65) 为 5 个 L2 工具与切片确认卡构建器补齐对象级写权与归属校验；单测与真机 PG 负例验证 `store_manager` 越权返回 `AUTH_FORBIDDEN` 且 `hitl_approvals` 零新增。 |
| **CR-03** | P1 | **已关闭** | [kb-management.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-management.service.ts#L151-L190) 的 `resolveConfirmedKbUploadFile` 在 `allowChatAttachment` 受控降级路径自动按真实 MIME 区分 `IMAGE` / `FILE` 并校验对应白名单与体积上限，`submitDocument` 落库与入队统一采用 `resolvedSourceType`；[sys-kb.pack.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-kb.pack.ts#L66-L71) 增加可选 `sourceType`；真机 PG 测试已覆盖 PDF、PNG 图片入库与非法 MIME 422 拦截。 |
| **CR-04** | P2 | **已关闭** | 新增 [OrchestratorSystemCardsSpecimen.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/gallery/sections/OrchestratorSystemCardsSpecimen.tsx) 并接入 [AiTeamSection.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/gallery/sections/AiTeamSection.tsx#L366)；[sys-approval.pack.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-approval.pack.ts#L77-L120) 拆分 `actionablePendingCount`（`pendingCount`）与 `myPendingRequestCount`；[kb-chunk-edit-confirm-card.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/ai/kb-chunk-edit-confirm-card.tsx#L78-L90) 补齐 `aria-expanded={editing}` 与 `"暂不修改"` 文案。 |

**复评新增关键发现**：无 P0 / P1 / P2 缺陷。

---

## 4. 双 UI 门禁与离线可访问性审计摘要（复评终态）

### 4.1 `lingshu-ui-ux` 核查

- **全部通过**：零紫粉系色值、除 `tokens.css` 外零十六进制、业务层（`apps/web-merchant` 与 `apps/web-admin`）零原生表单/按钮控件与零 U4 样式类、工作台零 `Drawer`、4 张新业务卡全部包裹 `LiquidSurfaceFrame` 且动作 100% 收口于 5 类预置契约、画廊多态矩阵已落地、文案对齐 COPY-05（`"暂不修改"`）。

### 4.2 `web-design-guidelines` 逐行离线审计（`file:line`）

```text
## packages/ui/src/ai/plan-board-card.tsx
✓ pass

## packages/ui/src/ai/kb-ingest-summary-card.tsx
✓ pass

## packages/ui/src/ai/kb-chunk-edit-confirm-card.tsx
✓ pass（已补齐 aria-expanded={editing} 与 "暂不修改" 文案，0 缺陷）

## packages/ui/src/ai/deep-link-nav-card.tsx
✓ pass

## apps/web-admin/src/gallery/sections/OrchestratorSystemCardsSpecimen.tsx
✓ pass（仅使用布局类与 @lingshu/ui 语义组件，0 U4/a11y 违例）
```

---

## 5. 待验证事项关闭状态

| 编号 | 状态 | 复评实跑证据 |
|---|---|---|
| **V-01** | **已通过** | `apps/agent-worker/src/system-packs/sys-kb-governance.pg.integration.test.ts`（`V-01` 用例）：真实 `KbManagementService` + PG16 验证 `sys_kb_add_qa`、PDF & PNG `chat_attachment` 入库、409 重复拦截、非法 MIME 422、`audit_logs` 写入与余额不足 Step 1 拦截零脏审批。 |
| **V-02** | **已通过** | `apps/agent-worker/src/system-packs/sys-kb-governance.pg.integration.test.ts`（`CR-02 + V-01/V-02` 用例）：真实 PG16 验证 L2 `sys_kb_update_chunk` 挂起生成 `kb_chunk_edit_confirm` 卡片 → `APPROVED_WITH_EDITS` 行内微调 → 跨 Worker `ensureDynamicToolLoaded` 重装 `sys_kb` → `executeApprovedTool` 更新 PG 切片正文，且 ToolPlane 零 Hold/Commit、下游仅扣费 1 笔。 |
| **V-03** | **已通过** | `apps/api/test/agent-cross-session-approval-replay.pg.integration.test.ts`：真实 PG16 验证总管家会话快照刷新回放经 `hitlApprovalRepository.findByIds` 水合跨会话已批准审批单终态 `APPROVED`，不复活操作按钮。 |

---

## 6. 下一步建议

Feature 948 代码评审流程已通过（无未关闭交付阻塞），且全部自动化单测、L3 约束门禁、9 包类型检查与 V-01 ~ V-03 真机 PG+Redis 集成测试均已实跑通过。

- **优先下一步**：如确认验收无误，可指令将 Feature 948 结项（更新 `BRIEF.md` 为 `Phase: done`、移入 `mai-specs/ROADMAP.md` 已完成区并按工程宪章自动执行本地 `git commit`，不自动 `git push`）。
