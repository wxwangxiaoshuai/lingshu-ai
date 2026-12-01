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

export interface AuthTenantEntity {
  readonly id: TenantId;
  readonly name: string;
  readonly industry: string;
  readonly status: TenantStatus;
  readonly createdAt: Date;
}

export interface AuthStoreEntity {
  readonly id: StoreId;
  readonly tenantId: TenantId;
  readonly name: string;
  readonly city: string;
  readonly address: string;
  readonly status: StoreStatus;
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

export interface AuthDataStorePort {
  findUserByMobile(mobile: string): Promise<{ user: AuthUserEntity; tenant: AuthTenantEntity | null } | null>;
  registerMerchantAtomic(input: {
    mobile: string;
    passwordHash: string;
    companyName: string;
    displayName: string;
    industry: TenantIndustry;
  }): Promise<{ tenant: AuthTenantEntity; store: AuthStoreEntity; user: AuthUserEntity }>;
  getUserAndTenant(tenantId: TenantId, userId: UserId): Promise<{ user: AuthUserEntity; tenant: AuthTenantEntity | null } | null>;
  listActiveStores(tenantId: TenantId): Promise<AuthStoreEntity[]>;
  createStore(
    tenantId: TenantId,
    input: { name: string; city?: string; address?: string },
  ): Promise<AuthStoreEntity>;
  updatePasswordHash(tenantId: TenantId, userId: UserId, passwordHash: string): Promise<void>;
  findUserByIdPlatform(userId: UserId): Promise<AuthUserEntity | null>;
  findTenantByIdPlatform(tenantId: TenantId): Promise<AuthTenantEntity | null>;
  listUserIdsByTenantPlatform(tenantId: TenantId): Promise<UserId[]>;
  listTenantsPagedPlatform(page: number, pageSize: number): Promise<{ items: AuthTenantEntity[]; total: number }>;
  countActiveTenantsPlatform(): Promise<number>;
  appendAuditLogPlatform(entry: AuditEntryRecord): Promise<void>;
  upsertPlatformAdmin(input: { mobile: string; displayName: string; passwordHash: string }): Promise<AuthUserEntity>;
}

function toTenant(row: {
  id: string;
  name: string;
  industry: string;
  status: TenantStatus;
  createdAt: Date;
}): AuthTenantEntity {
  return {
    id: row.id as TenantId,
    name: row.name,
    industry: row.industry,
    status: row.status,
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
  createdAt: Date;
}): AuthStoreEntity {
  return {
    id: row.id as StoreId,
    tenantId: row.tenantId as TenantId,
    name: row.name,
    city: row.city,
    address: row.address,
    status: row.status,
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
      };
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
        };
      });
    },

    async listActiveStores(tenantId) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const rows = await storeRepository.listActiveByTenant(tx);
        return rows.map(toStore);
      });
    },

    async createStore(tenantId, input) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const row = await storeRepository.create(tx, {
          id: IdFactory.store(),
          tenantId,
          name: input.name,
          city: input.city,
          address: input.address,
        });
        return toStore(row);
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

    async listTenantsPagedPlatform(page, pageSize) {
      return withPlatformAdminTransaction(db, async (tx) => {
        const res = await tenantRepository.listPaged(tx, page, pageSize);
        return {
          items: res.items.map(toTenant),
          total: res.total,
        };
      });
    },

    async countActiveTenantsPlatform() {
      return withPlatformAdminTransaction(db, async (tx) => tenantRepository.countActive(tx));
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
  readonly auditLogs: AuditEntryRecord[];
  seedTenant(tenant: AuthTenantEntity): void;
  seedStore(store: AuthStoreEntity): void;
  seedUser(user: AuthUserEntity): void;
  setTenantStatus(tenantId: TenantId, status: TenantStatus): void;
  setUserStatus(userId: UserId, status: UserStatus): void;
}

