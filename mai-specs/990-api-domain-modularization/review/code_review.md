# 代码评审报告：API 业务域模块化重构与语义统一

> Feature：990 | 比较基线：`HEAD (5655f2f673eca2be7609631bd1dd852d1591fd32)` + 当前工作区（39 个已跟踪文件变更 `+579/-4335` 与新增模块文件） | 有效需求源：[PRD.md](../spec/PRD.md) | 技术方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md) | 结论：**建议合并（无 P0/P1 阻断项；PG/Redis 真库集成用例待 CI 或真库环境补跑）**

[返回需求简报](../BRIEF.md)

## 1. 总体结论与比较范围

- **比较对象**：`HEAD (5655f2f)` 对照当前工作区全部 unstaged 与 untracked 变更（删除 `apps/api/src/modules/admin/`、`apps/api/src/modules/billing/`、`apps/web-admin/src/pages/BillingPage.tsx` 及旧路由/密码文件；新增 `infra/security/password.ts`、`infra/auth-identity.ts`、`modules/tenant/`、`modules/platform-overview/`；重构 `plugins/auth-guard.ts`、`modules/auth/`、`modules/store/`、`modules/team/`、`modules/kyb/`、`modules/credit/credit-query.port.ts`、`packages/db/src/repositories/tenant.repository.ts`、`credit.repository.ts` 及双端前端调用方与测试）。
- **结论**：**建议合并**。
  - **架构与契约达标**：AC-01 ~ AC-06 全部满足，目录边界、单向 DAG 依赖（`store <-> team` 通过 `StoreMemberPort` 依赖倒置解耦，`plugins/auth-guard` 零反向依赖 `modules/auth`，`tenant.repository.ts` 零跨模块查 `creditBuckets`）、零旧路径残留、零 `any`、重构非测试单文件 ≤ 299 行均已核实。
  - **全仓校验通过**：`@lingshu/shared`、`@lingshu/billing`、`@lingshu/redis`、`@lingshu/db`、`@lingshu/api`、`@lingshu/ui`、`@lingshu/web-admin`、`@lingshu/web-merchant` 的 `typecheck`、`build` 与内存/单测套件全绿通过；`validate-feature.mjs` 产物路径检查 `valid: true`。
  - **残留验证条件**：本地环境未配置 PG/Redis 连接，9 条真库集成用例（`rls.integration.test.ts` 6 条、`redis-auth.integration.test.ts` 2 条、`order-center.integration.test.ts` 1 条）为 `skipped`，建议在合入前由 CI 或本地 PG16+Redis 环境补跑覆盖 `createPgTenantStore` / `createPgStoreDataStore` / `createPgTeamMemberStore` / `creditRepository.sumAvailablePointsByTenantIds` 的真实 SQL 路径。

## 2. 审查发现（含历史已关闭项与本轮复审项）

