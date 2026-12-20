# 方案评审报告 — 938: P05 统一报价与计费快照

> Feature：938 | 风险级别：L4（积分扣费与审批计费契约） | 基线：`main@5f98e51` | 有效需求来源：[PRD](../spec/PRD.md) | 评审对象：[技术方案](../design/TECH_DESIGN.md)

[返回需求简报](../BRIEF.md)

## 1. 总体结论

- **第 1 轮结论（2026-12-20）**：**需要修改**（3 位独立评审者共发现去重后 5 项 P0、8 项 P1、2 项 P2，均已在技术方案 v2 全部修订）。
- **第 2 轮复评结论（2026-12-20）**：**通过**（第 1 轮全部 P0/P1/P2 已由 3 位独立评审者逐项确认闭环；第 2 轮 3 路一致发现的 1 项 v2 新引入缺陷——`loadPlanAgentAccessPolicy` 用 `'PLAN'` 子集回填全量缓存污染 `CREDIT_PACK`/`TRIAL_PACK` 目录——及 2 项实施提示已按 3 位评审者指定的精确条件在 v3 方案中全部落盘闭环，无剩余阻断项，可交付用户确认后进入编码实施）。

## 2. 独立评审职责与执行者记录（L4 要求 3 位独立评审者）

| 职责 | 评审执行者 | 第 1 轮结论 | 第 2 轮复评结论 | v3 闭环核验 |
|---|---|---|---|---|
| 1. 业务契约与回归审查 | `architecture-review` (`b4aac887`) | 需要修改（3 P0 / 4 P1 / 2 P2） | 原全部闭环；指出 v2 缓存子集回填 P0-NEW-1，修订 §2.4.5 即通过 | 已按方案 A 全量回填修复 + 补 `alreadyHasUserMessage` |
| 2. 并发、隔离与异常恢复审查 | `architecture-review` (`ce730e11`) | 需要修改（3 P0 / 4 P1 / 2 P2） | **有条件通过**（原全部闭环；唯一条件 NEW-01 全量回填 + 提示 `refundConsumption` 传 `originalLedgerId`） | 已全部落盘闭环 |
| 3. 架构复用、性能与测试可信度审查 | `architecture-review` (`3a30ba58`) | 需要修改（3 P0 / 4 P1 / 2 P2） | **有条件通过**（原全部闭环；唯一条件 P1-新-1 全量回填 + T2 断言 + 提示核对 `StreamSinkPort`） | 已全部落盘闭环 |

## 3. 评审发现与闭环总表