/** 无 PG 单元测试用内存版 AuthDataStore（模拟相同租户隔离与原子注册语义） */
export function createInMemoryAuthDataStore(): InMemoryAuthDataStore {
  const tenantMap = new Map<TenantId, AuthTenantEntity>();
  const storeMap = new Map<StoreId, AuthStoreEntity>();
  const userMap = new Map<UserId, AuthUserEntity>();
  const auditList: AuditEntryRecord[] = [];

  tenantMap.set('tn_platform' as TenantId, {
    id: 'tn_platform' as TenantId,
    name: '灵枢 AI 平台管理中心',
    industry: 'b2b_service',
    status: 'ACTIVE',
    createdAt: new Date(),
  });

  return {
    auditLogs: auditList,

    seedTenant(tenant) {
      tenantMap.set(tenant.id, tenant);
    },
    seedStore(store) {
      storeMap.set(store.id, store);
    },
    seedUser(user) {
      userMap.set(user.id, user);
    },
    setTenantStatus(tenantId, status) {
      const existing = tenantMap.get(tenantId);
      if (existing) tenantMap.set(tenantId, { ...existing, status });
    },
    setUserStatus(userId, status) {
      const existing = userMap.get(userId);
      if (existing) userMap.set(userId, { ...existing, status });
    },

    async findUserByMobile(mobile) {
      const user = [...userMap.values()].find((u) => u.mobile === mobile);
      if (!user) return null;
      return { user, tenant: tenantMap.get(user.tenantId) ?? null };
    },

    async registerMerchantAtomic(input) {
      const exists = [...userMap.values()].some((u) => u.mobile === input.mobile);
      if (exists) {
        throw AppError.conflict('该手机号已注册，请直接登录');
      }
      const now = new Date();
      const tenant: AuthTenantEntity = {
        id: IdFactory.tenant(),
        name: input.companyName,
        industry: input.industry,
        status: 'UNVERIFIED',
        createdAt: now,
      };
      const store: AuthStoreEntity = {
        id: IdFactory.store(),
        tenantId: tenant.id,
        name: `${input.companyName}（总店）`,
        city: '',
        address: '',
        status: 'ACTIVE',
        createdAt: now,
      };
      const user: AuthUserEntity = {
        id: IdFactory.user(),
        tenantId: tenant.id,
        storeId: store.id,
        mobile: input.mobile,
        displayName: input.displayName,
        passwordHash: input.passwordHash,
        role: 'tenant_owner',
        status: 'ACTIVE',
        createdAt: now,
      };
      tenantMap.set(tenant.id, tenant);
      storeMap.set(store.id, store);
      userMap.set(user.id, user);
      return { tenant, store, user };
    },

    async getUserAndTenant(tenantId, userId) {
      const user = userMap.get(userId);
      if (!user || user.tenantId !== tenantId) return null;
      return { user, tenant: tenantMap.get(tenantId) ?? null };
    },

    async listActiveStores(tenantId) {
      return [...storeMap.values()]
        .filter((s) => s.tenantId === tenantId && s.status === 'ACTIVE')
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    },

    async createStore(tenantId, input) {
      const store: AuthStoreEntity = {
        id: IdFactory.store(),
        tenantId,
        name: input.name,
        city: input.city ?? '',
        address: input.address ?? '',
        status: 'ACTIVE',
        createdAt: new Date(),
      };
      storeMap.set(store.id, store);
      return store;
    },

    async updatePasswordHash(tenantId, userId, passwordHash) {
      const user = userMap.get(userId);
      if (user && user.tenantId === tenantId) {
        userMap.set(userId, { ...user, passwordHash });
      }
    },

    async findUserByIdPlatform(userId) {
      return userMap.get(userId) ?? null;
    },

    async findTenantByIdPlatform(tenantId) {
      return tenantMap.get(tenantId) ?? null;
    },

    async listUserIdsByTenantPlatform(tenantId) {
      return [...userMap.values()].filter((u) => u.tenantId === tenantId).map((u) => u.id);
    },

    async listTenantsPagedPlatform(page, pageSize) {
      const all = [...tenantMap.values()]
        .filter((t) => t.id !== 'tn_platform')
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      const start = Math.max(0, (page - 1) * pageSize);
      return { items: all.slice(start, start + pageSize), total: all.length };
    },

    async countActiveTenantsPlatform() {
      return [...tenantMap.values()].filter((t) => t.id !== 'tn_platform' && t.status !== 'ARCHIVED').length;
    },

    async appendAuditLogPlatform(entry) {
      auditList.push(entry);
    },

    async upsertPlatformAdmin(input) {
      const existing = [...userMap.values()].find((u) => u.mobile === input.mobile);
      const user: AuthUserEntity = {
        id: existing?.id ?? IdFactory.user(),
        tenantId: 'tn_platform' as TenantId,
        storeId: null,
        mobile: input.mobile,
        displayName: input.displayName,
        passwordHash: input.passwordHash,
        role: 'platform_admin',
        status: 'ACTIVE',
        createdAt: existing?.createdAt ?? new Date(),
      };
      userMap.set(user.id, user);
      return user;
    },
  };
}
