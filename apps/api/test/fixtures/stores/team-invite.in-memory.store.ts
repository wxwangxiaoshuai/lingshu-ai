import {
  AppError,
  IdFactory,
  type StoreStatus,
  type TeamJoinRequestStatus,
  type TenantId,
  type UserRole,
  type UserStatus,
} from '@lingshu/shared';
import type {
  InMemoryDatabaseState,
  InMemoryTeamInviteRecord,
} from '../in-memory-db.js';
import type { StoreQueryPort } from '../../../src/modules/store/store-query.port.js';
import type { TenantQueryPort } from '../../../src/modules/tenant/tenant-query.port.js';
import { COPY_INVITE_INVALID, COPY_MOBILE_CONFLICT } from '../../../src/modules/../../src/modules/team/domain/team.rules.js';
import type { TeamInviteStoreMethods } from '../../../src/modules/../../src/modules/team/team-invite.store.js';

export function createInMemoryTeamInviteStore(
  state: InMemoryDatabaseState,
  deps: { tenantQuery: TenantQueryPort; storeQuery: StoreQueryPort },
): TeamInviteStoreMethods {
  function countActiveSubAccounts(tenantId: TenantId): number {
    return [...state.users.values()].filter(
      (u) =>
        u.tenantId === tenantId &&
        u.status === 'ACTIVE' &&
        (u.role === 'store_manager' || u.role === 'store_operator'),
    ).length;
  }

  function assertValidPublicInvite(token: string) {
    const inv = [...state.teamInvites.values()].find((i) => i.token === token);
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
      throw AppError.of({ code: 'INVITE_INVALID_OR_EXPIRED', httpStatus: 410, message: COPY_INVITE_INVALID });
    }
    return { inv, tenant, store };
  }

  function toInviteEntity(
    inv: InMemoryTeamInviteRecord,
    store: { name: string; status: StoreStatus } | undefined,
    requestCount: number,
  ) {
    return {
      id: inv.id,
      tenantId: inv.tenantId,
      storeId: inv.storeId,
      storeName: store?.name ?? '已删除门店',
      storeStatus: store?.status ?? null,
      role: inv.role,
      token: inv.token,
      persistedStatus: inv.status,
      expiresAt: inv.expiresAt,
      createdBy: inv.createdBy,
      revokedAt: inv.revokedAt,
      requestCount,
      createdAt: inv.createdAt,
    };
  }

  return {
    async listInvites(tenantId) {
      const storeMap = await deps.storeQuery.listStoresMap(tenantId);
      return [...state.teamInvites.values()]
        .filter((inv) => inv.tenantId === tenantId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((inv) => {
          const reqCount = [...state.teamJoinRequests.values()].filter((r) => r.inviteId === inv.id).length;
          return toInviteEntity(inv, storeMap.get(inv.storeId), reqCount);
        });
    },

    async createInvite(tenantId, input) {
      const st = await deps.storeQuery.findStoreBasic(tenantId, input.storeId);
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
      return toInviteEntity(rec, st, 0);
    },

    async revokeInvite(tenantId, inviteId) {
      const existing = state.teamInvites.get(inviteId);
      if (!existing || existing.tenantId !== tenantId) throw AppError.notFound('邀请链接不存在');
      const now = new Date();
      existing.status = 'REVOKED';
      existing.revokedAt = now;
      existing.updatedAt = now;
      const st = await deps.storeQuery.findStoreBasic(tenantId, existing.storeId);
      const reqCount = [...state.teamJoinRequests.values()].filter((r) => r.inviteId === existing.id).length;
      return toInviteEntity(existing, st ?? undefined, reqCount);
    },

    async listJoinRequests(tenantId, statusFilter) {
      const storeMap = await deps.storeQuery.listStoresMap(tenantId);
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
          storeName: storeMap.get(r.storeId)?.name ?? '已删除门店',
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
      const { tenantName, quota } = await deps.tenantQuery.getTenantQuotaForUpdate(tenantId);
      const reqRec = state.teamJoinRequests.get(input.requestId);
      if (!reqRec || reqRec.tenantId !== tenantId) throw AppError.notFound('加入申请不存在');
      if (reqRec.status !== 'PENDING') {
        throw AppError.conflict('该加入申请已被处理，请刷新列表');
      }

      const finalRole = input.overrideRole ?? reqRec.role;
      const finalStoreId = input.overrideStoreId ?? reqRec.storeId;
      const st = await deps.storeQuery.findStoreBasic(tenantId, finalStoreId);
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
      if ([...state.users.values()].some((u) => u.mobile === reqRec.mobile)) {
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
        tenantName,
        mobile: userRec.mobile,
        role: finalRole,
        member: {
          id: userRec.id,
          tenantId: userRec.tenantId,
          storeId: finalStoreId,
          storeName: st.name,
          storeStatus: st.status,
          mobile: userRec.mobile,
          displayName: userRec.displayName,
          role: userRec.role,
          status: userRec.status,
          createdAt: userRec.createdAt,
        },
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
      const st = await deps.storeQuery.findStoreBasic(tenantId, reqRec.storeId);
      return {
        id: reqRec.id,
        tenantId: reqRec.tenantId,
        inviteId: reqRec.inviteId,
        storeId: reqRec.storeId,
        storeName: st?.name ?? '已删除门店',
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
      const { inv, tenant, store } = assertValidPublicInvite(token);
      return {
        tenantName: tenant.name,
        storeName: store.name,
        role: inv.role,
        expiresAt: inv.expiresAt,
      };
    },

    async createPublicJoinRequest(input) {
      const { inv } = assertValidPublicInvite(input.token);
      if ([...state.users.values()].some((u) => u.mobile === input.mobile)) {
        throw AppError.conflict(COPY_MOBILE_CONFLICT);
      }
      const dupPending = [...state.teamJoinRequests.values()].some(
        (r) => r.tenantId === inv.tenantId && r.mobile === input.mobile && r.status === 'PENDING',
      );
      if (dupPending) {
        throw AppError.conflict('该手机号已提交过加入申请，请耐心等待企业主理人审核', 'JOIN_REQUEST_DUPLICATE');
      }

      const now = new Date();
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
