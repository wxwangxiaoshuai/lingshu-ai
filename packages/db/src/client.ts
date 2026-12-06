import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import type { Logger, TenantId } from '@lingshu/shared';
import * as tenantSchema from './schema/tenant.js';
import * as billingSchema from './schema/billing.js';
import * as creditSchema from './schema/credit.js';
import * as orderSchema from './schema/order.js';
import * as storageSchema from './schema/storage.js';
import * as catalogPricingSchema from './schema/catalog-pricing.js';
import * as complianceSchema from './schema/compliance.js';

export const schema = {
  ...tenantSchema,
  ...billingSchema,
  ...creditSchema,
  ...orderSchema,
  ...storageSchema,
  ...catalogPricingSchema,
  ...complianceSchema,
};
export type LingShuDb = NodePgDatabase<typeof schema>;

/**
 * 租户隔离事务句柄类型：
 * 业务 Repository 方法应仅接收 TenantTx（由 withTenantTransaction 注入），并强制在方法签名与 SQL WHERE 中显式传入 tenantId
 */
export type TenantTx = Parameters<Parameters<LingShuDb['transaction']>[0]>[0];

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
 * 所有租户仓储必须显式接收 tenantId 并在 SQL WHERE 中过滤（不依赖数据库特定机制）；
 * 兼容保留 PG SET LOCAL 租户变量作为可选底层纵深防线。
 */
export async function withTenantTransaction<T>(
  db: LingShuDb,
  tenantId: TenantId,
  fn: (tx: TenantTx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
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
