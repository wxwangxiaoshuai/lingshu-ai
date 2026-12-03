import type { ResolvedTenantQuota } from '@lingshu/billing';
import type {
  MerchantSubRole,
  PlanCode,
  StoreId,
  StoreStatus,
  TeamInviteId,
  TeamInviteStatus,
  TeamJoinRequestId,
  TeamJoinRequestStatus,
  TenantId,
  UserId,
  UserRole,
  UserStatus,
} from '@lingshu/shared';

export interface TeamMemberEntity {
  readonly id: UserId;
  readonly tenantId: TenantId;
  readonly storeId: StoreId | null;
  readonly storeName: string | null;
  readonly storeStatus: StoreStatus | null;
  readonly mobile: string;
  readonly displayName: string;
  readonly role: UserRole;
  readonly status: UserStatus;
  readonly createdAt: Date;
}

export interface TeamInviteEntity {
  readonly id: TeamInviteId;
  readonly tenantId: TenantId;
  readonly storeId: StoreId;
  readonly storeName: string;
  readonly storeStatus: StoreStatus | null;
  readonly role: MerchantSubRole;
  readonly token: string;
  readonly persistedStatus: 'ACTIVE' | 'REVOKED';
  readonly expiresAt: Date;
  readonly createdBy: UserId;
  readonly revokedAt: Date | null;
  readonly requestCount: number;
  readonly createdAt: Date;
}

export interface TeamJoinRequestEntity {
  readonly id: TeamJoinRequestId;
  readonly tenantId: TenantId;
  readonly inviteId: TeamInviteId;
  readonly storeId: StoreId;
  readonly storeName: string;
  readonly role: MerchantSubRole;
  readonly mobile: string;
  readonly displayName: string;
  readonly status: TeamJoinRequestStatus;
  readonly rejectReason: string | null;
  readonly reviewedBy: UserId | null;
  readonly reviewedAt: Date | null;
  readonly createdUserId: UserId | null;
  readonly createdAt: Date;
}

export interface PublicInviteMeta {
  readonly tenantName: string;
  readonly storeName: string;
  readonly role: MerchantSubRole;
  readonly expiresAt: Date;
}

export interface TeamMembersFilter {
  readonly keyword?: string;
  readonly role?: UserRole;
  readonly status?: UserStatus;
  readonly storeId?: StoreId;
}

export interface TeamMemberDto {
  readonly id: UserId;
  readonly mobile: string;
  readonly displayName: string;
  readonly role: UserRole;
  readonly roleLabel: string;
  readonly storeId: StoreId | null;
  readonly storeName: string | null;
  readonly storeStatus: StoreStatus | null;
  readonly status: UserStatus;
  readonly createdAt: string;
}

export interface SubAccountQuotaSummaryDto {
  readonly activeCount: number;
  readonly maxSubAccounts: number;
  readonly planCode: PlanCode;
  readonly planName: string;
}

export interface TeamDataStorePort {
  listMembersWithQuota(
    tenantId: TenantId,
    filter: TeamMembersFilter,
  ): Promise<{
    items: readonly TeamMemberEntity[];
    quota: ResolvedTenantQuota;
    activeSubAccountCount: number;
    pendingJoinRequestCount: number;
  }>;
  createSubAccountAtomic(
    tenantId: TenantId,
    input: { mobile: string; displayName: string; role: MerchantSubRole; storeId: StoreId; passwordHash: string },
  ): Promise<{ member: TeamMemberEntity; tenantName: string }>;
  updateSubAccount(
    tenantId: TenantId,
    userId: UserId,
    input: { displayName?: string; role?: MerchantSubRole; storeId?: StoreId },
  ): Promise<{ member: TeamMemberEntity; shouldRevokeSessions: boolean }>;
  disableSubAccount(tenantId: TenantId, userId: UserId): Promise<TeamMemberEntity>;
  enableSubAccountAtomic(tenantId: TenantId, userId: UserId): Promise<TeamMemberEntity>;
  resetSubAccountPassword(tenantId: TenantId, userId: UserId, passwordHash: string): Promise<{ userId: UserId; mobile: string }>;
  listInvites(tenantId: TenantId): Promise<readonly TeamInviteEntity[]>;
  createInvite(
    tenantId: TenantId,
    input: { storeId: StoreId; role: MerchantSubRole; token: string; expiresAt: Date; createdBy: UserId },
  ): Promise<TeamInviteEntity>;
  revokeInvite(tenantId: TenantId, inviteId: TeamInviteId): Promise<TeamInviteEntity>;
  listJoinRequests(
    tenantId: TenantId,
    statusFilter: 'PENDING' | 'ALL',
  ): Promise<{ items: readonly TeamJoinRequestEntity[]; pendingCount: number }>;
  approveJoinRequestAtomic(
    tenantId: TenantId,
    input: { requestId: TeamJoinRequestId; reviewerUserId: UserId; overrideRole?: MerchantSubRole; overrideStoreId?: StoreId },
  ): Promise<{ member: TeamMemberEntity; tenantName: string; mobile: string; role: MerchantSubRole }>;
  rejectJoinRequest(
    tenantId: TenantId,
    input: { requestId: TeamJoinRequestId; reviewerUserId: UserId; rejectReason?: string },
  ): Promise<TeamJoinRequestEntity>;
  getPublicInviteByToken(token: string): Promise<PublicInviteMeta>;
  createPublicJoinRequest(input: {
    token: string;
    mobile: string;
    displayName: string;
    passwordHash: string;
  }): Promise<{ requestId: TeamJoinRequestId; status: 'PENDING' }>;
  countNonOwnerByStore(tenantId: TenantId, storeId: StoreId, tx?: unknown): Promise<number>;
  listNonOwnerIdsByStore(tenantId: TenantId, storeId: StoreId, tx?: unknown): Promise<UserId[]>;
  reassignOwnerStoreIfMatched(
    tenantId: TenantId,
    deletedStoreId: StoreId,
    nextStoreId: StoreId | null,
    tx?: unknown,
  ): Promise<void>;
  countStoreMembersMap(tenantId: TenantId, tx?: unknown): Promise<Map<StoreId, { active: number; total: number }>>;
}

export type TeamInviteComputedStatus = TeamInviteStatus;
