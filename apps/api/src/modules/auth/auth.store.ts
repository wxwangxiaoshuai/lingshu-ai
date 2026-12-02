import { buildDefaultTrialEntitlementsSnapshot } from '@lingshu/billing';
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
import {
  AppError,
  IdFactory,
  type StoreId,
  type StoreStatus,
  type TenantId,
  type TenantIndustry,
  type TenantStatus,
  type TraceId,
  type UserId,
  type UserRole,
  type UserStatus,
} from '@lingshu/shared';
import {
  createInMemoryDatabaseState,
  type InMemoryDatabaseState,
} from '../../infra/in-memory-db.js';

export interface AuthTenantEntity {
  readonly id: TenantId;
  readonly name: string;
  readonly industry: string;
  readonly status: TenantStatus;
  readonly isFrozen: boolean;
  readonly frozenAt: Date | null;
  readonly frozenReason: string | null;
  readonly entitlementsSnapshot: Record<string, unknown>;
  readonly createdAt: Date;
}

export interface AuthStoreEntity {
  readonly id: StoreId;
  readonly tenantId: TenantId;
  readonly name: string;
  readonly city: string;
  readonly address: string;
  readonly status: StoreStatus;
  readonly deletedAt: Date | null;
  readonly createdAt: Date;
}

export interface AuthUserEntity {
  readonly id: UserId;
  readonly tenantId: TenantId;
  readonly storeId: StoreId | null;
  readonly mobile: string;
  readonly displayName: string;
  readonly passwordHash: string;
  readonly role: UserRole;
  readonly status: UserStatus;
  readonly createdAt: Date;
}

export interface AuditEntryRecord {
  readonly tenantId: TenantId;
  readonly actorUserId: UserId;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly traceId: TraceId;
  readonly beforeSnapshot?: Record<string, unknown>;
  readonly afterSnapshot?: Record<string, unknown>;
}

export interface AuthIdentityLookup {
  readonly user: AuthUserEntity;
  readonly tenant: AuthTenantEntity | null;
  readonly boundStore: AuthStoreEntity | null;
}

export interface AuthDataStorePort {
  findUserByMobile(mobile: string): Promise<AuthIdentityLookup | null>;
  existsTenantByName(companyName: string): Promise<boolean>;
  registerMerchantAtomic(input: {
    mobile: string;
    passwordHash: string;
    companyName: string;
    displayName: string;
    industry: TenantIndustry;
    entitlementsSnapshot?: Record<string, unknown>;
  }): Promise<{ tenant: AuthTenantEntity; store: AuthStoreEntity; user: AuthUserEntity }>;
  getUserAndTenant(tenantId: TenantId, userId: UserId): Promise<AuthIdentityLookup | null>;
  listActiveStores(tenantId: TenantId): Promise<AuthStoreEntity[]>;
  updatePasswordHash(tenantId: TenantId, userId: UserId, passwordHash: string): Promise<void>;
  findUserByIdPlatform(userId: UserId): Promise<AuthUserEntity | null>;
  findTenantByIdPlatform(tenantId: TenantId): Promise<AuthTenantEntity | null>;
  listUserIdsByTenantPlatform(tenantId: TenantId): Promise<UserId[]>;
  appendAuditLogPlatform(entry: AuditEntryRecord): Promise<void>;
  upsertPlatformAdmin(input: { mobile: string; displayName: string; passwordHash: string }): Promise<AuthUserEntity>;
}

