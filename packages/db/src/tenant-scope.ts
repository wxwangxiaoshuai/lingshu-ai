import { and, eq, getTableColumns, type SQL } from 'drizzle-orm';
import type { AnyPgColumn, PgInsertValue, PgTable, PgUpdateSetSource } from 'drizzle-orm/pg-core';
import type { TenantId } from '@lingshu/shared';
import type { AnyDbTx } from './client.js';

/** 编译期约束：仅允许携带 tenantId 列的 Drizzle 表使用租户作用域查询助手 */
export type TenantScopedTable = PgTable & {
  readonly tenantId: AnyPgColumn;
};

/**
 * 租户隔离 WHERE 条件构造器：
 * 编译期强制校验 table 必须包含 tenantId 列，并始终把 eq(table.tenantId, tenantId) 置为必选条件。
 */
export function tenantWhere<TTable extends TenantScopedTable>(
  table: TTable,
  tenantId: TenantId,
  ...conditions: Array<SQL | undefined>
): SQL {
  const filtered = conditions.filter((c): c is SQL => c !== undefined);
  if (filtered.length === 0) {
    return eq(table.tenantId, tenantId);
  }
  return and(eq(table.tenantId, tenantId), ...filtered)!;
}

/**
 * 租户作用域查询助手（方案 B）：
 * 新建或重构单表 CRUD 仓储方法时优先使用，自动在 WHERE / INSERT 中强制注入当前 tenantId；
 * 复杂多表 JOIN / 子查询可继续使用 scope.tx 并配合 scope.where(table, ...)。
 */
export function createTenantScope<TTx extends AnyDbTx>(tx: TTx, tenantId: TenantId) {
  return {
    tx,
    tenantId,

    /** 构造强制带 tenantId 的 WHERE 条件 */
    where<TTable extends TenantScopedTable>(
      table: TTable,
      ...conditions: Array<SQL | undefined>
    ): SQL {
      return tenantWhere(table, tenantId, ...conditions);
    },

    /** 单表租户隔离 SELECT（自动叠加 eq(table.tenantId, tenantId) 并保留完整列类型推导） */
    selectFrom<TTable extends TenantScopedTable>(
      table: TTable,
      ...conditions: Array<SQL | undefined>
    ) {
      return tx
        .select(getTableColumns(table))
        .from(table as PgTable)
        .where(tenantWhere(table, tenantId, ...conditions));
    },

    /** 单表租户隔离 UPDATE（强制带 WHERE tenantId，杜绝无条件全表更新） */
    update<TTable extends TenantScopedTable>(
      table: TTable,
      values: PgUpdateSetSource<TTable>,
      ...conditions: Array<SQL | undefined>
    ) {
      return tx
        .update(table)
        .set(values)
        .where(tenantWhere(table, tenantId, ...conditions));
    },

    /** 单表租户隔离 DELETE（强制带 WHERE tenantId，杜绝无条件全表删除） */
    deleteFrom<TTable extends TenantScopedTable>(
      table: TTable,
      ...conditions: Array<SQL | undefined>
    ) {
      return tx
        .delete(table)
        .where(tenantWhere(table, tenantId, ...conditions));
    },

    /** 单表租户隔离 INSERT（自动覆盖并锁定 tenantId 为当前作用域租户） */
    insert<TTable extends TenantScopedTable>(
      table: TTable,
      values: Omit<PgInsertValue<TTable>, 'tenantId'>,
    ) {
      const payload = {
        ...values,
        tenantId,
      } as PgInsertValue<TTable>;
      return tx.insert(table).values(payload);
    },
  };
}

export type TenantScope<TTx extends AnyDbTx = AnyDbTx> = ReturnType<typeof createTenantScope<TTx>>;
