# 963: Durable Agent Runtime 持久内核、Agent 执行账本与崩溃自动接管（L1+L2）

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/db,packages/shared,packages/agent-runtime,apps/agent-worker,apps/api,apps/job-worker |

## 一句话描述

落地五层执行身份模型（Session/Thread/Turn/Run/Step）与 PG 三表原子提交（agent_events WAL + agent_ledger_entries 统一账本 + agent_thread_states CAS 白板），实现租约拉取调度、FencingToken 防脑裂、5 步确定性崩溃恢复、4 级副作用核实框架、私域防抖/合并受理策略及 COS 纯异步冷备份。

## 背景

基于 Durable Agent Runtime v2 顶层架构（docs/architecture/durable-agent-runtime-architecture.md），一次性压实 Runtime L1+L2 底座并彻底清理旧 COS 在线降级、旧纯 HTTP 推送调度与 Redis 临时排队债务。

## 关键决策

待补充。

## 上下文索引

- [素材索引](context/_INDEX.md)
