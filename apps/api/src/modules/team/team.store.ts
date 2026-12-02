import { resolveTenantQuota, type ResolvedTenantQuota } from '@lingshu/billing';
import {
  storeRepository,
  teamInviteRepository,
  tenantRepository,
  userRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  IdFactory,
  type MerchantSubRole,
  type StoreId,
  type StoreStatus,
  type TeamInviteId,
  type TeamJoinRequestId,
  type TeamJoinRequestStatus,
  type TenantId,
  type UserId,
  type UserRole,
  type UserStatus,
} from '@lingshu/shared';
import type { InMemoryDatabaseState } from '../../infra/in-memory-db.js';

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { code?: unknown; cause?: { code?: unknown } };
  return record.code === '23505' || record.cause?.code === '23505';
}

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
    input: {
      mobile: string;
      displayName: string;
      role: MerchantSubRole;
      storeId: StoreId;
      passwordHash: string;
    },
  ): Promise<{ member: TeamMemberEntity; tenantName: string }>;
  updateSubAccount(
    tenantId: TenantId,
    userId: UserId,
    input: { displayName?: string; role?: MerchantSubRole; storeId?: StoreId },
  ): Promise<{ member: TeamMemberEntity; shouldRevokeSessions: boolean }>;
  disableSubAccount(tenantId: TenantId, userId: UserId): Promise<TeamMemberEntity>;
  enableSubAccountAtomic(tenantId: TenantId, userId: UserId): Promise<TeamMemberEntity>;
  resetSubAccountPassword(
    tenantId: TenantId,
    userId: UserId,
    passwordHash: string,
  ): Promise<{ userId: UserId; mobile: string }>;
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
    input: {
      requestId: TeamJoinRequestId;
      reviewerUserId: UserId;
      overrideRole?: MerchantSubRole;
      overrideStoreId?: StoreId;
    },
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
}

const COPY_MOBILE_CONFLICT = '该手机号已注册，暂不支持重复加入，请联系企业主理人或平台客服处理。';
const COPY_INVITE_INVALID = '邀请链接已失效，请联系企业主理人重新获取';

function applyMemberFilter(
  list: readonly TeamMemberEntity[],
  filter: TeamMembersFilter,
): TeamMemberEntity[] {
  return list.filter((m) => {
    if (filter.role && m.role !== filter.role) return false;
    if (filter.status && m.status !== filter.status) return false;
    if (filter.storeId && m.storeId !== filter.storeId) return false;
    if (filter.keyword && filter.keyword.trim().length > 0) {
      const kw = filter.keyword.trim().toLowerCase();
      if (!m.displayName.toLowerCase().includes(kw) && !m.mobile.includes(kw)) {
        return false;
      }
    }
    return true;
  });
}

