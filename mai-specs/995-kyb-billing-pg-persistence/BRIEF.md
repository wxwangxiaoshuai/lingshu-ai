# 995: 独立积分中心（Credit Center）

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | 汪小帅 |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/db,packages/billing,apps/api |

## 一句话描述

参照 [994 独立支付与订单中心](../994-payment-order-center/BRIEF.md) 标准建设的**业务无关、高内聚、防资损闭环的平台级独立积分中心**：落地 PG 五表复式账本（`credit_accounts` / `credit_buckets` / `credit_holds` / `credit_ledger` / `credit_ledger_allocations`）、属性驱动多优先级桶、PG+Redis Lua 双层预冻结（含冷启动自动回填与超时 Hold 回收）、跨桶分摊精确毛利、透支自动先还债、原桶/7天补偿桶精准回冲、来源双模式回收、过期桶核销、PG↔Redis 对账自愈，以及商家端查询与管理端防穿仓调账/风控冻结控制面。

## 背景

原 995 规划混装了积分账本、订阅套餐、计价倍率与通讯余额，且既有 `RedisLuaCreditHoldAdapter` 与单桶 `credit_ledger` 存在幽灵冻结、Redis 冷启动归零、无法跨桶溯源与精确核算毛利等生产级隐患。按 `01-architecture` 与更新后的 [saas-architecture-diagram.html](../../docs/product/saas-architecture-diagram.html) 蓝图，现将 995 彻底收敛为与 `994`（独立支付与订单中心）并列的**独立积分中心（Credit Center）**底座；原 995 中的订阅套餐生命周期、计价倍率配置与独立通讯现金余额拆出为消费 `994` + `995` 的下游商业化编排域。

## 关键决策

- **领域彻底解耦**：积分中心不感知任何上层套餐名或营销活动枚举，通过 `(sourceDomain, sourceType, sourceRefId)`、`storeId`/`actorId` 与桶属性 `(bucketCategory, priority, expiresAt, refundable, unitValueMicros)` 驱动一切发分、扣分、回收与毛利核算；支持可选外部 PG 事务 `tx` + `afterCommit` 钩子无缝对接 `994` 履约与退款回调。
- **五表复式账本与双层防穿仓**：`credit_accounts`（账户快照与行锁锚点）、`credit_buckets`、`credit_holds`（持久化在途冻结）、`credit_ledger`、`credit_ledger_allocations`（1:N 跨桶分摊明细），全部 `BIGINT`、`FORCE RLS`、无物理外键；Redis Lua 热闸门在 key 缺失时加锁从 PG 回填，杜绝冷启动归零。
- **生产级财务与异常闭环**：应急透支欠款下次正向入账自动先还债；`commitHold` 实耗超预估且余额不足时扣尽可用桶并将差额记入透支 + `HIGH` 告警（真实消耗不丢账）；消费回冲优先退回原桶，原桶已过期统一退入 7 天补偿桶；来源批次回收同时支持 `STRICT_FULL` 与 `REVOKE_REMAINING`；账户风控冻结（`FROZEN`）仅拦截新 `hold`/`consumeDirect`，放行在途结算与运维操作。
- **三大守护自愈任务**：`HoldExpirySweepJob`（消灭幽灵冻结）、`BucketExpirySweepJob`（过期桶核销）、`CreditReconciliationJob`（恒等式校验与 PG→Redis 自动纠偏）。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD，有效需求与 AC 维护源）](spec/PRD.md)
- [技术方案（TECH_DESIGN）](design/TECH_DESIGN.md) | [HTML 审阅版](design/TECH_DESIGN.html) | [供评审代码附录（CODE_DESIGN）](design/CODE_DESIGN.md)
- [技术方案评审报告（design_review）](review/design_review.md)
- [业务测试计划（PG17 + Redis 7 真机全量验收通过）](test/TEST_PLAN.md)
- [代码评审报告（二轮复评与真机验证通过）](review/code_review.md)
- [整体系统架构蓝图](../../docs/product/saas-architecture-diagram.html)
- [并列交易底座：994 独立支付与订单中心](../994-payment-order-center/BRIEF.md)
- [并行域：993 企业实名认证（KYB）与通用 COS 直传底座](../993-kyb-enterprise-verification/BRIEF.md)
