import {
  teamInviteRepository,
  userRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  IdFactory,
  type StoreId,
  type TeamInviteId,
  type TeamJoinRequestId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { StoreQueryPort } from './store-query.port.js';
import type { TenantQueryPort } from './tenant-query.port.js';
import { COPY_INVITE_INVALID, isPgUniqueViolation } from './domain/team.rules.js';
import type { TeamDataStorePort } from './domain/team.types.js';

export type TeamInviteStoreMethods = Pick<
  TeamDataStorePort,
  | 'listInvites'
  | 'findInviteByIdempotencyKey'
  | 'createInvite'
  | 'revokeInvite'
  | 'listJoinRequests'
  | 'approveJoinRequestAtomic'
  | 'rejectJoinRequest'
  | 'getPublicInviteByToken'
  | 'createPublicJoinRequest'
>;

export function createPgTeamInviteStore(
  db: LingShuDb,
  deps: { tenantQuery: TenantQueryPort; storeQuery: StoreQueryPort },
): TeamInviteStoreMethods {
  return {
    async listInvites(tenantId) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const [inviteRows, storeMap] = await Promise.all([
          teamInviteRepository.listInvitesByTenant(tx, tenantId),
          deps.storeQuery.listStoresMap(tenantId, tx),
        ]);
        return inviteRows.map(({ invite, requestCount }) => {
          const st = storeMap.get(invite.storeId as StoreId);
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

    async findInviteByIdempotencyKey(tenantId, idempotencyKey) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const existing = await teamInviteRepository.findInviteByIdempotencyKey(tx, tenantId, idempotencyKey);
        if (!existing) return null;
        const st = await deps.storeQuery.findStoreBasic(tenantId, existing.storeId as StoreId, tx);
        return {
          id: existing.id as TeamInviteId,
          tenantId: existing.tenantId as TenantId,
          storeId: existing.storeId as StoreId,
          storeName: st?.name ?? '已删除门店',
          storeStatus: st?.status ?? null,
          role: existing.role,
          token: existing.token,
          persistedStatus: existing.status,
          expiresAt: existing.expiresAt,
          createdBy: existing.createdBy as UserId,
          revokedAt: existing.revokedAt,
          requestCount: 0,
          createdAt: existing.createdAt,
        };
      });
    },

    async createInvite(tenantId, input) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const st = await deps.storeQuery.findStoreBasic(tenantId, input.storeId, tx, true);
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
          idempotencyKey: input.idempotencyKey,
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
        const existing = await teamInviteRepository.findInviteById(tx, tenantId, inviteId);
        if (!existing) throw AppError.notFound('邀请链接不存在');
        const updated = (await teamInviteRepository.revokeInvite(tx, tenantId, inviteId)) ?? existing;
        const st = await deps.storeQuery.findStoreBasic(tenantId, updated.storeId as StoreId, tx);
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
        const [rows, pendingCount, storeMap] = await Promise.all([
          teamInviteRepository.listJoinRequestsByTenant(tx, tenantId, statusFilter),
          teamInviteRepository.countPendingJoinRequests(tx, tenantId),
          deps.storeQuery.listStoresMap(tenantId, tx),
        ]);
        return {
          pendingCount,
          items: rows.map((r) => ({
            id: r.id as TeamJoinRequestId,
            tenantId: r.tenantId as TenantId,
            inviteId: r.inviteId as TeamInviteId,
            storeId: r.storeId as StoreId,
            storeName: storeMap.get(r.storeId as StoreId)?.name ?? '已删除门店',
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

          const tenantName = await deps.tenantQuery.getTenantName(tenantId, tx);
          const reqRow = await teamInviteRepository.findJoinRequestByIdForUpdate(tx, tenantId, input.requestId);
          if (!reqRow) throw AppError.notFound('加入申请不存在');
          if (reqRow.status !== 'PENDING') {
            throw AppError.conflict('该加入申请已被处理，请刷新列表');
          }

          const finalRole = input.overrideRole ?? reqRow.role;
          const finalStoreId = input.overrideStoreId ?? (reqRow.storeId as StoreId);
          const st = await deps.storeQuery.findStoreBasic(tenantId, finalStoreId, tx, true);
          if (!st || st.status !== 'ACTIVE') {
            throw AppError.validation({ storeId: ['目标门店已暂停使用，请先选择其他营业中门店后再通过'] });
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

          await teamInviteRepository.markJoinRequestApproved(tx, tenantId, input.requestId, {
            role: finalRole,
            storeId: finalStoreId,
            reviewedBy: input.reviewerUserId,
            createdUserId: createdUser.id as UserId,
          });

          return {
            tenantName,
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
        const reqRow = await teamInviteRepository.findJoinRequestByIdForUpdate(tx, tenantId, input.requestId);
        if (!reqRow) throw AppError.notFound('加入申请不存在');
        if (reqRow.status !== 'PENDING') {
          throw AppError.conflict('该加入申请已被处理，请刷新列表');
        }
        const updated =
          (await teamInviteRepository.markJoinRequestRejected(tx, tenantId, input.requestId, {
            reviewedBy: input.reviewerUserId,
            rejectReason: input.rejectReason,
          })) ?? reqRow;
        const st = await deps.storeQuery.findStoreBasic(tenantId, updated.storeId as StoreId, tx);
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
