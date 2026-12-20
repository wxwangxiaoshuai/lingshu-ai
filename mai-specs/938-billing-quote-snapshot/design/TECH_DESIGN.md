# P05 统一报价与计费快照 技术方案

> Feature：938 | 有效需求来源：[PRD](../spec/PRD.md) | Profile：standard | 模板：[TECH_DESIGN.tmpl.md](../../_templates/TECH_DESIGN.tmpl.md) | 代码基线：`main@5f98e51` | 状态：评审通过（v3，L4 三路独立评审全部闭环） | 风险级别：L4

[返回需求简报](../BRIEF.md) · [方案评审记录](../review/design_review.md)

## 需求依据与验收

- **有效需求来源**：[PRD：P05 统一报价与计费快照](../spec/PRD.md)（FR-01 ~ FR-07、BR-01 ~ BR-09、NFR-01 ~ NFR-03、AC-01 ~ AC-10）。
- **风险分级（L4）**：涉及积分扣费、成本核算与审批授权依据；方案评审与代码评审均须安排 3 位独立评审者（业务契约、并发隔离与恢复、架构复用/性能与测试可信度）。
- **核心交付边界**：建立公共统一报价与计费快照模型及服务，仅以**临时雇佣审批扣费**作为唯一试点完成全链路迁移，同步收口 D2 套餐员工策略重复函数与 fail-closed；不新增物理表、不修改前端 UI 组件、不改套餐定价。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **最小可行公共抽象（零新包、零新表、零重复算价）**：
   - 契约 Schema 与错误码沉淀至 `@lingshu/shared`（`billing-quote.ts`）；
   - 无 I/O 纯函数核算、摘要签名与核验引擎沉淀至 `@lingshu/billing`（`billing-quote.ts`），**直接复用 `calculateUsageMetering`** 保证与 985 计价引擎（含 `planDiscountBps` 与 `priceBasisUnits`）100% 同口径；
   - 有状态报价生成、只读可花余额预检、历史版本快照核验及 D2 套餐员工策略单源加载（复用 `CatalogPricingCachePort` 热缓存）沉淀至 `@lingshu/core-domains/catalog-pricing`；
   - 复用现有 `pricing_meters`、`pricing_meter_versions`、`hitl_approvals.original_args` 与 `credit_ledger_entries.meta`，**零数据库 DDL 迁移**。
2. **三类定价模式显式区分（防 D22 未知价填 0 复发）**：
   - `FIXED_PRICE`（固定价）：`quotedPoints >= 1`（正整数），可在有效期内锁价直扣（本次试点 `agent.temp_hire`）；
   - `USAGE_ESTIMATE`（预估价）：`quotedPoints >= 0`（非负整数，可附估算依据），用于审批前预检或 `estimateAndHold` 保守预冻结，终态按实耗多退少补；
   - `DYNAMIC_USAGE`（动态用量）：允许 `quotedPoints: null`（显式表达“仅锁定费率版本，无预估总额”），杜绝用 `0` 表达未知价，禁止走固定价锁价直扣。
3. **Fail-Closed 与逾额预检最前置**：
   - 彻底移除临时雇佣链路上全部 `50` 分硬编码兜底价及 `&& deps.creditService` 可选静默跳过；
   - 套餐员工策略读取失败不再 `.catch(() => undefined)` 回落默认池；
   - 余额只读预检严格置于创建 `hitl_approvals` 之前，且与 `consumeDirect` 100% 同口径（校验账户 `FROZEN`、退款暂停桶及 `signedNetAvailablePoints`）；
   - 938 上线前缺少 `billingQuote` 的旧 `PENDING` 临雇审批单确认时一律返回 422 拒绝。

### 1.2 整体架构

