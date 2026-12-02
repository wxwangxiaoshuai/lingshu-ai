# 994: 独立支付与订单中心模块

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | 汪小帅 |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/db,apps/api |

## 一句话描述

拆分自原规划 002，优先补齐整体架构缺失的独立支付与订单业务域。沉淀业务无关的 `orders` / `payment_transactions` / `refund_orders` 1:N 三表模型（`FORCE RLS`）、价格三元组与明细快照、正交双状态机（`paymentStatus` × `fulfillmentStatus`）、多渠道注册表 `PaymentChannelRegistry`（微信 `mock`/`prod` + 内置 `ZERO_AMOUNT` 零元渠道）、动态履约注册表 `OrderFulfillmentRegistry`、极端双付隔离（`DUPLICATE_PAID`）、主动查单补单、超时自动关单与管理端重试履约/冲突处置/原路退款闭环，供积分/订阅/加油包/通讯充值及未来商业化业务零侵入组装。

## 背景

原有规划将支付下单、双账本计价与 KYB 实名认证耦合在同一需求中，但全仓架构尚未建立独立的支付/订单中心模块。按 01-architecture 业务域纵切原则，先行抽离业务无关、渠道可插拔的独立支付与订单中心作为底层商业化交易底座，通过 `OrderFulfillmentRegistry` 与 `OrderQueryPort` 解耦上层业务，并为后续 KYB 付费门槛查询、套餐/加油包/通讯充值及未来多渠道/营销扩展提供生产级防资损基础设施。

## 关键决策

- **架构拆分定位（推进顺序 1/3）**：建立彻底业务无关的独立支付与订单中心，拆分 `orders` + `payment_transactions` + `refund_orders` 1:N 三表（无物理外键、`BIGINT` 微元、`FORCE RLS`、全中文注释），外部交易号 `outTradeNo`（`pay_`）与 `outRefundNo`（`rfd_`）严格 ≤ 32 字符。
- **双注册表高扩展性**：向下通过 `PaymentChannelRegistry` + `PaymentChannelPort`（归位 `apps/api/src/infra/payment/`）实现微信 `mock`/`prod` 双模（生产 fail-fast）与内置 `ZERO_AMOUNT` 渠道，支付宝/对公转账零改造扩展；向上通过 `OrderFulfillmentRegistry` 按 `(bizDomain, bizType)` 动态注册履约处理器（支持事务内 `tx` + `afterCommit` 钩子 + 可选 `onOrderRefunded`），订单中心不硬编码任何具体业务枚举。
- **正交双状态与防资损闭环**：分离 `paymentStatus` 与 `fulfillmentStatus`；支持同租户 `exclusiveGroup` 单 `UNPAID` 互斥与同订单单活跃支付尝试（DB 部分唯一索引双保险）；极端双付标 `DUPLICATE_PAID` 不重复履约；超时/快照冲突标 `CONFLICT` 拒覆业务；瞬时失败标 `FAILED` 支持管理端重试；补齐主动查单补单（节流）、超时自动关单任务与管理端人工处置/原路退款闭环。
- **跨域解耦**：通过通用只读 `OrderQueryPort`（按 `bizDomain`/`bizType`/`bizRefId` 查询）供 `993`（KYB 付费门槛）与 `995`（首购体验资格）只读消费，严禁跨模块直查表。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD，有效需求与 AC 维护源）](spec/PRD.md)
- [技术设计方案（TECH_DESIGN）](design/TECH_DESIGN.md) | [代码设计附录](design/CODE_DESIGN.md) | [HTML 审阅版](design/TECH_DESIGN.html)
- [技术方案评审报告（design_review）](review/design_review.md)
- [代码评审报告（code_review）](review/code_review.md)
- [业务测试计划与验收报告（TEST_PLAN）](test/TEST_PLAN.md)
- [下游消费方：995 积分、计价与订阅双账本底座](../995-kyb-billing-pg-persistence/BRIEF.md)
- [下游消费方：993 企业实名认证（KYB）与通用 COS 直传底座](../993-kyb-enterprise-verification/BRIEF.md)
- [下游前端承接：992 支付订单中心与商业化收银台前端](../992-payment-order-billing-ui/BRIEF.md)
