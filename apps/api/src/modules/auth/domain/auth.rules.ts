import { resolveTenantQuota } from '@lingshu/billing';
import { AppError, ROLE_PERMISSIONS, type StoreId } from '@lingshu/shared';
import {
  resolveOwnerActiveStoreId,
  type AuthIdentityStore,
  type AuthIdentityTenant,
  type AuthIdentityUser,
} from '../../../infra/session/auth-identity.js';
import { maskMobile } from '../../../infra/sms/sms.port.js';
import type { AdminSessionPayload, MerchantSessionPayload, StoreSummaryDto } from './auth.types.js';

function toStoreSummary(store: AuthIdentityStore): StoreSummaryDto {
  return {
    id: store.id,
    name: store.name,
    city: store.city,
    address: store.address,
    status: store.status,
  };
}

export function filterAccessibleStores(
  user: AuthIdentityUser,
  allActiveStores: readonly AuthIdentityStore[],
): StoreSummaryDto[] {
  if (user.role === 'tenant_owner') {
    return allActiveStores.map(toStoreSummary);
  }
  return allActiveStores.filter((s) => s.id === user.storeId).map(toStoreSummary);
}

export function assertBoundStoreActive(
  user: AuthIdentityUser,
  boundStore: AuthIdentityStore | null,
): void {
  if (user.role === 'tenant_owner') return;
  if (!boundStore || boundStore.deletedAt !== null || boundStore.status === 'FROZEN') {
    throw AppError.of({
      code: 'STORE_FROZEN',
      httpStatus: 403,
      message: '所属门店已冻结，请联系企业主理人处理。',
    });
  }
}

export function assertMerchantActive(
  user: AuthIdentityUser,
  tenant: AuthIdentityTenant | null,
  boundStore: AuthIdentityStore | null,
): AuthIdentityTenant {
  if (user.role === 'platform_admin') {
    throw AppError.forbidden('管理端账号请从管理控制台登录');
  }
  if (user.status === 'DISABLED') {
    throw AppError.accountDisabled('当前账号已停用，请联系管理员');
  }
  if (!tenant || tenant.status === 'ARCHIVED') {
    throw AppError.forbidden('当前企业账号已归档，无法登录');
  }
  assertBoundStoreActive(user, boundStore);
  return tenant;
}

export function buildMerchantPayload(
  user: AuthIdentityUser,
  tenant: AuthIdentityTenant,
  allActiveStores: readonly AuthIdentityStore[],
  currentStoreId?: StoreId,
): MerchantSessionPayload {
  const stores = filterAccessibleStores(user, allActiveStores);
  const resolvedStoreId =
    user.role === 'tenant_owner'
      ? resolveOwnerActiveStoreId(user, stores, currentStoreId)
      : currentStoreId ?? user.storeId ?? stores[0]?.id;
  const quota = resolveTenantQuota(tenant.entitlementsSnapshot);

  return {
    user: {
      id: user.id,
      mobile: maskMobile(user.mobile),
      displayName: user.displayName,
      role: user.role,
      storeId: user.storeId ?? undefined,
    },
    tenant: {
      id: tenant.id,
      name: tenant.name,
      industry: tenant.industry,
      status: tenant.status,
      isFrozen: tenant.isFrozen,
      frozenAt: tenant.frozenAt ? tenant.frozenAt.toISOString() : null,
      frozenReason: tenant.frozenReason,
      planCode: quota.planCode,
      planName: quota.planName,
    },
    stores,
    currentStoreId: resolvedStoreId,
    permissions: ROLE_PERMISSIONS[user.role],
  };
}

export function buildAdminPayload(user: AuthIdentityUser): AdminSessionPayload {
  return {
    user: {
      id: user.id,
      mobile: maskMobile(user.mobile),
      displayName: user.displayName,
      role: 'platform_admin',
    },
    tenantId: user.tenantId,
    permissions: ROLE_PERMISSIONS.platform_admin,
  };
}