```mermaid
flowchart LR
    subgraph Shared["@lingshu/shared (SSOT)"]
      S1[BillingQuoteModeSchema]
      S2[BillingQuoteSnapshotSchema]
      S3[BillingQuoteErrorCodes]
    end

    subgraph Billing["@lingshu/billing (纯函数)"]
      B0[calculateUsageMetering 既有]
      B1[buildFixedPriceQuoteSnapshot]
      B2[buildUsageEstimateQuoteSnapshot]
      B3[verifyFixedPriceQuoteForSettlement]
      B4[computeQuoteSnapshotDigest]
      B0 --> B1 & B2
    end

    subgraph CoreDomains["@lingshu/core-domains/catalog-pricing & credit"]
      C1[createBillingQuoteService]
      C2[loadPlanAgentAccessPolicy + Redis缓存]
      C3[PricingService / CreditQueryPort]
    end

    subgraph Runtime["@lingshu/agent-runtime + apps/agent-worker"]
      R1[createDbTempHireGateAdapter]
      R2[evaluateTempHireEntryGate + engine收口]
    end

    subgraph Api["apps/api"]
      A1[agent-hitl.service.ts]
      A2[agent-preset.service.ts]
    end

    S1 & S2 & S3 --> B1 & B2 & B3
    B1 & B2 & B3 --> C1
    C3 --> C1
    C1 & C2 --> R1
    R1 --> R2
    C1 --> A1
    C2 --> A2
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D-01：固定价采用有效期内限时锁价** | 报价落库完整 `BillingQuoteSnapshot`（含 `rateCardVersion`、`quotedPoints`、`costCnyMicros`、`expiresAt`、`snapshotDigest`），有效期内确认按锁定快照结算，后台调价不打断在途审批。 | 备选为变价即作废重确认（用户多一步打断）。已由用户在 Stage 0 确认。 | 已确认 | §2.1、§2.4.2 |
| **D-02：历史版本不可变快照核验 + `status === 'ACTIVE'` + 复用 `calculateUsageMetering`** | 确认时按 `(meterKey, rateCardVersion)` 查 `pricing_meter_versions`（复合唯一索引点查），校验 `versionEntity.snapshot.status === 'ACTIVE'`（注：停用规则产生新版本 v2，v1 仍为 `ACTIVE`，不影响 AC-03B），并复用 `calculateUsageMetering` 重算核对 `quotedPoints`/`costCnyMicros`/`snapshotDigest`。 | 确认时多 1 次按主键索引点查（<2ms）；彻底消除算价双轨分裂与 JSON 篡改风险。 | 已按评审修订 | §2.4.2 |
| **D-03：余额前置预检同口径（净可花余额/冻结/退款暂停）+ `BLOCK_CREDIT_INSUFFICIENT` 完整 Durable 收口** | `precheckBalanceForQuote` 调 `CreditQueryPort.getSpendableSummary(ctx)` 与 `consumeDirect` 100% 同口径；拦截时按 `credit-insufficient-record.ts` 构造双帧 A2UI（`createSurface + updateComponents`，`availablePoints = Math.max(0, spendableNet)`，仅 `billing.manage` 下发），补齐 `turn/start`、`user/message`、`assistant/message`、`turn/end(COMPLETED)` 并提交 `durableStore.commitMilestone`（零审批单、零 `WAIT_SIGNAL`）。 | 需在 `engine.ts:242-268` 按 `kind` 分流处理 `SUSPEND_HITL` 与 `BLOCK_CREDIT_INSUFFICIENT`。 | 已按评审修订 | §2.2.4、§2.4.4 |
| **D-04：D-04 补偿重入前置到 `status !== 'PENDING'` 与 `expiresAt <= now` 之前 + 指纹核对 + 并发作废回冲** | 在 `agent-hitl.service.ts:323` 之前，对商业临雇 `APPROVED` 先查 `findLedgerByIdempotencyKey` 并核对 `entryType/meterKey/deltaPoints/costCnyMicros`；已落账且状态为 `PENDING | EXPIRED` 时走受限补偿跃迁 `transitionPendingOrExpiredForTempHireRecovery`；若已被并发新单置 `CANCELLED` 则记录告警并走确定性幂等键回冲；若 `signalTurn` 返回 `ALREADY_RESOLVED`（旧 Turn 已超时）仍正常提交放行。 | 新增 1 个仅限 `PENDING | EXPIRED -> APPROVED` 的受限仓储方法与补偿日志。 | 已按评审修订 | §2.1.2 B、§2.4.3 |
| **D-05：D2 套餐策略单源化 + 复用 Redis 热缓存 + fail-closed** | 下沉 `loadPlanAgentAccessPolicy({ db, cache, planCode })` 到 `@lingshu/core-domains/catalog-pricing`，优先读 `CatalogPricingCachePort.getActiveSkus()`（300s TTL），未命中回源全量 `listActiveSkus(tx)` 回填缓存（绝不用 `'PLAN'` 子集污染全量商品目录缓存）再在内存中按 `skuType === 'PLAN'` 过滤；仅回源抛错时 fail-closed 抛 `503 PLAN_POLICY_UNAVAILABLE`；`agent-preset.service.ts` 各调用点直接透传 503。 | DB 抖动且缓存失效时报错而非降级放行，兼顾性能与安全。 | 已通过复评 | §2.4.5 |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计（零新增物理表）

1. **统一报价快照 Schema（新增 `packages/shared/src/billing-quote.ts`）**：
   - `BILLING_QUOTE_MODES = ['FIXED_PRICE', 'USAGE_ESTIMATE', 'DYNAMIC_USAGE'] as const`
   - `BillingQuoteSnapshot`（写入 `hitl_approvals.original_args.billingQuote`）：
     - `quoteVersion: 1`
     - `quoteId: string`（`bqt_` 前缀或随机 ID，用于追踪与账本 `meta` 关联）
     - `meterKey: string`（如 `agent.temp_hire`）
     - `rateCardVersion: number`（正整数，对应 `pricing_meter_versions.version`）
     - `pricingMode: 'FIXED_PRICE' | 'USAGE_ESTIMATE' | 'DYNAMIC_USAGE'`
     - `quotedPoints: number | null`（`superRefine` 强约束：`FIXED_PRICE` 必为正整数 `>= 1`；`USAGE_ESTIMATE` 必为非负整数 `>= 0`；`DYNAMIC_USAGE` 允许 `null` 表示仅锁费率版本、无预估总额，杜绝用 `0` 表达未知价）
     - `costCnyMicros: number | null`（`FIXED_PRICE` 与 `USAGE_ESTIMATE` 为非负整数；`DYNAMIC_USAGE` 允许 `null`）
     - `planCode: PlanCode | null`（参与 985 `planDiscountBps` 核算的套餐编码）
     - `usageBasis?: Record<string, unknown>`（可选，供 `USAGE_ESTIMATE` 记录估算入参）
     - `quotedAt: string`（ISO 8601 时间戳）
     - `expiresAt: string`（ISO 8601 时间戳，必须严格晚于 `quotedAt`）
     - `snapshotDigest: string`（SHA-256 十六进制摘要，由规范化字段确定性计算）
2. **复用现有表字段（零 DDL 变更）**：
   - `hitl_approvals.original_args`（JSONB）：保留原有 `agentCode`、`userText`、`fileIds`，新增 `billingQuote: BillingQuoteSnapshot`。
   - `credit_ledger_entries.meta`（JSONB）：在 `consumeDirect` 时写入 `{ quoteId, quoteVersion, rateCardVersion, pricingMode, quotedAt, expiresAt, approvalId }`。
   - `pricing_meter_versions`：复用现有不可变版本快照表及 `uq_pricing_meter_versions_key_ver(meter_key, version)` 复合唯一索引。

#### 2.1.2 数据流设计

**A. 临时雇佣入口门禁主链路与失败路径（`evaluateBeforeRun`）**：
1. `ctx.tenantId === PLATFORM_TENANT_ID` → 直接返回 `{ decision: 'ALLOW' }`。
2. 读套餐员工策略 `loadPlanAgentAccessPolicy({ db, cache, planCode })`：
   - 命中 Redis 缓存（`CatalogPricingCachePort.getActiveSkus`）直接解析；未命中回源 PG 并回填；
   - 回源异常 → fail-closed 向上抛出 `503 PLAN_POLICY_UNAVAILABLE`，不降级。
3. `checkAgentAccess(...)`：
   - `INCLUDED` → `ALLOW`；
   - `DENIED`（除 `TRIAL + orchestrator` 既定例外）→ 抛 `403`；
   - `TEMP_HIRE_ALLOWED` → 检查会话 `tempHiredAgents` 是否已含该 `agentCode`，已含则 `ALLOW`。
4. 调用 `billingQuoteService.quoteFixedPrice({ meterKey: 'agent.temp_hire', planCode, now, ttlMs: HITL_DEFAULT_TTL_MS })`：
   - 经 `pricingService.getActiveMeterByKey` 读取生效规则（停用/缺失直接抛 `422 BILLING_QUOTE_UNAVAILABLE`）；
   - 经 `buildFixedPriceQuoteSnapshot` 复用 `calculateUsageMetering` 计算 `quotedPoints` 与 `costCnyMicros`；
   - 任意异常均 fail-closed 抛错，**不建审批单、绝不回退 50 分**。
5. 调用 `billingQuoteService.precheckBalanceForQuote(ctx, quote)`：
   - 调用 `creditQueryPort.getSpendableSummary(ctx)`（与 `consumeDirect` 100% 同口径）；
   - 若 `summary.status === 'FROZEN'` → 抛 `403 CREDIT_ACCOUNT_FROZEN`；
   - 若因退款暂停导致全部可用桶不可花（`blockedByRefundPause === true`）→ 抛 `409 SUBSCRIPTION_REFUND_BLOCKED`；
   - 若 `summary.spendableNetAvailablePoints < quote.quotedPoints` → 返回 `{ decision: 'BLOCK_CREDIT_INSUFFICIENT', requiredPoints: quote.quotedPoints, availablePoints: Math.max(0, summary.spendableNetAvailablePoints), signedNetAvailablePoints: summary.spendableNetAvailablePoints, summaryText, a2uiSurfaces? }`（仅 `hasPermission(ctx.role, 'billing.manage')` 附带 `createSurface + updateComponents` 双帧 `credit_insufficient` 卡片），**不建审批单**。
6. 余额充足 → 在 `withTenantTransaction` 中创建 `hitl_approvals`（`originalArgs.billingQuote = quote`，`expiresAt = new Date(quote.expiresAt)`），推送 `temp_hire_confirm` 卡片并返回 `SUSPEND_HITL`。

**B. 临时雇佣审批确认主链路与全故障恢复路径（`decideApproval`）**：
1. 获取审批级分布式锁 `hitl:decide:${approvalId}` + 租约心跳校验，加载并鉴权审批单（`loadAndAuthorizeApproval`），检查 `decisionIdempotencyKey` 幂等重放。
2. 判定是否为商业临雇确认：`const isCommercialTempHireApprove = !isPlatformTest && approval.actionType === 'agent.temp_hire' && input.decision === 'APPROVED'`（其中 `isPlatformTest = Boolean(opts?.platformTestMode && ctx.tenantId === PLATFORM_TENANT_ID)`）。
3. **步骤 3（前置在 `agent-hitl.service.ts:323` 通用状态/过期拦截之前）**：若 `isCommercialTempHireApprove`：
   - **3.1 Fail-Closed 依赖检查**：若 `!deps.creditService || !deps.billingQuoteService || !deps.creditQueryPort`，直接抛 `503 BILLING_QUOTE_UNAVAILABLE`（彻底移除 `&& deps.creditService` 可选静默跳过）。
   - **3.2 解析报价快照**：`BillingQuoteSnapshotSchema.safeParse(approval.originalArgs?.billingQuote)`；缺失或非法（含 938 上线前旧单）→ 抛 `422 BILLING_QUOTE_MISSING`（「审批单已过期或缺少报价依据，请重新发起」）。
   - **3.3 D-04 已落账补偿重入检查**：查 `existingLedger = await deps.creditQueryPort.findLedgerByIdempotencyKey(ctx, 'hitl_temp_hire:' + approval.id)`：
     - 若**已落账**：校验 `existingLedger.entryType === 'CONSUME' && existingLedger.meterKey === quote.meterKey && Math.abs(existingLedger.deltaPoints) === quote.quotedPoints && existingLedger.costCnyMicros === quote.costCnyMicros`（不一致抛 `409 BILLING_IDEMPOTENCY_CONFLICT`）：
       - 若 `approval.status === 'PENDING' || approval.status === 'EXPIRED'` → 标记 `isTempHireRecovery = true`，**跳过后续 323/326 行的通用状态与过期拦截**以及报价有效期核验，直接进入步骤 4 幂等重放与补偿跃迁；
       - 若 `approval.status === 'APPROVED'` → 沿用既有已处理返回或 `409 HITL_APPROVAL_ALREADY_DECIDED`（不重复扣费）；
       - 若 `approval.status === 'CANCELLED'` → 记录结构化告警并调用幂等回冲（见故障矩阵），返回 `409 HITL_APPROVAL_ALREADY_DECIDED`；
       - 若 `approval.status === 'REJECTED'` → 抛 `409 HITL_APPROVAL_ALREADY_DECIDED` 并记告警。
     - 若**未落账**：
       - 若 `approval.status !== 'PENDING'` → 按原 323 行抛 `409 HITL_APPROVAL_ALREADY_DECIDED`；
       - 执行 `billingQuoteService.verifyLockedQuoteForSettlement({ quote, expectedMeterKey: 'agent.temp_hire', now: new Date(), approvalExpiresAt: approval.expiresAt })`：
         - 过期（`now >= min(quote.expiresAt, approval.expiresAt)`）→ 抛 `422 BILLING_QUOTE_EXPIRED`（「报价已过期，请重新发起临时雇佣」），不再被通用 326 行误报为 409；
         - 历史版本快照缺失、`snapshot.status !== 'ACTIVE'` 或重算摘要/金额/成本不一致 → 抛 `422 BILLING_QUOTE_INTEGRITY_FAILED`（「报价依据不可核验，请重新发起」）。
4. **步骤 4（幂等直扣）**：调用 `creditService.consumeDirect(ctx, { points: quote.quotedPoints, costCnyMicros: quote.costCnyMicros, meterKey: quote.meterKey, idempotencyKey: 'hitl_temp_hire:' + approval.id, bizRefId: approval.id, storeId, actorId: ctx.userId, allowOverdraft: false, meta: { ... } })`。余额不足时抛 402，审批单保持 `PENDING`，零扣费不放行。
5. **步骤 5（原子状态跃迁与行锁放行）**：进入 `withTenantTransaction`：
   - 正常路径调 `transitionFromPending`；`isTempHireRecovery === true` 调受限方法 `transitionPendingOrExpiredForTempHireRecovery`（仅允许 `status IN ('PENDING', 'EXPIRED') -> 'APPROVED'`）；
   - 若跃迁返回 `null`：事务内回查最新 `approval.status`——若已被并发 `replacePendingAndCreate` 置为 `CANCELLED`，退出事务后调用 `creditService.refundConsumption(ctx, { originalLedgerId: consumeResult.ledgerId, idempotencyKey: 'hitl_temp_hire_cancel_refund:' + approval.id, ... })`（前置 D-04 命中 `CANCELLED` 时传 `existingLedger.id`）并记结构化告警，再抛 `409 HITL_APPROVAL_ALREADY_DECIDED`；
   - 跃迁成功后，调 `agentSessionRepository.appendTempHiredAgent`（内部对 `agent_sessions` 行加 `FOR UPDATE` 行锁 + 按 `agentCode`/`approvalId` 去重）；
   - Durable `signalTurn` 唤醒原 Turn：在 `isTempHireRecovery` 场景下，即使旧 Turn 已超时导致 `signalTurn` 返回 `ALREADY_RESOLVED`，仍正常提交事务并记录结构化日志，确保会话放行持久化、后续对话免重复扣费。

#### 2.1.3 接口设计

- **错误码新增（`@lingshu/shared`）**：
  - `BILLING_QUOTE_UNAVAILABLE`（422 / 503）：计价规则缺失、停用、配置不支持、读价失败或核心计费依赖未就绪；
  - `BILLING_QUOTE_MISSING`（422）：审批单缺少结构化报价快照（含上线前旧单）；
  - `BILLING_QUOTE_EXPIRED`（422）：报价已超出锁价有效期；
  - `BILLING_QUOTE_INTEGRITY_FAILED`（422）：历史版本快照缺失、非 `ACTIVE` 或与锁定报价不一致；
  - `PLAN_POLICY_UNAVAILABLE`（503）：套餐员工准入策略回源读取失败（fail-closed）。
- **核心公共服务端口**：
  - `@lingshu/core-domains/credit` `CreditQueryPort` 新增：
    - `getSpendableSummary(ctx: TenantContext): Promise<CreditSpendableSummary>`（在 `getAccountSummary` 基础上复用 `bucketsSpendableDuringRefundPause` 返回 `status`、`spendableNetAvailablePoints`、`blockedByRefundPause`）
    - `findLedgerByIdempotencyKey(ctx: TenantContext, idempotencyKey: string): Promise<CreditLedgerEntryEntity | null>`（租户隔离只读查询，强制 `TenantTx` + `ctx.tenantId`）
  - `@lingshu/core-domains/catalog-pricing` 新增：
    - `BillingQuoteService`：`quoteFixedPrice`、`quoteUsageEstimate`（薄包装委托 `calculateUsageMetering`）、`precheckBalanceForQuote`、`verifyLockedQuoteForSettlement`
    - `loadPlanAgentAccessPolicy({ db, cache, planCode })`

### 2.2 分模块详细设计

#### 2.2.1 `@lingshu/shared`
- 新增 `packages/shared/src/billing-quote.ts` 并从 `packages/shared/src/index.ts` 导出：`BILLING_QUOTE_MODES`、`BillingQuoteModeSchema`、`BillingQuoteSnapshotSchema`（含 `superRefine` 三模式不变量校验）、`TEMP_HIRE_QUOTE_TTL_MS`（与 `HITL_DEFAULT_TTL_MS` 对齐）及错误码常量。

#### 2.2.2 `@lingshu/billing`
- 新增 `packages/billing/src/domain/billing-quote.ts` 并从 `packages/billing/src/index.ts` 导出：
  - `computeQuoteSnapshotDigest(...)`：基于 `node:crypto` `createHash('sha256')`；
  - `buildFixedPriceQuoteSnapshot(...)`：前置校验 `FLAT_UNIT` + `FIXED_POINTS` + `pointsPerUnit > 0` + `unitCostMicros >= 0`，**直接复用 `calculateUsageMetering({ rule, usage: { mode: 'FLAT_UNIT', quantity: 1 }, occurredAt: now, planCode })`** 得出 `quotedPoints` 与 `costCnyMicros`；
  - `buildUsageEstimateQuoteSnapshot(...)`：最小薄包装复用 `calculateUsageMetering`；
  - `verifyFixedPriceQuoteForSettlement(...)`：纯函数校验模式、`quotedAt < expiresAt`、`now >= min(quote.expiresAt, approvalExpiresAt)`、`versionStatus === 'ACTIVE'` 及重算一致性，**绝不内部抛错**，统一返回 `QuoteVerificationResult`。

#### 2.2.3 `@lingshu/core-domains` & `@lingshu/db`
- `packages/core-domains/src/catalog-pricing/billing-quote.service.ts`：实现 `createBillingQuoteService`（单向依赖 `PricingService`、`CreditQueryPort`、`Logger`）。
- `packages/core-domains/src/catalog-pricing/plan-agent-policy.ts`：实现 `loadPlanAgentAccessPolicy({ db, cache, planCode })`，优先读 `CatalogPricingCachePort.getActiveSkus()`，未命中回源全量 `catalogPricingRepository.listActiveSkus(tx)`（不传 `'PLAN'`，避免子集回填污染全站 `CREDIT_PACK`/`TRIAL_PACK` 目录缓存）并回填缓存，内存中继续以 `skuType === 'PLAN' && planCode === deps.planCode` 过滤（不改变 `TRIAL_PACK` 行为），回源失败抛 `503 PLAN_POLICY_UNAVAILABLE`。
- `packages/core-domains/src/credit/credit-query.port.ts`：新增 `getSpendableSummary(ctx)` 与 `findLedgerByIdempotencyKey(ctx, idempotencyKey)`（复用 `store.findLedgerByIdempotencyKey`）。
- `packages/db/src/repositories/agent-session.repo.ts`：`appendTempHiredAgent` 在读取前对 `agent_sessions` 行加 `.for('update')` 行锁，防止同会话并发确认丢更新。
- `packages/db/src/repositories/hitl-approval.repo.ts`：新增受限方法 `transitionPendingOrExpiredForTempHireRecovery`（`WHERE tenant_id = ? AND id = ? AND action_type = 'agent.temp_hire' AND status IN ('PENDING', 'EXPIRED')`）。

#### 2.2.4 `@lingshu/agent-runtime` & `apps/agent-worker`
- `packages/agent-runtime/src/core/hitl-types.ts`：`TempHireGatePort.evaluateBeforeRun` 返回联合类型新增 `BLOCK_CREDIT_INSUFFICIENT`（含 `requiredPoints`、`availablePoints`、`signedNetAvailablePoints`、`assistantText`、`a2uiSurfaces?: readonly A2UIV1Message[]`）。
- `packages/agent-runtime/src/adapters/db-hitl-gate.ts`：
  - 移除 `.catch(() => undefined)` 与 `.catch(() => 50)`；
  - 构造 `credit_insufficient` 双帧卡片（`createSurface + updateComponents`，复用与 `credit-insufficient-record.ts:143-169` 一致的 A2UI v1.0 结构，仅 `hasPermission(ctx.role, 'billing.manage')` 时下发）；
  - 余额充足时落库 `originalArgs.billingQuote = quote`，`expiresAt = new Date(quote.expiresAt)`。
- `packages/agent-runtime/src/core/engine-prepare.ts` & `engine.ts`：
  - `evaluateTempHireEntryGate` 返回判别联合类型 `{ kind: 'SUSPEND_HITL'; suspendedApprovalId } | { kind: 'BLOCK_CREDIT_INSUFFICIENT'; assistantText; a2uiSurfaces? } | null`；
  - `BLOCK_CREDIT_INSUFFICIENT` 分支按序写入 `turn/start`、`user/message`、`assistant/message`（含 `a2uiSurfaces`）、`turn/end(COMPLETED)`，向 `sink` 推送卡片与文本，并在 `durableCtx` 存在时调用 `durableStore.commitMilestone` 原子落盘（`ledgerMutations: []`，零 `WAIT_SIGNAL`）；
  - `engine.ts:250-267` 按 `kind` 分流：`BLOCK_CREDIT_INSUFFICIENT` 执行 `saveSessionCheckpoint`、`persistRunMetrics(status: 'COMPLETED', turnEndReason: 'COMPLETED', errorCode: 'BILLING_INSUFFICIENT_CREDITS')`、`runAfterRun`，返回 `finalText: assistantText` 且不设置 `hitlApprovalId`。
- `apps/agent-worker/src/worker-app.ts`：为 `tempHireGate` 强装配真实 `pricingService`、`creditQueryPort` 与 `CatalogPricingCachePort`（若 `opts` 未传则基于 `dbHandle.db` + `redisHandle.client` 构造真实实例，**严禁复用任何返回 `availablePoints: 0` 的假 stub**）；删除 `apps/agent-worker/src/plan-policy.ts`。

#### 2.2.5 `apps/api`
- `apps/api/src/modules/agent/agent-hitl.service.ts`：按 §2.1.2 B 改造 `decideApproval`，注入 `billingQuoteService` 与 `creditQueryPort`，彻底删除 `unitPoints = 50` 兜底与 `&& deps.creditService` 可选判空。
- `apps/api/src/modules/agent/agent-preset.service.ts`：删除重复 `loadPlanAgentPolicy`，改为调用共享 `loadPlanAgentAccessPolicy({ db: deps.db, cache, planCode })`，各调用点直接透传 `503 PLAN_POLICY_UNAVAILABLE`（禁止 `.catch` 吞错）。

#### 2.2.6 自动化静态门禁（避开已占用的 `Q3`）与公共使用规范
- 在 `scripts/constraints/governance.mjs` 中新增 AST 硬阻断规则 **`B3`（计费报价与策略防硬编码兜底）**（不占用既有 `Q3`），基于 TypeScript AST 精准检查：
  1. `db-hitl-gate.ts`、`agent-hitl.service.ts`、`apps/agent-worker/src/` 中禁止对计价/策略调用附加 `.catch(() => <NumericLiteral | undefined | null>)`，且禁止 `agent.temp_hire` 路径中出现硬编码回退价字面量；
  2. 全仓仅允许在 `packages/core-domains/src/catalog-pricing/plan-agent-policy.ts` 定义套餐员工策略加载函数，禁止重复定义 `loadWorkerPlanAgentPolicy` / `loadPlanAgentPolicy`。
- 在 `scripts/constraints/governance.test.mjs` 新增正反例单测，验证零误报与绕过拦截。
- **公共接口正确用例与禁止反例**：
  - ✅ 正确：审批前调 `billingQuoteService.quoteFixedPrice` → `precheckBalanceForQuote` → 落完整 `BillingQuoteSnapshot` → 确认时先查 D-04 账本幂等再调 `verifyLockedQuoteForSettlement` → 按 `quote.quotedPoints` / `quote.costCnyMicros` 幂等直扣。
  - ❌ 禁止反例：仅拼摘要数字不落快照；读价失败或停用回落 50 分；先建审批单再查余额；用毛余额 `availablePoints` 代替净可花余额 `spendableNetAvailablePoints`；在 `apps/*` 复制 `loadPlanAgentPolicy` 或 `.catch(() => undefined)`。

### 2.3 第三阶段剩余业务迁移清单（不纳入本次编码）

| 业务模块 / 文件位置 | 现状债务 | 建议目标模式 | 迁移阶段 |
|---|---|---|---|
| `apps/api/src/modules/agent/agent.service.ts:257-267`、`credit-insufficient-record.ts:164`（D22） | 对话入口余额不足时用 `requiredPoints: 0` 表达未知估价，卡片计算还差 0 且固定展示充值 | 接入 `DYNAMIC_USAGE`（`quotedPoints: null`）或 `USAGE_ESTIMATE` + 权限分级动作 | 第三阶段 |
| `packages/capability-hub/src/services/runtime-bridge.service.ts`（ToolPlane 审批前预检） | 工具调用预检直接读 `pricingService` 估算，未落报价版本快照至工具审批单 | 接入 `BillingQuoteService.quoteUsageEstimate` 并在审批单记录估价版本 | 第三阶段 |
| `apps/agent-worker/src/system-packs/open-media.ts`（生视频 L2 原位确认卡） | 媒资确认卡展示预估积分，但未绑定统一 `BillingQuoteSnapshot` | 接入 `BillingQuoteService.quoteUsageEstimate` 统一预检与确认卡契约 | 第三阶段 |
| `packages/ui/src/ai/a2ui-business-cards.tsx:252-287`（D22 前端渲染） | `requiredPoints` 为 0 时展示「还差 0 积分」 | 配合后端 D22 完整改造增加未知估价文案分支与权限判断 | 第三阶段 |

---

### 2.4 供评审的代码设计（for review check）

> 以下为供架构评审与并发/恢复核验的关键代码骨架与分支示意（非已实现源码，验证状态：待复评）。

#### 1. 统一报价快照契约（拟新增 `packages/shared/src/billing-quote.ts`）

```ts
export const BILLING_QUOTE_MODES = ['FIXED_PRICE', 'USAGE_ESTIMATE', 'DYNAMIC_USAGE'] as const;
export const BillingQuoteModeSchema = z.enum(BILLING_QUOTE_MODES);
export type BillingQuoteMode = z.infer<typeof BillingQuoteModeSchema>;

export const BillingQuoteSnapshotSchema = z
  .object({
    quoteVersion: z.literal(1),
    quoteId: z.string().min(8).max(64),
    meterKey: z.string().min(1).max(128),
    rateCardVersion: z.number().int().positive(),
    pricingMode: BillingQuoteModeSchema,
    quotedPoints: z.number().int().min(0).nullable(),
    costCnyMicros: z.number().int().min(0).nullable(),
    planCode: PlanCodeSchema.nullable(),
    usageBasis: z.record(z.unknown()).optional(),
    quotedAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    snapshotDigest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()
  .superRefine((val, ctx) => {
    const qMs = Date.parse(val.quotedAt);
    const eMs = Date.parse(val.expiresAt);
    if (!Number.isFinite(qMs) || !Number.isFinite(eMs) || eMs <= qMs) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['expiresAt'], message: 'expiresAt 必须晚于 quotedAt' });
    }
    if (val.pricingMode === 'FIXED_PRICE') {
      if (val.quotedPoints === null || val.quotedPoints <= 0) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['quotedPoints'], message: '固定价 quotedPoints 必须为正整数' });
      }
      if (val.costCnyMicros === null || val.costCnyMicros < 0) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['costCnyMicros'], message: '固定价 costCnyMicros 必须为非负整数' });
      }
    }
    if (val.pricingMode === 'USAGE_ESTIMATE' && (val.quotedPoints === null || val.costCnyMicros === null)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['quotedPoints'], message: '预估价必须提供非负 quotedPoints 与 costCnyMicros' });
    }
  });
```

#### 2. 纯函数固定价构建与锁价核验（复用 `calculateUsageMetering`，拟新增 `packages/billing/src/domain/billing-quote.ts`）

```ts
function computeFixedPriceAmounts(rule: PricingMeterRuleSnapshot, now: Date, planCode: PlanCode | null) {
  if (rule.mode !== 'FLAT_UNIT' || rule.chargeConfig.strategy !== 'FIXED_POINTS') {
    return { ok: false as const, reason: `计价规则 ${rule.meterKey} 未配置 FLAT_UNIT + FIXED_POINTS` };
  }
  const pointsPerUnit = rule.chargeConfig.pointsPerUnit;
  if (!Number.isInteger(pointsPerUnit) || pointsPerUnit <= 0) {
    return { ok: false as const, reason: `计价规则 ${rule.meterKey} 固定积分单价无效` };
  }
  if (rule.costConfig.mode !== 'FLAT_UNIT' || !Number.isInteger(rule.costConfig.unitCostMicros) || rule.costConfig.unitCostMicros < 0) {
    return { ok: false as const, reason: `计价规则 ${rule.meterKey} 单位成本配置无效` };
  }
  // 复用 985 权威纯函数，自动对齐 planDiscountBps 与 priceBasisUnits
  const metered = calculateUsageMetering({
    rule,
    usage: { mode: 'FLAT_UNIT', quantity: 1 },
    occurredAt: now,
    planCode: planCode ?? undefined,
  });
  if (!Number.isInteger(metered.points) || metered.points <= 0) {
    return { ok: false as const, reason: `计价规则 ${rule.meterKey} 计算得到的固定积分无效` };
  }
  return { ok: true as const, quotedPoints: metered.points, costCnyMicros: metered.costCnyMicros };
}

export function verifyFixedPriceQuoteForSettlement(input: {
  readonly quote: BillingQuoteSnapshot;
  readonly expectedMeterKey: string;
  readonly versionRule: PricingMeterRuleSnapshot | null;
  readonly versionStatus: PricingMeterStatus | null;
  readonly now: Date;
  readonly approvalExpiresAt?: Date | null;
}): QuoteVerificationResult {
  if (input.quote.pricingMode !== 'FIXED_PRICE' || input.quote.meterKey !== input.expectedMeterKey) {
    return { status: 'INVALID_SNAPSHOT', reason: '报价模式或计量项与当前结算场景不匹配' };
  }
  const quotedMs = Date.parse(input.quote.quotedAt);
  const quoteExpiresMs = Date.parse(input.quote.expiresAt);
  if (!Number.isFinite(quotedMs) || !Number.isFinite(quoteExpiresMs) || quoteExpiresMs <= quotedMs) {
    return { status: 'INVALID_SNAPSHOT', reason: '报价时间区间非法' };
  }
  const effectiveDeadlineMs = input.approvalExpiresAt
    ? Math.min(quoteExpiresMs, input.approvalExpiresAt.getTime())
    : quoteExpiresMs;
  if (input.now.getTime() >= effectiveDeadlineMs) {
    return { status: 'EXPIRED', reason: '报价已超过有效期，请重新发起' };
  }
  if (!input.versionRule || input.versionRule.version !== input.quote.rateCardVersion || input.versionStatus !== 'ACTIVE') {
    return { status: 'VERSION_MISMATCH', reason: '对应版本的生效计价规则快照缺失或非 ACTIVE 状态' };
  }
  const calc = computeFixedPriceAmounts(input.versionRule, new Date(quotedMs), input.quote.planCode);
  if (!calc.ok) {
    return { status: 'VERSION_MISMATCH', reason: calc.reason };
  }
  const expectedDigest = computeQuoteSnapshotDigest({
    quoteVersion: 1,
    meterKey: input.versionRule.meterKey,
    rateCardVersion: input.versionRule.version,
    pricingMode: 'FIXED_PRICE',
    quotedPoints: calc.quotedPoints,
    costCnyMicros: calc.costCnyMicros,
    planCode: input.quote.planCode,
  });
  if (
    calc.quotedPoints !== input.quote.quotedPoints ||
    calc.costCnyMicros !== input.quote.costCnyMicros ||
    expectedDigest !== input.quote.snapshotDigest
  ) {
    return { status: 'VERSION_MISMATCH', reason: '锁定报价与历史版本快照不一致' };
  }
  return { status: 'VALID', quote: input.quote };
}
```

#### 3. 审批确认前置 D-04 补偿检查 + 锁价扣费 + 并发作废回冲（拟修改 `apps/api/src/modules/agent/agent-hitl.service.ts`）

```ts
const isPlatformTest = Boolean(opts?.platformTestMode && ctx.tenantId === PLATFORM_TENANT_ID);
const isCommercialTempHireApprove =
  !isPlatformTest && approval.actionType === 'agent.temp_hire' && input.decision === 'APPROVED';

let lockedTempHireQuote: BillingQuoteSnapshot | null = null;
let isTempHireRecovery = false;

// 置于通用 status !== 'PENDING' (323行) 与 expiresAt <= now (326行) 拦截之前
if (isCommercialTempHireApprove) {
  if (!deps.creditService || !deps.billingQuoteService || !deps.creditQueryPort) {
    throw AppError.of({ code: 'BILLING_QUOTE_UNAVAILABLE', httpStatus: 503, message: '计费或报价核验服务不可用，请稍后重试' });
  }
  const parsedQuote = BillingQuoteSnapshotSchema.safeParse(
    (approval.originalArgs as Record<string, unknown> | null)?.billingQuote,
  );
  if (!parsedQuote.success || parsedQuote.data.quotedPoints === null || parsedQuote.data.costCnyMicros === null) {
    throw AppError.of({ code: 'BILLING_QUOTE_MISSING', httpStatus: 422, message: '审批单已过期或缺少报价依据，请重新发起' });
  }
  lockedTempHireQuote = parsedQuote.data;
  const idempotencyKey = `hitl_temp_hire:${approval.id}`;

  await lease.checkpoint('remote');
  const existingLedger = await deps.creditQueryPort.findLedgerByIdempotencyKey(ctx, idempotencyKey);
  if (existingLedger) {
    // 严格核对已落账记录与锁定报价一致，防脏数据绕过
    const ledgerMatches =
      existingLedger.entryType === 'CONSUME' &&
      existingLedger.meterKey === lockedTempHireQuote.meterKey &&
      Math.abs(existingLedger.deltaPoints) === lockedTempHireQuote.quotedPoints &&
      existingLedger.costCnyMicros === lockedTempHireQuote.costCnyMicros;
    if (!ledgerMatches) {
      throw AppError.conflict('临时雇佣账本幂等记录与锁定报价不一致', 'BILLING_IDEMPOTENCY_CONFLICT');
    }
    if (approval.status === 'PENDING' || approval.status === 'EXPIRED') {
      isTempHireRecovery = true;
    } else if (approval.status === 'CANCELLED') {
      await deps.creditService.refundConsumption(ctx, {
        originalLedgerId: existingLedger.id,
        idempotencyKey: `hitl_temp_hire_cancel_refund:${approval.id}`,
        reason: '审批单已被同会话新请求替代，自动退回已扣临时雇佣积分',
      });
      throw AppError.of({ code: 'HITL_APPROVAL_ALREADY_DECIDED', httpStatus: 409, message: '审批单已被新请求替代，已自动退回扣费' });
    } else {
      throw AppError.of({ code: 'HITL_APPROVAL_ALREADY_DECIDED', httpStatus: 409, message: `审批单已处理（${approval.status}）` });
    }
  } else {
    if (approval.status !== 'PENDING') {
      throw AppError.of({ code: 'HITL_APPROVAL_ALREADY_DECIDED', httpStatus: 409, message: `审批单已处理（${approval.status}）` });
    }
    await lease.checkpoint('remote');
    await deps.billingQuoteService.verifyLockedQuoteForSettlement({
      quote: lockedTempHireQuote,
      expectedMeterKey: 'agent.temp_hire',
      now: new Date(),
      approvalExpiresAt: approval.expiresAt,
    });
  }
}

// 非临雇恢复场景仍走既有 323/326 通用状态与过期拦截
if (!isCommercialTempHireApprove) {
  if (approval.status !== 'PENDING') { /* 原 409 */ }
  if (approval.expiresAt.getTime() <= Date.now()) { /* 原 markExpired + 409 */ }
}
```

#### 4. `BLOCK_CREDIT_INSUFFICIENT` 双帧卡片与 `engine.ts` Durable 收口（拟修改 `packages/agent-runtime/src/core/engine-prepare.ts` & `engine.ts`）

```ts
export type TempHireEntryGateOutcome =
  | { readonly kind: 'SUSPEND_HITL'; readonly suspendedApprovalId: HitlApprovalId }
  | { readonly kind: 'BLOCK_CREDIT_INSUFFICIENT'; readonly assistantText: string; readonly a2uiSurfaces?: readonly A2UIV1Message[] };

