# 947 代码评审报告

> 评审对象：Feature 947（`947-orchestrator-system-write-packs-and-business-memory`）实现代码 | 需求依据：[PRD.md](../spec/PRD.md)、[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[design_review.md](design_review.md) | 初评日期：2026-12-17 | **复评日期：2026-12-17（Round 2）** | 比较基线：工作区相对 `HEAD`（`f244d09`）

---

## 1. 总体结论

**结论：有条件合并（Round 2 复评通过，全部 P0/P1 阻断项与双 UI 门禁可访问性缺陷已清零）**

**核心依据**：
- **全部阻断缺陷已闭环**：Round 1 提出的 1 项 P0（CR-01）与 4 项 P1（CR-02 ~ CR-05）、6 项 `web-design-guidelines` 可访问性/格式化缺陷、以及 P2 #1（冻结门店启用成员前置预检）均已完成最小有效修复并通过回归测试验证；
- **全仓构建、类型与约束门禁全绿**：`pnpm check:constraints`（U1–U5、U7–U8、T1–T2 及 16/16 规则自测）、全仓 16 包 `pnpm typecheck` 与 `pnpm build`、Runtime/UI/API 单测（11/11）、以及真机 PG+Redis 集成测试（4/4，含并发冲突与 `beforeHitlGuard` 反例，零残留清理）均以退出码 `0` 通过；
- **合并条件 / 剩余未执行项**：见 §5（真实浏览器端到端走查及部分增量业务测试场景尚未在浏览器侧执行，由编排者/用户按需安排 `my-create-test-plan` 或手工验收，不构成代码合并阻断）。

---

## 2. 范围与证据

### 2.1 审查范围与版本基线
- **Git 基线**：`HEAD` = `f244d09`（`main`），审查对象为当前工作区全部 947 相关改动（含 Round 2 修复涉及的 `packages/db`、`packages/core-domains`、`packages/ui`、`apps/agent-worker`、`apps/api`、`apps/web-merchant`）。
- **重点核查链路**：DB 迁移 `0042` 与记忆仓储、Runtime HITL/记忆适配器与动态 OAuth `ToolPlane`、API 审批裁决与会话回放水合、4 个系统能力包预检/执行/卡片构建、共享领域服务下沉边界、`packages/ui` 新增 3 卡与 `AiPreferenceModal` / `BusinessProfileTab`。

### 2.2 已执行命令与结果（Round 2 复评实测）

| 检查项 | 命令 | 退出码 | 结果摘要 |
|---|---|---|---|
| 全仓约束门禁 | `pnpm check:constraints` | `0` | 通过（SQL: 43, TS: 1260, UI: 559；U1–U5、U7–U8、T1–T2 全绿，16/16 规则自测通过） |
| 全仓类型检查与构建 | `pnpm typecheck && pnpm build` | `0` | 16/16 包 `typecheck` 与 `build` 全部通过（含 `@lingshu/agent-worker`、`@lingshu/api`、`@lingshu/ui`、`@lingshu/web-merchant`、`@lingshu/web-admin`） |
| Runtime & UI 单测 | `pnpm --filter @lingshu/agent-runtime test src/adapters/memory-slot-and-approval-policy.test.ts && pnpm --filter @lingshu/ui test src/ai/orchestrator-write-cards.test.tsx` | `0` | 8/8 用例全部通过（含相对邀请链接拼接 `origin` 复制断言与 `<label>` 单命中目标断言） |
| API 文件路由单测 | `pnpm --filter @lingshu/api test src/modules/file/admin-file.routes.test.ts` | `0` | 3/3 用例全部通过（覆盖 `FileService` 新增只读预检契约） |
| 947 真机 PG+Redis 集成测试 | `TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=redis://localhost:6379/0 pnpm --filter @lingshu/agent-worker test src/system-packs/orchestrator-write-packs.pg-redis.integration.test.ts` | `0` | 4/4 用例全部通过（含并发批量黑名单冲突防 `25P02`、置顶超 2 席前置拦截、非法 `chatFileId` 前置拦截、确认卡中文员工名断言；`afterAll` 清理 PG/Redis 零残留） |

### 2.3 验收标准（AC-01 ~ AC-06）覆盖对照

| AC | 核心要求 | 实现状态 | 证据与缺口 |
|---|---|---|---|
| **AC-01** | `sys_store_team` 角色剪枝、直建成员零明文密码、L3 强审批、删除门店引导 | **已满足（核心）** | 剪枝、L3 硬红线、邀请链接完整 URL 复制（CR-04 已闭环）及冻结门店启用成员前置预检均通过；增量集成测试缺口见 §5 |
| **AC-02** | `sys_agent_ops` KB 绑定、私有技能与置顶预检、删技能 L3、OAuth 原位授权与密钥拦截 | **已满足（核心）** | 单员工置顶 2 席上限 `beforeHitlGuard` 前置拦截（CR-03）与确认卡中文员工名（CR-05）已真机 PG 实测通过；动态 OAuth `SUSPEND_AUTH` 端到端集成测试见 §5 |
| **AC-03** | `sys_compliance` 批量黑名单去重配额、触达时段、带图白名单转存 | **已满足** | `ON CONFLICT DO NOTHING` 并发防 `25P02`（CR-02）、`submit_whitelist` 的 `chatFileId` 前置预检（CR-03）与 `promoteChatAttachmentToScene` 均真机 PG 实测通过 |
| **AC-04** | 双层记忆分层写入（经营画像 L2 勾选微调 + 个人偏好 L1 静默撤销） | **已满足（核心）** | 跨用户同 `topicKey`、原位覆写、幂等撤销与前端组件单测均通过；`APPROVED_WITH_EDITS` 防越权篡改 API 层集成测试见 §5 |
| **AC-05** | 多店画像覆写、子 Agent 透传、跨用户个人偏好物理隔离、≤1500 Tokens 确定性 | **已满足** | 单测与真机 PG 集成测试均已覆盖并验证通过 |
| **AC-06** | 「画像与偏好」固定视口弹窗、单多店自适应、双 UI 门禁 | **代码已满足** | Tab 3 行内编辑、启停/删除/编辑后容量条同步刷新、`Intl.DateTimeFormat` 与 `Intl.NumberFormat` + `tabular-nums`、双 UI 门禁全部通过；浏览器实测见 §5 |

---

## 3. 关键发现（Round 1 → Round 2 闭环追踪）

### [CR-01] `P0` · ~~阻断合并~~ → **已关闭（Round 2 复核通过）**
- **位置**：[orchestrator-write-packs.pg-redis.integration.test.ts:241](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/orchestrator-write-packs.pg-redis.integration.test.ts#L241)
- **修复与复核依据**：已将 mock loader 方法名对齐 `ComplianceSnapshotLoaderPort.load` 并补齐 `logger` 参数；同步补齐 [admin-file.routes.test.ts:24](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/file/admin-file.routes.test.ts#L24) 新增方法 mock。实测全仓 `pnpm typecheck && pnpm build` 退出码 `0`。

### [CR-02] `P1` · ~~阻断合并~~ → **已关闭（Round 2 复核通过）**
- **位置**：[compliance-tenant.repository.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/compliance-tenant.repository.ts)、[compliance-merchant.service.ts:316-341](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/compliance/compliance-merchant.service.ts#L316-L341)
- **修复与复核依据**：仓储层新增 `createTenantEntryIgnoreDuplicate`（使用 `.onConflictDoNothing().returning()`），服务层移除事务内 `try/catch 23505`，从 PG 协议层彻底避免触发 `25P02` 事务中止。已在真机 PG 集成测试中并发写入交集词条并验证后续词条与审计日志正常提交（退出码 `0`）。

### [CR-03] `P1` · ~~阻断合并~~ → **已关闭（Round 2 复核通过）**
- **位置**：
  1. [sys-agent-ops.pack.ts:246-298](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-agent-ops.pack.ts#L246-L298)（`sys_agent_upsert_private_skill`）
  2. [file.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/file/file.service.ts)、[compliance-merchant.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/compliance/compliance-merchant.service.ts)、[sys-compliance.pack.ts:311-328](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-compliance.pack.ts#L311-L328)（`sys_compliance_submit_whitelist`）
- **修复与复核依据**：
  1. `sys_agent_upsert_private_skill.beforeHitlGuard` 已按 `pinnedAgentCodes` 查询当前已置顶技能（排除更新自身），超 `TENANT_AGENT_PINNED_SKILL_MAX`（2 席）前置抛出 `AGENT_PINNED_SKILL_LIMIT_EXCEEDED`；
  2. `FileService` 已提取只读校验 `validateChatAttachmentForScene`（`promoteChatAttachmentToScene` 内部复用零逻辑漂移），`compliance-merchant.service.ts` 暴露 `validateWhitelistChatAttachment`，`sys_compliance_submit_whitelist.beforeHitlGuard` 已前置核验 `chatFileId` 归属、`CONFIRMED`、`chat_attachment`、MIME 与大小。
  - 两项均已在真机 PG 集成测试中补充反例断言并验证通过。

### [CR-04] `P1` · ~~阻断合并~~ → **已关闭（Round 2 复核通过）**
- **位置**：[resolve-url.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/utils/resolve-url.ts)、[system-op-confirm-card.tsx:48](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/ai/system-op-confirm-card.tsx#L48)
- **修复与复核依据**：在 `packages/ui/src/utils/resolve-url.ts` 封装 `resolveShareableUrl`（同时严格遵守门禁 `U8-ai-no-direct-network`，`packages/ui/src/ai/**` 零 `window.location`），对相对路径 `/invite/...` 自动拼接当前站点 `origin`。已在 [orchestrator-write-cards.test.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/ai/orchestrator-write-cards.test.tsx) 补充 `RECEIPT` 复制断言并通过。

### [CR-05] `P1` · ~~重要~~ → **已关闭（Round 2 复核通过）**
- **位置**：
  1. [sys-agent-ops.pack.ts:61-94](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-agent-ops.pack.ts#L61-L94)
  2. [AiPreferenceModal.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/AiPreferenceModal.tsx)
  3. [BusinessProfileTab.tsx:20-31,185](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/BusinessProfileTab.tsx#L20-L31)
- **修复与复核依据**：
  1. `sys_agent_upsert_private_skill` 与 `sys_agent_update_kb_binding` 确认卡均已通过 `getAiAgentDisplay(code).name` 映射中文员工名，真机集成测试已断言不含裸 `agentCode`；
  2. `AiPreferenceModal` 已为个人偏好与可编辑团队规范补齐行内编辑态（调 `merchantAgentApi.updateMemory`），并在启停、编辑、删除成功后调用 `refreshMemories()` 同步刷新 `items` 与 `tokenBreakdown`；
  3. `BusinessProfileTab` 已改用 `Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })` 替代硬编码 UTC 字符串截取。

---

## 4. 双 UI 门禁专项复审（Round 2）

### 4.1 `lingshu-ui-ux` 视觉与体验门禁核查
- **全部通过**：零紫粉系色值、三层语义 Token、`apps/web-merchant` 零原生表单控件、零 `Drawer`（`AiPreferenceModal` 采用 `Modal size="lg" viewport="stable" scroll="pane"` 锁高固定视口）、A2UI 五类动作严格收口、新增 3 个组件已登记画廊 `registry.ts`、确认卡已消除裸 `agentCode`、`pnpm check:constraints`（U1–U5、U7–U8、T1–T2）全绿。

### 4.2 `web-design-guidelines` 离线逐行审计（Round 2 复核）

```text
## packages/ui/src/banner.tsx
✓ pass（InlineCallout 支持 aria-live 透传）

## packages/ui/src/ai/system-op-confirm-card.tsx
✓ pass（errorMsg InlineCallout 已补 aria-live="polite"；RECEIPT 相对路径经 resolveShareableUrl 拼接 origin）

## packages/ui/src/ai/business-profile-update-card.tsx
✓ pass（Checkbox 已通过 label prop 与 item.label 合并为单命中目标 <label htmlFor>；errorMsg InlineCallout 已补 aria-live="polite"）

## packages/ui/src/ai/personal-memory-notice-bar.tsx
✓ pass（errorMsg span 已补 role="alert" aria-live="polite"）

## apps/web-merchant/src/pages/workbench/BusinessProfileTab.tsx
✓ pass（updatedAt 已改用 Intl.DateTimeFormat('zh-CN', ...) 格式化）

## apps/web-merchant/src/pages/workbench/AiPreferenceModal.tsx
✓ pass（tokenBreakdown 计数已使用 Intl.NumberFormat('zh-CN') + Text mono tabular-nums；启停/编辑/删除后同步刷新 breakdown；行内编辑按钮带明确 aria-label）
```

---

## 5. 待验证事项与测试缺口（非代码阻断，供按需补测/验收）

- **开发测试与业务验收缺口（回传编排者决定是否调用 `my-create-test-plan`）**：
  1. **权限防篡改反例（对应设计评审 §5）**：补充 `agent-hitl.service.ts#decideApproval` 真机集成测试，验证店长/专员对老板 `TENANT` 级经营画像审批单执行批准或 `APPROVED_WITH_EDITS` 篡改均被 403 拦截且 DB 零变更；
  2. **`sys_store_team` & `sys_agent_ops` 扩展真机闭环**：补充直建成员（含 `smsSent=false` 降级回执）、L3 冻结门店/重置密码踢下线、动态 OAuth `SUSPEND_AUTH` 挂起与回调唤醒集成测试；
  3. **浏览器端到端走查（AC-06）**：尚未在真实浏览器中验证单店老板/多店老板/多店店长/门店专员 4 种身份在「画像与偏好」弹窗中的锁高无抖动、未保存离开防丢字弹窗与窄窗响应式表现。

---

## 6. 其他非阻断建议（P2）

1. ~~[sys-store-team.pack.ts:387-390](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-store-team.pack.ts#L387-L390)~~：**已顺手闭环**（`sys_team_enable_member.beforeHitlGuard` 已补充检查 `target.storeStatus === 'FROZEN'`）。
2. **[AiPreferenceModal.tsx:336](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/AiPreferenceModal.tsx#L336)**：后续可将顶部单色 `<Progress>` 进一步升级为语义化三段占比条（经营画像 / 团队规范 / 个人偏好），更贴合 PRD UI-04（非阻断）。
