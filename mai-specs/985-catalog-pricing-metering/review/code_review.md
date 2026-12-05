# 代码评审报告 — 985：商品目录、计价引擎与用量计量中心

> 评审对象：Feature 985 工作区全量实现（基线 `HEAD @ 03c238b`） | 有效需求来源：[PRD.md](../spec/PRD.md)（AC-01 ~ AC-13） | 技术方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md) & [design_review.md](design_review.md) | 评审日期：2026-12-05

## 1. 总体结论：**有条件合并（Conditional Merge）**

- **结论依据**：
  - 整体架构边界、并发锁、版本化快照、双端权限隔离与 Redis 热缓存失效实现扎实：严格单向依赖 995 `CreditService` / `CreditQueryPort`（零导入 `modules/order` 与 `subscriptions`）；`0009_catalog_pricing_metering.sql` 清除 `pricing_rate_cards`、零物理外键 DDL、全表全字段中文 `COMMENT`、建有部分唯一索引 `uq_catalog_skus_active_plan_code` 与 `lingshu_app` 显式授权；`design_review.md` 的 `F-01 ~ F-05` 均已在实现层落位；真机 PG16 + Redis 7 迁移、幂等 Seed、既有 985/995/RLS 测试与 `pnpm check:constraints` 门禁均已跑通。
  - **无 P0 阻断项**；但通过独立静态深度审查识别出 **5 项 P1（4 处输入/状态边界漏洞 + 1 项关键 AC/放行条件测试缺口）** 与 **5 项 P2（非阻断建议，含 `money.ts` 边界加固）**。
- **合并前置条件**：修复 **P1-1 ~ P1-4** 并补齐 **P1-5** 的 4 组真机集成测试复验全绿后即可合并。

---

## 2. 评审范围与验证证据

- **比较基线**：`HEAD @ 03c238b`（14 个已跟踪修改文件 + 985 全部未跟踪新增源码、迁移、Seed 与测试文件，排除无关 `mai-specs/984-*` 目录）。
- **已执行验证证据**：
  - 构建：`@lingshu/shared`、`@lingshu/db`、`@lingshu/billing`、`@lingshu/api` `build` 全绿。
  - 单元测试：`@lingshu/shared` 18/18 通过（含 `money.test.ts`）；`@lingshu/billing` 23/23 通过（含 AC-03/04/05/06/12/13 与 F-01）。
  - 真机 PG16 + Redis 7 验证：`0009` 迁移通过；`seed:catalog` 连续执行 2 次幂等通过（11 SKU + 4 规则）；`catalog-pricing.pg-redis.integration.test.ts` 5/5、`catalog-pricing.routes.integration.test.ts` 3/3、`credit.pg-redis.integration.test.ts` 4/4、`packages/db` 8/8 通过。
  - 门禁：`pnpm check:constraints`（SQL: 9, TS: 366, UI: 187）全部通过。
- **AC 覆盖核对**：`AC-01` ~ `AC-13` 核心主路径均已实现；但 `AC-08`（超预估补扣）、`AC-02`（非 `ACTIVE` SKU 详情与试算 404）、`F-02`（缺省 `occurredAt` 重放）、`F-03`（`freeOnFailure = false` 拦截与终态透传）、`F-04`（`FROZEN_READONLY` 欠费租户试算）存在自动化测试缺口（见 P1-5）。

---

## 3. 关键发现清单

### P0（阻断）

无。

### P1（重要 — 合并前需修复）