function toTenant(row: {
  id: string;
  name: string;
  industry: string;
  status: TenantStatus;
  isFrozen: boolean;
  frozenAt: Date | null;
  frozenReason: string | null;
  entitlementsSnapshot: Record<string, unknown>;
  createdAt: Date;
}): AuthTenantEntity {
  return {
    id: row.id as TenantId,
    name: row.name,
    industry: row.industry,
    status: row.status,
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
}): AuthStoreEntity {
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
}): AuthUserEntity {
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

    async existsTenantByName(companyName) {
      return authRepository.existsTenantByName(db, companyName);
    },

    async registerMerchantAtomic(input) {
      const res = await authRepository.registerMerchantAtomic(db, input);
      return {
        tenant: toTenant(res.tenant),
        store: toStore(res.store),
        user: toUser(res.user),
      };
    },

    async getUserAndTenant(tenantId, userId) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const res = await userRepository.findUserWithTenant(tx, userId);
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
        const rows = await storeRepository.listActiveByTenant(tx);
        return rows.map(toStore);
      });
    },

    async updatePasswordHash(tenantId, userId, passwordHash) {
      await withTenantTransaction(db, tenantId, async (tx) => {
        await userRepository.updatePasswordHash(tx, userId, passwordHash);
      });
    },

    async findUserByIdPlatform(userId) {
      return withPlatformAdminTransaction(db, async (tx) => {
        const row = await userRepository.findById(tx, userId);
        return row ? toUser(row) : null;
      });
    },

    async findTenantByIdPlatform(tenantId) {
      return withPlatformAdminTransaction(db, async (tx) => {
        const row = await tenantRepository.findById(tx, tenantId);
        return row ? toTenant(row) : null;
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

export interface InMemoryAuthDataStore extends AuthDataStorePort {
  readonly state: InMemoryDatabaseState;
  readonly auditLogs: InMemoryDatabaseState['auditLogs'];
  seedTenant(tenant: Partial<AuthTenantEntity> & { id: TenantId; name: string; industry: string; status: TenantStatus }): void;
  seedStore(store: Partial<AuthStoreEntity> & { id: StoreId; tenantId: TenantId; name: string }): void;
  seedUser(user: AuthUserEntity): void;
  setTenantStatus(tenantId: TenantId, status: TenantStatus): void;
  setTenantEntitlements(tenantId: TenantId, snapshot: Record<string, unknown>): void;
  setUserStatus(userId: UserId, status: UserStatus): void;
}

/** 无 PG 单元测试用内存版 AuthDataStore（共享同一份 InMemoryDatabaseState） */
export function createInMemoryAuthDataStore(
  state: InMemoryDatabaseState = createInMemoryDatabaseState(),
): InMemoryAuthDataStore {
  return {
    state,
    auditLogs: state.auditLogs,

    seedTenant(tenant) {
      const now = tenant.createdAt ?? new Date();
      state.tenants.set(tenant.id, {
        id: tenant.id,
        name: tenant.name,
        industry: tenant.industry,
        status: tenant.status,
        isFrozen: tenant.isFrozen ?? false,
        frozenAt: tenant.frozenAt ?? null,
        frozenReason: tenant.frozenReason ?? null,
        entitlementsSnapshot: tenant.entitlementsSnapshot ?? {},
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      });
    },
    seedStore(store) {
      const now = store.createdAt ?? new Date();
      state.stores.set(store.id, {
        id: store.id,
        tenantId: store.tenantId,
        name: store.name,
        city: store.city ?? '',
        address: store.address ?? '',
        status: store.status ?? 'ACTIVE',
        deletedAt: store.deletedAt ?? null,
        createdAt: now,
        updatedAt: now,
      });
    },
    seedUser(user) {
      state.users.set(user.id, {
        ...user,
        updatedAt: user.createdAt,
      });
    },
    setTenantStatus(tenantId, status) {
      const existing = state.tenants.get(tenantId);
      if (existing) {
        existing.status = status;
        existing.updatedAt = new Date();
      }
    },
    setTenantEntitlements(tenantId, snapshot) {
      const existing = state.tenants.get(tenantId);
      if (existing) {
        existing.entitlementsSnapshot = snapshot;
        existing.updatedAt = new Date();
      }
    },
    setUserStatus(userId, status) {
      const existing = state.users.get(userId);
      if (existing) {
        existing.status = status;
        existing.updatedAt = new Date();
      }
    },

    async findUserByMobile(mobile) {
      const user = [...state.users.values()].find((u) => u.mobile === mobile);
      if (!user) return null;
      const tenant = state.tenants.get(user.tenantId) ?? null;
      const boundStore = user.storeId ? state.stores.get(user.storeId) ?? null : null;
      return {
        user: toUser(user),
        tenant: tenant && tenant.deletedAt === null ? toTenant(tenant) : null,
        boundStore: boundStore ? toStore(boundStore) : null,
      };
    },

    async existsTenantByName(companyName) {
      const normalized = companyName.trim().toLowerCase();
      if (!normalized) return false;
      return [...state.tenants.values()].some(
        (t) => t.deletedAt === null && t.name.trim().toLowerCase() === normalized,
      );
    },

    async registerMerchantAtomic(input) {
      const exists = [...state.users.values()].some((u) => u.mobile === input.mobile);
      if (exists) {
        throw AppError.conflict('该手机号已注册，请直接登录');
      }
      const normalizedCompanyName = input.companyName.trim();
      const companyExists = [...state.tenants.values()].some(
        (t) => t.deletedAt === null && t.name.trim().toLowerCase() === normalizedCompanyName.toLowerCase(),
      );
      if (companyExists) {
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
      return {
        tenant: toTenant(tenantRec),
        store: toStore(storeRec),
        user: toUser(userRec),
      };
    },

    async getUserAndTenant(tenantId, userId) {
      const user = state.users.get(userId);
      if (!user || user.tenantId !== tenantId) return null;
      const tenant = state.tenants.get(tenantId) ?? null;
      const boundStore = user.storeId ? state.stores.get(user.storeId) ?? null : null;
      return {
        user: toUser(user),
        tenant: tenant && tenant.deletedAt === null ? toTenant(tenant) : null,
        boundStore: boundStore ? toStore(boundStore) : null,
      };
    },

    async listActiveStores(tenantId) {
      return [...state.stores.values()]
        .filter((s) => s.tenantId === tenantId && s.deletedAt === null && s.status === 'ACTIVE')
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map(toStore);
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
      return u ? toUser(u) : null;
    },

    async findTenantByIdPlatform(tenantId) {
      const t = state.tenants.get(tenantId);
      return t && t.deletedAt === null ? toTenant(t) : null;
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
      return toUser(userRec);
    },
  };
}
