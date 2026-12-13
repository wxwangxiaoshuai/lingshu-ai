# 962: 统一 Wait/Signal 挂起唤醒、Brain-Hands 解耦与运行中控制面（L3）

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/agent-runtime,packages/capability-hub,apps/agent-worker,apps/api,apps/job-worker |

## 一句话描述

将 HITL、OAuth、异步长程工具（桌面 RPA/AIGC/Webhook）、子员工委派、人工核实与定时器统一收敛为 WAITING 账本 + signalTurn() 单事务唤醒与 job-worker 统一扫 Deadline；修复原位 toolCallId 恢复；落地 Brain-Hands 异步协议与 Steer/Pause/Resume/CANCELLING/排队编辑撤回及 A2UI 异常核实卡契约。

## 背景

承接 Feature 963（L1+L2 账本与调度底座），落实 Durable Agent Runtime v2 L3 顶层设计，彻底消除分散挂起分支与伪造 user 续跑回执，为桌面端 RPA 与长程异步业务赋能。

## 关键决策

待补充。

## 上下文索引

- [素材索引](context/_INDEX.md)
