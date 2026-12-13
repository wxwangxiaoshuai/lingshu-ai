# 素材索引 — 962

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|
| [durable-agent-runtime-architecture.md](./durable-agent-runtime-architecture.md) | md | Durable Agent Runtime v2 权威顶层架构设计文档（L3 章节） | 统一 Wait/Signal/Deadline、Brain-Hands 物理分离、原位 toolCallId 恢复与 Steer/Pause/CANCELLING 控制面设计 | 2026-12-13 | — |

## 关键发现

- 依赖 Feature 963（L1+L2 账本与租约调度底座）。
- 将 HITL_APPROVAL / OAUTH_AUTH / ASYNC_TOOL_HANDS / SUBAGENT / MANUAL_RECONCILE / TIMER 六类等待统一收敛为 WAITING 账本 + signalTurn() 单事务唤醒 + job-worker 统一扫 deadlineAt。
- 彻底删除 resume-handler.ts 伪造 user 角色回执拼接逻辑，恢复时按原 toolCallId 原位回填并保留同一步已成功的并行只读工具结果。
- 定义 Brain-Hands 异步工具契约（含桌面端本地 executionId 账本查询/取消接口）与 A2UI 异常核实卡契约。

## 开放问题

- A2UI 异常核实卡（MANUAL_RECONCILE）的动作契约需严格归入现有五类预置动作（DIRECT_API / HITL_DECISION），不私自扩展动作类型。
