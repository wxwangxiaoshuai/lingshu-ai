import * as assetsSchema from './schema/assets.js';
import * as quoteSchema from './schema/refund-quote.js';
import * as subscriptionSegmentSchema from './schema/subscription-segments.js';
import * as connectorDispatchSchema from './schema/connector-dispatch.js';
import * as recoverySchema from './schema/recovery.js';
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
import * as modelRuntimeSchema from './schema/model-runtime.js';
import * as kbSchema from './schema/kb.js';
import * as kbReplaySchema from './schema/kb-replay.js';
import * as agentSchema from './schema/agent.js';
import * as agentDurableSchema from './schema/agent-durable.js';
import * as capabilitySchema from './schema/capability.js';
import * as desktopSchema from './schema/desktop.js';
import * as geoSchema from './schema/geo.js';
import * as leadSchema from './schema/lead.js';
import * as legalSchema from './schema/legal.js';
import * as mapRadarSchema from './schema/map-radar.js';
import * as proactiveRoutineSchema from './schema/proactive-routine.js';
import * as viralSchema from './schema/viral.js';
import * as wecomSchema from './schema/wecom.js';
import * as wecomNurtureSchema from './schema/wecom-nurture.js';
import * as wecomSidebarGroupsSchema from './schema/wecom-sidebar-groups.js';
import * as commentMiningSchema from './schema/comment-mining.js';
import * as dashboardSchema from './schema/dashboard.js';
import {
  buildTenantTableRegistry,
  createTenantGuardLogger,
  tenantGuardStorage,
  type TxGuardMode,
} from './tenant-guard.js';

export const schema = {
  ...tenantSchema,
  ...quoteSchema,
  ...subscriptionSegmentSchema,
  ...recoverySchema,
  ...connectorDispatchSchema,
  ...billingSchema,
  ...creditSchema,
  ...orderSchema,
  ...storageSchema,
  ...assetsSchema,
  ...catalogPricingSchema,
  ...complianceSchema,
  ...modelRuntimeSchema,
  ...kbSchema,
  ...kbReplaySchema,
  ...agentSchema,
  ...capabilitySchema,
  ...desktopSchema,
  ...geoSchema,
  ...wecomSchema,
  ...wecomNurtureSchema,
  ...wecomSidebarGroupsSchema,
  ...commentMiningSchema,
  ...dashboardSchema,
};
export type LingShuDb = NodePgDatabase<typeof schema>;

/**
 * 902 安全加固：运行时租户表注册表汇总全站所有 Drizzle Schema（含后续新增的 lead/legal/viral/map-radar/proactive-routine/agent-durable），
 * 避免因 export const schema 触发 TS7056 而出现运行时 SQL 守卫盲区。
 */
const GUARD_SCHEMA_TABLES: Record<string, unknown> = {
  ...schema,
  ...agentDurableSchema,
  ...leadSchema,
  ...legalSchema,
  ...mapRadarSchema,
  ...proactiveRoutineSchema,
  ...viralSchema,
};

/** 从 Drizzle Schema 自动推导的租户表注册表（供运行时守卫与测试共用） */
export const TENANT_TABLE_REGISTRY = buildTenantTableRegistry(GUARD_SCHEMA_TABLES);

declare const TX_SCOPE_BRAND: unique symbol;

/** 原始 Drizzle 事务句柄（仅限 packages/db 内部定义品牌类型使用） */
export type RawTx = Parameters<Parameters<LingShuDb['transaction']>[0]>[0];

/**
 * 租户作用域事务句柄类型：
 * 由 withTenantTransaction 注入，业务 Repository 方法必须显式传入必填 tenantId 并在 SQL WHERE 中过滤；
 * 与 PlatformTx 通过品牌类型互斥，编译期禁止传入 *Platform 跨租户方法。
 */
export type TenantTx = RawTx & { readonly [TX_SCOPE_BRAND]: 'tenant' };

