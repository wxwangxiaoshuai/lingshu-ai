import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import type { Logger, TenantId } from '@lingshu/shared';
import * as tenantSchema from './schema/tenant.js';
import * as billingSchema from './schema/billing.js';
import * as creditSchema from './schema/credit.js';
import * as orderSchema from './schema/order.js';
import * as storageSchema from './schema/storage.js';

export const schema = { ...tenantSchema, ...billingSchema, ...creditSchema, ...orderSchema, ...storageSchema };
export type LingShuDb = NodePgDatabase<typeof schema>;

/**
 * 租户隔离事务句柄类型：
 * 业务 Repository 方法应仅接收 TenantTx（由 withTenantTransaction 注入），并强制在应用层 SQL WHERE 绑定 tenant_id
 */
export type TenantTx = Parameters<Parameters<LingShuDb['transaction']>[0]>[0];

/** 应用层事务租户上下文映射（不依赖 PG RLS，任何数据库引擎下均可在 SQL WHERE 层强制按 tenant_id 隔离） */
const txTenantScopeMap = new WeakMap<object, TenantId>();

/** 读取当前事务绑定的租户 ID（平台管理事务返回 undefined） */
export function getTenantIdFromTx(tx: TenantTx): TenantId | undefined {
  return txTenantScopeMap.get(tx as object);
}

/** 为子事务（如 SAVEPOINT）显式继承父事务的租户上下文 */
export function bindTenantIdToTx(tx: TenantTx, tenantId: TenantId | undefined): void {
  if (tenantId) {
    txTenantScopeMap.set(tx as object, tenantId);
  }
}

export interface CreateDbPoolOptions {
  readonly connectionString: string;
  readonly max?: number;
  readonly idleTimeoutMillis?: number;
  readonly connectionTimeoutMillis?: number;
  readonly statementTimeoutMs?: number;
  readonly applicationName?: string;
  readonly logger?: Logger;
}

export interface DbPoolHandle {
  readonly pool: Pool;
  readonly db: LingShuDb;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

/**
 * 创建 PostgreSQL 连接池：
 * 1. 配置连接/空闲/慢 SQL 语句超时，防止拖垮整个连接池；
 * 2. 挂载 pool.on('error') 防止空闲连接意外断开引发未捕获异常崩溃；
 * 3. 提供标准 ping() 健康探针与优雅关闭 close()。
 */
export function createDbPool(input: string | CreateDbPoolOptions): DbPoolHandle {
  const opts = typeof input === 'string' ? { connectionString: input } : input;
  const pool = new Pool({
    connectionString: opts.connectionString,
    max: opts.max ?? 20,
    idleTimeoutMillis: opts.idleTimeoutMillis ?? 30_000,
    connectionTimeoutMillis: opts.connectionTimeoutMillis ?? 5_000,
    statement_timeout: opts.statementTimeoutMs ?? 30_000,
    application_name: opts.applicationName ?? 'lingshu-ai',
  });

  pool.on('error', (err) => {
    opts.logger?.error({ err }, 'PostgreSQL 连接池空闲连接异常');
  });

  const db = drizzle(pool, { schema });

  return {
    pool,
    db,
    async ping(): Promise<boolean> {
      try {
        await pool.query('SELECT 1');
        return true;
      } catch (err) {
        opts.logger?.warn({ err }, 'PostgreSQL 健康探针失败');
        return false;
      }
    },
    async close(): Promise<void> {
      await pool.end();
    },
  };
}

/**
 * 在租户作用域事务内执行数据库操作：
 * 1. 应用层通过 WeakMap 绑定 tenantId 供所有仓储在 SQL WHERE 中显式过滤（不耦合特定数据库机制）；
 * 2. 兼容保留 PG SET LOCAL 租户变量作为可选底层纵深防线。
 */
export async function withTenantTransaction<T>(
  db: LingShuDb,
  tenantId: TenantId,
  fn: (tx: TenantTx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    txTenantScopeMap.set(tx as object, tenantId);
    await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);
    await tx.execute(sql`SELECT set_config('app.is_platform_admin', 'false', true)`);
    return fn(tx);
  });
}

/** 平台管理员跨越租户观测专用事务（仅限管理端 Control Plane 审计路由使用） */
export async function withPlatformAdminTransaction<T>(
  db: LingShuDb,
  fn: (tx: TenantTx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.is_platform_admin', 'true', true)`);
    return fn(tx);
  });
}
