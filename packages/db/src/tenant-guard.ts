import { AsyncLocalStorage } from 'node:async_hooks';
import { getTableColumns, getTableName, isTable, type Table } from 'drizzle-orm';
import type { Logger, TenantId } from '@lingshu/shared';

export type TxGuardMode = 'enforce' | 'warn';

export type TxGuardContext =
  | { readonly mode: 'tenant'; readonly tenantId: TenantId }
  | { readonly mode: 'platform' };

/**
 * 事务级运行时隔离审计上下文：
 * 仅用于 packages/db 底层 SQL 守卫校验当前事务模式与 tenantId，
 * 严禁业务层或 Repository 从此处隐式读取 tenantId 替代显式传参。
 */
export const tenantGuardStorage = new AsyncLocalStorage<TxGuardContext>();

export interface TenantTableRegistry {
  /** 强租户表（存在非空 tenant_id 列） */
  readonly strictTenantTables: ReadonlySet<string>;
  /** 混合表（tenant_id 可为空，NULL 表示平台全局词库/规则） */
  readonly mixedTenantTables: ReadonlySet<string>;
  /** 租户主表（主键 id 即 tenantId） */
  readonly tenantRootTables: ReadonlySet<string>;
}

/**
 * 从 Drizzle Schema 自动推导租户表注册表（零手工清单漂移）：
 * - 有 tenant_id 且非空 → strictTenantTables
 * - 有 tenant_id 且可空 → mixedTenantTables（如平台+租户混合词库）
 * - 表名为 tenants → tenantRootTables
 * - 无 tenant_id 列 → 平台级配置表，不纳入租户隔离拦截
 */
export function buildTenantTableRegistry(schemaObj: Record<string, unknown>): TenantTableRegistry {
  const strictTenantTables = new Set<string>();
  const mixedTenantTables = new Set<string>();
  const tenantRootTables = new Set<string>();

  for (const value of Object.values(schemaObj)) {
    if (!isTable(value)) continue;
    const table = value as Table;
    const tableName = getTableName(table);
    if (tableName === 'tenants') {
      tenantRootTables.add(tableName);
      continue;
    }

    const columns = getTableColumns(table);
    const tenantCol = Object.values(columns).find((col) => col.name === 'tenant_id');
    if (!tenantCol) continue;

    if (tenantCol.notNull || tenantCol.primary) {
      strictTenantTables.add(tableName);
    } else {
      mixedTenantTables.add(tableName);
    }
  }

  return { strictTenantTables, mixedTenantTables, tenantRootTables };
}

export class TenantIsolationViolationError extends Error {
  readonly code = 'TENANT_ISOLATION_VIOLATION';
  readonly tenantId: TenantId;
  readonly tableName: string;
  readonly sqlSnippet: string;

  constructor(params: { tenantId: TenantId; tableName: string; reason: string; sqlSnippet: string }) {
    super(
      `[租户隔离运行时熔断] 表 "${params.tableName}" 在租户事务 (${params.tenantId}) 中违规：${params.reason} | SQL: ${params.sqlSnippet}`,
    );
    this.name = 'TenantIsolationViolationError';
    this.tenantId = params.tenantId;
    this.tableName = params.tableName;
    this.sqlSnippet = params.sqlSnippet;
  }
}

