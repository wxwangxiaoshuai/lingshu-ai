import type { ResolvedTenantQuota } from '@lingshu/billing';
import type { TenantId, TenantIndustry } from '@lingshu/shared';
export {
  createPgTenantEntitlementPort,
  type TenantEntitlementPort,
} from '@lingshu/core-domains/subscription';
import type {
  AuthIdentityStore,
  AuthIdentityTenant,
  AuthIdentityUser,
} from '../../infra/session/auth-identity.js';
import type { TenantStorePort } from './tenant.store.js';

export interface TenantQuotaSnapshot {
  readonly tenantName: string;
  readonly quota: ResolvedTenantQuota;
}

/** 跨模块只读查询与配额锁端口（供 store / team / platform-overview 单向读取，严禁跨表直查 tenants） */
export interface TenantQueryPort {
  getTenantQuota(tenantId: TenantId, tx?: unknown): Promise<TenantQuotaSnapshot>;
  getTenantQuotaForUpdate(tenantId: TenantId, tx?: unknown): Promise<TenantQuotaSnapshot>;
  countActiveTenants(): Promise<number>;
}

/** 租户注册初始化端口（供 auth 自助注册原子创建租户、总店与主理人账号） */
export interface TenantProvisioningPort {
  existsTenantByName(companyName: string): Promise<boolean>;
  provisionMerchantTenant(input: {
    mobile: string;
    passwordHash: string;
    companyName: string;
    displayName: string;
    industry: TenantIndustry;
    entitlementsSnapshot?: Record<string, unknown>;
  }): Promise<{
    tenant: AuthIdentityTenant;
    store: AuthIdentityStore;
    user: AuthIdentityUser;
  }>;
}

export function createTenantQueryPort(tenantStore: TenantStorePort): TenantQueryPort {
  return {
    getTenantQuota: (tenantId, tx) => tenantStore.readQuota(tenantId, false, tx),
    getTenantQuotaForUpdate: (tenantId, tx) => tenantStore.readQuota(tenantId, true, tx),
    countActiveTenants: () => tenantStore.countActiveTenants(),
  };
}

export function createTenantProvisioningPort(tenantStore: TenantStorePort): TenantProvisioningPort {
  return {
    existsTenantByName: (companyName) => tenantStore.existsTenantByName(companyName),
    provisionMerchantTenant: (input) => tenantStore.provisionMerchantTenant(input),
  };
}
