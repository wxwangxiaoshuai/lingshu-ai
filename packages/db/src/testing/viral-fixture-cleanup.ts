import { sql } from 'drizzle-orm';
import type { TenantId } from '@lingshu/shared';
import { withPlatformAdminTransaction, type LingShuDb } from '../client.js';

const VIRAL_CLEANUP_TABLES_IN_ORDER = [
  'viral_reconcile_audits',
  'viral_metrics_sync_baselines',
  'viral_metrics_snapshots',
  'viral_trial_publish_ledgers',
  'viral_asset_reservations',
  'viral_publish_items',
  'viral_approvals',
  'viral_render_jobs',
  'viral_audio_tracks',
  'viral_drafts',
  'viral_tasks',
  'viral_genes',
  'viral_radar_items',
  'viral_monitors',
  'asset_work_contributions',
] as const;

export interface RedisScanDeleteClient {
  scan(
    cursor: string,
    matchToken: 'MATCH',
    pattern: string,
    countToken: 'COUNT',
    count: number,
  ): Promise<[string, string[]]>;
  del(...keys: string[]): Promise<number>;
}

/**
 * 931 真机集成测试租户级零残留清理夹具（严禁 TRUNCATE，仅按测试 tenantId 精准清理并核验归零）
 */
export async function cleanupViralTestTenantFixtures(
  db: LingShuDb,
  tenantId: TenantId,
  options?: { readonly redis?: RedisScanDeleteClient; readonly includeRelatedTenantData?: boolean },
): Promise<void> {
  await withPlatformAdminTransaction(db, async (tx) => {
    for (const table of VIRAL_CLEANUP_TABLES_IN_ORDER) {
      await tx.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantId}`);
    }
    if (options?.includeRelatedTenantData) {
      const relatedTables = [
        'lead_activities',
        'lead_touchpoints',
        'leads',
        'lead_attribution_rules',
        'asset_refs',
        'asset_usage',
        'asset_events',
        'media_assets',
        'proactive_broadcast_items',
        'proactive_routine_runs',
        'proactive_routines',
      ] as const;
      for (const table of relatedTables) {
        await tx.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantId}`);
      }
    }
    for (const table of VIRAL_CLEANUP_TABLES_IN_ORDER) {
      const remaining = await tx.execute(
        sql`SELECT 1 FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantId} LIMIT 1`,
      );
      if (remaining.rows.length > 0) {
        throw new Error(`931 测试夹具清理未彻底：${table} 仍有 tenant=${tenantId} 残留`);
      }
    }
  });

  if (options?.redis) {
    let cursor = '0';
    const pattern = `ls:${tenantId}:viral:*`;
    do {
      const [nextCursor, keys] = await options.redis.scan(cursor, 'MATCH', pattern, 'COUNT', 200);
      cursor = nextCursor;
      if (keys.length > 0) {
        await options.redis.del(...keys);
      }
    } while (cursor !== '0');
  }
}