const SKIP_SQL_PREFIX_RE = /^(?:begin|commit|rollback|savepoint|release\s+savepoint|rollback\s+to\s+savepoint)\b/i;
const SET_CONFIG_RE = /^select\s+set_config\s*\(/i;
const TABLE_REF_RE = /\b(?:from|join|into|update)\s+(?:"?[a-zA-Z_][a-zA-Z0-9_]*"?\.)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/gi;

/** 剥离 SQL 字符串字面量与注释，防止表名/关键字匹配误报 */
function stripSqlLiteralsAndComments(query: string): string {
  return query
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''");
}

function extractReferencedTables(sanitizedSql: string): string[] {
  const tables = new Set<string>();
  for (const match of sanitizedSql.matchAll(TABLE_REF_RE)) {
    const name = match[1]?.toLowerCase();
    if (name) tables.add(name);
  }
  return [...tables];
}

function detectSqlOperation(sanitizedSql: string): 'INSERT' | 'SELECT' | 'UPDATE' | 'DELETE' | 'OTHER' {
  const trimmed = sanitizedSql.trimStart();
  if (/^insert\b/i.test(trimmed)) return 'INSERT';
  if (/^update\b/i.test(trimmed)) return 'UPDATE';
  if (/^delete\b/i.test(trimmed)) return 'DELETE';
  if (/^(?:select|with)\b/i.test(trimmed)) return 'SELECT';
  return 'OTHER';
}

function paramsContainTenantId(params: readonly unknown[], tenantId: TenantId): boolean {
  return params.some((p) => p === tenantId || (Array.isArray(p) && p.includes(tenantId)));
}

function hasWhereClause(sanitizedSql: string): boolean {
  return /\bwhere\b/i.test(sanitizedSql);
}

function hasWhereTenantIdFilter(sanitizedSql: string): boolean {
  const whereIdx = sanitizedSql.search(/\bwhere\b/i);
  if (whereIdx < 0) return false;
  const afterWhere = sanitizedSql.slice(whereIdx);
  return /"?tenant_id"?/i.test(afterWhere);
}

function hasWhereTenantIdIsNull(sanitizedSql: string): boolean {
  const whereIdx = sanitizedSql.search(/\bwhere\b/i);
  if (whereIdx < 0) return false;
  const afterWhere = sanitizedSql.slice(whereIdx);
  return /"?tenant_id"?\s+is\s+null\b/i.test(afterWhere);
}

function hasWhereIdFilter(sanitizedSql: string): boolean {
  const whereIdx = sanitizedSql.search(/\bwhere\b/i);
  if (whereIdx < 0) return false;
  const afterWhere = sanitizedSql.slice(whereIdx);
  return /"?id"?/i.test(afterWhere);
}

/**
 * 运行时只读 SQL 租户隔离断言（不改写 SQL，仅在执行前做熔断审计）：
 * 仅在 withTenantTransaction 作用域内激活；withPlatformAdminTransaction 显式放行。
 */
export function assertTenantSqlIsolation(
  registry: TenantTableRegistry,
  context: TxGuardContext | undefined,
  query: string,
  params: readonly unknown[],
): void {
  if (!context || context.mode !== 'tenant') return;

  const trimmed = query.trim();
  if (!trimmed || SKIP_SQL_PREFIX_RE.test(trimmed) || SET_CONFIG_RE.test(trimmed)) {
    return;
  }

  const sanitized = stripSqlLiteralsAndComments(trimmed);
  const op = detectSqlOperation(sanitized);
  if (op === 'OTHER') return;

  const tables = extractReferencedTables(sanitized);
  if (tables.length === 0) return;

  const hasTenantParam = paramsContainTenantId(params, context.tenantId);
  const snippet = trimmed.replace(/\s+/g, ' ').slice(0, 200);

  for (const tableName of tables) {
    if (registry.strictTenantTables.has(tableName)) {
      validateStrictTenantTable(op, sanitized, hasTenantParam, context.tenantId, tableName, snippet);
      continue;
    }
    if (registry.mixedTenantTables.has(tableName)) {
      validateMixedTenantTable(op, sanitized, hasTenantParam, context.tenantId, tableName, snippet);
      continue;
    }
    if (registry.tenantRootTables.has(tableName)) {
      validateTenantRootTable(op, sanitized, hasTenantParam, context.tenantId, tableName, snippet);
    }
  }
}

function validateStrictTenantTable(
  op: 'INSERT' | 'SELECT' | 'UPDATE' | 'DELETE',
  sanitized: string,
  hasTenantParam: boolean,
  tenantId: TenantId,
  tableName: string,
  sqlSnippet: string,
): void {
  if (op === 'INSERT') {
    if (!/"?tenant_id"?/i.test(sanitized) || !hasTenantParam) {
      throw new TenantIsolationViolationError({
        tenantId,
        tableName,
        reason: 'INSERT 租户表必须显式写入当前事务的 tenant_id',
        sqlSnippet,
      });
    }
    return;
  }

  if (!hasWhereClause(sanitized) || !hasWhereTenantIdFilter(sanitized)) {
    throw new TenantIsolationViolationError({
      tenantId,
      tableName,
      reason: `${op} 租户表缺少 WHERE tenant_id 过滤条件`,
      sqlSnippet,
    });
  }
  if (!hasTenantParam) {
    throw new TenantIsolationViolationError({
      tenantId,
      tableName,
      reason: `${op} 租户表参数中未绑定当前事务 tenantId`,
      sqlSnippet,
    });
  }
}

function validateMixedTenantTable(
  op: 'INSERT' | 'SELECT' | 'UPDATE' | 'DELETE',
  sanitized: string,
  hasTenantParam: boolean,
  tenantId: TenantId,
  tableName: string,
  sqlSnippet: string,
): void {
  if (op === 'INSERT') {
    if (!/"?tenant_id"?/i.test(sanitized) || !hasTenantParam) {
      throw new TenantIsolationViolationError({
        tenantId,
        tableName,
        reason: '租户事务内 INSERT 混合表必须写入当前事务 tenant_id',
        sqlSnippet,
      });
    }
    return;
  }

  if (!hasWhereClause(sanitized) || !hasWhereTenantIdFilter(sanitized)) {
    throw new TenantIsolationViolationError({
      tenantId,
      tableName,
      reason: `${op} 混合表缺少 WHERE tenant_id 条件`,
      sqlSnippet,
    });
  }

  if (op === 'SELECT') {
    // 租户事务允许读取平台全局行（tenant_id IS NULL）或本租户行（tenant_id = current）
    if (!hasTenantParam && !hasWhereTenantIdIsNull(sanitized)) {
      throw new TenantIsolationViolationError({
        tenantId,
        tableName,
        reason: 'SELECT 混合表既未绑定当前 tenantId 也未限定 tenant_id IS NULL',
        sqlSnippet,
      });
    }
    return;
  }

  // UPDATE / DELETE 混合表严禁修改平台全局行，必须绑定当前 tenantId
  if (!hasTenantParam) {
    throw new TenantIsolationViolationError({
      tenantId,
      tableName,
      reason: `${op} 混合表必须绑定当前事务 tenantId，严禁修改平台全局行`,
      sqlSnippet,
    });
  }
}

function validateTenantRootTable(
  op: 'INSERT' | 'SELECT' | 'UPDATE' | 'DELETE',
  sanitized: string,
  hasTenantParam: boolean,
  tenantId: TenantId,
  tableName: string,
  sqlSnippet: string,
): void {
  if (op === 'INSERT') {
    if (!hasTenantParam) {
      throw new TenantIsolationViolationError({
        tenantId,
        tableName,
        reason: 'INSERT tenants 表必须绑定当前事务 tenantId',
        sqlSnippet,
      });
    }
    return;
  }

  if (!hasWhereClause(sanitized) || !hasWhereIdFilter(sanitized) || !hasTenantParam) {
    throw new TenantIsolationViolationError({
      tenantId,
      tableName,
      reason: `${op} tenants 表必须显式按 WHERE id = currentTenantId 过滤`,
      sqlSnippet,
    });
  }
}

/** 创建挂载在 Drizzle 实例上的运行时租户隔离守卫 Logger */
export function createTenantGuardLogger(opts: {
  readonly registry: TenantTableRegistry;
  readonly mode: TxGuardMode;
  readonly logger?: Logger;
}): { logQuery(query: string, params: unknown[]): void } {
  return {
    logQuery(query: string, params: unknown[]): void {
      const ctx = tenantGuardStorage.getStore();
      if (!ctx || ctx.mode !== 'tenant') return;
      try {
        assertTenantSqlIsolation(opts.registry, ctx, query, params);
      } catch (err) {
        if (opts.mode === 'warn') {
          opts.logger?.error(
            { err, tenantId: ctx.tenantId },
            '检测到租户隔离 SQL 守卫告警（warn 模式未阻断）',
          );
          return;
        }
        throw err;
      }
    },
  };
}
