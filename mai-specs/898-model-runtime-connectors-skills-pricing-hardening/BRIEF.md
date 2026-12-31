# 898: model-runtime、连接器、技能与积分计价全局缺陷修复与架构治理

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P0 |
| 负责人 | 汪小帅 |
| 目标日期 | 待填 |
| 涉及子系统 | model-runtime,capability-hub,agent-runtime,core-domains,billing,shared,api,agent-worker |

## 一句话描述

基于 2026-12-31 深度技术债分析报告，按方案 A（全局最优）分阶段修复 model-runtime、连接器、技能与积分计价规则 6 项 P0 与 12 项 P1 缺陷，并完成全仓 SSRF/凭证基座收敛、OAuth 密钥加密迁表、预检/计费收口、Skill 三层合并统一、N+1 消除与超大服务拆分

## 背景

2026-12-31 深度审查证实存在 Node 24 真实域名连接器必崩、OAuth clientSecret 明文泄漏、模型重试卡冻/双扣与明文落库、预载技能漏挂能力包、总管家写非法技能分类及多处跨模块计费漏口等 6 项 P0 与 12 项 P1 缺陷及 8 项系统性技术债，用户已选定方案 A 并授权通过 /my-auto-feature 全流程修复

## 关键决策

- 采用 [2026-12-31 技术债分析报告](../../docs/technical-debt/2026-12-31-model-runtime-connectors-skills-pricing.md) 中的 **方案 A（全局最优：T-01 ~ T-06）**，零 DDL 变更完成 6 项 P0 + 12 项 P1 修复与全仓安全/预检/技能真源收敛。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD）](spec/PRD.md)（有效需求与 AC 唯一维护源）
- [技术方案（TECH_DESIGN）](design/TECH_DESIGN.md)（已通过架构评审闭环）
- [架构评审记录（DESIGN_REVIEW）](review/DESIGN_REVIEW.md)
- [业务测试计划（TEST_PLAN）](test/TEST_PLAN.md)
- [代码评审记录（code_review）](review/code_review.md)（`APPROVE`，0 P0 / 0 P1）
- [前置深度技术债报告](../../docs/technical-debt/2026-12-31-model-runtime-connectors-skills-pricing.md)