| 级别 | 问题与位置 | 触发条件与影响机制 | 归因 / 状态 | 是否阻断 | 处置与复验 |
|---|---|---|---|---|---|
| **P0（已关闭）** | [apps/web-merchant/src/App.tsx](../../../apps/web-merchant/src/App.tsx#L62) 初版重构后仍调用旧方法 `merchantAuthApi.checkReachAccess` | 后端已移除 `/api/v1/merchant/reach/access-check`，会导致前端编译失败与运行 404 | 本次重构遗漏 / **已修复并复验** | 否（已闭环） | 已替换为 `merchantAuthApi.checkKybVerification()`；全仓 grep 零旧引用，`@lingshu/web-merchant` `typecheck`/`build`/`test` (12/12) 全通过 |
| **P1（已关闭）** | `auth.service.ts`（原 350 行）与 `team-invite.in-memory.store.ts`（原 327 行）超 300 行 | 违反 `AGENTS.md` 单文件 ≤ 300 行约束 | 本次重构 / **已修复并复验** | 否（已闭环） | 已拆分 `admin-auth.service.ts`（117 行）使 `auth.service.ts` 降至 220 行，`team-invite.in-memory.store.ts` 降至 298 行；全部重构非测试文件最大 299 行 |
| **P1（已关闭）** | 初审时本地缺失前端 `node_modules` 依赖，`ui` / `web-admin` / `web-merchant` 无法执行 | 缺少双端前端类型与单测回归证据 | 环境前置 / **已复验通过** | 否（已闭环） | `pnpm install` 后已完成 `@lingshu/ui`、`@lingshu/web-admin` (8/8)、`@lingshu/web-merchant` (12/12) 全套 `typecheck`/`build`/`test` |
| **P2（建议）** | [tenant.service.ts](../../../apps/api/src/modules/tenant/tenant.service.ts#L29-L43) 列表与详情读取积分余额走两条路径（`getBalancesByTenantIds` 直汇总 `creditBuckets` vs `getAccountSummaryByTenantId` 在 [credit-query.port.ts](../../../apps/api/src/modules/credit/credit-query.port.ts#L48-L62) 依赖 `creditAccounts` 存在） | 生产链路下 `creditService` 写入分桶前必调 `ensureAndLockAccount`，两者一致；仅在手工/测试只种 `creditBuckets` 未种 `creditAccounts` 时会出现列表有余额、详情为 0 的口径差异 | 本次新增 / **非阻断建议** | 否 | 后续可在测试辅助或 `credit-query.port.ts` 中统一口径，保持列表与详情在无账户快照时行为一致 |
| **P2（建议）** | [apps/api/src/app.ts](../../../apps/api/src/app.ts#L169-L464) 组合根已 464 行 | 随业务域增加（后续 993/995/billing）装配代码会持续膨胀，增加阅读与冲突成本 | 历史存量 / **非阻断建议** | 否 | 后续新增业务域时可按 `infra` / `modules` 拆出独立装配模块（如 `wiring/stores.ts`、`wiring/routes.ts`） |

## 3. 范围、契约核对与验证证据

- **AC-01（目录边界与单向依赖）**：`apps/api/src/modules/` 仅含 `auth`、`credit`、`kyb`、`order`、`platform-overview`、`store`、`team`、`tenant`；无 `admin/`、`billing/`、`common/`；全仓 grep 确认无 `plugins -> modules/auth`、`team -> modules/auth`、`store -> modules/team`、`tenant.repository -> creditBuckets` 违规导入，且无 `reach/access-check`、`pricing/rate-cards`、`public/billing`、`BillingPage`、`getLedgerBalances` 等旧引用残留。
- **AC-02（单文件行数与类型安全）**：`wc -l` 实测全部重构非测试源码 ≤ 299 行（最高：`tenant.in-memory.store.ts` 299 行、`team-invite.in-memory.store.ts` 298 行、`tenant.store.ts` 296 行、`team-invite.store.ts` 296 行）；零 `any`。
- **AC-03 ~ AC-06（全仓校验实测结果）**：
  - `@lingshu/shared`：`typecheck` 通过，`9 passed (9)`
  - `@lingshu/billing`：`typecheck` 通过，`12 passed (12)`
  - `@lingshu/redis`：`typecheck` 通过，`4 passed (4)`
  - `@lingshu/db`：`typecheck` + `build` 通过，`2 passed | 6 skipped (8)`
  - `@lingshu/api`：`typecheck` + `build` 通过，`32 passed | 3 skipped (35)`
  - `@lingshu/ui`：`build` + `typecheck` 通过
  - `@lingshu/web-admin`：`typecheck` + `build` + `test` 通过，`8 passed (8)`
  - `@lingshu/web-merchant`：`typecheck` + `build` + `test` 通过，`12 passed (12)`
  - `validate-feature.mjs --feature mai-specs/990-api-domain-modularization --artifact code-review`：`valid: true`，`issues: []`。

## 4. 待验证事项（非本地阻塞，合入前建议 CI 补跑）

- 在配置 `TEST_RLS_DATABASE_URL` / `DATABASE_URL` / `REDIS_URL` 的环境中运行 `@lingshu/db` 与 `@lingshu/api` 集成测试，覆盖被跳过的 9 条真库用例，重点实测 `createPgTenantStore`、`createPgStoreDataStore`（含 `tx` 透传 `StoreMemberPort` 与 `TenantQueryPort`）、`createPgTeamMemberStore` 及 `creditRepository.sumAvailablePointsByTenantIds` 的真实 PostgreSQL 执行路径。
