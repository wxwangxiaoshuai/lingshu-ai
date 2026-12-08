import { tenantRepository, withPlatformAdminTransaction, type LingShuDb } from '@lingshu/db';
import type { TenantStatus } from '@lingshu/shared';
import type { TenantAccessGuardPort } from './domain/catalog-pricing.types.js';

/**
 * CHG-04：基于 @lingshu/db tenantRepository 的只读租户算力/冻结状态守卫适配器
 * 供 apps/api 与 apps/job-worker 显式注入 MeteringService，守住 catalog-pricing 域边界
 */
export function createPgTenantAccessGuard(db: LingShuDb): TenantAccessGuardPort {
  return {
    async getTenantAccessState(tenantId) {
      const row = await withPlatformAdminTransaction(db, (tx) => tenantRepository.findById(tx, tenantId));
      if (!row) return null;
      return {
        tenantId,
        status: row.status as TenantStatus,
        isFrozen: Boolean(row.isFrozen),
      };
    },
  };
}
