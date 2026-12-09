# 971: 分级 HITL 挂起恢复、可配置数字员工/技能/偏好记忆与回放观测（W2-5b）

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/agent-worker,packages/dsh-plugins,apps/api,packages/db,packages/shared |

## 一句话描述

Wave 2（W2-5b）承接 972（W2-5a）DSH 多租户 Runtime 核心：落库 hitl_approvals（含行内改稿 diff）、agent_presets/agent_preset_versions（100% 数据驱动支持管理端新建/灰度/回滚与代际保留 + 11 位官方员工 Seed）、agent_skills（平台/行业/租户三层 + DSH ctx.skills 按需加载）与 tenant_agent_memories（L3 偏好记忆与渐进授权）；交付 hitl-guard 跨实例无状态挂起/恢复（APPROVED / APPROVED_WITH_EDITS / REJECTED 及 LITE 临时雇佣流）、SessionReplayQueryPort（COS 时间轴回放 + DSH Fork 沙箱复现）、4 维观测聚合 API 与管理端紧急 Kill Switch。

## 背景

在 972（W2-5a）完成 DSH 多租户执行内核、PG+COS 会话持久化与 SSE 续流网关之后，本阶段补齐 AI-Native 平台的核心治理与进化能力：弥补 DSH 原生审批仅限同进程二元裁决的缺口实现跨无状态实例挂起与行内改稿恢复，去硬编码 Manifest 支持管理端自由创建数字员工与三层技能热加载，建立可溯源可编辑的 L3 租户偏好记忆，并向上提供完整的观测指标与 COS 时间轴回放/Fork 端口，全面支撑 W2-6 与 Wave 3 双端工作台。

## 关键决策

待补充。

## 上下文索引

- [素材索引](context/_INDEX.md)
