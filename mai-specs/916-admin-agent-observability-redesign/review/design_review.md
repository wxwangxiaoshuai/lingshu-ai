# 设计评审报告：916 管理端 Agent 观测与回放全面重构

> 评审对象：`mai-specs/916-admin-agent-observability-redesign/design/TECH_DESIGN.md`
> 依据文档：`mai-specs/916-admin-agent-observability-redesign/spec/PRD.md`、`AGENTS.md`、`.agents/skills/lingshu-ui-ux/SKILL.md`、`.agents/rules/12-ui-gate.md`

## 1. 评审结论

- **初审结论**：需要修改（1 项 P0、4 项 P1、3 项 P2）
- **复核结论**：**通过**（F-01 ~ F-08 已全部在 `TECH_DESIGN.md` 修订闭环，可进入实施）

## 2. 关键发现与修订闭环表

| 编号 | 级别 | 问题摘要 | 修订闭环说明 | 状态 |
|---|---|---|---|---|
| F-01 | **P0** | 对话流工具胶囊点击联动右侧「步骤体检」缺少 `toolCallId` 关联键 | 已在 `TECH_DESIGN.md` 2.1.1 补齐：`AdminTaskGraphStepDto` 新增 `toolCallId?: string \| null`，`projectAdminTaskGraph` 透出 `e.toolCallId ?? null`，前端优先 `toolCallId` 精确匹配并兜底 `turnId + toolName` | 已关闭 |
| F-02 | **P1** | `toolName` + `hasError` 筛选与大盘异常口径、列表徽章存在 3 处偏差 | 已在 2.1.1 统一：`toolName` 限定 `entry_kind = 'TOOL_CALL'` 且配合 `hasError` 查 `status IN ('FAILED','NEEDS_RECONCILE')`；未指定 `toolName` 及列表 `runStats.hasError` 统一为 `status IN ('FAILED','ABORTED') OR (turn_end_reason IS NOT NULL AND turn_end_reason <> 'COMPLETED') OR tool_error_count > 0` | 已关闭 |
| F-03 | **P1** | 对话流 `events` 投影字段名与后端真实载荷错位 | 已在 2.2.1 补齐完整 `event.type → 展示规则与字段映射表`（覆盖 `tool/result.data.output`、`hitl-resumed.data.summaryText`、`assistant/message` 空文本 `toolCalls`、`spilledTruncated` 与其他插件事件） | 已关闭 |
| F-04 | **P1** | `Combobox` 远程搜索存在回显丢失、本地二次过滤与竞态覆盖风险 | 已在 2.2.6 明确 `shouldFilter={false}`、独立缓存 `selectedTenantOption` 合并去重与 `reqSeqRef` 防竞态 | 已关闭 |
| F-05 | **P1** | PRD FR-04「运行中」快筛缺失 + `approvals` 审批人裸 ID/枚举风险 | 已在 2.1.1 补齐后端 `hasActiveRun` 筛选并在 2.2.5 明确 `approvals` 展示中文状态与角色名、不裸露内部 ID | 已关闭 |
| F-06 | **P2** | `TaskTimeline` 耗时条防 U4 违例 & `ObservabilityDashboardTab` 防超 300 行 | 已拆分 `AnomalyRankingSection.tsx` 并改用 `@lingshu/ui` `Progress` 渲染耗时条 | 已关闭 |
| F-07 | **P2** | 租户搜索权限前提与 `dryRunIntercepts`/`runs` DTO 字段补全 | 已补齐 `actionType`/`args`/`presetVersion`/`resumedFromApprovalId` 并在风险表记录权限前提 | 已关闭 |
| F-08 | **P2** | 本地脏数据清理清单漏掉 `hitl_approvals`/`agent_handoffs`/`agent_thread_states` | 已在 2.3 补齐全部关联表与 Redis Key 核查清单 | 已关闭 |
