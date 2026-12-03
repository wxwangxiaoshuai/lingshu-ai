import { IdFactory, type TenantId, type UserRole, type UserStatus } from '@lingshu/shared';
import {
  createInMemoryDatabaseState,
  type InMemoryDatabaseState,
} from '../in-memory-db.js';
import type { AuthDataStorePort } from '../../../src/modules/../../src/modules/auth/domain/auth.types.js';

export interface InMemoryAuthDataStore extends AuthDataStorePort {
  readonly state: InMemoryDatabaseState;
  readonly auditLogs: InMemoryDatabaseState['auditLogs'];
}

/** 无 PG 单元测试用内存版 AuthDataStore（共享同一份 InMemoryDatabaseState） */
export function createInMemoryAuthDataStore(
  state: InMemoryDatabaseState = createInMemoryDatabaseState(),
): InMemoryAuthDataStore {
  return {
    state,
    auditLogs: state.auditLogs,

    async findUserByMobile(mobile) {
      const user = [...state.users.values()].find((u) => u.mobile === mobile);
      if (!user) return null;
      const tenant = state.tenants.get(user.tenantId) ?? null;
      const boundStore = user.storeId ? state.stores.get(user.storeId) ?? null : null;
      return {
        user: { ...user },
        tenant: tenant && tenant.deletedAt === null ? { ...tenant } : null,
        boundStore: boundStore ? { ...boundStore } : null,
      };
    },

    async getUserAndTenant(tenantId, userId) {
      const user = state.users.get(userId);
      if (!user || user.tenantId !== tenantId) return null;
      const tenant = state.tenants.get(tenantId) ?? null;
      const boundStore = user.storeId ? state.stores.get(user.storeId) ?? null : null;
      return {
        user: { ...user },
        tenant: tenant && tenant.deletedAt === null ? { ...tenant } : null,
        boundStore: boundStore ? { ...boundStore } : null,
      };
    },

    async listActiveStores(tenantId) {
      return [...state.stores.values()]
        .filter((s) => s.tenantId === tenantId && s.deletedAt === null && s.status === 'ACTIVE')
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((s) => ({ ...s }));
    },

    async updatePasswordHash(tenantId, userId, passwordHash) {
      const user = state.users.get(userId);
      if (user && user.tenantId === tenantId) {
        user.passwordHash = passwordHash;
        user.updatedAt = new Date();
      }
    },

    async findUserByIdPlatform(userId) {
      const u = state.users.get(userId);
      return u ? { ...u } : null;
    },

    async findTenantByIdPlatform(tenantId) {
      const t = state.tenants.get(tenantId);
      return t && t.deletedAt === null ? { id: t.id } : null;
    },

    async listUserIdsByTenantPlatform(tenantId) {
      return [...state.users.values()].filter((u) => u.tenantId === tenantId).map((u) => u.id);
    },

    async appendAuditLogPlatform(entry) {
      state.auditLogs.push({ ...entry, createdAt: new Date() });
    },

    async upsertPlatformAdmin(input) {
      const now = new Date();
      const existing = [...state.users.values()].find((u) => u.mobile === input.mobile);
      const userRec = {
        id: existing?.id ?? IdFactory.user(),
        tenantId: 'tn_platform' as TenantId,
        storeId: null,
        mobile: input.mobile,
        displayName: input.displayName,
        passwordHash: input.passwordHash,
        role: 'platform_admin' as UserRole,
        status: 'ACTIVE' as UserStatus,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      state.users.set(userRec.id, userRec);
      return { ...userRec };
    },
  };
}