| 编号 | 级别 | 轮次 / 来源 | 问题描述与证据 | 修订动作（TECH_DESIGN v3 位置） | 状态 |
|---|---|---|---|---|---|
| DR-01 | P0 | R1 · #1/#2/#3 | `agent-hitl.service.ts:323-332` 的 `status !== 'PENDING'` 与 `expiresAt <= now`（409）早于 D-04 补偿检查与 422 报价过期分流，导致 D-04 成为死代码且 AC-02 错返 409 | 将商业临雇 D-04 账本检查与报价过期 422 分流前移至 323/326 行之前，新增受限 `transitionPendingOrExpiredForTempHireRecovery`（`§2.1.2 B`、`§2.4.3`） | 已闭环（三路复评确认） |
| DR-02 | P0 | R1 · #1/#2 | D-04 漏检账本 `entryType/meterKey/deltaPoints/costCnyMicros` 一致性，且保留 `&& deps.creditService` 可选判空存在 fail-open 零扣费放行风险 | 移除 `&& deps.creditService` 可选跳过，缺失核心计费依赖抛 503 fail-closed；D-04 显式核对账本字段一致，不一致抛 409（`§2.1.2 B`、`§2.4.3`） | 已闭环（三路复评确认） |
| DR-03 | P0 | R1 · #1/#2/#3 | 预检方法名笔误（`getSummary` → `getAccountSummary`）且误用毛余额 `availablePoints`（未扣在途冻结与透支），漏检账户 `FROZEN` 与退款暂停 | 在 `CreditQueryPort` 新增 `getSpendableSummary` 100% 对齐 `consumeDirect` 口径，前置拦截 `FROZEN`/退款暂停/净可用不足，卡片 `availablePoints` 截断非负（`§2.1.2 A`、`§2.2.3`） | 已闭环（三路复评确认） |
| DR-04 | P0 | R1 · #1/#3 | `buildFixedPriceQuoteSnapshot` 绕过 `calculateUsageMetering`，遗漏 `planDiscountBps` 与 `priceBasisUnits` 造成双轨分裂 | 改为直接复用 `calculateUsageMetering({ rule, usage: { mode: 'FLAT_UNIT', quantity: 1 }, occurredAt, planCode })`（`§2.4.2`） | 已闭环（三路复评确认） |
| DR-05 | P0 | R1 · #1/#3 | `BLOCK_CREDIT_INSUFFICIENT` 与 `engine.ts:242-268`、Durable 里程碑（`turn/start`、`user/message`）及双帧 A2UI 卡片协议不对齐 | 补齐 `TempHireEntryGateOutcome` 判别联合、`createSurface + updateComponents` 双帧卡片、`hasTurnEventType` 去重及 `commitMilestone` 原子落盘与 `engine.ts` 分流（`§2.2.4`、`§2.4.4`） | 已闭环（三路复评确认） |
| DR-06 | P1 | R1 · #3 | `loadPlanAgentAccessPolicy` 绕过既有 `CatalogPricingCachePort` 热缓存，每次对话直打 PG | 改为优先读 `CatalogPricingCachePort.getActiveSkus()`，未命中回源并回填，仅回源异常时 fail-closed 抛 503（`§2.2.3`、`§2.4.5`） | 已闭环（联动 DR-11 修复） |
| DR-07 | P1 | R1 · #1/#2/#3 | 历史版本快照漏检 `snapshot.status === 'ACTIVE'`；`verifyFixedPriceQuoteForSettlement` 内部抛错绕过返回联合类型且过期临界符不统一 | 增加 `versionStatus === 'ACTIVE'` 校验、校验 `expiresAt > quotedAt`、统一 `now >= effectiveDeadlineMs`，绝不内部抛错（`§2.4.2`） | 已闭环（三路复评确认） |
| DR-08 | P1 | R1 · #1/#3 | `BillingQuoteSnapshotSchema` 未固化三类模式契约，存在 `DYNAMIC_USAGE` 用 0 表达未知价风险 | 通过 `superRefine` 固化 `FIXED_PRICE >= 1`、`USAGE_ESTIMATE >= 0`、`DYNAMIC_USAGE` 允许 `null`（`§2.4.1`） | 已闭环（三路复评确认） |
| DR-09 | P1 | R1 · #2 | `appendTempHiredAgent` 无行锁存在同会话并发丢更新；`replacePendingAndCreate` 存在并发作废窗口；`signalTurn` `ALREADY_RESOLVED` 降级未明 | `appendTempHiredAgent` 加 `FOR UPDATE` 行锁；并发 `CANCELLED` 调 `creditService.refundConsumption`（传 `originalLedgerId` 与确定性幂等键）回冲；D-04 恢复容忍 `ALREADY_RESOLVED` 正常提交放行（`§2.1.2 B`、`§3`） | 已闭环（三路复评确认） |
| DR-10 | P1 | R1 · #1/#3 | `worker-app.ts` 存在返回 0 余额的假 `creditQueryPort` stub；门禁编号 `Q3` 与既有规则冲突；T5 缺全局 `pricing_meters` 还原与双端闭环 | 禁止 `tempHireGate` 接 0 余额 stub；门禁改用 `B3` AST 规则；T5 明确快照还原、Redis 清理与 Worker+API 双端真机闭环（`§2.2.4`、`§2.2.6`、`§5`） | 已闭环（三路复评确认） |
| DR-11 | P0/P1 | R2 · #1/#2/#3 | v2 新增缓存回填用 `listActiveSkus(tx, 'PLAN')` 子集写回全局 `setActiveSkus`，会污染全站目录缓存导致 `CREDIT_PACK`/`TRIAL_PACK` 消失 300s | 改为回源查全量 `catalogPricingRepository.listActiveSkus(tx)` 再回填 `setActiveSkus`，内存中继续按 `skuType === 'PLAN'` 过滤，并在 T2 增加防缓存污染单测断言（`§1.3`、`§2.2.3`、`§2.4.5`、`§5`） | 已闭环（v3 落盘） |