#### [P1-1] `MeteringService.settleCommit` 零用量分支未校验 `COMMITTED` 终态，掩盖已扣款冲突
- **位置**：`apps/api/src/modules/catalog-pricing/metering.service.ts:134-146`
- **归因与证据**：本次新增实现；已对照 `apps/api/src/modules/credit/credit-hold.service.ts:212-220` 静态确认。
- **触发条件与影响**：某 Hold 已通过非零用量成功 `COMMITTED` 扣款，后续重试或异常分支以全 0 用量重放 `settleCommit` 时，进入 `creditService.releaseHold`，995 对终态直接返回 `{ status: 'COMMITTED', releasedPoints: 0, replayed: true }`；985 未校验 `hold.status` / `rel.status` 而直接返回 `{ settledMode: 'RELEASED_ZERO_USAGE', actualPoints: 0, replayed: true }`，掩盖真实扣款事实，违背 `409 BILLING_IDEMPOTENCY_CONFLICT` 幂等冲突语义。
- **最小修复与复验**：在 `calc.points === 0` 分支判断 `if (hold.status === 'COMMITTED')`（或调用 `releaseHold` 后判断 `rel.status === 'COMMITTED'`）抛出 `AppError.conflict('预冻结单已结算扣款，不能以零用量重放释放', 'BILLING_IDEMPOTENCY_CONFLICT')`；在真机集成测试补充反例断言。

#### [P1-2] `OffPeakScheduleRuleSchema.timezone` 未校验合法 IANA 时区，误配会触发线上计量 500
- **位置**：`packages/shared/src/catalog-pricing.ts:95`、`packages/billing/src/domain/usage-metering.ts:98-108`
- **归因与证据**：本次新增实现；静态确认 `Intl.DateTimeFormat` 对非法 `timeZone` 抛 `RangeError`。
- **触发条件与影响**：管理端在 `offPeakSchedule.timezone` 误填拼写错误或非 IANA 值（如 `"Asia/Shangha"`、`"UTC+8"`），可通过校验并发布为 `ACTIVE`，导致后续所有 `estimateAndHold` / `meterAndConsume` / `simulateMarginAdmin` 全部 500 崩溃。
- **最小修复与复验**：在 `OffPeakScheduleRuleSchema.timezone` 添加 `.refine()` 使用 `Intl.DateTimeFormat` 验证合法 IANA 时区（入口 422 拦截）；补充单测。

#### [P1-3] `FIXED_POINTS` 扣分策略缺少与 `mode` 的联动必填校验，空配时按 0 费率静默落库导致资损
- **位置**：`packages/shared/src/catalog-pricing.ts:131-140, 209-236`、`apps/api/src/modules/catalog-pricing/pricing.service.ts:94-168`、`packages/billing/src/domain/usage-metering.ts:182-185, 242`
- **归因与证据**：本次新增实现；静态确认 `FIXED_POINTS` 全部点数字段为 `.optional()` 且运行时 `?? 0` 兜底。
- **触发条件与影响**：管理端配置 `FLAT_UNIT + FIXED_POINTS` 时漏填 `pointsPerUnit`，或 `LLM_TOKEN + FIXED_POINTS` 时漏填四维点数，规则可保存生效，运行时无论用量多大均被兜底仅扣 **1 积分**，引发直接计费资损。
- **最小修复与复验**：在 `CreatePricingMeterInputSchema` 及 `PricingService.updateMeterAdmin` / `simulateMarginAdmin` 强校验：`FLAT_UNIT + FIXED_POINTS` 必填 `pointsPerUnit`；`LLM_TOKEN + FIXED_POINTS` 至少明确配置 `inputUncachedPointsPerMillion` 与 `outputPointsPerMillion`；补充单测与接口 422 测试。

#### [P1-4] 未禁止非 `PLAN`/`TRIAL_PACK` SKU 绑定 `planCode`，且升级补差未校验 `skuType`
- **位置**：`apps/api/src/modules/catalog-pricing/catalog.service.ts:177-179`、`packages/billing/src/domain/catalog-pricing.ts:162-168`
- **归因与证据**：本次新增实现；静态确认 `createSkuAdmin` 与 `calculateDynamicUpgradeProration` 均未拦截该路径。
- **触发条件与影响**：管理端创建 `CREDIT_PACK` 或 `ADDON` 时传入 `planCode`，商家端即可将该 SKU 传入 `UPGRADE_PRORATION` 试算升级补差，语义失真。
- **最小修复与复验**：`createSkuAdmin` 拒绝非 `PLAN`/`TRIAL_PACK` 携带 `planCode`（422）；`calculateDynamicUpgradeProration` 显式校验源/目标 `skuType` 均属于 `PLAN | TRIAL_PACK`；补充单测。

