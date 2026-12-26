import { sql } from 'drizzle-orm';
import type { StoreId, TenantId } from '@lingshu/shared';
import { withPlatformAdminTransaction, type LingShuDb } from '../client.js';

const COMMENT_MINING_CLEANUP_TABLES = [
  'comment_lead_items',
  'comment_scan_batches',
  'comment_mining_preferences',
  'lead_activities',
  'lead_touchpoints',
  'leads',
  'proactive_broadcast_items',
  'proactive_routine_runs',
  'proactive_routines',
  'desktop_executions',
  'desktop_slots',
  'desktop_devices',
  'subscriptions',
  'users',
  'stores',
] as const;

/** 924 真机集成测试租户与门店最小夹具写入 */
export async function seedCommentMiningTestTenant(
  db: LingShuDb,
  input: { readonly tenantId: TenantId; readonly storeId: StoreId; readonly tenantName?: string; readonly storeName?: string },
): Promise<void> {
  await withPlatformAdminTransaction(db, async (tx) => {
    await tx.execute(sql`
      INSERT INTO tenants (id, name, status, industry)
      VALUES (${input.tenantId}, ${input.tenantName ?? `924集成测试租户_${input.tenantId}`}, 'ACTIVE', 'LOCAL_SERVICE')
      ON CONFLICT (id) DO NOTHING
    `);
    await tx.execute(sql`
      INSERT INTO stores (id, tenant_id, name, status)
      VALUES (${input.storeId}, ${input.tenantId}, ${input.storeName ?? '上海静安测试门店'}, 'ACTIVE')
      ON CONFLICT (id) DO NOTHING
    `);
  });
}

/** 924 真机集成测试零残留精准清理夹具（按测试 tenantId 清理，严禁 TRUNCATE） */
export async function cleanupCommentMiningTestTenant(
  db: LingShuDb,
  tenantId: TenantId,
  redis?: { keys(pattern: string): Promise<string[]>; del(...keys: string[]): Promise<number> },
): Promise<void> {
  await withPlatformAdminTransaction(db, async (tx) => {
    for (const table of COMMENT_MINING_CLEANUP_TABLES) {
      await tx.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantId}`);
    }
    await tx.execute(sql`DELETE FROM tenants WHERE id = ${tenantId}`);
  });
  if (redis) {
    const keys = await redis.keys(`ls:${tenantId}:*`);
    if (keys.length > 0) {
      await redis.del(...keys);
    }
  }
}
