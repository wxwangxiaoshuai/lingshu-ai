# 955: 模型运行时治理、会话粘滞与精细观测大盘

| 项 | 值 |
|---|---|
| Phase | done |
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

- **跨层追踪与会话粘滞契约**：在 `ModelTarget` / `ChatCommonRequest` 统一透传 `affinityKey`（上游 `agent-runtime` 传入 `sessionId`，护航 Prompt Cache 命中率）以及可选 `agentTrace: { sessionId, threadId, turnId, runId, stepSeq }`，并在 `model_invocation_logs` 支持按会话 / Turn 维度精准聚合对账。
- **按需复用 JEV（Feature 959）优化 `auto_tier` 快慢分流**：当前 `tier-router` 仅靠静态规则（如 `toolCount >= 3` 即升档 `pro`），导致携带内置工具的 Agent 请求几乎全走 `pro`。955 设计阶段可评估将 `modelRuntime.jev.noul` / `choice`（`jev.default`）作为可选 `ComplexityRouterPort` 实现，在合适的低成本路由场景中合理启用，不强制一刀切。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD，有效需求来源）](spec/PRD.md)
- [管理端观测与灰度静态原型](spec/prototype/index.html)
- [技术方案（TECH_DESIGN）](design/TECH_DESIGN.md)
- [供评审的代码设计附录（CODE_DESIGN）](design/CODE_DESIGN.md)
- [技术方案审阅版 HTML](design/TECH_DESIGN.html)
- [方案评审（design_review）](review/design_review.md)
- [代码评审（code_review）](review/code_review.md)
