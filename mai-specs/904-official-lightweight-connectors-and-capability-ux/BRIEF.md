# 904: 官方轻量协同连接器模板与员工能力展示简化

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P2 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/db,packages/core-domains,apps/api,packages/ui,apps/web-merchant |

## 一句话描述

沉淀跨行业真实可落地的官方轻量连接器模板（飞书/钉钉/企微群机器人 Webhook、在线表格协同、PRO/企业版通用 HTTP_BRIDGE 桥接范本），并简化商家端数字员工能力展示以去除底层技术配置噪音。

## 背景

畅营家原生业务能力已由 18 个内置能力包零配置承接，连接器中心应聚焦原生覆盖不到的第三方轻量协同与企业自建系统桥接，避免强造封闭行业 SaaS 空壳连接器，同时让商家在数字员工页直观看到员工能干什么。

## 关键决策

- **11 项官方连接器资产收口（2026-12-30）**：一期交付 L1 跨行业通用协同 5 套（飞书/钉钉/企微内部群机器人、飞书多维表格、钉钉 AI 表格）+ L2 精选轻量行业连接器 3 项（天气与气象预警 `SYSTEM_INTERNAL` 0 配置内置、简道云业务表、快递 100 物流查询）+ L3 行业标准业务桥接范本 3 套（PRO/企业版：门店业绩与热销品查询、会员余额与预约档期查询、商机回传与业务工单写入）；有赞/微盟、电子签章、招投标情报记入后续演进路线图。
- **多实例一键复用模板**：10 套 `MARKETPLACE` 模板作为平台只读蓝图，支持商家基于同一模板多次创建独立命名的租户/个人实例；旧 cURL / OpenAPI / MCP 3 步向导保留为「接入自定义系统」。
- **员工能力简化与外部工具双向闭环**：员工档案 Tab 2 更名为「本领与工具」，顶部展示大白话「开箱即用本领」（去除底层策略与“按需接入”噪音），底部支持老板/店长按员工勾选授权已连接工具（`boundConnectorIds`），并对最多 3 个适配推荐模板提供原位「去连接」即配即装闭环。

## 规格与产物索引

- [产品需求规格 PRD](spec/PRD.md)（有效需求与 AC 唯一维护源）
- [静态高保真交互原型](spec/prototype/index.html)
- [技术设计方案 TECH_DESIGN](design/TECH_DESIGN.md)（已评审 · [HTML 审阅版](design/TECH_DESIGN.html)）
- [供评审代码设计附录 CODE_DESIGN](design/CODE_DESIGN.md)
- [方案评审报告](review/design_review.md)
- [代码评审报告](review/code_review.md)

## 上下文索引

- [素材索引](context/_INDEX.md)
