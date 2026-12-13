# 963: Durable Agent Runtime 持久内核、Agent 执行账本与崩溃自动接管（L1+L2）

| 项 | 值 |
|---|---|
| Phase | done |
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

- **零兼容包袱直达目标态**：963 直接按 Durable Agent Runtime v2 最新契约实现，彻底删除旧 HTTP 推送调度、Redis 临时 `COALESCE_NEXT` 排队与 COS 在线静默降级逻辑，不保留过渡期兼容兜底。
- **历史运行时数据全量清理**：`0022` 迁移直接清空存量 `agent_sessions`、`agent_runs`、`hitl_approvals` 历史运行时数据，保留 `agent_presets`、`agent_preset_versions`、`agent_skills`、`tenant_agent_memories` 配置资产。
- **租约与崩溃恢复护栏**：租约 `30s`、心跳续租 `10s`、崩溃接管上限 `max_retries = 3`（耗尽落 `FAILED` + `TURN_MAX_RETRIES_EXCEEDED`）；L4 `MANUAL_RECONCILE`（含 L3 查证失联降级）严禁自动重放与二次预冻结，账本落 `NEEDS_RECONCILE`、Turn 挂起 `WAITING` 并保留原 `billing_hold_id`。
- **私域防抖合并上限**：`COALESCE_NEXT` 默认 `2500ms` / 最长 `6000ms`，单 Turn 最多合并 10 条片段或 8000 字符，达上限立即封口开新 Turn；每条新消息均执行最前置 985 积分只读预检。
- **COS 冷热边界**：终态或静默 ≥ 30 分钟的会话由 `job-worker` 异步 Zstd 冷归档（失败告警下周期重试，不阻塞在线）；大 Payload Spill 写入 COS 失败显式报错，严禁静默降级。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD，有效需求源）](spec/PRD.md)
- [技术方案（TECH_DESIGN，待评审）](design/TECH_DESIGN.md)（[审阅版 HTML](design/TECH_DESIGN.html) · [代码设计附录](design/CODE_DESIGN.md)）
