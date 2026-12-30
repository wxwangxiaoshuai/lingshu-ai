import type { TenantId } from '@lingshu/shared';
import type { Redis } from 'ioredis';

/**
 * 908 经营驾驶舱 60s 租户快照缓存有界失效工具
 * 置于 packages/redis 供 packages/core-domains 与 apps/api 统一复用，避免反向依赖 apps/api
 */
export async function invalidateDashboardSnapshotCache(
  redis: Redis,
  tenantId: TenantId,
): Promise<void> {
  const pattern = `ls:${tenantId}:dashboard:snap:*`;
  let cursor = '0';
  const MAX_SCAN_ROUNDS = 20;
  for (let round = 0; round < MAX_SCAN_ROUNDS; round++) {
    const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
    if (keys.length > 0) {
      await redis.unlink(...keys).catch(() => undefined);
    }
    cursor = nextCursor;
    if (cursor === '0') break;
  }
}
