import type {
  PermissionCode,
  PlanCode,
  StoreId,
  StoreStatus,
  TenantId,
  TenantStatus,
  TraceId,
  UserId,
  UserRole,
} from '@lingshu/shared';
import type {
  AuthIdentityLookup,
  AuthIdentityPort,
  AuthIdentityStore,
  AuthIdentityUser,
} from '../../../infra/session/auth-identity.js';

export interface StoreSummaryDto {
  readonly id: StoreId;
  readonly name: string;
  readonly city: string;
  readonly address: string;
  readonly status: StoreStatus;
}

export interface MerchantSessionPayload {
  readonly user: {
    readonly id: UserId;
    readonly mobile: string;
    readonly displayName: string;
    readonly role: UserRole;
    readonly storeId?: StoreId;
  };
  readonly tenant: {
    readonly id: TenantId;
    readonly name: string;
    readonly industry: string;
    readonly status: TenantStatus;
    readonly isFrozen: boolean;
    readonly frozenAt: string | null;
    readonly frozenReason: string | null;
    readonly planCode: PlanCode;
    readonly planName: string;
  };
  readonly stores: readonly StoreSummaryDto[];
  readonly currentStoreId?: StoreId;
  readonly permissions: readonly PermissionCode[];
}

export interface AdminSessionPayload {
  readonly user: {
    readonly id: UserId;
    readonly mobile: string;
    readonly displayName: string;
    readonly role: 'platform_admin';
  };
  readonly tenantId: TenantId;
  readonly permissions: readonly PermissionCode[];
}

export interface AuditEntryRecord {
  readonly tenantId: TenantId;
  readonly actorUserId: UserId;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly traceId: TraceId;
  readonly clientIp?: string | null;
  readonly beforeSnapshot?: Record<string, unknown>;
  readonly afterSnapshot?: Record<string, unknown>;
}

export interface AuthDataStorePort extends AuthIdentityPort {
  findUserByMobile(mobile: string): Promise<AuthIdentityLookup | null>;
  updatePasswordHash(tenantId: TenantId, userId: UserId, passwordHash: string): Promise<void>;
  findTenantByIdPlatform(tenantId: TenantId): Promise<{ id: TenantId } | null>;
  listUserIdsByTenantPlatform(tenantId: TenantId): Promise<UserId[]>;
  appendAuditLogPlatform(entry: AuditEntryRecord): Promise<void>;
  upsertPlatformAdmin(input: { mobile: string; displayName: string; passwordHash: string }): Promise<AuthIdentityUser>;
}
