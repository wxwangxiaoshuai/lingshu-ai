# 896: 全仓安全边界、后台状态机、桌面端与架构防漂移全局治理

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P0 |
| 负责人 | 汪小帅 |
| 目标日期 | 待填 |
| 涉及子系统 | api,job-worker,desktop-agent,web-merchant,web-admin,core-domains,db,kb,ui,shared,scripts,docker |

## 一句话描述

基于 2027-01-01 全仓库技术债分析报告，按方案 A（T1–T6）修复 13 条路由鉴权缺失、生产 KYB 绕过、冻结/角色越权、SSRF/限流/WSS 载荷边界、会话撤销与管理端隔离、桌面终态回调与本地同步边界、后台清扫饥饿与索引缺口，并落地默认写拦截、路由鉴权门禁、16 处生产 T3 豁免清零与热点模块拆解

## 背景

2027-01-01 全仓技术债走查发现 D-01~D-12 共 12 项已确认风险与持续成本债（含 P0 级 13 条路由无鉴权 500 与生产 KYB 适配器误用 || 自动放行），用户已选定方案 A（全局最优）并授权通过 /my-auto-feature 按完整 SDD 流程修复

## 关键决策

待补充。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD）](spec/PRD.md)（有效需求与 AC 唯一维护源）
- [技术方案（TECH_DESIGN）](design/TECH_DESIGN.md)（已通过架构评审闭环）
- [架构评审记录（DESIGN_REVIEW）](review/DESIGN_REVIEW.md)
- [业务测试计划（TEST_PLAN）](test/TEST_PLAN.md)
- [代码评审记录（code_review）](review/code_review.md)（`APPROVE`，0 P0 / 0 P1）
- [前置深度技术债报告](../../docs/technical-debt/2027-01-01-repository.md)
