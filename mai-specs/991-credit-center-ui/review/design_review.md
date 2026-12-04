# 技术方案评审报告：独立积分中心双端前端工作台（991）

> Feature：991 | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)（基线 `main @ b50ad65`） | 需求依据：[PRD.md](../spec/PRD.md) | 评审日期：2026-12-04

[返回需求简报](../BRIEF.md)

## 1. 总体结论

**评审结论：有条件通过（无 P0 阻断项，2 项 P1 修正条件 + 1 项 P2 建议）**

**核心依据**：
- **架构与 MVP 边界合理**：完全复用 995 既有五表与 Redis Lua 门控（零 DDL 变更），通过 `TenantDirectoryLookupPort` 保持 `modules/credit` 零跨表 JOIN 独立性，采用纯 SVG + 语义 Token 在 `packages/ui` 沉淀 L2 组件（零新增第三方 npm 依赖），严格遵循 `01-architecture`、`02-database-rls` 与 `lingshu-ui-ux` v4 规范。
- **核心账本假设已由真实代码核实**：已核查 `apps/api/src/modules/credit/credit-inflow.service.ts:87-140` 与 `credit-consume.service.ts:96-98`，证实 `OVERDRAFT_REPAY`（`deltaPoints = +repayPoints`）与 `GRANT/ADJUST`（`deltaPoints = +netBucketPoints`）之和恰好等于入账总额，且 `CONSUME` 记负值；`TECH_DESIGN.md §2.3.2` 的 `aggregateDailyTrend` 聚合口径数学正确，不存在重复统计。
- **通过条件（实施 `T1`/`T3` 前或同步落实）**：落实下方 **P1-01**（补齐 `TenantQueryPort` 只读查询方法到 `T1` 变更清单）与 **P1-02**（统一 `/auth/me` 与 `PlanLedgerSummaryCard` 的净可用积分口径）。

---

## 2. 评审发现（按优先级）

| 编号 | 级别 | 问题与真实代码证据 | 触发条件与影响 | 可执行修正动作 |
|---|---|---|---|---|
| **P1-01** | **P1** | **`TenantQueryPort` 尚缺少企业名检索与批量名称回显方法，且 `T1` 变更文件清单漏列**。<br>证据：`apps/api/src/modules/tenant/tenant-query.port.ts:16-20` 当前仅有 `getTenantQuota`、`getTenantQuotaForUpdate`、`countActiveTenants` 三个方法；`TECH_DESIGN.md §5 T1` 仅列出 `credit` 与 `app.ts`，未包含 `tenant` 模块只读扩展。 | 进入 `T1` 实施阶段在 `app.ts` 桥接 `TenantDirectoryLookupPort` 时无可用方法，导致开发返工或被迫临时跨模块查表破坏架构边界。 | 在 `T1` 同步扩展 `packages/db/src/repositories/tenant.repository.ts`、`apps/api/src/modules/tenant/tenant.store.ts` 与 `tenant-query.port.ts`，新增 2 个只读方法 `findTenantIdsByKeywordPlatform(keyword, limit)`（按企业名模糊或精确 `tenantId`）与 `getTenantNamesByIdsPlatform(ids)`，再由 `app.ts` 注入 `admin-credit.routes.ts`。 |
| **P1-02** | **P1** | **商家端头像菜单 `PlanLedgerSummaryCard` 与 `/settings/billing` 净可用积分口径存在偏差隐患**。<br>证据：`apps/api/src/modules/credit/credit-query.port.ts:184-187` 中 `getBalancesByTenantIds` 调用 `sumAvailablePointsByTenantIds`（仅桶内剩余总额，未扣减 `heldPoints` 与 `overdraftPoints`）；`TECH_DESIGN.md §2.1.3` 误认为其已与 `/credits/summary` 口径一致。 | 当租户存在在途冻结或透支负债时，头像菜单展示 `0 点`（或桶内余额），点进 `/settings/billing` 净可用显示 `-320 点`，两处数字打架，违反 `PRD FR-C01` ③ 与 `BR-10`。 | 商家端 `/api/v1/merchant/auth/me`（或 `auth.service.ts` 查余额处）改用 `creditQueryPort.getAccountSummary` 返回 `signedNetAvailablePoints`（或在前端 `PlanLedgerSummaryCard` 对齐净可用展示并在负值时标红），确保头像菜单与账本首页口径 100% 一致。 |
| **P2-01** | **P2** | **`listBucketsPaged` 默认排序改动会同时影响管理端跨租户全局「积分桶」视图**。<br>证据：`packages/db/src/repositories/credit.repository.ts:498-522` 由商家端 `listBuckets` 与管理端 `listBucketsAdmin` 共用。 | 若强行将共享方法默认排序改为 `ACTIVE` 优先 → `priority ASC` → `expiresAt ASC`，管理端全局「积分桶」Tab 排查刚发放的桶时将不再按最新创建时间倒序展示。 | 为 `ListCreditBucketsFilter` 增加可选 `sortBy?: 'deduction_order' \| 'created_desc'`：商家端默认 `'deduction_order'`，管理端全局 Tab 默认 `'created_desc'`（租户抽屉内可按 `'deduction_order'`）。 |

---

## 3. UI 门禁与减法核查

- **UI 规范与门禁核查（通过）**：
  - 零紫粉、零硬编码 Hex、零 `apps/*` 视觉类（U4）、零原生表单标签、L2 新增组件（`ChartTrend`/`ChartDistributionBar`/`ScrollArea`）登记 `registry.ts`（U5）与 `web-design-guidelines` 离线逐行审计均已明确纳入 `T2`、`T5` 交付门槛。
  - 界面去研发化（静默幂等键、「校准余额」前置说明与去技术化回显、「手动账务校准」纯中文一次性说明、商家端隐藏成本/毛利与 `1:N` 术语）均已与复审版 PRD 对齐。
- **减法核查（无需删减）**：方案无推测性建表、无多余抽象层、无外部图表库引入，全部增量均直接服务已确认 `FR-01 ~ FR-11` 与 `FR-C01`。

## 4. 业务测试缺口提示

- 991 涉及双端 RBAC 隔离、单/多店切换、防穿仓 409 并发冲突恢复、PG + Redis 真实校准闭环及 L2 图表空态/键盘交互，建议在实施前或提测前由编排者安排 `my-create-test-plan` 补齐端到端业务验收清单（本评审不直接派发）。
