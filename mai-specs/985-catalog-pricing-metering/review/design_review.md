# 技术方案评审报告 — 985：商品目录、计价引擎与用量计量中心

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)（含 [CODE_DESIGN.md](../design/CODE_DESIGN.md)） | 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-05 修订版） | 代码基线：`main @ e618c98` | 评审日期：2026-12-05

## 总体结论：**有条件通过（Conditional Pass）**

- **结论依据**：
  - 架构边界、MVP 范围与项目硬约束整体扎实：单向依赖 995 积分中心（仅在 `CreditQueryPort` 新增 5 行只读 `getHoldById`）、4 张无物理外键版本化表 + PG 部分唯一索引 `uq_catalog_skus_active_plan_code`、三域路由 `/api/v1/admin/*` 与 `/api/v1/merchant/*` 物理隔离、无进程内缓存与无 `in-memory` 假库均与真实代码基线（`apps/api/src/app.ts`、`credit-hold.service.ts`、`credit-commit.service.ts`、`packages/db/src/migrate.ts`）完全一致。
  - **无 P0 阻断项**；但对照真实 995 源码与 `CODE_DESIGN.md` 推演边界条件后，识别出 **3 项 P1（重要修正条件）** 与 **2 项 P2（建议优化）**，均属局部精确度/幂等边界问题，修正成本低、无需推翻架构。
- **放行条件（进入编码或编码首步落实）**：
  1. 将 `CODE_DESIGN.md` 模块 3 的双轨 `calculateUsageMetering` 改为**单次 `ceilDivBigInt`**，消除小用量/峰谷场景的叠加向上取整失真（见 F-01）。
  2. 将 `settleCommit` 的 `occurredAt` 改为必填（或默认取 `hold.createdAt` 而非 `new Date()`），避免重试跨峰谷边界触发 995 `BILLING_IDEMPOTENCY_CONFLICT`（见 F-02）。
  3. 将 `releaseHold` 的前置跳过条件从 `hold.status === 'RELEASED'` 收敛为 `hold.status !== 'HELD'`，与 995 `credit-hold.service.ts:212` 终态幂等语义对齐（见 F-03）。
- **验证方式**：由 `T-03`（纯函数单元测试矩阵）与 `T-07`（真实 PG + Redis 集成测试）补充对应反例断言即可关闭全部条件；待决负责人：需求研发负责人（汪小帅）。

---

## 关键发现清单（按优先级排序）

### [P1] F-01：`calculateUsageMetering` 分维 + 峰谷两次 `ceilDivBigInt` 存在叠加放大误差

- **证据**：[CODE_DESIGN.md](../design/CODE_DESIGN.md) 模块 3（`peakUncachedMicros` 等四维先各做一次 `ceilDivBigInt(..., ONE_MILLION)`，随后 `actualCostMicros` 再做四次 `ceilDivBigInt(..., BPS_BASE)`，`COST_MARKUP` 再基于已向上取整的 `basisPeakSum` 乘 `markupBps` 做第三次向上取整）。
- **触发条件与影响**：
  - 在小 Token 场景（例如 `inputCachedTokens = 10`，单价 `40,000` 微元/1M，理论进价 `0.4` 微元），首次向上取整即变为 `1` 微元，低谷 `5000 bps` 第二次向上取整仍为 `1` 微元（非 50%），且 `COST_MARKUP` 会将 4 个维度各自膨胀的取整尾差乘以 `2.5x` 放大。
  - 虽不影响 `10,000 / 50,000 / 2,000` 这类整除用例（AC-04），但会导致非整除小用量下低谷成本偏离严格 50% 与毛利口径偏差。
- **可执行修正**：
  - 保留未除的缩放分子（单位 `10^-6` 微元）：
    - `rawPeakCostScaled = inUncached * pUncached + inCached * pCached + cacheWrite * pCacheWrite + outTokens * pOutput`
    - `actualCostMicros = ceilDivBigInt(rawPeakCostScaled * offPeakBps, ONE_MILLION * BPS_BASE)`（全局单次向上取整）
    - `rawBasisPeakScaled` 按同样方式汇总后单次 `ceilDivBigInt(rawBasisPeakScaled * chargeOffPeakBps * markupBps * planDiscountBps, ONE_MILLION * pointFaceValueMicros * BPS_BASE * BPS_BASE * BPS_BASE)`。
  - 仅在 `breakdown` 展示分项时单独计算各维参考值，不将分项取整结果回灌主公式。

### [P1] F-02：`settleCommit` 默认 `occurredAt ?? new Date()` 在重试跨峰谷边界时会触发 995 幂等冲突

- **证据**：
  - [CODE_DESIGN.md](../design/CODE_DESIGN.md) 模块 5 `settleCommit` 中：`occurredAt: input.occurredAt ?? new Date()`。
  - 真实源码 `apps/api/src/modules/credit/credit-commit.service.ts:24-27`：`if (hold.status === 'COMMITTED') { if (hold.actualPoints !== input.actualPoints) throw AppError.conflict(..., 'BILLING_IDEMPOTENCY_CONFLICT'); }`。
