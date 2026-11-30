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

## 3. 多租户 RLS 与通用字段约定

- 除平台级配置表外，所有业务表**强制携带 `tenant_id`** 并开启 PostgreSQL **RLS（Row-Level Security）** 策略。
- 主键采用带业务前缀的 Branded ID（如 `tn_xxx`、`ld_xxx`）或 ULID/UUIDv7；**禁止暴露自增整型主键给外部**。
- 时间字段统一使用 `TIMESTAMPTZ`（UTC 存储），接口层传输 ISO-8601，仅展示与按月账单边界显式按 `Asia/Shanghai` 处理。
- 金额与积分字段**严禁使用 `FLOAT`/`DOUBLE`/`NUMERIC` 浮点运算**，统一使用 `BIGINT` 存整数微元（`*_micros`，1 元 = 1,000,000 微元）或整数积分点数。
- 审计字段统一：`created_at`、`updated_at`，涉及合规/业务回溯的表使用 `deleted_at` 软删除。
