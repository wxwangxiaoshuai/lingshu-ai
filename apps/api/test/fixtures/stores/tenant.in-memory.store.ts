import { buildDefaultTrialEntitlementsSnapshot, resolveTenantQuota } from '@lingshu/billing';
import {
  AppError,
  IdFactory,
  type StoreStatus,
  type TenantStatus,
  type UserRole,
  type UserStatus,
} from '@lingshu/shared';
import type { InMemoryDatabaseState } from '../in-memory-db.js';
import type { TenantStorePort } from '../../../src/modules/../../src/modules/tenant/tenant.store.js';

/** 无 PG 单测用内存版 TenantStore（共享 InMemoryDatabaseState） */
export function createInMemoryTenantStore(state: InMemoryDatabaseState): TenantStorePort {
  return {
    async listTenantsFiltered(filter) {
      const kw = filter.keyword?.trim().toLowerCase() ?? '';
      const all = [...state.tenants.values()]
        .filter((t) => t.id !== 'tn_platform' && t.deletedAt === null)
        .filter((t) => {
          if (filter.status && t.status !== filter.status) return false;
          if (filter.isFrozen !== undefined && t.isFrozen !== filter.isFrozen) return false;
          if (filter.industry && t.industry !== filter.industry) return false;
          if (kw.length > 0) {
            const owner = [...state.users.values()].find(
              (u) => u.tenantId === t.id && u.role === 'tenant_owner',
            );
            const nameMatch = t.name.toLowerCase().includes(kw);
            const mobileMatch = owner ? owner.mobile.includes(kw) : false;
            if (!nameMatch && !mobileMatch) return false;
          }
          return true;
        })
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

      const start = Math.max(0, (filter.page - 1) * filter.pageSize);
      const paged = all.slice(start, start + filter.pageSize);

      const items = paged.map((t) => {
        const tenantStores = [...state.stores.values()].filter(
          (s) => s.tenantId === t.id && s.deletedAt === null,
        );
        const tenantUsers = [...state.users.values()].filter((u) => u.tenantId === t.id);
        const owner = tenantUsers.find((u) => u.role === 'tenant_owner');
        return {
          id: t.id,
          name: t.name,
          industry: t.industry,
          status: t.status,
          isFrozen: t.isFrozen,
          frozenAt: t.frozenAt,
          frozenReason: t.frozenReason,
          ownerMobile: owner?.mobile ?? null,
          quota: resolveTenantQuota(t.entitlementsSnapshot),
          storeCount: tenantStores.length,
          memberCount: tenantUsers.length,
          telecomBalanceMicros: 0,
          createdAt: t.createdAt,
        };
      });

      return { items, total: all.length };
    },

    async getTenantDetail(tenantId) {
      const tenant = state.tenants.get(tenantId);
      if (!tenant || tenant.id === 'tn_platform' || tenant.deletedAt !== null) {
        throw AppError.notFound('目标租户不存在');
      }
      const tenantStores = [...state.stores.values()]
        .filter((s) => s.tenantId === tenantId && s.deletedAt === null)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      const tenantUsers = [...state.users.values()]
        .filter((u) => u.tenantId === tenantId)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      const storeMap = new Map(tenantStores.map((s) => [s.id, s]));

      return {
        tenant: {
          id: tenant.id,
          name: tenant.name,
          industry: tenant.industry,
          status: tenant.status,
          isFrozen: tenant.isFrozen,
          frozenAt: tenant.frozenAt,
          frozenReason: tenant.frozenReason,
          createdAt: tenant.createdAt,
        },
        quota: resolveTenantQuota(tenant.entitlementsSnapshot),
        usage: {
          activeStoreCount: tenantStores.filter((s) => s.status === 'ACTIVE').length,
          totalStoreCount: tenantStores.length,
          activeSubAccountCount: tenantUsers.filter(
            (u) => u.status === 'ACTIVE' && (u.role === 'store_manager' || u.role === 'store_operator'),
          ).length,
          totalMemberCount: tenantUsers.length,
        },
        telecomMicros: 0,
        stores: tenantStores.map((s) => ({
          id: s.id,
          name: s.name,
          city: s.city,
          address: s.address,
          status: s.status,
          createdAt: s.createdAt,
        })),
        members: tenantUsers.map((u) => ({
          id: u.id,
          displayName: u.displayName,
          mobile: u.mobile,
          role: u.role,
          storeId: u.storeId,
          storeName: u.role === 'tenant_owner' ? '全部门店' : u.storeId ? storeMap.get(u.storeId)?.name ?? null : null,
          status: u.status,
          createdAt: u.createdAt,
        })),
      };
    },

    async freezeTenantWithAudit(input) {
      const tenant = state.tenants.get(input.tenantId);
      if (!tenant || tenant.deletedAt !== null) throw AppError.notFound('目标租户不存在');
      if (tenant.status === 'ARCHIVED') throw AppError.conflict('已归档租户不可执行风控冻结');
      if (tenant.isFrozen) throw AppError.conflict('该租户已处于风控冻结状态');

      const now = new Date();
      const beforeSnapshot = {
        status: tenant.status,
        isFrozen: tenant.isFrozen,
        frozenAt: tenant.frozenAt?.toISOString() ?? null,
        frozenReason: tenant.frozenReason,
      };
      tenant.isFrozen = true;
      tenant.frozenAt = now;
      tenant.frozenReason = input.reason;
      tenant.updatedAt = now;

      state.auditLogs.push({
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        action: 'tenant.freeze',
        targetType: 'tenant',
        targetId: input.tenantId,
        traceId: input.traceId,
        beforeSnapshot,
        afterSnapshot: {
          status: tenant.status,
          isFrozen: true,
          frozenAt: now.toISOString(),
          frozenReason: input.reason,
          reason: input.reason,
        },
        createdAt: now,
      });

      const userIds = [...state.users.values()].filter((u) => u.tenantId === input.tenantId).map((u) => u.id);
      return {
        tenant: {
          id: tenant.id,
          status: tenant.status,
          isFrozen: tenant.isFrozen,
          frozenAt: tenant.frozenAt,
          frozenReason: tenant.frozenReason,
        },
        userIds,
      };
    },

    async unfreezeTenantWithAudit(input) {
      const tenant = state.tenants.get(input.tenantId);
      if (!tenant || tenant.deletedAt !== null) throw AppError.notFound('目标租户不存在');
      if (tenant.status === 'ARCHIVED') throw AppError.conflict('已归档租户不可执行解冻操作');
      if (!tenant.isFrozen) throw AppError.conflict('该租户当前未处于风控冻结状态');

      const now = new Date();
      const beforeSnapshot = {
        status: tenant.status,
        isFrozen: tenant.isFrozen,
        frozenAt: tenant.frozenAt?.toISOString() ?? null,
        frozenReason: tenant.frozenReason,
      };
      tenant.isFrozen = false;
      tenant.frozenAt = null;
      tenant.frozenReason = null;
      tenant.updatedAt = now;

      state.auditLogs.push({
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        action: 'tenant.unfreeze',
        targetType: 'tenant',
        targetId: input.tenantId,
        traceId: input.traceId,
        beforeSnapshot,
        afterSnapshot: {
          status: tenant.status,
          isFrozen: false,
          frozenAt: null,
          frozenReason: null,
          reason: input.reason,
        },
        createdAt: now,
      });

      return {
        id: tenant.id,
        status: tenant.status,
        isFrozen: tenant.isFrozen,
        frozenAt: tenant.frozenAt,
        frozenReason: tenant.frozenReason,
      };
    },

    async countActiveTenants() {
      return [...state.tenants.values()].filter(
        (t) => t.id !== 'tn_platform' && t.deletedAt === null && t.status !== 'ARCHIVED',
      ).length;
    },

    async readQuota(tenantId) {
      const tenant = state.tenants.get(tenantId);
      if (!tenant || tenant.deletedAt !== null) throw AppError.notFound('企业租户不存在');
      return {
        tenantName: tenant.name,
        quota: resolveTenantQuota(tenant.entitlementsSnapshot),
      };
    },

    async existsTenantByName(companyName) {
      const normalized = companyName.trim().toLowerCase();
      if (!normalized) return false;
      return [...state.tenants.values()].some(
        (t) => t.deletedAt === null && t.name.trim().toLowerCase() === normalized,
      );
    },

    async provisionMerchantTenant(input) {
      if ([...state.users.values()].some((u) => u.mobile === input.mobile)) {
        throw AppError.conflict('该手机号已注册，请直接登录');
      }
      const normalizedCompanyName = input.companyName.trim();
      const dupName = [...state.tenants.values()].some(
        (t) => t.deletedAt === null && t.name.trim().toLowerCase() === normalizedCompanyName.toLowerCase(),
      );
      if (dupName) {
        throw AppError.conflict(
          '该企业名称已被注册，请更换企业名称或联系企业主理人邀请加入',
          'TENANT_NAME_CONFLICT',
        );
      }

      const now = new Date();
      const tenantId = IdFactory.tenant();
      const storeId = IdFactory.store();
      const userId = IdFactory.user();

      const tenantRec = {
        id: tenantId,
        name: normalizedCompanyName,
        industry: input.industry,
        status: 'UNVERIFIED' as TenantStatus,
        kybStatus: 'UNSUBMITTED' as const,
        isFrozen: false,
        frozenAt: null,
        frozenReason: null,
        entitlementsSnapshot: input.entitlementsSnapshot ?? buildDefaultTrialEntitlementsSnapshot(),
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      const storeRec = {
        id: storeId,
        tenantId,
        name: `${normalizedCompanyName}（总店）`,
        city: '',
        address: '',
        status: 'ACTIVE' as StoreStatus,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      const userRec = {
        id: userId,
        tenantId,
        storeId,
        mobile: input.mobile,
        displayName: input.displayName,
        passwordHash: input.passwordHash,
        role: 'tenant_owner' as UserRole,
        status: 'ACTIVE' as UserStatus,
        createdAt: now,
        updatedAt: now,
      };
      state.tenants.set(tenantId, tenantRec);
      state.stores.set(storeId, storeRec);
      state.users.set(userId, userRec);
      return { tenant: tenantRec, store: storeRec, user: userRec };
    },
  };
}
