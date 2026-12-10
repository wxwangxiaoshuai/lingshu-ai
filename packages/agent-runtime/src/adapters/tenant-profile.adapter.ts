import { storeRepository, tenantRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import type { Logger } from '@lingshu/shared';
import type { TenantProfilePort } from '../ports/extension-ports.js';

/**
 * H-10：基于真实 PG 查询企业静态画像与门店名称的 TenantProfilePort 实现，
 * 注入层 3 缓存稳定前缀（不混入任何动态时间/请求字段）。
 */
export function createPgTenantProfileAdapter(deps: {
  readonly db: LingShuDb;
  readonly logger: Logger;
}): TenantProfilePort {
  return {
    async getProfile(tenantId, storeId) {
      try {
        return await withTenantTransaction(deps.db, tenantId, async (tx) => {
          const [tenant, store] = await Promise.all([
            tenantRepository.findById(tx, tenantId),
            storeId ? storeRepository.findById(tx, tenantId, storeId) : Promise.resolve(null),
          ]);
          return {
            tenantId,
            ...(tenant?.name ? { tenantName: tenant.name } : {}),
            ...(tenant?.industry ? { industry: tenant.industry } : {}),
            ...(storeId ? { storeId } : {}),
            ...(store?.name ? { storeName: store.name } : {}),
          };
        });
      } catch (err) {
        deps.logger.warn(
          { err, tenantId, storeId },
          '查询租户/门店静态画像失败，已降级为仅注入 tenantId/storeId',
        );
        return { tenantId, ...(storeId ? { storeId } : {}) };
      }
    },
  };
}