export function createPgTeamDataStore(db: LingShuDb): TeamDataStorePort {
  return {
    async listMembersWithQuota(tenantId, filter) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const [tenant, storeRows, userRows, pendingJoinRequestCount] = await Promise.all([
          tenantRepository.findById(tx, tenantId),
          storeRepository.listByTenant(tx),
          userRepository.listByTenant(tx),
          teamInviteRepository.countPendingJoinRequests(tx),
        ]);
        const quota = resolveTenantQuota(tenant?.entitlementsSnapshot);
        const storeMap = new Map(storeRows.map((s) => [s.id, s]));

        const allMembers: TeamMemberEntity[] = userRows.map((u) => {
          const st = u.storeId ? storeMap.get(u.storeId) ?? null : null;
          return {
            id: u.id as UserId,
            tenantId: u.tenantId as TenantId,
            storeId: (u.storeId as StoreId | null) ?? null,
            storeName: st?.name ?? null,
            storeStatus: st?.status ?? null,
            mobile: u.mobile,
            displayName: u.displayName,
            role: u.role,
            status: u.status,
            createdAt: u.createdAt,
          };
        });

        const activeSubAccountCount = allMembers.filter(
          (u) => u.status === 'ACTIVE' && (u.role === 'store_manager' || u.role === 'store_operator'),
        ).length;

        return {
          items: applyMemberFilter(allMembers, filter),
          quota,
          activeSubAccountCount,
          pendingJoinRequestCount,
        };
      });
    },

    async createSubAccountAtomic(tenantId, input) {
      try {
        return await withTenantTransaction(db, tenantId, async (tx) => {
          const tenant = await tenantRepository.findByIdForUpdate(tx, tenantId);
          if (!tenant) throw AppError.notFound('企业租户不存在');
          const quota = resolveTenantQuota(tenant.entitlementsSnapshot);

          const store = await storeRepository.findById(tx, input.storeId);
          if (!store || store.status !== 'ACTIVE') {
            throw AppError.validation({ storeId: ['请选择本企业下营业中的门店'] });
          }

          const activeSubCount = await userRepository.countActiveSubAccounts(tx);
          if (activeSubCount >= quota.maxSubAccounts) {
            throw AppError.quotaExceeded({
              resource: 'sub_accounts',
              current: activeSubCount,
              limit: quota.maxSubAccounts,
              planCode: quota.planCode,
              message: `当前套餐最多支持 ${quota.maxSubAccounts} 名启用中子账号，请升级套餐或增购子账号配额。`,
            });
          }

          const created = await userRepository.createSubAccount(tx, {
            id: IdFactory.user(),
            tenantId,
            storeId: input.storeId,
            mobile: input.mobile,
            displayName: input.displayName,
            passwordHash: input.passwordHash,
            role: input.role,
          });

          return {
            tenantName: tenant.name,
            member: {
              id: created.id as UserId,
              tenantId: created.tenantId as TenantId,
              storeId: created.storeId as StoreId,
              storeName: store.name,
              storeStatus: store.status,
              mobile: created.mobile,
              displayName: created.displayName,
              role: created.role,
              status: created.status,
              createdAt: created.createdAt,
            },
          };
        });
      } catch (err) {
        if (err instanceof AppError) throw err;
        if (isPgUniqueViolation(err)) {
          throw AppError.conflict(COPY_MOBILE_CONFLICT);
        }
        throw err;
      }
    },

    async updateSubAccount(tenantId, userId, input) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const existing = await userRepository.findById(tx, userId);
        if (!existing) throw AppError.notFound('目标成员不存在');
        if (existing.role === 'tenant_owner' || existing.role === 'platform_admin') {
          throw AppError.forbidden('不可修改企业主理人账号');
        }

        let targetStoreName: string | null = null;
        let targetStoreStatus: StoreStatus | null = null;
        if (input.storeId) {
          const st = await storeRepository.findById(tx, input.storeId);
          if (!st || st.status !== 'ACTIVE') {
            throw AppError.validation({ storeId: ['请选择本企业下营业中的门店'] });
          }
          targetStoreName = st.name;
          targetStoreStatus = st.status;
        } else if (existing.storeId) {
          const st = await storeRepository.findById(tx, existing.storeId as StoreId);
          targetStoreName = st?.name ?? null;
          targetStoreStatus = st?.status ?? null;
        }

        const roleChanged = input.role !== undefined && input.role !== existing.role;
        const storeChanged = input.storeId !== undefined && input.storeId !== existing.storeId;

        const updated = await userRepository.updateSubAccount(tx, userId, input);
        const row = updated ?? existing;
        return {
          shouldRevokeSessions: roleChanged || storeChanged,
          member: {
            id: row.id as UserId,
            tenantId: row.tenantId as TenantId,
            storeId: (row.storeId as StoreId | null) ?? null,
            storeName: targetStoreName,
            storeStatus: targetStoreStatus,
            mobile: row.mobile,
            displayName: row.displayName,
            role: row.role,
            status: row.status,
            createdAt: row.createdAt,
          },
        };
      });
    },

    async disableSubAccount(tenantId, userId) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const existing = await userRepository.findById(tx, userId);
        if (!existing) throw AppError.notFound('目标成员不存在');
        if (existing.role === 'tenant_owner' || existing.role === 'platform_admin') {
          throw AppError.forbidden('不可停用企业主理人账号');
        }
        const updated = (await userRepository.updateStatus(tx, userId, 'DISABLED')) ?? existing;
        const st = updated.storeId ? await storeRepository.findById(tx, updated.storeId as StoreId) : null;
        return {
          id: updated.id as UserId,
          tenantId: updated.tenantId as TenantId,
          storeId: (updated.storeId as StoreId | null) ?? null,
          storeName: st?.name ?? null,
          storeStatus: st?.status ?? null,
          mobile: updated.mobile,
          displayName: updated.displayName,
          role: updated.role,
          status: updated.status,
          createdAt: updated.createdAt,
        };
      });
    },

    async enableSubAccountAtomic(tenantId, userId) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const tenant = await tenantRepository.findByIdForUpdate(tx, tenantId);
        if (!tenant) throw AppError.notFound('企业租户不存在');
        const existing = await userRepository.findById(tx, userId);
        if (!existing) throw AppError.notFound('目标成员不存在');
        if (existing.role === 'tenant_owner' || existing.role === 'platform_admin') {
          throw AppError.forbidden('不可操作企业主理人账号');
        }

        const st = existing.storeId ? await storeRepository.findById(tx, existing.storeId as StoreId) : null;
        if (!st || st.status !== 'ACTIVE') {
          throw AppError.conflict('该成员所属门店已冻结，请先编辑将其调整至营业中门店后再启用');
        }

        if (existing.status === 'ACTIVE') {
          return {
            id: existing.id as UserId,
            tenantId: existing.tenantId as TenantId,
            storeId: (existing.storeId as StoreId | null) ?? null,
            storeName: st.name,
            storeStatus: st.status,
            mobile: existing.mobile,
            displayName: existing.displayName,
            role: existing.role,
            status: existing.status,
            createdAt: existing.createdAt,
          };
        }

        const quota = resolveTenantQuota(tenant.entitlementsSnapshot);
        const activeSubCount = await userRepository.countActiveSubAccounts(tx);
        if (activeSubCount >= quota.maxSubAccounts) {
          throw AppError.quotaExceeded({
            resource: 'sub_accounts',
            current: activeSubCount,
            limit: quota.maxSubAccounts,
            planCode: quota.planCode,
            message: `当前套餐最多支持 ${quota.maxSubAccounts} 名启用中子账号，请升级套餐或增购子账号配额。`,
          });
        }

        const updated = (await userRepository.updateStatus(tx, userId, 'ACTIVE')) ?? existing;
        return {
          id: updated.id as UserId,
          tenantId: updated.tenantId as TenantId,
          storeId: (updated.storeId as StoreId | null) ?? null,
          storeName: st.name,
          storeStatus: st.status,
          mobile: updated.mobile,
          displayName: updated.displayName,
          role: updated.role,
          status: updated.status,
          createdAt: updated.createdAt,
        };
      });
    },

    async resetSubAccountPassword(tenantId, userId, passwordHash) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const existing = await userRepository.findById(tx, userId);
        if (!existing) throw AppError.notFound('目标成员不存在');
        if (existing.role === 'tenant_owner' || existing.role === 'platform_admin') {
          throw AppError.forbidden('不可重置企业主理人密码');
        }
        await userRepository.updatePasswordHash(tx, userId, passwordHash);
        return { userId: existing.id as UserId, mobile: existing.mobile };
      });
    },

    async listInvites(tenantId) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const [inviteRows, storeRows] = await Promise.all([
          teamInviteRepository.listInvitesByTenant(tx),
          storeRepository.listByTenant(tx),
        ]);
        const storeMap = new Map(storeRows.map((s) => [s.id, s]));
        return inviteRows.map(({ invite, requestCount }) => {
          const st = storeMap.get(invite.storeId);
          return {
            id: invite.id as TeamInviteId,
            tenantId: invite.tenantId as TenantId,
            storeId: invite.storeId as StoreId,
            storeName: st?.name ?? '已删除门店',
            storeStatus: st?.status ?? null,
            role: invite.role,
            token: invite.token,
            persistedStatus: invite.status,
            expiresAt: invite.expiresAt,
            createdBy: invite.createdBy as UserId,
            revokedAt: invite.revokedAt,
            requestCount,
            createdAt: invite.createdAt,
          };
        });
      });
    },

    async createInvite(tenantId, input) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const st = await storeRepository.findById(tx, input.storeId);
        if (!st || st.status !== 'ACTIVE') {
          throw AppError.validation({ storeId: ['请选择本企业下营业中的门店'] });
        }
        const created = await teamInviteRepository.createInvite(tx, {
          id: IdFactory.teamInvite(),
          tenantId,
          storeId: input.storeId,
          role: input.role,
          token: input.token,
          expiresAt: input.expiresAt,
          createdBy: input.createdBy,
        });
        return {
          id: created.id as TeamInviteId,
          tenantId: created.tenantId as TenantId,
          storeId: created.storeId as StoreId,
          storeName: st.name,
          storeStatus: st.status,
          role: created.role,
          token: created.token,
          persistedStatus: created.status,
          expiresAt: created.expiresAt,
          createdBy: created.createdBy as UserId,
          revokedAt: created.revokedAt,
          requestCount: 0,
          createdAt: created.createdAt,
        };
      });
    },

    async revokeInvite(tenantId, inviteId) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const existing = await teamInviteRepository.findInviteById(tx, inviteId);
        if (!existing) throw AppError.notFound('邀请链接不存在');
        const updated = (await teamInviteRepository.revokeInvite(tx, inviteId)) ?? existing;
        const st = await storeRepository.findById(tx, updated.storeId as StoreId);
        return {
          id: updated.id as TeamInviteId,
          tenantId: updated.tenantId as TenantId,
          storeId: updated.storeId as StoreId,
          storeName: st?.name ?? '已删除门店',
          storeStatus: st?.status ?? null,
          role: updated.role,
          token: updated.token,
          persistedStatus: updated.status,
          expiresAt: updated.expiresAt,
          createdBy: updated.createdBy as UserId,
          revokedAt: updated.revokedAt,
          requestCount: 0,
          createdAt: updated.createdAt,
        };
      });
    },

    async listJoinRequests(tenantId, statusFilter) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const [rows, pendingCount, storeRows] = await Promise.all([
          teamInviteRepository.listJoinRequestsByTenant(tx, statusFilter),
          teamInviteRepository.countPendingJoinRequests(tx),
          storeRepository.listByTenant(tx),
        ]);
        const storeMap = new Map(storeRows.map((s) => [s.id, s]));
        return {
          pendingCount,
          items: rows.map((r) => ({
            id: r.id as TeamJoinRequestId,
            tenantId: r.tenantId as TenantId,
            inviteId: r.inviteId as TeamInviteId,
            storeId: r.storeId as StoreId,
            storeName: storeMap.get(r.storeId)?.name ?? '已删除门店',
            role: r.role,
            mobile: r.mobile,
            displayName: r.displayName,
            status: r.status,
            rejectReason: r.rejectReason,
            reviewedBy: (r.reviewedBy as UserId | null) ?? null,
            reviewedAt: r.reviewedAt,
            createdUserId: (r.createdUserId as UserId | null) ?? null,
            createdAt: r.createdAt,
          })),
        };
      });
    },

    async approveJoinRequestAtomic(tenantId, input) {
      try {
        return await withTenantTransaction(db, tenantId, async (tx) => {
          const tenant = await tenantRepository.findByIdForUpdate(tx, tenantId);
          if (!tenant) throw AppError.notFound('企业租户不存在');
          const quota = resolveTenantQuota(tenant.entitlementsSnapshot);

          const reqRow = await teamInviteRepository.findJoinRequestByIdForUpdate(tx, input.requestId);
          if (!reqRow) throw AppError.notFound('加入申请不存在');
          if (reqRow.status !== 'PENDING') {
            throw AppError.conflict('该加入申请已被处理，请刷新列表');
          }

          const finalRole = input.overrideRole ?? reqRow.role;
          const finalStoreId = input.overrideStoreId ?? (reqRow.storeId as StoreId);

          const st = await storeRepository.findById(tx, finalStoreId);
          if (!st || st.status !== 'ACTIVE') {
            throw AppError.validation({ storeId: ['目标门店已暂停使用，请先选择其他营业中门店后再通过'] });
          }

          const activeSubCount = await userRepository.countActiveSubAccounts(tx);
          if (activeSubCount >= quota.maxSubAccounts) {
            throw AppError.quotaExceeded({
              resource: 'sub_accounts',
              current: activeSubCount,
              limit: quota.maxSubAccounts,
              planCode: quota.planCode,
              message: `当前套餐最多支持 ${quota.maxSubAccounts} 名启用中子账号，请升级套餐或增购子账号配额。`,
            });
          }

          const createdUser = await userRepository.createSubAccount(tx, {
            id: IdFactory.user(),
            tenantId,
            storeId: finalStoreId,
            mobile: reqRow.mobile,
            displayName: reqRow.displayName,
            passwordHash: reqRow.passwordHash,
            role: finalRole,
          });

          await teamInviteRepository.markJoinRequestApproved(tx, input.requestId, {
            role: finalRole,
            storeId: finalStoreId,
            reviewedBy: input.reviewerUserId,
            createdUserId: createdUser.id as UserId,
          });

          return {
            tenantName: tenant.name,
            mobile: createdUser.mobile,
            role: finalRole,
            member: {
              id: createdUser.id as UserId,
              tenantId: createdUser.tenantId as TenantId,
              storeId: finalStoreId,
              storeName: st.name,
              storeStatus: st.status,
              mobile: createdUser.mobile,
              displayName: createdUser.displayName,
              role: createdUser.role,
              status: createdUser.status,
              createdAt: createdUser.createdAt,
            },
          };
        });
      } catch (err) {
        if (err instanceof AppError) throw err;
        if (isPgUniqueViolation(err)) {
          throw AppError.conflict('该手机号已在平台完成注册，请拒绝此加入申请');
        }
        throw err;
      }
    },

    async rejectJoinRequest(tenantId, input) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const reqRow = await teamInviteRepository.findJoinRequestByIdForUpdate(tx, input.requestId);
        if (!reqRow) throw AppError.notFound('加入申请不存在');
        if (reqRow.status !== 'PENDING') {
          throw AppError.conflict('该加入申请已被处理，请刷新列表');
        }
        const updated =
          (await teamInviteRepository.markJoinRequestRejected(tx, input.requestId, {
            reviewedBy: input.reviewerUserId,
            rejectReason: input.rejectReason,
          })) ?? reqRow;
        const st = await storeRepository.findById(tx, updated.storeId as StoreId);
        return {
          id: updated.id as TeamJoinRequestId,
          tenantId: updated.tenantId as TenantId,
          inviteId: updated.inviteId as TeamInviteId,
          storeId: updated.storeId as StoreId,
          storeName: st?.name ?? '已删除门店',
          role: updated.role,
          mobile: updated.mobile,
          displayName: updated.displayName,
          status: updated.status,
          rejectReason: updated.rejectReason,
          reviewedBy: (updated.reviewedBy as UserId | null) ?? null,
          reviewedAt: updated.reviewedAt,
          createdUserId: (updated.createdUserId as UserId | null) ?? null,
          createdAt: updated.createdAt,
        };
      });
    },

    async getPublicInviteByToken(token) {
      const found = await teamInviteRepository.findPublicInviteByToken(db, token);
      const now = new Date();
      if (
        !found ||
        found.invite.status !== 'ACTIVE' ||
        found.invite.expiresAt.getTime() <= now.getTime() ||
        !found.tenant ||
        found.tenant.deletedAt !== null ||
        found.tenant.status === 'ARCHIVED' ||
        found.tenant.isFrozen ||
        found.tenant.status === 'FROZEN_READONLY' ||
        !found.store ||
        found.store.deletedAt !== null ||
        found.store.status !== 'ACTIVE'
      ) {
        throw AppError.of({
          code: 'INVITE_INVALID_OR_EXPIRED',
          httpStatus: 410,
          message: COPY_INVITE_INVALID,
        });
      }
      return {
        tenantName: found.tenant.name,
        storeName: found.store.name,
        role: found.invite.role,
        expiresAt: found.invite.expiresAt,
      };
    },

    async createPublicJoinRequest(input) {
      const created = await teamInviteRepository.createPublicJoinRequest(db, {
        id: IdFactory.teamJoinRequest(),
        token: input.token,
        mobile: input.mobile,
        displayName: input.displayName,
        passwordHash: input.passwordHash,
      });
      return { requestId: created.id as TeamJoinRequestId, status: 'PENDING' };
    },
  };
}

