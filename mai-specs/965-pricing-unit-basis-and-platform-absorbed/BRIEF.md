# 965: 计价规则大基数单价与平台承担策略

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | 汪小帅 |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/billing,packages/model-runtime,apps/api,apps/web-admin |

## 一句话描述

支持 FLAT_UNIT 大基数计价分母（priceBasisUnits，如 10 元/15 万次）与 PLATFORM_ABSORBED 平台承担策略（对商家 0 扣分、跳过 Hold 与积分账本，按真实租户精确记录 COGS 采购成本），并同步升级管理端计价配置与毛利试算体验。

## 背景

敏感词审核等超低单价高频云接口（如 10 元/15 万次，约 66.67 微元/次）远低于平台 1 积分标价（10,000 微元），现有 FLAT_UNIT 缺少计价基数分母且强约束单次最低扣 1 积分，导致无法直观配置供应商包价、对外溢价 150 倍且无法声明平台承担仅记 COGS。

## 关键决策

- 采用方案 A（MVP）：`FLAT_UNIT.costConfig` 新增可选大基数分母 `priceBasisUnits`（默认 1，范围 `1..10_000_000`）；`chargeConfig.strategy` 新增 `PLATFORM_ABSORBED`（对商家 0 扣分、跳过 Redis Hold 与积分账本，按真实租户记录 `cost_cny_micros`），不做亚积分累计凑整扣分。
- 有效需求来源：[产品需求规格（PRD）](spec/PRD.md)

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD）](spec/PRD.md)
- [技术方案（TECH_DESIGN）](design/TECH_DESIGN.md)
- [测试计划（TEST_PLAN）](test/TEST_PLAN.md)
