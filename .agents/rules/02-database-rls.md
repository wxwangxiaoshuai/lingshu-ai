# 数据库、Drizzle 与多租户 RLS 规范（02-database-rls）

> 适用场景：表结构设计、Drizzle Schema 编写、SQL 迁移脚本与 Repository 实现。

## 1. 逻辑外键（严禁物理外键 DDL）

- **表间外键约束完全交由应用层代码维护**。
- Drizzle 表定义与生成的建表/迁移 SQL 中，**严禁使用 `.references()`、`FOREIGN KEY` 或 `REFERENCES` 约束语句**。
- 替代保障：
  1. 所有逻辑外键列（如 `tenant_id`、`store_id`、`lead_id`、`session_id`）必须**显式创建索引**（通常采用复合索引 `(tenant_id, <fk_col>)`）。
  2. 可在 Drizzle 中使用纯类型层的 `relations()` 辅助关联查询（不产生 DDL 外键）。
  3. 写入/删除前在 Service 层校验引用完整性，跨表一致性由数据库事务保障。

## 2. 强制中文注释（表与字段双覆盖）

- **每一张数据表**与**每一个业务字段**都必须包含清晰的中文注释（说明业务含义、枚举值定义或单位）。
- 迁移 SQL 必须包含对应的 `COMMENT ON TABLE` 与 `COMMENT ON COLUMN` 语句；枚举/状态字段需在注释中写明合法值（如 `状态：pending-待审核, approved-已通过, rejected-已驳回`）。

## 3. 多租户显式隔离与防泄漏四重防线（铁律）

项目采用**「编译期事务隔离 + 租户作用域 Helper + 运行时 SQL 只读熔断 + L3 静态门禁」**四重代码级防线（PG RLS 仅作为可选底层纵深兜底），严禁将多租户隔离的正确性建立在 PG RLS 或特定数据库角色权限之上：

1. **编译期事务句柄隔离（`TenantTx` vs `PlatformTx` vs `AnyDbTx`）**：
   - `withTenantTransaction(db, tenantId, fn)` 注入品牌类型 `TenantTx`，`withPlatformAdminTransaction(db, fn)` 注入互斥品牌类型 `PlatformTx`。
   - **所有平台管理端跨租户方法必须以 `*Platform` 后缀命名，且首个事务参数强制声明为 `tx: PlatformTx`**，从编译期杜绝租户事务误调跨租户方法。
   - 仅同时被商家端与管理端复用、且方法签名强制显式传入必填 `tenantId: TenantId` 过滤的仓储方法，可使用 `tx: AnyDbTx`。
   - **严禁业务代码绕过封装直接调用 `db.transaction()`**；**严禁在 `@lingshu/db` 之外直接 `import 'drizzle-orm'`**（所有 SQL 必须收口到 `packages/db/src/repositories/`）。
2. **租户作用域查询助手优先（`createTenantScope` / `tenantWhere`）**：
   - 所有租户侧业务数据的 `SELECT` / `UPDATE` / 软删除，必须在 Repository 与 Store Port 方法签名中**强制显式声明必填参数 `tenantId: TenantId`**（严禁 `tenantId?: TenantId` 可选参数，严禁从隐式上下文读取 `tenantId`）。
   - **新建或重构单表 CRUD 仓储方法时，优先使用 `@lingshu/db` 导出的 `createTenantScope(tx, tenantId)`（`scope.selectFrom` / `scope.update` / `scope.deleteFrom` / `scope.insert`）或 `tenantWhere(table, tenantId, ...conds)`**，编译期校验表含 `tenantId` 列并自动叠加 `eq(table.tenantId, tenantId)`，杜绝无 `WHERE` 全表更新/删除与漏写 `tenantId`。
   - 复杂多表 `JOIN` / 子查询可使用 `scope.tx` 并配合 `scope.where(table, ...)` 或显式 `eq(table.tenantId, tenantId)`。
3. **运行时 SQL 只读熔断守卫（`packages/db/src/tenant-guard.ts`）**：
   - `createDbPool` 默认以 `enforce` 模式挂载只读审计守卫（不改写 SQL，仅在执行前审计）：自动从 Drizzle Schema 推导强租户表、混合表与 `tenants` 主表；在 `withTenantTransaction` 作用域内，凡访问租户表却漏写 `WHERE tenant_id`、绑定错误 `tenantId` 或越权修改平台全局行的 SQL，**直接抛出 `TenantIsolationViolationError` 熔断**。
   - **严禁为了绕过运行时守卫把租户侧业务逻辑放入 `withPlatformAdminTransaction`**。
4. **L3 自动化静态门禁（`pnpm check:constraints`）**：
   - `scripts/constraints/tenant-isolation-rules.mjs` 强制校验规则 T1（禁 `@lingshu/db` 之外直引 `drizzle-orm` 或裸调 `db.transaction`）与 T2（AST 扫描所有 Repository 的 `*Platform` 事务类型、必填 `tenantId` 与过滤条件）；每次提交前必须通过 `pnpm check:constraints`。

## 4. 通用表结构与字段约定

- 除平台级配置表外，所有业务表**强制携带 `tenant_id`**。
- 主键采用带业务前缀的 Branded ID（如 `tn_xxx`、`ld_xxx`）或 ULID/UUIDv7；**禁止暴露自增整型主键给外部**。
- 时间字段统一使用 `TIMESTAMPTZ`（UTC 存储），接口层传输 ISO-8601，仅展示与按月账单边界显式按 `Asia/Shanghai` 处理。
- 金额与积分字段**严禁使用 `FLOAT`/`DOUBLE`/`NUMERIC` 浮点运算**，统一使用 `BIGINT` 存整数微元（`*_micros`，1 元 = 1,000,000 微元）或整数积分点数。
- 审计字段统一：`created_at`、`updated_at`，涉及合规/业务回溯的表使用 `deleted_at` 软删除。