export function createInMemoryTeamDataStore(state: InMemoryDatabaseState): TeamDataStorePort {
  function getStore(tenantId: TenantId, storeId: StoreId | null) {
    if (!storeId) return null;
    const s = state.stores.get(storeId);
    if (!s || s.tenantId !== tenantId || s.deletedAt !== null) return null;
    return s;
  }

  function toMember(u: {
    id: UserId;
    tenantId: TenantId;
    storeId: StoreId | null;
    mobile: string;
    displayName: string;
    role: UserRole;
    status: UserStatus;
    createdAt: Date;
  }): TeamMemberEntity {
    const st = getStore(u.tenantId, u.storeId);
    return {
      id: u.id,
      tenantId: u.tenantId,
      storeId: u.storeId,
      storeName: st?.name ?? null,
      storeStatus: st?.status ?? null,
      mobile: u.mobile,
      displayName: u.displayName,
      role: u.role,
      status: u.status,
      createdAt: u.createdAt,
    };
  }

  function countActiveSubAccounts(tenantId: TenantId): number {
    return [...state.users.values()].filter(
      (u) =>
        u.tenantId === tenantId &&
        u.status === 'ACTIVE' &&
        (u.role === 'store_manager' || u.role === 'store_operator'),
    ).length;
  }

  return {
    async listMembersWithQuota(tenantId, filter) {
      const tenant = state.tenants.get(tenantId);
      const quota = resolveTenantQuota(tenant?.entitlementsSnapshot);
      const all = [...state.users.values()]
        .filter((u) => u.tenantId === tenantId)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map(toMember);
      const activeSubAccountCount = countActiveSubAccounts(tenantId);
      const pendingJoinRequestCount = [...state.teamJoinRequests.values()].filter(
        (r) => r.tenantId === tenantId && r.status === 'PENDING',
      ).length;
      return {
        items: applyMemberFilter(all, filter),
        quota,
        activeSubAccountCount,
        pendingJoinRequestCount,
      };
    },

    async createSubAccountAtomic(tenantId, input) {
      const tenant = state.tenants.get(tenantId);
      if (!tenant || tenant.deletedAt !== null) throw AppError.notFound('企业租户不存在');
      const quota = resolveTenantQuota(tenant.entitlementsSnapshot);

      const st = getStore(tenantId, input.storeId);
      if (!st || st.status !== 'ACTIVE') {
        throw AppError.validation({ storeId: ['请选择本企业下营业中的门店'] });
      }

      const activeSubCount = countActiveSubAccounts(tenantId);
      if (activeSubCount >= quota.maxSubAccounts) {
        throw AppError.quotaExceeded({
          resource: 'sub_accounts',
          current: activeSubCount,
          limit: quota.maxSubAccounts,
          planCode: quota.planCode,
          message: `当前套餐最多支持 ${quota.maxSubAccounts} 名启用中子账号，请升级套餐或增购子账号配额。`,
        });
      }

      const dup = [...state.users.values()].some((u) => u.mobile === input.mobile);
      if (dup) {
        throw AppError.conflict(COPY_MOBILE_CONFLICT);
      }

      const now = new Date();
      const userRec = {
        id: IdFactory.user(),
        tenantId,
        storeId: input.storeId,
        mobile: input.mobile,
        displayName: input.displayName,
        passwordHash: input.passwordHash,
        role: input.role as UserRole,
        status: 'ACTIVE' as UserStatus,
        createdAt: now,
        updatedAt: now,
      };
      state.users.set(userRec.id, userRec);
      return { member: toMember(userRec), tenantName: tenant.name };
    },

    async updateSubAccount(tenantId, userId, input) {
      const existing = state.users.get(userId);
      if (!existing || existing.tenantId !== tenantId) throw AppError.notFound('目标成员不存在');
      if (existing.role === 'tenant_owner' || existing.role === 'platform_admin') {
        throw AppError.forbidden('不可修改企业主理人账号');
      }
      if (input.storeId) {
        const st = getStore(tenantId, input.storeId);
        if (!st || st.status !== 'ACTIVE') {
          throw AppError.validation({ storeId: ['请选择本企业下营业中的门店'] });
        }
      }
      const roleChanged = input.role !== undefined && input.role !== existing.role;
      const storeChanged = input.storeId !== undefined && input.storeId !== existing.storeId;

      if (input.displayName !== undefined) existing.displayName = input.displayName;
      if (input.role !== undefined) existing.role = input.role;
      if (input.storeId !== undefined) existing.storeId = input.storeId;
      existing.updatedAt = new Date();

      return { member: toMember(existing), shouldRevokeSessions: roleChanged || storeChanged };
    },

    async disableSubAccount(tenantId, userId) {
      const existing = state.users.get(userId);
      if (!existing || existing.tenantId !== tenantId) throw AppError.notFound('目标成员不存在');
      if (existing.role === 'tenant_owner' || existing.role === 'platform_admin') {
        throw AppError.forbidden('不可停用企业主理人账号');
      }
      existing.status = 'DISABLED';
      existing.updatedAt = new Date();
      return toMember(existing);
    },

    async enableSubAccountAtomic(tenantId, userId) {
      const tenant = state.tenants.get(tenantId);
      if (!tenant || tenant.deletedAt !== null) throw AppError.notFound('企业租户不存在');
      const existing = state.users.get(userId);
      if (!existing || existing.tenantId !== tenantId) throw AppError.notFound('目标成员不存在');
      if (existing.role === 'tenant_owner' || existing.role === 'platform_admin') {
        throw AppError.forbidden('不可操作企业主理人账号');
      }
      const st = getStore(tenantId, existing.storeId);
      if (!st || st.status !== 'ACTIVE') {
        throw AppError.conflict('该成员所属门店已冻结，请先编辑将其调整至营业中门店后再启用');
      }
      if (existing.status === 'ACTIVE') return toMember(existing);

      const quota = resolveTenantQuota(tenant.entitlementsSnapshot);
      const activeSubCount = countActiveSubAccounts(tenantId);
      if (activeSubCount >= quota.maxSubAccounts) {
        throw AppError.quotaExceeded({
          resource: 'sub_accounts',
          current: activeSubCount,
          limit: quota.maxSubAccounts,
          planCode: quota.planCode,
          message: `当前套餐最多支持 ${quota.maxSubAccounts} 名启用中子账号，请升级套餐或增购子账号配额。`,
        });
      }
      existing.status = 'ACTIVE';
      existing.updatedAt = new Date();
      return toMember(existing);
    },

    async resetSubAccountPassword(tenantId, userId, passwordHash) {
      const existing = state.users.get(userId);
      if (!existing || existing.tenantId !== tenantId) throw AppError.notFound('目标成员不存在');
      if (existing.role === 'tenant_owner' || existing.role === 'platform_admin') {
        throw AppError.forbidden('不可重置企业主理人密码');
      }
      existing.passwordHash = passwordHash;
      existing.updatedAt = new Date();
      return { userId: existing.id, mobile: existing.mobile };
    },

    async listInvites(tenantId) {
      return [...state.teamInvites.values()]
        .filter((inv) => inv.tenantId === tenantId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((inv) => {
          const st = getStore(tenantId, inv.storeId);
          const reqCount = [...state.teamJoinRequests.values()].filter((r) => r.inviteId === inv.id).length;
          return {
            id: inv.id,
            tenantId: inv.tenantId,
            storeId: inv.storeId,
            storeName: st?.name ?? '已删除门店',
            storeStatus: st?.status ?? null,
            role: inv.role,
            token: inv.token,
            persistedStatus: inv.status,
            expiresAt: inv.expiresAt,
            createdBy: inv.createdBy,
            revokedAt: inv.revokedAt,
            requestCount: reqCount,
            createdAt: inv.createdAt,
          };
        });
    },

    async createInvite(tenantId, input) {
      const st = getStore(tenantId, input.storeId);
      if (!st || st.status !== 'ACTIVE') {
        throw AppError.validation({ storeId: ['请选择本企业下营业中的门店'] });
      }
      const now = new Date();
      const rec = {
        id: IdFactory.teamInvite(),
        tenantId,
        storeId: input.storeId,
        role: input.role,
        token: input.token,
        status: 'ACTIVE' as const,
        expiresAt: input.expiresAt,
        createdBy: input.createdBy,
        revokedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      state.teamInvites.set(rec.id, rec);
      return {
        id: rec.id,
        tenantId: rec.tenantId,
        storeId: rec.storeId,
        storeName: st.name,
        storeStatus: st.status,
        role: rec.role,
        token: rec.token,
        persistedStatus: rec.status,
        expiresAt: rec.expiresAt,
        createdBy: rec.createdBy,
        revokedAt: rec.revokedAt,
        requestCount: 0,
        createdAt: rec.createdAt,
      };
    },

    async revokeInvite(tenantId, inviteId) {
      const existing = state.teamInvites.get(inviteId);
      if (!existing || existing.tenantId !== tenantId) throw AppError.notFound('邀请链接不存在');
      const now = new Date();
      existing.status = 'REVOKED';
      existing.revokedAt = now;
      existing.updatedAt = now;
      const st = getStore(tenantId, existing.storeId);
      const reqCount = [...state.teamJoinRequests.values()].filter((r) => r.inviteId === existing.id).length;
      return {
        id: existing.id,
        tenantId: existing.tenantId,
        storeId: existing.storeId,
        storeName: st?.name ?? '已删除门店',
        storeStatus: st?.status ?? null,
        role: existing.role,
        token: existing.token,
        persistedStatus: existing.status,
        expiresAt: existing.expiresAt,
        createdBy: existing.createdBy,
        revokedAt: existing.revokedAt,
        requestCount: reqCount,
        createdAt: existing.createdAt,
      };
    },

    async listJoinRequests(tenantId, statusFilter) {
      const all = [...state.teamJoinRequests.values()]
        .filter((r) => r.tenantId === tenantId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      const pendingCount = all.filter((r) => r.status === 'PENDING').length;
      const filtered = statusFilter === 'PENDING' ? all.filter((r) => r.status === 'PENDING') : all;
      return {
        pendingCount,
        items: filtered.map((r) => ({
          id: r.id,
          tenantId: r.tenantId,
          inviteId: r.inviteId,
          storeId: r.storeId,
          storeName: getStore(tenantId, r.storeId)?.name ?? '已删除门店',
          role: r.role,
          mobile: r.mobile,
          displayName: r.displayName,
          status: r.status,
          rejectReason: r.rejectReason,
          reviewedBy: r.reviewedBy,
          reviewedAt: r.reviewedAt,
          createdUserId: r.createdUserId,
          createdAt: r.createdAt,
        })),
      };
    },

    async approveJoinRequestAtomic(tenantId, input) {
      const tenant = state.tenants.get(tenantId);
      if (!tenant || tenant.deletedAt !== null) throw AppError.notFound('企业租户不存在');
      const quota = resolveTenantQuota(tenant.entitlementsSnapshot);

      const reqRec = state.teamJoinRequests.get(input.requestId);
      if (!reqRec || reqRec.tenantId !== tenantId) throw AppError.notFound('加入申请不存在');
      if (reqRec.status !== 'PENDING') {
        throw AppError.conflict('该加入申请已被处理，请刷新列表');
      }

      const finalRole = input.overrideRole ?? reqRec.role;
      const finalStoreId = input.overrideStoreId ?? reqRec.storeId;

      const st = getStore(tenantId, finalStoreId);
      if (!st || st.status !== 'ACTIVE') {
        throw AppError.validation({ storeId: ['目标门店已暂停使用，请先选择其他营业中门店后再通过'] });
      }

      const activeSubCount = countActiveSubAccounts(tenantId);
      if (activeSubCount >= quota.maxSubAccounts) {
        throw AppError.quotaExceeded({
          resource: 'sub_accounts',
          current: activeSubCount,
          limit: quota.maxSubAccounts,
          planCode: quota.planCode,
          message: `当前套餐最多支持 ${quota.maxSubAccounts} 名启用中子账号，请升级套餐或增购子账号配额。`,
        });
      }

      const dup = [...state.users.values()].some((u) => u.mobile === reqRec.mobile);
      if (dup) {
        throw AppError.conflict('该手机号已在平台完成注册，请拒绝此加入申请');
      }

      const now = new Date();
      const userRec = {
        id: IdFactory.user(),
        tenantId,
        storeId: finalStoreId,
        mobile: reqRec.mobile,
        displayName: reqRec.displayName,
        passwordHash: reqRec.passwordHash,
        role: finalRole as UserRole,
        status: 'ACTIVE' as UserStatus,
        createdAt: now,
        updatedAt: now,
      };
      state.users.set(userRec.id, userRec);

      reqRec.status = 'APPROVED';
      reqRec.role = finalRole;
      reqRec.storeId = finalStoreId;
      reqRec.reviewedBy = input.reviewerUserId;
      reqRec.reviewedAt = now;
      reqRec.createdUserId = userRec.id;
      reqRec.updatedAt = now;

      return {
        tenantName: tenant.name,
        mobile: userRec.mobile,
        role: finalRole,
        member: toMember(userRec),
      };
    },

    async rejectJoinRequest(tenantId, input) {
      const reqRec = state.teamJoinRequests.get(input.requestId);
      if (!reqRec || reqRec.tenantId !== tenantId) throw AppError.notFound('加入申请不存在');
      if (reqRec.status !== 'PENDING') {
        throw AppError.conflict('该加入申请已被处理，请刷新列表');
      }
      const now = new Date();
      reqRec.status = 'REJECTED';
      reqRec.reviewedBy = input.reviewerUserId;
      reqRec.reviewedAt = now;
      reqRec.rejectReason = input.rejectReason ?? null;
      reqRec.updatedAt = now;

      return {
        id: reqRec.id,
        tenantId: reqRec.tenantId,
        inviteId: reqRec.inviteId,
        storeId: reqRec.storeId,
        storeName: getStore(tenantId, reqRec.storeId)?.name ?? '已删除门店',
        role: reqRec.role,
        mobile: reqRec.mobile,
        displayName: reqRec.displayName,
        status: reqRec.status,
        rejectReason: reqRec.rejectReason,
        reviewedBy: reqRec.reviewedBy,
        reviewedAt: reqRec.reviewedAt,
        createdUserId: reqRec.createdUserId,
        createdAt: reqRec.createdAt,
      };
    },

    async getPublicInviteByToken(token) {
      const inv = [...state.teamInvites.values()].find((i) => i.token === token);
      const now = new Date();
      if (!inv || inv.status !== 'ACTIVE' || inv.expiresAt.getTime() <= now.getTime()) {
        throw AppError.of({
          code: 'INVITE_INVALID_OR_EXPIRED',
          httpStatus: 410,
          message: COPY_INVITE_INVALID,
        });
      }
      const tenant = state.tenants.get(inv.tenantId);
      const store = state.stores.get(inv.storeId);
      if (
        !tenant ||
        tenant.deletedAt !== null ||
        tenant.status === 'ARCHIVED' ||
        tenant.isFrozen ||
        tenant.status === 'FROZEN_READONLY' ||
        !store ||
        store.deletedAt !== null ||
        store.status !== 'ACTIVE'
      ) {
        throw AppError.of({
          code: 'INVITE_INVALID_OR_EXPIRED',
          httpStatus: 410,
          message: COPY_INVITE_INVALID,
        });
      }
      return {
        tenantName: tenant.name,
        storeName: store.name,
        role: inv.role,
        expiresAt: inv.expiresAt,
      };
    },

    async createPublicJoinRequest(input) {
      const inv = [...state.teamInvites.values()].find((i) => i.token === input.token);
      const now = new Date();
      const tenant = inv ? state.tenants.get(inv.tenantId) : undefined;
      const store = inv ? state.stores.get(inv.storeId) : undefined;
      if (
        !inv ||
        inv.status !== 'ACTIVE' ||
        inv.expiresAt.getTime() <= now.getTime() ||
        !tenant ||
        tenant.deletedAt !== null ||
        tenant.status === 'ARCHIVED' ||
        tenant.isFrozen ||
        tenant.status === 'FROZEN_READONLY' ||
        !store ||
        store.deletedAt !== null ||
        store.status !== 'ACTIVE'
      ) {
        throw AppError.of({
          code: 'INVITE_INVALID_OR_EXPIRED',
          httpStatus: 410,
          message: COPY_INVITE_INVALID,
        });
      }

      const existingUser = [...state.users.values()].some((u) => u.mobile === input.mobile);
      if (existingUser) {
        throw AppError.conflict(COPY_MOBILE_CONFLICT);
      }

      const dupPending = [...state.teamJoinRequests.values()].some(
        (r) => r.tenantId === inv.tenantId && r.mobile === input.mobile && r.status === 'PENDING',
      );
      if (dupPending) {
        throw AppError.conflict('该手机号已提交过加入申请，请耐心等待企业主理人审核', 'JOIN_REQUEST_DUPLICATE');
      }

      const rec = {
        id: IdFactory.teamJoinRequest(),
        tenantId: inv.tenantId,
        inviteId: inv.id,
        storeId: inv.storeId,
        role: inv.role,
        mobile: input.mobile,
        displayName: input.displayName,
        passwordHash: input.passwordHash,
        status: 'PENDING' as TeamJoinRequestStatus,
        rejectReason: null,
        reviewedBy: null,
        reviewedAt: null,
        createdUserId: null,
        createdAt: now,
        updatedAt: now,
      };
      state.teamJoinRequests.set(rec.id, rec);
      return { requestId: rec.id, status: 'PENDING' };
    },
  };
}
