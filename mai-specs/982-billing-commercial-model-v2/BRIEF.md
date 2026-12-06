# 982: 商业模式 v2 底座重构与业务扩展点位预留

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/db,packages/billing,apps/api,docs |

## 一句话描述

基于最新“雇佣 AI 增长小队”商业模式零技术债压实 985/984/996 商业化底座：PlanCode 重构为 TRIAL/LITE/PRO/ENTERPRISE（含联系销售大客户渠道与人工定制覆写）、彻底删除月付 Add-on 与 subscription_addons 表、真人/门店/桌面/自媒体全免费与降级无损软上限、首月转正特惠 99 元防套利、加油包按档位 85 折、月赠能量点 50% 单周期结转、全局文档压实 KYB 与商业订阅 100% 正交，并预留完整业务接入扩展点位（AI 员工在编/按次临时雇佣、素材超额日扣、知识库解析计量、独立通讯余额边界）。

## 背景

最新商业模式定稿为“雇佣 AI 增长小队”极简订阅 + 真人/门店/电脑全免费（零月付 Add-on）+ 统一能量点弹性消耗 + 独立通讯余额账本。已结项的 985/984/996 底座基于旧版四档+门店/子账号硬配额+月付 Add-on 构建，在推进 983 前后端对接前需一次性零技术债重构压实，同时为未来 DSH Agent Runtime、跨档临时雇佣、素材超额日扣、知识库解析与大客户定制预留即插即用的架构点位。

## 关键决策

- **四档重构与大客户通道**：`PlanCode` 重构为 `TRIAL / LITE / PRO / ENTERPRISE`；`ENTERPRISE` 为 `CONTACT_SALES` 渠道，配置仅管理端可见的内部默认指导价（商家端 API 严格脱敏），由管理端 `MANUAL_ACTIVATE` 支持按租户人工定制覆写权益与合同实收金额。
- **零月付 Add-on 与降级无损**：彻底删除 `ADDON` SKU、`ADDON_PURCHASE` 与 `subscription_addons` 表；真人/门店/桌面/自媒体全免费仅留防滥用软上限（TRIAL 3/10/2/10，LITE/PRO 50/200/20/100，ENTERPRISE 默认 200/1000/100/500 可覆写），降级绝不冻结门店或禁用子账号。
- **首月特惠防套利 & 加油包 85 折 & 50% 单周期结转**：`LITE` 首月月付特惠 `¥99`（每租户终身 1 次，升档残值按实付折算，退款不恢复）；`PRO` 加油包 85 折；正式订阅原始月赠桶到期剩余 50% 单周期结转且优先消耗、不二次滚存。
- **业务扩展点位与文档压实**：预留 `TenantEntitlementsSnapshot` 扩展字段、`checkAgentAccess` 判定函数及 `kb.ingest` / `storage.overage` / `agent.temp_hire` 三条计量规则；保留 `telecom_ledger` 物理隔离边界；同步压实全局文档使 KYB 与商业订阅 100% 正交。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品规格说明书（PRD）](spec/PRD.md)（有效需求与 AC 维护源）
- [技术方案（TECH_DESIGN）](design/TECH_DESIGN.md)（[HTML 审阅版](design/TECH_DESIGN.html) | [代码设计附录](design/CODE_DESIGN.md)）
