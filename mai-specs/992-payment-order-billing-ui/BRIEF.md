# 992: 支付订单中心与商业化收银台前端

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | 汪小帅 |
| 目标日期 | 待填 |
| 涉及子系统 | packages/ui,packages/db,apps/api,apps/web-merchant,apps/web-admin |

## 一句话描述

承接 994（独立支付与订单中心）的商业化交易前端闭环与通用收银台沉淀：商家端双形态收银台（`OrderCashierModal` + `/cashier/:orderId`，支持微信扫码拉起、换渠道/重新拉起、自动轮询与节流主动查单、主动关单、零元抵扣直通）与订单账单中心（`/settings/orders`），平台管理端跨租户订单检索、异常单（`FAILED`/`CONFLICT`/`DUPLICATE_PAID`）重试履约/人工处置与原路退款工作台（`/orders`），并补齐后端双端订单日期区间筛选及 `@lingshu/ui` 的 `Accordion` / `DatePicker` / `DateRange` L2 组件。

## 背景

994 已完成业务无关的独立支付与订单中心后端底座，995 已收敛为纯积分中心底座（前端由 991 承接），套餐/加油包/通讯充值选购编排留给下游商业化编排需求。992 聚焦 994 真实交易底座的双端前端闭环与可复用通用收银台沉淀，确保零假数据且为未来所有商业化选购场景提供即插即用的收银台能力。

## 关键决策

- **范围收敛为纯 994 闭环**（2026-12-04 确认）：聚焦通用收银台、商家端订单中心与管理端订单/异常/退款运维工作台；套餐/加油包/通讯充值选购留给后续商业化编排需求，不在 992 造假数据。
- **双端导航与路由入口**（2026-12-04 确认）：商家端 `/settings` 新增子导航「订单与账单」（`/settings/orders`）；管理端「租户与客户」分组新增「订单与退款」（`/orders`）。
- **商家端收银台双形态**（2026-12-04 确认）：同时提供原位弹窗（`OrderCashierModal`，用于订单列表与未来 AI 对话流/选购页原位拉起）与独立可刷新路由（`/cashier/:orderId`）。
- **L2 组件沉淀与后端日期筛选补齐**（2026-12-04 确认）：992 沉淀 `Accordion` 与 `DatePicker / DateRange` 并登记画廊，同步在后端 `GET /orders` 补齐 `createdFrom` / `createdTo` 日期区间筛选；`Upload` L2 组件归属留给 987。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD，有效需求与 AC 维护源）](spec/PRD.md)
- [技术设计方案（TECH_DESIGN）](design/TECH_DESIGN.md) | [HTML 审阅版](design/TECH_DESIGN.html)
- [技术方案评审报告（design_review）](review/design_review.md)
- [代码评审报告（code_review）](review/code_review.md)
- [业务测试计划与验收结果（TEST_PLAN）](test/TEST_PLAN.md)
- [上游后端底座：994 独立支付与订单中心](../994-payment-order-center/BRIEF.md)
- [并列前端需求：991 独立积分中心双端前端工作台](../991-credit-center-ui/BRIEF.md)
