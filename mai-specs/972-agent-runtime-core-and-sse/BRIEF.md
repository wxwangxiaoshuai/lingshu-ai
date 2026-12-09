# 972: DSH 多租户 Agent Runtime 宿主内核、流式网关与基础持久化（W2-5a）

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/agent-worker,packages/dsh-plugins,apps/api,packages/db,packages/shared |

## 一句话描述

Wave 2（W2-5a）Agent Runtime 底层核心：精选 deepseek-harness Headless Core + Seam 包构建无状态独立进程 apps/agent-worker 与 packages/dsh-plugins，落库 agent_sessions（预埋 W2-6 谱系字段）与 agent_runs（含用户主动中断时机与 4 维运行指标），落地 tenant-context/llm-model-runtime/session-pg-cos（Redis 写锁 + PG + 993 COS JSONL.zstd）/harness-guard 四大插件、Cache-Friendly 5 层上下文工程与两级 Compaction、Tool Plane（kb_search/合规工具 + MCP 与 Sandbox Seam 预留）及 apps/api SSE ↔ Redis Stream 跨实例断线续流网关。

## 背景

Wave 2 前 4 层底座（981 Job Worker、980 合规与 A2UI/HITL/Handoff 契约、979/978/977 全模态 Model Runtime、976 企业级知识库）已真库验收就绪。本阶段基于 deepseek-harness 的 Cordis/Scope/Seam 能力沉淀多租户无状态 Agent Runtime 核心执行层与流式通道，为 W2-5b（HITL 挂起恢复、数据驱动员工/技能/记忆与回放观测）、W2-6（跨 Agent 线索交接）及 Wave 3 双端工作台奠定高并发、可治理、可扩展的运行时基座。

## 关键决策

待补充。

## 上下文索引

- [素材索引](context/_INDEX.md)
