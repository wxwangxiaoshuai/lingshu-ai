# 素材索引 — 961

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|
| [durable-agent-runtime-architecture.md](./durable-agent-runtime-architecture.md) | md | Durable Agent Runtime v2 权威顶层架构设计文档（L4 章节） | Session 级双轨 SSE 实时流网关（PG seq 事实追平/快照 + Redis Pub/Sub 增量预览）与工作台无缝升级 | 2026-12-13 | — |

## 关键发现

- 依赖 Feature 963 与 962。
- 不保留旧 /runs/:runId/stream 与 nextRunId 串流兼容路径，直接一次性替换为 GET /api/v1/merchant/agent/sessions/:sessionId/stream。
- 保留 AgentSseStreamHub 进程级单 Pub/Sub 连接复用与 1000 连接 503 保护；前端 /workbench 同步支持多端一致重连、排队编辑撤回与等待态/异常核实卡原位渲染。

## 开放问题

- snapshot.reset 的 seq 缺口阈值（默认 200 条）与大长会话首屏分页加载边界在技术设计阶段精确确定。
