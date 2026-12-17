# 948: AI 总管家插件化能力底座、全局自省与首批系统操作闭环 技术方案评审报告

> Feature：948 | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) · [CODE_DESIGN.md](../design/CODE_DESIGN.md) · [TECH_DESIGN.html](../design/TECH_DESIGN.html) | 有效需求来源：[PRD.md](../spec/PRD.md)（[BRIEF.md](../BRIEF.md)） | 代码基线：`main@6d6032e` | 初评日期：2026-12-17 | 复评日期：2026-12-17

## 1. 总体结论

**复评结论：通过（初评全部 3 项 P0、3 项 P1 与 2 项 P2 均已闭环修复，可进入编码实施）**

**复评核心依据**：
对照 [TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md)、[TECH_DESIGN.html](../design/TECH_DESIGN.html) 及真实源码逐项复核：
1. **资金与计费准确（F-01 已关闭）**：`ToolSpec.billingOwnership: 'DOWNSTREAM_SERVICE'` 在 `executeWithBillingAndResilience` 统一跳过 Step 8 Hold / Step 10 Commit（同时覆盖 L1 与 L2 批准恢复路径），保留 Step 1 只读 `preCheckQuota` 最前置，彻底消除双重扣费。
2. **多租户与知识库权限隔离（F-02 已关闭）**：`intersectKbSearchScope` 在 `SCOPED` 空 `effectiveBiz` 下严格截断至 `reqIds ∩ platformKbIds`，配合 `kb-search.service.ts` L205–210 去除 `!input.kbIds?.length` 条件，双重封堵跨库越权。
3. **按需 Pack L2 HITL 全链路闭环（F-03 / F-08 已关闭）**：跨 Worker 恢复（`evidenceRefsJson.systemPackCode` + `ensureDynamicToolLoaded`）、跨进程共享纯声明式 `SYS_KB_GOVERNANCE_SPECS`（与真实 `AgentToolGovernanceSpec` 100% 同构，破坏性写操作标记 `isHardRedline: true`）、Worker 侧 `customCardBuilders` 解耦注入、以及 `kb_chunk_edit_confirm` 复用 `HitlApprovalResolvedStateSchema` 并在 `agent-hitl.service.ts` / `agent-session-snapshot.service.ts` / `workbench-sse-reducer.ts` 三处同步收敛全部就位。
4. **跨会话回放、文件校验与协议契约（F-04 / F-05 / F-06 / F-07 已关闭）**：`agent-session-snapshot.service.ts` 补齐跨会话审批卡 `findByIds` 批量水合与 `canDecide` 回填；`resolveConfirmedKbUploadFile` 同步覆盖 `submitDocument` 与 `overrideDocument`；`CODE_DESIGN.md` 全部 A2UI 帧校准为标准 `{ version: '1.0', createSurface / updateComponents }`，工具产卡经 `a2ui/surface` 随 `commitMilestone` 落盘，`@lingshu/shared` 补导出 `hasAllPermissions`，系统包挂载前置解耦 `!capabilityProvider`。

**本次重点审查范围**：
- 初评全部发现项（F-01 ~ F-08）的修订完整性、代码级一致性与是否引入次生风险
- 权限剪枝与 `kb_search` 授权范围交集（`packages/agent-runtime` + `packages/kb` + `packages/db`）
- 计费逾额预检最前置与结算链路（`CoreToolPlane` vs `KbManagementService`）
- 按需 `SystemCapabilityPack` 触发 L2 HITL 挂起、行内改稿、跨 Worker 恢复、SSE 收敛与刷新回放全链路
- `chat_attachment` 409 转 L2 覆盖与 `sys_approval_list` 跨会话渲染历史审批卡的回放闭环
- UI 规范、A2UI v1.0 协议帧结构、五类预置动作防漂移与画廊门禁

**未覆盖范围**：未执行构建、迁移与真机 PG/Redis 测试（当前处于实现前方案评审阶段，将在 `my-implement-code` 阶段按 T1–T8 真机验证）。

---

## 2. 评审发现清单与复核状态（保留初评记录）

