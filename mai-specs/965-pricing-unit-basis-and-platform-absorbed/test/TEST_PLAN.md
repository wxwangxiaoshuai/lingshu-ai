# 测试计划：计价规则大基数单价与平台承担策略（Feature 965）

> 关联需求：[PRD](../spec/PRD.md) | 关联方案：[TECH_DESIGN](../design/TECH_DESIGN.md) | [返回简报](../BRIEF.md)

## 1. 验收场景与用例矩阵

| 用例 ID | 覆盖 AC | 层级 | 场景与输入 | 预期结果 |
|---|---|---|---|---|
| TC-01 | AC-01 | 单元（`@lingshu/billing`） | `FLAT_UNIT`: `unitStep=1, priceBasisUnits=150_000, unitCostMicros=10_000_000`，分别输入 `qty=1 / 150_000 / 0`；以及省略 `priceBasisUnits` 的存量规则 | `qty=1 -> cost=67`；`qty=150_000 -> cost=10_000_000`；`qty=0 -> cost=0, points=0`；`COST_MARKUP` 单次 BigInt 向上取整无中间误差；存量规则行为 100% 不变 |
| TC-02 | AC-02 | 单元（`@lingshu/billing`） | `FLAT_UNIT`（10 元/15 万次）与 `LLM_TOKEN` 规则均配 `strategy='PLATFORM_ABSORBED'`，输入正向用量 | 两者均返回 `points=0`、`costCnyMicros>0`、`breakdown.platformAbsorbed=true`；非平台承担规则正向用量仍维持 `points >= 1` |
| TC-03 | AC-04 | 单元（`@lingshu/billing`） | 对 `PLATFORM_ABSORBED` 规则调用 `simulatePricingMargin` | 返回 `isPlatformAbsorbed=true, belowThreshold=false, warnings=[]`，且 `peak/offPeak` 的 `points=0, costCnyMicros` 准确 |
| TC-04 | AC-03 | 单元（`@lingshu/model-runtime`） | 普通商家租户通过 `modality-pipeline`（如 `moderation.check`）、`runtime-pipeline`、`stream-pipeline`、`async-job-engine` 调用 `PLATFORM_ABSORBED` 模型 | 全程不调用 `estimateAndHold` / `settleCommit` / `releaseHold`，返回 `billingMode='COST_ONLY', points=0, costCnyMicros>0`，观测记录保留真实 `tenantId` |
| TC-05 | AC-03 | 单元（`@lingshu/model-runtime`） | 容灾切换：收费主候选失败（已建 Hold）→ 切 `PLATFORM_ABSORBED` 备候选；以及反向切换（`PLATFORM_ABSORBED` 主候选失败 → 切收费备候选） | 前者 `forceCancel` 释放旧 Hold 后走 `COST_ONLY`；后者为收费备候选正常建立 Hold 并结算 |
| TC-06 | AC-03 / AC-04 | 单元 + 真机集成（PG + Redis） | `AGGREGATED_SUB_CALL` 子调用命中 `PLATFORM_ABSORBED` 并汇总到 `settleAggregatedCommit`（含全子调用 0 分正成本边界）；以及对 `PLATFORM_ABSORBED` 直接调 `estimateAndHold` / `meterAndConsume` | `settleAggregatedCommit` 放行 0 分正成本、释放父 Hold 并保留真实 `costCnyMicros`；`estimateAndHold`/`meterAndConsume` 抛 422（COPY-05）；真机 PG + Redis 创建/查询/试算 `priceBasisUnits=150000 + PLATFORM_ABSORBED` 规则全闭环且测试数据零残留 |
| TC-07 | AC-05 | 前端单元 + 静态门禁 + 构建 + 离线审计 | `pricing-units` 预览格式化、`AdminMarginSimulatorPanel` 平台承担态、`PricingMeterFormDrawer` 表单与回显、`pnpm check:constraints`、`typecheck`、`vite build`、`web-design-guidelines` 逐行审计 | 全部自动化检查与离线可访问性审计 P0/P1 清零 |

## 2. 真机集成与清理约定

- 本地真机集成测试注入 `TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai`、`TEST_REDIS_URL=redis://localhost:6379/0`。
- 测试创建的临时 `pricing_meters`、`pricing_meter_versions` 与 Redis 缓存 Key 必须在 `finally` / `afterAll` 中彻底清理，确保零脏数据残留。
