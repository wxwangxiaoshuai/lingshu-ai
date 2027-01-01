# 895: Agent 核心大文件模块化拆分与下游计费前置性治理

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | 汪小帅 |
| 目标日期 | 待填 |
| 涉及子系统 | apps/agent-worker,apps/api,packages/agent-runtime,packages/core-domains,packages/ui,apps/web-merchant |

## 一句话描述

推进 2027-01-01 审计报告剩余治理项：渐进拆分 4 个 Agent 核心超大文件，修复 legal/geo/viral 下游计费最前置性与 Hold 泄漏缺陷，补齐 viral_submit_or_publish 委派权限与 HitlApprovalCard 409 冲突中性同步体验

## 背景

2027-01-01 审计报告中的 10 项 P0 与 15 项 P1 已在 cd8f716 止血，剩余 T7 核心大文件膨胀及第五节待核验项经实测发现 7 处计费预检/Hold 泄漏缺陷、viral_submit_or_publish 缺少 delegatable 与 409 闪红错

## 关键决策

待补充。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD，有效需求与 AC 真源）](spec/PRD.md)
- [技术方案](design/TECH_DESIGN.md)
- [架构评审报告](review/design_review.md)
- [业务测试计划](test/TEST_PLAN.md)
- [代码评审报告](review/code_review.md)
- [审计报告来源](../../docs/technical-debt/2027-01-01-agent-runtime-skills-capabilities-a2ui.md)
