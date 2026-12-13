# 素材索引 — 963

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|
| [durable-agent-runtime-architecture.md](./durable-agent-runtime-architecture.md) | md | Durable Agent Runtime v2 权威顶层架构设计文档 | L1~L5 全量顶层设计、表边界、状态机、账本恢复算法与零技术债清理清单 | 2026-12-13 | — |
| [agent-architecture-composer-report.md](./agent-architecture-composer-report.md) | md | agent-architecture-composer 共享内核选型报告 + 项目补充分析 | 灵枢四路径混合架构选型结论与保留自研薄主控取舍 | 2026-12-13 | — |
| [durable-runtime-gap-analysis.md](./durable-runtime-gap-analysis.md) | md | 对标 Durable Runtime 微信文章与现有源码的 7 大差距盘点 | 崩溃恢复、Brain-Hands、HITL/Steer、ThreadState、多员工委派与观测治理差距清单 | 2026-12-13 | — |

## 关键发现

- 已拍板全量写 PG（唯一热状态 SSOT），COS 仅作异步冷备份与大结果 Spill，彻底删除 COS 读写失败静默降级逻辑。
- 采用三表原子提交（agent_events 不可变录像带 WAL + agent_ledger_entries 统一 Agent 执行账本 + agent_thread_states CAS 业务白板），在单 PG 事务内消除状态撕裂。
- 采用 Redis 唤醒加速 + PG FOR UPDATE SKIP LOCKED 租约拉取 + 单调 leaseFencingToken 防脑裂，彻底取代旧纯 HTTP 推送调度与 Redis 临时排队。
- 在 agent_threads.intakePolicy + agent_turns.scheduledAt 统一支撑工作台 0ms 独立排队与私域客服 2.5s~6s 防抖合并/运行中合并。

## 开放问题

- agent_events 与 agent_ledger_entries 的大 payload 自动 Spill 到 COS 的字节阈值（如 64KB）在技术设计阶段精确拍板。
- 现有测试与 seed 数据中若存在历史 agent_sessions / agent_runs 记录，迁移脚本是否提供最小默认主 Thread 回填。