#### [P1-5] 关键验收分支与 `design_review.md` 放行条件存在测试缺口
- **位置**：`apps/api/src/modules/catalog-pricing/catalog-pricing.pg-redis.integration.test.ts:187-332`、`apps/api/test/catalog-pricing.routes.integration.test.ts:118-200`
- **缺口清单**：
  1. **AC-08 超预估补扣**：缺少 `actualPoints > estimatedPoints` 触发 995 差额补扣的真实断言；
  2. **F-03 `freeOnFailure = false` 分支**：缺少 `HELD` 态拒放（`409 METERING_HOLD_RELEASE_NOT_ALLOWED`）、`forceCancel: true` 放行、以及终态不误拦的断言；
  3. **F-02 缺省 `occurredAt` 确定性重放**：缺少省略 `occurredAt` 时按 `hold.createdAt` 确定性幂等重放的验证；
  4. **F-04 欠费只读租户与 AC-02 非 `ACTIVE` SKU**：缺少将租户置为 `FROZEN_READONLY` 后调用 `POST /api/v1/merchant/catalog/quote` 返回 200 的验证，以及商家端查询/试算 `DRAFT`/`ARCHIVED` SKU 返回 404 的验证。
- **最小修复与复验**：在上述两个真机集成测试文件中补齐 4 组用例并在真实 PG16 + Redis 7 环境跑通。

---

### P2（建议优化 — 非阻断）

1. **[P2-1] `packages/shared/src/money.ts` 解析与格式化边界加固**（`packages/shared/src/money.ts:41, 89-97, 159-165, 179-185`）：
   - 千分位逗号当前直接全局 `.replace(/,/g, '')`，会使 `"1,2,3"`、`",100"` 等非法格式被静默接受；建议仅在整数部分匹配 `/^\d{1,3}(?:,\d{3})*$/`。
   - 货币符号剥离写在通用函数内，导致 `percentStringToBps("¥50%")` 可通过，且 `microsToYuanString(-9_900_000, { currencySymbol: '¥' })` 输出的 `"-¥9.90"` 无法被 `parseYuanStringToMicros` 往返解析；建议将货币符号处理下沉至 `parseYuanStringToMicros` 并兼容 `-¥` 与 `¥-`。
   - `micros = -5, maxDecimals = 2` 截断为全零时仍带负号输出 `"-0.00"`；建议截断全零时省略负号，并补齐 `"+1.5"`、`".5"`、`"1."`、`NaN`/`Infinity` 单测。
2. **[P2-2] `meterAndConsume` 缺省 `occurredAt` 跨峰谷重试指纹冲突提示**（`apps/api/src/modules/catalog-pricing/metering.service.ts:205`）：995 `consumeDirect` 幂等指纹含 `costCnyMicros`，建议在注释或类型契约中强调可重试调用方显式传入确定性 `occurredAt`。
3. **[P2-3] `packages/billing` 中 `BigInt -> Number` 增加安全整数上界守卫**（`catalog-pricing.ts` / `usage-metering.ts`）：封装 `toSafeInteger(v: bigint)` 防止极端大额连乘静默丢精度。
4. **[P2-4] `CatalogService.getActiveSkuByPlanCode` 避免缓存命中后无效穿透**（`apps/api/src/modules/catalog-pricing/catalog.service.ts:81-96`）：全量 `ACTIVE` 列表已命中缓存时未找到目标 `planCode` 无需再回源 PG。
5. **[P2-5] `MerchantCatalogQuoteInputSchema` 补齐 `remainingDays <= totalDays` 校验**（`packages/shared/src/catalog-pricing.ts:278-284`）：对非法入参显式返回 422 而非算价层静默 clamp。
