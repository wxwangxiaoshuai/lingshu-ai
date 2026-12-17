# 948: AI 总管家插件化能力底座、全局自省与首批系统操作闭环

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared, packages/db, packages/agent-runtime, apps/api, apps/agent-worker, apps/web-merchant |

## 一句话描述

【AI总管家 Phase 1】搭建商家端 AI 总管家 SystemCapabilityPack 插件化注册与渐进式加载底座（同步 ToolPack + 异步 Hands 双轨）、运行时全局自省上下文、多步规划白板，并装配全域只读、知识库治理、审批办理、页面深链导航 4 个标杆能力包。

## 背景

系统基础层（Durable Agent Runtime v2 L1~L5、能力中台、四元能力闭环、唯一工作台入口）已全部落地，但内置 AI 总管家（orchestrator）目前仅有 7 个通用底层工具与 3 条文字 SOP，尚不能操作灵枢自身系统功能，也缺乏动态全局自省与多步规划能力。本需求先聚焦商家端一次性搭好可插拔能力架构，支撑后续业务域与开放式执行插件快速装配。

## 关键决策

- **能力包与 `system_ops` 技能分工**：`SystemCapabilityPack` 为代码层原子系统能力包（支持 `sync` 同步与 `async_hands` 异步双轨，仅总管家可见），保留 950 的 `system_ops` 技能分类承载管理端可热更新的跨包组合 SOP，并支持声明依赖 Pack 自动联动解锁。
- **权限前置剪枝与二次校验**：Turn 初始化时按操作人 `ROLE_PERMISSIONS` ∩ 套餐权益剔除无权 Pack 与工具，无权限用户在上下文与工具列表层面均不可见；服务端工具执行层二次强制校验权限与 `storeId` 作用域。
- **动静分离全局自省 + 多库精准检索**：总管家静态层注入角色/门店/套餐/团队花名册/能力包目录，动态脉搏置尾保缓存；所有员工（总管家与专项员工）注入基于 `knowledge_bases` 现有字段（`id/name/bizScope/description/docCount/scope`，零改表）的知识库花名册，并扩展 `kb_search` 支持受控 `kbIds`/`bizScopes` 收窄与服务端授权交集。
- **首批 4 标杆能力包边界**：`sys_overview`（L0 只读预载）、`sys_nav`（L0 白名单深链+权限感知预载）、`sys_approval`（仅 L0 查询 + 原位渲染标准 `HitlApprovalCard`，严禁 LLM 静默代批）、`sys_kb`（聊天转 Q&A 与附件入库走 L1 直接落库+已入库摘要卡，文档入库采用轻量提交即返回态；切片原位微调/覆盖/建库/删单文档走 L2 HITL 对比确认；删整库等重运维走 `sys_nav`）。
- **多步规划白板**：基于现有 `agent_thread_states` 持久化，简单单步不触发，多步协同以对话流内可折叠任务计划卡呈现（完成后自动折叠，单步失败支持 `AGENT_CONTINUE` 原位重试/跳过）。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格书（PRD · 有效需求来源）](spec/PRD.md)
- [工作台新增卡片静态高保真原型](spec/prototype/index.html)
- [技术方案（TECH_DESIGN）](design/TECH_DESIGN.md)（[HTML 审阅版](design/TECH_DESIGN.html) · [供评审代码设计](design/CODE_DESIGN.md)）
- [方案评审（design_review）](review/design_review.md)
- [代码评审（code_review · 复评建议合并）](review/code_review.md)
