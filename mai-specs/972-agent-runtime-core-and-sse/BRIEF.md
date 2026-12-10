# 972: DSH 多租户 Agent Runtime 宿主内核、流式网关与基础持久化（W2-5a）

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/agent-worker,packages/agent-runtime,apps/api,packages/db,packages/shared |

## 一句话描述

Wave 2（W2-5a）Agent Runtime 底层核心：精选 deepseek-harness Headless Core + Seam 包构建无状态独立进程 apps/agent-worker 与 packages/dsh-plugins，落库 agent_sessions（预埋 W2-6 谱系字段）与 agent_runs（含用户主动中断时机与 4 维运行指标），落地 tenant-context/llm-model-runtime/session-pg-cos（Redis 写锁 + PG + 993 COS JSONL.zstd）/harness-guard 四大插件、Cache-Friendly 5 层上下文工程与两级 Compaction、Tool Plane（kb_search/合规工具 + MCP 与 Sandbox Seam 预留）及 apps/api SSE ↔ Redis Stream 跨实例断线续流网关。

## 背景

Wave 2 前 4 层底座（981 Job Worker、980 合规与 A2UI/HITL/Handoff 契约、979/978/977 全模态 Model Runtime、976 企业级知识库）已真库验收就绪。本阶段基于 deepseek-harness 的 Cordis/Scope/Seam 能力沉淀多租户无状态 Agent Runtime 核心执行层与流式通道，为 W2-5b（HITL 挂起恢复、数据驱动员工/技能/记忆与回放观测）、W2-6（跨 Agent 线索交接）及 Wave 3 双端工作台奠定高并发、可治理、可扩展的运行时基座。

## 关键决策

- **同会话并发与私域连发**：采用可配置 `SessionQueuePolicy`（默认 `QUEUE_COALESCE` 排队上限 5 条且自动合并待处理消息；预留 `DEBOUNCE_COALESCE` 私域静默防抖聚合；主动 Abort 清空待执行队列）。
- **断连与中途恢复**：意外断连后台跑完本轮并记 `clientDisconnected=true` 供观测区分；步骤级检查点增量落盘，中断后可无缝衔接不重复扣分。
- **双通道输出合规**：商家端默认 `POST_AUDIT_ANNOTATE`（流式零阻塞 + 尾帧 980 DFA 扫描下发 `compliance.annotate` 原文区间高亮）；私域/无头通道可选 `BUFFER_BEFORE_SEND`（整条审改后投递）。
- **多模态、思考与可见性**：直接支持 993 `fileIds`（图片直通 VLM、文档结构化引用）；支持 `thinkingMode`（`AUTO`/`DEEP`）与 `thinking.delta` 折叠流；会话支持 `visibilityScope`（`PRIVATE`/`STORE_SHARED`/`TENANT_SHARED`）、手动归档/软删及首轮异步语义标题。
- **默认人设与护栏**：W2-5a 仅内置默认 `orchestrator` 总管家基础人设；入口做账户非冻结 & 可用积分 > 0 快速预检；默认兜底 `maxSteps=12`、`maxRunCredits=500`、工具分级超时（默认 10s，上限 60s）。
- **独立多租户 Agent Runtime 演进定调（2026-12-10 复审加固共识）**：定调为「灵枢独立可演进的多租户 Agent Runtime + 兼容 Session Format v4 协议 + 标准 `AgentHarnessPlugin` 插件化生命周期钩子」，彻底脱钩 `@deepseek-ai/*` alpha 运行时依赖与私有 npm 源，并将原 `packages/dsh-plugins` 正式更名为 `packages/agent-runtime`（`@lingshu/agent-runtime`）；详见 [HARDENING_PLAN.md](design/HARDENING_PLAN.md)。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品规格 PRD](spec/PRD.md)（有效需求与 AC 维护源；已验收）
- [技术方案 TECH_DESIGN](design/TECH_DESIGN.md)（已评审落地；含 [CODE_DESIGN](design/CODE_DESIGN.md) 代码附录与 [审阅版 HTML](design/TECH_DESIGN.html)）
- [深度审查与独立 Runtime 加固方案 HARDENING_PLAN](design/HARDENING_PLAN.md)（2026-12-10 六大议题共识，H-01~H-15 已全部实施闭环）
- [方案评审 design_review](review/design_review.md)
- [代码评审 code_review](review/code_review.md)（四轮加固复评通过：CR-01~CR-09 & HR-01~HR-04 全部关闭，36/36 全绿零残留）
