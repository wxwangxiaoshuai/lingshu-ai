# 916: 管理端 Agent 观测与回放全面重构

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/web-admin,apps/api,packages/db,packages/shared |

## 一句话描述

彻底重构管理端 Agent 观测与回放台：升级为运行大盘、会话回放与排障、熔断与管控三 Tab 架构及顶部熔断告警条，补齐趋势图与护航指标、对话流还原优先的排障体验、工具下钻与租户搜索熔断，并清理本地测试脏数据。

## 背景

现有管理端 /agent-observability 页面存在排版粘连、宽表截断、零趋势图表、后端 70% 观测与对话回放字段未利用、工具排行无法下钻、按租户熔断需手输裸 ID 及测试脏数据干扰等问题。

## 关键决策

- 架构升级为三 Tab（运行大盘 / 会话回放与排障 / 熔断与管控）+ 顶部常驻生效熔断警示条。
- 清理本地 PG 测试残留脏数据（`test_closure_*`），同时前端对未登记 `agentCode` 做友好兜底展示。
- 会话排障台默认首屏以「对话流还原」为重心，支持一键切换「执行时间线」，右侧提供步骤体检与沙箱复现。
- 后端补齐 `listSessions` 按 `toolName` 筛选与异常口径统一，按租户熔断复用管理端租户名称搜索。

## 上下文索引

- [产品需求规格（PRD）](spec/PRD.md)
- [技术设计方案（TECH_DESIGN）](design/TECH_DESIGN.md)
- [设计评审报告](review/design_review.md)
- [代码评审与双 UI 审计](review/code_review.md)
- [业务测试计划](test/TEST_PLAN.md)
- [素材索引](context/_INDEX.md)
