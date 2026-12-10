# 素材索引 — 967

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|


## 关键发现

- 后端底座 972（W2-5a）已完成：独立多租户 Agent Runtime、PG+COS 会话持久化、Redis Stream 跨实例 SSE 续流网关（COALESCE_NEXT 排队合并）、双通道合规输出（POST_AUDIT_ANNOTATE 尾帧高亮）、多模态 fileIds、thinkingMode（AUTO/DEEP）与会话可见性（PRIVATE/STORE_SHARED/TENANT_SHARED）CRUD。
- 后端底座 971（W2-5b）已完成：hitl-guard 跨实例无状态挂起与恢复（APPROVED / APPROVED_WITH_EDITS 行内改稿 Zod+980 DFA 复检 / REJECTED 带原因重试与无原因静默 / 24h 超时）、跨角色代批与双审计、5 次原样批准渐进授权状态机、LITE 单会话临时雇佣确认扣费、11 位官方数字员工数据驱动预设与 L3 租户/门店偏好记忆。
- 当前商家端 apps/web-merchant/src/pages/WorkbenchPage.tsx 仍为静态占位页，/approvals 仍指向 MerchantComingSoonPage（已在 routes.tsx 预留 showApprovalBadge: true 与权限 ['content.publish', 'lead.handoff']）。
- 规划中需求 968（专家·技能·连接器双端工作台）明确以本需求为前置依赖，需在对话流输入框预留左下角扩展槽位，在消息流中建立可扩展的 A2UI 渲染底座以便 968 挂接连接器快选器与 connector_auth 原位授权卡。

## 开放问题

- L3 偏好记忆（品牌级/门店级）与渐进授权规则的商家端管理入口，是内嵌在工作台右侧/顶栏抽屉，还是同时挂入 /approvals 二级 Tab 或设置页？
- 单店与多店租户在多会话列表、会话可见性（PRIVATE / STORE_SHARED / TENANT_SHARED）与审批筛选中的默认折叠与切换交互如何界定？
- 数字员工切换器（含 LITE 套餐按次临时雇佣引导与付费锁态）在 /workbench 新建会话与会话中途的交互边界，以及与 968 /agents 页面的职责切分？
- 侧栏「审批中心」待办角标（showApprovalBadge）的刷新策略（轮询/SSE/事件驱动）与跨角色代批权限在无审批权限角色（如普通运营）下的展示形态？
