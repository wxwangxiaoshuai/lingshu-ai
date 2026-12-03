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

export interface AuthIdentityTenant {
  readonly id: TenantId;
  readonly name: string;
  readonly industry: string;
  readonly status: TenantStatus;
  readonly kybStatus: KybStatus;
  readonly isFrozen: boolean;
  readonly frozenAt: Date | null;
  readonly frozenReason: string | null;
  readonly entitlementsSnapshot: Record<string, unknown>;
  readonly createdAt: Date;
}

export interface AuthIdentityStore {
  readonly id: StoreId;
  readonly tenantId: TenantId;
  readonly name: string;
  readonly city: string;
  readonly address: string;
  readonly status: StoreStatus;
  readonly deletedAt: Date | null;
  readonly createdAt: Date;
}

export interface AuthIdentityUser {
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

export interface AuthIdentityLookup {
  readonly user: AuthIdentityUser;
  readonly tenant: AuthIdentityTenant | null;
  readonly boundStore: AuthIdentityStore | null;
}

/** 鉴权中间件（plugins/auth-guard）依赖的窄身份读取端口，解除对业务模块的反向依赖 */
export interface AuthIdentityPort {
  getUserAndTenant(tenantId: TenantId, userId: UserId): Promise<AuthIdentityLookup | null>;
  listActiveStores(tenantId: TenantId): Promise<AuthIdentityStore[]>;
  findUserByIdPlatform(userId: UserId): Promise<AuthIdentityUser | null>;
}

/** tenant_owner 解析活跃门店上下文，优先保留仍活跃的首选或绑定门店，否则回退首家营业门店 */
export function resolveOwnerActiveStoreId(
  user: Pick<AuthIdentityUser, 'storeId'>,
  activeStores: readonly { id: StoreId }[],
  preferredStoreId?: StoreId,
): StoreId | undefined {
  if (preferredStoreId && activeStores.some((s) => s.id === preferredStoreId)) {
    return preferredStoreId;
  }
  if (user.storeId && activeStores.some((s) => s.id === user.storeId)) {
    return user.storeId;
  }
  return activeStores[0]?.id;
}