// engine-prepare.ts 中处理 decision.decision === 'BLOCK_CREDIT_INSUFFICIENT'：
// 实施时核对 StreamSinkPort 真实文本推送方法名（emitToken / emitTextDelta）及 turnId / surfaceOp 元数据，
// 并在 durableCtx 下复用 hasTurnEventType 避免极端重试重复写入 turn/start 与 user/message。
const alreadyHasUserMessage = deps.durableCtx
  ? await deps.durableCtx.durableStore.hasTurnEventType(deps.input.ctx.tenantId, deps.durableCtx.turnId, 'user/message')
  : false;
const newDurableEvents: NewDurableEvent[] = [
  ...(!alreadyHasUserMessage
    ? [
        { type: 'turn/start', payload: { runId: deps.input.runId, turnId: deps.durableCtx?.turnId, agentCode: deps.agentCode } },
        { type: 'user/message', payload: { turnId: deps.durableCtx?.turnId, text: deps.input.userText, fileIds: deps.input.fileIds ?? [] } },
      ]
    : []),
  {
    type: 'assistant/message',
    payload: {
      turnId: deps.durableCtx?.turnId,
      text: decision.assistantText,
      ...(decision.a2uiSurfaces ? { a2uiSurfaces: decision.a2uiSurfaces } : {}),
    },
    ...(decision.a2uiSurfaces ? { surfaceOp: 'append' as const } : {}),
  },
  { type: 'turn/end', payload: { runId: deps.input.runId, turnEndReason: 'COMPLETED' } },
];
for (const evt of newDurableEvents) deps.pushEvent(evt.type, evt.payload);
if (decision.a2uiSurfaces) {
  for (const frame of decision.a2uiSurfaces) await deps.sink.emitA2ui(frame);
}
await deps.sink.emitTextDelta(decision.assistantText);
if (deps.durableCtx) {
  await deps.durableCtx.durableStore.commitMilestone(deps.input.ctx, {
    sessionId: deps.input.sessionId,
    threadId: deps.durableCtx.threadId,
    turnId: deps.durableCtx.turnId,
    runId: deps.input.runId,
    fencingToken: deps.durableCtx.fencingToken,
    events: newDurableEvents,
    ledgerMutations: [],
  });
}
return { kind: 'BLOCK_CREDIT_INSUFFICIENT', assistantText: decision.assistantText, a2uiSurfaces: decision.a2uiSurfaces };
```

#### 5. D2 套餐员工策略单源加载（复用 Redis 缓存 + fail-closed，拟新增 `packages/core-domains/src/catalog-pricing/plan-agent-policy.ts`）

```ts
export async function loadPlanAgentAccessPolicy(deps: {
  readonly db: LingShuDb;
  readonly cache?: Pick<CatalogPricingCachePort, 'getActiveSkus' | 'setActiveSkus'>;
  readonly planCode: PlanCode;
}): Promise<PlanAgentAccessPolicy> {
  const base = PLAN_CATALOG[deps.planCode];
  let skus = deps.cache ? await deps.cache.getActiveSkus().catch(() => null) : null;
  if (!skus) {
    try {
      // 回源查全量活跃 SKU 再回填全局缓存键，防止用 PLAN 子集覆盖污染 CREDIT_PACK / TRIAL_PACK 目录
      const rows = await withPlatformAdminTransaction(deps.db, (tx) =>
        catalogPricingRepository.listActiveSkus(tx),
      );
      skus = rows.map(toCatalogSkuEntity);
      if (deps.cache) await deps.cache.setActiveSkus(skus).catch(() => {});
    } catch (err) {
      throw AppError.of({
        code: 'PLAN_POLICY_UNAVAILABLE',
        httpStatus: 503,
        message: '套餐员工权限策略读取失败，请稍后重试',
        meta: { planCode: deps.planCode, cause: err instanceof Error ? err.message : String(err) },
      });
    }
  }
  const matched = skus.find((s) => s.skuType === 'PLAN' && s.planCode === deps.planCode);
  const payload = matched?.payload as Record<string, unknown> | undefined;
  const enabledAgents = Array.isArray(payload?.enabledAgents)
    ? payload.enabledAgents.filter((x): x is string => typeof x === 'string')
    : base.enabledAgents;
  const hasExplicitTempHire = Array.isArray(payload?.tempHireableAgents);
  const tempHireableAgents = hasExplicitTempHire
    ? (payload.tempHireableAgents as unknown[]).filter((x): x is string => typeof x === 'string')
    : undefined;
  return { enabledAgents, ...(hasExplicitTempHire ? { tempHireableAgents } : {}) };
}
```

---

## 3. 风险与故障恢复矩阵

| 风险 / 故障场景 | 影响 | 缓解与恢复机制 | 验证方式 |
|---|---|---|---|
| **R-01：扣费成功但后续审批状态流转因 DB 瞬断或 `lease.checkpoint` 失权回滚，重试时已过期或被扫成 `EXPIRED`** | 钱已扣但审批单停在 `PENDING`/`EXPIRED` 未放行。 | D-04 检查前置至 323/326 行之前，核对账本指纹一致后允许 `PENDING \| EXPIRED -> APPROVED` 补偿跃迁；即使旧 Turn 已超时导致 `signalTurn` 返 `ALREADY_RESOLVED`，仍正常提交 `appendTempHiredAgent` 并记日志。 | 真机故障注入集成测试 |
| **R-02：`consumeDirect` 刚提交成功，并发 `replacePendingAndCreate` 将同审批单置 `CANCELLED`** | 钱已扣但旧单已作废、新单将再收费。 | 跃迁返回 `null` 后回查最新状态，若为 `CANCELLED` 则触发确定性幂等键回冲（`hitl_temp_hire_cancel_refund:{approval.id}`）并记结构化告警。 | 真机并发/故障单测与集成测试 |
| **R-03：同会话并发确认两条不同临时雇佣审批单** | 无行锁读-改-写可能导致 `tempHiredAgents` 丢更新。 | `agentSessionRepository.appendTempHiredAgent` 先对目标会话行加 `FOR UPDATE` 行锁再去重更新。 | 真机并发集成测试 |
| **R-04：预检时存在在途冻结、透支、账户 `FROZEN` 或退款暂停** | 毛余额误判充足，建无效审批单。 | 预检改用 `CreditQueryPort.getSpendableSummary`，100% 对齐 `consumeDirect` 口径，前置拦截 `FROZEN` / 退款暂停 / 净可用不足。 | 真机集成测试（AC-04） |
| **R-05：历史版本快照缺失、非 `ACTIVE` 或 JSON 篡改** | 可能按伪造价格扣费。 | 核验 `pricing_meter_versions(meterKey, rateCardVersion)` 存在、`snapshot.status === 'ACTIVE'` 且重算摘要一致，失败统一 422 `BILLING_QUOTE_INTEGRITY_FAILED`。 | 单测 + 真机集成测试（AC-03C） |
| **R-06：真机集成测试修改全局 `agent.temp_hire` 污染本地环境** | 影响本地开发与其他套件。 | `try/finally` 快照备份并原样恢复 `pricing_meters` 行，精确删除测试新增的 `pricing_meter_versions` 行，主动清理 Redis `pricingMeter` / `pricingActiveList` 缓存并断言零残留。 | T5 集成测试收尾断言 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| **存量旧 `PENDING` 临雇审批单（上线前创建）** | 主动不兼容盲扣（业务已确认） | 确认时返回 422「审批单已过期或缺少报价依据，请重新发起」，用户重新触发对话即可生成带快照的新审批单。 | 先发 `agent-worker`（写入 `billingQuote`），再发 `api`（强校验 `billingQuote`），最小化窗口期影响。 |
| **前端商家端 / 管理端（`web-merchant` / `web-admin`）** | 100% 向后兼容 | `temp_hire_confirm` 与 `credit_insufficient` 双帧卡片 Schema 零变更。 | 无需前端配套发版 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：公共报价契约与纯函数引擎** | FR-01, BR-01~02, D-01~02 | 新增 `packages/shared/src/billing-quote.ts`、修改 `index.ts`；新增 `packages/billing/src/domain/billing-quote.ts`、`billing-quote.test.ts`、修改 `index.ts` | 无 | 三模式 `superRefine`、复用 `calculateUsageMetering`（含 `planDiscountBps` / `priceBasisUnits`）、锁价核验全单测绿 |
| **T2：公共报价服务、可花余额查询与 D2 单源缓存收口** | FR-01, FR-05, D-03, D-05 | 新增 `packages/core-domains/src/catalog-pricing/billing-quote.service.ts`、`plan-agent-policy.ts`、修改 `index.ts`；扩展 `packages/core-domains/src/credit/credit-query.port.ts`；扩展 `packages/db/src/repositories/agent-session.repo.ts`（`FOR UPDATE`）与 `hitl-approval.repo.ts`（受限恢复跃迁） | T1 | 服务单测绿；D2 四场景 + 全量缓存回填防污染（保留 `CREDIT_PACK`/`TRIAL_PACK`）+ 回源失败 fail-closed 全绿 |
| **T3：临时雇佣入口门禁与 `engine` Durable 收口** | FR-02, FR-03, FR-06, D-03 | 修改 `packages/agent-runtime/src/core/hitl-types.ts`、`engine-prepare.ts`、`engine.ts`、`adapters/db-hitl-gate.ts`；修改 `apps/agent-worker/src/worker-app.ts`（禁 0 余额假 stub）；删除 `apps/agent-worker/src/plan-policy.ts` | T2 | 报价落库、净可花余额前置拦截（零审批单 + 双帧权限卡片 + Durable 事件落盘）、规则停用/读价失败 fail-closed |
| **T4：审批确认前置 D-04 补偿、锁价扣费与并发作废回冲** | FR-04, FR-06, D-01, D-04 | 修改 `apps/api/src/modules/agent/agent-hitl.service.ts`、`agent-preset.service.ts` 及 DI 装配入口 | T2 | 锁价实扣一致、过期/旧单/篡改 422、余额变化 402、D-04 补偿重入与 `CANCELLED` 回冲、平台试跑豁免 |
| **T5：AST 门禁 `B3` 与双端真机 PG+Redis 集成验收** | FR-07, AC-01~AC-10 | 修改 `scripts/constraints/governance.mjs`、`governance.test.mjs`；新增双端（Worker 门禁 + Engine 收口 + API 审批确认）真机 PG+Redis 集成测试（含全局 `pricing_meters` 快照还原与 Redis 缓存清理） | T3, T4 | `pnpm check:constraints` 通过；AC-01~AC-10 真机回归全绿且 PG/Redis 零残留 |
