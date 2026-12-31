# 899: 订单、支付、积分、订阅与定价全局缺陷修复与架构治理

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P0 |
| 负责人 | 汪小帅 |
| 目标日期 | 待填 |
| 涉及子系统 | packages/billing,packages/core-domains,packages/db,packages/shared,apps/api,apps/job-worker |

## 一句话描述

基于 2026-12-31 深度审计报告，按方案 A（T1–T6）修复 14 项 P0/P1 资金与状态机缺陷，并推进批处理防饥饿、PG 行锁减负、双轨真源收敛、Store 品牌类型加固与核心模块解耦

## 背景

深度审计（docs/technical-debt/2026-12-31-billing-order-credit-subscription.md）确认 14 项 P0/P1 资金/状态机 Bug（B-01~B-14）及 8 项系统性技术债（D-001~D-008），需按方案 A（T1–T6）系统治理并补齐真机 PG+Redis 回归测试

## 关键决策

- 2026-12-31：用户基于 [2026-12-31 深度审计报告](../../docs/technical-debt/2026-12-31-billing-order-credit-subscription.md) 选择 **方案 A（全局最优，T1 → T6）**，并授权 `/my-auto-feature` 连续推进完整 SDD 流程至真机验证与结项。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD）](spec/PRD.md)（有效需求与 AC 唯一维护源）
- [技术设计方案（TECH_DESIGN）](design/TECH_DESIGN.md)
- [架构评审记录（design_review）](review/design_review.md)
- [业务测试计划（TEST_PLAN）](test/TEST_PLAN.md)
- [代码评审记录（code_review）](review/code_review.md)
