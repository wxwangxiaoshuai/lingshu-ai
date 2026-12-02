# Feature 996 代码审查报告（Code Review）

> Feature：996（租户治理与门店/团队管理） | 有效需求来源：[PRD.md](../spec/PRD.md)、[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[design_review.md](design_review.md) | 审查日期：2026-12-02

[返回需求简报](../BRIEF.md)

## 1. 总体结论

**复评结论（2026-12-02）：建议合并（全部 P1 与 P2-1 已修复并验证通过，无未关闭代码阻断项；发布前在 PG16 + Redis 7 环境补跑实库迁移与集成测试）**

> 首轮结论：有条件合并（1 项 P1 阻断 + 1 项 P1 重要 + 2 项 P2 建议）。现已完成 P1-1、P1-2、P2-1 修复与边界单测补齐，复评通过。

Feature 996 的整体实现高度契合 PRD（FR-01~FR-11、CHG-01~CHG-04、BR-01~BR-12）、修订后技术方案（D1~D7）及全仓 5 份架构与安全规范：
- 三域入口（`/api/v1/merchant/*`、`/api/v1/admin/*`、`/api/v1/public/*`）物理隔离清晰，`infra/` 基础设施抽离与旧 `modules/m1/` 清理彻底；
- 数据库迁移 `0004` 零物理外键、全中文注释、部分唯一索引与 FORCE RLS 策略完整；
- 配额解析（`@lingshu/billing`）、随机密码生成（无易混淆字符且不回显/不落日志）、独立风控冻结与同事务审计落库均已按契约落地；
- L3 门禁 `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿（含新增 4 类边界/并发/跨租户用例）。

**剩余非阻断/环境前置说明**：
1. 仅保留 **[P2-2]**（`telecom_ledger` `DISTINCT ON` 查询优化，非阻断）；
2. 当前开发机未连接实时 PostgreSQL 16 与 Redis 7，合入/部署前须在具备真实 PG16 + Redis 7 的环境中执行 `pnpm db:migrate` 并跑通 `rls.integration.test.ts` 与 `redis-auth.integration.test.ts`（见 §4）。

---

## 2. 范围与证据

### 2.1 比较基线与变更范围

- **Git 基线**：分支 `main`，基线提交 `4903605dba7ee123ae420784c786eae477134579`（`docs(specs): 新增租户治理与门店团队管理规格及配套规则`）。
- **工作区范围**：Staged 0 项；Unstaged 修改/删除 36 个文件（`+2422 / -1351` 行）；Untracked 新增 30 个文件（含迁移 `0004`、`packages/billing/src/domain/quota.ts`、`apps/api/src/infra/*`、`modules/{store,team,admin,billing,kyb}`、`feature-996.test.ts`、商家端 3 个新页面与 Feature 996 规格产物）。
- **检查限制**：当前运行环境未连接实时 PostgreSQL 16 与 Redis 7，因此 PG16 迁移执行、真库 FORCE RLS 与 Redis 集成测试处于 `skipped` 状态，相关路径以静态代码审查 + 内存态单测佐证。

### 2.2 验收条件（AC-01 ~ AC-14）核对矩阵

| AC | 核对结果 | 实现位置 | 证据状态 |
| --- | --- | --- | --- |
| AC-01 门店列表与默认配额 | 满足 | `auth.repository.ts`, `quota.ts`, `store.service.ts`, `StoresSettingsPage.tsx` | 已执行通过（内存态单测 + `quota.test.ts` + 前端测试） |
| AC-02 新建/编辑门店、配额强校验与 `StoreSwitcher` | 部分覆盖 | `store.store.ts`, `StoresSettingsPage.tsx`, `merchant-session.tsx` | 常规路径已执行通过；PG16+Redis 真实并发防超发待验 |
| AC-03 最后活跃门店保护与删店成员校验 | 满足 | `store.store.ts`, `StoresSettingsPage.tsx`, `api-client.ts` | 后端单测通过；P1-1 已修复并经复评确认 |
| AC-04 单店冻结强踢并拦登录、恢复校验配额 | 满足（内存态） | `store.service.ts`, `auth-guard.ts`, `auth.service.ts`, `StoresSettingsPage.tsx` | 后端内存态与 P1-1/P1-2 均已验证通过；真实 Redis 强踢待验 |
| AC-05 直接建号、10 位易读密码短信下发 | 满足 | `password.ts`, `team.service.ts`, `team.store.ts`, `TeamSettingsPage.tsx` | 已执行通过（含 100 次随机密码与响应体零明文断言） |
| AC-06 改角色/换店、停用强踢、启用配额、重置密码 | 满足 | `team.service.ts`, `team.store.ts`, `TeamSettingsPage.tsx` | 已执行通过（内存态单测） |
| AC-07 角色越权与跨租户 RLS 隔离 | 满足（内存态） | `auth-guard.ts`, `0004_*.sql`, `team.routes.ts`, `store.routes.ts` | 角色越权与跨租户 A/B 隔离接口测试均已通过；PG16 真库 FORCE RLS 待验 |
| AC-08 管理端多条件筛选与详情抽屉 | 满足 | `tenant.repository.ts`, `admin-tenant.service.ts`, `TenantsPage.tsx` | 已执行通过（后端单测 + `web-admin` 测试） |
| AC-09 管理端冻结租户、强踢、只读拦截与审计 | 满足（内存态） | `admin-tenant.store.ts`, `auth-guard.ts`, `MerchantAppShell.tsx` | 内存态全链路通过；真库事务与 Redis 强踢待验 |
| AC-10 管理端无损解冻与审计 | 满足（内存态） | `admin-tenant.store.ts`, `TenantsPage.tsx` | 内存态全链路通过；真库待验 |
| AC-11 L3 工程与视觉门禁 | 满足 | 全仓 | 已执行通过：`build` / `typecheck` / `test` / `check:constraints` 全绿 |
| AC-12 邀请链接生成、多人使用与撤销联动 | 满足 | `invite.service.ts`, `team.store.ts`, `TeamSettingsPage.tsx` | 已执行通过（内存态单测） |
| AC-13 公开页发码提交、已注册拦截与防重复 | 满足 | `auth.service.ts`, `invite.service.ts`, `InviteJoinPage.tsx` | 已执行通过（含 `409 RESOURCE_CONFLICT` 与 `409 JOIN_REQUEST_DUPLICATE` 断言） |
| AC-14 审批入职、配额强校验、并发防超发与拒绝 | 满足（内存态） | `invite.service.ts`, `team.store.ts`, `TeamSettingsPage.tsx` | 已执行通过（含 `Promise.all` 并发审批防超发断言）；PG16+Redis 真并发待验 |

### 2.3 已执行命令与结果

- **复评命令**：`pnpm build; pnpm typecheck; pnpm test; pnpm check:constraints`（工作目录：`d:\dev\lingshu-ai`，基线：`main@4903605` + 复评修复后工作区）
- **退出码**：`0`
- **观察结果**：
  - `pnpm build`：8/8 包编译成功（含 `web-merchant` 与 `web-admin` Vite 构建）。
  - `pnpm typecheck`：8/8 包零类型错误。
  - `pnpm test`：通过（`@lingshu/billing` 8/8、`@lingshu/redis` 4/4、`@lingshu/db` 2 passed / 4 skipped、`@lingshu/web-merchant` 12/12、`@lingshu/web-admin` 8/8、`@lingshu/api` 14 passed / 2 skipped，其中 `feature-996.test.ts` 5/5 全部通过）。
  - `pnpm check:constraints`：`L3 工程约束门禁全部通过（SQL: 4, TS: 125, UI: 64）`。

---

## 3. 关键发现

### [P1-1] ~~商家端冻结/删除当前选中门店后，`invalidateAll()` 顺序错位导致门店列表立即报错 403~~（已关闭 · 2026-12-02 复评通过）

- **复核依据**：[StoresSettingsPage.tsx](../../../apps/web-merchant/src/pages/StoresSettingsPage.tsx#L56-L59) 已调整为先 `await refreshSession()` 后 `invalidateQueries`，且 [api-client.ts](../../../apps/web-merchant/src/api-client.ts#L325-L369) 已为 `merchantStoresApi` 全部 6 个租户级接口添加 `skipStoreHeader: true`，`web-merchant` 构建与 12/12 单测通过。

### [P1-2] ~~冻结默认总店后，主理人未传 `X-Store-Id` 调用非 `loadStores` 接口时 `tenantContext.storeId` 仍指向冻结门店~~（已关闭 · 2026-12-02 复评通过）

- **复核依据**：[auth-guard.ts](../../../apps/api/src/plugins/auth-guard.ts#L145-L171) 已在 `tenant_owner` 绑定门店非 `ACTIVE` 或已软删时按需加载 `activeStores` 并通过 `resolveOwnerActiveStoreId` 回退；[feature-996.test.ts](../../../apps/api/src/feature-996.test.ts#L558-L580) 新增用例实测冻结默认总店后无头请求回退至分店通过。

### [P2-1] ~~团队管理编辑成员 / 审批加入申请弹窗在原门店已冻结时下拉展示与提交值不一致~~（已关闭 · 2026-12-02 复评通过）

- **复核依据**：[TeamSettingsPage.tsx](../../../apps/web-merchant/src/pages/TeamSettingsPage.tsx#L146-L155) 与 [TeamSettingsPage.tsx](../../../apps/web-merchant/src/pages/TeamSettingsPage.tsx#L682-L687) 均已校验原 `storeId` 是否仍在 `activeStores` 中，不在时自动回退至首家活跃门店。

### [P2-2] 管理端租户列表统计查询拉取整张 `telecom_ledger` 明细（非阻断）

- **位置**：[tenant.repository.ts](../../../packages/db/src/repositories/tenant.repository.ts#L205-L214)
- **触发条件**：后续接入真实通讯计费流水后，管理端分页查询租户列表。
- **问题机制**：`listTenantStats` 查询了当前页所有租户的全部 `telecom_ledger` 行再在内存中按 `tenantId` 去重取首条，随账本行数增长会持续放大 DB I/O 与内存开销。
- **变更归因**：本次新增代码。
- **是否阻断**：否（当前首期流水量极小）。
- **最小修复**：改为 PostgreSQL `DISTINCT ON (tenant_id)` 或按租户取最新余额视图查询。

---

## 4. 待验证事项（合并前需补齐证据）

| 序号 | 证据/测试缺口 | 影响范围 | 建议验证动作与完成条件 | 当前状态 |
| --- | --- | --- | --- | --- |
| 1 | PostgreSQL 16 + Redis 7 真实环境集成测试未执行 | AC-02, AC-04, AC-07, AC-09, AC-10, AC-14 | 启动本地 PG16 与 Redis 7，执行 `pnpm db:migrate` 验证 `0004` 幂等迁移，运行 `packages/db/src/rls.integration.test.ts` 与 `apps/api/src/redis-auth.integration.test.ts`（确保 0 skipped），并验证 `team_invites`/`team_join_requests` FORCE RLS 跨租户隔离。 | 未执行（环境无实时 DB/Redis） |
| 2 | `feature-996.test.ts` 边界断言缺口 | AC-07, AC-13, AC-14 | 已补充 `409 JOIN_REQUEST_DUPLICATE`、`Promise.all` 并发审批防超发、租户 A/B 跨租户隔离及 P1-2 冻结总店回退断言并全部通过。 | 已关闭（5/5 通过） |
| 3 | 业务验收测试计划（`TEST_PLAN.md`）缺口 | AC-01 ~ AC-14 端到端业务验收 | 由编排者视需要安排 `my-create-test-plan` 补齐 `mai-specs/996-tenant-store-team-management/TEST_PLAN.md`，覆蓋商家端门店/团队/受邀公开页与管理端风控冻结端到端旅程。 | 未创建（缺口回传） |

---

## 5. 其他建议

- `apps/web-admin/src/pages/TenantsPage.tsx:83` 当前固定请求 `page: 1, pageSize: 20`，暂未渲染分页器；在租户数超过 20 家前不影响当前交付，后续可按需补齐翻页控件。
