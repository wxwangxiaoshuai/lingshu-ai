import type { TenantTx } from '@lingshu/db';
import type { TenantId, TenantIndustry, TenantSubIndustry } from '@lingshu/shared';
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

/** 跨模块名称查询与门店生命周期事务锁端口（供 store / team / platform-overview 单向读取，严禁跨表直查 tenants） */
export interface TenantQueryPort {
  getTenantName(tenantId: TenantId, tx?: TenantTx): Promise<string>;
  lockTenantForStoreLifecycle(tenantId: TenantId, tx: TenantTx): Promise<void>;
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
    subIndustry?: TenantSubIndustry | null;
    entitlementsSnapshot?: Record<string, unknown>;
  }): Promise<{
    tenant: AuthIdentityTenant;
    store: AuthIdentityStore;
    user: AuthIdentityUser;
  }>;
}

export function createTenantQueryPort(tenantStore: TenantStorePort): TenantQueryPort {
  return {
    getTenantName: (tenantId, tx) => tenantStore.readTenantName(tenantId, false, tx),
    lockTenantForStoreLifecycle: async (tenantId, tx) => { await tenantStore.readTenantName(tenantId, true, tx); },
    countActiveTenants: () => tenantStore.countActiveTenants(),
  };
}

export function createTenantProvisioningPort(tenantStore: TenantStorePort): TenantProvisioningPort {
  return {
    existsTenantByName: (companyName) => tenantStore.existsTenantByName(companyName),
    provisionMerchantTenant: (input) => tenantStore.provisionMerchantTenant(input),
  };
}