/**
 * 平台管理端跨租户事务句柄类型：
 * 仅由 withPlatformAdminTransaction 注入，专供 *Platform 跨租户仓储方法使用。
 */
export type PlatformTx = RawTx & { readonly [TX_SCOPE_BRAND]: 'platform' };

/**
 * 通用事务句柄类型：
 * 仅用于已显式接收必填 tenantId 并在 WHERE 中严格过滤、且同时被商家端与管理端复用的租户仓储方法。
 */
export type AnyDbTx = TenantTx | PlatformTx;

export interface CreateDbPoolOptions {
  readonly connectionString: string;
  readonly max?: number;
  readonly idleTimeoutMillis?: number;
  readonly connectionTimeoutMillis?: number;
  readonly statementTimeoutMs?: number;
  readonly applicationName?: string;
  readonly logger?: Logger;
  /** 运行时租户 SQL 隔离守卫模式：默认 enforce（漏写 tenant_id 直接抛错熔断） */
  readonly tenantGuardMode?: TxGuardMode;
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
 * 3. 挂载运行时租户隔离只读守卫（不改写 SQL，仅在执行前校验租户表 WHERE tenant_id）；
 * 4. 提供标准 ping() 健康探针与优雅关闭 close()。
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

  const guardLogger = createTenantGuardLogger({
    registry: TENANT_TABLE_REGISTRY,
    mode: opts.tenantGuardMode ?? 'enforce',
    logger: opts.logger,
  });

  const db = drizzle(pool, { schema, logger: guardLogger });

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
 * 1. 激活运行时 SQL 租户隔离守卫（租户表查询漏写 WHERE tenant_id 或未绑定当前 tenantId 直接熔断）；
 * 2. 注入 TenantTx 品牌类型，编译期禁止调用 *Platform 跨租户仓储方法；
 * 3. 兼容保留 PG SET LOCAL 租户变量作为底层纵深防线。
 */
export async function withTenantTransaction<T>(
  db: LingShuDb,
  tenantId: TenantId,
  fn: (tx: TenantTx) => Promise<T>,
): Promise<T> {
  return tenantGuardStorage.run({ mode: 'tenant', tenantId }, () =>
    db.transaction(async (rawTx) => {
      await rawTx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);
      await rawTx.execute(sql`SELECT set_config('app.is_platform_admin', 'false', true)`);
      return fn(rawTx as TenantTx);
    }),
  );
}

/**
 * 在既有事务内开启命名 PG SAVEPOINT，用于安全捕获唯一索引冲突（如 23505）而不导致外层事务进入 25P02 中止态
 */
export async function withSavepoint<T, TTx extends AnyDbTx>(
  tx: TTx,
  name: string,
  fn: (spTx: TTx) => Promise<T>,
): Promise<T> {
  const safeName = name.replace(/[^a-zA-Z0-9_]/g, '_') || 'sp';
  await tx.execute(sql.raw(`SAVEPOINT ${safeName}`));
  try {
    const result = await fn(tx);
    await tx.execute(sql.raw(`RELEASE SAVEPOINT ${safeName}`));
    return result;
  } catch (err) {
    await tx.execute(sql.raw(`ROLLBACK TO SAVEPOINT ${safeName}`));
    await tx.execute(sql.raw(`RELEASE SAVEPOINT ${safeName}`));
    throw err;
  }
}

/**
 * 平台管理员跨越租户观测专用事务（仅限管理端 Control Plane 与后台平台任务使用）：
 * 注入 PlatformTx 品牌类型并显式标记平台上下文。
 */
export async function withPlatformAdminTransaction<T>(
  db: LingShuDb,
  fn: (tx: PlatformTx) => Promise<T>,
): Promise<T> {
  return tenantGuardStorage.run({ mode: 'platform' }, () =>
    db.transaction(async (rawTx) => {
      await rawTx.execute(sql`SELECT set_config('app.is_platform_admin', 'true', true)`);
      return fn(rawTx as PlatformTx);
    }),
  );
}
