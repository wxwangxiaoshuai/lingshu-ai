import {
  deleteCapabilityTestFixtures,
  type DbPoolHandle,
} from '@lingshu/db';
import type { CreditGatePort } from '@lingshu/billing';
import type { CreditService } from '@lingshu/core-domains/credit';
import type { RedisHandle } from '@lingshu/redis';
import { IdFactory, RedisKeys, type TenantContext, type TenantId } from '@lingshu/shared';

export function makeCreditCtx(tenantId: TenantId): TenantContext {
  return {
    traceId: IdFactory.trace(),
    tenantId,
    userId: IdFactory.user(),
    role: 'tenant_owner',
  };
}

export async function openCreditAccount(
  creditService: CreditService,
  tenantId: TenantId,
  points = 20,
): Promise<void> {
  await creditService.grantCredits(makeCreditCtx(tenantId), {
    points,
    bucketCategory: 'TOPUP',
    priority: 3,
    unitValueMicros: 1000,
    sourceDomain: 'order',
    sourceType: 'TOPUP',
    sourceRefId: `walk_${tenantId}`,
    idempotencyKey: `walk_grant_${tenantId}`,
  });
}

export async function driftRedisAvailable(
  gate: CreditGatePort,
  tenantId: TenantId,
  fakeAvailable = 999_999,
): Promise<void> {
  const snap = await gate.getSnapshot(tenantId);
  await gate.syncAvailable(tenantId, fakeAvailable, snap?.version ?? 0, 3600);
}

export async function withPlatformSql<T>(
  dbHandle: DbPoolHandle,
  fn: (query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>) => Promise<T>,
): Promise<T> {
  const client = await dbHandle.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
    const result = await fn((sql, params) => client.query(sql, params));
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function listAccountSnapshot(dbHandle: DbPoolHandle): Promise<
  Array<{ tenantId: TenantId; createdAtText: string }>
> {
  return withPlatformSql(dbHandle, async (query) => {
    const res = await query(
      `SELECT tenant_id, created_at::text AS created_at_text FROM credit_accounts ORDER BY created_at, tenant_id`,
    );
    return res.rows.map((r) => ({
      tenantId: String(r.tenant_id) as TenantId,
      createdAtText: String(r.created_at_text),
    }));
  });
}

export async function cleanupCreditTenants(
  dbHandle: DbPoolHandle,
  redisHandle: RedisHandle,
  tenantIds: readonly TenantId[],
): Promise<void> {
  if (tenantIds.length === 0) return;
  const tables = [
    'subscription_credit_carryovers',
    'subscriptions',
    'credit_ledger_allocations',
    'credit_ledger',
    'credit_holds',
    'credit_buckets',
    'credit_accounts',
  ];
  await deleteCapabilityTestFixtures(
    dbHandle.db,
    tenantIds.flatMap((value) => tables.map((table) => ({ table, column: 'tenant_id', value }))),
  );
  const keys = tenantIds.map((id) => RedisKeys.creditAvail(id));
  if (keys.length) await redisHandle.client.del(...keys);
}

export async function remainingAccounts(
  dbHandle: DbPoolHandle,
  tenantIds: readonly TenantId[],
): Promise<number> {
  if (tenantIds.length === 0) return 0;
  return withPlatformSql(dbHandle, async (query) => {
    const res = await query(`SELECT COUNT(*)::int AS n FROM credit_accounts WHERE tenant_id = ANY($1::text[])`, [
      tenantIds,
    ]);
    return Number(res.rows[0]?.n ?? 0);
  });
}
