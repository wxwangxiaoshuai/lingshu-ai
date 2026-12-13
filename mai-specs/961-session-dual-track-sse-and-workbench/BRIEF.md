# 961: Session 级双轨 SSE 实时流网关与商家端工作台升级（L4）

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/ui,apps/api,apps/agent-worker,apps/web-merchant |

## 一句话描述

彻底替换旧 /runs/:runId/stream 与 nextRunId 串流逻辑，交付按 sessionId 订阅的 PG seq 事实追平/snapshot.reset + Redis Pub/Sub 增量预览双轨 SSE 网关，并同步升级商家端 /workbench 支持多端一致重连、排队编辑撤回与等待态/异常核实卡原位交互。

## 背景

承接 Feature 963/962，落实 Durable Agent Runtime v2 L4 顶层设计，解决短命 runId 900s 过期与多端不同步问题，零历史兼容债一次性到位。

## 关键决策

待补充。

## 上下文索引

- [素材索引](context/_INDEX.md)
