# 972: 自研多租户 Agent Runtime 宿主内核、流式网关与基础持久化（W2-5a）

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/agent-worker,packages/agent-runtime,apps/api,packages/db,packages/shared |

## 一句话描述

Wave 2（W2-5a）交付灵枢自研多租户执行内核 `@lingshu/agent-runtime` 和无状态独立进程 `apps/agent-worker`。内核提供 RunScope、Step Loop、Harness Guard、五层上下文装配与 ToolPlane。Redis 协调会话锁、并发槽和流式事件，PG 保存会话索引与 Run 指标，腾讯云 COS 保存 Session Format v4 归档。API 经 Redis Stream 提供跨实例 SSE 续流。

## 背景

本阶段承接 Job Worker（981）、合规与 A2UI 契约（980）、模型运行时（979/978/977）与知识库（976），为 971 的人工审批、员工与技能、记忆和回放，以及 W2-6 的跨 Agent 交接提供公共执行能力。

## 关键决策

- **同会话并发与私域连发**：采用可配置 `SessionQueuePolicy`（默认 `QUEUE_COALESCE` 排队上限 5 条且自动合并待处理消息；预留 `DEBOUNCE_COALESCE` 私域静默防抖聚合；主动 Abort 清空待执行队列）。
- **断连与中途恢复**：意外断连后台跑完本轮并记 `clientDisconnected=true` 供观测区分；步骤级检查点增量落盘，中断后可无缝衔接不重复扣分。
- **双通道输出合规**：商家端默认 `POST_AUDIT_ANNOTATE`（流式零阻塞 + 尾帧 980 DFA 扫描下发 `compliance.annotate` 原文区间高亮）；私域/无头通道可选 `BUFFER_BEFORE_SEND`（整条审改后投递）。
- **多模态、思考与可见性**：直接支持 993 `fileIds`（图片直通 VLM、文档结构化引用）；支持 `thinkingMode`（`AUTO`/`DEEP`）与 `thinking.delta` 折叠流；会话支持 `visibilityScope`（`PRIVATE`/`STORE_SHARED`/`TENANT_SHARED`）、手动归档/软删及首轮异步语义标题。
- **默认人设与护栏**：W2-5a 仅内置默认 `orchestrator` 总管家基础人设；入口做账户非冻结 & 可用积分 > 0 快速预检；默认兜底 `maxSteps=12`、`maxRunCredits=500`、工具分级超时（默认 10s，上限 60s）。
- **自研 Runtime（2026-12-10 加固基线）**。Worker 经 pnpm Workspace 装配 `@lingshu/agent-runtime`，模型、归档和工具经端口调用。扩展遵循 `AgentHarnessPlugin` 生命周期，Session Format v4 兼容范围限于归档协议。架构与演进见 [972 加固方案](design/HARDENING_PLAN.md) 和 [架构评审图](../../docs/architecture/agent-runtime.html)。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品规格 PRD](spec/PRD.md)（有效需求与 AC 维护源；已验收）
- [技术方案 TECH_DESIGN](design/TECH_DESIGN.md)（已评审落地；含 [CODE_DESIGN](design/CODE_DESIGN.md) 代码附录与 [审阅版 HTML](design/TECH_DESIGN.html)）
- [深度审查与独立 Runtime 加固方案 HARDENING_PLAN](design/HARDENING_PLAN.md)（2026-12-10 六大议题共识，H-01~H-15 已全部实施闭环）
- [方案评审 design_review](review/design_review.md)
- [代码评审 code_review](review/code_review.md)（四轮加固复评通过：CR-01~CR-09 & HR-01~HR-04 全部关闭，36/36 全绿零残留）
