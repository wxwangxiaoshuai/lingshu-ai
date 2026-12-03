# 代码评审报告：995 独立积分中心（Credit Center）

> Feature：995 | 比较基线：`70db580..dc8faa8` + PG17/Redis 7 真机集成套件 | 有效需求源：[PRD.md](../spec/PRD.md) | 技术方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md) & [design_review.md](design_review.md) | 结论：**建议合并（全部评审项与 PG 17.12 + Redis 7.4.12 真机集成及 5 表 FORCE RLS 验收全部通过）**

[返回需求简报](../BRIEF.md) | [查看 PRD](../spec/PRD.md) | [查看技术方案评审](design_review.md)

---

## 1. 二轮复评结论与比较范围

- **复评范围**：对照首轮评审报告逐项核验当前工作区变更（`apps/api/src/modules/credit/credit.service.ts` 拆分为 9 个子服务 + 薄门面，`packages/billing/src/domain/buckets.ts`、`billing.test.ts` 与 `credit.integration.test.ts`）。
- **最终结论**：**建议合并（无阻断项）**。
  - 首轮识别的全部 **1 项 P0、2 项 P1、2 项 P2 与 HTTP 路由/RBAC 测试缺口** 均已核实修复并通过自动化回归；
  - 已在真实 **PostgreSQL 17.12（`lingshu_app` 非超管 `NOBYPASSRLS`）+ Redis 7.4.12** 环境中完成 `0001~0007` SQL 迁移、5 张积分表 `FORCE RLS` 隔离测试（`rls.integration.test.ts` `8/8`）及 TC-01 ~ TC-10 全链路真机集成测试（[credit.pg-redis.integration.test.ts](../../../apps/api/src/modules/credit/credit.pg-redis.integration.test.ts)，`@lingshu/api` `41/41` 零跳过）。

---

## 2. 审查发现复核与关闭状态

| 级别 | 问题与位置 | 原风险简述 | 复核依据与关闭状态 |
|---|---|---|---|
| **P0-1** | [credit-helpers.ts:34-43](../../../apps/api/src/modules/credit/credit-helpers.ts#L34-L43) | `lazyExpireBuckets` 先无锁读过期桶再锁账户，并发下会触发唯一键冲突或破坏会计恒等式 | **已关闭**：已调整为先 `ensureAndLockAccount(tx, tenantId)` 再 `findExpiredActiveBuckets`，[credit.integration.test.ts](../../../apps/api/src/modules/credit/credit.integration.test.ts#L701-L735) 已用调用顺序 spy 验证 `reconcileAccount` 与 `expireTenantBuckets` 均严格先锁后读 |
| **P1-1** | [credit-hold.service.ts:14-82](../../../apps/api/src/modules/credit/credit-hold.service.ts#L14-L82) | `holdCredits` 在余额见底后相同 `idempotencyKey` 重试会被 Redis 热闸门直接误拒 `402` | **已关闭**：仅在 `gateRes.status === 'INSUFFICIENT'` 时兜底查 `tryReplayHoldOnInsufficient`，不增加正常热路径耗时；[credit.integration.test.ts](../../../apps/api/src/modules/credit/credit.integration.test.ts#L626-L674) 已验证余额归 0 重放返 `replayed: true`、参数冲突返 `409`、新键返 `402` |
| **P1-2** | [credit.service.ts](../../../apps/api/src/modules/credit/credit.service.ts)（原 1,673 行） | 单文件严重超 300 行约束 | **已关闭（服务层）**：已拆分为 30 行门面 + 9 个单职责子模块（最大 `credit-inflow.service.ts` 277 行，全部 ≤ 300 行，零 `any`） |
| **P2-1** | [credit-refund.service.ts:13-22](../../../apps/api/src/modules/credit/credit-refund.service.ts#L13-L22) | `refundConsumption` 缺整数入参校验 | **已关闭**：已补充 `refundPoints` 与 `compensationTtlDays` 正整数校验返回 `422 VALIDATION_FAILED`，并补齐回归断言 |
| **P2-2** | [buckets.ts:252-258](../../../packages/billing/src/domain/buckets.ts#L252-L258) | `planSourceRevoke(STRICT_FULL)` 对不存在 `sourceRefId` 在账户透支时误报 `409` | **已关闭**：`grantedTotal === 0` 显式短路返回 `0`，[billing.test.ts](../../../packages/billing/src/billing.test.ts#L226-L240) 已补单测通过 |
| **P2（保留建议）** | `credit.repository.ts`（605 行）、`credit.store.ts`（476 行）、`credit.in-memory.store.ts`（442 行）、`buckets.ts`（341 行）、`credit.types.ts`（332 行） | 存储适配与类型定义文件仍略超 300 行 | **非阻断**：后续迭代可按需拆分为 `account/bucket/hold/ledger` 子文件，不影响本次合并 |

---

## 3. 验证证据汇总（最终编辑后实测）

- **静态与规范检查**：
  - 重构服务文件行数：`credit-inflow.service.ts` 277、`credit-hold.service.ts` 258、`credit-admin.service.ts` 228、`credit-refund.service.ts` 202、`credit-commit.service.ts` 179、`credit-helpers.ts` 170、`credit-consume.service.ts` 166、`credit-revoke.service.ts` 162、`credit-reconcile.service.ts` 135、`credit.service.ts` 30（全部 ≤ 300 行）；
  - `grep` 核查 `apps/api/src/modules/credit/` 与 `packages/billing/src/domain/buckets.ts`：零 `any`；
  - `pnpm check:constraints`：退出码 `0`，`L3 工程约束门禁全部通过（SQL: 7, TS: 189, UI: 63）`；
  - `validate-feature.mjs --feature mai-specs/995-kyb-billing-pg-persistence --artifact code-review`：`valid: true`，`issues: []`。
- **测试执行结果**：
  - `@lingshu/billing`：`typecheck` + `build` 通过，`test` `2 passed (2)`、`13 passed (13)`；
  - `@lingshu/api`：`typecheck` + `build` 通过，`test` `4 passed | 2 skipped (6)`、`34 passed | 3 skipped (37)`（其中 `credit.integration.test.ts` `9 passed (9)`，已补齐 `/api/v1/merchant/credits/*` 与 `/api/v1/admin/credits/*` 的 `app.inject()` HTTP 路由与 RBAC 集成测试）。

---

## 4. 剩余合并前验证条件

无（PG 17.12 + Redis 7.4.12 真机集成与 5 表 `FORCE RLS` 均已于 2026-12-03 实测零跳过通过，详见 [TEST_PLAN.md](../test/TEST_PLAN.md)）。
