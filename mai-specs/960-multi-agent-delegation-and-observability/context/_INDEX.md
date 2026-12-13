# 素材索引 — 960

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|
| [durable-agent-runtime-architecture.md](./durable-agent-runtime-architecture.md) | md | Durable Agent Runtime v2 权威顶层架构设计文档（L5 章节） | Multi-Agent 主/子 Thread 异步委派、9 态防环跨会话 Handoff、Turn TaskGraph 实时投影、证据固定确定性 Fork 与 OTel GenAI 观测飞轮 | 2026-12-13 | — |

## 关键发现

- 依赖 Feature 963、962、961。
- 区分 Session 内主/子 Thread 委派（delegate_to_agent，depth<=2，并发<=5，权限严格收窄，SYNC_WAIT/ASYNC_DELEGATE）与跨会话 9 态防环业务事件 Handoff。
- Turn 级 TaskGraph 直接由 PG turns/runs/ledger/subthreads 实时投影，零额外图库存储，商家端协同任务卡与管理端运维排障共用同一契约。
- 证据固定（Evidence Pinning）保障崩溃重试与管理端 Dry-Run Fork 复现确定性；暴露脱敏只读 SessionDatasetExportPort 赋能 Eval 与 Session->Skill 飞轮。

## 开放问题

- 管理端与商家端 TaskGraph 可视化卡片需严格遵循 lingshu-ui-ux 零紫色规范与工作台五类动作防漂移规则。
