import {
  auditRepository,
  authRepository,
  storeRepository,
  tenantRepository,
  userRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type {
  KybStatus,
  StoreId,
  StoreStatus,
  TenantId,
  TenantStatus,
  UserId,
  UserRole,
  UserStatus,
} from '@lingshu/shared';
import type {
  AuthIdentityStore,
  AuthIdentityTenant,
  AuthIdentityUser,
} from '../../infra/session/auth-identity.js';
import type { AuthDataStorePort } from './domain/auth.types.js';

function toTenant(row: {
  id: string;
  name: string;
  industry: string;
  status: TenantStatus;
  kybStatus: KybStatus;
  isFrozen: boolean;
  frozenAt: Date | null;
  frozenReason: string | null;
  entitlementsSnapshot: Record<string, unknown>;
  createdAt: Date;
}): AuthIdentityTenant {
  return {
    id: row.id as TenantId,
    name: row.name,
    industry: row.industry,
    status: row.status,
    kybStatus: row.kybStatus,
    isFrozen: row.isFrozen,
    frozenAt: row.frozenAt,
    frozenReason: row.frozenReason,
    entitlementsSnapshot: row.entitlementsSnapshot ?? {},
    createdAt: row.createdAt,
  };
}

function toStore(row: {
  id: string;
  tenantId: string;
  name: string;
  city: string;
  address: string;
  status: StoreStatus;
  deletedAt: Date | null;
  createdAt: Date;
}): AuthIdentityStore {
  return {
    id: row.id as StoreId,
    tenantId: row.tenantId as TenantId,
    name: row.name,
    city: row.city,
    address: row.address,
    status: row.status,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
  };
}

function toUser(row: {
  id: string;
  tenantId: string;
  storeId: string | null;
  mobile: string;
  displayName: string;
  passwordHash: string;
  role: UserRole;
  status: UserStatus;
  createdAt: Date;
}): AuthIdentityUser {
  return {
    id: row.id as UserId,
    tenantId: row.tenantId as TenantId,
    storeId: (row.storeId as StoreId | null) ?? null,
    mobile: row.mobile,
    displayName: row.displayName,
    passwordHash: row.passwordHash,
    role: row.role,
    status: row.status,
    createdAt: row.createdAt,
  };
}

/** 生产/真库版 PG16 AuthDataStore（严格走 withTenantTransaction 与 withPlatformAdminTransaction） */
export function createPgAuthDataStore(db: LingShuDb): AuthDataStorePort {
  return {
    async findUserByMobile(mobile) {
      const res = await authRepository.findUserByMobile(db, mobile);
      if (!res) return null;
      return {
        user: toUser(res.user),
        tenant: res.tenant ? toTenant(res.tenant) : null,
        boundStore: res.boundStore ? toStore(res.boundStore) : null,
      };
    },

    async getUserAndTenant(tenantId, userId) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const res = await userRepository.findUserWithTenant(tx, tenantId, userId);
        if (!res) return null;
        return {
          user: toUser(res.user),
          tenant: res.tenant ? toTenant(res.tenant) : null,
          boundStore: res.boundStore ? toStore(res.boundStore) : null,
        };
      });
    },

    async listActiveStores(tenantId) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const rows = await storeRepository.listActiveByTenant(tx, tenantId);
        return rows.map(toStore);
      });
    },

    async updatePasswordHash(tenantId, userId, passwordHash) {
      await withTenantTransaction(db, tenantId, async (tx) => {
        await userRepository.updatePasswordHash(tx, tenantId, userId, passwordHash);
      });
    },

    async findUserByIdPlatform(userId) {
      return withPlatformAdminTransaction(db, async (tx) => {
        const row = await userRepository.findByIdPlatform(tx, userId);
        return row ? toUser(row) : null;
      });
    },

    async findTenantByIdPlatform(tenantId) {
      return withPlatformAdminTransaction(db, async (tx) => {
        const row = await tenantRepository.findById(tx, tenantId);
        return row ? { id: row.id as TenantId } : null;
      });
    },

    async listUserIdsByTenantPlatform(tenantId) {
      return withPlatformAdminTransaction(db, async (tx) => {
        const rows = await userRepository.listByTenant(tx, tenantId);
        return rows.map((u) => u.id as UserId);
      });
    },

    async appendAuditLogPlatform(entry) {
      await withPlatformAdminTransaction(db, async (tx) => {
        await auditRepository.append(tx, entry);
      });
    },

    async upsertPlatformAdmin(input) {
      const row = await authRepository.upsertPlatformAdmin(db, input);
      return toUser(row);
    },
  };
}
