import { eq, gt, ne, sql } from 'drizzle-orm';
import type { TenantId } from '@lingshu/shared';
import type { TenantTx, PlatformTx } from '../../client.js';
import { mediaAssets } from '../../schema/assets.js';
import { storageFiles } from '../../schema/storage.js';
import { tenantWhere } from '../../tenant-scope.js';

/** 先串行化租户容量变更，再读取新快照，避免锁等待期间沿用过期预占或旧套餐。 */
export async function lockAssetQuota(tx: TenantTx, tenantId: TenantId) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'assets:' + tenantId}, 0))`);
}

function sums(tenantId: TenantId) {
  const counted = tenantWhere(mediaAssets, tenantId, ne(mediaAssets.status, 'PURGED'));
  const pending = tenantWhere(storageFiles, tenantId, eq(storageFiles.bizDomain, 'assets'),
    eq(storageFiles.status, 'PENDING'), gt(storageFiles.expiresAt, sql`statement_timestamp()`));
  return sql<string>`(
    (select coalesce(sum(${mediaAssets.sizeBytes}), 0) from ${mediaAssets} where ${counted})
    + (select coalesce(sum(${storageFiles.declaredSizeBytes}), 0) from ${storageFiles} where ${pending})
  )::text`;
}

export async function assetUsedBytes(tx: TenantTx, tenantId: TenantId) {
  const [row] = (await tx.execute<{bytes: string}>(sql`select ${sums(tenantId)} as bytes`)).rows;
  return BigInt(row!.bytes);
}

export async function quotaPlatform(tx: PlatformTx, tenantId: TenantId) {
  const [row] = (await tx.execute<{bytes: string}>(sql`select ${sums(tenantId)} as bytes`)).rows;
  return BigInt(row!.bytes);
}
