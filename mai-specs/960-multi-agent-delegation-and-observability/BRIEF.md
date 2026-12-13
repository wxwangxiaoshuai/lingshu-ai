# 960: Multi-Agent 异步委派、事件 Handoff 与 TaskGraph/OTel 观测飞轮（L5）

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/ui,packages/agent-runtime,apps/agent-worker,apps/api,apps/web-merchant,apps/web-admin |

## 一句话描述

交付 Session 内主/子 Thread 异步与同步委派（delegate_to_agent，depth<=2，权限收窄）、跨会话 9 态防环 Handoff 闭环、Turn 级 TaskGraph 双端实时投影、证据固定与确定性 Dry-Run Fork 沙箱、W3C traceparent/OTel GenAI 跨进程追踪及 SessionDatasetExportPort 飞轮只读底座。

## 背景

承接 Feature 963/962/961，落实 Durable Agent Runtime v2 L5 顶层设计，完整释放总管家 + 11 位数字员工并行协同与生产级观测治理能力。

## 关键决策

待补充。

## 上下文索引

- [素材索引](context/_INDEX.md)
