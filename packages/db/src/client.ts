import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import type { TenantId } from '@lingshu/shared';
import * as tenantSchema from './schema/tenant.js';
import * as billingSchema from './schema/billing.js';

export const schema = { ...tenantSchema, ...billingSchema };
export type LingShuDb = NodePgDatabase<typeof schema>;

export function createDbPool(databaseUrl: string): { pool: Pool; db: LingShuDb } {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  const db = drizzle(pool, { schema });
  return { pool, db };
}

/**
 * 在租户 RLS 作用域事务内执行数据库操作：
 * 通过 SET LOCAL 注入当前租户 ID，确保即便漏写 WHERE tenant_id 也无法越权读写
 */
export async function withTenantTransaction<T>(
  db: LingShuDb,
  tenantId: TenantId,
  fn: (tx: Parameters<Parameters<LingShuDb['transaction']>[0]>[0]) => Promise<T>,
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
  fn: (tx: Parameters<Parameters<LingShuDb['transaction']>[0]>[0]) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.is_platform_admin', 'true', true)`);
    return fn(tx);
  });
}