| 编号 | 优先级 | 问题摘要 | 复评状态 | 复核依据（修订落点） |
|---|---|---|---|---|
| **F-01** | **P0** | **`sys_kb` 存在真实双重扣费漏洞**：`ToolPlane.meterKey` 与 `KbManagementService` 内部计量重叠 | **已解决** | [TECH_DESIGN.md](../design/TECH_DESIGN.md)（D6、§2.1.2、§2.1.3、§2.3.1、§2.3.4、R3、T2/T6）与 [CODE_DESIGN.md](../design/CODE_DESIGN.md)（§1.2、§4.2）已引入 `ToolSpec.billingOwnership: 'DOWNSTREAM_SERVICE'`，保留 Step 1 只读预检、跳过 Step 8/10 实扣，由 `KbManagementService`/`kb-ingest` 唯一扣费 |
| **F-02** | **P0** | **`kb_search` `SCOPED` 模式存在跨库越权漏洞**：空 `bizScopes` + 显式 `kbIds` 可绕过授权召回租户私有库 | **已解决** | [TECH_DESIGN.md](../design/TECH_DESIGN.md)（§2.3.2、T3）与 [CODE_DESIGN.md](../design/CODE_DESIGN.md)（§2.1）已同步修复 `kb-search.service.ts` L205–210 跳过条件与 `intersectKbSearchScope` 空 `effectiveBiz` 下 `reqIds ∩ platformKbIds` 严格截断 |
| **F-03** | **P0** | **按需 Pack（`sys_kb`）L2 HITL 恢复与收敛闭环存在 4 处真实断链** | **已解决** | [TECH_DESIGN.md](../design/TECH_DESIGN.md)（D1、D6、§2.1.2、§2.3.1、T1/T2/T6）与 [CODE_DESIGN.md](../design/CODE_DESIGN.md)（§1.1、§1.2、§4.2、§5）已补齐：`evidenceRefsJson.systemPackCode` + `ensureDynamicToolLoaded` 跨 Worker 恢复；纯声明式 `system-pack-governance.ts` 跨进程共享注册；Worker 侧 `customCardBuilders` 注入；`KbChunkEditConfirmCardPropsSchema.resolvedState` 复用 `HitlApprovalResolvedStateSchema` 及三处收敛/回放点 |
| **F-04** | **P1** | **`sys_approval_list` 跨会话渲染历史 `hitl_approval` 卡刷新后按钮复活，且缺 `canDecide` 透传** | **已解决** | [TECH_DESIGN.md](../design/TECH_DESIGN.md)（§2.3.1、§2.3.4、T1/T2/T6）与 [CODE_DESIGN.md](../design/CODE_DESIGN.md)（§4.2）已补齐 `hitlApprovalRepository.findByIds` 跨会话批量水合、`buildHitlApprovalA2uiCard` 透传 `canDecide`/`cannotDecideReason` 及 `mergeReplayCardStates` 动态回填 |
| **F-05** | **P1** | **409 重复引导转 L2 `overrideDocument` 时缺少 `chat_attachment` 文件安全校验** | **已解决** | [TECH_DESIGN.md](../design/TECH_DESIGN.md)（D4、§2.3.4、T5）与 [CODE_DESIGN.md](../design/CODE_DESIGN.md)（§4.1）已抽取 `resolveConfirmedKbUploadFile` 统一校验 helper，在 `submitDocument` 与 `overrideDocument`（`body.storageFileId` 非空时）同步生效 |
| **F-06** | **P1** | **`A2UIV1Message` 帧结构、`a2ui/surface` 落盘与 `hasAllPermissions` 3 处代码契约偏差** | **已解决** | [TECH_DESIGN.md](../design/TECH_DESIGN.md)（§2.1.1、§2.3.1、§2.3.3、T1/T2/T4）与 [CODE_DESIGN.md](../design/CODE_DESIGN.md)（§1.2、§3、§4.2）已全部校准为 `{ version: '1.0', createSurface / updateComponents }`，工具产卡同步写入 `a2ui/surface` 随 `commitMilestone` 落盘（`bindAppliedToEventIndex: 0`），并在 `packages/shared/src/permissions.ts` 补导出 `hasAllPermissions` |
| **F-07** | **P2** | **`maybeMountToolsFromMetaOutput` 前置 `!capabilityProvider` 短路** | **已解决** | [TECH_DESIGN.md](../design/TECH_DESIGN.md)（§2.3.1、T2）与 [CODE_DESIGN.md](../design/CODE_DESIGN.md)（§1.2）已将 `system_pack_load` / `skill_load` 系统包挂载逻辑置于 `!capabilityProvider` 判定之前 |
| **F-08** | **P2** | **`sys_kb` L2 渐进授权降级策略未显式声明** | **已解决** | [TECH_DESIGN.md](../design/TECH_DESIGN.md)（§2.1.3、§2.3.1）与 [CODE_DESIGN.md](../design/CODE_DESIGN.md)（§4.2）已明确 `sys_kb_delete_document` 与 `sys_kb_unmount_platform` 设 `isHardRedline: true` 禁止渐进降级 |

---

## 3. UI 视觉与门禁核查（lingshu-ui-ux）

对照 [lingshu-ui-ux/SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md) 与 [a2ui-patterns.md](../../../.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md) 核查结果：

