# 955: 模型运行时治理、会话粘滞与精细观测大盘

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | 汪小帅 |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/model-runtime,apps/api,apps/job-worker,apps/web-admin |

## 一句话描述

引入Session Sticky Routing护航Prompt Cache命中率，升级管理端观测大盘（TTFT P50/P95、TPOT吞吐、缓存命中率与节省估算、升档/容灾占比与软故障监控），并交付上游模型漂移巡检告警与策略级轻量灰度分流（Canary）。

## 背景

承接958与956，补齐model-runtime在生产长跑阶段的成本护航、体验量化观测、上游模型下线主动预警与新模型小流量安全验证闭环。

## 关键决策

待补充。

## 上下文索引

- [素材索引](context/_INDEX.md)
