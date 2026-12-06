import {
  compliancePlatformRepository,
  type ListPlatformDictionariesQuery,
  type ListWordEntriesQuery,
} from './compliance-platform.repository.js';
import { complianceTenantRepository } from './compliance-tenant.repository.js';

export type { ListPlatformDictionariesQuery, ListWordEntriesQuery };
export { compliancePlatformRepository, complianceTenantRepository };

/** 合规词库与策略统一仓储门面（组合平台域与租户域仓储，保持单文件低复杂度） */
export const complianceRepository = {
  ...compliancePlatformRepository,
  ...complianceTenantRepository,
};