- **通过项**：
  - 4 张新增业务卡（`plan_board`、`kb_ingest_summary`、`kb_chunk_edit_confirm`、`deep_link_nav`）全部包裹 `LiquidSurfaceFrame`，动作 100% 收口于 5 类预置契约（`LOCAL_UI` / `INSPECT_NAV` / `AGENT_CONTINUE` / `HITL_DECISION`），未引入第 6 类动作或 `Drawer`。
  - 切片微调复用 `@lingshu/ui` 已存在的 `TextLineDiff`（已核实位于 [packages/ui/src/text-line-diff.tsx](../../../packages/ui/src/text-line-diff.tsx#L79)）与 `Textarea` 行内展开，且卡片 Props 强制携带人类可读名称（`kbName`、`docTitle`、`pageTitle`），符合 BR-06。
  - 已规划三轨视觉收口（`plan_board` 激活时默认折叠常规 `StepRail`）、画廊 `registry.ts` 登记（U5）以及 `web-design-guidelines` 离线逐行审计（T8）。
- **已随 F-03 / F-04 / F-06 同步修正项（复评通过）**：
  - `KbChunkEditConfirmCard` 的 `resolvedState` Props 类型已统一复用 `HitlApprovalResolvedStateSchema`，与既有 `HitlApprovalCard` / `TempHireConfirmCard` 的多端 SSE 同步与刷新回放 100% 一致。
  - `MerchantKnowledgePage.tsx` 与 `ApprovalsPage.tsx`（均已核实存在）新增 URL query 解析时，不得在 `apps/web-merchant` 引入任何原生表单/按钮控件或违反 U4 门禁的样式类（将在 T7/T8 实现与 `web-design-guidelines` 审计中核验）。

---

## 4. MVP 减法与保留判定

| 事项 | 判定 | 依据 |
|---|---|---|
| `agent_skills.required_system_packs` 单列迁移 | **必须保留** | 与现有 `required_connectors` / `required_tools` 同构（[agent.ts](../../../packages/db/src/schema/agent.ts#L242-L243)），零破坏性且满足 FR-01 / BR-02 的 `system_ops` 技能联动要求 |
| `AgentToolGovernanceSpec` 新增异步 `buildHitlCard` | **建议删除/改位** | 见 F-03：不要污染跨进程共享的纯声明式 `AgentToolGovernanceSpec`，改为 Worker 侧 `createDbHitlGateAdapter` 注入 `customCardBuilders` Map，减少跨进程耦合与类型维护成本 |
| `KbChunkEditConfirmCardPropsSchema` 独立设计 `resolvedState` 结构 | **必须删除，改为复用** | 见 F-03：直接复用 `HitlApprovalResolvedStateSchema`，省去双套前端/后端终态映射逻辑 |
| `SystemCapabilityPack` 异步双轨契约（`executionMode: 'sync' \| 'async_hands'`） | **保持现状（仅契约对齐）** | 仅校验与复用既有 `ToolSpec.executionMode` 与 `AsyncHandsDispatchMarker`，零额外运行时复杂度 |

---

## 5. 业务测试缺口提示（供编排者参考）

方案 T6/T7/T8 规划了权限矩阵、逾额预检与前端单测，但结合本次发现的真实代码高风险链路，**建议在修订方案后补齐以下业务验收用例**（可由编排者决定是否安排 `my-create-test-plan`）：
1. **防双重扣费验收**：老板执行 1 次 `sys_kb_update_chunk` 与 1 次 `sys_kb_ingest_attachment`，核对积分流水仅产生 **1 笔** `kb.ingest` 扣减记录（而非 `ToolPlane` + `KbManagementService` 两笔）。
2. **`SCOPED` 跨库越权负例**：仅授权平台库（`bizScopes: []`, `platformKbIds: [p1]`）的专项员工调用 `kb_search({ query, kbIds: [tenantSecretKbId] })`，断言返回 0 条且不查询租户自有库。
3. **跨 Worker 恢复与行内微调验收**：`sys_kb_update_chunk` 挂起后，经 `POST /approvals/:id/decide` 提交 `APPROVED_WITH_EDITS`（修改 `content`），验证新 Worker 恢复执行 `updateChunk` 成功、卡片实时收敛且刷新页面后不复活按钮。
4. **跨会话审批卡刷新回放验收**：在总管家会话通过 `sys_approval_list` 渲染另一会话的待审批卡并点击批准，刷新总管家页面后验证该卡片仍保持收敛态、按钮不复活。

---

## 6. 下一步建议

初评发现的 F-01 ~ F-08 已全部在 [TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md) 与 [TECH_DESIGN.html](../design/TECH_DESIGN.html) 中闭环修正并通过复评，当前无 P0/P1 阻断项，可进入编码实现阶段（并按 §5 补齐对应真机业务验收用例）：

- **优先下一步（开始编码实现）**：`/my-implement-code 948`
- **可选（先沉淀业务测试计划）**：`/my-create-test-plan 948`