- **触发条件与影响**：当规则开启 `offPeakBenefitMode = PASS_THROUGH` 且调用方省略 `occurredAt` 时，若首次 `settleCommit` 在 `17:59:59`（高峰）成功提交后响应超时，调用方在 `18:00:01`（低谷）重试同一 `holdId`，两次算出的 `actualPoints` 不同，995 会抛出 `409 BILLING_IDEMPOTENCY_CONFLICT` 而非幂等返回原结果，违背 NFR-04。
- **可执行修正**：
  - 优先要求 `SettleCommitInput.occurredAt` 为必填（与 PRD BF-03 签名 `settleCommit(TenantContext, holdId, 真实物理用量, occurredAt)` 一致）；若允许省略，则兜底取 `hold.createdAt`（确定性时间戳）而非 `new Date()`。

### [P1] F-03：`releaseHold` 对已终态 Hold（`EXPIRED` / `COMMITTED`）的前置拦截与 995 幂等语义不一致

- **证据**：
  - [CODE_DESIGN.md](../design/CODE_DESIGN.md) 模块 5 `releaseHold`：`if (!hold || hold.status === 'RELEASED') return deps.creditService.releaseHold(...)`，随后校验 `!rule.freeOnFailure && !input.forceCancel`。
  - 真实源码 `apps/api/src/modules/credit/credit-hold.service.ts:212-220`：995 对任意 `hold.status !== 'HELD'`（含 `RELEASED`、`EXPIRED`、`COMMITTED`）均返回 `{ replayed: true, releasedPoints: 0, status: hold.status }`。
- **触发条件与影响**：当某规则配置 `freeOnFailure = false` 且 Hold 已由 995 后台任务回收为 `EXPIRED` 后，上游重试 `releaseHold` 会被 985 误判抛出 `409 METERING_HOLD_RELEASE_NOT_ALLOWED`，破坏终态重试幂等性。
- **可执行修正**：将前置直通判断改为 `if (!hold || hold.status !== 'HELD') return deps.creditService.releaseHold(...)`。

### [P2] F-04：商家端 `POST /api/v1/merchant/catalog/quote` 须显式保持非写门禁，确保欠费只读租户可试算续费

- **证据**：`apps/api/src/plugins/auth-guard.ts:63-70`（`requireMerchantAuth` 通过 `isWriteAction` 控制是否拦截 `FROZEN_READONLY` 租户）。
- **影响与建议**：`POST /api/v1/merchant/catalog/quote` 是纯只读试算接口，路由注册时应使用 `guards.requireMerchantAuth({ permission: 'billing.view' })`（不传 `isWriteAction: true`），并在集成测试中确认欠费租户可正常浏览目录与试算续费/升级价。

### [P2] F-05：Seed 命令归属包路径与文件位置未对齐

- **证据**：[TECH_DESIGN.md](../design/TECH_DESIGN.md) §2.3.3 写了 `pnpm --filter @lingshu/db seed:catalog`，但任务分解 `T-05` 将 `catalog-pricing.seed.ts` 规划在 `apps/api/src/modules/catalog-pricing/`。
- **影响与建议**：若脚本入口挂在 `@lingshu/db`，则 `@lingshu/db` 不能反向导入 `apps/api`。建议统一收口：将纯 Seed 执行函数 `seedCatalogAndPricing(db, logger)` 放在 `apps/api/src/modules/catalog-pricing/catalog-pricing.seed.ts`（或直接下沉至 `packages/db/src/seed-catalog.ts` 复用 `@lingshu/billing` 导出的 `DEFAULT_CATALOG_SKUS` / `DEFAULT_PRICING_METERS`），并与 `package.json` 脚本名一一对应。

---

## 减法与边界复核

- **可保留的必要设计**：
  - PG 部分唯一索引 `uq_catalog_skus_active_plan_code`（零运维成本，彻底消除并发启用同 `planCode` 竞态）。
  - `CreditQueryPort.getHoldById` 5 行只读扩展（守住 985/995 单向边界，避免跨模块查表）。
  - `packages/billing` 零 I/O 纯函数 + `BigInt`（直接支撑 BR-01、NFR-01 与高频单元测试）。
- **无明显过度设计**：未引入独立配置中心、定时生效调度器、本地 LRU 缓存或多余抽象层，符合 MVP 原则。
- **业务测试缺口评估**：任务 `T-03` 与 `T-07` 已按 `AC-01 ~ AC-12` 完整规划纯函数单测与真实 PG + Redis 集成测试，本期无前端 UI，**暂无额外必须前置的独立测试计划缺口**；仅需在 `T-03` / `T-07` 中补充 F-01（非整除小用量单次取整）与 F-02/F-03（跨峰谷重试与 `EXPIRED` Hold 释放）的反例断言。

---

## 变更范围与实施前确认项

| 分类 | 事项 | 负责人 |
|---|---|---|
| 本次必须补齐（P1） | F-01 单次 `ceilDivBigInt` 重构、F-02 `settleCommit` 确定性 `occurredAt`、F-03 `releaseHold` 对 `status !== 'HELD'` 透传 | 研发实施阶段直接落实（可先更新设计附录或在 `T-03`/`T-05` 中落地并由单测/集成测试验证） |
| 建议顺手优化（P2） | F-04 确认 `POST /catalog/quote` 不设 `isWriteAction: true`；F-05 对齐 Seed 文件与脚本所在包 | 研发实施阶段落实 |
| 保持现状 | 4 表结构、`credit_holds.meta` 锁快照方案、三域路由 `/api/v1/admin/*` 与 `/api/v1/merchant/*`、Redis 5m TTL + 写后主动失效 | 无需调整 |
