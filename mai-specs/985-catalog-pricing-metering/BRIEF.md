# 985: 商品目录、计价引擎与用量计量中心

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | 汪小帅 |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/db,packages/billing,apps/api |

## 一句话描述

建设商业化规则与计量中台底座：PG 持久化版本化商品 SKU 目录（四档套餐、9.9元算力积分体验包、积分加油包、Add-on 及月/季/年周期折扣，管理端热更新且续费按最新公开价）、用量计价倍率表（pricing_rate_cards，含进价成本、折算点数、加价倍率、套餐折扣与 Prompt Cache 折扣）、纯函数算价与毛利核算引擎，以及单向串联 995 积分中心的一站式 MeteringService 计量扣费门面。

## 背景

994（独立支付与订单中心）与 995（独立积分中心）两大业务无关底座已完成。当前套餐目录仍为代码静态常量 PLAN_CATALOG，缺乏管理端热配、版本化价格快照、动态用量计价倍率及统一的物理用量计量拦截门面。按 01-architecture 高内聚与严格单向依赖原则，拆出独立的商品目录、计价引擎与用量计量中心承接卖什么、怎么算价与怎么按物理用量扣积分，零依赖 994 订单中心与订阅中心（算价所需套餐折扣直接读取不可变 TenantContext.entitlements），为下游订阅履约中心及未来 DSH AI Agent / 高耗能 Worker 提供统一规则与计量出口。独立通讯余额账本（telecom_ledger）按 YAGNI 原则暂缓，待外呼/营销短信业务域启动时独立建设。

## 关键决策

- **本期边界**：仅交付后端中台与双端 API（管理端 `/api/admin/catalog/*`、`/api/admin/pricing/*` + 商家端 `/api/merchant/catalog/*`），不含前端 UI；单日异常消耗 > 5 倍均值风控留给后续监控/Agent 治理需求。
- **版本化策略（方案 A）**：主表（当前生效态 + `version` 递增）+ 不可变历史快照表（`*_versions`），保存即生效，续费按最新公开价，历史订单/在途 `Hold` 锁当时快照。
- **双轨计价模型（方案 3A）**：彻底清除初版 `pricing_rate_cards` 占位表，重建 `pricing_meters` + `pricing_meter_versions`，将 COGS 进价成本（含 LLM 四维 Token + 峰谷时段）与对外积分定价（`COST_MARKUP` / `FIXED_POINTS` + 峰谷/缓存红利归属开关）解耦；向上取整且正向用量最低扣 1 点；预留可选 `planDiscountBps` 扩展位（本期默认全档位 `10000` 原价）。
- **985/995 职责与解耦边界**：985 算 `points` + `costCnyMicros` 并提供改价前毛利试算，`revenueCnyMicros` 由 995 按实扣积分桶精确归因；`TenantContext` 扩展可选只读 `entitlements?: { planCode?: PlanCode }`，985 严禁反向依赖 994 或订阅中心；`settleCommit` 优先按 `Hold` 时锁定的费率快照结算。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD，有效需求与 AC 维护源）](spec/PRD.md)
- [技术设计方案（待评审）](design/TECH_DESIGN.md)
- [代码设计附录（for review check）](design/CODE_DESIGN.md)
- [技术方案图解 HTML 审阅版](design/TECH_DESIGN.html)
- [技术方案评审报告](review/design_review.md)
- [代码评审报告](review/code_review.md)
