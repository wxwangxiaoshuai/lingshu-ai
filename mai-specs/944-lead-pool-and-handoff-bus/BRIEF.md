# 944: 统一线索模块与跨 Agent 线索交接总线

| 项 | 值 |
|---|---|
| Phase | done |
| 结项日期 | 2026-12-18 |
| Profile | standard |
| 优先级 | P0 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/db,packages/core-domains,packages/agent-runtime,packages/ui,apps/api,apps/agent-worker,apps/job-worker,apps/web-merchant,apps/web-admin |

## 一句话描述

建设多租户统一线索池、强/软归因与反向 ROI 聚合端口，以及基于 lead/captured 与《线索交接单》的跨 Agent 线索交接总线，作为 GEO、追爆与企微私域的共同收口中枢。

## 背景

Wave 4 业务增长闭环（GEO 三明治、追爆内容工厂、企微私域承接）均依赖统一的线索沉淀、归因识别与跨 Agent 交接能力。先压实统一线索模块与标准端口（LeadIngestPort、LeadAttributionQueryPort、HandoffBusPort），确保后续上层获客业务严守跨域隔离并一次跑通真实获客与 ROI 闭环。

## 关键决策

- **可扩展来源飞轮抽象**：来源渠道与上游对象采用开放式注册与通用归因模型（`sourceChannel` + `sourceObjectType` + `sourceObjectId` + `sourceObjectName` + `metadataJson`），新获客飞轮接入零线索表 DDL 变更。
- **多触点归因与去重合拢**：租户内按归一化身份合拢去重，永久保留首触（First-Touch）归功并更新末触（Last-Touch）与不可变触点明细。
- **复用 960 交接底座**：在 `agent_handoffs` 上增量扩展 `biz_entity_type` 与 `biz_entity_id` 联合索引并构建 `HandoffBusPort`（`lead/captured` + 《线索交接单》），逾额预检最前置且交接降级绝不丢线索。
- **6 态轻量流转与成交/流失分域**：`WON` 成交金额（整数分）选填且支持事后追加；`LOST`（真实流失抗拒点，反哺知识库/话术）与 `INVALID`（无效流量，反哺前端词库/渠道）严格分流；增设 `nextFollowUpAt` 并复用 946 管家播报实现 0 积分防漏单提醒。
- **双轨反 ERP 交互**：点亮 `/crm`「线索中心」（固定视口居中 Modal，零 Drawer）+ AI 总管家 `sys_lead` 能力包与 `lead_handoff` 卡片闭环（严格收口 5 类 `LiquidActionKind`）。

## 结项记录

2026-12-18 完成线索中心、归因聚合、跨 Agent 交接与防漏单提醒。三位独立复评者确认 P1-1 至 P1-5 已关闭。隔离 PostgreSQL 16 和 Redis 7 上完成 0044 迁移，944、946、960 专项测试 15/15 通过，类型检查和约束门禁通过。

全仓测试仍有 16 个在基线同样失败的用例。并行过期扫描与 SSE 时序用例独立复跑通过，未完成浏览器人工走查。详见[代码复评记录](review/code_review.md)。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD，有效需求与 AC 来源）](spec/PRD.md)
- [静态高保真原型](spec/prototype/index.html)
- [技术方案（TECH_DESIGN）](design/TECH_DESIGN.md)
- [技术方案图解审阅版（HTML）](design/TECH_DESIGN.html)
- [供评审的代码设计附录（CODE_DESIGN）](design/CODE_DESIGN.md)
