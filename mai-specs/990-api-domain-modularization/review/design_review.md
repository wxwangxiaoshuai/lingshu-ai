# 技术方案评审报告：API 业务域模块化重构与语义统一

> Feature：990 | 被审方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md) | 有效需求源：[PRD.md](../spec/PRD.md) | 结论：**通过（已修复复核）**

[返回需求简报](../BRIEF.md)

## 1. 总体结论

经对照 [01-architecture.md](../../../.agents/rules/01-architecture.md) 与真实代码基线（`apps/api/src/`、`packages/db/`、`apps/web-admin/`、`apps/web-merchant/`）逐链路推演，初版方案识别出 **1 项 P0 依赖方向风险**与 **2 项 P1 事务/测试兼容风险**。上述问题均已在 [TECH_DESIGN.md](../design/TECH_DESIGN.md) 修订并复核关闭，当前方案满足 MVP 最小充分性、并发安全性与严格单向依赖要求，可进入测试规划与编码实现。

## 2. 分级评审发现与复核结果

| 级别 | 问题与证据 | 触发条件与影响 | 修正方案与复核结果 | 状态 |
|---|---|---|---|---|
| **P0** | **`store` 与 `team` 潜在双向编译期依赖**：原设计让 `store` 调用 `TeamStoreLinkPort`（`modules/team/`）同时让 `team` 校验门店活跃状态，若两边互相 `import` 将形成 `store <-> team` 循环依赖。 | 违反 `01-architecture.md`「严禁循环依赖」铁律。 | 改为在 `modules/store/store-query.port.ts` 声明依赖倒置端口 `StoreMemberPort` 与 `StoreQueryPort`；`team` 仅单向依赖 `StoreQueryPort`，并在 `app.ts` 组合根注入 `teamQueryPort` 满足 `StoreMemberPort`，模块导入图保持严格 DAG。 | **已解决** |
| **P1** | **跨 Port 拆分后的 PG 事务与 `FOR UPDATE` 锁边界**：原设计未说明 `store.store.ts` / `team.store.ts` 改调 `TenantQueryPort` 与 `StoreMemberPort` 时如何复用同一事务与 `tenants` 行锁。 | 若在独立事务中校验成员数为 0 后再删店，存在与 `quota:team` 并发建人的 TOCTOU 竞态窗口。 | 端口方法增加可选透传事务句柄 `tx?: unknown`（PG 实现转为 `TenantTx`），使 `createStoreAtomic` / `softDeleteStoreAtomic` / `createSubAccountAtomic` 等在单个 `withTenantTransaction` + `FOR UPDATE` 内原子完成。 | **已解决** |
| **P1** | **`InMemoryDatabaseState` 测试种子接口兼容**：[api.test.ts](../../../apps/api/src/api.test.ts) 与 [feature-996.test.ts](../../../apps/api/src/feature-996.test.ts) 依赖 `createInMemoryAuthDataStore().seedTenant/seedStore/setTenantStatus` 等方法；若直接删除将阻断既有测试编译。 | 测试代码大量改造且分散。 | 将 `seedTenant` / `seedStore` / `setTenantStatus` / `setTenantEntitlements` 下沉为 `infra/in-memory-db.ts` 独立测试种子工具，同步更新两份测试文件引用。 | **已解决** |
| **P2** | **管理端 `OverviewPage.tsx` 卡片跳转与 `/billing` 占位一致性**：[OverviewPage.tsx](../../../apps/web-admin/src/pages/OverviewPage.tsx#L88) 存在指向 `/billing` 的快捷卡片。 | 删除 `BillingPage.tsx` 后若删除前端路由会导致点击 404。 | 保留 `routes.tsx` 中 `/billing` 导航项但移除 `implemented: true`，自动复用 `AdminComingSoonPage`，点击安全展示「订阅与计费即将上线」。 | **已解决** |

## 3. 结论与下一步

- **评审结论**：**通过**（无未关闭 P0/P1 阻断项）。
- **下一步**：进入 `my-create-test-plan` 编写业务测试计划并启动编码重构（`my-implement-code`）。
